namespace DineFlow.Infrastructure.Printing;

public sealed record StarCloudPrntStatus(bool PaperLow, bool PaperEmpty, bool CoverOpen, bool CutterError,
    bool PaperJam, bool PrintingInProgress, bool IsReadyToPrint, string Summary);

public static class StarCloudPrntStatusParser
{
    public static int? Code(string? value)
    {
        var text = value?.TrimStart();
        return text is { Length: >= 3 } && text[..3].All(char.IsAsciiDigit) &&
            (text.Length == 3 || !char.IsAsciiDigit(text[3])) ? int.Parse(text[..3]) : null;
    }

    public static string? NormalizeMac(string? value)
    {
        var hex = value?.Trim().Replace(":", "").Replace("-", "").Replace(".", "").ToUpperInvariant();
        if (hex is not { Length: 12 } || !hex.All(char.IsAsciiHexDigit)) return null;
        return string.Join(":", Enumerable.Range(0, 6).Select(i => hex.Substring(i * 2, 2)));
    }

    public static StarCloudPrntStatus Parse(string? statusCode, string? status, bool printingInProgress = false)
    {
        var code = Code(statusCode);
        var hex = string.Concat((status ?? "").Where(c => !char.IsWhiteSpace(c)));
        // Star automatic status with two header bytes. Ignore malformed or truncated packets.
        byte[] raw = hex.Length is >= 18 and <= 128 && hex.Length % 2 == 0 && hex.All(char.IsAsciiHexDigit)
            ? Convert.FromHexString(hex) : [];
        bool Bit(int index, int mask) => raw.Length > index && (raw[index] & mask) != 0;
        bool low = code == 211 || Bit(5, 0x06);
        bool empty = code == 410 || Bit(5, 0x08);
        bool cover = code == 420 || Bit(2, 0x20);
        bool cutter = code == 430 || Bit(3, 0x08);
        bool jam = Bit(4, 0x04) || statusCode?.Contains("jam", StringComparison.OrdinalIgnoreCase) == true;
        string? error = empty ? "Out of paper" : cover ? "Cover open" : cutter ? "Cutter error" :
            jam ? "Paper jam" : Bit(2, 0x08) ? "Printer offline" :
            code is >= 400 and < 600 ? $"Printer error {code}" : null;
        return new(low, empty, cover, cutter, jam, printingInProgress, error == null && !printingInProgress,
            error ?? (printingInProgress ? "Printing" : low ? "Paper near end" : "Ready"));
    }
}
