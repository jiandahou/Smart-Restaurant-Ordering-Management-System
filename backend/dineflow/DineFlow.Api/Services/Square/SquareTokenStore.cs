using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using DineFlow.Api.Options;
using Microsoft.Extensions.Options;

namespace DineFlow.Api.Services.Square;

/// <summary>Keep the key outside Postgres. Bind each credential to its venue, seller and app.</summary>
public sealed class SquareTokenStore(IOptions<SquareOptions> options)
{
    private const int NonceLength = 12;
    private const int TagLength = 16;
    private readonly SquareOptions _settings = options.Value;

    public string Protect(Guid restaurantId, string merchantId, SquareCredentials credentials)
    {
        var plain = JsonSerializer.SerializeToUtf8Bytes(credentials);
        try
        {
            var result = new byte[NonceLength + TagLength + plain.Length];
            var nonce = result.AsSpan(0, NonceLength);
            RandomNumberGenerator.Fill(nonce);
            using var cipher = new AesGcm(Convert.FromBase64String(_settings.TokenEncryptionKey), TagLength);
            cipher.Encrypt(nonce, plain, result.AsSpan(NonceLength + TagLength),
                result.AsSpan(NonceLength, TagLength), Context(restaurantId, merchantId));
            return Convert.ToBase64String(result);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
        }
    }

    public SquareCredentials Read(Guid restaurantId, string merchantId, string value)
    {
        var data = Convert.FromBase64String(value);
        if (data.Length <= NonceLength + TagLength) throw new CryptographicException();
        var plain = new byte[data.Length - NonceLength - TagLength];
        try
        {
            using var cipher = new AesGcm(Convert.FromBase64String(_settings.TokenEncryptionKey), TagLength);
            cipher.Decrypt(data.AsSpan(0, NonceLength), data.AsSpan(NonceLength + TagLength),
                data.AsSpan(NonceLength, TagLength), plain, Context(restaurantId, merchantId));
            return JsonSerializer.Deserialize<SquareCredentials>(plain) ?? throw new CryptographicException();
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
        }
    }

    private byte[] Context(Guid restaurantId, string merchantId) =>
        Encoding.UTF8.GetBytes($"DineFlow.Square.v1/{_settings.ApplicationId}/{restaurantId:N}/{merchantId}");
}

public sealed class SquareCredentials
{
    public required string AccessToken { get; init; }
    public required string RefreshToken { get; init; }
}
