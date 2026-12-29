using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using DineFlow.Api.Contracts.Cart;
using DineFlow.Application.Authorization;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Menu;
using DineFlow.Infrastructure.Restaurant;
using DineFlow.Tests.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace DineFlow.Tests;

// HTTP integration probes against disposable PostgreSQL, never the running restaurant DB.
public sealed class SharedCartReleaseGapTests : IAsyncLifetime
{
    private readonly DineFlowApiFactory _api = new();
    private readonly Guid _restaurant = Guid.NewGuid();
    private readonly Guid _item = Guid.NewGuid();
    private readonly Guid _option = Guid.NewGuid();
    private readonly string _qr = Guid.NewGuid().ToString("N");
    public async Task InitializeAsync()
    {
        _api.Stripe = new StubStripeClient().Answering("/v1/refunds", new Stripe.Refund
        { Id = "re_gap_test", Amount = 1000, Currency = "aud", Status = "succeeded", PaymentIntentId = "pi_gap_test" });
        await _api.InitializeAsync();
        if (_api.ConnectionString is null) return;
        await _api.UseDbAsync(async db =>
        {
            db.Restaurants.Add(new Restaurant
            {
                Id = _restaurant, Name = "Release Gap Kitchen", IsActive = true,
                Currency = "aud", Timezone = "Australia/Adelaide",
                OpeningHoursJson = JsonSerializer.Serialize(Enumerable.Range(0, 7).Select(day =>
                    new { dayOfWeek = day, isOpen = true, windows = new[] { new { opensAt = "00:00", closesAt = "00:00" } } }))
            });
            db.RestaurantTables.Add(new RestaurantTable { RestaurantId = _restaurant, TableNumber = "QA", QrToken = _qr });
            var category = new MenuCategory { RestaurantId = _restaurant, Name = "QA", IsActive = true };
            db.MenuCategories.Add(category);
            db.MenuItems.Add(new MenuItem { Id = _item, RestaurantId = _restaurant, CategoryId = category.Id, Name = "QA Dish", Price = 10m, IsAvailable = true, StockQuantity = 100 });
            var group = new MenuItemOptionGroup { RestaurantId = _restaurant, MenuItemId = _item, Name = "Extras", IsActive = true, MaxSelections = 1 };
            db.MenuItemOptionGroups.Add(group);
            db.MenuItemOptions.Add(new MenuItemOption { Id = _option, RestaurantId = _restaurant, MenuItemId = _item, GroupId = group.Id, Name = "QA Extra", IsAvailable = true, StockQuantity = 1 });
            await db.SaveChangesAsync();
        });
    }
    public Task DisposeAsync() => _api.DisposeAsync();
    private async Task<JoinCartResponse> Join(HttpClient client, bool table = true)
    {
        var response = await client.PostAsJsonAsync("/api/public/carts/join", table
            ? new JoinCartRequest { TableQrToken = _qr }
            : new JoinCartRequest { RestaurantId = _restaurant, OrderType = "Takeaway" });
        response.EnsureSuccessStatusCode();
        var joined = (await response.Content.ReadFromJsonAsync<JoinCartResponse>())!;
        client.DefaultRequestHeaders.Remove("X-Cart-Participant-Token");
        client.DefaultRequestHeaders.Add("X-Cart-Participant-Token", joined.ParticipantToken);
        return joined;
    }
    private Task<HttpResponseMessage> Add(HttpClient client, Guid cart, bool addon = false) =>
        client.PostAsJsonAsync($"/api/public/carts/{cart}/items", new AddCartItemRequest
        { MenuItemId = _item, Quantity = 1, SelectedOptionIds = addon ? [_option] : [] });
    private static Task<HttpResponseMessage> Choose(HttpClient client, Guid cart, Guid? participant, int version = 0) =>
        client.PutAsJsonAsync($"/api/public/carts/{cart}/checkout-participant",
            new SelectCheckoutParticipantRequest { ParticipantId = participant, ExpectedVersion = version });

