using DineFlow.Infrastructure.Payments;

namespace DineFlow.Api.Services;

public static class PaymentStatePolicy
{
    // An attempt records the requested amount even if the provider declined it.
    // Only settled money can be refunded. Pending refunds already reserve their share.
    public static long RefundableAmountCents(Payment? payment)
    {
        if (payment is null || payment.VoidedAt is not null ||
            (!PaymentProviders.IsOnline(payment.Provider) && !CounterPaymentPolicy.IsCounterPayment(payment.Provider)) ||
            payment.Status is not (PaymentStatus.Paid or PaymentStatus.PartiallyRefunded))
            return 0;

        var reserved = payment.Refunds
            .Where(refund => refund.Status is PaymentRefundStatus.Succeeded or PaymentRefundStatus.Pending)
            .Sum(refund => refund.AmountCents);
        return Math.Max(0, payment.AmountCents - reserved);
    }

    public static bool CanApplyProviderStatus(PaymentStatus current, PaymentStatus incoming)
    {
        if (current is PaymentStatus.Refunded or PaymentStatus.PartiallyRefunded)
        {
            return false;
        }

        if (current == PaymentStatus.Paid)
        {
            return incoming == PaymentStatus.Paid;
        }

        return incoming switch
        {
            PaymentStatus.Pending => current == PaymentStatus.Pending,
            PaymentStatus.Paid => true,
            PaymentStatus.Failed or PaymentStatus.Expired or PaymentStatus.Cancelled =>
                current is PaymentStatus.Pending or PaymentStatus.Unpaid or PaymentStatus.Failed or PaymentStatus.Expired,
            _ => false
        };
    }

    public static bool CanApplyOrderStatus(PaymentStatus current, PaymentStatus incoming) =>
        CanApplyProviderStatus(current, incoming);
}
