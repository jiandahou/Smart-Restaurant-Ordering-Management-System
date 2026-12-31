using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using DineFlow.Api.Services;
using DineFlow.Infrastructure.Carts;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Tests.Infrastructure;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Xunit;
using static DineFlow.Tests.Infrastructure.SquareTestHandler;

namespace DineFlow.Tests;

// Reuse the connected seller, guest credential and both provider transports.
public sealed partial class SquarePaymentIntegrationTests
{
    private async Task<(string Path, HttpClient Other, Guid Item)> SplitCart()
    {
        var token = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var second = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var submitter = new CartParticipant { ParticipantTokenHash = CartAccessService.HashParticipantToken(token) };
        var cart = new Cart
        {
            OrderId = _order, RestaurantId = _venue, Status = CartStatus.Submitted, OrderType = OrderType.DineIn,
            Participants = [submitter, new() { ParticipantTokenHash = CartAccessService.HashParticipantToken(second) }],
            SubmittedByParticipantId = submitter.Id, ExpiresAt = DateTime.UtcNow.AddHours(1)
        };
        Guid item = default;
        await _api.UseDbAsync(async db =>
        {
            var order = await db.Orders.Include(o => o.OrderItems).SingleAsync();
            order.Table = new() { RestaurantId = _venue, TableNumber = "T2", QrToken = "table-two", Capacity = 4 };
            cart.Table = order.Table;
            order.CartId = cart.Id;
            order.TotalAmount = 20m;
            order.CreatedAt = DateTime.UtcNow.AddHours(-2);
            var line = order.OrderItems.Single();
            line.Quantity = 2;
            item = line.Id;
            db.Carts.Add(cart);
            await db.SaveChangesAsync();
        });
        _guestClient.DefaultRequestHeaders.Add("X-Cart-Participant-Token", token);
        var other = _api.CreateClient();
        other.DefaultRequestHeaders.Add("X-Cart-Participant-Token", second);
        return ($"/api/public/carts/{cart.Id}/split-bill", other, item);
    }

