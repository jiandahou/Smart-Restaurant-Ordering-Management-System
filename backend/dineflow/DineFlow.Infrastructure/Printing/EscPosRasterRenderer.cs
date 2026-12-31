using System.Buffers.Binary;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Configuration;
using SkiaSharp;

namespace DineFlow.Infrastructure.Printing;

public sealed record RasterTicket(int PaperWidthMm, IEnumerable<string> Lines,
    bool CutPaper = true, bool BeepOnPrint = false, bool OpenCashDrawer = false);

public sealed record RasterPayload(byte[] Bytes)
{
    public string PayloadSha256 { get; } = Convert.ToHexString(SHA256.HashData(Bytes)).ToLowerInvariant();
}

public interface IEscPosRasterRenderer
{
    RasterPayload RenderKitchenTicket(RasterTicket ticket);
    RasterPayload RenderReceipt(RasterTicket ticket);
    RasterPayload RenderTestTicket(PrintStation station);
    byte[] RenderTicketPng(RasterTicket ticket);
    byte[] RenderTestTicketPng(PrintStation station);
    RasterPayload RenderStarPrntRaster(RasterTicket ticket);
    RasterPayload RenderTestTicketStarPrnt(PrintStation station);
    byte[] RenderPreviewPng(RasterTicket ticket);
}

public sealed class EscPosRasterRenderer(IConfiguration? configuration = null) : IEscPosRasterRenderer, IDisposable
{
    private readonly Lazy<SKTypeface> _face = new(() => FindFont(configuration?["Printing:RasterFontPath"]));

    private static SKTypeface FindFont(string? path)
    {
        string?[] paths = [
            path, "/System/Library/Fonts/STHeiti Medium.ttc", "/Library/Fonts/Hiragino Sans GB.ttc",
            "/System/Library/Fonts/Hiragino Sans GB.ttc", "/Library/Fonts/Arial Unicode.ttf",
            "/System/Library/Fonts/Supplemental/Arial Unicode.ttf", "/Library/Fonts/PingFang.ttc",
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            @"C:\Windows\Fonts\msyh.ttc", @"C:\Windows\Fonts\simsun.ttc", @"C:\Windows\Fonts\seguisym.ttf"
        ];
        foreach (var file in paths)
        {
            if (!File.Exists(file) || SKTypeface.FromFile(file) is not { } face) continue;
            using var font = new SKFont(face, 24);
            if (font.ContainsGlyph('中') && font.ContainsGlyph('A')) return face;
            face.Dispose();
        }
        return SKFontManager.Default.MatchCharacter('中')
            ?? throw new InvalidOperationException("Install a CJK font or configure Printing:RasterFontPath.");
    }

    public void Dispose()
    {
        if (_face.IsValueCreated) _face.Value.Dispose();
    }

    public RasterPayload RenderTestTicket(PrintStation station) => RenderKitchenTicket(TestTicket(station));
    public byte[] RenderTestTicketPng(PrintStation station) => RenderTicketPng(TestTicket(station));
    public RasterPayload RenderTestTicketStarPrnt(PrintStation station) => RenderStarPrntRaster(TestTicket(station));

    private static RasterTicket TestTicket(PrintStation station) => new(
        station.PaperWidthMm,
        [
            station.StationRole.ToUpperInvariant(),
            "TEST",
            station.Mode == "StarCloudPrnt" ? "Star CloudPRNT Check" : "Print Bridge Check",
            $"Paper {station.PaperWidthMm}mm",
            station.Name,
            "------------------------",
            "1 x 中文测试 · English 123",
            "Order note: If readable, raster OK"
        ],
        station.CutPaper, station.BeepOnPrint, station.OpenCashDrawer);

    public RasterPayload RenderReceipt(RasterTicket ticket) => RenderKitchenTicket(ticket);

    private enum LineStyle { Normal, Header, ServiceCode, Centered, Divider, Item, Alert, Reprint, Meta }

