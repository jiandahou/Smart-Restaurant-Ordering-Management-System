using DineFlow.Infrastructure.Printing;
using Xunit;

namespace DineFlow.Tests;

public class StarCloudPrntStatusParserTests
{
    [Theory]
    [InlineData("200 OK", "23 86 00 00 00 00 00 00 00", "Ready", true)]
    [InlineData("211 Paper Near End", null, "Paper near end", true)]
    [InlineData("410 Out of Paper", "malformed", "Out of paper", false)]
    [InlineData("420 Cover Open", null, "Cover open", false)]
    [InlineData("430 Cutter Error", null, "Cutter error", false)]
    [InlineData("500", null, "Printer error 500", false)]
    [InlineData(null, "238600000008000000", "Out of paper", false)]
    [InlineData(null, "23 86 00 00 00 04 00 00 00", "Paper near end", true)]
    [InlineData(null, "23 86 20 00 00 00 00 00 00", "Cover open", false)]
    [InlineData(null, "23 86 00 08 00 00 00 00 00", "Cutter error", false)]
    [InlineData(null, "23 86 00 00 04 00 00 00 00", "Paper jam", false)]
    [InlineData(null, "23 86 08 00 00 00 00 00 00", "Printer offline", false)]
    public void Status(string? code, string? raw, string summary, bool ready)
    {
        var status = StarCloudPrntStatusParser.Parse(code, raw);
        Assert.Equal(summary, status.Summary);
        Assert.Equal(ready, status.IsReadyToPrint);
        Assert.Equal(summary == "Paper near end", status.PaperLow);
        Assert.Equal(summary == "Out of paper", status.PaperEmpty);
        Assert.Equal(summary == "Cover open", status.CoverOpen);
        Assert.Equal(summary == "Cutter error", status.CutterError);
        Assert.Equal(summary == "Paper jam", status.PaperJam);
        Assert.False(StarCloudPrntStatusParser.Parse(code, raw, true).IsReadyToPrint);
    }

    [Theory]
    [InlineData("aa-bb-cc-dd-ee-ff", "AA:BB:CC:DD:EE:FF")]
    [InlineData("AABBCCDDEEFF", "AA:BB:CC:DD:EE:FF")]
    [InlineData("aa:bb:cc:dd:ee:ff", "AA:BB:CC:DD:EE:FF")]
    [InlineData("aa:bb", null)]
    [InlineData("aa:bb:cc:dd:ee:gg", null)]
    public void Mac(string value, string? expected) =>
        Assert.Equal(expected, StarCloudPrntStatusParser.NormalizeMac(value));
}
