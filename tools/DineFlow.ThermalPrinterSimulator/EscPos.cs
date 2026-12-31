using System.Text;
using SkiaSharp;

record EscPos(byte[] Png, int RasterBands, int WidthDots, int HeightDots, int BeepCount,
    int CutCount, int CashDrawerPulses, bool Partial)
{
    public static EscPos Decode(byte[] bytes)
    {
        var text = new StringBuilder();
        int beep = 0, cut = 0, drawer = 0, width = 0, height = 0;
        bool partial = false;
        List<(int Offset, int Length, int Stride)> bands = [];
        int i = 0;
        while (i < bytes.Length)
        {
            int b = bytes[i++];
            if (b is not (27 or 29))
            {
                if (b is 10 or >= 32 and <= 126) text.Append((char)b);
                continue;
            }
            if (i == bytes.Length) { partial = true; break; }
            var cmd = bytes[i++];
            switch (b, cmd)
            {
                case (27, 64): break;
                case (27, 66): beep++; i += 2; break;
                case (27, 112): drawer++; i += 3; break;
                case (27, 100): i++; break;
                case (29, 86): cut++; i += i < bytes.Length && bytes[i] is 65 or 66 ? 2 : 1; break;
                case (29, 118):
                    if (i + 6 > bytes.Length || bytes[i] != 48) { partial = true; i = bytes.Length; break; }
                    int stride = bytes[i + 2] + 256 * bytes[i + 3];
                    int rows = bytes[i + 4] + 256 * bytes[i + 5];
                    i += 6;
                    if (stride is < 1 or > 512 || rows == 0) throw new InvalidDataException("Invalid raster dimensions.");
                    int size = Math.Min(stride * rows, bytes.Length - i);
                    partial |= size < stride * rows;
                    width = Math.Max(width, stride * 8);
                    height += (size + stride - 1) / stride;
                    if ((long)width * height > 64000000) throw new InvalidDataException("Ticket too large.");
                    bands.Add((i, size, stride));
                    i += size;
                    break;
            }
            partial |= i > bytes.Length;
        }
        width = width == 0 ? 576 : width;
        var lines = bands.Count == 0 ? text.ToString().TrimEnd().Split('\n').Take(2000).ToArray() : [];
        height = Math.Max(1, height + lines.Length * 32);
        using var bitmap = new SKBitmap(width, height, SKColorType.Gray8, SKAlphaType.Opaque);
        bitmap.Erase(SKColors.White);
        int y = 0;
        var pixels = bitmap.GetPixelSpan();
        foreach (var (offset, length, stride) in bands)
        {
            for (int j = 0; j < length; j++)
                for (int bit = 0; bit < 8; bit++)
                    if ((bytes[offset + j] & (128 >> bit)) != 0)
                        pixels[(y + j / stride) * width + j % stride * 8 + bit] = 0;
            y += (length + stride - 1) / stride;
        }
        if (lines.Length != 0)
        {
            using var canvas = new SKCanvas(bitmap);
            using var font = new SKFont(SKTypeface.Default, 22);
            using var paint = new SKPaint { Color = SKColors.Black };
            foreach (var line in lines)
            {
                canvas.DrawText(line, 6, y + 25, SKTextAlign.Left, font, paint);
                y += 32;
            }
        }
        using var png = bitmap.Encode(SKEncodedImageFormat.Png, 100);
        return new(png.ToArray(), bands.Count, width, height, beep, cut, drawer, partial);
    }
}