    private static LineStyle ClassifyLine(string text, int lineIndex)
    {
        if (text.StartsWith("---", StringComparison.Ordinal) || text.StartsWith("===", StringComparison.Ordinal))
            return LineStyle.Divider;
        if (text.StartsWith("!", StringComparison.Ordinal))
            return LineStyle.Alert;
        if (text.StartsWith("*** REPRINT", StringComparison.OrdinalIgnoreCase))
            return LineStyle.Reprint;
        if (lineIndex == 0) return LineStyle.Header;
        if (lineIndex == 1) return LineStyle.ServiceCode;
        if (lineIndex == 2) return LineStyle.Centered;
        if ((text.StartsWith("Order ", StringComparison.Ordinal) && text.Contains("/ Rev ", StringComparison.Ordinal))
            || text.StartsWith("Printed ", StringComparison.Ordinal))
            return LineStyle.Meta;
        if (text.Contains(" x ", StringComparison.Ordinal) && text.Length > 3 && char.IsDigit(text[0]))
            return LineStyle.Item;
        return LineStyle.Normal;
    }

    // Preview and wire format share the same thresholded 1-bit pixels.
    private (int Width, byte[] Rows) Rasterize(RasterTicket ticket)
    {
        int width = ticket.PaperWidthMm switch
        {
            58 => 384, 80 => 576, _ => throw new ArgumentOutOfRangeException(nameof(ticket))
        };
        int margin = 12;
        int contentWidth = width - margin * 2;
        var rawLines = ticket.Lines.SelectMany(x => x.Replace("\r", "").Split('\n')).ToList();
        using var output = new MemoryStream();
        using var paint = new SKPaint { Color = SKColors.Black, IsAntialias = true };

        void EmitBitmapRows(SKBitmap bitmap)
        {
            var pixels = bitmap.GetPixelSpan();
            for (int y = 0; y < bitmap.Height; y++)
            {
                int rowStart = y * bitmap.Width;
                for (int x = 0; x < bitmap.Width; x += 8)
                {
                    int value = 0;
                    for (int bit = 0; bit < 8; bit++)
                        if (pixels[rowStart + x + bit] < 168) value |= 128 >> bit;
                    output.WriteByte((byte)value);
                }
            }
        }

        void DrawTextBand(string text, float size, int height, int baselineY, SKTextAlign align, bool bold, bool inverted)
        {
            using var font = new SKFont(_face.Value, size) { Embolden = bold };
            using var band = new SKBitmap(width, height, SKColorType.Gray8, SKAlphaType.Opaque);
            using var canvas = new SKCanvas(band);
            canvas.Clear(inverted ? SKColors.Black : SKColors.White);
            paint.Color = inverted ? SKColors.White : SKColors.Black;
            float x = align switch
            {
                SKTextAlign.Center => width / 2f,
                SKTextAlign.Right => width - margin,
                _ => margin
            };
            canvas.DrawText(text, x, baselineY, align, font, paint);
            EmitBitmapRows(band);
        }

        void DrawDivider(bool heavy)
        {
            int h = heavy ? 14 : 12;
            using var band = new SKBitmap(width, h, SKColorType.Gray8, SKAlphaType.Opaque);
            using var canvas = new SKCanvas(band);
            canvas.Clear(SKColors.White);
            paint.Color = SKColors.Black;
            if (heavy)
            {
                canvas.DrawRect(margin, 5, contentWidth, 4, paint);
            }
            else
            {
                for (int x = margin; x < width - margin; x += 14)
                    canvas.DrawRect(x, 5, Math.Min(8, width - margin - x), 2, paint);
            }
            EmitBitmapRows(band);
        }

        List<string> Wrap(string text, SKFont font, float maxWidth)
        {
            if (string.IsNullOrEmpty(text)) return [""];
            // Tokenize into English/ASCII word chunks, whitespace, and individual CJK/other runes
            // so Latin words never split mid-word while Chinese still wraps freely at any character.
            List<string> tokens = [];
            var word = new StringBuilder();
            void FlushWord()
            {
                if (word.Length == 0) return;
                tokens.Add(word.ToString());
                word.Clear();
            }
            foreach (var rune in text.EnumerateRunes())
            {
                int cp = rune.Value;
                bool isAsciiWord = cp is (>= '0' and <= '9') or (>= 'A' and <= 'Z') or (>= 'a' and <= 'z')
                    or '\'' or '-' or '_' or '.' or ',' or '/' or ':' or '!' or '?' or '(' or ')';
                if (isAsciiWord)
                {
                    word.Append(rune.ToString());
                }
                else
                {
                    FlushWord();
                    tokens.Add(rune.ToString());
                }
            }
            FlushWord();

            List<string> lines = [];
            var line = new StringBuilder();
            float used = 0;

            void AppendHardWrapped(string token)
            {
                foreach (var rune in token.EnumerateRunes())
                {
                    var glyph = rune.ToString();
                    float adv = font.MeasureText(glyph);
                    if (line.Length > 0 && used + adv > maxWidth)
                    {
                        lines.Add(line.ToString().TrimEnd());
                        line.Clear();
                        used = 0;
                    }
                    line.Append(glyph);
                    used += adv;
                }
            }

            foreach (var token in tokens)
            {
                if (line.Length == 0 && token == " ") continue;
                float advance = font.MeasureText(token);
                if (line.Length > 0 && used + advance > maxWidth)
                {
                    lines.Add(line.ToString().TrimEnd());
                    line.Clear();
                    used = 0;
                    if (token == " ") continue;
                }
                if (advance > maxWidth)
                {
                    AppendHardWrapped(token);
                }
                else
                {
                    line.Append(token);
                    used += advance;
                }
            }
            if (line.Length > 0) lines.Add(line.ToString().TrimEnd());
            return lines.Count > 0 ? lines : [""];
        }

        for (int idx = 0; idx < rawLines.Count; idx++)
        {
            var text = rawLines[idx];
            var style = ClassifyLine(text, idx);
            if (style == LineStyle.Divider)
            {
                DrawDivider(heavy: idx <= 6);
                continue;
            }

            float fontSize = style switch
            {
                LineStyle.ServiceCode => ticket.PaperWidthMm == 58 ? 42 : 52,
                LineStyle.Header => ticket.PaperWidthMm == 58 ? 24 : 28,
                LineStyle.Item => ticket.PaperWidthMm == 58 ? 24 : 28,
                LineStyle.Alert or LineStyle.Reprint => ticket.PaperWidthMm == 58 ? 22 : 26,
                LineStyle.Meta => ticket.PaperWidthMm == 58 ? 18 : 20,
                _ => ticket.PaperWidthMm == 58 ? 21 : 24
            };
            int bandHeight = style switch
            {
                LineStyle.ServiceCode => ticket.PaperWidthMm == 58 ? 52 : 64,
                LineStyle.Header or LineStyle.Reprint => 38,
                LineStyle.Item => 38,
                LineStyle.Alert => 40,
                LineStyle.Meta => 28,
                _ => 33
            };
            int baselineY = style switch
            {
                LineStyle.ServiceCode => ticket.PaperWidthMm == 58 ? 41 : 50,
                LineStyle.Meta => 21,
                _ => (int)(bandHeight * 0.74f)
            };
            bool bold = style is LineStyle.Header or LineStyle.ServiceCode or LineStyle.Item or LineStyle.Alert or LineStyle.Reprint
                || text.StartsWith("Order note:", StringComparison.OrdinalIgnoreCase);
            bool inverted = style is LineStyle.Alert or LineStyle.Reprint;
            var align = style is LineStyle.Header or LineStyle.ServiceCode or LineStyle.Centered or LineStyle.Reprint
                ? SKTextAlign.Center
                : SKTextAlign.Left;

            using var measureFont = new SKFont(_face.Value, fontSize) { Embolden = bold };
            var wrapped = Wrap(text, measureFont, contentWidth - (inverted ? 8 : 0));
            foreach (var part in wrapped)
                DrawTextBand(part, fontSize, bandHeight, baselineY, align, bold, inverted);
        }

        return (width, output.ToArray());
    }

