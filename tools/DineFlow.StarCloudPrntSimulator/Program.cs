using System.Net.Http.Json;
using System.Text.Json;

const string png = "image/png", star = "application/vnd.star.starprnt";
string Option(string key, string fallback)
{
    int index = Array.IndexOf(args, "--" + key);
    return index < 0 ? fallback : args.ElementAtOrDefault(index + 1) ?? "";
}

var mac = Option("mac", "02:00:00:00:00:01");
var model = Option("model", "mC-Print3");
var firmware = Option("firmware", "3.0");
var mediaTypes = Option("media-types", $"{png},{star}").ToLowerInvariant()
    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
var fault = Option("fault", "none");
if (!Uri.TryCreate(Option("url", ""), UriKind.Absolute, out var url) || url.Scheme is not ("http" or "https") ||
    !int.TryParse(Option("poll-seconds", "3"), out var seconds) || seconds is < 1 or > 86400 ||
    !int.TryParse(Option("cycles", "0"), out var cycles) || cycles < 0 || mediaTypes.Length == 0 ||
    fault is not ("none" or "paper-empty" or "paper-low" or "cover-open" or "cutter-error" or
        "download-fail" or "media-reject" or "drop-delete" or "error-after-get"))
{
    Console.Error.WriteLine("Usage: --url <serverUrl> [--mac <mac>] [--model <name>] [--firmware <version>] " +
        "[--poll-seconds <n>] [--media-types <csv>] [--out <dir>] [--once | --cycles <n>] " +
        "[--fault none|paper-empty|paper-low|cover-open|cutter-error|download-fail|media-reject|drop-delete|error-after-get]");
    return args.Contains("--help") ? 0 : 2;
}
if (args.Contains("--once")) cycles = 1;
var (statusCode, status) = fault switch
{
    "paper-empty" => ("410 Out of Paper", "23 86 00 00 00 08 00 00 00"),
    "paper-low" => ("211 Paper Near End", "23 86 00 00 00 04 00 00 00"),
    "cover-open" => ("420 Cover Open", "23 86 20 00 00 00 00 00 00"),
    "cutter-error" => ("430 Cutter Error", "23 86 00 08 00 00 00 00 00"),
    _ => ("200 OK", "23 86 00 00 00 00 00 00 00")
};
var info = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
{
    ["ClientType"] = model, ["ClientVersion"] = firmware,
    ["GetPollInterval"] = seconds.ToString(), ["Encodings"] = string.Join(';', mediaTypes)
};
using var client = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });
string[] requests = [];
for (int i = 0; cycles == 0 || i < cycles; i++)
{
    try { await Cycle(); }
    catch (Exception ex)
    {
        // Exceptions can contain the credential-bearing server URL.
        Console.Error.WriteLine($"Cycle failed ({ex.GetType().Name}, HTTP {(ex as HttpRequestException)?.StatusCode}).");
        if (cycles != 0) return 1;
    }
    if (cycles == 0 || i + 1 < cycles) await Task.Delay(TimeSpan.FromSeconds(seconds));
}
return 0;

async Task Cycle()
{
    var clientAction = requests.Select(request => new { request, result = info[request] }).ToArray();
    using var poll = await client.PostAsJsonAsync(url, new
    {
        printerMAC = mac, statusCode, status, printingInProgress = false, mediaTypes, clientAction
    });
    poll.EnsureSuccessStatusCode();
    var offer = await poll.Content.ReadFromJsonAsync<JsonElement>();
    requests = offer.TryGetProperty("clientAction", out var actions) && actions.ValueKind == JsonValueKind.Array
        ? actions.EnumerateArray().Select(a => a.GetProperty("request").GetString()!).Where(info.ContainsKey).ToArray() : [];
    if (!offer.GetProperty("jobReady").GetBoolean())
    {
        Console.WriteLine($"{statusCode}, no job");
        return;
    }

    string token = offer.GetProperty("jobToken").GetString()!;
    string type = offer.GetProperty("mediaTypes").EnumerateArray().Select(t => t.GetString())
        .First(t => t is png or star && mediaTypes.Contains(t))!;
    string query = $"?mac={Uri.EscapeDataString(mac)}&type={Uri.EscapeDataString(type)}&token={Uri.EscapeDataString(token)}";
    string code = fault switch
    {
        "download-fail" => "520 Download Timeout",
        "media-reject" => "510 Media Compatibility Error",
        "error-after-get" => "410 Out of Paper",
        _ => "200 OK"
    };
    if (fault is not ("download-fail" or "media-reject"))
    {
        using var response = await client.GetAsync(new Uri(url, query));
        response.EnsureSuccessStatusCode();
        if (response.Content.Headers.ContentType?.MediaType != type) throw new InvalidDataException();
        var bytes = await response.Content.ReadAsByteArrayAsync();
        var output = Directory.CreateDirectory(Option("out", "tickets")).FullName;
        var file = Path.Combine(output, $"{DateTime.UtcNow:yyyyMMdd-HHmmssfff}-{Guid.NewGuid():N}");
        var headers = response.Headers.Where(h => h.Key.StartsWith("X-Star-", StringComparison.OrdinalIgnoreCase))
            .ToDictionary(h => h.Key, h => string.Join(", ", h.Value));
        var note = type == star ? Decode(bytes) : "PNG";
        await File.WriteAllBytesAsync(file + (type == png ? ".png" : ".starprnt"), bytes);
        await File.WriteAllTextAsync(file + ".json", JsonSerializer.Serialize(new
        {
            mac, model, firmware, statusCode, fault, type, headers, note, size = bytes.Length
        }, new JsonSerializerOptions { WriteIndented = true }));
        Console.WriteLine($"Saved {note}");
        if (fault == "drop-delete") return;
    }
    using var ack = await client.DeleteAsync(new Uri(url, query + "&code=" + Uri.EscapeDataString(code)));
    ack.EnsureSuccessStatusCode();
    Console.WriteLine($"DELETE {code}");
}

static string Decode(ReadOnlySpan<byte> data)
{
    if (!data.StartsWith("\u001b@"u8)) throw new InvalidDataException();
    data = data[2..];
    bool beep = data.StartsWith("\u001b\u001d\a\u0001\u0002\u0002"u8);
    if (beep) data = data[6..];
    int bands = 0, width = 0, height = 0;
    while (data.Length >= 9 && data.StartsWith("\u001b\u001dS\u0001"u8))
    {
        int stride = data[4] + 256 * data[5], rows = data[6] + 256 * data[7];
        if (stride is not (48 or 72) || rows is < 1 or > 128 || data[8] != 0 || data.Length < 9 + stride * rows)
            throw new InvalidDataException();
        width = stride * 8;
        height += rows;
        bands++;
        data = data[(9 + stride * rows)..];
    }
    if (bands == 0 || !data.StartsWith("\u001bd\u0004"u8)) throw new InvalidDataException();
    return $"StarPRNT {width}x{height}, {bands} bands, buzzer={beep}, cut={data[3..].StartsWith("\u001bd\u0002"u8)}, drawer={data[^1] == 7}";
}
