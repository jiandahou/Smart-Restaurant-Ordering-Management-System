using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;

const string Version = "1.0.0";
var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);
string? Option(string key) => Array.IndexOf(args, "--" + key) is var i && i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
var command = args.FirstOrDefault();
if (command is not ("pair" or "status" or "run"))
{
    Console.Error.WriteLine("Usage: pair --server URL --code CODE | run [--once] [--cooldown-ms MS] | status [--data-dir DIR]");
    return 2;
}

var directory = Option("data-dir") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DineFlowPrintBridge");
var deviceFile = Path.Combine(directory, "device.json");
var ledgerFile = Path.Combine(directory, "ledger.json");
var dropFile = Option("drop-next-ack-file");
bool drop = args.Contains("--drop-next-ack") || Environment.GetEnvironmentVariable("DINEFLOW_BRIDGE_DROP_ACK_ONCE") == "1";

void Save<T>(string path, T value)
{
    var temp = path + "." + Guid.NewGuid().ToString("N");
    var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write, Share = FileShare.None };
    if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
    using (var file = new FileStream(temp, options))
    {
        JsonSerializer.Serialize(file, value, json);
        file.Flush(true);
    }
    File.Move(temp, path, true);
}

T Read<T>(string path) => JsonSerializer.Deserialize<T>(File.ReadAllBytes(path), json)
    ?? throw new InvalidDataException($"Invalid {Path.GetFileName(path)}");

