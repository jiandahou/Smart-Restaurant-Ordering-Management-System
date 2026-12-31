using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using DineFlow.Api.Compliance;
using DineFlow.Api.Hubs;
using DineFlow.Api.Options;
using DineFlow.Infrastructure.Menu;
using DineFlow.Api.Services;
using DineFlow.Api.Services.Square;
using DineFlow.Application.Authorization;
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

public sealed partial class SquarePaymentIntegrationTests : IAsyncLifetime
{
    private readonly SquareTestHandler _square = new();
    private readonly System.Collections.Concurrent.ConcurrentQueue<string> _orderEvents = new();
    private readonly StubStripeClient _stripe = new();
    private readonly DineFlowApiFactory _api = new();
    private readonly Guid _venue = Guid.NewGuid();
    private readonly Guid _order = Guid.NewGuid();
    private readonly string _guest = GuestAccessTokenService.Issue().Token;
    private HttpClient _admin = null!;
    private HttpClient _guestClient = null!;
    private string Settings => $"/api/restaurant/{_venue}";

    public async Task InitializeAsync()
    {
        _api.Stripe = _stripe;
        _api.ConfigureServices = services =>
        {
            services.AddSingleton(TestServiceStubs.CreateOrderRealtimeNotifier(_orderEvents.Enqueue));
            services.PostConfigure<SquareOptions>(Configure);
            services.PostConfigure<StripeOptions>(s =>
            {
                s.PublishableKey = "pk_test_checkout";
                s.SuccessUrl = "https://restaurant.test/payment/success";
                s.CancelUrl = "https://restaurant.test/payment/cancelled";
            });
            services.AddHttpClient<SquareApi>().ConfigurePrimaryHttpMessageHandler(() => _square);
        };
        await _api.InitializeAsync();
        if (_api.ConnectionString == null) return;
        _guestClient = _api.CreateClient();
        await _api.UseDbAsync(async db =>
        {
            var venue = FrontCounterScenario.Restaurant(_venue, "Square Kitchen");
            venue.OrderPlatformFeeBps = 250;
            venue.StripeAccountId = "acct_original";
            venue.StripeChargesEnabled = true;
            venue.AutoAcceptOrders = true;
            db.Restaurants.Add(venue);
            db.Orders.Add(NewOrder(_order, "SQ-123"));
            await db.SaveChangesAsync();
        });
        _admin = await _api.SignInAsAsync("owner-sq@dineflow.test", ApplicationRoles.RestaurantOwner, _venue);
    }

    public Task DisposeAsync() => _api.DisposeAsync();

    private async Task<string> StartAsync()
    {
        var link = await Read(await _admin.PostAsync(Settings + "/square/connect-link", null));
        var url = new Uri(link.GetProperty("url").GetString()!);
        Assert.Equal("connect.squareupsandbox.com", url.Host);
        var query = QueryHelpers.ParseQuery(url.Query);
        Assert.Contains("PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS", query["scope"].ToString());
        Assert.False(query.ContainsKey("session"));
        return query["state"].ToString();
    }

    private static async Task<JsonElement> Read(HttpResponseMessage response)
    {
        var body = await response.Content.ReadAsStringAsync();
        Assert.True(response.IsSuccessStatusCode, $"{response.StatusCode}: {body}");
        Assert.DoesNotContain(Access, body);
        Assert.DoesNotContain(Refresh, body);
        return JsonSerializer.Deserialize<JsonElement>(body);
    }

    private Task<HttpResponseMessage> Finish(string state) =>
        _admin.PostAsJsonAsync("/api/restaurant/square/callback", new { state, code = "valid-code" });

    private Task<HttpResponseMessage> Select(string provider = "Square", string locationId = Location) =>
        _admin.PutAsJsonAsync(Settings + "/payment-provider", new { provider, locationId });

    private async Task Connect()
    {
        await Read(await Finish(await StartAsync()));
        await Read(await Select());
    }

    private Task<HttpResponseMessage> Pay(string? token = "cnon:card-nonce-ok", int amountCents = 1000,
        string locationId = Location, bool authorised = true, Guid? orderId = null) =>
        _guestClient.PostAsJsonAsync("/api/payments/checkout-session/order", new
        {
            orderId = orderId ?? _order, guestAccessToken = authorised ? _guest : "wrong",
            checkout = new { embedded = true, squareToken = token, amountCents, locationId }
        });

    private Task<HttpResponseMessage> Refund(long amountCents) =>
        _admin.PostAsJsonAsync($"/api/admin/orders/{_order}/refund", new { amountCents, reason = "Staff only" });

    private async Task CheckGuestBalance(long returned, long remaining, bool pending = false)
    {
        var orders = await Read(await _guestClient.PostAsJsonAsync("/api/order/guest", new
        {
            orders = new[] { new { orderId = _order, guestAccessToken = _guest } }
        }));
        var balance = Assert.Single(orders.EnumerateArray()).GetProperty("refundBalance");
        Assert.Equal(returned, balance.GetProperty("alreadyRefundedAmountCents").GetInt64());
        Assert.Equal(remaining, balance.GetProperty("refundableAmountCents").GetInt64());
        Assert.Equal(pending, balance.GetProperty("hasPendingRefund").GetBoolean());
    }

