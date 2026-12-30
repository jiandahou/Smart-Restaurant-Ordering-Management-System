using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.Json.Serialization;
using DineFlow.Api.Options;
using DineFlow.Infrastructure.Payments;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Options;

namespace DineFlow.Api.Services.Square;

/// <summary>Fixed Square endpoints only. Never include raw provider responses or credentials in errors.</summary>
public sealed class SquareApi(HttpClient http, IOptions<SquareOptions> options)
{
    internal static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };
    private readonly SquareOptions _settings = options.Value;

    public Task<SquareResponse> ObtainAsync(string code, CancellationToken ct) =>
        SendAsync("/oauth2/token", null, new
        {
            client_id = _settings.ApplicationId, client_secret = _settings.ApplicationSecret,
            grant_type = "authorization_code", code, redirect_uri = _settings.RedirectUrl
        }, ct);

    public Task<SquareResponse> RenewAsync(string refreshToken, CancellationToken ct) =>
        SendAsync("/oauth2/token", null, new
        {
            client_id = _settings.ApplicationId, client_secret = _settings.ApplicationSecret,
            grant_type = "refresh_token", refresh_token = refreshToken
        }, ct);

    public async Task RevokeAsync(string accessToken, CancellationToken ct)
    {
        var result = await SendAsync("/oauth2/revoke", _settings.ApplicationSecret, new
        {
            client_id = _settings.ApplicationId, access_token = accessToken, revoke_only_access_token = true
        }, ct, "Client");
        if (!result.Success) throw new SquareException();
    }

    public async Task<IReadOnlyList<SquareLocation>> LocationsAsync(string token, CancellationToken ct) =>
        (await SendAsync("/v2/locations", token, null, ct)).Locations ?? [];

    public async Task<SquarePayment> ChargeAsync(string token, Payment payment, string source, CancellationToken ct)
    {
        var currency = payment.Currency.ToUpperInvariant();
        var result = await SendAsync("/v2/payments", token, new
        {
            source_id = source,
            idempotency_key = payment.IdempotencyKey,
            amount_money = new SquareMoney(payment.AmountCents, currency),
            app_fee_money = payment.PlatformFeeAmountCents > 0
                ? new SquareMoney(payment.PlatformFeeAmountCents, currency) : null,
            location_id = payment.SquareLocationId,
            reference_id = payment.Id.ToString("N"),
            autocomplete = true
        }, ct);
        return result.Payment ?? throw new SquareException();
    }

    public async Task<SquarePayment> GetPaymentAsync(string token, string id, CancellationToken ct) =>
        (await SendAsync("/v2/payments/" + Uri.EscapeDataString(id), token, null, ct)).Payment
            ?? throw new SquareException();

    public async Task<SquarePayment?> FindPaymentAsync(string token, Payment payment, CancellationToken ct)
    {
        // A response can get lost before the Square payment ID reaches us. Match the
        // server-generated reference inside this seller and location, never just an amount.
        string? cursor = null;
        for (var page = 0; page < 20; page++)
        {
            var path = QueryHelpers.AddQueryString("/v2/payments", new Dictionary<string, string?>
            {
                ["location_id"] = payment.SquareLocationId,
                ["begin_time"] = payment.CreatedAt.AddMinutes(-5).ToString("O"),
                ["end_time"] = payment.CreatedAt.AddMinutes(15).ToString("O"),
                ["cursor"] = cursor
            });
            var response = await SendAsync(path, token, null, ct);
            var match = response.Payments?.FirstOrDefault(item => item.ReferenceId == payment.Id.ToString("N"));
            if (match is not null) return match;
            cursor = response.Cursor;
            if (string.IsNullOrEmpty(cursor)) return null;
        }
        throw new SquareException();
    }

    public Task<SquareResponse> CancelUnknownAsync(string token, string key, CancellationToken ct) =>
        SendAsync("/v2/payments/cancel", token, new { idempotency_key = key }, ct);

    public async Task<SquareRefund> RefundAsync(string token, PaymentRefund refund, CancellationToken ct)
    {
        // Square returns a proportional application fee if app_fee_money is omitted.
        // A non-personal reference also lets the webhook recover a lost response.
        var result = await SendAsync("/v2/refunds", token, new
        {
            idempotency_key = refund.Id.ToString("N"),
            amount_money = new SquareMoney(refund.AmountCents, refund.Currency.ToUpperInvariant()),
            payment_id = refund.ProviderPaymentIntentId,
            reason = "DineFlow " + refund.Id.ToString("N")
        }, ct);
        return result.Refund ?? throw new SquareException();
    }

    public async Task<SquareRefund> GetRefundAsync(string token, string id, CancellationToken ct) =>
        (await SendAsync("/v2/refunds/" + Uri.EscapeDataString(id), token, null, ct)).Refund
            ?? throw new SquareException();

    private async Task<SquareResponse> SendAsync(string path, string? credential, object? body, CancellationToken ct,
        string scheme = "Bearer")
    {
        if (!_settings.Configured) throw new SquareException();
        using var request = new HttpRequestMessage(body is null ? HttpMethod.Get : HttpMethod.Post, _settings.Origin + path);
        request.Headers.Add("Square-Version", "2026-12-16");
        if (credential is not null) request.Headers.Authorization = new AuthenticationHeaderValue(scheme, credential);
        if (body is not null) request.Content = JsonContent.Create(body, options: Json);
        try
        {
            using var response = await http.SendAsync(request, ct);
            var result = await response.Content.ReadFromJsonAsync<SquareResponse>(Json, ct);
            if (!response.IsSuccessStatusCode || result is null || result.Errors is { Length: > 0 })
                throw new SquareException((int)response.StatusCode, result?.Errors?.FirstOrDefault()?.Code);
            return result;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or TaskCanceledException or IOException
            or NotSupportedException)
        {
            throw new SquareException();
        }
    }
}

