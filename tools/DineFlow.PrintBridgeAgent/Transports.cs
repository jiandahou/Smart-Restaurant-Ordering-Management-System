using System.ComponentModel;
using System.Diagnostics;
using System.IO.Ports;
using System.Net.Sockets;
using System.Runtime.InteropServices;

static class Transports
{
    internal static bool IsDeviceError(Exception ex) => ex is IOException or UnauthorizedAccessException
        or ArgumentException or InvalidOperationException or Win32Exception or OperationCanceledException
        or TimeoutException or NotSupportedException;

    internal static async Task Send(Ticket ticket, Func<Task> begin, Action<int> progress)
    {
        var host = ticket.PrinterHost;
        var port = ticket.PrinterPort;
        var bytes = ticket.PayloadBase64;
        if (string.IsNullOrWhiteSpace(host) || host.Any(char.IsControl) || host.TrimStart().StartsWith('-'))
            throw new ArgumentException("Invalid printer address.");

        async Task Write(Stream stream, int chunk, int delay, CancellationToken token)
        {
            for (int offset = 0; offset < bytes.Length; offset += chunk)
            {
                if (offset > 0) await Task.Delay(delay, token);
                var size = Math.Min(chunk, bytes.Length - offset);
                await stream.WriteAsync(bytes.AsMemory(offset, size), token);
                progress(size);
            }
            await stream.FlushAsync(token);
        }

        switch (ticket.Kind.ToLowerInvariant())
        {
            case "tcp9100":
            {
                using var tcp = new TcpClient { NoDelay = true };
                using var connect = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                await tcp.ConnectAsync(host, port, connect.Token);
                await begin();
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
                using var stream = tcp.GetStream();
                await Write(stream, 2048, 15, timeout.Token);
                try { tcp.Client.Shutdown(SocketShutdown.Send); }
                catch (SocketException) { /* The printer may already have closed its end. */ }
                await Task.Delay(250);
                return;
            }
            case "serialbluetooth":
            {
                using var serial = new SerialPort(host, port > 0 ? port : 9600, Parity.None, 8, StopBits.One)
                {
                    WriteTimeout = 10_000, DtrEnable = true, RtsEnable = true
                };
                serial.Open();
                await begin();
                await Write(serial.BaseStream, 1024, 20, CancellationToken.None);
                await Task.Delay(300);
                return;
            }
            case "usb" when !OperatingSystem.IsWindows() && host.StartsWith("/dev/", StringComparison.Ordinal):
            {
                if (!Path.GetFullPath(host).StartsWith("/dev/", StringComparison.Ordinal) || !File.Exists(host))
                    throw new IOException($"Missing or invalid printer device: {host}");
                using var file = new FileStream(host, FileMode.Open, FileAccess.Write, FileShare.None);
                await begin();
                await Write(file, 2048, 10, CancellationToken.None);
                await Task.Delay(250);
                return;
            }
            case "usb" when OperatingSystem.IsWindows():
                await WindowsRaw.Send(host, bytes, begin, progress);
                return;
            case "usb":
                await Cups("lpstat", ["-p", host]);
                await begin();
                await Cups("lp", ["-d", host, "-o", "raw"], bytes, progress);
                return;
            default:
                throw new ArgumentException($"Unsupported transport: {ticket.Kind}");
        }
    }

