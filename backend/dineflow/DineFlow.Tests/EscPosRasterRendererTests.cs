using DineFlow.Infrastructure.Printing;
using SkiaSharp;
using Xunit;

namespace DineFlow.Tests;

public class EscPosRasterRendererTests
{
    [Theory]
    [InlineData(80, 576)]
    [InlineData(58, 384)]
    public void BandsMatchPreview(int mm, int width)
    {
        using var renderer = new EscPosRasterRenderer();
        var ticket = new RasterTicket(mm, ["中文", "Kitchen", "标点，。！", "x2", "No peanuts"], true, true, true);
        var payload = renderer.RenderKitchenTicket(ticket);
        Assert.Equal(payload.PayloadSha256, renderer.RenderKitchenTicket(ticket).PayloadSha256);
        Assert.Equal(64, payload.PayloadSha256.Length);
        byte[] data = payload.Bytes;
        Assert.Equal(new byte[] { 27, 64, 27, 66, 2, 4 }, data[..6]);
        using var png = SKBitmap.Decode(renderer.RenderPreviewPng(ticket));
        Assert.Equal(width, png.Width);
        int i = 6, y = 0;
        while (data[i] == 29)
        {
            Assert.Equal(new byte[] { 29, 118, 48, 0, (byte)(width / 8), 0 }, data[i..(i + 6)]);
            int rows = data[i + 6] + 256 * data[i + 7];
            Assert.InRange(rows, 1, 128);
            i += 8;
            for (int row = 0; row < rows; row++, y++)
            {
                for (int x = 0; x < width; x++)
                    Assert.Equal((data[i + x / 8] & (128 >> (x % 8))) != 0, png.GetPixel(x, y).Red == 0);
                i += width / 8;
            }
        }
        Assert.Equal(png.Height, y);
        Assert.True(y > 128);
        Assert.Contains(data[14..(14 + width * 5)], x => x != 0);
        Assert.Contains(data[(14 + width * 5)..(14 + width * 10)], x => x != 0);
        Assert.Equal(new byte[] { 27, 100, 5, 29, 86, 65, 0, 27, 112, 0, 25, 250 }, data[i..]);
    }
}