    private async Task<HttpResponseMessage> Notify(string type, string id, object payload, string seller = Seller,
        bool invalid = false, string? eventId = null)
    {
        var body = JsonSerializer.Serialize(new
        {
            type, merchant_id = seller, event_id = eventId ?? Guid.NewGuid().ToString(), created_at = DateTime.UtcNow,
            data = new { id, @object = payload }
        });
        var signature = HMACSHA256.HashData(Encoding.UTF8.GetBytes(SignatureKey),
            Encoding.UTF8.GetBytes((invalid ? "https://different.test" : Url) + body));
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/payments/square/webhook")
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json")
        };
        request.Headers.Add("x-square-hmacsha256-signature", Convert.ToBase64String(signature));
        return await _guestClient.SendAsync(request);
    }

    [RequiresPostgresFact]
    public async Task ConnectRequiresTheSameAdminAndSingleUseState_AndDoesNotSwitchVenuesUntilExplicitlyChosen()
    {
        Assert.Equal(HttpStatusCode.Conflict, (await Select()).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Select("Cash")).StatusCode);
        var state = await StartAsync();
        using var manager = await _api.SignInAsAsync("manager@dineflow.test", ApplicationRoles.Admin, _venue);
        Assert.Equal(HttpStatusCode.Forbidden, (await manager.PostAsync(Settings + "/square/connect-link", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await manager.PutAsJsonAsync(Settings + "/payment-provider",
            new { provider = "Square", locationId = Location })).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await manager.DeleteAsync(Settings + "/square/connection")).StatusCode);
        var otherId = Guid.NewGuid();
        await _api.UseDbAsync(async db =>
        {
            db.Restaurants.Add(FrontCounterScenario.Restaurant(otherId, "Other Kitchen"));
            await db.SaveChangesAsync();
        });
        using var other = await _api.SignInAsAsync("other-sq@dineflow.test", ApplicationRoles.RestaurantOwner, otherId);
        Assert.Equal(HttpStatusCode.Forbidden, (await other.PostAsync(Settings + "/square/connect-link", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await other.PutAsJsonAsync(Settings + "/payment-provider",
            new { provider = "Square", locationId = Location })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await other.PostAsJsonAsync("/api/restaurant/square/callback",
            new { state, code = "valid-code" })).StatusCode);
        var settings = await Read(await Finish(state));
        Assert.True(settings.GetProperty("squareConnected").GetBoolean());
        Assert.Equal("Stripe", settings.GetProperty("onlinePaymentProvider").GetString());
        Assert.Equal(HttpStatusCode.BadRequest, (await Finish(state)).StatusCode);
        Assert.Equal(1, _square.Grants);
        var locations = await Read(await _admin.GetAsync(Settings + "/square/locations"));
        Assert.Equal(Location, Assert.Single(locations.EnumerateArray()).GetProperty("id").GetString());
        Assert.Equal(HttpStatusCode.Conflict, (await Select(locationId: "foreign")).StatusCode);
        var selected = await Read(await Select());
        Assert.Equal("Square", selected.GetProperty("onlinePaymentProvider").GetString());
        Assert.True(selected.GetProperty("onlinePaymentsEnabled").GetBoolean());
        await Read(await _admin.GetAsync("/api/restaurant"));
        await _api.UseDbAsync(async db =>
        {
            var grant = await db.SquareConnections.SingleAsync();
            Assert.Null(grant.State);
            Assert.DoesNotContain(Access, grant.ProtectedTokens);
            Assert.DoesNotContain(Refresh, grant.ProtectedTokens);
            grant.RefreshedAt = DateTime.UtcNow.AddDays(-8);
            await db.SaveChangesAsync();
        });
        await Read(await _admin.GetAsync(Settings + "/square/locations"));
        Assert.Equal("refresh_token", _square.LastGrantType);
    }

    [RequiresPostgresFact]
    public async Task FormCannotChargeOrReserve_AndTamperedRequestsNeverReachSquare()
    {
        await Connect();
        var form = await Read(await Pay(null));
        Assert.Equal("square", form.GetProperty("mode").GetString());
        Assert.Equal(1000, form.GetProperty("square").GetProperty("amountCents").GetInt64());
        Assert.Equal("AUD", form.GetProperty("square").GetProperty("currency").GetString());
        Assert.Equal(HttpStatusCode.Unauthorized, (await Pay(authorised: false)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Pay(amountCents: 1)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Pay(locationId: "other")).StatusCode);
        foreach (var token in new[] { "CASH", "EXTERNAL", "ccof:existing", "bnon:bank-nonce-ok" })
            Assert.Equal(HttpStatusCode.BadRequest, (await Pay(token)).StatusCode);
        await _api.UseDbAsync(async db => Assert.False(await db.Payments.AnyAsync()));
        await Read(await Select("Stripe"));
        Assert.Equal(HttpStatusCode.Conflict, (await Pay()).StatusCode);
        Assert.Empty(_stripe.Requested);
        Assert.Equal(0, _square.Charges);
    }

    [RequiresPostgresFact]
    public async Task ConcurrentGuestPaymentsChargeOnce_AndPartialThenFullRefundFollowsOriginalSellerAfterSwitch()
    {
        await Connect();
        var replies = await Task.WhenAll(Pay(), Pay());
        Assert.Contains(replies, r => r.IsSuccessStatusCode);
        foreach (var reply in replies)
            Assert.True(reply.StatusCode is HttpStatusCode.Conflict or HttpStatusCode.OK, await reply.Content.ReadAsStringAsync());
        Assert.Equal(1, _square.Charges);
        Assert.Equal(HttpStatusCode.Conflict, (await Pay()).StatusCode);
        await Read(await Select("Stripe"));
        await _api.UseDbAsync(async db =>
        {
            var paid = await db.Payments.Include(p => p.Order).SingleAsync();
            Assert.Equal(PaymentStatus.Paid, paid.Status);
            Assert.Equal(OrderStatus.Accepted, paid.Order!.Status);
            Assert.Equal(959, paid.NetAmountCents);
            Assert.Null(paid.StripeAccountId);
            Assert.Equal(16, paid.SquareFeeAmountCents);
            Assert.Equal(Seller, paid.SquareMerchantId);
            Assert.Equal(Location, paid.SquareLocationId);
            Assert.DoesNotContain("cnon:", JsonSerializer.Serialize(await db.PaymentEventLogs.ToListAsync()));
        });
        await Read(await Refund(300));
        await CheckGuestBalance(300, 700);
        Assert.Equal(HttpStatusCode.Conflict, (await Refund(701)).StatusCode);
        await Read(await Refund(700));
        await CheckGuestBalance(1000, 0);
        await _api.UseDbAsync(async db =>
        {
            var payment = await db.Payments.Include(p => p.Refunds).SingleAsync();
            Assert.Equal(PaymentStatus.Refunded, payment.Status);
            Assert.Equal(2, payment.Refunds.Count);
            Assert.All(payment.Refunds, refund => Assert.Equal("Square", refund.Provider));
        });
        Assert.Equal(2, _square.Refunds);
        Assert.Empty(_stripe.Requested);
    }

    [RequiresPostgresFact]
    public async Task LateFeeAfterFullRefundRefreshesTheLedgerOnceWithoutAnotherPaymentEvent()
    {
        await Connect();
        _square.FeePending = true;
        await Read(await Pay());
        await Read(await Refund(1000));
        await _api.UseDbAsync(async db => Assert.Null((await db.Payments.SingleAsync()).SquareFeeAmountCents));
        _orderEvents.Clear();
        _square.FeePending = false;
        var data = new { payment = _square.Payment() };
        for (var i = 0; i < 2; i++)
            Assert.Equal(HttpStatusCode.OK, (await Notify("payment.updated", _square.PaymentId!, data)).StatusCode);

        Assert.Equal(OrderRealtimeEvents.OrderUpdated, Assert.Single(_orderEvents));
        await _api.UseDbAsync(async db =>
        {
            var payment = await db.Payments.SingleAsync();
            Assert.Equal(16, payment.SquareFeeAmountCents);
            Assert.Equal(959, payment.NetAmountCents);
            Assert.Equal(PaymentStatus.Refunded, payment.Status);
            Assert.Equal(1, await db.PaymentEventLogs.CountAsync(l => l.Status == "Paid"));
        });
        await CheckGuestBalance(1000, 0);
        Assert.Equal(1, _square.Charges);
        Assert.Equal(1, _square.Refunds);
    }

    [RequiresPostgresFact]
    public async Task WorkerCanRecoverAMissedFeeAfterAPartialRefund()
    {
        await Connect();
        _square.FeePending = true;
        await Read(await Pay());
        await Read(await Refund(300));
        await _api.UseDbAsync(async db =>
        {
            var payment = await db.Payments.SingleAsync();
            Assert.Null(payment.SquareFeeAmountCents);
            payment.CreatedAt = DateTime.UtcNow.AddHours(-1);
            payment.LastSyncedAt = payment.CreatedAt;
            await db.SaveChangesAsync();
        });
        _square.FeePending = false;
        _square.LatestPayment = _square.Payment();
        using var worker = ActivatorUtilities.CreateInstance<SquareReconciliationWorker>(_api.Services);
        await worker.RunBatchAsync(CancellationToken.None);
        await _api.UseDbAsync(async db =>
        {
            var payment = await db.Payments.SingleAsync();
            Assert.Equal(16, payment.SquareFeeAmountCents);
            Assert.Equal(PaymentStatus.PartiallyRefunded, payment.Status);
        });
        await CheckGuestBalance(300, 700);
        Assert.Equal(1, _square.Charges);
        Assert.Equal(1, _square.Refunds);
    }

    [RequiresPostgresFact]
    public async Task LostResponseBlocksRetryUntilSignedMatchingPaymentArrives_DuplicateAndStaleNoticesAreHarmless()
    {
        await Connect();
        _square.Timeout = true;
        Assert.Equal("pending", (await Read(await Pay())).GetProperty("mode").GetString());
        await Read(await Select("Stripe"));
        Assert.Equal("pending", (await Read(await Pay(null))).GetProperty("mode").GetString());
        Assert.Empty(_stripe.Requested);
        var id = _square.PaymentId!;
        var data = new { payment = _square.LatestPayment };
        Assert.Equal(HttpStatusCode.Unauthorized, (await Notify("payment.updated", id, data, invalid: true)).StatusCode);
        await Notify("payment.updated", id, data, seller: "someone-else");
        await Notify("payment.updated", id, new { payment = _square.Payment(location: "wrong") });
        await Notify("payment.updated", id, new { payment = _square.Payment(amount: 999) });
        await Notify("payment.updated", id, new { payment = _square.Payment(currency: "USD") });
        await Notify("payment.updated", id, new { payment = _square.Payment(source: "CASH") });
        await _api.UseDbAsync(async db => Assert.Equal(PaymentStatus.Pending, (await db.Orders.SingleAsync()).PaymentStatus));
        Assert.Equal(HttpStatusCode.OK, (await Notify("payment.updated", id, data, eventId: "evt-1")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Notify("payment.updated", id, data, eventId: "evt-1")).StatusCode);
        await Notify("payment.updated", id, new { payment = _square.Payment(status: "PENDING", updatedAt: DateTime.UtcNow.AddDays(-1)) });
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(PaymentStatus.Paid, (await db.Orders.SingleAsync()).PaymentStatus);
            Assert.Equal(1, await db.SquareWebhookEvents.CountAsync(e => e.EventId == "evt-1"));
            Assert.Equal(1, await db.PaymentEventLogs.CountAsync(l => l.Status == "Paid"));
        });
        Assert.Equal(1, _square.Charges);
    }

    [RequiresPostgresFact]
    public async Task LostResponseCanBeRecoveredByManualSync_RefundWebhookRecoversOriginalRefund()
    {
        await Connect();
        _square.DifferentAmount = true;
        Assert.Equal("pending", (await Read(await Pay())).GetProperty("mode").GetString());
        _square.LatestPayment = _square.Payment();
        var id = Guid.Parse(_square.Reference!);
        await Read(await _admin.PostAsync($"/api/payments/{id}/sync", null));
        _square.FailRefund = true;
        Assert.Equal(HttpStatusCode.BadGateway, (await Refund(150)).StatusCode);
        var data = new { refund = _square.LatestRefund };
        Assert.Equal(HttpStatusCode.OK, (await Notify("refund.updated", _square.RefundId!, data)).StatusCode);
        await Notify("refund.updated", _square.RefundId!, data);
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(PaymentStatus.PartiallyRefunded, (await db.Payments.SingleAsync()).Status);
            Assert.Equal(PaymentRefundStatus.Succeeded, (await db.PaymentRefunds.SingleAsync()).Status);
        });
        Assert.Equal(1, _square.Refunds);
    }

    [RequiresPostgresFact]
    public async Task DefinitiveDeclineAllowsFreshAttempt_RevocationDisablesOrdersWithoutSilentFallback()
    {
        await Connect();
        _square.Decline = true;
        Assert.Equal(HttpStatusCode.PaymentRequired, (await Pay()).StatusCode);
        var payments = await Read(await _admin.GetAsync("/api/payments"));
        var failed = Assert.Single(payments.GetProperty("items").EnumerateArray());
        Assert.Equal("Failed", failed.GetProperty("status").GetString());
        Assert.Equal(1000, failed.GetProperty("amountCents").GetInt64());
        Assert.Equal(0, failed.GetProperty("refundableAmountCents").GetInt64());
        var orders = await Read(await _admin.GetAsync("/api/admin/orders"));
        var failedOrder = Assert.Single(orders.GetProperty("items").EnumerateArray());
        Assert.Equal(0, failedOrder.GetProperty("latestPayment").GetProperty("refundableAmountCents").GetInt64());
        _square.Decline = false;
        var prepared = await Read(await Pay(null));
        Assert.Equal("square", prepared.GetProperty("mode").GetString());
        var revoked = new { revocation = new { revoked_at = DateTime.UtcNow.AddSeconds(1) } };
        Assert.Equal(HttpStatusCode.OK, (await Notify("oauth.authorization.revoked", "id", revoked)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Pay()).StatusCode);
        var s = await Read(await _admin.GetAsync(Settings + "/payment-settings"));
        Assert.False(s.GetProperty("onlinePaymentsEnabled").GetBoolean());
        Assert.Equal("Square", s.GetProperty("onlinePaymentProvider").GetString());
        Assert.Empty(_stripe.Requested);
    }

    [RequiresPostgresFact]
    public async Task SharedCartAllowsOnlyTheSubmitterToPrepareOrSubmitPayment()
    {
        await Connect();
        var submitter = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var other = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var cart = new Cart
        {
            RestaurantId = _venue, OrderId = _order, Status = CartStatus.Submitted, ExpiresAt = DateTime.UtcNow.AddHours(1),
            Participants = [new CartParticipant { ParticipantTokenHash = CartAccessService.HashParticipantToken(submitter) },
                new CartParticipant { ParticipantTokenHash = CartAccessService.HashParticipantToken(other) }]
        };
        cart.SubmittedByParticipantId = cart.Participants.First().Id;
        await _api.UseDbAsync(async db => { db.Carts.Add(cart); await db.SaveChangesAsync(); });

        async Task<HttpResponseMessage> Send(string participant, bool charge)
        {
            using var msg = new HttpRequestMessage(HttpMethod.Post, $"/api/public/carts/{cart.Id}/payment-session");
            msg.Headers.Add("X-Cart-Participant-Token", participant);
            if (charge) msg.Content = JsonContent.Create(new { squareToken = "cnon:card-nonce-ok", amountCents = 1000, locationId = Location });
            return await _guestClient.SendAsync(msg);
        }
        Assert.Equal(HttpStatusCode.Forbidden, (await Send(other, false)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await Send(other, true)).StatusCode);
        Assert.Equal("square", (await Read(await Send(submitter, false))).GetProperty("mode").GetString());
        Assert.Equal(0, _square.Charges);
        Assert.Equal("complete", (await Read(await Send(submitter, true))).GetProperty("mode").GetString());
        Assert.Equal(1, _square.Charges);
    }

    [RequiresPostgresFact]
    public async Task PendingRefundKeepsTheReservationUntilCompletionAndDoesNotStack()
    {
        await Connect();
        await Read(await Pay());
        _square.PendingRefund = true;
        var first = await Refund(250);
        Assert.Equal(HttpStatusCode.Accepted, first.StatusCode);
        var result = await Read(first);
        Assert.True(result.GetProperty("latestPayment").GetProperty("hasPendingRefund").GetBoolean());
        Assert.Equal(750, result.GetProperty("latestPayment").GetProperty("refundableAmountCents").GetInt64());
        await CheckGuestBalance(0, 750, pending: true);
        await Refund(250);
        Assert.Equal(1, _square.Refunds);
        var completed = new
        {
            id = _square.RefundId, location_id = Location, payment_id = _square.PaymentId, status = "COMPLETED",
            amount_money = new { amount = 250, currency = "AUD" }, updated_at = DateTime.UtcNow.AddSeconds(1)
        };
        Assert.Equal(HttpStatusCode.OK, (await Notify("refund.updated", _square.RefundId!, new { refund = completed })).StatusCode);
        await Notify("refund.updated", _square.RefundId!, new { refund = _square.LatestRefund });
        await CheckGuestBalance(250, 750);
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(PaymentRefundStatus.Succeeded, (await db.PaymentRefunds.SingleAsync()).Status);
            Assert.Equal(PaymentStatus.PartiallyRefunded, (await db.Orders.SingleAsync()).PaymentStatus);
        });
    }

    [RequiresPostgresFact]
    public async Task LatePaymentOnARejectedOrderIsReturnedOnlyOnce()
    {
        await Connect();
        _square.Timeout = true;
        await Read(await Pay());
        await _api.UseDbAsync(async db =>
        {
            (await db.Orders.SingleAsync()).Status = OrderStatus.Rejected;
            await db.SaveChangesAsync();
        });
        for (var i = 0; i < 2; i++)
            Assert.Equal(HttpStatusCode.OK, (await Notify("payment.updated", _square.PaymentId!,
                new { payment = _square.LatestPayment })).StatusCode);
        Assert.Equal(1, _square.Refunds);
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(OrderStatus.Rejected, (await db.Orders.SingleAsync()).Status);
            Assert.Equal(PaymentStatus.Refunded, (await db.Orders.SingleAsync()).PaymentStatus);
        });
    }

    [RequiresPostgresFact]
    public async Task NonAustralianOrNonAudRestaurantsCannotSelectSquare()
    {
        await Connect();
        await Read(await Select("Stripe"));
        foreach (var (country, currency) in new[] { ("NZ", "AUD"), ("AU", "USD") })
        {
            await _api.UseDbAsync(async db =>
            {
                var venue = await db.Restaurants.SingleAsync();
                venue.CountryCode = country;
                venue.Currency = currency;
                await db.SaveChangesAsync();
            });
            Assert.Equal(HttpStatusCode.Conflict, (await _admin.PostAsync(Settings + "/square/connect-link", null)).StatusCode);
            Assert.Equal(HttpStatusCode.Conflict, (await Select()).StatusCode);
        }
        await _api.UseDbAsync(async db => Assert.Equal("Stripe", (await db.Restaurants.SingleAsync()).OnlinePaymentProvider));
    }

    [RequiresPostgresFact]
    public async Task DisconnectPausesSquareWithoutForcingStripeAndReconnectionRestoresHistoricalRefunds()
    {
        await Connect();
        await Read(await Pay());
        var paused = await Read(await _admin.DeleteAsync(Settings + "/square/connection"));
        Assert.False(paused.GetProperty("squareConnected").GetBoolean());
        Assert.False(paused.GetProperty("onlinePaymentsEnabled").GetBoolean());
        Assert.Equal("Square", paused.GetProperty("onlinePaymentProvider").GetString());
        Assert.Equal(HttpStatusCode.Conflict, (await Refund(250)).StatusCode);
        await _api.UseDbAsync(async db =>
        {
            Assert.False(await db.SquareConnections.AnyAsync());
            Assert.False(await db.PaymentRefunds.AnyAsync());
        });
        await Connect();
        await Read(await Refund(250));
        Assert.Equal(1, _square.Refunds);
        Assert.Empty(_stripe.Requested);
    }

    [RequiresPostgresFact]
    public async Task ConnectionCannotBeRemovedWithOutstandingPaymentsOrRefundsEvenAfterSwitching()
    {
        await Connect();
        _square.Timeout = true;
        await Read(await Pay());
        await Read(await Select("Stripe"));
        Assert.Equal(HttpStatusCode.Conflict, (await _admin.DeleteAsync(Settings + "/square/connection")).StatusCode);
        Assert.Equal("pending", (await Read(await Pay(null))).GetProperty("mode").GetString());
        Assert.Equal(HttpStatusCode.OK, (await Notify("payment.updated", _square.PaymentId!,
            new { payment = _square.LatestPayment })).StatusCode);
        _square.PendingRefund = true;
        Assert.Equal(HttpStatusCode.Accepted, (await Refund(100)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await _admin.DeleteAsync(Settings + "/square/connection")).StatusCode);
        Assert.Equal(1, _square.Charges);
        Assert.Equal(1, _square.Refunds);
        Assert.Empty(_stripe.Requested);
    }

    [RequiresPostgresFact]
    public async Task ExistingStripeRefundStillUsesTheStripePaymentWhenSquareIsActive()
    {
        _stripe.Answering("/v1/refunds", new Stripe.Refund
        {
            Id = "re_original", Amount = 450, Currency = "aud", Status = "succeeded", PaymentIntentId = "pi_original"
        });
        await _api.UseDbAsync(async db =>
        {
            var order = await db.Orders.SingleAsync();
            order.PaymentStatus = PaymentStatus.Paid;
            db.Payments.Add(new Payment
            {
                OrderId = order.Id, AmountCents = 1000, Currency = "aud", Provider = PaymentProviders.Stripe,
                StripeAccountId = "acct_original", ProviderPaymentIntentId = "pi_original",
                PaidAt = DateTime.UtcNow, Status = PaymentStatus.Paid
            });
            await db.SaveChangesAsync();
        });
        await Connect();
        await Read(await Refund(450));
        Assert.Equal(0, _square.Refunds);
        Assert.Contains("/v1/refunds", Assert.Single(_stripe.Requested));
        await _api.UseDbAsync(async db =>
        {
            var refund = await db.PaymentRefunds.SingleAsync();
            Assert.Equal("Stripe", refund.Provider);
            Assert.Equal("pi_original", refund.ProviderPaymentIntentId);
            Assert.Equal(PaymentRefundStatus.Succeeded, refund.Status);
        });
    }

    [RequiresPostgresFact]
    public async Task ExternalSquareRefundAndDisputeMapToTheOriginalPaymentAfterSwitch()
    {
        await Connect();
        await Read(await Pay());
        await Read(await Select("Stripe"));
        var dispute = new
        {
            id = "dispute-1", state = "EVIDENCE_REQUIRED", location_id = Location, reason = "DUPLICATE",
            amount_money = new { amount = 125, currency = "AUD" }, due_at = DateTime.UtcNow.AddDays(2),
            disputed_payment = new { payment_id = _square.PaymentId }
        };
        Assert.Equal(HttpStatusCode.OK, (await Notify("dispute.created", dispute.id, new { dispute })).StatusCode);
        var refund = new
        {
            id = "dashboard-refund", payment_id = _square.PaymentId, location_id = Location,
            amount_money = new { amount = 325, currency = "AUD" }, status = "COMPLETED", updated_at = DateTime.UtcNow
        };
        await Notify("refund.created", refund.id, new { refund }, seller: "foreign");
        await _api.UseDbAsync(async db => Assert.False(await db.PaymentRefunds.AnyAsync()));
        await Notify("refund.created", refund.id, new { refund });
        await Notify("refund.updated", refund.id, new { refund });
        await _api.UseDbAsync(async db =>
        {
            var payment = await db.Payments.SingleAsync();
            Assert.Equal("evidence_required", payment.DisputeStatus);
            Assert.Equal(125, payment.DisputeAmountCents);
            Assert.NotNull(payment.DisputeEvidenceDueBy);
            Assert.Equal(PaymentStatus.PartiallyRefunded, payment.Status);
            var external = await db.PaymentRefunds.SingleAsync();
            Assert.Equal(refund.id, external.ProviderRefundId);
            Assert.Equal(325, external.AmountCents);
        });
        Assert.Empty(_stripe.Requested);
        Assert.Equal(0, _square.Refunds);
    }

    [RequiresPostgresFact]
    public async Task ExpiryReleasesUnpaidOrderButKeepsUnconfirmedSquareChargeForRecovery()
    {
        await Connect();
        _square.Timeout = true;
        await Read(await Pay());
        var unpaid = Guid.NewGuid();
        await _api.UseDbAsync(async db =>
        {
            var past = DateTime.UtcNow.AddHours(-1);
            (await db.Orders.SingleAsync()).CreatedAt = past;
            (await db.Payments.SingleAsync()).CreatedAt = past;
            db.Orders.Add(new Order
            {
                Id = unpaid, OrderNumber = "NEVER-PAID", RestaurantId = _venue,
                Status = OrderStatus.Pending, CreatedAt = past, PaymentStatus = PaymentStatus.Unpaid,
                PaymentMethod = PaymentMethod.Online, TotalAmount = 10m
            });
            await db.SaveChangesAsync();
        });
        using var expiry = ActivatorUtilities.CreateInstance<AbandonedOrderExpiryService>(_api.Services);
        Assert.Equal(1, await expiry.ExpireBatchAsync(CancellationToken.None));
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(OrderStatus.Cancelled, (await db.Orders.SingleAsync(o => o.Id == unpaid)).Status);
            Assert.Equal(OrderStatus.Pending, (await db.Orders.SingleAsync(o => o.Id == _order)).Status);
            Assert.Equal(PaymentStatus.Pending, (await db.Payments.SingleAsync()).Status);
        });
        using var worker = ActivatorUtilities.CreateInstance<SquareReconciliationWorker>(_api.Services);
        await worker.RunBatchAsync(CancellationToken.None);
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(OrderStatus.Accepted, (await db.Orders.SingleAsync(o => o.Id == _order)).Status);
            Assert.Equal(PaymentStatus.Paid, (await db.Payments.SingleAsync()).Status);
        });
        Assert.Equal(1, _square.Charges);
    }

    [RequiresPostgresFact]
    public async Task GuestRefundRequestUsesOriginalSeller_ProcessingApprovalCannotBeResubmitted()
    {
        await Connect();
        await Read(await Pay());
        await Read(await Select("Stripe"));
        var line = Guid.Empty;
        await _api.UseDbAsync(async db => line = (await db.OrderItems.SingleAsync()).Id);
        _orderEvents.Clear();
        var request = await Read(await _guestClient.PostAsJsonAsync($"/api/order/{_order}/refund-requests", new
        {
            guestAccessToken = _guest, reason = "Missing item", items = new[] { new { orderItemId = line, quantity = 1 } }
        }));
        var id = request.GetProperty("id").GetGuid();
        Assert.Equal(OrderRealtimeEvents.OrderUpdated, Assert.Single(_orderEvents));
        _orderEvents.Clear();
        _square.PendingRefund = true;
        var url = $"/api/payments/refund-requests/{id}/approve";
        var response = await _admin.PostAsJsonAsync(url, new { amountCents = 300, note = "Partial credit" });
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        var review = await Read(response);
        Assert.Equal("Square", review.GetProperty("provider").GetString());
        Assert.Equal("Processing", review.GetProperty("status").GetString());
        Assert.Contains(OrderRealtimeEvents.OrderUpdated, _orderEvents);
        Assert.Equal(700, review.GetProperty("refundableAmountCents").GetInt64());
        Assert.Equal(HttpStatusCode.Conflict, (await _admin.PostAsJsonAsync(url, new { amountCents = 300 })).StatusCode);
        var refund = new
        {
            id = _square.RefundId, payment_id = _square.PaymentId, location_id = Location,
            amount_money = new { amount = 300, currency = "AUD" }, status = "COMPLETED", updated_at = DateTime.UtcNow.AddSeconds(1)
        };
        Assert.Equal(HttpStatusCode.OK, (await Notify("refund.updated", refund.id!, new { refund })).StatusCode);
        await _api.UseDbAsync(async db =>
        {
            var reviewed = await db.PaymentRefundRequests.SingleAsync();
            Assert.Equal(PaymentRefundRequestStatus.Approved, reviewed.Status);
            Assert.Equal("Partial credit", reviewed.AdminNote);
            Assert.Equal(300, (await db.PaymentRefunds.SingleAsync()).AmountCents);
            Assert.Equal(PaymentStatus.PartiallyRefunded, (await db.Orders.SingleAsync()).PaymentStatus);
        });
        Assert.Equal(1, _square.Refunds);
        Assert.Empty(_stripe.Requested);
    }

    [RequiresPostgresFact]
    public async Task PendingRefundOnRejectionIsReportedAsProcessing()
    {
        await Connect();
        await _api.UseDbAsync(async db =>
        {
            (await db.Restaurants.SingleAsync()).AutoAcceptOrders = false;
            await db.SaveChangesAsync();
        });
        await Read(await Pay());
        _square.PendingRefund = true;
        var response = await Read(await _admin.PostAsJsonAsync($"/api/admin/orders/{_order}/transitions", new
        {
            action = "Reject", reason = "Kitchen is closed", expectedStatus = "Pending"
        }));
        Assert.Equal("Rejected", response.GetProperty("order").GetProperty("status").GetString());
        var refund = response.GetProperty("refund");
        Assert.False(refund.GetProperty("failed").GetBoolean());
        Assert.True(refund.GetProperty("pending").GetBoolean());
        Assert.Equal(1, _square.Refunds);
    }

    [RequiresPostgresFact]
    public async Task UnsupportedPlatformFeeIsBlockedBeforeCollectingAToken()
    {
        await Connect();
        await _api.UseDbAsync(async db =>
        {
            (await db.Restaurants.SingleAsync()).OrderPlatformFeeBps = 9500;
            await db.SaveChangesAsync();
        });
        Assert.Equal(HttpStatusCode.Conflict, (await Pay(null)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Pay()).StatusCode);
        Assert.Equal(0, _square.Charges);
        await _api.UseDbAsync(async db => Assert.False(await db.Payments.AnyAsync()));
    }

    [RequiresPostgresFact]
    public async Task EarlierRefundEventWaitsForPaymentAndSucceedsOnRedelivery()
    {
        await Connect();
        _square.Timeout = true;
        await Read(await Pay());
        var refund = new
        {
            id = "early-refund", payment_id = _square.PaymentId, location_id = Location,
            amount_money = new { amount = 300, currency = "AUD" }, status = "COMPLETED", updated_at = DateTime.UtcNow
        };
        Task<HttpResponseMessage> Deliver() => Notify("refund.created", refund.id, new { refund }, eventId: "early-event");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Deliver()).StatusCode);
        await _api.UseDbAsync(async db =>
        {
            Assert.False(await db.PaymentRefunds.AnyAsync());
            Assert.False(await db.SquareWebhookEvents.AnyAsync());
        });
        await Notify("payment.updated", _square.PaymentId!, new { payment = _square.LatestPayment });
        Assert.Equal(HttpStatusCode.OK, (await Deliver()).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Deliver()).StatusCode);
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(300, (await db.PaymentRefunds.SingleAsync()).AmountCents);
            Assert.Equal(PaymentStatus.PartiallyRefunded, (await db.Orders.SingleAsync()).PaymentStatus);
        });
    }

    [RequiresPostgresFact]
    public async Task SquareOnlyVenueCanTakeAPrepaidMenuOrderWithNoStripeConnectedAccount()
    {
        var item = Guid.NewGuid();
        var neighbour = Guid.NewGuid();
        await _api.UseDbAsync(async db =>
        {
            var venue = await db.Restaurants.SingleAsync();
            venue.StripeChargesEnabled = false;
            venue.StripeAccountId = null;
            venue.PaymentPolicy = DineFlow.Infrastructure.Restaurant.RestaurantPaymentPolicy.PrepayRequired;
            venue.OpeningHoursJson = JsonSerializer.Serialize(Enumerable.Range(0, 7).Select(day =>
                new { dayOfWeek = day, isOpen = true, windows = new[] { new { opensAt = "00:00", closesAt = "00:00" } } }));
            var category = new MenuCategory { RestaurantId = _venue, Name = "Food", IsActive = true };
            db.MenuCategories.Add(category);
            db.MenuItems.Add(new MenuItem
            {
                Id = item, RestaurantId = _venue, CategoryId = category.Id, Name = "Toast",
                Price = 10m, IsAvailable = true, StockQuantity = 5
            });
            db.Restaurants.Add(FrontCounterScenario.Restaurant(neighbour, "Stripe venue"));
            await db.SaveChangesAsync();
        });
        await Connect();
        Assert.Equal(HttpStatusCode.Conflict, (await Select("Stripe")).StatusCode);
        var menu = await Read(await _guestClient.GetAsync($"/api/public/ordering/restaurants/{_venue}"));
        Assert.Equal("Square", menu.GetProperty("restaurant").GetProperty("onlinePaymentProvider").GetString());
        Assert.True(menu.GetProperty("restaurant").GetProperty("onlinePaymentsEnabled").GetBoolean());
        var other = await Read(await _guestClient.GetAsync($"/api/public/ordering/restaurants/{neighbour}"));
        Assert.Equal("Stripe", other.GetProperty("restaurant").GetProperty("onlinePaymentProvider").GetString());

        var joined = await Read(await _guestClient.PostAsJsonAsync("/api/public/carts/join",
            new { restaurantId = _venue, orderType = "Takeaway" }));
        var path = $"/api/public/carts/{joined.GetProperty("cart").GetProperty("id").GetGuid()}";
        _guestClient.DefaultRequestHeaders.Add("X-Cart-Participant-Token", joined.GetProperty("participantToken").GetString());
        await Read(await _guestClient.PostAsJsonAsync(path + "/items",
            new { menuItemId = item, quantity = 1, selectedOptionIds = Array.Empty<Guid>() }));
        var submitted = await Read(await _guestClient.PostAsJsonAsync(path + "/checkout", new
        {
            acceptedCustomerTermsVersion = LegalDocumentVersions.CustomerTerms,
            acknowledgedPrivacyPolicyVersion = LegalDocumentVersions.PrivacyPolicy,
            acknowledgedAllergenNoticeVersion = LegalDocumentVersions.AllergenNotice
        }));
        var id = submitted.GetProperty("order").GetProperty("id").GetGuid();
        Assert.Equal("square", (await Read(await _guestClient.PostAsync(path + "/payment-session", null)))
            .GetProperty("mode").GetString());
        var paid = await Read(await _guestClient.PostAsJsonAsync(path + "/payment-session", new
        {
            squareToken = "cnon:card-nonce-ok", locationId = Location, amountCents = 1000
        }));
        Assert.Equal(id, paid.GetProperty("orderId").GetGuid());
        Assert.Equal("Paid", paid.GetProperty("paymentStatus").GetString());
        Assert.Empty(_stripe.Requested);
        Assert.Equal(1, _square.Charges);
    }

    [RequiresPostgresFact]
    public async Task EmptyPaymentListOnlyReleasesReservationAfterTheOriginalKeyIsCancelled()
    {
        await Connect();
        _square.Timeout = true;
        await Read(await Pay());
        _square.LatestPayment = null;
        var sync = $"/api/payments/{Guid.Parse(_square.Reference!)}/sync";
        Assert.Equal(HttpStatusCode.Conflict, (await _admin.PostAsync(sync, null)).StatusCode);
        Assert.Equal(0, _square.Cancellations);
        await _api.UseDbAsync(async db =>
        {
            (await db.Payments.SingleAsync()).CreatedAt = DateTime.UtcNow.AddMinutes(-4);
            await db.SaveChangesAsync();
        });
        _square.CancelUnavailable = true;
        Assert.Equal(HttpStatusCode.BadGateway, (await _admin.PostAsync(sync, null)).StatusCode);
        Assert.Equal("pending", (await Read(await Pay())).GetProperty("mode").GetString());
        Assert.Equal(1, _square.Charges);
        _square.CancelUnavailable = false;
        await Read(await _admin.PostAsync(sync, null));
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(PaymentStatus.Failed, (await db.Payments.SingleAsync()).Status);
            Assert.Equal(PaymentStatus.Failed, (await db.Orders.SingleAsync()).PaymentStatus);
        });
        Assert.Equal("square", (await Read(await Pay(null))).GetProperty("mode").GetString());
        Assert.Equal(2, _square.Cancellations);
        Assert.Equal(1, _square.Charges);
    }

    [RequiresPostgresFact]
    public async Task StripeEmbeddedSessionStaysWithOriginalProviderWithoutStoringClientSecret()
    {
        _stripe.Answering("checkout/sessions", new Stripe.Checkout.Session
        {
            Id = "cs_embedded", Status = "open", ClientSecret = "client-secret-test", ExpiresAt = DateTime.UtcNow.AddMinutes(30)
        });
        var form = await Read(await Pay(null));
        Assert.Equal("stripeEmbedded", form.GetProperty("mode").GetString());
        Assert.Equal("client-secret-test", form.GetProperty("stripe").GetProperty("clientSecret").GetString());
        await Connect();
        Assert.Equal("Stripe", (await Read(await Pay(null))).GetProperty("provider").GetString());
        Assert.Equal(0, _square.Charges);
        await _api.UseDbAsync(async db =>
        {
            Assert.Null((await db.Payments.SingleAsync()).CheckoutUrl);
            Assert.DoesNotContain("client-secret-test", JsonSerializer.Serialize(await db.PaymentEventLogs.ToListAsync()));
        });
    }

    private Order NewOrder(Guid id, string number) => new()
    {
        Id = id, RestaurantId = _venue, OrderNumber = number,
        PaymentMethod = PaymentMethod.Online, PaymentStatus = PaymentStatus.Unpaid,
        GuestAccessTokenHash = GuestAccessTokenService.ComputeHash(_guest),
        Status = OrderStatus.Pending, TotalAmount = 10m,
        OrderItems = [new OrderItem { MenuItemNameSnapshot = "Toast", Quantity = 1, UnitPrice = 10m }]
    };

    private async Task<Guid> StartStripe()
    {
        _stripe.Answering("checkout/sessions", new Stripe.Checkout.Session
        {
            Id = "cs_original", Status = "open", ClientSecret = "secret", ExpiresAt = DateTime.UtcNow.AddMinutes(30),
            PaymentIntentId = "pi_original"
        });
        return (await Read(await Pay(null))).GetProperty("paymentId").GetGuid();
    }

    private async Task StripeEvent(string type, object payload)
    {
        var body = JsonSerializer.Serialize(new
        {
            id = "evt_" + Guid.NewGuid().ToString("N"), type, account = "acct_original",
            api_version = Stripe.StripeConfiguration.ApiVersion, created = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
            data = new { @object = payload }
        });
        using var request = StripeWebhookRequest.Create(body, DineFlowApiFactory.StripeConnectWebhookSecret);
        await Read(await _guestClient.SendAsync(request));
    }

    [RequiresPostgresFact]
    public async Task FailedStripeSessionStillOpenBlocksSquareCharge()
    {
        await StartStripe();
        await StripeEvent("payment_intent.payment_failed", new
        {
            id = "pi_original", @object = "payment_intent", metadata = new { }
        });
        await _api.UseDbAsync(async db => Assert.Equal(PaymentStatus.Failed, (await db.Payments.SingleAsync()).Status));
        await Connect();
        Assert.Equal(HttpStatusCode.Conflict, (await Pay()).StatusCode);
        Assert.Contains(_stripe.Requested, path => path.EndsWith("/cs_original/expire"));
        _stripe.Answering("checkout/sessions", new Stripe.Checkout.Session { Id = "cs_original", Status = "complete", PaymentStatus = "paid" });
        Assert.Equal(HttpStatusCode.Conflict, (await Pay()).StatusCode);
        Assert.Equal(0, _square.Charges);

        _stripe.Answering("checkout/sessions", new Stripe.Checkout.Session { Id = "cs_original", Status = "expired" });
        await Read(await Pay());
        Assert.Equal(1, _square.Charges);
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(PaymentStatus.Expired, (await db.Payments.SingleAsync(p => p.Provider == "Stripe")).Status);
            Assert.Equal(PaymentStatus.Paid, (await db.Orders.SingleAsync()).PaymentStatus);
        });
    }

    [RequiresPostgresFact]
    public async Task LateStripeExpiryCannotOverwriteNewSquareAttempt()
    {
        await StartStripe();
        await Connect();
        _stripe.Answering("checkout/sessions", new Stripe.Checkout.Session { Id = "cs_original", Status = "expired" });
        _square.Timeout = true;
        Assert.Equal("pending", (await Read(await Pay())).GetProperty("mode").GetString());
        await StripeEvent("payment_intent.payment_failed", new
        {
            id = "pi_original", @object = "payment_intent", metadata = new { }
        });
        await Check(PaymentStatus.Failed);
        await StripeEvent("checkout.session.expired", new
        {
            id = "cs_original", @object = "checkout.session", payment_intent = "pi_original", metadata = new { }
        });
        await Check(PaymentStatus.Expired);

        Task Check(PaymentStatus expected) => _api.UseDbAsync(async db =>
        {
            Assert.Equal(expected, (await db.Payments.SingleAsync(p => p.Provider == "Stripe")).Status);
            Assert.Equal(PaymentStatus.Pending, (await db.Payments.SingleAsync(p => p.Provider == "Square")).Status);
            Assert.Equal(PaymentStatus.Pending, (await db.Orders.SingleAsync()).PaymentStatus);
        });
    }

    [RequiresPostgresFact]
    public async Task PaymentRefundFeeMigrationPreservesHistoricalRefunds()
    {
        await Connect();
        await Read(await Pay());
        await Read(await Refund(300));
        await _api.UseDbAsync(async db =>
        {
            Assert.False(db.Database.HasPendingModelChanges());
            var original = await db.PaymentRefunds.AsNoTracking().SingleAsync();
            var migrator = db.GetService<IMigrator>();
            await migrator.MigrateAsync("20261227093249_AddRestaurantPaymentProviders");
            await migrator.MigrateAsync("20261230070115_AddPaymentRefundFees");
            var restored = await db.PaymentRefunds.AsNoTracking().SingleAsync();
            Assert.Equal(original.Id, restored.Id);
            Assert.Equal(original.ProviderRefundId, restored.ProviderRefundId);
            Assert.Equal(original.Status, restored.Status);
            Assert.Equal(original.AmountCents, restored.AmountCents);
            Assert.Null(restored.PlatformFeeRefundedCents);
            Assert.Null(restored.ProcessingFeeAdjustmentCents);
        });
    }

    [RequiresPostgresFact]
    public async Task SquarePartialThenFullRefundReconcilesActualApplicationFees()
    {
        await Connect();
        await Read(await Pay());
        await Read(await Refund(300));
        var order = await Read(await Refund(700));
        var refunds = await Read(await _admin.GetAsync("/api/payments/refunds"));
        foreach (var rows in new[] { order.GetProperty("latestPayment").GetProperty("refunds"), refunds.GetProperty("items") })
        {
            var fees = rows.EnumerateArray().OrderBy(r => r.GetProperty("amountCents").GetInt64()).ToArray();
            Assert.Equal(new long[] { 8, 17 }, fees.Select(r => r.GetProperty("platformFeeRefundedCents").GetInt64()));
            Assert.Equal(new long[] { -5, -11 }, fees.Select(r => r.GetProperty("processingFeeAdjustmentCents").GetInt64()));
        }
        await _api.UseDbAsync(async db =>
        {
            var payment = await db.Payments.Include(p => p.Refunds).SingleAsync();
            Assert.Equal(payment.PlatformFeeAmountCents, payment.Refunds.Sum(r => r.PlatformFeeRefundedCents));
            Assert.Equal(959, payment.NetAmountCents);
        });
    }

    [RequiresPostgresFact]
    public async Task DelayedSquareRefundFeesBroadcastOnceWithoutRepeatingCompletion()
    {
        await Connect();
        await Read(await Pay());
        _square.RefundFeesPending = true;
        await Read(await Refund(1000));
        _orderEvents.Clear();
        async Task Update(long appFee, string currency)
        {
            var refund = new
            {
                id = _square.RefundId, payment_id = _square.PaymentId, location_id = Location, status = "COMPLETED",
                amount_money = new { amount = 1000, currency = "AUD" }, updated_at = DateTime.UtcNow,
                app_fee_money = new { amount = appFee, currency },
                processing_fee = new[] { new { amount_money = new { amount = -6, currency } },
                    new { amount_money = new { amount = 2, currency = "AUD" } } }
            };
            Assert.Equal(HttpStatusCode.OK, (await Notify("refund.updated", _square.RefundId!, new { refund })).StatusCode);
        }
        await Update(25, "USD");
        await _api.UseDbAsync(async db =>
        {
            var refund = await db.PaymentRefunds.SingleAsync();
            Assert.Null(refund.PlatformFeeRefundedCents);
            Assert.Null(refund.ProcessingFeeAdjustmentCents);
        });
        await Update(23, "AUD");
        await Update(23, "AUD");
        await Update(-1, "AUD");
        Assert.Equal(OrderRealtimeEvents.OrderUpdated, Assert.Single(_orderEvents));
        await _api.UseDbAsync(async db =>
        {
            var refund = await db.PaymentRefunds.SingleAsync();
            Assert.Equal(23, refund.PlatformFeeRefundedCents);
            Assert.Equal(-4, refund.ProcessingFeeAdjustmentCents);
            Assert.Equal(1, await db.PaymentEventLogs.CountAsync(l => l.Status == "Succeeded"));
        });
    }

    [RequiresPostgresFact]
    public async Task ManualSyncRecoversMissingSquareRefundFeesWithoutRefundIdsOnPayment()
    {
        await Connect();
        await Read(await Pay());
        _square.RefundFeesPending = true;
        await Read(await Refund(400));
        _orderEvents.Clear();
        _square.LatestRefund = new
        {
            id = _square.RefundId, payment_id = _square.PaymentId, location_id = Location, status = "COMPLETED",
            amount_money = new { amount = 400, currency = "AUD" }, updated_at = DateTime.UtcNow,
            app_fee_money = new { amount = 10, currency = "AUD" },
            processing_fee = new[] { new { amount_money = new { amount = 0, currency = "AUD" } } }
        };
        var payment = await Read(await _admin.PostAsync($"/api/payments/{Guid.Parse(_square.Reference!)}/sync", null));
        var refund = Assert.Single(payment.GetProperty("refunds").EnumerateArray());
        Assert.Equal(10, refund.GetProperty("platformFeeRefundedCents").GetInt64());
        Assert.Equal(0, refund.GetProperty("processingFeeAdjustmentCents").GetInt64());
        Assert.Equal(OrderRealtimeEvents.OrderUpdated, Assert.Single(_orderEvents));
        Assert.Equal(1, _square.Refunds);
    }

    [RequiresPostgresFact]
    public async Task SquareFeeRejectionsReleaseTheAttemptImmediately()
    {
        await Connect();
        foreach (var code in new[] { "INVALID_FEES", "APPLICATION_FEE_AMOUNT_TOO_HIGH" })
        {
            _square.FeeError = code;
            Assert.Equal(HttpStatusCode.PaymentRequired, (await Pay()).StatusCode);
            await _api.UseDbAsync(async db => Assert.Equal(PaymentStatus.Failed, (await db.Orders.SingleAsync()).PaymentStatus));
        }
        _square.FeeError = null;
        await Read(await Pay());
        Assert.Equal(3, _square.Charges);
    }

    [RequiresPostgresFact]
    public async Task StripeSquareStripeRoundTripPreservesOriginalSettlements()
    {
        var stripeId = await StartStripe();
        _stripe.Answering("checkout/sessions", new Stripe.Checkout.Session
        {
            Id = "cs_original", Status = "complete", PaymentStatus = "paid", PaymentIntentId = "pi_original"
        }).Answering("payment_intents/pi_original", new Stripe.PaymentIntent
        {
            Id = "pi_original", Status = "succeeded",
            LatestCharge = new Stripe.Charge
            {
                Id = "ch_original", BalanceTransaction = new Stripe.BalanceTransaction { Fee = 55, Net = 945 }
            }
        }).Answering("/v1/refunds", new Stripe.Refund
        {
            Id = "re_original", Amount = 1000, Currency = "aud", Status = "succeeded", PaymentIntentId = "pi_original"
        });
        await Read(await _admin.PostAsync($"/api/payments/{stripeId}/sync", null));
        var second = Guid.NewGuid();
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(PaymentStatus.Paid, (await db.Payments.SingleAsync()).Status);
            db.Orders.Add(NewOrder(second, "SQ-456"));
            await db.SaveChangesAsync();
        });
        _stripe.Requested.Clear();
        await Connect();
        await Read(await Pay(orderId: second));
        await Read(await Select("Stripe"));
        await CheckSettlements(PaymentStatus.Paid);

        await Read(await _admin.PostAsJsonAsync($"/api/admin/orders/{second}/refund",
            new { amountCents = 1000, reason = "Return Square order" }));
        Assert.Empty(_stripe.Requested);
        await Read(await Refund(1000));
        Assert.Contains("/v1/refunds", Assert.Single(_stripe.Requested));
        Assert.Equal(1, _square.Charges);
        Assert.Equal(1, _square.Refunds);
        await CheckSettlements(PaymentStatus.Refunded);

        Task CheckSettlements(PaymentStatus status) => _api.UseDbAsync(async db =>
        {
            Assert.Equal("Stripe", (await db.Restaurants.SingleAsync()).OnlinePaymentProvider);
            var rows = await db.Payments.Include(p => p.Refunds).ToListAsync();
            Assert.Equal(2, rows.Count);
            var stripe = rows.Single(p => p.OrderId == _order);
            var square = rows.Single(p => p.OrderId == second);
            Assert.Equal("Stripe", stripe.Provider);
            Assert.Equal("acct_original", stripe.StripeAccountId);
            Assert.Null(stripe.SquareMerchantId);
            Assert.Equal(55, stripe.StripeFeeAmountCents);
            Assert.Equal(945, stripe.NetAmountCents);
            Assert.Equal("Square", square.Provider);
            Assert.Equal(Seller, square.SquareMerchantId);
            Assert.Null(square.StripeAccountId);
            Assert.Equal(16, square.SquareFeeAmountCents);
            Assert.Equal(959, square.NetAmountCents);
            foreach (var row in rows)
            {
                Assert.Equal(status, row.Status);
                Assert.Equal(25, row.PlatformFeeAmountCents);
                if (status != PaymentStatus.Refunded) continue;
                var refund = Assert.Single(row.Refunds);
                Assert.Equal(row.Provider, refund.Provider);
                Assert.Equal(row.ProviderPaymentIntentId, refund.ProviderPaymentIntentId);
                Assert.Equal(PaymentRefundStatus.Succeeded, refund.Status);
                Assert.Equal(row == stripe ? "re_original" : _square.RefundId, refund.ProviderRefundId);
                Assert.Equal(row == stripe ? (long?)null : 25, refund.PlatformFeeRefundedCents);
            }
        });
    }
}
