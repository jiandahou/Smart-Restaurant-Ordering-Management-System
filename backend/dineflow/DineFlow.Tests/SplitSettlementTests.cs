using System.Net;
using System.Net.Http.Json;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Tests.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Xunit;
using static DineFlow.Tests.Infrastructure.SquareTestHandler;

namespace DineFlow.Tests;

public sealed partial class SquarePaymentIntegrationTests
{
    private string Till => $"/api/staff/front-counter/orders/{_order}/record-payment";
    private string AdminTill => $"/api/admin/orders/{_order}/record-counter-payment";

    private async Task<Guid[]> SeedContributions(params long[] amounts)
    {
        var rows = amounts.Select((amount, i) => new Payment
        {
            OrderId = _order, ProviderPaymentIntentId = $"pi_split_{i}", AmountCents = amount,
            PlatformFeeAmountCents = 5, StripeFeeAmountCents = 7,
            PaidAt = DateTime.UtcNow.AddMinutes(i - amounts.Length), Status = PaymentStatus.Paid,
            SplitMode = SplitBillMode.Custom, ReservationStatus = PaymentReservationStatus.Captured
        }).ToList();
        await _api.UseDbAsync(async db =>
        {
            var order = await db.Orders.SingleAsync();
            order.PaidAmountCents = amounts.Sum();
            order.PaymentMethod = rows.Count == 0 ? PaymentMethod.PayAtCounter : PaymentMethod.Online;
            order.PaymentStatus = amounts.Sum() switch
            {
                0 => PaymentStatus.Unpaid, 1000 => PaymentStatus.Paid, _ => PaymentStatus.PartiallyPaid
            };
            db.Payments.AddRange(rows);
            await db.SaveChangesAsync();
        });
        return rows.Select(p => p.Id).ToArray();
    }

