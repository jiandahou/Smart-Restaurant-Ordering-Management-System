using DineFlow.Api.Options;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace DineFlow.Api.Services.Square;

/// <summary>Recover lost responses/webhooks and renew grants, including inactive processors used for refunds.</summary>
public sealed class SquareReconciliationWorker(IServiceScopeFactory scopes, IOptions<SquareOptions> options,
    ILogger<SquareReconciliationWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!options.Value.Configured) return;
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(2));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await RunBatchAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Square reconciliation batch could not finish.");
            }
        }
    }

    internal async Task RunBatchAsync(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var now = DateTime.UtcNow;
        var due = await (from connection in db.SquareConnections
                         join venue in db.Restaurants on connection.RestaurantId equals venue.Id
                         where venue.SquareApplicationId == options.Value.ApplicationId
                            && connection.ProtectedTokens != null && connection.RefreshedAt <= now.AddDays(-7)
                         orderby connection.RefreshedAt
                         select new { venue.Id, venue.SquareMerchantId }).Take(25).ToListAsync(ct);
        foreach (var venue in due)
        {
            await using var renewal = scopes.CreateAsyncScope();
            try
            {
                await renewal.ServiceProvider.GetRequiredService<SquareSellerService>()
                    .AccessTokenAsync(venue.Id, venue.SquareMerchantId!, ct);
            }
            catch (SquareException)
            {
                logger.LogWarning("Square renewal failed for restaurant {RestaurantId}.", venue.Id);
            }
        }

        var candidates = await db.Payments.AsNoTracking()
            .Where(p => p.Provider == PaymentProviders.Square && p.CreatedAt < now.AddSeconds(-45)
                && p.Order!.Restaurant!.SquareApplicationId == options.Value.ApplicationId
                && (p.Status == PaymentStatus.Pending
                    || p.Refunds.Any(r => r.Status == PaymentRefundStatus.Pending && r.CreatedAt < now.AddMinutes(-2))
                    || ((p.Status == PaymentStatus.Paid || p.Status == PaymentStatus.PartiallyRefunded || p.Status == PaymentStatus.Refunded)
                        && p.SquareFeeAmountCents == null
                        && p.CreatedAt > now.AddDays(-1) && (p.LastSyncedAt == null || p.LastSyncedAt < now.AddMinutes(-30)))))
            .OrderBy(p => p.LastSyncedAt ?? p.CreatedAt).Select(p => p.Id).Take(40).ToListAsync(ct);

        foreach (var id in candidates)
        {
            await using var attempt = scopes.CreateAsyncScope();
            var services = attempt.ServiceProvider;
            var local = services.GetRequiredService<AppDbContext>();
            var payment = await local.Payments.Include(p => p.Order).Include(p => p.Refunds)
                .SingleOrDefaultAsync(p => p.Id == id, ct);
            if (payment?.Order == null) continue;
            var result = await services.GetRequiredService<SquarePaymentReconciler>().SyncAsync(payment, null, ct);
            if (!result.IsSuccess) continue;
            var orphan = payment.Refunds.FirstOrDefault(r => r.Status == PaymentRefundStatus.Pending
                && r.ProviderRefundId == null && r.CreatedAt < now.AddMinutes(-2) && r.CreatedAt > now.AddHours(-24));
            if (orphan != null)
                await services.GetRequiredService<SquareRefundService>().SubmitAsync(payment.Order, payment, orphan, ct);
        }
    }
}
