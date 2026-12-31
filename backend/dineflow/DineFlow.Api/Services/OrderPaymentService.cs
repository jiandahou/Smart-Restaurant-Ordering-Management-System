using DineFlow.Api.Contracts.Payments;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using RestaurantEntity = DineFlow.Infrastructure.Restaurant.Restaurant;

namespace DineFlow.Api.Services;

public interface IOrderPaymentProvider
{
    string Name { get; }

    Task<CheckoutStartResult> StartAsync(Guid orderId, string? customerEmail, string? returnTo,
        CancellationToken cancellationToken, CheckoutOptions? options = null);

    Task<PaymentSyncResult> SyncAsync(Payment payment, string? actorUserId, CancellationToken cancellationToken);
}

/// <summary>Called only after the cart participant or order owner has been authorised.</summary>
public sealed class OrderPaymentService(AppDbContext db, IEnumerable<IOrderPaymentProvider> providers)
{
    private readonly IReadOnlyDictionary<string, IOrderPaymentProvider> _providers =
        providers.ToDictionary(provider => provider.Name, StringComparer.Ordinal);

    public async Task<CheckoutStartResult> StartAsync(Guid orderId, string? email, string? returnTo,
        CancellationToken cancellationToken, CheckoutOptions? options = null)
    {
        // Resume existing sessions on their original provider. An explicit Square submission
        // must use the current venue settings and close Stripe under the order lock.
        var submittingSquare = options?.SquareToken != null;
        var provider = await db.Orders.AsNoTracking().Where(order => order.Id == orderId)
            .Select(order => order.Payments
                .Where(p => p.Status == PaymentStatus.Pending && (!submittingSquare || p.Provider != PaymentProviders.Stripe))
                .OrderByDescending(p => p.CreatedAt).Select(p => p.Provider).FirstOrDefault()
                ?? order.Restaurant!.OnlinePaymentProvider)
            .SingleOrDefaultAsync(cancellationToken);
        if (provider is null || !_providers.TryGetValue(provider, out var processor))
            return CheckoutStartResult.Failure(409, "Online payment is unavailable for this order.");

        if (options?.SquareToken is not null && provider != PaymentProviders.Square)
            return CheckoutStartResult.Failure(409, "Payment settings have changed. Reopen checkout before paying.");

        return await processor.StartAsync(orderId, email, returnTo, cancellationToken, options);
    }

    public Task<PaymentSyncResult> SyncAsync(Payment payment, string? actorUserId, CancellationToken cancellationToken) =>
        _providers.TryGetValue(payment.Provider, out var processor)
            ? processor.SyncAsync(payment, actorUserId, cancellationToken)
            : Task.FromResult(PaymentSyncResult.Failure(409, "Only online payments can be synced."));
}

internal static class PaymentRowLocks
{
    public static Task<bool> HasSplitAsync(this AppDbContext db, Guid orderId, CancellationToken ct) =>
        db.Payments.AnyAsync(p => p.OrderId == orderId && p.SplitMode != null, ct);

    public static Task<bool> HasNewerAttemptAsync(this AppDbContext db, Payment payment, CancellationToken ct) =>
        db.Payments.AnyAsync(p => p.OrderId == payment.OrderId && p.Id != payment.Id &&
            p.CreatedAt > payment.CreatedAt, ct);

    // Both processors lock the same row before opening an attempt. The in-memory
    // provider used by the pure policy tests has no relational locking primitive.
    public static IQueryable<Order> OrderForPayment(this AppDbContext db, Guid id) =>
        db.Database.IsNpgsql()
            ? db.Orders.FromSql($"SELECT * FROM \"Orders\" WHERE \"Id\" = {id} FOR UPDATE")
            : db.Orders.Where(order => order.Id == id);

    // A switch or disconnect must not slip between checking the destination and
    // reserving the charge. Independent Stripe orders can still open concurrently.
    public static IQueryable<RestaurantEntity> PaymentVenue(this AppDbContext db, Guid id, bool exclusive = false)
    {
        if (!db.Database.IsNpgsql()) return db.Restaurants.Where(r => r.Id == id);
        return exclusive
            ? db.Restaurants.FromSql($"SELECT * FROM \"Restaurants\" WHERE \"Id\" = {id} FOR UPDATE")
            : db.Restaurants.FromSql($"SELECT * FROM \"Restaurants\" WHERE \"Id\" = {id} FOR SHARE");
    }
}

public sealed record CheckoutStartResult(
    bool IsSuccess,
    int StatusCode,
    string Message,
    string? Detail,
    CreateCheckoutSessionResponse? Response)
{
    public static CheckoutStartResult Success(CreateCheckoutSessionResponse response) =>
        new(true, StatusCodes.Status200OK, response.Message, null, response);

    public static CheckoutStartResult Failure(int statusCode, string message, string? detail = null) =>
        new(false, statusCode, message, detail, null);
}
