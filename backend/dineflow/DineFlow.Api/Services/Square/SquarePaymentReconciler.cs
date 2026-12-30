using DineFlow.Api.Options;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace DineFlow.Api.Services.Square;

/// <summary>One settlement path for the browser, signed notifications and manual/background sync.</summary>
public sealed class SquarePaymentReconciler(
    AppDbContext db, SquareSellerService sellers, SquareApi api, IOptions<SquareOptions> options,
    OrderPaymentLanding landing, SquareRefundService refunds, OrderRealtimeNotifier realtime,
    PaymentNotificationService notifications, ReportLogWriter reports)
{
    public async Task<PaymentSyncResult> SyncAsync(Payment payment, string? actorUserId, CancellationToken ct)
    {
        if (payment.Provider != PaymentProviders.Square || payment.Order?.RestaurantId is not Guid restaurantId
            || payment.SquareMerchantId is null)
            return PaymentSyncResult.Failure(409, "Missing Square payment details.");

        try
        {
            var token = await sellers.AccessTokenAsync(restaurantId, payment.SquareMerchantId, ct);
            var remote = payment.ProviderPaymentIntentId is { Length: > 0 } id
                ? await api.GetPaymentAsync(token, id, ct)
                : await api.FindPaymentAsync(token, payment, ct);
            if (remote is null)
            {
                // Do not release a reservation on a timeout or an empty (eventually consistent)
                // listing alone. Cancel the original idempotency key first, then check again.
                if (payment.Status != PaymentStatus.Pending || payment.CreatedAt > DateTime.UtcNow.AddMinutes(-3)
                    || payment.IdempotencyKey == null)
                    return PaymentSyncResult.Failure(409, "Square is still confirming the payment.");
                await api.CancelUnknownAsync(token, payment.IdempotencyKey, ct);
                remote = await api.FindPaymentAsync(token, payment, ct);
                if (remote is null)
                {
                    await ReportUnconfirmedAsync(payment, true, ct);
                    return PaymentSyncResult.Settled(409, "Square closed the unconfirmed attempt.");
                }
            }

            await ApplyAsync(payment, remote, actorUserId, ct);
            foreach (var refundId in (remote.RefundIds ?? []).Concat(payment.Refunds
                .Where(r => r.ProviderRefundId != null && (r.Status == PaymentRefundStatus.Pending ||
                    r.Status == PaymentRefundStatus.Succeeded &&
                    (r.PlatformFeeRefundedCents == null || r.ProcessingFeeAdjustmentCents == null)))
                .Select(r => r.ProviderRefundId!)).Distinct().ToArray())
            {
                var refund = await api.GetRefundAsync(token, refundId, ct);
                await refunds.ApplyAsync(payment, refund, ct);
            }
            return PaymentSyncResult.Success();
        }
        catch (SquareException)
        {
            return PaymentSyncResult.Failure(502, "Square could not verify this payment. The existing record was preserved.");
        }
    }

    public async Task ApplyAsync(Payment payment, SquarePayment remote, string? actorUserId, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var order = await LockAsync(payment, ct);
        if (!Matches(payment, remote)) throw new SquareException();
        var when = remote.UpdatedAt?.UtcDateTime;
        if (when < payment.LastProviderEventCreatedAt) return;
        var incoming = remote.Status switch
        {
            "COMPLETED" => PaymentStatus.Paid,
            "FAILED" => PaymentStatus.Failed,
            "CANCELED" => PaymentStatus.Cancelled,
            "PENDING" or "APPROVED" => PaymentStatus.Pending,
            _ => throw new SquareException()
        };

        var now = DateTime.UtcNow;
        var previous = payment.Status;
        var previousFee = payment.SquareFeeAmountCents;
        var previousNet = payment.NetAmountCents;
        var firstReceipt = payment.ProviderReceiptUrl == null;
        payment.ProviderPaymentIntentId = remote.Id;
        if (when != null) payment.LastProviderEventCreatedAt = when;
        payment.LastSyncedAt = payment.UpdatedAt = now;
        if (Uri.TryCreate(remote.ReceiptUrl, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps
            && uri.AbsoluteUri.Length <= 2048)
            payment.ProviderReceiptUrl = uri.AbsoluteUri;
        if (remote.ProcessingFee is { Length: > 0 } fees &&
            fees.All(f => f.AmountMoney?.Currency == payment.Currency.ToUpperInvariant()))
        {
            payment.SquareFeeAmountCents = fees.Sum(f => f.AmountMoney!.Amount);
            payment.NetAmountCents = payment.AmountCents - payment.PlatformFeeAmountCents - payment.SquareFeeAmountCents;
        }

        if (PaymentStatePolicy.CanApplyProviderStatus(previous, incoming)) payment.Status = incoming;
        var changed = previous != payment.Status;
        if (changed)
        {
            if (payment.Status == PaymentStatus.Paid)
            {
                payment.PaidAt ??= when ?? now;
                payment.FailedAt = null;
                payment.FailureReason = null;
            }
            else if (payment.Status is PaymentStatus.Failed or PaymentStatus.Cancelled)
            {
                payment.FailedAt = now;
                payment.FailureReason = "Square did not complete the payment.";
            }
            var newerAttempt = incoming != PaymentStatus.Paid && await db.HasNewerAttemptAsync(payment, ct);
            if (!newerAttempt && PaymentStatePolicy.CanApplyOrderStatus(order.PaymentStatus, incoming))
            {
                order.PaymentStatus = incoming;
                order.UpdatedAt = now;
            }
            Record(order, payment, previous);
        }

        var latePayment = order.Status is OrderStatus.Cancelled or OrderStatus.Rejected;
        if (changed && payment.Status == PaymentStatus.Paid && !latePayment)
            await landing.OnPaidAsync(order, actorUserId, ct);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);

        // A late refund opens a separate, durable reservation before talking to Square.
        if (latePayment && payment.Status == PaymentStatus.Paid)
        {
            await landing.OnPaidAsync(order, actorUserId, ct);
            await db.SaveChangesAsync(ct);
        }
        if (changed) await realtime.OrderPaymentUpdatedAsync(order, ct);
        // A later webhook can supply the fee after a refund has already settled.
        // Refresh the ledger without announcing another paid order to the kitchen.
        else if (previousFee != payment.SquareFeeAmountCents || previousNet != payment.NetAmountCents)
            await realtime.OrderUpdatedAsync(order, ct);
        if ((firstReceipt || changed) && payment.Status == PaymentStatus.Paid && payment.ProviderReceiptUrl != null)
            await notifications.SendReceiptAsync(order, payment, ct);
    }

    public async Task ReportUnconfirmedAsync(Payment payment, bool definitive, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var order = await LockAsync(payment, ct);
        if (payment.Status != PaymentStatus.Pending || payment.ProviderPaymentIntentId != null) return;
        payment.UpdatedAt = DateTime.UtcNow;
        if (definitive)
        {
            payment.Status = PaymentStatus.Failed;
            payment.FailedAt = payment.UpdatedAt;
            payment.FailureReason = "Square did not complete this attempt.";
            if (order.PaymentStatus == PaymentStatus.Pending) order.PaymentStatus = PaymentStatus.Failed;
            order.UpdatedAt = payment.UpdatedAt;
        }
        else
        {
            payment.FailureReason = "Awaiting confirmation from Square.";
        }
        Record(order, payment, PaymentStatus.Pending);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        await realtime.OrderPaymentUpdatedAsync(order, ct);
    }

    private async Task<Order> LockAsync(Payment payment, CancellationToken ct)
    {
        var order = await db.OrderForPayment(payment.OrderId).Include(o => o.Customer).SingleAsync(ct);
        // The webhook can win the race with CreatePayment even in the very same HTTP request.
        await db.Entry(order).ReloadAsync(ct);
        await db.Entry(payment).ReloadAsync(ct);
        return order;
    }

    private bool Matches(Payment local, SquarePayment remote)
    {
        var money = new SquareMoney(local.AmountCents, local.Currency.ToUpperInvariant());
        return local.Provider == PaymentProviders.Square && !string.IsNullOrWhiteSpace(remote.Id)
            && (local.ProviderPaymentIntentId == null || local.ProviderPaymentIntentId == remote.Id)
            && remote.ReferenceId == local.Id.ToString("N") && remote.LocationId == local.SquareLocationId
            && remote.SourceType is "CARD" or "WALLET"
            && remote.AmountMoney == money && (remote.TotalMoney == null || remote.TotalMoney == money)
            && (remote.ApplicationDetails?.ApplicationId == null || remote.ApplicationDetails.ApplicationId == options.Value.ApplicationId)
            && (remote.Status != "COMPLETED" || ((remote.AppFeeMoney?.Amount ?? 0) == local.PlatformFeeAmountCents
                && (remote.AppFeeMoney == null || remote.AppFeeMoney.Currency == money.Currency)));
    }

    private void Record(Order order, Payment payment, PaymentStatus previous)
    {
        reports.AddAudit("Payment.SquareUpdated", "Payment", payment.Id.ToString(), order.RestaurantId,
            $"Square payment for {order.OrderNumber} is {payment.Status}.", before: new { status = previous },
            after: new { payment.Status, payment.ProviderPaymentIntentId, payment.AmountCents });
        reports.AddPaymentEvent(order, payment, null, "payment.updated", payment.ProviderPaymentIntentId,
            payment.Status.ToString(), $"Square payment is {payment.Status}.");
        reports.AddOrderEvent(order, "payment.updated", $"Square payment is {payment.Status}.",
            new { payment.Id, payment.Status, payment.Provider });
    }
}