    public RasterPayload RenderKitchenTicket(RasterTicket ticket)
    {
        var (width, rows) = Rasterize(ticket);
        int stride = width / 8;
        using var stream = new MemoryStream();
        stream.Write([27, 64]);
        if (ticket.BeepOnPrint) stream.Write([27, 66, 2, 4]);
        for (int i = 0; i < rows.Length; i += stride * 128)
        {
            int size = Math.Min(stride * 128, rows.Length - i);
            stream.Write([29, 118, 48, 0, (byte)stride, 0, (byte)(size / stride), 0]);
            stream.Write(rows, i, size);
        }
        stream.Write([27, 100, 5]);
        if (ticket.CutPaper) stream.Write([29, 86, 65, 0]);
        if (ticket.OpenCashDrawer) stream.Write([27, 112, 0, 25, 250]);
        return new(stream.ToArray());
    }

    public byte[] RenderPreviewPng(RasterTicket ticket)
    {
        var (width, rows) = Rasterize(ticket);
        using var bitmap = new SKBitmap(width, rows.Length * 8 / width, SKColorType.Gray8, SKAlphaType.Opaque);
        var pixels = bitmap.GetPixelSpan();
        for (int i = 0; i < pixels.Length; i++)
            pixels[i] = (rows[i / 8] & (128 >> (i % 8))) == 0 ? (byte)255 : (byte)0;
        using var png = bitmap.Encode(SKEncodedImageFormat.Png, 100);
        return png.ToArray();
    }

