using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;

string Option(string name, string fallback) => Array.IndexOf(args, "--" + name) is var index && index >= 0 ? args[index + 1] : fallback;
var host = IPAddress.Parse(Option("host", "127.0.0.1"));
var output = Directory.CreateDirectory(Option("out", "tickets")).FullName;
var json = new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true };
var tickets = new ConcurrentQueue<object>();
var printers = Option("ports", "9101=kitchen,9102=bar").Split(',').Select(x => x.Split('='))
    .ToDictionary(x => int.Parse(x[0]), x => new Printer(host, int.Parse(x[0]), x[1], output, tickets, json));
foreach (var printer in printers.Values) printer.Configure(new("none"));

using var http = new HttpListener();
var control = new UriBuilder("http", host.ToString(), int.Parse(Option("control-port", "9199"))).Uri.AbsoluteUri;
http.Prefixes.Add(control);
http.Start();
Console.WriteLine($"Control {control}");
while (true)
{
    var context = await http.GetContextAsync();
    using var response = context.Response;
    var request = context.Request;
    string path = request.Url!.AbsolutePath.TrimEnd('/');
    response.ContentType = "application/json";
    try
    {
        object result;
        if (request.HttpMethod == "GET" && path == "/health") result = new { ok = true };
        else if (request.HttpMethod == "GET" && path == "/tickets") result = tickets.ToArray();
        else if (request.HttpMethod == "GET" && path == "/faults") result = printers.ToDictionary(p => p.Key, p => p.Value.Current);
        else if (request.HttpMethod == "POST" && path == "/reset")
        {
            foreach (var printer in printers.Values) printer.Configure(new("none"));
            tickets.Clear();
            result = new { ok = true };
        }
        else if (request.HttpMethod == "POST" && path.StartsWith("/faults/") &&
            int.TryParse(path[8..], out int port) && printers.TryGetValue(port, out var printer))
        {
            var fault = await JsonSerializer.DeserializeAsync<Fault>(request.InputStream, json);
            if (fault?.Mode is not ("none" or "refuse" or "hang" or "mid-stream-drop") ||
                fault.DropAfterBytes < 1 || fault.FailCount < 1 || fault.DurationMs < 0) throw new JsonException();
            printer.Configure(fault);
            result = fault;
        }
        else { response.StatusCode = 404; result = new { error = "Unknown route or port" }; }
        await JsonSerializer.SerializeAsync(response.OutputStream, result, json);
    }
    catch (JsonException) { response.StatusCode = 400; }
    catch (Exception ex) { Console.Error.WriteLine(ex.Message); }
}

record Fault(string Mode, int FailCount = 1, int DropAfterBytes = 2048, int DurationMs = 1500);

sealed class Printer(IPAddress address, int port, string name, string output, ConcurrentQueue<object> tickets, JsonSerializerOptions json)
{
    private readonly object gate = new();
    private TcpListener? listener;
    private int sequence;
    public Fault Current { get; private set; } = new("none");

    public void Configure(Fault fault)
    {
        lock (gate)
        {
            if (name.Length == 0 || name.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('-' or '_')))
                throw new ArgumentException("Printer names require ASCII letters, numbers, - or _.");
            Current = fault;
            Console.WriteLine($"{name} {port} mode={fault.Mode}");
            if (fault.Mode == "refuse")
            {
                listener?.Stop();
                listener = null;
                if (fault.DurationMs > 0) _ = Resume(fault);
            }
            else if (listener == null)
            {
                listener = new TcpListener(address, port);
                listener.Start();
                _ = Accept(listener);
            }
        }
    }

    private async Task Resume(Fault fault)
    {
        await Task.Delay(fault.DurationMs);
        lock (gate) if (ReferenceEquals(Current, fault)) Configure(new("none"));
    }

    private async Task Accept(TcpListener server)
    {
        while (true)
        {
            TcpClient client;
            try { client = await server.AcceptTcpClientAsync(); }
            catch (Exception ex) when (ex is SocketException or ObjectDisposedException or InvalidOperationException) { return; }
            Fault fault;
            lock (gate)
            {
                if (server != listener) { client.Dispose(); return; }
                fault = Current;
                if (fault.Mode != "none")
                    Current = fault.FailCount == 1 ? new("none") : fault with { FailCount = fault.FailCount - 1 };
            }
            _ = Capture(client, fault);
        }
    }

    private async Task Capture(TcpClient client, Fault fault)
    {
        using var connection = client;
        try
        {
            if (fault.Mode == "hang")
            {
                Console.WriteLine($"{name} stalling {fault.DurationMs} ms");
                await Task.Delay(fault.DurationMs);
                return;
            }
            using var data = new MemoryStream();
            var buffer = new byte[8192];
            int limit = fault.Mode == "mid-stream-drop" ? Math.Min(fault.DropAfterBytes, 16777216) : 16777216;
            bool partial = false;
            try
            {
                using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(60));
                var stream = client.GetStream();
                while (data.Length < limit)
                {
                    int read = await stream.ReadAsync(buffer.AsMemory(0, Math.Min(buffer.Length, limit - (int)data.Length)), deadline.Token);
                    if (read == 0) break;
                    data.Write(buffer, 0, read);
                }
                if (data.Length == limit)
                {
                    partial = true;
                    client.LingerState = new LingerOption(true, 0);
                    client.Close();
                }
            }
            catch (Exception ex) when (ex is IOException or SocketException or OperationCanceledException) { partial = true; }
            if (data.Length == 0) return;
            var ticket = EscPos.Decode(data.ToArray());
            partial |= ticket.Partial;
            var receivedAtUtc = DateTime.UtcNow;
            var seq = Interlocked.Increment(ref sequence);
            var stem = $"{name}-{seq:D4}-{receivedAtUtc:yyyyMMdd-HHmmss-fff}" + (partial ? "-partial" : "");
            var pngFile = stem + ".png";
            var metadata = new
            {
                printerName = name, port, sequence = seq, receivedAtUtc, bytesReceived = data.Length,
                ticket.RasterBands, ticket.WidthDots, ticket.HeightDots, ticket.BeepCount, ticket.CutCount,
                ticket.CashDrawerPulses, partial, faultMode = fault.Mode, pngFile
            };
            await File.WriteAllBytesAsync(Path.Combine(output, pngFile), ticket.Png);
            await File.WriteAllTextAsync(Path.Combine(output, stem + ".json"), JsonSerializer.Serialize(metadata, json));
            tickets.Enqueue(metadata);
            Console.WriteLine($"{name} {port} {fault.Mode} {data.Length} bytes, {ticket.RasterBands} bands -> {pngFile}");
        }
        catch (Exception ex) { Console.Error.WriteLine($"{name}: {ex.Message}"); }
    }
}
