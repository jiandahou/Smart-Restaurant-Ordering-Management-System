using DineFlow.Infrastructure.Menu;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Services;

public sealed record OrderPaymentBalance(long TotalCents, long PaidCents, long ReservedCents,
    long RefundedCents, long Revision)
{
    public long RemainingCents => Math.Max(0, TotalCents - PaidCents);
    public long AvailableCents => Math.Max(0, RemainingCents - ReservedCents);
    public bool IsFullyPaid => TotalCents > 0 && PaidCents >= TotalCents;
}

public static class OrderPaymentBalanceService
{
    public static bool Captured(Payment p) => p.VoidedAt == null && OrderRevenuePolicy.IsSettled(p.Status);

    // Requires the complete payments/refunds graph. A local timeout cannot prove a hold is safe to release.
    public static OrderPaymentBalance Calculate(Order order) => new(
        PricingCalculator.ToMinorCurrencyUnits(order.TotalAmount),
        order.Payments.Where(Captured).Sum(p => p.AmountCents),
        order.Payments.Where(p => p.ReservationStatus == PaymentReservationStatus.Held && !Captured(p))
            .Sum(p => p.AmountCents),
        order.Payments.Where(Captured).SelectMany(p => p.Refunds).Where(r => r.Status == PaymentRefundStatus.Succeeded)
            .Sum(r => r.AmountCents), order.PaymentRevision);

    public static PaymentStatus Status(Order order, OrderPaymentBalance b)
    {
        if (order.PaymentStatus == PaymentStatus.NotRequired) return PaymentStatus.NotRequired;
        if (order.Status is OrderStatus.Cancelled or OrderStatus.Rejected && b.PaidCents == 0)
            return order.PaymentStatus;
        if (b.PaidCents > 0 && b.RefundedCents >= b.PaidCents) return PaymentStatus.Refunded;
        if (b.IsFullyPaid)
            return b.RefundedCents > 0 ? PaymentStatus.PartiallyRefunded : PaymentStatus.Paid;

        if (b.PaidCents > 0) return PaymentStatus.PartiallyPaid;
        if (b.ReservedCents > 0) return PaymentStatus.Pending;
        return order.PaymentStatus;
    }

    // Caller owns the order lock. Tracking queries include the in-flight change before SaveChanges.
    public static async Task RefreshAsync(AppDbContext db, Order order, Payment payment, CancellationToken ct)
    {
        await db.Payments.Where(p => p.OrderId == order.Id).Include(p => p.Refunds).LoadAsync(ct);
        var now = DateTime.UtcNow;
        var previous = payment.ReservationStatus;
        if (previous != null && Captured(payment))
            payment.ReservationStatus = PaymentReservationStatus.Captured;
        else if (payment.VoidedAt != null || previous == PaymentReservationStatus.Held &&
                 payment.Status is PaymentStatus.Expired or PaymentStatus.Cancelled or PaymentStatus.Failed)
        {
            if (previous != null) payment.ReservationStatus = PaymentReservationStatus.Released;
            foreach (var allocation in await db.PaymentSplitAllocations
                .Where(a => a.PaymentId == payment.Id && a.ReleasedAt == null).ToListAsync(ct))
                allocation.ReleasedAt = now;
        }

        var balance = Calculate(order);
        var status = Status(order, balance);
        if (balance.PaidCents == 0 && balance.ReservedCents == 0 && status == PaymentStatus.Pending &&
            payment.Status is PaymentStatus.Expired or PaymentStatus.Failed or PaymentStatus.Cancelled &&
            !order.Payments.Any(p => p.CreatedAt > payment.CreatedAt))
            status = payment.Status;

        if (order.PaidAmountCents != balance.PaidCents || order.RefundedAmountCents != balance.RefundedCents ||
            previous != payment.ReservationStatus || order.PaymentStatus != status)
        {
            order.PaymentRevision++;
            order.UpdatedAt = now;
        }
        order.PaymentStatus = status;
        order.PaidAmountCents = balance.PaidCents;
        order.RefundedAmountCents = balance.RefundedCents;
        if (payment.VoidedAt != null && !balance.IsFullyPaid)
        {
            order.FullyPaidAt = null;
            var reopened = await db.OrderPaymentPlans.FindAsync([order.Id], ct);
            if (reopened != null) reopened.ClosedAt = null;
        }
        if (balance.IsFullyPaid && order.FullyPaidAt == null)
        {
            order.FullyPaidAt = now;
            var plan = await db.OrderPaymentPlans.FindAsync([order.Id], ct);
            if (plan != null) plan.ClosedAt = now;
        }
    }
}
