using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using DineFlow.Api.Options;
using DineFlow.Api.Services;
using DineFlow.Api.Services.Square;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace DineFlow.Api.Controllers;

[ApiController]
[AllowAnonymous]
[Route("api/payments/square/webhook")]
public sealed class SquareWebhookController(AppDbContext db, IOptions<SquareOptions> options,
    SquarePaymentReconciler reconciler, SquareRefundService refunds, ReportLogWriter reports) : ControllerBase
{
    private readonly SquareOptions _settings = options.Value;

    [HttpPost]
    [RequestSizeLimit(1_048_576)]
    public async Task<IActionResult> Receive(CancellationToken ct)
    {
        if (!_settings.Configured) return StatusCode(503);
        using var body = new MemoryStream();
        await Request.Body.CopyToAsync(body, ct);
        var bytes = body.ToArray();
        if (!Authentic(bytes, Request.Headers["x-square-hmacsha256-signature"].ToString())) return Unauthorized();

        Notification? notice;
        try
        {
            notice = JsonSerializer.Deserialize<Notification>(bytes, SquareApi.Json);
        }
        catch (JsonException)
        {
            return BadRequest();
        }
        if (notice is null || string.IsNullOrWhiteSpace(notice.MerchantId) || string.IsNullOrWhiteSpace(notice.EventId)
            || notice.EventId.Length > 255 || notice.Data?.Object == null || notice.CreatedAt == default)
            return BadRequest();
        if (await db.SquareWebhookEvents.AnyAsync(e => e.EventId == notice.EventId, ct)) return Ok();

        try
        {
            var data = notice.Data.Object;
            switch (notice.Type)
            {
                case "payment.created":
                case "payment.updated":
                    if (data.Payment is not { } remote || remote.Id != notice.Data.Id) return BadRequest();
                    await PaymentAsync(notice, remote, ct);
                    break;
                case "refund.created":
                case "refund.updated":
                    if (data.Refund is not { } refund || refund.Id != notice.Data.Id) return BadRequest();
                    var payment = await FindAsync(notice.MerchantId, refund.PaymentId, refund.LocationId, ct);
                    if (payment != null) await refunds.ApplyAsync(payment, refund, ct);
                    break;
                case "dispute.created":
                case "dispute.state.updated":
                    if (data.Dispute is not { } dispute || dispute.Id != notice.Data.Id) return BadRequest();
                    await DisputeAsync(notice, dispute, ct);
                    break;
                case "oauth.authorization.revoked":
                    if (data.Revocation is not { } revoked) return BadRequest();
                    await RevokeAsync(notice.MerchantId, revoked.RevokedAt.UtcDateTime, ct);
                    break;
                default:
                    return Ok();
            }
        }
        catch (SquareException)
        {
            // No acknowledgement of a mismatched or incomplete settlement. Square can redeliver.
            return StatusCode(503);
        }
        // Updates under the order lock are idempotent even when deliveries race. Record
        // success last so a crash before applying the event never suppresses a retry.
        await db.Database.ExecuteSqlAsync(
            $"INSERT INTO \"SquareWebhookEvents\" (\"EventId\", \"ProcessedAt\") VALUES ({notice.EventId}, {DateTime.UtcNow}) ON CONFLICT DO NOTHING", ct);
        return Ok();
    }

    private bool Authentic(byte[] body, string signature)
    {
        Span<byte> supplied = stackalloc byte[32];
        if (!Convert.TryFromBase64String(signature, supplied, out var length) || length != supplied.Length) return false;
        // Square signs the configured public URL verbatim, including any proxy prefix.
        using var hash = IncrementalHash.CreateHMAC(HashAlgorithmName.SHA256, Encoding.UTF8.GetBytes(_settings.WebhookSignatureKey));
        hash.AppendData(Encoding.UTF8.GetBytes(_settings.WebhookUrl));
        hash.AppendData(body);
        return CryptographicOperations.FixedTimeEquals(hash.GetHashAndReset(), supplied);
    }

    private async Task PaymentAsync(Notification notice, SquarePayment remote, CancellationToken ct)
    {
        if (!Guid.TryParseExact(remote.ReferenceId, "N", out var id)) return;
        var payment = await db.Payments.Include(p => p.Order)
            .SingleOrDefaultAsync(p => p.Id == id && p.Provider == PaymentProviders.Square
                && p.SquareMerchantId == notice.MerchantId && p.SquareLocationId == remote.LocationId
                && p.Order!.Restaurant!.SquareApplicationId == _settings.ApplicationId, ct);
        if (payment == null) return; // Sellers also take unrelated payments through Square.
        await reconciler.ApplyAsync(payment, remote with { UpdatedAt = remote.UpdatedAt ?? notice.CreatedAt }, null, ct);
    }

    private async Task<Payment?> FindAsync(string merchant, string? id, string? location, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(location)) return null;
        // A refund can arrive before the notification or response that binds the remote ID.
        // Read both possibilities in one snapshot, preferring an exact match. An unbound
        // reservation may only trigger redelivery, never an actual refund or dispute.
        var candidate = await db.Payments.Include(p => p.Order)
            .Where(p => p.Provider == PaymentProviders.Square && p.SquareMerchantId == merchant
                && p.SquareLocationId == location && p.Order!.Restaurant!.SquareApplicationId == _settings.ApplicationId
                && (p.ProviderPaymentIntentId == id ||
                    (p.Status == PaymentStatus.Pending && p.ProviderPaymentIntentId == null)))
            .OrderByDescending(p => p.ProviderPaymentIntentId != null)
            .FirstOrDefaultAsync(ct);
        if (candidate?.Status == PaymentStatus.Pending) throw new SquareException();
        return candidate;
    }

    private async Task DisputeAsync(Notification notice, Dispute dispute, CancellationToken ct)
    {
        var payment = await FindAsync(notice.MerchantId, dispute.DisputedPayment?.PaymentId, dispute.LocationId, ct);
        if (payment == null || dispute.AmountMoney?.Currency != payment.Currency.ToUpperInvariant()) return;
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.OrderForPayment(payment.OrderId).AsNoTracking().ToListAsync(ct);
        await db.Entry(payment).ReloadAsync(ct);
        if (payment.LastDisputeEventCreatedAt >= notice.CreatedAt.UtcDateTime) return;
        payment.DisputeId = dispute.Id;
        payment.DisputeStatus = dispute.State?.ToLowerInvariant();
        payment.DisputeAmountCents = dispute.AmountMoney.Amount;
        payment.DisputeReason = dispute.Reason;
        payment.DisputeEvidenceDueBy = dispute.DueAt?.UtcDateTime;
        payment.DisputedAt ??= notice.CreatedAt.UtcDateTime;
        payment.LastDisputeEventCreatedAt = notice.CreatedAt.UtcDateTime;
        reports.AddPaymentEvent(payment.Order, payment, null, notice.Type, notice.EventId, payment.DisputeStatus,
            $"Square dispute is {payment.DisputeStatus}.");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
    }

    private async Task RevokeAsync(string merchantId, DateTime revokedAt, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var venues = await db.Restaurants.FromSql(
            $"SELECT * FROM \"Restaurants\" WHERE \"SquareMerchantId\" = {merchantId} FOR UPDATE")
            .Where(r => r.SquareApplicationId == _settings.ApplicationId).ToListAsync(ct);
        foreach (var venue in venues)
        {
            var connection = await db.SquareConnections.FindAsync([venue.Id], ct);
            if (connection is null || connection.RefreshedAt > revokedAt) continue;
            db.SquareConnections.Remove(connection);
            venue.SquareApplicationId = null;
            venue.SquareChargesEnabled = false;
            reports.AddAudit("Restaurant.SquareRevoked", "Restaurant", venue.Id.ToString(), venue.Id,
                "Square authorisation was revoked. Reconnect to resume payments.");
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
    }

    private sealed record Notification(string MerchantId, string Type, string EventId, DateTimeOffset CreatedAt, Data? Data);
    private sealed record Data(string Id, Payload? Object);
    private sealed record Payload(SquarePayment? Payment, SquareRefund? Refund, Dispute? Dispute, Revocation? Revocation);
    private sealed record Revocation(DateTimeOffset RevokedAt);
    private sealed record Dispute(string Id, string? Reason, string? State, string? LocationId,
        SquareMoney? AmountMoney, DateTimeOffset? DueAt, Disputed? DisputedPayment);
    private sealed record Disputed(string? PaymentId);
}
