using DineFlow.Api.Contracts.Common;
using DineFlow.Infrastructure.Orders;
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Extensions;

public static class QueryableExtensions
{
    // Only the latest actual transition is needed for the stage clock. Reopening starts a new wait.
    public static IQueryable<Order> WithLatestStatusChange(this IQueryable<Order> query) =>
        query.Include(order => order.StatusHistory
            .Where(change => change.NewStatus != change.PreviousStatus)
            .OrderByDescending(change => change.CreatedAt)
            .ThenByDescending(change => change.Id)
            .Take(1));

    public static async Task<PagedResponse<T>> ToPagedResponseAsync<T>(
        this IQueryable<T> query,
        int page,
        int pageSize,
        CancellationToken cancellationToken = default)
    {
        var totalItems = await query.CountAsync(cancellationToken);
        var items = await query
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync(cancellationToken);

        return new PagedResponse<T>
        {
            Items = items,
            Page = page,
            PageSize = pageSize,
            TotalItems = totalItems
        };
    }
}
