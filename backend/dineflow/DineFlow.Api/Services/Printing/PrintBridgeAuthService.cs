using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using DineFlow.Infrastructure.Persistence;
using DineFlow.Infrastructure.Printing;
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Services.Printing;

public sealed class PrintBridgeAuthService(AppDbContext db)
{
    public static string Hash(string token) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token)));

    public static string CodeHash(string code) =>
        Hash(code.Replace("-", "").Replace(" ", "").ToUpperInvariant());

    public async Task<PrintBridgeDevice?> Authenticate(HttpRequest request, CancellationToken ct)
    {
        if (!AuthenticationHeaderValue.TryParse(request.Headers.Authorization, out var header) ||
            !header.Scheme.Equals("Bearer", StringComparison.OrdinalIgnoreCase) ||
            header.Parameter is not { Length: 64 } token || !token.All(char.IsAsciiHexDigit)) return null;

        var hash = Hash(token);
        var device = await db.PrintBridgeDevices.SingleOrDefaultAsync(
            d => !d.IsRevoked && d.DeviceTokenHash == hash, ct);
        return device != null && CryptographicOperations.FixedTimeEquals(
            Convert.FromHexString(device.DeviceTokenHash), Convert.FromHexString(hash)) ? device : null;
    }
}