public sealed class SquareException(int status = 0, string? code = null) : Exception("Square could not confirm the request.")
{
    public bool Unauthorised => status is 401 or 403 || code is "ACCESS_TOKEN_EXPIRED" or "ACCESS_TOKEN_REVOKED";
    // Timeouts, duplicate requests and provider errors are not proof of a decline.
    public bool Declined => status is 400 or 402 or 422 && code is
        "CARD_DECLINED" or "GENERIC_DECLINE" or "INSUFFICIENT_FUNDS" or "CVV_FAILURE" or "ADDRESS_VERIFICATION_FAILURE"
        or "VERIFY_CVV_FAILURE" or "VERIFY_AVS_FAILURE" or "CARD_EXPIRED" or "EXPIRATION_FAILURE"
        or "INVALID_CARD_DATA" or "CARD_TOKEN_EXPIRED" or "CARD_TOKEN_USED" or "CARD_NOT_SUPPORTED"
        or "PAYMENT_LIMIT_EXCEEDED" or "INVALID_LOCATION" or "AMOUNT_TOO_LOW" or "AMOUNT_TOO_HIGH"
        or "PAYMENT_DECLINED" or "INVALID_SOURCE_ID" or "REFUND_AMOUNT_INVALID" or "REFUND_NOT_ALLOWED"
        or "REFUND_AMOUNT_TOO_HIGH" or "REFUND_DECLINED" or "INVALID_PAYMENT_METHOD"
        or "INVALID_FEES" or "APPLICATION_FEE_AMOUNT_TOO_HIGH";
}

public sealed class SquareResponse
{
    public SquareError[]? Errors { get; init; }
    public string? AccessToken { get; init; }
    public string? RefreshToken { get; init; }
    public DateTimeOffset? ExpiresAt { get; init; }
    public string? MerchantId { get; init; }
    public bool Success { get; init; }
    public SquareLocation[]? Locations { get; init; }
    public SquarePayment? Payment { get; init; }
    public SquarePayment[]? Payments { get; init; }
    public string? Cursor { get; init; }
    public SquareRefund? Refund { get; init; }
}

public sealed record SquareError(string? Code);
public sealed record SquareMoney(long Amount, string Currency);
public sealed record SquareFee(SquareMoney? AmountMoney);
public sealed record SquareApplication(string? ApplicationId);
public sealed record SquareLocation(string Id, string Name, string MerchantId, string Status, string Currency,
    string Country, string[]? Capabilities);
public sealed record SquarePayment(string Id, string? LocationId, string? ReferenceId, string? Status,
    string? SourceType, SquareMoney? AmountMoney, SquareMoney? TotalMoney, SquareMoney? AppFeeMoney,
    SquareFee[]? ProcessingFee, string? ReceiptUrl, string[]? RefundIds, DateTimeOffset? UpdatedAt,
    SquareApplication? ApplicationDetails);
public sealed record SquareRefund(string Id, string? PaymentId, string? LocationId, string? Status,
    SquareMoney? AmountMoney, string? Reason, DateTimeOffset? UpdatedAt,
    SquareMoney? AppFeeMoney, SquareFee[]? ProcessingFee);
