using DineFlow.Api.Options;
using DineFlow.Infrastructure.Orders;
using Microsoft.Extensions.Options;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Services.Square;

public sealed class SquareRefundService(AppDbContext db, SquareSellerService sellers, SquareApi api,
    RefundedOrderCloser closer, OrderRealtimeNotifier realtime, PaymentNotificationService notifications,
    ReportLogWriter reports, IOptions<SquareOptions> options)
{
    // Called inside the reservation transaction so disconnect cannot orphan a new request.
    public async Task<bool> CanReserveAsync(Order order, Payment payment, CancellationToken ct)
    {
        if (order.RestaurantId is not Guid restaurantId) return false;
        var venue = await db.PaymentVenue(restaurantId).AsNoTracking().SingleOrDefaultAsync(ct);
        return venue != null && options.Value.IsConnected(venue)
            && venue.SquareMerchantId == payment.SquareMerchantId;
    }

    public async Task<OrderRefundProcessResult> SubmitAsync(Order order, Payment payment, PaymentRefund refund,
        CancellationToken ct, string? customerExplanation = null)
    {
        if (order.RestaurantId == null || payment.SquareMerchantId == null || refund.Provider != PaymentProviders.Square)
            return OrderRefundProcessResult.Failure(409, "Missing Square merchant details.");

        if (refund.ProviderRefundId == null && refund.CreatedAt < DateTime.UtcNow.AddHours(-24))
            return OrderRefundProcessResult.Failure(409,
                "Check this pending refund in Square and sync the original payment before retrying.", null, refund);

        try
        {
            var token = await sellers.AccessTokenAsync(order.RestaurantId.Value, payment.SquareMerchantId, ct);
            var result = refund.ProviderRefundId is { Length: > 0 } id
                ? await api.GetRefundAsync(token, id, ct)
                : await api.RefundAsync(token, refund, ct);
            await ApplyAsync(payment, result, ct, refund.Id, customerExplanation);
        }
        catch (SquareException ex)
        {
            if (ex.Declined && refund.ProviderRefundId == null)
            {
                await db.Entry(refund).ReloadAsync(ct);
                if (refund.Status == PaymentRefundStatus.Pending && refund.ProviderRefundId == null)
                {
                    refund.Status = PaymentRefundStatus.Failed;
                    refund.FailureReason = "Square declined the refund.";
                    refund.UpdatedAt = refund.FailedAt = DateTime.UtcNow;
                    await OrderRefundProcessor.SynchronizeRefundRequestsAsync(db, refund, DateTime.UtcNow, ct);
                    reports.AddPaymentEvent(order, payment, refund, "refund.failed", null, "Failed", refund.FailureReason);
                    await db.SaveChangesAsync(ct);
                }
            }
            else
            {
                return OrderRefundProcessResult.Failure(502,
                    "Square could not confirm the refund. The request remains pending.",
                    "Check the original refund before retrying.", refund);
            }
        }

        return refund.Status switch
        {
            PaymentRefundStatus.Succeeded => OrderRefundProcessResult.Success(refund),
            PaymentRefundStatus.Pending => OrderRefundProcessResult.Failure(202,
                "The refund is awaiting confirmation from Square.", null, refund),
            _ => OrderRefundProcessResult.Failure(400, "Square did not complete the refund.", refund.FailureReason, refund)
        };
    }

    public async Task ApplyAsync(Payment payment, SquareRefund remote, CancellationToken ct,
        Guid? requestedId = null, string? customerExplanation = null)
    {
        if (payment.Provider != PaymentProviders.Square || string.IsNullOrWhiteSpace(remote.Id)
            || string.IsNullOrWhiteSpace(remote.PaymentId) || remote.PaymentId != payment.ProviderPaymentIntentId
            || remote.LocationId != payment.SquareLocationId || remote.AmountMoney is not { Amount: > 0 } money
            || money.Currency != payment.Currency.ToUpperInvariant() || money.Amount > payment.AmountCents)
            throw new SquareException();

        var status = remote.Status switch
        {
            "COMPLETED" => PaymentRefundStatus.Succeeded,
            "PENDING" => PaymentRefundStatus.Pending,
            "FAILED" or "REJECTED" => PaymentRefundStatus.Failed,
            _ => throw new SquareException()
        };
        await using var tx = db.Database.CurrentTransaction == null ? await db.Database.BeginTransactionAsync(ct) : null;
        var order = await db.OrderForPayment(payment.OrderId).Include(o => o.Customer).SingleAsync(ct);
        await db.Entry(order).ReloadAsync(ct);
        await db.Payments.FromSql($"SELECT * FROM \"Payments\" WHERE \"Id\" = {payment.Id} FOR UPDATE")
            .AsNoTracking().ToListAsync(ct);
        await db.Entry(payment).ReloadAsync(ct);
        await db.Entry(payment).Collection(p => p.Refunds).LoadAsync(ct);
        foreach (var row in payment.Refunds) await db.Entry(row).ReloadAsync(ct);

        var refund = payment.Refunds.SingleOrDefault(r => r.ProviderRefundId == remote.Id);
        if (refund == null)
        {
            // Recover our request using its non-personal reference. A separate refund
            // issued in Square's dashboard must not consume an unrelated pending request.
            refund = payment.Refunds.SingleOrDefault(r => r.ProviderRefundId == null
                && (r.Id == requestedId || remote.Reason == "DineFlow " + r.Id.ToString("N")));
        }
        if (requestedId.HasValue && refund?.Id != requestedId) throw new SquareException();
        if (refund != null && (refund.AmountCents != money.Amount || refund.Provider != PaymentProviders.Square))
            throw new SquareException();
        if (refund != null && (remote.UpdatedAt?.UtcDateTime < refund.LastProviderEventCreatedAt
            || !RefundStatePolicy.CanApplyProviderStatus(refund.Status, status))) return;

        var now = DateTime.UtcNow;
        var previous = refund?.Status;
        if (refund == null)
        {
            if (status == PaymentRefundStatus.Pending && payment.Refunds.Any(r => r.Status == PaymentRefundStatus.Pending))
                throw new SquareException();
            refund = new PaymentRefund
            {
                Payment = payment, PaymentId = payment.Id, OrderId = payment.OrderId,
                Provider = PaymentProviders.Square, ProviderPaymentIntentId = remote.PaymentId,
                Currency = payment.Currency, AmountCents = money.Amount, Reason = "Refund issued through Square"
            };
            db.PaymentRefunds.Add(refund);
        }
        if (status == PaymentRefundStatus.Succeeded &&
            payment.Refunds.Where(r => r.Id != refund.Id && r.Status == PaymentRefundStatus.Succeeded)
                .Sum(r => r.AmountCents) + money.Amount > payment.AmountCents)
            throw new SquareException();

        var previousFees = (refund.PlatformFeeRefundedCents, refund.ProcessingFeeAdjustmentCents);
        if (remote.AppFeeMoney is { Amount: >= 0 } appFee && appFee.Currency == money.Currency)
            refund.PlatformFeeRefundedCents = appFee.Amount;
        if (remote.ProcessingFee is { Length: > 0 } fees &&
            fees.All(f => f?.AmountMoney?.Currency == money.Currency))
            refund.ProcessingFeeAdjustmentCents = fees.Sum(f => f.AmountMoney!.Amount);

        if (previous == PaymentRefundStatus.Succeeded && status == previous)
        {
            var changed = previousFees != (refund.PlatformFeeRefundedCents, refund.ProcessingFeeAdjustmentCents);
            if (changed) refund.UpdatedAt = now;
            refund.LastProviderEventCreatedAt = remote.UpdatedAt?.UtcDateTime ?? refund.LastProviderEventCreatedAt;
            await db.SaveChangesAsync(ct);
            if (tx != null) await tx.CommitAsync(ct);
            if (changed) await realtime.OrderUpdatedAsync(order, ct);
            return;
        }

        refund.ProviderRefundId = remote.Id;
        refund.LastProviderEventCreatedAt = remote.UpdatedAt?.UtcDateTime ?? now;
        refund.UpdatedAt = now;
        refund.Status = status;
        refund.FailureReason = status == PaymentRefundStatus.Failed ? "Square did not complete the refund." : null;
        refund.FailedAt = status == PaymentRefundStatus.Failed ? refund.FailedAt ?? now : null;
        refund.RefundedAt = status == PaymentRefundStatus.Succeeded ? refund.RefundedAt ?? now : null;

        OrderRefundProcessor.ApplyRefundAggregateStatus(order, payment, refund, now);
        await OrderPaymentBalanceService.RefreshAsync(db, order, payment, ct);
        var requesterEmail = await db.PaymentRefundRequests.Where(r => r.PaymentRefundId == refund.Id)
            .Select(r => r.RequesterEmail).FirstOrDefaultAsync(ct);
        await OrderRefundProcessor.SynchronizeRefundRequestsAsync(db, refund, now, ct);
        await closer.CloseIfFullyRefundedAsync(order, refund.RequestedByUserId, now, ct);
        if (previous != status)
        {
            reports.AddPaymentEvent(order, payment, refund, "refund.updated", remote.Id, status.ToString(),
                $"Square refund is {status}.");
            reports.AddOrderEvent(order, "payment.refund_updated", $"Square refund is {status}.",
                new { refund.Id, refund.AmountCents, refund.Status });
            reports.AddAudit("PaymentRefund." + status, "PaymentRefund", refund.Id.ToString(), order.RestaurantId,
                $"Square refund for {order.OrderNumber} is {status}.", after: new { refund.AmountCents, refund.Status });
        }
        await db.SaveChangesAsync(ct);
        if (tx != null) await tx.CommitAsync(ct);

        if (previous == status) return;
        await realtime.OrderPaymentUpdatedAsync(order, ct);
        if (status == PaymentRefundStatus.Succeeded)
            await notifications.SendRefundSucceededAsync(order, payment, refund, requesterEmail, ct, customerExplanation);
        else if (status == PaymentRefundStatus.Failed)
            await notifications.SendRefundFailedAsync(order, payment, refund, requesterEmail, ct);
    }
}
