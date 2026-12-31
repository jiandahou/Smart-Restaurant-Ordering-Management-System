using DineFlow.Api.Controllers;
using DineFlow.Api.Contracts.Payments;
using DineFlow.Api.Services;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using Xunit;

namespace DineFlow.Tests;

public class SplitBillTests
{
    private static SplitBill Bill(string mode)
    {
        var order = new Order { TotalAmount = 100m, OrderItems = [new() { UnitPrice = 100m }], Restaurant = new() { Currency = "AUD" } };
        var bill = new SplitBill(order, Guid.NewGuid(), true, null, [], PaymentProviders.Stripe);
        bill.Configure(new(mode, mode == "Equal" ? 3 : null, 0));
        return bill;
    }

    [Theory]
    [InlineData(OrderStatus.Cancelled)]
    [InlineData(OrderStatus.Rejected)]
    public void TerminalSummaryKeepsPartialCaptureAndRefundWithoutAmountDue(OrderStatus status)
    {
        var order = new Order
        {
            Status = status, TotalAmount = 24.32m, PaymentStatus = PaymentStatus.Refunded,
            Payments =
            [
                new() { Status = PaymentStatus.Refunded, AmountCents = 811,
                    Refunds = [new() { AmountCents = 811, Status = PaymentRefundStatus.Succeeded }] },
                new() { Status = PaymentStatus.Pending, AmountCents = 400, ReservationStatus = PaymentReservationStatus.Held }
            ]
        };
        var response = AdminOrdersController.MapToAdminResponse(order);
        var summary = response.PaymentSummary;
        Assert.Equal(0, response.RemainingCents);
        Assert.Equal(0, summary.RemainingCents);
        Assert.Equal(0, summary.ReservedCents);
        Assert.Equal(2432, summary.TotalCents);
        Assert.Equal(811, summary.PaidCents);
        Assert.Equal(811, summary.RefundedCents);
        Assert.Equal(0, summary.NetCollectedCents);
    }

    [Fact]
    public void EqualDistributesEveryCentExactlyOnce()
    {
        var bill = Bill("Equal");
        var shares = bill.Select(new(1, [0, 1, 2]));
        Assert.Equal(new long[] { 3334, 3333, 3333 }, shares.Select(s => s.AmountCents));
        Assert.Throws<BillError>(() => bill.Select(new(1, [1, 1])));
        Assert.Throws<BillError>(() => bill.Select(new(1, [3])));
    }

    [Theory]
    [InlineData(-1, "INVALID_SELECTION")]
    [InlineData(0, "INVALID_SELECTION")]
    [InlineData(49, "AMOUNT_BELOW_MINIMUM")]
    [InlineData(9999, "AMOUNT_BELOW_MINIMUM")]
    [InlineData(10001, "AMOUNT_EXCEEDS_BALANCE")]
    public void CustomRejectsUnsafeAmounts(long amount, string code) =>
        Assert.Equal(code, Assert.Throws<BillError>(() => Bill("Custom").Select(new(1, AmountCents: amount))).Code);

    [Fact]
    public void CustomAllowsExactMinimumAndFullBalance()
    {
        var bill = Bill("Custom");
        foreach (var amount in new[] { 50, 9950, 10000 })
            Assert.Equal(amount, Assert.Single(bill.Select(new(1, AmountCents: amount))).AmountCents);
    }

    [Fact]
    public void MixedSelectionsAndStaleQuotesCannotReserve()
    {
        var bill = Bill("Equal");
        Assert.Equal("STALE_BILL", Assert.Throws<BillError>(() => bill.Select(new(0, [1]))).Code);
        Assert.Throws<BillError>(() => bill.Select(new(1, [1], AmountCents: 100)));
        Assert.Empty(bill.Order.Payments);
    }

    [Fact]
    public void RefundsDoNotReopenTheBalance()
    {
        var bill = Bill("Custom");
        bill.Order.Payments.Add(new() { Status = PaymentStatus.Paid, AmountCents = 4000 });
        bill.Order.Payments.Add(new() { Status = PaymentStatus.Paid, AmountCents = 4000, VoidedAt = DateTime.UtcNow });
        bill.Order.Payments.Add(new() { Status = PaymentStatus.Refunded, AmountCents = 6000,
            Refunds = [new() { Status = PaymentRefundStatus.Succeeded, AmountCents = 6000 },
                       new() { Status = PaymentRefundStatus.Failed, AmountCents = 3000 }] });
        Assert.True(bill.Balance.IsFullyPaid);
        Assert.Equal(0, bill.Balance.AvailableCents);
        Assert.Equal(6000, bill.Balance.RefundedCents);
        Assert.Equal(PaymentStatus.PartiallyRefunded, bill.Status);
        Assert.Equal("BILL_ALREADY_PAID", Assert.Throws<BillError>(() => bill.Select(new(1, AmountCents: 50))).Code);
    }

    [Fact]
    public void PartialSettlementOnlyEntersCounterKitchen()
    {
        Assert.False(OrderPaymentEligibility.CanProcess(PaymentMethod.Online, PaymentStatus.PartiallyPaid));
        Assert.True(OrderPaymentEligibility.CanProcess(PaymentMethod.PayAtCounter, PaymentStatus.PartiallyPaid));
        Assert.False(OrderPaymentEligibility.CanSettleAtCounter(PaymentMethod.PayAtCounter,
            PaymentStatus.PartiallyPaid, OrderStatus.Pending));
    }

    [Fact]
    public void SplitReceiptCannotFallBackToSubmitter()
    {
        var order = new Order { Customer = new() { Email = "submitter@example.org" } };
        Assert.Null(PaymentNotificationService.ResolveRecipient(order, new Payment { SplitMode = SplitBillMode.Custom }));
    }
}