    private static Task<HttpResponseMessage> Checkout(HttpClient client, Guid cart, int? version = null, DateTime? reviewedAt = null) =>
        client.PostAsJsonAsync($"/api/public/carts/{cart}/checkout", new CheckoutCartRequest
        {
            ExpectedCheckoutVersion = version, ExpectedCartUpdatedAt = reviewedAt,
            AcceptedCustomerTermsVersion = DineFlow.Api.Compliance.LegalDocumentVersions.CustomerTerms,
            AcknowledgedPrivacyPolicyVersion = DineFlow.Api.Compliance.LegalDocumentVersions.PrivacyPolicy, AcknowledgedAllergenNoticeVersion = "2026-08-08"
        });

    [RequiresPostgresFact]
    public async Task SharedTable_OnlyTheChosenDinerCanSubmitAndChoosePayment()
    {
        using var guest = _api.CreateClient();
        using var customer = await _api.SignInAsAsync("selected@dineflow.test", ApplicationRoles.Customer);
        var a = await Join(guest);
        var b = await Join(customer);
        var cart = a.Cart.Id;
        (await Add(guest, cart)).EnsureSuccessStatusCode();

        var selection = Assert.IsType<TableCheckout>(b.Cart.TableCheckout);
        Assert.Equal(new[] { a.ParticipantId, b.ParticipantId }, selection.Diners.Select(d => d.ParticipantId));
        Assert.Equal(new[] { 1, 2 }, selection.Diners.Select(d => d.Number));
        Assert.DoesNotContain("selected@", JsonSerializer.Serialize(selection));
        Assert.DoesNotContain(b.ParticipantToken, JsonSerializer.Serialize(selection));
        Assert.Equal(HttpStatusCode.Conflict, (await Checkout(guest, cart)).StatusCode);
        var nomination = await Choose(guest, cart, b.ParticipantId);
        nomination.EnsureSuccessStatusCode();
        var seen = await customer.GetFromJsonAsync<CartResponse>($"/api/public/carts/{cart}");
        Assert.Equal(b.ParticipantId, seen!.TableCheckout!.ParticipantId);
        Assert.Equal(1, seen.TableCheckout.Version);
        Assert.Equal(HttpStatusCode.Conflict, (await Checkout(guest, cart, 1)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Checkout(customer, cart, 0)).StatusCode);
        await _api.UseDbAsync(async db => Assert.False(await db.Orders.AnyAsync()));

        var result = await Checkout(customer, cart, 1);
        result.EnsureSuccessStatusCode();
        var placed = (await result.Content.ReadFromJsonAsync<CheckoutCartResponse>())!;
        Assert.Null(placed.GuestAccessToken);
        Assert.NotNull(placed.Order.CustomerId);
        Assert.Single((await customer.GetFromJsonAsync<JsonElement[]>("/api/order/mine"))!);
        Assert.Equal(HttpStatusCode.Conflict, (await Choose(guest, cart, a.ParticipantId, 1)).StatusCode);
        var paymentPath = $"/api/public/carts/{cart}/payment-method";
        var atCounter = new { paymentMethod = "PayAtCounter" };
        Assert.Equal(HttpStatusCode.Forbidden, (await guest.PutAsJsonAsync(paymentPath, atCounter)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await guest.PostAsync($"/api/public/carts/{cart}/payment-session", null)).StatusCode);
        (await customer.PutAsJsonAsync(paymentPath, atCounter)).EnsureSuccessStatusCode();
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(b.ParticipantId, (await db.Carts.SingleAsync()).SubmittedByParticipantId);
            Assert.Equal(PaymentMethod.PayAtCounter, (await db.Orders.SingleAsync()).PaymentMethod);
        });
    }

    [RequiresPostgresFact]
    public async Task ConcurrentChoices_OneWinsAndTheTableCanChangeOrReleaseIt()
    {
        using var first = _api.CreateClient();
        using var second = _api.CreateClient();
        var a = await Join(first);
        var b = await Join(second);
        var id = a.Cart.Id;
        (await Add(first, id)).EnsureSuccessStatusCode();

        var writes = await Task.WhenAll(Choose(first, id, a.ParticipantId), Choose(second, id, b.ParticipantId));
        Assert.Single(writes, result => result.IsSuccessStatusCode);
        var loser = Assert.Single(writes, result => result.StatusCode == HttpStatusCode.Conflict);
        var conflict = await loser.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("cart_checkout_conflict", conflict.GetProperty("code").GetString());
        var choice = conflict.GetProperty("cart").GetProperty("tableCheckout");
        Assert.Equal(1, choice.GetProperty("version").GetInt32());
        var winner = choice.GetProperty("participantId").GetGuid();
        var next = winner == a.ParticipantId ? b : a;
        (await Choose(first, id, next.ParticipantId, 1)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Conflict, (await Checkout(winner == a.ParticipantId ? first : second, id, 1)).StatusCode);
        (await Choose(second, id, null, 2)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Conflict, (await Checkout(second, id, 3)).StatusCode);
        (await Choose(first, id, b.ParticipantId, 3)).EnsureSuccessStatusCode();
        var placed = await Checkout(second, id, 4);
        placed.EnsureSuccessStatusCode();
        Assert.NotNull((await placed.Content.ReadFromJsonAsync<CheckoutCartResponse>())!.GuestAccessToken);
    }

    [RequiresPostgresFact]
    public async Task SharedTable_LateAddIsEitherReviewedBeforeSubmissionOrRejected()
    {
        using var first = _api.CreateClient();
        using var second = _api.CreateClient();
        var a = await Join(first);
        var b = await Join(second);
        var id = a.Cart.Id;
        (await Add(first, id)).EnsureSuccessStatusCode();
        var selected = await Choose(first, id, b.ParticipantId);
        selected.EnsureSuccessStatusCode();
        var reviewed = (await selected.Content.ReadFromJsonAsync<CartResponse>())!;
        Assert.NotNull(reviewed.UpdatedAt);
        (await Add(first, id)).EnsureSuccessStatusCode();
        var stale = await Checkout(second, id, 1, reviewed.UpdatedAt);
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        var latest = (await stale.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("cart");
        Assert.Equal(2, latest.GetProperty("itemCount").GetInt32());
        Assert.Equal(b.ParticipantId, latest.GetProperty("tableCheckout").GetProperty("participantId").GetGuid());
        await _api.UseDbAsync(async db => Assert.False(await db.Orders.AnyAsync()));

        var results = await Task.WhenAll(
            Checkout(second, id, 1, latest.GetProperty("updatedAt").GetDateTime()), Add(first, id));
        Assert.Single(results, response => response.IsSuccessStatusCode);
        Assert.Single(results, response => response.StatusCode == HttpStatusCode.Conflict);
        var current = (await second.GetFromJsonAsync<CartResponse>($"/api/public/carts/{id}"))!;
        if (results[1].IsSuccessStatusCode)
        {
            Assert.Equal(3, current.ItemCount);
            (await Checkout(second, id, 1, current.UpdatedAt)).EnsureSuccessStatusCode();
        }
        else
        {
            Assert.Equal(2, current.ItemCount);
        }

        await _api.UseDbAsync(async db =>
        {
            var placed = await db.Orders.Include(o => o.OrderItems).SingleAsync();
            Assert.Equal(current.ItemCount, placed.OrderItems.Sum(line => line.Quantity));
            Assert.Equal(current.Total, placed.TotalAmount);
        });
    }

    [RequiresPostgresFact]
    public async Task ReassignmentRacingCheckout_CannotChangeTheOwnerOfAPlacedOrder()
    {
        using var first = _api.CreateClient();
        using var second = _api.CreateClient();
        var a = await Join(first);
        var b = await Join(second);
        var id = a.Cart.Id;
        (await Add(first, id)).EnsureSuccessStatusCode();
        (await Choose(first, id, a.ParticipantId)).EnsureSuccessStatusCode();

        var responses = await Task.WhenAll(Checkout(first, id, 1), Choose(second, id, b.ParticipantId, 1));
        Assert.Single(responses, r => r.IsSuccessStatusCode);
        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.Conflict);
        var reassigned = responses[1].IsSuccessStatusCode;
        if (reassigned)
        {
            await _api.UseDbAsync(async db => Assert.False(await db.Orders.AnyAsync()));
            (await Checkout(second, id, 2)).EnsureSuccessStatusCode();
        }
        await _api.UseDbAsync(async db =>
        {
            var cart = await db.Carts.SingleAsync();
            Assert.Equal(reassigned ? b.ParticipantId : a.ParticipantId, cart.SubmittedByParticipantId);
            Assert.Equal(cart.SubmittedByParticipantId, cart.CheckoutParticipantId);
            Assert.Equal(cart.OrderId, (await db.Orders.SingleAsync()).Id);
        });
    }

    [RequiresPostgresFact]
    public async Task OnlyRecentParticipantsOfThisTableCanBeNominated()
    {
        using var first = _api.CreateClient();
        using var other = _api.CreateClient();
        using var away = _api.CreateClient();
        var a = await Join(first);
        var b = await Join(other, table: false);
        var c = await Join(away);
        Assert.Null(b.Cart.TableCheckout);
        Assert.Equal(HttpStatusCode.BadRequest, (await Choose(other, b.Cart.Id, b.ParticipantId)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Choose(first, a.Cart.Id, b.ParticipantId)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await Choose(other, a.Cart.Id, a.ParticipantId)).StatusCode);
        (await Choose(first, a.Cart.Id, c.ParticipantId)).EnsureSuccessStatusCode();
        await _api.UseDbAsync(async db =>
        {
            var participant = await db.CartParticipants.SingleAsync(p => p.Id == c.ParticipantId);
            participant.LastSeenAt = DateTime.UtcNow.AddMinutes(-10);
            await db.SaveChangesAsync();
        });
        var snapshot = await first.GetFromJsonAsync<CartResponse>($"/api/public/carts/{a.Cart.Id}");
        Assert.False(Assert.Single(snapshot!.TableCheckout!.Diners, d => d.ParticipantId == c.ParticipantId).IsActive);
        (await Choose(first, a.Cart.Id, null, 1)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Conflict, (await Choose(first, a.Cart.Id, c.ParticipantId, 2)).StatusCode);
        (await Add(first, a.Cart.Id)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Conflict, (await Checkout(first, a.Cart.Id, 1)).StatusCode);
        (await Checkout(first, a.Cart.Id, 2)).EnsureSuccessStatusCode();
    }

    [RequiresPostgresFact]
    public async Task AnotherTableGuestCannotRotateTheSubmittersOrderCredential()
    {
        using var first = _api.CreateClient();
        using var second = _api.CreateClient();
        var a = await Join(first);
        var b = await Join(second);
        Assert.Equal(a.Cart.Id, b.Cart.Id);
        (await Add(second, b.Cart.Id)).EnsureSuccessStatusCode();
        (await Choose(second, a.Cart.Id, a.ParticipantId)).EnsureSuccessStatusCode();

        async Task<CheckoutCartResponse> Submit(HttpClient client)
        {
            var response = await Checkout(client, a.Cart.Id, 1);
            response.EnsureSuccessStatusCode();
            return (await response.Content.ReadFromJsonAsync<CheckoutCartResponse>())!;
        }

        var original = await Submit(first);
        Assert.NotNull(original.GuestAccessToken);
        var replay = await Submit(second);
        Assert.Equal(original.Order.Id, replay.Order.Id);
        Assert.Null(replay.GuestAccessToken);

        async Task<int> Visible(string? token)
        {
            var response = await first.PostAsJsonAsync("/api/order/guest", new
            {
                orders = new[] { new { orderId = original.Order.Id, guestAccessToken = token } }
            });
            response.EnsureSuccessStatusCode();
            return (await response.Content.ReadFromJsonAsync<JsonElement[]>())!.Length;
        }

        Assert.Equal(1, await Visible(original.GuestAccessToken));
        Assert.Equal(0, await Visible(replay.GuestAccessToken));
        var recovered = await Submit(first);
        Assert.NotNull(recovered.GuestAccessToken);
        Assert.NotEqual(original.GuestAccessToken, recovered.GuestAccessToken);
        Assert.Equal(1, await Visible(recovered.GuestAccessToken));
        Assert.Equal(0, await Visible(original.GuestAccessToken));
        await _api.UseDbAsync(async db => Assert.Single(await db.Orders.ToListAsync()));
    }

    [RequiresPostgresFact]
    public async Task CustomerCheckout_GuestRetryCannotClaimMyOrders()
    {
        using var customer = await _api.SignInAsAsync("mixed@dineflow.test", ApplicationRoles.Customer);
        using var guest = _api.CreateClient();
        var a = await Join(customer); var b = await Join(guest);
        Assert.Equal(a.Cart.Id, b.Cart.Id);
        (await Add(guest, b.Cart.Id)).EnsureSuccessStatusCode();
        (await Choose(guest, a.Cart.Id, a.ParticipantId)).EnsureSuccessStatusCode();
        var first = await Checkout(customer, a.Cart.Id, 1); first.EnsureSuccessStatusCode();
        var original = (await first.Content.ReadFromJsonAsync<CheckoutCartResponse>())!;
        var retry = await Checkout(guest, b.Cart.Id); retry.EnsureSuccessStatusCode();
        var recovered = (await retry.Content.ReadFromJsonAsync<CheckoutCartResponse>())!;
        Assert.Equal(original.Order.Id, recovered.Order.Id);
        Assert.False(string.IsNullOrWhiteSpace(original.Order.CustomerId));
        Assert.Null(recovered.GuestAccessToken);
        Assert.Equal(HttpStatusCode.Unauthorized, (await guest.GetAsync("/api/order/mine")).StatusCode);
        var lookup = await guest.PostAsJsonAsync("/api/order/guest", new { orders = new[] { new { orderId = original.Order.Id, guestAccessToken = b.ParticipantToken } } });
        lookup.EnsureSuccessStatusCode();
        Assert.Empty((await lookup.Content.ReadFromJsonAsync<JsonElement[]>())!);
    }

    [RequiresPostgresFact]
    public async Task SecondCustomerRetry_DoesNotTakeOrderOwnership()
    {
        using var first = await _api.SignInAsAsync("first@dineflow.test", ApplicationRoles.Customer);
        using var second = await _api.SignInAsAsync("second@dineflow.test", ApplicationRoles.Customer);
        var a = await Join(first); var b = await Join(second);
        Assert.Equal(a.Cart.Id, b.Cart.Id);
        (await Add(first, a.Cart.Id)).EnsureSuccessStatusCode();
        (await Choose(second, a.Cart.Id, a.ParticipantId)).EnsureSuccessStatusCode();
        var placed = await Checkout(first, a.Cart.Id, 1); placed.EnsureSuccessStatusCode();
        var original = (await placed.Content.ReadFromJsonAsync<CheckoutCartResponse>())!;
        var retried = await Checkout(second, b.Cart.Id); retried.EnsureSuccessStatusCode();
        var recovered = (await retried.Content.ReadFromJsonAsync<CheckoutCartResponse>())!;
        Assert.Equal(original.Order.Id, recovered.Order.Id);
        Assert.NotNull(original.Order.CustomerId);
        Assert.Null(recovered.Order.CustomerId);
        var mine = await second.GetFromJsonAsync<JsonElement[]>("/api/order/mine");
        Assert.Empty(mine!);
        await _api.UseDbAsync(async db => Assert.Equal(original.Order.CustomerId, (await db.Orders.SingleAsync()).CustomerId));
    }

    [RequiresPostgresFact]
    public async Task SignedOutParticipantToken_IsRejected()
    {
        using var customer = await _api.SignInAsAsync("logout@dineflow.test", ApplicationRoles.Customer);
        var joined = await Join(customer);
        using var guest = _api.CreateClient();
        guest.DefaultRequestHeaders.Add("X-Cart-Participant-Token", joined.ParticipantToken);
        var response = await Add(guest, joined.Cart.Id);
        Assert.False(response.IsSuccessStatusCode);
        Assert.Contains("participant_identity_changed", await response.Content.ReadAsStringAsync());
        await _api.UseDbAsync(async db => Assert.False(await db.CartItems.AnyAsync()));
    }

    [RequiresPostgresFact]
    public async Task CustomerChoosesGuest_OrderRemainsGuest()
    {
        using var customer = await _api.SignInAsAsync("joined-first@dineflow.test", ApplicationRoles.Customer);
        using var guest = _api.CreateClient();
        var a = await Join(customer); var b = await Join(guest);
        Assert.Equal(a.Cart.Id, b.Cart.Id);
        (await Add(customer, a.Cart.Id)).EnsureSuccessStatusCode();
        (await Choose(customer, a.Cart.Id, b.ParticipantId)).EnsureSuccessStatusCode();
        var response = await Checkout(guest, b.Cart.Id, 1); response.EnsureSuccessStatusCode();
        var original = (await response.Content.ReadFromJsonAsync<CheckoutCartResponse>())!;
        Assert.Null(original.Order.CustomerId);
        var retry = await Checkout(customer, a.Cart.Id); retry.EnsureSuccessStatusCode();
        var recovered = (await retry.Content.ReadFromJsonAsync<CheckoutCartResponse>())!;
        Assert.Equal(original.Order.Id, recovered.Order.Id);
        Assert.Null(recovered.Order.CustomerId);
        Assert.Null(recovered.GuestAccessToken);
        Assert.Empty((await customer.GetFromJsonAsync<JsonElement[]>("/api/order/mine"))!);
    }

    [RequiresPostgresFact]
    public async Task FourParticipantsFortyAdds_ConvergeToForty()
    {
        var clients = Enumerable.Range(0, 4).Select(_ => _api.CreateClient()).ToArray();
        try
        {
            var carts = new List<JoinCartResponse>();
            foreach (var client in clients) carts.Add(await Join(client));
            Assert.Single(carts.Select(c => c.Cart.Id).Distinct());
            var id = carts[0].Cart.Id;
            var results = await Task.WhenAll(Enumerable.Range(0, 40).Select(i => Add(clients[i % 4], id)));
            foreach (var response in results) response.EnsureSuccessStatusCode();
            foreach (var client in clients)
            {
                var cart = await client.GetFromJsonAsync<CartResponse>($"/api/public/carts/{id}");
                Assert.Equal(40, cart!.Items.Sum(i => i.Quantity));
                Assert.Equal(400m, cart.Total);
            }
        }
        finally { foreach (var client in clients) client.Dispose(); }
    }

    [RequiresPostgresFact]
    public async Task TwoCartsCompeteForLastAddon_OnlyOneOrderReservesIt()
    {
        using var a = _api.CreateClient(); using var b = _api.CreateClient();
        var ca = await Join(a, false); var cb = await Join(b, false);
        (await Add(a, ca.Cart.Id, true)).EnsureSuccessStatusCode();
        (await Add(b, cb.Cart.Id, true)).EnsureSuccessStatusCode();
        var results = await Task.WhenAll(Checkout(a, ca.Cart.Id), Checkout(b, cb.Cart.Id));
        Assert.Single(results, r => r.IsSuccessStatusCode);
        Assert.Single(results, r => r.StatusCode == HttpStatusCode.Conflict);
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(0, (await db.MenuItemOptions.FindAsync(_option))!.StockQuantity);
            Assert.Equal(99, (await db.MenuItems.FindAsync(_item))!.StockQuantity);
            Assert.Equal(1, await db.Orders.CountAsync());
        });
    }

    private async Task<(HttpClient Customer, HttpClient Admin, Guid Order, Guid Request)> RefundRequest()
    {
        var customer = await _api.SignInAsAsync("refund@dineflow.test", ApplicationRoles.Customer);
        var admin = await _api.SignInAsAsync("reviewer@dineflow.test", ApplicationRoles.Admin, _restaurant);
        var cart = await Join(customer, false);
        (await Add(customer, cart.Cart.Id, true)).EnsureSuccessStatusCode();
        var checkout = await Checkout(customer, cart.Cart.Id); checkout.EnsureSuccessStatusCode();
        var placed = (await checkout.Content.ReadFromJsonAsync<CheckoutCartResponse>())!;
        Guid lineId = default;
        // Arrange a paid provider fixture only; the actual Stripe charge is deliberately not tested.
        await _api.UseDbAsync(async db =>
        {
            var order = await db.Orders.Include(o => o.OrderItems).SingleAsync();
            order.PaymentMethod = PaymentMethod.Online;
            order.PaymentStatus = PaymentStatus.Paid;
            order.Status = OrderStatus.Accepted;
            lineId = order.OrderItems.Single().Id;
            db.Payments.Add(new Payment { OrderId = order.Id, Provider = PaymentProviders.Stripe,
                ProviderPaymentIntentId = "pi_gap_test", StripeAccountId = "acct_gap_test",
                AmountCents = 1000, Currency = "aud", Status = PaymentStatus.Paid, PaidAt = DateTime.UtcNow });
            await db.SaveChangesAsync();
        });
        var response = await customer.PostAsJsonAsync($"/api/order/{placed.Order.Id}/refund-requests",
            new { reason = "QA request", items = new[] { new { orderItemId = lineId, quantity = 1 } } });
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        return (customer, admin, placed.Order.Id, body.GetProperty("id").GetGuid());
    }

    [RequiresPostgresFact]
    public async Task RefundRequestApprove_IsVisibleAndCannotRefundTwice()
    {
        var f = await RefundRequest();
        using var customer = f.Customer; using var admin = f.Admin;
        var route = $"/api/payments/refund-requests/{f.Request}/approve";
        var approved = await admin.PostAsJsonAsync(route, new { note = "QA approved" });
        Assert.True(approved.IsSuccessStatusCode, await approved.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.Conflict, (await admin.PostAsJsonAsync(route, new { note = "QA retry" })).StatusCode);
        var mine = await customer.GetStringAsync("/api/order/mine");
        Assert.Contains("Approved", mine);
        await _api.UseDbAsync(async db =>
        {
            Assert.Equal(1, await db.PaymentRefunds.CountAsync());
            Assert.Equal(1000, (await db.PaymentRefunds.SingleAsync()).AmountCents);
            Assert.Equal(OrderStatus.Cancelled, (await db.Orders.SingleAsync()).Status);
            Assert.Equal(100, (await db.MenuItems.FindAsync(_item))!.StockQuantity);
            Assert.Equal(1, (await db.MenuItemOptions.FindAsync(_option))!.StockQuantity);
        });
        Assert.Single(_api.Stripe!.Requested, p => p.Contains("/v1/refunds"));
    }

    [RequiresPostgresFact]
    public async Task RefundRequestReject_PreservesMoneyAndShowsReason()
    {
        var f = await RefundRequest();
        using var customer = f.Customer; using var admin = f.Admin;
        var route = $"/api/payments/refund-requests/{f.Request}/reject";
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsJsonAsync(route, new { note = " " })).StatusCode);
        (await admin.PostAsJsonAsync(route, new { note = "QA rejection reason" })).EnsureSuccessStatusCode();
        var mine = await customer.GetStringAsync("/api/order/mine");
        Assert.Contains("Rejected", mine);
        Assert.Contains("QA rejection reason", mine);
        await _api.UseDbAsync(async db =>
        {
            Assert.False(await db.PaymentRefunds.AnyAsync());
            Assert.Equal(PaymentStatus.Paid, (await db.Orders.SingleAsync()).PaymentStatus);
            Assert.Equal(99, (await db.MenuItems.FindAsync(_item))!.StockQuantity);
            Assert.Equal(0, (await db.MenuItemOptions.FindAsync(_option))!.StockQuantity);
        });
        Assert.Empty(_api.Stripe!.Requested);
    }
}
