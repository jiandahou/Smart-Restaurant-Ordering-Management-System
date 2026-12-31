using System.Security.Cryptography;
using DineFlow.Infrastructure.Persistence;
using DineFlow.Infrastructure.Printing;
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Services.Printing;

public sealed class StarCloudPrntAuthService(AppDbContext db)
{
    public const string PathPrefix = "/api/printing/star-cloudprnt";
    public static readonly string[] MediaTypes = ["image/png", "application/vnd.star.starprnt"];

    public static string Rotate(PrintStation station, DateTime now)
    {
        var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
        station.CloudPrntTokenHash = PrintBridgeAuthService.Hash(token);
        station.CloudPrntTokenPrefix = token[..8];
        station.CloudPrntTokenRotatedAt = station.UpdatedAt = now;
        return $"{PathPrefix}/{token}";
    }

    public static void RedactPath(HttpContext context)
    {
        if (!context.Request.Path.StartsWithSegments(PathPrefix, out var tail)) return;
        var token = tail.Value?.Trim('/');
        if (token is { Length: 64 } && token.All(char.IsAsciiHexDigit))
            context.Items[typeof(StarCloudPrntAuthService)] = PrintBridgeAuthService.Hash(token);
        context.Request.Path = PathPrefix + "/redacted";
    }

    public async Task<PrintStation?> Authenticate(HttpContext context, CancellationToken ct)
    {
        if (context.Items[typeof(StarCloudPrntAuthService)] is not string hash) return null;
        var station = await db.PrintStations.SingleOrDefaultAsync(
            s => s.Mode == "StarCloudPrnt" && s.CloudPrntTokenHash == hash, ct);
        return station?.CloudPrntTokenHash is { } stored && CryptographicOperations.FixedTimeEquals(
            Convert.FromHexString(stored), Convert.FromHexString(hash)) ? station : null;
    }
}