    private static Task<HttpResponseMessage> Submit(HttpClient client, string path, object body, Guid? key = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, path) { Content = JsonContent.Create(body) };
        request.Headers.Add("Idempotency-Key", (key ?? Guid.NewGuid()).ToString());
        return client.SendAsync(request);
    }

    private static async Task Error(HttpResponseMessage response, string code, HttpStatusCode status = HttpStatusCode.Conflict)
    {
        var json = await response.Content.ReadAsStringAsync();
        Assert.True(response.StatusCode == status, json);
        Assert.Equal(code, JsonSerializer.Deserialize<JsonElement>(json).GetProperty("code").GetString());
    }

    private async Task<JsonElement> ActiveBill() =>
        (await Read(await _guestClient.GetAsync("/api/public/ordering/tables/table-two"))).GetProperty("activeSplitBill");

    [RequiresPostgresFact]
    public async Task SplitBillTableJoinReusesSubmitterAndLetsLateDinerPayRemainingShare()
    {
        await Connect();
        var (path, _, _) = await SplitCart();
        var qr = new { qrToken = "table-two" };
        var unpaid = await ActiveBill();
        Assert.Equal(_order, unpaid.GetProperty("orderId").GetGuid());
        Assert.Equal(2000, unpaid.GetProperty("remainingCents").GetInt64());
        Assert.Equal(JsonValueKind.Null, unpaid.GetProperty("mode").ValueKind);
        var takeaway = await Read(await _guestClient.GetAsync($"/api/public/ordering/restaurants/{_venue}"));
        Assert.Equal(JsonValueKind.Null, takeaway.GetProperty("activeSplitBill").ValueKind);

        const string header = "X-Cart-Participant-Token";
        var owner = await Read(await _guestClient.PostAsJsonAsync(path + "/join", qr));
        Assert.Equal(_guestClient.DefaultRequestHeaders.GetValues(header).Single(), owner.GetProperty("participantToken").GetString());
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal((await db.Carts.SingleAsync()).SubmittedByParticipantId, owner.GetProperty("participantId").GetGuid());
            Assert.Equal(2, await db.CartParticipants.CountAsync());
        });
        Assert.True((await Read(await _guestClient.GetAsync(path))).GetProperty("canConfigure").GetBoolean());
        await Read(await _guestClient.PutAsJsonAsync(path, new { mode = "Equal", splitCount = 2, expectedRevision = 0 }));
        object Share(int index, int revision) => new
        {
            expectedRevision = revision, shareIndices = new[] { index },
            checkout = new { squareToken = "cnon:card-nonce-ok", amountCents = 1000, locationId = Location }
        };
        await Read(await Submit(_guestClient, path + "/payments", Share(0, 1)));
        var partial = await ActiveBill();
        Assert.Equal("Equal", partial.GetProperty("mode").GetString());
        Assert.Equal(2, partial.GetProperty("splitCount").GetInt32());
        Assert.Equal("PartiallyPaid", partial.GetProperty("paymentStatus").GetString());
        Assert.Equal(1000, partial.GetProperty("paidCents").GetInt64());
        Assert.Equal(1000, partial.GetProperty("remainingCents").GetInt64());

        using var late = _api.CreateClient();
        var joined = await Read(await late.PostAsJsonAsync(path + "/join", qr));
        Assert.Equal(partial.GetProperty("cartId").GetGuid(), joined.GetProperty("cartId").GetGuid());
        Assert.Equal(_order, joined.GetProperty("orderId").GetGuid());
        Assert.Equal("SQ-123", joined.GetProperty("orderNumber").GetString());
        Assert.NotEqual(owner.GetProperty("participantId").GetGuid(), joined.GetProperty("participantId").GetGuid());
        late.DefaultRequestHeaders.Add(header, joined.GetProperty("participantToken").GetString());
        var bill = await Read(await late.GetAsync(path));
        Assert.False(bill.GetProperty("canConfigure").GetBoolean());
        Assert.Equal("Paid", bill.GetProperty("shares")[0].GetProperty("status").GetString());
        Assert.False(bill.GetProperty("shares")[0].GetProperty("isMine").GetBoolean());
        await Error(await late.PostAsJsonAsync(path + "/quote", Share(0, 3)), "ALLOCATION_UNAVAILABLE");
        var quote = await Read(await late.PostAsJsonAsync(path + "/quote", Share(1, 3)));
        Assert.Equal(1000, quote.GetProperty("amountCents").GetInt64());
        var paid = await Read(await Submit(late, path + "/payments", Share(1, 3)));
        Assert.True(paid.GetProperty("isFullyPaid").GetBoolean());
        Assert.Equal(JsonValueKind.Null, (await ActiveBill()).ValueKind);
        await Error(await late.PostAsJsonAsync(path + "/join", qr), "BILL_UNAVAILABLE");
    }

    [RequiresPostgresFact]
    public async Task SplitBillJoinRequiresTableQrAndOpenOrderEvenWithParticipantToken()
    {
        var (path, _, _) = await SplitCart();
        foreach (var qrToken in new[] { "wrong-table", "", " " })
            await Error(await _guestClient.PostAsJsonAsync(path + "/join", new { qrToken }),
                "FORBIDDEN", HttpStatusCode.Forbidden);
        await _api.UseDbAsync(async db =>
        {
            (await db.Orders.SingleAsync()).Status = OrderStatus.Cancelled;
            await db.SaveChangesAsync();
        });
        Assert.Equal(JsonValueKind.Null, (await ActiveBill()).ValueKind);
        await Error(await _guestClient.PostAsJsonAsync(path + "/join", new { qrToken = "table-two" }), "BILL_UNAVAILABLE");
    }

    [RequiresPostgresFact]
    public async Task SplitBillJoinDoesNotGrantConfigurationOrBypassDisabledPayments()
    {
        var (path, _, _) = await SplitCart();
        using var late = _api.CreateClient();
        var qr = new { qrToken = "table-two" };
        var joined = await Read(await late.PostAsJsonAsync(path + "/join", qr));
        late.DefaultRequestHeaders.Add("X-Cart-Participant-Token", joined.GetProperty("participantToken").GetString());
        Assert.False((await Read(await late.GetAsync(path))).GetProperty("canConfigure").GetBoolean());
        await Error(await late.PutAsJsonAsync(path, new { mode = "Custom", expectedRevision = 0 }),
            "FORBIDDEN", HttpStatusCode.Forbidden);
        Assert.True((await Read(await _guestClient.GetAsync(path))).GetProperty("canConfigure").GetBoolean());

        await _api.UseDbAsync(async db =>
        {
            (await db.Restaurants.SingleAsync()).StripeChargesEnabled = false;
            await db.SaveChangesAsync();
        });
        Assert.Equal(JsonValueKind.Null, (await ActiveBill()).ValueKind);
        await Error(await late.PostAsJsonAsync(path + "/join", qr), "BILL_UNAVAILABLE");
    }

    [RequiresPostgresFact]
    public async Task SplitSquareItemsAreExclusiveAndOnlyLastCaptureAccepts()
    {
        await Connect();
        var (path, other, item) = await SplitCart();
        var config = new { mode = "Items", expectedRevision = 0 };
        await Error(await other.PutAsJsonAsync(path, config), "FORBIDDEN", HttpStatusCode.Forbidden);
        await Read(await _guestClient.PutAsJsonAsync(path, config));
        object Selection(int revision, int unit) => new
        {
            expectedRevision = revision, items = new[] { new { orderItemId = item, unitIndices = new[] { unit } } },
            checkout = new { squareToken = "cnon:card-nonce-ok", amountCents = 1000, locationId = Location }
        };
        var quote = await Read(await other.PostAsJsonAsync(path + "/quote", Selection(1, 0)));
        Assert.Equal(1000, quote.GetProperty("square").GetProperty("amountCents").GetInt64());
        Assert.Equal(0, _square.Charges);
        var key = Guid.NewGuid();
        var first = await Read(await Submit(other, path + "/payments", Selection(1, 0), key));
        Assert.Equal("PartiallyPaid", first.GetProperty("orderPaymentStatus").GetString());
        Assert.Equal("complete", first.GetProperty("mode").GetString());
        Assert.Equal(3, first.GetProperty("revision").GetInt64());
        var replay = await Read(await Submit(other, path + "/payments", Selection(1, 0), key));
        Assert.Equal(first.GetProperty("paymentId").GetGuid(), replay.GetProperty("paymentId").GetGuid());
        Assert.Equal(1, _square.Charges);
        await Error(await Submit(other, path + "/payments", Selection(1, 1), key), "IDEMPOTENCY_CONFLICT");
        await Error(await Submit(_guestClient, path + "/payments", Selection(3, 0)), "ALLOCATION_UNAVAILABLE");
        await Error(await Submit(_guestClient, path + "/payments", Selection(1, 1)), "STALE_BILL");
        await Error(await _guestClient.PutAsJsonAsync(path, config), "SPLIT_MODE_LOCKED");
        Assert.Equal(HttpStatusCode.Conflict, (await Pay()).StatusCode);
        using var expiry = ActivatorUtilities.CreateInstance<AbandonedOrderExpiryService>(_api.Services);
        Assert.Equal(0, await expiry.ExpireBatchAsync(default));
        var state = await Read(await other.GetAsync(path));
        Assert.Equal("T2", state.GetProperty("tableNumber").GetString());
        Assert.Equal("Square Kitchen", state.GetProperty("restaurantName").GetString());
        Assert.Equal("Pending", state.GetProperty("orderStatus").GetString());
        Assert.True(state.GetProperty("items")[0].GetProperty("units")[0].GetProperty("isMine").GetBoolean());
        var final = await Read(await Submit(_guestClient, path + "/payments", Selection(3, 1)));
        Assert.True(final.GetProperty("isFullyPaid").GetBoolean());
        await _api.UseDbAsync(async db =>
        {
            var order = await db.Orders.SingleAsync();
            Assert.Equal(OrderStatus.Accepted, order.Status);
            Assert.Equal(2000, order.PaidAmountCents);
            Assert.NotNull(order.FullyPaidAt);
            Assert.NotNull((await db.OrderPaymentPlans.SingleAsync()).ClosedAt);
            Assert.All(await db.Payments.ToListAsync(), p => Assert.Equal(25, p.PlatformFeeAmountCents));
        });
    }

    [RequiresPostgresFact]
    public async Task SplitStripeSessionIsPrivateAndVerifiedBeforeRelease()
    {
        var (path, other, _) = await SplitCart();
        await Read(await _guestClient.PutAsJsonAsync(path, new { mode = "Equal", splitCount = 2, expectedRevision = 0 }));
        var session = new Stripe.Checkout.Session { Id = "cs_split", Status = "open", ClientSecret = "secret-private" };
        _stripe.Answering("checkout/sessions", session);
        var body = new { expectedRevision = 1, shareIndices = new[] { 0 }, checkout = new { embedded = true } };
        var response = await Read(await Submit(other, path + "/payments", body));
        Assert.Equal("secret-private", response.GetProperty("stripe").GetProperty("clientSecret").GetString());
        Assert.Equal(1000, Assert.Single(_stripe.LastCheckout!.LineItems).PriceData.UnitAmount);
        var url = path + "/payments/" + response.GetProperty("paymentId").GetString();
        Assert.Equal(1000, (await ActiveBill()).GetProperty("reservedCents").GetInt64());
        using var late = _api.CreateClient();
        var joined = await Read(await late.PostAsJsonAsync(path + "/join", new { qrToken = "table-two" }));
        late.DefaultRequestHeaders.Add("X-Cart-Participant-Token", joined.GetProperty("participantToken").GetString());
        var held = await Read(await late.GetAsync(path));
        Assert.Equal("Reserved", held.GetProperty("shares")[0].GetProperty("status").GetString());
        Assert.False(held.GetProperty("shares")[0].GetProperty("isMine").GetBoolean());
        var view = await Read(await _guestClient.GetAsync(path));
        Assert.DoesNotContain("secret-private", view.ToString());
        Assert.DoesNotContain("cs_split", view.ToString());
        Assert.Equal(1000, view.GetProperty("reservedCents").GetInt64());
        await Error(await _guestClient.GetAsync(url), "FORBIDDEN", HttpStatusCode.Forbidden);
        await Error(await Submit(_guestClient, url + "/cancel", new { }), "FORBIDDEN", HttpStatusCode.Forbidden);
        Assert.Equal(HttpStatusCode.Conflict, (await Pay(null)).StatusCode);
        await Error(await Submit(_guestClient, path + "/payments", body), "PAYMENT_IN_PROGRESS");
        using var expiry = ActivatorUtilities.CreateInstance<AbandonedOrderExpiryService>(_api.Services);
        Assert.Equal(0, await expiry.ExpireBatchAsync(default));
        Assert.Equal(HttpStatusCode.Accepted, (await Submit(other, url + "/cancel", new { })).StatusCode);
        session.Status = "expired";
        var cancelled = await Read(await Submit(other, url + "/cancel", new { }));
        Assert.Equal("Available", cancelled.GetProperty("shares")[0].GetProperty("status").GetString());
        Assert.True((await Read(await other.GetAsync(url))).GetProperty("canRetry").GetBoolean());
    }

    [RequiresPostgresFact]
    public async Task SplitStripeSyncCapturesOnceAcrossRepeatedConfirmations()
    {
        var (path, other, _) = await SplitCart();
        await Read(await _guestClient.PutAsJsonAsync(path, new { mode = "Custom", expectedRevision = 0 }));
        _stripe.Answering("checkout/sessions", new Stripe.Checkout.Session
        {
            Id = "cs_split", Status = "complete", PaymentIntentId = "pi_split", Url = "https://example.test/checkout"
        }).Answering("payment_intents", new Stripe.PaymentIntent
        {
            Id = "pi_split", AmountReceived = 750, Currency = "aud", Status = "succeeded"
        });
        await Read(await Submit(other, path + "/payments", new { expectedRevision = 1, amountCents = 750 }));
        for (var i = 0; i < 2; i++)
            await Read(await other.PostAsJsonAsync("/api/payments/stripe/checkout-session/confirm", new { sessionId = "cs_split" }));
        var state = await Read(await other.GetAsync(path));
        Assert.Equal(750, state.GetProperty("paidCents").GetInt64());
        Assert.Equal(1250, state.GetProperty("availableCents").GetInt64());
        Assert.Equal(3, state.GetProperty("revision").GetInt64());
        Assert.Equal("PartiallyPaid", state.GetProperty("paymentStatus").GetString());
    }

    [RequiresPostgresFact]
    public async Task SplitSquareDeclineReleasesTheShare()
    {
        await Connect();
        _square.Decline = true;
        var (path, other, _) = await SplitCart();
        await Read(await _guestClient.PutAsJsonAsync(path, new { mode = "Equal", splitCount = 2, expectedRevision = 0 }));
        var body = new { expectedRevision = 1, shareIndices = new[] { 0 },
            checkout = new { squareToken = "cnon:card-nonce-ok", amountCents = 1000, locationId = Location } };
        await Error(await Submit(other, path + "/payments", body), "PAYMENT_FAILED", HttpStatusCode.PaymentRequired);
        var state = await Read(await other.GetAsync(path));
        Assert.Equal(0, state.GetProperty("reservedCents").GetInt64());
        Assert.Equal("Available", state.GetProperty("shares")[0].GetProperty("status").GetString());
    }

    [RequiresPostgresFact]
    public async Task SplitConcurrentStartsReserveOnlyOnceAndSquareWebhookSettlesOnce()
    {
        await Connect();
        _square.Timeout = true;
        var (path, other, _) = await SplitCart();
        await Read(await _guestClient.PutAsJsonAsync(path, new { mode = "Custom", expectedRevision = 0 }));
        var body = new { expectedRevision = 1, amountCents = 1000,
            checkout = new { squareToken = "cnon:card-nonce-ok", amountCents = 1000, locationId = Location } };
        var results = await Task.WhenAll(Submit(other, path + "/payments", body),
            Submit(_guestClient, path + "/payments", body));
        Assert.Single(results, r => r.StatusCode == HttpStatusCode.Accepted);
        await Error(results.Single(r => r.StatusCode == HttpStatusCode.Conflict), "PAYMENT_IN_PROGRESS");
        Assert.Equal(1, _square.Charges);
        for (var i = 0; i < 2; i++)
            Assert.Equal(HttpStatusCode.OK, (await Notify("payment.updated", _square.PaymentId!,
                new { payment = _square.LatestPayment })).StatusCode);
        var state = await Read(await other.GetAsync(path));
        Assert.Equal(3, state.GetProperty("revision").GetInt64());
        Assert.Equal(1000, state.GetProperty("paidCents").GetInt64());
        Assert.Equal(0, state.GetProperty("reservedCents").GetInt64());
        Assert.Equal("PartiallyPaid", state.GetProperty("paymentStatus").GetString());
    }

    [RequiresPostgresFact]
    public async Task SplitConfigurationReplaysWithoutAdvancingRevisionAndRejectsMalformedRequests()
    {
        var (path, other, _) = await SplitCart();
        _guestClient.DefaultRequestHeaders.Add("Idempotency-Key", Guid.NewGuid().ToString());
        for (var i = 0; i < 2; i++)
        {
            var result = await Read(await _guestClient.PutAsJsonAsync(path, new { expectedRevision = 0, mode = "Custom" }));
            Assert.Equal(1, result.GetProperty("revision").GetInt64());
        }
        await Error(await _guestClient.PutAsJsonAsync(path, new { expectedRevision = 1, mode = "Items" }),
            "IDEMPOTENCY_CONFLICT");
        await Error(await other.PostAsJsonAsync(path + "/quote", new { amountCents = "oops" }),
            "INVALID_SELECTION", HttpStatusCode.BadRequest);
        await Error(await other.PostAsJsonAsync(path + "/payments", new { expectedRevision = 1, amountCents = 1000 }),
            "INVALID_IDEMPOTENCY_KEY", HttpStatusCode.BadRequest);
    }

    [RequiresPostgresFact]
    public async Task SplitStripeSignedEventsVerifyAmountAndAcceptOnlyOnFinalShare()
    {
        var (path, other, _) = await SplitCart();
        await Read(await _guestClient.PutAsJsonAsync(path, new { mode = "Equal", splitCount = 2, expectedRevision = 0 }));
        for (var index = 0; index < 2; index++)
        {
            var sessionId = $"cs_share{index}";
            _stripe.Answering("checkout/sessions", new Stripe.Checkout.Session
            {
                Id = sessionId, Status = "open", Url = "https://example.test/checkout"
            });
            var response = await Read(await Submit(other, path + "/payments",
                new { expectedRevision = 1 + index * 2, shareIndices = new[] { index } }));
            var metadata = new { paymentId = response.GetProperty("paymentId").GetGuid() };
            object Session(long amount) => new
            {
                @object = "checkout.session", id = sessionId, metadata, amount_total = amount, currency = "aud",
                payment_status = "paid", payment_intent = $"pi_share{index}"
            };
            await StripeEvent("checkout.session.completed", Session(2000));
            var held = await Read(await other.GetAsync(path));
            Assert.Equal(1000, held.GetProperty("reservedCents").GetInt64());
            await StripeEvent("checkout.session.completed", Session(1000));
            await StripeEvent("payment_intent.succeeded", new
            {
                @object = "payment_intent", id = $"pi_share{index}", metadata, amount_received = 1000, currency = "aud"
            });
            var state = await Read(await other.GetAsync(path));
            Assert.Equal(3 + index * 2, state.GetProperty("revision").GetInt64());
            Assert.Equal(index == 0 ? "Pending" : "Accepted", state.GetProperty("orderStatus").GetString());
        }
    }

    [RequiresPostgresFact]
    public async Task SplitMigrationBackfillsGrossOnceForMultipleRefunds()
    {
        await Connect();
        await Read(await Pay());
        await Read(await Refund(200));
        await Read(await Refund(300));
        await _api.UseDbAsync(async db =>
        {
            var migrator = db.GetService<IMigrator>();
            await migrator.MigrateAsync("20261230070115_AddPaymentRefundFees");
            await migrator.MigrateAsync();
            var order = await db.Orders.AsNoTracking().SingleAsync();
            Assert.Equal(1000, order.PaidAmountCents);
            Assert.Equal(500, order.RefundedAmountCents);
            Assert.NotNull(order.FullyPaidAt);
            Assert.Equal(PaymentStatus.PartiallyRefunded, order.PaymentStatus);
            Assert.False(db.Database.HasPendingModelChanges());
        });
    }
}