try
{
    Directory.CreateDirectory(directory);
    using var guard = command == "status" ? null :
        new FileStream(Path.Combine(directory, "agent.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
    var device = command == "pair" ? null : Read<Device>(deviceFile);
    var ledger = File.Exists(ledgerFile) ? Read<Dictionary<Guid, Entry>>(ledgerFile) : [];
    if (command == "status")
    {
        Console.WriteLine($"{device!.DeviceName} ({device.DeviceId}) at {device.ServerUrl}, {device.RestaurantName}");
        foreach (var group in ledger.Values.GroupBy(e => e.State)) Console.WriteLine($"{group.Key}: {group.Count()}");
        return 0;
    }
    if (!Uri.TryCreate(Option("server") ?? device?.ServerUrl, UriKind.Absolute, out var server) ||
        server.UserInfo.Length > 0 || server.Query.Length > 0 || server.Fragment.Length > 0 ||
        (server.Scheme != "https" && !(server.Scheme == "http" && (server.IsLoopback || args.Contains("--allow-insecure-http")))))
        throw new ArgumentException("Use an HTTPS server URL. HTTP requires loopback or --allow-insecure-http.");

    using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
    {
        BaseAddress = new Uri(server.AbsoluteUri.TrimEnd('/') + "/api/printing/bridge/agent/"),
        Timeout = TimeSpan.FromSeconds(15)
    };
    async Task<T> Post<T>(string path, object body)
    {
        using var response = await http.PostAsJsonAsync(path, body);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<T>() ?? throw new InvalidDataException("Empty response.");
    }

    if (command == "pair")
    {
        var paired = await Post<Device>("pair", new
        {
            pairingCode = Option("code") ?? throw new ArgumentException("Missing --code"),
            name = Option("name") ?? Environment.MachineName, platform = RuntimeInformation.RuntimeIdentifier,
            agentVersion = Version, hostname = Environment.MachineName
        });
        Save(deviceFile, paired with { ServerUrl = server.AbsoluteUri });
        Console.WriteLine($"Paired {paired.DeviceName} with {paired.RestaurantName}.");
        return 0;
    }
    http.DefaultRequestHeaders.Authorization = new("Bearer", device!.DeviceToken);
    int Interval(string flag, int fallback) => Math.Clamp(int.Parse(Option(flag) ?? fallback.ToString()), 1, 3600);
    var poll = Interval("poll-seconds", device.PollIntervalSeconds);
    var heartbeat = Interval("heartbeat-seconds", device.HeartbeatIntervalSeconds);
    var cooldownMs = Math.Clamp(int.Parse(Option("cooldown-ms") ??
        Environment.GetEnvironmentVariable("DINEFLOW_BRIDGE_COOLDOWN_MS") ?? "5000"), 0, 60_000);
    var printers = new Dictionary<string, PrinterQueue>(StringComparer.OrdinalIgnoreCase);
    var active = new Dictionary<Guid, (PrinterQueue Printer, Task Work)>();
    var nextHeartbeat = DateTime.MinValue;
    void Record(Entry entry)
    {
        lock (ledger)
        {
            ledger[entry.Id] = entry;
            Save(ledgerFile, ledger);
        }
    }

    async Task Report(Entry e, string status, string? error = null)
    {
        var route = e.Test ? "tests" : "jobs";
        await Post<JsonElement>($"{route}/{e.Id}/status", new
        {
            e.LeaseToken, e.TransportAttemptId, status, error, bytesSent = e.Bytes
        });
        Console.WriteLine($"{e.Id} {status}");
    }

    async Task Recover(Entry e)
    {
        bool uncertain = e.State == "Sending";
        try
        {
            await Report(e, uncertain ? "UnknownNeedsManualCheck" : "Completed",
                uncertain ? "Interrupted during send. Check the printer." : null);
            Record(e with { State = uncertain ? "ReportedUnknown" : "Acked" });
        }
        catch (HttpRequestException ex) when (ex.StatusCode is HttpStatusCode.Conflict or HttpStatusCode.NotFound)
        {
            // A resolved job or a consumed test ID cannot accept another status.
            Record(e with { State = uncertain ? "ReportedUnknown" : "Closed" });
        }
    }

    bool ConsumeDropAck()
    {
        lock (ledger)
        {
            if (!drop && !File.Exists(dropFile)) return false;
            if (File.Exists(dropFile)) File.Delete(dropFile!);
            drop = false;
            return true;
        }
    }

    async Task Send(Ticket ticket, Guid id, PrinterQueue printer, Task predecessor)
    {
        // A failed request is handled by the polling loop. Keep this printer's FIFO moving.
        await predecessor.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        var e = new Entry(id, ticket.TestId.HasValue, ticket.LeaseToken, Guid.NewGuid(), "Sending", 0);
        Entry? previous;
        lock (ledger) ledger.TryGetValue(id, out previous);
        if (previous != null)
        {
            if (previous.State is "BytesWritten" or "Acked" or "Closed")
            {
                await Recover(previous with { LeaseToken = ticket.LeaseToken });
                return;
            }
            if (previous.State != "ReportedUnknown" || previous.LeaseToken == ticket.LeaseToken)
            {
                await Recover(previous with { State = "Sending" });
                return;
            }
            // Only an explicit staff retry can issue a fresh lease after an acknowledged unknown.
        }
        var bytes = ticket.PayloadBase64;
        if (bytes.Length == 0 || !Convert.ToHexString(SHA256.HashData(bytes)).Equals(ticket.PayloadSha256, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Payload hash mismatch.");

        if (printer.FinishedAt is long finished)
        {
            var remaining = cooldownMs - Stopwatch.GetElapsedTime(finished).TotalMilliseconds;
            if (remaining > 0) await Task.Delay((int)Math.Ceiling(remaining));
        }

        using var tcp = new TcpClient { NoDelay = true };
        using var connect = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        try { await tcp.ConnectAsync(ticket.PrinterHost, ticket.PrinterPort, connect.Token); }
        catch (Exception ex) when (ex is SocketException or OperationCanceledException or IOException)
        {
            await Report(e, "Failed", ex.Message);
            return;
        }
        if (!e.Test) await Report(e, "Sending");
        Record(e);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        try
        {
            using var stream = tcp.GetStream();
            while (e.Bytes < bytes.Length)
            {
                int size = Math.Min(2048, bytes.Length - e.Bytes);
                await stream.WriteAsync(bytes.AsMemory(e.Bytes, size), timeout.Token);
                e = e with { Bytes = e.Bytes + size };
                if (e.Bytes < bytes.Length) await Task.Delay(15, timeout.Token);
            }
            await stream.FlushAsync(timeout.Token);
            try { tcp.Client.Shutdown(SocketShutdown.Send); }
            catch (SocketException) { /* The printer may already have closed its end. */ }
            await Task.Delay(250);
        }
        catch (Exception ex) when (ex is IOException or SocketException or OperationCanceledException)
        {
            await Report(e, "UnknownNeedsManualCheck", ex.Message);
            Record(e with { State = "ReportedUnknown" });
            return;
        }
        finally
        {
            // Even a partial write can leave the printer busy.
            printer.FinishedAt = Stopwatch.GetTimestamp();
        }
        e = e with { State = "BytesWritten" };
        Record(e);
        if (!e.Test && ConsumeDropAck())
        {
            Console.WriteLine($"TEST: skipped ACK for {id}");
            return;
        }
        await Recover(e);
    }

    bool once = args.Contains("--once");
    do
    {
        try
        {
            foreach (var (id, item) in active.Where(pair => pair.Value.Work.IsCompleted).ToArray())
            {
                active.Remove(id);
                item.Printer.Pending--;
                await item.Work;
            }
            Entry[] outstanding;
            lock (ledger)
                outstanding = ledger.Values.Where(e => !active.ContainsKey(e.Id) &&
                    e.State is "Sending" or "BytesWritten").ToArray();
            foreach (var pending in outstanding) await Recover(pending);
            if (DateTime.UtcNow >= nextHeartbeat)
            {
                await Post<JsonElement>("heartbeat", new { agentVersion = Version, hostname = Environment.MachineName });
                nextHeartbeat = DateTime.UtcNow.AddSeconds(heartbeat);
            }
            // Claims can all target one printer. Budget 60 of the 90 lease seconds
            // for queued work, including a possible cooldown from the last poll.
            int busiest = printers.Values.Select(p => p.Pending).DefaultIfEmpty().Max();
            int capacity = Math.Max(1, 60_000 / (cooldownMs + 1_000));
            int maxJobs = Math.Min(5, capacity - busiest);
            if (maxJobs > 0)
            {
                var batch = await Post<Batch>("jobs/claim", new { maxJobs });
                foreach (var ticket in batch.Jobs.Concat(batch.TestTickets))
                {
                    var id = ticket.JobId ?? ticket.TestId ?? throw new InvalidDataException("Missing ticket ID.");
                    if (active.ContainsKey(id)) continue;
                    var key = $"{ticket.PrinterHost}:{ticket.PrinterPort}";
                    if (!printers.TryGetValue(key, out var printer))
                        printers[key] = printer = new PrinterQueue();
                    printer.Pending++;
                    printer.Tail = Send(ticket, id, printer, printer.Tail);
                    active.Add(id, (printer, printer.Tail));
                }
            }
            if (once) await Task.WhenAll(active.Values.Select(item => item.Work));
        }
        catch (Exception ex) when (!once && ex is HttpRequestException or TaskCanceledException)
        {
            Console.Error.WriteLine($"Bridge request failed: {ex.Message}");
        }
        if (!once) await Task.Delay(TimeSpan.FromSeconds(poll));
    } while (!once);
    return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine(ex.Message);
    return 1;
}

record Device(Guid DeviceId, string DeviceName, Guid RestaurantId, string RestaurantName, string DeviceToken,
    int PollIntervalSeconds, int HeartbeatIntervalSeconds, string? ServerUrl);
record Entry(Guid Id, bool Test, Guid? LeaseToken, Guid TransportAttemptId, string State, int Bytes);
record Batch(Ticket[] Jobs, Ticket[] TestTickets);
record Ticket(Guid? JobId, Guid? TestId, Guid? LeaseToken, string PrinterHost, int PrinterPort,
    byte[] PayloadBase64, string PayloadSha256);

sealed class PrinterQueue
{
    public Task Tail { get; set; } = Task.CompletedTask;
    public int Pending { get; set; }
    public long? FinishedAt { get; set; }
}