    public RasterPayload RenderStarPrntRaster(RasterTicket ticket)
    {
        var (width, rows) = Rasterize(ticket);
        int stride = width / 8;
        using var stream = new MemoryStream();
        stream.Write([27, 64]);
        if (ticket.BeepOnPrint) stream.Write([27, 29, 7, 1, 2, 2]);
        for (int i = 0; i < rows.Length; i += stride * 128)
        {
            int size = Math.Min(stride * 128, rows.Length - i);
            stream.Write([27, 29, 83, 1, (byte)stride, 0, (byte)(size / stride), 0, 0]);
            stream.Write(rows, i, size);
        }
        stream.Write([27, 100, 4]);
        if (ticket.CutPaper) stream.Write([27, 100, 2]);
        if (ticket.OpenCashDrawer) stream.WriteByte(7);
        return new(stream.ToArray());
    }

    // Skia encodes Gray8 previews at eight bits. Keep the wire PNG packed at one bit.
    public byte[] RenderTicketPng(RasterTicket ticket)
    {
        var (width, rows) = Rasterize(ticket);
        int stride = width / 8;
        using var png = new MemoryStream();
        png.Write([137, 80, 78, 71, 13, 10, 26, 10]);
        byte[] header = new byte[13];
        BinaryPrimitives.WriteInt32BigEndian(header, width);
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4), rows.Length / stride);
        header[8] = 1;
        Chunk("IHDR"u8, header);
        using var compressed = new MemoryStream();
        using (var zlib = new ZLibStream(compressed, CompressionLevel.Fastest, true))
        {
            for (int i = 0; i < rows.Length; i += stride)
            {
                zlib.WriteByte(0); // No filter. Grayscale PNG uses zero for black.
                for (int j = i; j < i + stride; j++) rows[j] = (byte)~rows[j];
                zlib.Write(rows, i, stride);
            }
        }
        Chunk("IDAT"u8, compressed.ToArray());
        Chunk("IEND"u8, []);
        return png.ToArray();

        void Chunk(ReadOnlySpan<byte> name, ReadOnlySpan<byte> data)
        {
            Span<byte> word = stackalloc byte[4];
            BinaryPrimitives.WriteInt32BigEndian(word, data.Length);
            png.Write(word);
            int start = (int)png.Position;
            png.Write(name);
            png.Write(data);
            uint crc = uint.MaxValue;
            foreach (byte value in png.GetBuffer().AsSpan(start, 4 + data.Length))
            {
                crc ^= value;
                for (int bit = 0; bit < 8; bit++)
                    crc = (crc >> 1) ^ ((crc & 1) == 0 ? 0u : 0xedb88320u);
            }
            BinaryPrimitives.WriteUInt32BigEndian(word, ~crc);
            png.Write(word);
        }
    }
}