    private static async Task<string> Cups(string command, string[] args, byte[]? input = null, Action<int>? progress = null)
    {
        var info = new ProcessStartInfo("/usr/bin/" + command)
        {
            UseShellExecute = false, RedirectStandardInput = input != null,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        info.Environment["LC_ALL"] = "C";
        foreach (var arg in args) info.ArgumentList.Add(arg);
        using var process = Process.Start(info) ?? throw new IOException($"Could not start {command}.");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var output = process.StandardOutput.ReadToEndAsync(timeout.Token);
        var error = process.StandardError.ReadToEndAsync(timeout.Token);
        try
        {
            if (input != null)
            {
                await process.StandardInput.BaseStream.WriteAsync(input, timeout.Token);
                progress?.Invoke(input.Length);
                process.StandardInput.Close();
            }
            await process.WaitForExitAsync(timeout.Token);
            var result = await output;
            var detail = (await error).Trim();
            if (process.ExitCode != 0) throw new IOException($"{command} exited {process.ExitCode}: {detail}");
            return result;
        }
        finally
        {
            if (!process.HasExited) process.Kill();
        }
    }

    internal static async Task ListDevices()
    {
        void List(Func<IEnumerable<string>> get)
        {
            try
            {
                foreach (var item in get().Order().DefaultIfEmpty("(none detected)"))
                    Console.WriteLine($"  {item}");
            }
            catch (Exception ex) when (IsDeviceError(ex)) { Console.WriteLine($"  {ex.Message}"); }
        }

        Console.WriteLine("Serial / Bluetooth ports");
        var ports = new SortedSet<string>();
        try { ports.UnionWith(SerialPort.GetPortNames()); }
        catch (Exception ex) when (IsDeviceError(ex)) { Console.WriteLine($"  {ex.Message}"); }
        string[] patterns = OperatingSystem.IsMacOS() ? ["cu.*"] :
            OperatingSystem.IsLinux() ? ["rfcomm*", "ttyUSB*", "ttyACM*"] : [];
        List(() => ports.Union(patterns.SelectMany(pattern => Directory.GetFiles("/dev", pattern))));
        Console.WriteLine("Raw USB printers");
        List(() => OperatingSystem.IsLinux() && Directory.Exists("/dev/usb") ? Directory.GetFiles("/dev/usb", "lp*") : []);
        Console.WriteLine("OS printer queues");
        if (OperatingSystem.IsWindows())
            Console.WriteLine("  See Settings > Printers & scanners for installed queue names.");
        else
        {
            try
            {
                var status = await Cups("lpstat", ["-p"]);
                List(() => status.Split('\n').Where(line => line.StartsWith("printer ", StringComparison.Ordinal))
                    .Select(line => line.Split(' ')[1]));
            }
            catch (Exception ex) when (IsDeviceError(ex)) { Console.WriteLine($"  {ex.Message}"); }
        }
    }
}

static class WindowsRaw
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DocInfo
    {
        public string Name;
        public string? OutputFile;
        public string DataType;
    }

    private const string Spooler = "winspool.drv";
    [DllImport(Spooler, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
    [DllImport(Spooler, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint StartDocPrinter(IntPtr handle, uint level, ref DocInfo info);
    [DllImport(Spooler, SetLastError = true)]
    private static extern bool StartPagePrinter(IntPtr handle);
    [DllImport(Spooler, SetLastError = true)]
    private static extern bool WritePrinter(IntPtr handle, byte[] data, int count, out int written);
    [DllImport(Spooler, SetLastError = true)]
    private static extern bool EndPagePrinter(IntPtr handle);
    [DllImport(Spooler, SetLastError = true)]
    private static extern bool EndDocPrinter(IntPtr handle);
    [DllImport(Spooler, SetLastError = true)]
    private static extern bool AbortPrinter(IntPtr handle);
    [DllImport(Spooler, SetLastError = true)]
    private static extern bool ClosePrinter(IntPtr handle);

    internal static async Task Send(string host, byte[] bytes, Func<Task> begin, Action<int> progress)
    {
        static void Check(bool success)
        {
            if (!success) throw new Win32Exception(Marshal.GetLastWin32Error());
        }

        Check(OpenPrinter(host, out var handle, IntPtr.Zero));
        try
        {
            await begin();
            var doc = new DocInfo { Name = "DineFlow ticket", DataType = "RAW" };
            Check(StartDocPrinter(handle, 1, ref doc) != 0);
            try
            {
                Check(StartPagePrinter(handle));
                var buffer = new byte[2048];
                for (int offset = 0; offset < bytes.Length;)
                {
                    var count = Math.Min(buffer.Length, bytes.Length - offset);
                    Array.Copy(bytes, offset, buffer, 0, count);
                    Check(WritePrinter(handle, buffer, count, out var written));
                    if (written <= 0 || written > count) throw new IOException("Invalid spooler write count.");
                    progress(written);
                    offset += written;
                }
                Check(EndPagePrinter(handle));
                Check(EndDocPrinter(handle));
            }
            catch
            {
                AbortPrinter(handle);
                throw;
            }
        }
        finally { ClosePrinter(handle); }
    }
}
