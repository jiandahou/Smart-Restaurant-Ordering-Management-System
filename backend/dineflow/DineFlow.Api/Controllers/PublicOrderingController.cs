using DineFlow.Api.Contracts.Ordering;
using DineFlow.Api.Services;
using DineFlow.Api.Options;
using Microsoft.Extensions.Options;
using DineFlow.Infrastructure.Carts;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Controllers;

[ApiController]
[AllowAnonymous]
[Route("api/public/ordering")]
public class PublicOrderingController(
    AppDbContext dbContext,
    IOptions<SquareOptions> squareOptions,
    RestaurantOperatingHoursService restaurantOperatingHoursService) : ControllerBase
{
    [HttpGet("restaurants/{restaurantId:guid}")]
    public async Task<IActionResult> GetRestaurantOrderingContext(
        Guid restaurantId,
        CancellationToken cancellationToken)
    {
        var restaurant = await dbContext.Restaurants
            .AsNoTracking()
            .Where(item => item.Id == restaurantId && item.IsActive)
            .FirstOrDefaultAsync(cancellationToken);

        if (restaurant is null)
        {
            return NotFound(new { message = "Restaurant is not available for ordering." });
        }

        return Ok(new PublicOrderingContextResponse
        {
            Restaurant = MapRestaurant(restaurant),
            Table = null,
            OrderType = OrderType.Takeaway.ToString(),
            AvailableOrderTypes = [OrderType.DineIn.ToString(), OrderType.Takeaway.ToString()],
            MenuEntryUrl = $"/r/{restaurant.Id}/menu"
        });
    }

    [HttpGet("tables/{qrToken}")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> ResolveTableOrderingContext(
        string qrToken,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(qrToken))
        {
            return BadRequest(new { message = "Table QR token is required." });
        }

        var context = await (
                from table in dbContext.RestaurantTables.AsNoTracking()
                join restaurant in dbContext.Restaurants.AsNoTracking()
                    on table.RestaurantId equals restaurant.Id
                where table.QrToken == qrToken && table.IsActive && restaurant.IsActive
                select new { Table = table, Restaurant = restaurant })
            .FirstOrDefaultAsync(cancellationToken);

        if (context is null)
        {
            return NotFound(new { message = "Table QR code is invalid or unavailable." });
        }

        var venue = MapRestaurant(context.Restaurant);
        return Ok(new PublicOrderingContextResponse
        {
            Restaurant = venue,
            ActiveSplitBill = venue.OnlinePaymentsEnabled
                ? await FindActiveBillAsync(context.Table.Id, venue, cancellationToken)
                : null,
            Table = new PublicOrderingTableResponse
            {
                Id = context.Table.Id,
                TableNumber = context.Table.TableNumber,
                Capacity = context.Table.Capacity
            },
            OrderType = OrderType.DineIn.ToString(),
            AvailableOrderTypes = [OrderType.DineIn.ToString()],
            MenuEntryUrl = $"/table/{context.Table.QrToken}"
        });
    }

    private async Task<PublicActiveSplitBillResponse?> FindActiveBillAsync(
        Guid tableId, PublicOrderingRestaurantResponse restaurant, CancellationToken ct)
    {
        var orders = SplitBill.OpenTableOrders(dbContext.Orders.AsNoTracking(), restaurant.Id);
        var candidates = from cart in dbContext.Carts
                         join order in orders on cart.OrderId equals order.Id
                         where cart.TableId == tableId && cart.RestaurantId == restaurant.Id &&
                               cart.Status == CartStatus.Submitted && cart.OrderType == OrderType.DineIn &&
                               order.CartId == cart.Id
                         orderby order.CreatedAt descending, order.Id descending
                         select order;

        // Submission creates the order. A newer order may already be covered by captured payments.
        foreach (var order in await candidates.Include(o => o.Payments).ThenInclude(p => p.Refunds).ToListAsync(ct))
        {
            var balance = OrderPaymentBalanceService.Calculate(order);
            if (balance.RemainingCents <= 0) continue;

            var plan = await dbContext.OrderPaymentPlans.AsNoTracking().SingleOrDefaultAsync(p => p.OrderId == order.Id, ct);
            return new(order.CartId!.Value, order.Id, order.OrderNumber,
                plan?.Currency ?? restaurant.Currency.ToUpperInvariant(), balance.TotalCents, balance.PaidCents,
                balance.ReservedCents, balance.RemainingCents, OrderPaymentBalanceService.Status(order, balance).ToString(),
                plan?.Mode.ToString(), plan?.SplitCount);
        }
        return null;
    }

    private PublicOrderingRestaurantResponse MapRestaurant(DineFlow.Infrastructure.Restaurant.Restaurant restaurant)
    {
        var availability = restaurantOperatingHoursService.GetAvailability(restaurant);

        return new PublicOrderingRestaurantResponse
        {
            Id = restaurant.Id,
            Name = restaurant.Name,
            Address = restaurant.Address,
            Phone = restaurant.Phone,
            LegalBusinessName = restaurant.LegalBusinessName,
            Abn = restaurant.Abn,
            GstRegistered = restaurant.GstRegistered,
            PricesIncludeGst = restaurant.PricesIncludeGst,
            BusinessContactEmail = restaurant.BusinessContactEmail,
            RefundContactEmail = restaurant.RefundContactEmail,
            CustomerSurchargeNotice = restaurant.CustomerSurchargeNotice,
            ImageUrl = restaurant.ImageUrl,
            Timezone = restaurant.Timezone,
            Currency = restaurant.Currency,
            PaymentPolicy = restaurant.PaymentPolicy.ToString(),
            OnlinePaymentProvider = restaurant.OnlinePaymentProvider,
            OnlinePaymentsEnabled = squareOptions.Value.AllowsOnlinePayment(restaurant),
            AcceptingOrders = availability.AcceptingOrders,
            OpeningHoursJson = restaurant.OpeningHoursJson,
            SpecialOpeningDaysJson = restaurant.SpecialOpeningDaysJson,
            IsWithinOpeningHours = availability.IsWithinOpeningHours,
            IsOrderingAvailable = availability.IsOrderingAvailable,
            OrderingUnavailableReason = availability.Reason,
            OrderingStatusMessage = availability.Message
        };
    }
}