    [RequiresPostgresFact]
    public async Task SplitTillCashThenRemainingCardAndVoid()
    {
        await SeedContributions();
        Assert.Equal(HttpStatusCode.BadRequest, (await _admin.PostAsJsonAsync(Till,
            new { tender = "Cash", amountCents = 400, amountReceivedCents = 399 })).StatusCode);
        var cash = await Read(await _admin.PostAsJsonAsync(Till,
            new { tender = "Cash", amountCents = 400, amountReceivedCents = 500, expectedRevision = 0 }));
        Assert.Equal(100, cash.GetProperty("changeDueCents").GetInt64());
        var order = cash.GetProperty("order");
        Assert.Equal("PartiallyPaid", order.GetProperty("paymentStatus").GetString());
        Assert.Equal(600, order.GetProperty("remainingCents").GetInt64());
        Assert.Equal(HttpStatusCode.Conflict, (await _admin.PostAsJsonAsync(Till, new { expectedRevision = 0 })).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await _admin.PostAsJsonAsync(Till, new { amountCents = 601 })).StatusCode);
        var final = (await Read(await _admin.PostAsJsonAsync(Till, new { tender = "Card" }))).GetProperty("order");
        Assert.Equal("Paid", final.GetProperty("paymentStatus").GetString());
        Assert.True(final.GetProperty("paymentSummary").GetProperty("isMixedTender").GetBoolean());
        var card = final.GetProperty("latestPayment").GetProperty("id").GetGuid();
        var restored = await Read(await _admin.PostAsJsonAsync($"/api/staff/front-counter/payments/{card}/void",
            new { reason = "Wrong tender" }));
        Assert.Equal(600, restored.GetProperty("order").GetProperty("remainingCents").GetInt64());
        var settled = await Read(await _admin.PostAsync(AdminTill, null));
        Assert.Equal(600, settled.GetProperty("latestPayment").GetProperty("amountCents").GetInt64());
    }

    [RequiresPostgresFact]
    public async Task SplitTillHonoursHeldReservations()
    {
        await _api.UseDbAsync(async db =>
        {
            db.Payments.Add(new Payment { OrderId = _order, AmountCents = 400, SplitMode = SplitBillMode.Custom,
                ReservationStatus = PaymentReservationStatus.Held });
            await db.SaveChangesAsync();
        });
        Assert.Equal(HttpStatusCode.Conflict, (await _admin.PostAsJsonAsync(Till, new { amountCents = 100 })).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await _admin.PostAsync(AdminTill, null)).StatusCode);
    }

    [RequiresPostgresFact]
    public async Task SplitTillClosesEqualPlanAndAcceptsAfterOnlineShare()
    {
        await Connect();
        var (path, other, _) = await SplitCart();
        await Read(await _guestClient.PutAsJsonAsync(path, new { mode = "Equal", splitCount = 2, expectedRevision = 0 }));
        await Read(await Submit(other, path + "/payments", new { expectedRevision = 1, shareIndices = new[] { 0 },
            checkout = new { squareToken = "cnon:card-nonce-ok", amountCents = 1000, locationId = Location } }));
        var result = await Read(await _admin.PostAsJsonAsync(Till, new { tender = "Cash", amountReceived = 10m }));
        var order = result.GetProperty("order");
        Assert.Equal("Accepted", order.GetProperty("status").GetString());
        Assert.Equal(2, order.GetProperty("payments").GetArrayLength());
        var bill = await Read(await other.GetAsync(path));
        Assert.False(bill.GetProperty("canStartPayment").GetBoolean());
        Assert.Equal("Paid", bill.GetProperty("shares")[1].GetProperty("status").GetString());
        var id = order.GetProperty("latestPayment").GetProperty("id").GetGuid();
        Assert.Equal(HttpStatusCode.Conflict, (await _admin.PostAsJsonAsync($"/api/payments/{id}/refund", new {})).StatusCode);
        var refund = await Read(await _admin.PostAsJsonAsync($"/api/staff/front-counter/payments/{id}/offline-refund",
            new { reason = "Guest returned" }));
        Assert.Equal("PartiallyRefunded", refund.GetProperty("order").GetProperty("paymentStatus").GetString());
        Assert.Equal(0, refund.GetProperty("order").GetProperty("remainingCents").GetInt64());
    }

    [RequiresPostgresFact]
    public async Task SplitRefundTargetsEarlierPaymentAndReplays()
    {
        var ids = await SeedContributions(400, 600);
        _stripe.Answering("/v1/refunds", new Stripe.Refund { Id = "re_first", Status = "succeeded" });
        var path = $"/api/payments/{ids[0]}/refund";
        var key = Guid.NewGuid();
        var result = await Read(await Submit(_admin, path, new { reason = "Adjustment" }, key));
        Assert.Equal(ids[0], result.GetProperty("paymentId").GetGuid());
        Assert.Equal(400, result.GetProperty("amountCents").GetInt64());
        Assert.Equal("PartiallyRefunded", result.GetProperty("orderPaymentStatus").GetString());
        var replay = await Read(await Submit(_admin, path, new { reason = "Adjustment" }, key));
        Assert.Equal(result.GetProperty("refundId").GetGuid(), replay.GetProperty("refundId").GetGuid());
        Assert.Single(_stripe.Requested, p => p.Contains("/refunds"));
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(PaymentStatus.Paid, (await db.Payments.FindAsync(ids[1]))!.Status);
            Assert.Equal(1000, (await db.Orders.SingleAsync()).PaidAmountCents);
        });
    }

    [RequiresPostgresFact]
    public async Task SplitCancellationRefundsBothPaymentsIndependently()
    {
        var ids = await SeedContributions(400, 600);
        _stripe.RefundResponse = intent => new Stripe.Refund { Id = $"re_{intent}", Status = "succeeded" };
        await Read(await _admin.PostAsJsonAsync($"/api/admin/orders/{_order}/transitions",
            new { action = "Reject", reason = "Closed" }));
        Assert.Equal(2, _stripe.RefundKeys.Distinct().Count());
        await _api.UseDbAsync(async db =>
        {
            var refunds = await db.PaymentRefunds.ToDictionaryAsync(r => r.PaymentId);
            Assert.Equal(400, refunds[ids[0]].AmountCents);
            Assert.Equal(600, refunds[ids[1]].AmountCents);
            Assert.Equal(PaymentStatus.Refunded, (await db.Orders.SingleAsync()).PaymentStatus);
        });
    }

    [RequiresPostgresFact]
    public async Task SplitMixedRejectionFlagsOfflineReturnAndRefundsOnlyOnline()
    {
        await SeedContributions(400);
        var settled = await Read(await _admin.PostAsync(AdminTill, null));
        Assert.Equal(600, settled.GetProperty("latestPayment").GetProperty("amountCents").GetInt64());
        _stripe.Answering("/v1/refunds", new Stripe.Refund { Id = "re_online", Status = "succeeded" });
        var closed = await Read(await _admin.PostAsJsonAsync($"/api/admin/orders/{_order}/transitions",
            new { action = "Cancel", reason = "Venue closed" }));
        Assert.Equal(600, closed.GetProperty("offlineRefundDueCents").GetInt64());
        Assert.Equal("PartiallyRefunded", closed.GetProperty("paymentStatus").GetString());
        Assert.Equal(400, closed.GetProperty("paymentSummary").GetProperty("refundedCents").GetInt64());
        Assert.Single(_stripe.Requested, p => p.Contains("/refunds"));
    }

    [RequiresPostgresFact]
    public async Task SplitSquareRefundUsesOriginalSellerAndPayment()
    {
        await Connect();
        var (path, other, _) = await SplitCart();
        await Read(await _guestClient.PutAsJsonAsync(path, new { mode = "Custom", expectedRevision = 0 }));
        var paid = await Read(await Submit(other, path + "/payments", new { expectedRevision = 1, amountCents = 1000,
            checkout = new { squareToken = "cnon:card-nonce-ok", amountCents = 1000, locationId = Location } }));
        await Read(await _admin.PostAsync(AdminTill, null));
        var id = paid.GetProperty("paymentId").GetGuid();
        var result = await Read(await _admin.PostAsJsonAsync($"/api/payments/{id}/refund", new { amountCents = 300 }));
        Assert.Equal(300, result.GetProperty("amountCents").GetInt64());
        Assert.Equal("PartiallyRefunded", result.GetProperty("orderPaymentStatus").GetString());
        Assert.Equal(1, _square.Refunds);
        Assert.Empty(_stripe.Requested);
    }

    [RequiresPostgresFact]
    public async Task SplitRevenueCountsOneSaleAndThreePayments()
    {
        await SeedContributions(200, 300, 500);
        await _api.UseDbAsync(async db =>
        {
            db.Payments.Add(new Payment { OrderId = _order, Provider = PaymentProviders.Counter,
                Status = PaymentStatus.Cancelled, PaidAt = DateTime.UtcNow, VoidedAt = DateTime.UtcNow, AmountCents = 900 });
            await db.SaveChangesAsync();
        });
        var revenue = (await Read(await _admin.GetAsync("/api/admin/orders/summary"))).GetProperty("revenue")[0];
        Assert.Equal(1, revenue.GetProperty("orders").GetInt32());
        Assert.Equal(10m, revenue.GetProperty("amount").GetDecimal());
        var activity = await Read(await _admin.GetAsync("/api/admin/reports/activity/summary"));
        var gross = activity.GetProperty("paymentsReceivedToday")[0];
        Assert.Equal(1, gross.GetProperty("orderCount").GetInt32());
        Assert.Equal(3, gross.GetProperty("count").GetInt32());
        Assert.Equal(1000, gross.GetProperty("amountCents").GetInt64());
        Assert.Equal(15, gross.GetProperty("platformFeeAmountCents").GetInt64());
        Assert.Equal(21, gross.GetProperty("processorFeeAmountCents").GetInt64());
    }
}
