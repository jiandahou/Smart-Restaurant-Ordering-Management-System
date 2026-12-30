using System.Reflection;
using System.Text.Json;
using DineFlow.Api.Contracts.Order;
using DineFlow.Api.Controllers;
using DineFlow.Infrastructure.Menu;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using Xunit;

namespace DineFlow.Tests;

public sealed class AdminOrderPaymentProjectionTests
{
    [Theory]
    [InlineData(PaymentStatus.Failed, 0)]
    [InlineData(PaymentStatus.Unpaid, 0)]
    [InlineData(PaymentStatus.Pending, 0)]
    [InlineData(PaymentStatus.Cancelled, 0)]
    [InlineData(PaymentStatus.Expired, 0)]
    [InlineData(PaymentStatus.Refunded, 0)]
    [InlineData(PaymentStatus.Paid, 1691)]
    public void OnlySettledAttemptsOfferARefundBalance(PaymentStatus status, long expected)
    {
        var payment = new Payment { AmountCents = 1691, Status = status, Provider = PaymentProviders.Square };
        var response = MapToAdminResponse(new Order { Payments = [payment] });
        Assert.Equal(expected, response.LatestPayment!.RefundableAmountCents);
    }

    [Theory]
    [InlineData(PaymentProviders.Stripe)]
    [InlineData(PaymentProviders.Square)]
    [InlineData(PaymentProviders.Counter)]
    [InlineData(PaymentProviders.CounterCash)]
    [InlineData(PaymentProviders.CounterCard)]
    public void PendingRefundReservesMoneyWithoutCountingItAsReturned(string provider)
    {
        var payment = new Payment
        {
            Provider = provider, AmountCents = 1691, Status = PaymentStatus.PartiallyRefunded,
            Refunds =
            [
                new PaymentRefund { AmountCents = 741, Status = PaymentRefundStatus.Succeeded },
                new PaymentRefund { AmountCents = 500, Status = PaymentRefundStatus.Pending },
                new PaymentRefund { AmountCents = 200, Status = PaymentRefundStatus.Failed }
            ]
        };
        var result = MapToAdminResponse(new Order { Payments = [payment] }).LatestPayment!;
        Assert.True(result.HasPendingRefund);
        Assert.Equal(741, result.RefundedAmountCents);
        Assert.Equal(450, result.RefundableAmountCents);
    }

    [Fact]
    public void ASizeThatSetsThePriceRetainsItsTypeAlongsideHistoricalUnknowns()
    {
        var line = new OrderItem
        {
            BasePriceSnapshot = 7m, UnitPrice = 7.41m, Quantity = 1,
            SelectedOptions =
            [
                new OrderItemOption { AdjustmentTypeSnapshot = OptionAdjustmentType.Replace, PriceAdjustmentSnapshot = 7.41m },
                new OrderItemOption()
            ]
        };
        var result = Assert.Single(MapToAdminResponse(new Order { OrderItems = [line] }).Items);
        Assert.Contains(result.SelectedOptions, item => item.AdjustmentTypeSnapshot == 2 && item.PriceAdjustmentSnapshot == 7.41m);
        Assert.Contains(result.SelectedOptions, item => item.AdjustmentTypeSnapshot is null);
    }

    [Fact]
    public void LatestPaymentCarriesItsConnectedStripeAccountIntoTheApiResponse()
    {
        var connectedAccountId = "acct_connected_restaurant";
        var order = new Order
        {
            Payments =
            [
                new Payment
                {
                    CreatedAt = new DateTime(2026, 8, 10, 1, 0, 0, DateTimeKind.Utc),
                    StripeAccountId = "acct_older_payment"
                },
                new Payment
                {
                    CreatedAt = new DateTime(2026, 8, 11, 1, 0, 0, DateTimeKind.Utc),
                    ProviderPaymentIntentId = "pi_connected_payment",
                    StripeAccountId = connectedAccountId
                }
            ]
        };

        var response = MapToAdminResponse(order);

        Assert.NotNull(response.LatestPayment);
        Assert.Equal(connectedAccountId, response.LatestPayment.StripeAccountId);

        // This also guards the public JSON contract consumed by the admin UI.
        var json = JsonSerializer.Serialize(response, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        Assert.Contains($"\"stripeAccountId\":\"{connectedAccountId}\"", json, StringComparison.Ordinal);
    }

    private static AdminOrderResponse MapToAdminResponse(Order order)
    {
        var mapper = typeof(AdminOrdersController).GetMethod(
            "MapToAdminResponse",
            BindingFlags.NonPublic | BindingFlags.Static);

        Assert.NotNull(mapper);
        return Assert.IsType<AdminOrderResponse>(mapper.Invoke(null, [order]));
    }
}
