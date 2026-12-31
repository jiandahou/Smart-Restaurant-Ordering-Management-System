using System.Security.Claims;
using DineFlow.Api.Authorization;
using DineFlow.Api.Contracts.Order;
using DineFlow.Api.Services;
using DineFlow.Application.Authorization;
using DineFlow.Infrastructure.Identity;
using DineFlow.Infrastructure.Menu;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using DineFlow.Infrastructure.Restaurant;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Controllers;

[ApiController]
[Route("api/staff/front-counter")]
[Authorize(Policy = AuthorizationPolicies.StaffApi)]
public sealed class StaffFrontCounterController(
    AppDbContext dbContext,
    UserManager<ApplicationUser> userManager,
    OrderRealtimeNotifier orderRealtimeNotifier,
    CounterPaymentReversalService counterPaymentReversalService,
    OrderAutoAcceptanceService orderAutoAcceptanceService,
    ReportLogWriter reportLogWriter) : ControllerBase
{
    private static readonly OrderStatus[] ActiveOrderStatuses =
    [
        OrderStatus.Pending,
        OrderStatus.Accepted,
        OrderStatus.Preparing,
        OrderStatus.Ready
    ];

    private static readonly PaymentStatus[] CounterDueStatuses = Enum.GetValues<PaymentStatus>()
        .Where(status => OrderPaymentEligibility.IsCounterPaymentDue(PaymentMethod.PayAtCounter, status))
        .ToArray();

    [HttpGet("takeaway")]
    public async Task<ActionResult<FrontCounterTakeawayResponse>> GetTakeawayOrders(
        [FromQuery] FrontCounterListRequest request,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(request.RestaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        var restaurantId = scope.RestaurantId!.Value;
        var timezone = await dbContext.Restaurants
            .AsNoTracking()
            .Where(item => item.Id == restaurantId)
            .Select(item => item.Timezone)
            .FirstOrDefaultAsync(cancellationToken);
        var businessDate = OrderPickupNumberService.GetBusinessDate(timezone ?? string.Empty, DateTime.UtcNow);

        // Dine-in orders share the daily pickup sequence, so they are listed here too — the UI
        // distinguishes them. Hiding them made the sequence look like it had gaps.
        var query = dbContext.Orders
            .AsNoTracking()
            .Include(order => order.OrderItems)
                .ThenInclude(item => item.SelectedOptions)
            .Include(order => order.Payments)
                .ThenInclude(payment => payment.Refunds)
            .Include(order => order.Customer)
            .Include(order => order.Restaurant)
            .Include(order => order.Table)
            .Where(order =>
                order.RestaurantId == restaurantId &&
                (ActiveOrderStatuses.Contains(order.Status) ||
                 // Guests can pay after dining, and a voided tender can put a finished order back on the till.
                 (order.Status == OrderStatus.Completed && (order.PaymentStatus == PaymentStatus.PartiallyPaid ||
                  order.PaymentMethod == PaymentMethod.PayAtCounter && CounterDueStatuses.Contains(order.PaymentStatus)))));

        query = ApplyOrderSearch(query, request.Search);

        var totalOrders = await query.CountAsync(cancellationToken);

        // Current work comes first. Carried-over orders remain available, but can no longer bury
        // today's pickup queue below days of unresolved historical data.
        var orders = await query
            .OrderBy(order =>
                order.PickupDate == businessDate
                    ? 0
                    : order.PickupDate.HasValue && order.PickupDate.Value > businessDate
                        ? 1
                        : order.PickupDate.HasValue
                            ? 2
                            : 3)
            .ThenByDescending(order => order.PickupDate)
            .ThenBy(order => order.PickupNumber ?? int.MaxValue)
            .ThenBy(order => order.CreatedAt)
            .ThenBy(order => order.Id)
            .Take(request.PageSize)
            .AsSplitQuery()
            .ToListAsync(cancellationToken);

        return Ok(new FrontCounterTakeawayResponse
        {
            GeneratedAt = DateTime.UtcNow,
            BusinessDate = businessDate,
            TotalOrders = totalOrders,
            Orders = orders.Select(AdminOrdersController.MapToAdminResponse).ToList()
        });
    }

    /// <summary>
    /// Counter payments taken recently, whether or not the pickup has been finished.
    /// </summary>
    /// <remarks>
    /// <para>
    /// The void and offline-refund endpoints work from a payment id and do not care what state the
    /// order reached — a finished pickup can still have its counter payment put right. What was
    /// missing was any way to find it: completing an order drops it out of the working lists, and the
    /// reversal controls sit on those lists, so a payment became unreachable at exactly the moment
    /// the customer was most likely to come back about it.
    /// </para>
    /// <para>
    /// Deliberately a window rather than the whole history. This is the counter putting right what it
    /// just did, not a ledger; the takings report is where the full record belongs.
    /// </para>
    /// </remarks>
    [HttpGet("recent-payments")]
    public async Task<ActionResult<FrontCounterRecentPaymentsResponse>> GetRecentCounterPayments(
        [FromQuery] FrontCounterListRequest request,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(request.RestaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        var query = dbContext.Orders
            .AsNoTracking()
            .Include(order => order.OrderItems)
                .ThenInclude(item => item.SelectedOptions)
            .Include(order => order.Payments)
                .ThenInclude(payment => payment.Refunds)
            .Include(order => order.Customer)
            .Include(order => order.Restaurant)
            .Include(order => order.Table)
            .Where(FrontCounterRecentPayments.Predicate(scope.RestaurantId!.Value, DateTime.UtcNow));

        query = ApplyOrderSearch(query, request.Search);

        var totalOrders = await query.CountAsync(cancellationToken);

        var orders = await query
            .OrderByDescending(FrontCounterRecentPayments.LastTakenAt())
            .ThenByDescending(order => order.Id)
            .Take(request.PageSize)
            .AsSplitQuery()
            .ToListAsync(cancellationToken);

        return Ok(new FrontCounterRecentPaymentsResponse
        {
            GeneratedAt = DateTime.UtcNow,
            WindowHours = (int)FrontCounterRecentPayments.Window.TotalHours,
            TotalOrders = totalOrders,
            Orders = orders.Select(AdminOrdersController.MapToAdminResponse).ToList()
        });
    }

    [HttpGet("table-sessions")]
    public async Task<ActionResult<FrontCounterTableSessionsResponse>> GetTableSessions(
        [FromQuery] FrontCounterListRequest request,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(request.RestaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        var sessions = await LoadOpenTableSessions(scope.RestaurantId!.Value)
            .AsNoTracking()
            .AsSplitQuery()
            .ToListAsync(cancellationToken);

        var mapped = sessions
            .Select(MapTableSessionSummary)
            .Where(session => MatchesSessionSearch(session, request.Search))
            .OrderByDescending(session => session.ActiveOrderCount > 0)
            .ThenBy(session => session.TableNumber)
            .ToList();

        return Ok(new FrontCounterTableSessionsResponse
        {
            GeneratedAt = DateTime.UtcNow,
            Sessions = mapped
        });
    }

    [HttpGet("tables")]
    public async Task<ActionResult<FrontCounterTablesResponse>> GetTables(
        [FromQuery] FrontCounterListRequest request,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(request.RestaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        var restaurant = await dbContext.Restaurants
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == scope.RestaurantId!.Value && item.IsActive, cancellationToken);

        if (restaurant is null)
        {
            return NotFound(new { message = "Restaurant not found." });
        }

        var tables = await dbContext.RestaurantTables
            .AsNoTracking()
            .Where(table => table.RestaurantId == restaurant.Id && table.IsActive)
            .OrderBy(table => table.TableNumber)
            .ToListAsync(cancellationToken);

        var openSessions = await LoadOpenTableSessions(restaurant.Id)
            .AsNoTracking()
            .AsSplitQuery()
            .ToListAsync(cancellationToken);
        var sessionsByTable = openSessions.ToDictionary(session => session.TableId);
        var historyCounts = await dbContext.Orders
            .AsNoTracking()
            .Where(order =>
                order.RestaurantId == restaurant.Id &&
                order.TableId.HasValue &&
                !ActiveOrderStatuses.Contains(order.Status))
            .GroupBy(order => order.TableId!.Value)
            .Select(group => new
            {
                TableId = group.Key,
                Count = group.Count()
            })
            .ToDictionaryAsync(item => item.TableId, item => item.Count, cancellationToken);

        var mapped = tables
            .Select(table =>
                MapTableSummary(
                    table,
                    restaurant,
                    sessionsByTable.GetValueOrDefault(table.Id),
                    historyCounts.GetValueOrDefault(table.Id)))
            .Where(table => MatchesTableSearch(table, request.Search))
            .OrderByDescending(table => table.ActiveOrderCount > 0)
            .ThenBy(table => table.TableNumber)
            .ToList();

        return Ok(new FrontCounterTablesResponse
        {
            GeneratedAt = DateTime.UtcNow,
            Tables = mapped
        });
    }

    [HttpGet("tables/{tableId:guid}")]
    public async Task<ActionResult<FrontCounterTableDetailResponse>> GetTable(
        Guid tableId,
        [FromQuery] Guid? restaurantId,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(restaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        var restaurant = await dbContext.Restaurants
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == scope.RestaurantId!.Value && item.IsActive, cancellationToken);

        if (restaurant is null)
        {
            return NotFound(new { message = "Restaurant not found." });
        }

        var table = await dbContext.RestaurantTables
            .AsNoTracking()
            .FirstOrDefaultAsync(
                item =>
                    item.Id == tableId &&
                    item.RestaurantId == restaurant.Id &&
                    item.IsActive,
                cancellationToken);

        if (table is null)
        {
            return NotFound(new { message = "Table not found." });
        }

        var openSession = await LoadOpenTableSessions(restaurant.Id)
            .AsNoTracking()
            .AsSplitQuery()
            .FirstOrDefaultAsync(item => item.TableId == table.Id, cancellationToken);

        var historyOrders = await LoadTableOrderQuery(restaurant.Id, table.Id)
            .AsNoTracking()
            .Where(order => !ActiveOrderStatuses.Contains(order.Status))
            .OrderByDescending(order => order.CreatedAt)
            .ThenByDescending(order => order.Id)
            .Take(30)
            .AsSplitQuery()
            .ToListAsync(cancellationToken);

        return Ok(MapTableDetail(table, restaurant, openSession, historyOrders));
    }

    [HttpGet("table-sessions/{sessionId:guid}")]
    public async Task<ActionResult<FrontCounterTableSessionDetailResponse>> GetTableSession(
        Guid sessionId,
        [FromQuery] Guid? restaurantId,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(restaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        var session = await LoadOpenTableSessions(scope.RestaurantId!.Value)
            .AsNoTracking()
            .AsSplitQuery()
            .FirstOrDefaultAsync(item => item.Id == sessionId, cancellationToken);

        if (session is null)
        {
            return NotFound(new { message = "Table session not found." });
        }

        return Ok(MapTableSessionDetail(session));
    }

    /// Voids a counter payment that should never have been taken, putting the order back to unpaid.
    [HttpPost("payments/{paymentId:guid}/void")]
    public async Task<ActionResult<FrontCounterSettleOrderResponse>> VoidCounterPayment(
        Guid paymentId,
        [FromBody] CounterReversalRequest? request,
        [FromQuery] Guid? restaurantId,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(restaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        var payment = await LoadTrackedCounterPaymentAsync(paymentId, scope.RestaurantId!.Value, cancellationToken);
        if (payment?.Order is null)
        {
            return NotFound(new { message = "Counter payment not found." });
        }

        var result = await counterPaymentReversalService.VoidAsync(
            payment,
            payment.Order,
            User.FindFirstValue(ClaimTypes.NameIdentifier),
            request?.Reason,
            cancellationToken);

        if (!result.IsSuccess)
        {
            return StatusCode(result.StatusCode, new { message = result.Message });
        }

        return Ok(new FrontCounterSettleOrderResponse
        {
            Order = AdminOrdersController.MapToAdminResponse(payment.Order)
        });
    }

    /// Records money already handed back at the counter. The system cannot verify this happened,
    /// so a reason is mandatory and the actor is recorded.
    [HttpPost("payments/{paymentId:guid}/offline-refund")]
    public async Task<ActionResult<FrontCounterSettleOrderResponse>> RefundCounterPayment(
        Guid paymentId,
        [FromBody] CounterOfflineRefundRequest? request,
        [FromQuery] Guid? restaurantId,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(restaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        var payment = await LoadTrackedCounterPaymentAsync(paymentId, scope.RestaurantId!.Value, cancellationToken);
        if (payment?.Order is null)
        {
            return NotFound(new { message = "Counter payment not found." });
        }

        // Defaulting to the whole remaining balance keeps the common "refund the lot" case simple.
        var refundedSoFar = payment.Refunds
            .Where(refund => refund.Status == PaymentRefundStatus.Succeeded)
            .Sum(refund => refund.AmountCents);
        var amountCents = request?.AmountCents ?? payment.AmountCents - refundedSoFar;

        var result = await counterPaymentReversalService.RefundAsync(
            payment,
            payment.Order,
            amountCents,
            User.FindFirstValue(ClaimTypes.NameIdentifier),
            request?.Reason,
            cancellationToken);

        if (!result.IsSuccess)
        {
            return StatusCode(result.StatusCode, new { message = result.Message });
        }

        return Ok(new FrontCounterSettleOrderResponse
        {
            Order = AdminOrdersController.MapToAdminResponse(payment.Order)
        });
    }

    private Task<Payment?> LoadTrackedCounterPaymentAsync(
        Guid paymentId,
        Guid restaurantId,
        CancellationToken cancellationToken) =>
        dbContext.Payments
            .Include(payment => payment.Refunds)
            .Include(payment => payment.Order)
                .ThenInclude(order => order!.OrderItems)
                    .ThenInclude(item => item.SelectedOptions)
            .Include(payment => payment.Order)
                .ThenInclude(order => order!.Restaurant)
            .Include(payment => payment.Order)
                .ThenInclude(order => order!.Customer)
            .Include(payment => payment.Order)
                .ThenInclude(order => order!.Table)
            .FirstOrDefaultAsync(
                payment => payment.Id == paymentId && payment.Order!.RestaurantId == restaurantId,
                cancellationToken);

    [HttpPost("orders/{orderId:guid}/settle-complete")]
    public async Task<ActionResult<FrontCounterSettleOrderResponse>> SettleCompleteOrder(
        Guid orderId,
        [FromQuery] Guid? restaurantId,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(restaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        await using var transaction = await dbContext.Database.BeginTransactionAsync(cancellationToken);
        var order = await LoadTrackedOrderQuery(scope.RestaurantId!.Value)
            .FirstOrDefaultAsync(item => item.Id == orderId, cancellationToken);

        if (order is null)
        {
            return NotFound(new { message = "Order not found." });
        }

        if (OrderPaymentEligibility.IsCounterPaymentDue(order.PaymentMethod, order.PaymentStatus))
        {
            return Conflict(new
            {
                message = "Record the counter tender first, then complete the Ready order."
            });
        }

        var result = await SettleAndCompleteOrderAsync(order, cancellationToken, DateTime.UtcNow);
        if (result.Error is not null)
        {
            return result.Error;
        }

        await CloseTableSessionIfCompleteAsync(order.TableSessionId, order.Id, DateTime.UtcNow, cancellationToken);
        await dbContext.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        if (result.PaymentChanged)
        {
            await orderRealtimeNotifier.OrderPaymentUpdatedAsync(order, cancellationToken);
        }

        if (result.StatusChanged)
        {
            await orderRealtimeNotifier.OrderUpdatedAsync(order, cancellationToken);
        }

        return Ok(new FrontCounterSettleOrderResponse
        {
            Order = AdminOrdersController.MapToAdminResponse(order)
        });
    }

    /// <summary>
    /// Moves an order that was going to be paid online onto the till, so cash can be taken for it.
    /// </summary>
    /// <remarks>
    /// <para>
    /// The gap this closes. A diner orders, chooses to pay online, and never finishes — the tab is
    /// closed, the phone is flat, they simply walk to the counter with a note in their hand. The
    /// order sits unpaid, the kitchen is stopped on purpose because the money is unresolved, and
    /// until now every screen a member of staff had offered exactly one thing to do about it:
    /// reject the order and key the whole thing in again. The till showed nothing owing, because
    /// nothing is owed <em>at the till</em> until the order says that is where it will be paid.
    /// </para>
    /// <para>
    /// The customer could already do this from their own phone; the endpoint behind it just would
    /// not answer to anybody else. So this is the same change, made by the person the customer is
    /// standing in front of — the rule that decides whether it is allowed is
    /// <see cref="OrderPaymentMethodPolicy"/>, unchanged and shared, which is what keeps the two
    /// doors from drifting apart.
    /// </para>
    /// <para>
    /// One direction only. Sending an order the other way, back to online, would hand the customer
    /// in front of you a payment link they have already given up on; that choice is theirs to make
    /// on their own screen, where they can act on it.
    /// </para>
    /// </remarks>
    [HttpPost("orders/{orderId:guid}/pay-at-counter")]
    public async Task<ActionResult<FrontCounterSettleOrderResponse>> SwitchOrderToCounterPayment(
        Guid orderId,
        [FromQuery] Guid? restaurantId,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(restaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        var order = await LoadTrackedOrderQuery(scope.RestaurantId!.Value)
            .FirstOrDefaultAsync(item => item.Id == orderId, cancellationToken);

        if (order is null)
        {
            return NotFound(new { message = "Order not found." });
        }

        // Refusals here are the ones that protect money — an order already paid, or one whose
        // checkout session is live and may be taking payment at this very second. The customer is
        // standing at the counter, so the message has to be something the cashier can say out loud.
        var refusal = OrderPaymentMethodPolicy.Refuse(order, PaymentMethod.PayAtCounter);
        if (refusal is not null)
        {
            return Conflict(new { message = refusal });
        }

        var previousMethod = order.PaymentMethod;
        var previousStatus = order.PaymentStatus;
        var now = DateTime.UtcNow;

        // Nothing to do, and nothing to write. Checked before the claim below rather than after it:
        // writing first and asking afterwards is how a paid order got reset to unpaid and charged a
        // second time. See the claim's WHERE clause.
        if (previousMethod == PaymentMethod.PayAtCounter)
        {
            return Ok(new FrontCounterSettleOrderResponse
            {
                Order = AdminOrdersController.MapToAdminResponse(order)
            });
        }

        // Claimed on the database row, not decided from the copy in memory.
        //
        // A till with a touchscreen gets double-tapped, and a busy counter has two of them. Each
        // request had read the order before any of them wrote, so each saw Online, each believed it
        // was the one making the change, and each recorded that it had: eight presses in a test
        // produced one switch and eight audit entries saying so. Nothing was mischarged — the
        // writes were identical and the payment path has its own guard — but "why is this order
        // suddenly cash?" is the question this record exists to answer, and answering it eight
        // times over reads as something having gone wrong when nothing had.
        //
        // So exactly one request may replace the method it read. The rest find zero rows, and say
        // so by staying quiet.
        //
        // The payment status is part of the claim, not just the method. A request that read this
        // order as unpaid, waited behind a busy counter, and then wrote `PaymentStatus = Unpaid`
        // unconditionally would erase a payment taken in the meantime — and the till, seeing an
        // unpaid order again, would take the money a second time. A soak test did exactly that:
        // one switch recorded, two identical charges eight hundred milliseconds apart.
        var claimed = dbContext.Database.IsRelational()
            ? await dbContext.Orders
                .Where(item => item.Id == order.Id
                    && item.PaymentMethod == previousMethod
                    && item.PaymentStatus == previousStatus)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(item => item.PaymentMethod, PaymentMethod.PayAtCounter)
                        .SetProperty(item => item.PaymentStatus, PaymentStatus.Unpaid)
                        .SetProperty(item => item.UpdatedAt, now),
                    cancellationToken)
            : 1;

        // Whoever lost still answers with the order as it now stands: pressing twice is one
        // intention, not an error to interpret at a counter with somebody waiting.
        if (claimed == 0 || !OrderPaymentMethodPolicy.Apply(order, PaymentMethod.PayAtCounter, now))
        {
            await dbContext.Entry(order).ReloadAsync(cancellationToken);
            return Ok(new FrontCounterSettleOrderResponse
            {
                Order = AdminOrdersController.MapToAdminResponse(order)
            });
        }

        // The claim above already wrote those three columns, so the tracker is told they are no
        // longer pending — by moving the original values up to the new ones, not by clearing
        // IsModified. Clearing it reverts the property to its original value, which quietly put
        // Online back on the order in memory and left the kitchen waiting on a payment that was no
        // longer coming. The tests caught it; the flag reads like a no-op and is not one.
        if (dbContext.Database.IsRelational())
        {
            var entry = dbContext.Entry(order);
            foreach (var property in new[]
                     {
                         entry.Property(item => item.PaymentMethod).Metadata.Name,
                         entry.Property(item => item.PaymentStatus).Metadata.Name,
                         entry.Property(item => item.UpdatedAt).Metadata.Name,
                     })
            {
                var tracked = entry.Property(property);
                tracked.OriginalValue = tracked.CurrentValue;
            }
        }

        // Nothing was holding the kitchen back except the money, so it can start now.
        await orderAutoAcceptanceService.TryAcceptAsync(order, cancellationToken);

        // Audited, unlike the customer's own version of this: here there is a member of staff who
        // decided it, and "why is this order suddenly cash" is a question the day's takings will
        // eventually ask.
        reportLogWriter.AddAudit(
            "Order.SwitchedToCounterPayment",
            "Order",
            order.Id.ToString(),
            order.RestaurantId,
            $"{order.OrderNumber} will be paid at the counter instead of online.",
            before: new { paymentMethod = previousMethod.ToString() },
            after: new { paymentMethod = order.PaymentMethod.ToString() });

        await dbContext.SaveChangesAsync(cancellationToken);
        await orderRealtimeNotifier.OrderPaymentUpdatedAsync(order, cancellationToken);

        return Ok(new FrontCounterSettleOrderResponse
        {
            Order = AdminOrdersController.MapToAdminResponse(order)
        });
    }

    [HttpPost("orders/{orderId:guid}/record-payment")]
    public async Task<ActionResult<FrontCounterRecordPaymentResponse>> RecordOrderPayment(
        Guid orderId,
        FrontCounterRecordPaymentRequest request,
        [FromQuery] Guid? restaurantId,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(restaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        await using var transaction = await dbContext.Database.BeginTransactionAsync(cancellationToken);

        // Serialise against any other till ringing up this order before reading it. This was a plain
        // read-check-write: two staff pressing at the same moment both read an unpaid order, both
        // passed the "payment is due" check, and both recorded one — the same customer charged twice
        // with nothing on either screen to show it. The table settlement next door had exactly this
        // hole; this endpoint has it for a single order.
        await dbContext.OrderForPayment(orderId).AsNoTracking().ToListAsync(cancellationToken);

        var order = await LoadTrackedOrderQuery(scope.RestaurantId!.Value)
            .FirstOrDefaultAsync(item => item.Id == orderId, cancellationToken);

        if (order is null)
        {
            return NotFound(new { message = "Order not found." });
        }

        if (order.Payments.Any(p => p.ReservationStatus == PaymentReservationStatus.Held))
            return Conflict(new { message = "A split payment is in progress." });
        if (!FrontCounterOrderPolicy.CanRecordCounterPayment(
                order.Status,
                order.PaymentMethod,
                order.PaymentStatus))
        {
            return Conflict(new
            {
                message = order.PaymentStatus == PaymentStatus.Refunded
                    ? "Fully refunded orders cannot be charged again."
                    : "This order does not have an outstanding counter payment."
            });
        }

        var balance = OrderPaymentBalanceService.Calculate(order);
        if (request.ExpectedRevision is long revision && revision != balance.Revision)
            return Conflict(new { message = "The bill changed. Refresh and try again." });
        var amount = request.AmountCents ?? balance.RemainingCents;
        if (amount <= 0) return BadRequest(new { message = "Amount must be positive." });
        if (amount > balance.AvailableCents)
            return Conflict(new { message = "Amount exceeds the available balance." });
        if (request.AmountReceivedCents.HasValue && request.AmountReceived.HasValue &&
            request.AmountReceivedCents / 100m != request.AmountReceived)
            return BadRequest(new { message = "Cash amounts disagree." });
        var tender = ValidateTender(request.Tender, request.AmountReceivedCents / 100m ?? request.AmountReceived, amount / 100m);
        if (tender.Error is not null)
        {
            return tender.Error;
        }

        var now = DateTime.UtcNow;
        await RecordCounterPaymentAsync(
            order,
            now,
            amount,
            tender.Provider!,
            tender.AmountReceived,
            tender.ChangeDue, cancellationToken);
        await dbContext.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        await orderRealtimeNotifier.OrderPaymentUpdatedAsync(order, cancellationToken);

        return Ok(new FrontCounterRecordPaymentResponse
        {
            Order = AdminOrdersController.MapToAdminResponse(order),
            AmountReceived = tender.AmountReceived,
            ChangeDue = tender.ChangeDue
        });
    }

    [HttpPost("orders/{orderId:guid}/complete")]
    public async Task<ActionResult<FrontCounterSettleOrderResponse>> CompleteOrder(
        Guid orderId,
        [FromQuery] Guid? restaurantId,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(restaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        var order = await LoadTrackedOrderQuery(scope.RestaurantId!.Value)
            .FirstOrDefaultAsync(item => item.Id == orderId, cancellationToken);

        if (order is null)
        {
            return NotFound(new { message = "Order not found." });
        }

        if (!FrontCounterOrderPolicy.CanComplete(
                order.Status,
                order.PaymentMethod,
                order.PaymentStatus))
        {
            return Conflict(new
            {
                message = order.Status != OrderStatus.Ready
                    ? "Only orders marked Ready can be completed at the front counter."
                    : "Payment must be settled before pickup can be completed."
            });
        }

        CompleteReadyOrder(order, DateTime.UtcNow);
        await CloseTableSessionIfCompleteAsync(order.TableSessionId, order.Id, DateTime.UtcNow, cancellationToken);
        await dbContext.SaveChangesAsync(cancellationToken);
        await orderRealtimeNotifier.OrderUpdatedAsync(order, cancellationToken);

        return Ok(new FrontCounterSettleOrderResponse
        {
            Order = AdminOrdersController.MapToAdminResponse(order)
        });
    }

    [HttpPost("table-sessions/{sessionId:guid}/settle-complete")]
    public async Task<ActionResult<FrontCounterSettleTableSessionResponse>> SettleCompleteTableSession(
        Guid sessionId,
        FrontCounterSettleTableSessionRequest request,
        [FromQuery] Guid? restaurantId,
        CancellationToken cancellationToken)
    {
        var scope = await ResolveRestaurantIdAsync(restaurantId, cancellationToken);
        if (scope.Error is not null)
        {
            return scope.Error;
        }

        await using var transaction = await dbContext.Database.BeginTransactionAsync(cancellationToken);

        // Serialise against any other till settling this table before reading anything. A table bill
        // is several orders charged in one call, and without this lock two staff pressing settle at
        // the same moment each read an open session, each took payment for every order on it, and both
        // succeeded: an A$60 table charged A$120, with nothing on either screen to show it. The
        // transaction alone did not prevent that — both transactions were reading committed data that
        // was true when they read it.
        _ = await dbContext.TableSessions
            .FromSql($"SELECT * FROM \"TableSessions\" WHERE \"Id\" = {sessionId} FOR UPDATE")
            .AsNoTracking()
            .ToListAsync(cancellationToken);

        // The session lock alone stops two settlements of the same table, but not a single-order
        // record-payment running against one of the table's orders: that endpoint locks the order
        // row, not the session, and a plain read here would not block on it — so a table order could
        // be charged once by the till settling the table and again by the till ringing up that one
        // order (AUDIT-03). Lock every order on the session too, in a fixed id order, before reading
        // their payment state. record-payment holds a single order and needs nothing further, so a
        // settlement that waits on it cannot deadlock; two settlements of the same table serialise on
        // the session lock they both take first.
        _ = await dbContext.Orders
            .FromSql($"SELECT * FROM \"Orders\" WHERE \"TableSessionId\" = {sessionId} ORDER BY \"Id\" FOR UPDATE")
            .AsNoTracking()
            .ToListAsync(cancellationToken);

        // Read after the locks are granted, so this sees whatever the other till committed.
        var session = await LoadOpenTableSessions(scope.RestaurantId!.Value)
            .FirstOrDefaultAsync(item => item.Id == sessionId, cancellationToken);

        if (session is null)
        {
            return NotFound(new { message = "Table session not found." });
        }

        var changedOrders = new List<(Order Order, bool PaymentChanged, bool StatusChanged)>();
        var activeOrders = session.Orders
            .Where(TableSessionService.IsActiveOrder)
            .OrderBy(order => order.CreatedAt)
            .ThenBy(order => order.Id)
            .ToList();

        if (activeOrders.Count == 0)
        {
            return Conflict(new { message = "This table has no active orders to settle." });
        }

        if (activeOrders.Any(order => order.Status != OrderStatus.Ready))
        {
            return Conflict(new
            {
                message = "Every active table order must be marked Ready before the table can be completed."
            });
        }

        var amountDue = activeOrders.Sum(order =>
            FrontCounterOrderPolicy.AmountDue(
                OrderPaymentBalanceService.Calculate(order).RemainingCents / 100m,
                order.PaymentMethod,
                order.PaymentStatus));
        var hasPaymentHold = activeOrders.Any(order =>
            order.Payments.Any(p => p.ReservationStatus == PaymentReservationStatus.Held) ||
            !OrderPaymentEligibility.IsSettledForFulfillment(order.PaymentStatus)
            && !OrderPaymentEligibility.IsCounterPaymentDue(order.PaymentMethod, order.PaymentStatus));
        if (hasPaymentHold)
        {
            return Conflict(new
            {
                message = "One or more table orders have an online payment issue or were fully refunded."
            });
        }

        var tender = ValidateTender(request.Tender, request.AmountReceived, amountDue);
        if (tender.Error is not null)
        {
            return tender.Error;
        }

        foreach (var order in activeOrders)
        {
            var result = await SettleAndCompleteOrderAsync(order, cancellationToken, DateTime.UtcNow, tender.Provider!);
            if (result.Error is not null)
            {
                return result.Error;
            }

            changedOrders.Add((order, result.PaymentChanged, result.StatusChanged));
        }

        if (session.Status == TableSessionStatus.Open &&
            session.Orders.All(order => !TableSessionService.IsActiveOrder(order)))
        {
            var now = DateTime.UtcNow;
            session.Status = TableSessionStatus.Closed;
            session.ClosedAt = now;
            session.UpdatedAt = now;
        }

        await dbContext.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        foreach (var changedOrder in changedOrders)
        {
            if (changedOrder.PaymentChanged)
            {
                await orderRealtimeNotifier.OrderPaymentUpdatedAsync(changedOrder.Order, cancellationToken);
            }

            if (changedOrder.StatusChanged)
            {
                await orderRealtimeNotifier.OrderUpdatedAsync(changedOrder.Order, cancellationToken);
            }
        }

        return Ok(new FrontCounterSettleTableSessionResponse
        {
            TableSession = MapTableSessionDetail(session),
            AmountReceived = tender.AmountReceived,
            ChangeDue = tender.ChangeDue
        });
    }

    private IQueryable<TableSession> LoadOpenTableSessions(Guid restaurantId) =>
        dbContext.TableSessions
            .Include(session => session.Restaurant)
            .Include(session => session.Table)
            .Include(session => session.Orders)
                .ThenInclude(order => order.OrderItems)
                    .ThenInclude(item => item.SelectedOptions)
            .Include(session => session.Orders)
                .ThenInclude(order => order.Payments)
                    .ThenInclude(payment => payment.Refunds)
            .Include(session => session.Orders)
                .ThenInclude(order => order.Customer)
            .Include(session => session.Orders)
                .ThenInclude(order => order.Restaurant)
            .Include(session => session.Orders)
                .ThenInclude(order => order.Table)
            .Where(session =>
                session.RestaurantId == restaurantId &&
                session.Status == TableSessionStatus.Open);

    private IQueryable<Order> LoadTrackedOrderQuery(Guid restaurantId) =>
        dbContext.Orders
            .Include(order => order.OrderItems)
                .ThenInclude(item => item.SelectedOptions)
            .Include(order => order.Payments)
                .ThenInclude(payment => payment.Refunds)
            .Include(order => order.Customer)
            .Include(order => order.Restaurant)
            .Include(order => order.Table)
            .Where(order => order.RestaurantId == restaurantId);

    private IQueryable<Order> LoadTableOrderQuery(Guid restaurantId, Guid tableId) =>
        dbContext.Orders
            .Include(order => order.OrderItems)
                .ThenInclude(item => item.SelectedOptions)
            .Include(order => order.Payments)
                .ThenInclude(payment => payment.Refunds)
            .Include(order => order.Customer)
            .Include(order => order.Restaurant)
            .Include(order => order.Table)
            .Where(order =>
                order.RestaurantId == restaurantId &&
                order.TableId == tableId);

    private async Task<(bool PaymentChanged, bool StatusChanged, ActionResult? Error)> SettleAndCompleteOrderAsync(
        Order order, CancellationToken cancellationToken,
        DateTime now,
        string counterProvider = PaymentProviders.Counter)
    {
        if (order.Status != OrderStatus.Ready)
        {
            return (false, false, Conflict(new
            {
                message = "Only orders marked Ready can be completed at the front counter."
            }));
        }

        var paymentChanged = false;
        if (OrderPaymentEligibility.IsCounterPaymentDue(order.PaymentMethod, order.PaymentStatus))
        {
            var due = OrderPaymentBalanceService.Calculate(order).RemainingCents;
            if (due <= 0 || order.Payments.Any(p => p.ReservationStatus == PaymentReservationStatus.Held))
                return (false, false, Conflict(new { message = "Refresh the bill before settling." }));
            await RecordCounterPaymentAsync(order, now, due, counterProvider, due / 100m, 0m, cancellationToken);
            paymentChanged = true;
        }
        else if (!OrderPaymentEligibility.IsSettledForFulfillment(order.PaymentStatus))
        {
            return (false, false, Conflict(new
            {
                message = order.PaymentStatus == PaymentStatus.Refunded
                    ? "Fully refunded orders cannot be completed."
                    : "Online payment must be settled before the front counter can complete this order.",
                paymentStatus = order.PaymentStatus.ToString(),
                paymentMethod = order.PaymentMethod.ToString()
            }));
        }

        CompleteReadyOrder(order, now);
        return (paymentChanged, true, null);
    }

    private async Task RecordCounterPaymentAsync(
        Order order,
        DateTime now,
        long amountCents,
        string provider,
        decimal amountReceived,
        decimal changeDue, CancellationToken cancellationToken)
    {
        var previousPaymentStatus = order.PaymentStatus;
        var wasFullyPaid = OrderPaymentBalanceService.Calculate(order).IsFullyPaid;
        order.UpdatedAt = now;
        var counterPayment = new Payment
        {
            Id = Guid.NewGuid(),
            OrderId = order.Id,
            Order = order,
            Provider = provider,
            AmountCents = amountCents,
            Currency = string.IsNullOrWhiteSpace(order.Restaurant?.Currency)
                ? "aud"
                : order.Restaurant.Currency.ToLowerInvariant(),
            Status = PaymentStatus.Paid,
            CreatedAt = now,
            UpdatedAt = now,
            PaidAt = now,
            RecordedByUserId = User.FindFirstValue(ClaimTypes.NameIdentifier),
            // Persisted rather than left in audit JSON so cash movements stay reconcilable.
            TenderType = provider switch
            {
                PaymentProviders.CounterCash => "Cash",
                PaymentProviders.CounterCard => "Card",
                _ => null
            },
            AmountReceivedCents = provider == PaymentProviders.CounterCash
                ? PricingCalculator.ToMinorCurrencyUnits(amountReceived)
                : null,
            ChangeDueCents = provider == PaymentProviders.CounterCash
                ? PricingCalculator.ToMinorCurrencyUnits(changeDue)
                : null
        };
        dbContext.Payments.Add(counterPayment);
        await OrderPaymentBalanceService.RefreshAsync(dbContext, order, counterPayment, cancellationToken);
        if (!wasFullyPaid && OrderPaymentBalanceService.Calculate(order).IsFullyPaid)
            await orderAutoAcceptanceService.TryAcceptAsync(order, cancellationToken);

        var paymentMetadata = new
        {
            paymentId = counterPayment.Id,
            counterPayment.AmountCents,
            counterPayment.Currency,
            provider,
            amountReceived,
            changeDue
        };
        reportLogWriter.AddAudit(
            "Payment.CounterRecorded",
            "Order",
            order.Id.ToString(),
            order.RestaurantId,
            $"Counter payment recorded for {order.OrderNumber}.",
            before: new
            {
                paymentStatus = previousPaymentStatus.ToString()
            },
            after: new
            {
                paymentStatus = order.PaymentStatus.ToString(),
                paymentMetadata
            });
        reportLogWriter.AddOrderEvent(
            order,
            "payment.counter_recorded",
            $"Counter payment recorded for {order.OrderNumber}.",
            paymentMetadata);
        reportLogWriter.AddPaymentEvent(
            order,
            counterPayment,
            null,
            "counter.recorded",
            null,
            counterPayment.Status.ToString(),
            "Counter payment recorded.",
            paymentMetadata,
            provider);
    }

    private void CompleteReadyOrder(Order order, DateTime now)
    {
        var previousStatus = order.Status;
        order.Status = OrderStatus.Completed;
        order.UpdatedAt = now;
        dbContext.OrderStatusHistories.Add(new OrderStatusHistory
        {
            Id = Guid.NewGuid(),
            OrderId = order.Id,
            PreviousStatus = previousStatus,
            NewStatus = OrderStatus.Completed,
            Action = OrderTransitionAction.Complete.ToString(),
            ChangedByUserId = User.FindFirstValue(ClaimTypes.NameIdentifier),
            CreatedAt = now
        });
        reportLogWriter.AddAudit(
            "Order.StatusChanged",
            "Order",
            order.Id.ToString(),
            order.RestaurantId,
            $"{order.OrderNumber}: {previousStatus} -> {OrderStatus.Completed}.",
            before: new
            {
                status = previousStatus.ToString()
            },
            after: new
            {
                status = OrderStatus.Completed.ToString(),
                action = OrderTransitionAction.Complete.ToString()
            });
        reportLogWriter.AddOrderEvent(
            order,
            "order.status_changed",
            $"{order.OrderNumber}: {previousStatus} -> {OrderStatus.Completed}.",
            new
            {
                previousStatus = previousStatus.ToString(),
                nextStatus = OrderStatus.Completed.ToString(),
                action = OrderTransitionAction.Complete.ToString()
            });
    }

    private (string? Provider, decimal AmountReceived, decimal ChangeDue, ActionResult? Error) ValidateTender(
        string? tender,
        decimal? amountReceived,
        decimal amountDue)
    {
        if (amountDue <= 0)
        {
            return (PaymentProviders.Counter, 0m, 0m, null);
        }

        var normalizedTender = tender?.Trim();
        if (string.Equals(normalizedTender, "Cash", StringComparison.OrdinalIgnoreCase))
        {
            if (!amountReceived.HasValue || amountReceived.Value < amountDue)
            {
                return (null, 0m, 0m, BadRequest(new
                {
                    message = $"Cash received must be at least {amountDue:0.00}."
                }));
            }

            // The upper bound matters as much as the lower one: the change is what the cashier
            // counts out of the drawer, so a keyed digit too many leaves as cash.
            if (!CounterCashTenderPolicy.IsAcceptableTender(amountReceived.Value, amountDue))
            {
                var maximumChange = CounterCashTenderPolicy.MaximumChangeFor(amountDue);
                return (null, 0m, 0m, BadRequest(new
                {
                    message = $"Cash received of {amountReceived.Value:0.00} would give back "
                        + $"{amountReceived.Value - amountDue:0.00} in change. Check the amount — "
                        + $"this order can give back at most {maximumChange:0.00}.",
                    amountDue,
                    maximumChangeDue = maximumChange
                }));
            }

            return (PaymentProviders.CounterCash, amountReceived.Value, amountReceived.Value - amountDue, null);
        }

        if (string.Equals(normalizedTender, "Card", StringComparison.OrdinalIgnoreCase))
        {
            return (PaymentProviders.CounterCard, amountDue, 0m, null);
        }

        return (null, 0m, 0m, BadRequest(new
        {
            message = "Tender must be Cash or Card."
        }));
    }

    private async Task CloseTableSessionIfCompleteAsync(
        Guid? sessionId,
        Guid completedOrderId,
        DateTime now,
        CancellationToken cancellationToken)
    {
        if (!sessionId.HasValue)
        {
            return;
        }

        var hasActiveOrders = await dbContext.Orders
            .AnyAsync(
                order =>
                    order.TableSessionId == sessionId.Value &&
                    order.Id != completedOrderId &&
                    ActiveOrderStatuses.Contains(order.Status),
                cancellationToken);

        if (hasActiveOrders)
        {
            return;
        }

        var session = await dbContext.TableSessions
            .FirstOrDefaultAsync(
                item => item.Id == sessionId.Value && item.Status == TableSessionStatus.Open,
                cancellationToken);

        if (session is null)
        {
            return;
        }

        session.Status = TableSessionStatus.Closed;
        session.ClosedAt = now;
        session.UpdatedAt = now;
    }

    private static FrontCounterTableSessionSummaryResponse MapTableSessionSummary(TableSession session)
    {
        var activeOrders = session.Orders
            .Where(TableSessionService.IsActiveOrder)
            .OrderBy(order => order.CreatedAt)
            .ThenBy(order => order.Id)
            .ToList();
        var itemCount = activeOrders
            .SelectMany(order => order.OrderItems)
            .Sum(item => item.Quantity);

        return new FrontCounterTableSessionSummaryResponse
        {
            Id = session.Id,
            RestaurantId = session.RestaurantId,
            RestaurantName = session.Restaurant?.Name ?? string.Empty,
            TableId = session.TableId,
            TableNumber = session.Table?.TableNumber ?? string.Empty,
            Status = session.Status.ToString(),
            OpenedAt = session.OpenedAt,
            ClosedAt = session.ClosedAt,
            Currency = string.IsNullOrWhiteSpace(session.Restaurant?.Currency) ? "AUD" : session.Restaurant.Currency,
            ActiveOrderCount = activeOrders.Count,
            ItemCount = itemCount,
            TotalAmount = activeOrders.Sum(order => order.TotalAmount),
            AmountDue = activeOrders
                .Sum(order => FrontCounterOrderPolicy.AmountDue(
                    OrderPaymentBalanceService.Calculate(order).RemainingCents / 100m,
                    order.PaymentMethod,
                    order.PaymentStatus)),
            LatestOrderStatus = activeOrders
                .OrderByDescending(order => order.UpdatedAt ?? order.CreatedAt)
                .ThenByDescending(order => order.Id)
                .FirstOrDefault()
                ?.Status
                .ToString() ?? string.Empty
        };
    }

    private static FrontCounterTableSummaryResponse MapTableSummary(
        RestaurantTable table,
        DineFlow.Infrastructure.Restaurant.Restaurant restaurant,
        TableSession? session,
        int historyOrderCount)
    {
        var activeOrders = session?.Orders
            .Where(TableSessionService.IsActiveOrder)
            .OrderBy(order => order.CreatedAt)
            .ThenBy(order => order.Id)
            .ToList() ?? [];
        var itemCount = activeOrders
            .SelectMany(order => order.OrderItems)
            .Sum(item => item.Quantity);

        return new FrontCounterTableSummaryResponse
        {
            RestaurantId = restaurant.Id,
            RestaurantName = restaurant.Name,
            RestaurantLegalBusinessName = restaurant.LegalBusinessName,
            RestaurantAbn = restaurant.Abn,
            RestaurantGstRegistered = restaurant.GstRegistered,
            RestaurantPricesIncludeGst = restaurant.PricesIncludeGst,
            RestaurantAddress = restaurant.Address,
            RestaurantPhone = restaurant.Phone,
            RestaurantRefundContactEmail = restaurant.RefundContactEmail,
            RestaurantCustomerSurchargeNotice = restaurant.CustomerSurchargeNotice,
            TableId = table.Id,
            TableNumber = table.TableNumber,
            Capacity = table.Capacity,
            IsActive = table.IsActive,
            ActiveSessionId = session?.Id,
            OpenedAt = session?.OpenedAt,
            Currency = string.IsNullOrWhiteSpace(restaurant.Currency) ? "AUD" : restaurant.Currency,
            ActiveOrderCount = activeOrders.Count,
            HistoryOrderCount = historyOrderCount,
            ItemCount = itemCount,
            TotalAmount = activeOrders.Sum(order => order.TotalAmount),
            AmountDue = activeOrders
                .Sum(order => FrontCounterOrderPolicy.AmountDue(
                    OrderPaymentBalanceService.Calculate(order).RemainingCents / 100m,
                    order.PaymentMethod,
                    order.PaymentStatus)),
            LatestOrderStatus = activeOrders
                .OrderByDescending(order => order.UpdatedAt ?? order.CreatedAt)
                .ThenByDescending(order => order.Id)
                .FirstOrDefault()
                ?.Status
                .ToString() ?? string.Empty,
            MergedItems = CreateMergedItems(activeOrders),
            ActiveOrders = activeOrders.Select(AdminOrdersController.MapToAdminResponse).ToList()
        };
    }

    private static FrontCounterTableDetailResponse MapTableDetail(
        RestaurantTable table,
        DineFlow.Infrastructure.Restaurant.Restaurant restaurant,
        TableSession? session,
        IReadOnlyList<Order> historyOrders)
    {
        var summary = MapTableSummary(table, restaurant, session, historyOrders.Count);

        return new FrontCounterTableDetailResponse
        {
            RestaurantId = summary.RestaurantId,
            RestaurantName = summary.RestaurantName,
            RestaurantLegalBusinessName = summary.RestaurantLegalBusinessName,
            RestaurantAbn = summary.RestaurantAbn,
            RestaurantGstRegistered = summary.RestaurantGstRegistered,
            RestaurantPricesIncludeGst = summary.RestaurantPricesIncludeGst,
            RestaurantAddress = summary.RestaurantAddress,
            RestaurantPhone = summary.RestaurantPhone,
            RestaurantRefundContactEmail = summary.RestaurantRefundContactEmail,
            RestaurantCustomerSurchargeNotice = summary.RestaurantCustomerSurchargeNotice,
            TableId = summary.TableId,
            TableNumber = summary.TableNumber,
            Capacity = summary.Capacity,
            IsActive = summary.IsActive,
            ActiveSessionId = summary.ActiveSessionId,
            OpenedAt = summary.OpenedAt,
            Currency = summary.Currency,
            ActiveOrderCount = summary.ActiveOrderCount,
            HistoryOrderCount = summary.HistoryOrderCount,
            ItemCount = summary.ItemCount,
            TotalAmount = summary.TotalAmount,
            AmountDue = summary.AmountDue,
            LatestOrderStatus = summary.LatestOrderStatus,
            MergedItems = summary.MergedItems,
            ActiveOrders = summary.ActiveOrders,
            ActiveSession = session is null ? null : MapTableSessionDetail(session),
            HistoryOrders = historyOrders.Select(AdminOrdersController.MapToAdminResponse).ToList()
        };
    }

    private static FrontCounterTableSessionDetailResponse MapTableSessionDetail(TableSession session)
    {
        var summary = MapTableSessionSummary(session);
        var activeOrders = session.Orders
            .Where(TableSessionService.IsActiveOrder)
            .OrderBy(order => order.CreatedAt)
            .ThenBy(order => order.Id)
            .ToList();

        return new FrontCounterTableSessionDetailResponse
        {
            Id = summary.Id,
            RestaurantId = summary.RestaurantId,
            RestaurantName = summary.RestaurantName,
            TableId = summary.TableId,
            TableNumber = summary.TableNumber,
            Status = summary.Status,
            OpenedAt = summary.OpenedAt,
            ClosedAt = summary.ClosedAt,
            Currency = summary.Currency,
            ActiveOrderCount = summary.ActiveOrderCount,
            ItemCount = summary.ItemCount,
            TotalAmount = summary.TotalAmount,
            AmountDue = summary.AmountDue,
            LatestOrderStatus = summary.LatestOrderStatus,
            MergedItems = CreateMergedItems(activeOrders),
            Orders = activeOrders.Select(AdminOrdersController.MapToAdminResponse).ToList()
        };
    }

    private static List<FrontCounterMergedItemResponse> CreateMergedItems(IReadOnlyList<Order> orders)
    {
        return orders
            .SelectMany(order => order.OrderItems)
            .GroupBy(item => new
            {
                Name = item.MenuItemNameSnapshot,
                item.UnitPrice,
                Note = item.ItemInstructions ?? string.Empty,
                Options = CreateOptionsKey(item)
            })
            .OrderBy(group => group.Min(item => item.CreatedAt))
            .Select(group =>
            {
                var first = group.First();
                return new FrontCounterMergedItemResponse
                {
                    ItemName = first.MenuItemNameSnapshot,
                    Quantity = group.Sum(item => item.Quantity),
                    BasePriceSnapshot = first.BasePriceSnapshot,
                    UnitPrice = first.UnitPrice,
                    TotalPrice = group.Sum(item => PricingCalculator.CalculateLineTotal(item.Quantity, item.UnitPrice)),
                    Note = string.IsNullOrWhiteSpace(first.ItemInstructions) ? null : first.ItemInstructions,
                    SelectedOptions = first.SelectedOptions
                        .OrderBy(option => option.GroupNameSnapshot)
                        .ThenBy(option => option.OptionNameSnapshot)
                        .ThenBy(option => option.Id)
                        .Select(option => new AdminOrderItemOptionResponse
                        {
                            Id = option.Id,
                            MenuItemOptionId = option.MenuItemOptionId,
                            GroupNameSnapshot = option.GroupNameSnapshot,
                            OptionNameSnapshot = option.OptionNameSnapshot,
                            AllergensSnapshot = option.AllergensSnapshot,
                            MayContainAllergensSnapshot = option.MayContainAllergensSnapshot,
                            CrossContactStatementSnapshot = option.CrossContactStatementSnapshot,
                            PriceAdjustmentSnapshot = option.PriceAdjustmentSnapshot,
                            AdjustmentTypeSnapshot = (int?)option.AdjustmentTypeSnapshot,
                            Quantity = option.Quantity
                        })
                        .ToList(),
                    OrderItemIds = group.Select(item => item.Id).ToList()
                };
            })
            .ToList();
    }

    private static string CreateOptionsKey(OrderItem item) =>
        string.Join(
            "|",
            item.SelectedOptions
                .OrderBy(option => option.GroupNameSnapshot)
                .ThenBy(option => option.OptionNameSnapshot)
                .ThenBy(option => option.PriceAdjustmentSnapshot)
                .ThenBy(option => option.Quantity)
                .Select(option =>
                    $"{option.GroupNameSnapshot}:{option.OptionNameSnapshot}:{option.PriceAdjustmentSnapshot}:{option.Quantity}"));

    private static IQueryable<Order> ApplyOrderSearch(IQueryable<Order> query, string? search)
    {
        var normalized = search?.Trim();
        if (string.IsNullOrWhiteSpace(normalized))
        {
            return query;
        }

        var pattern = SearchPattern.Contains(normalized);
        var pickupSearch = normalized.TrimStart('#');
        var hasPickupNumber = int.TryParse(pickupSearch, out var pickupNumber);

        return query.Where(order =>
            EF.Functions.ILike(order.OrderNumber, pattern, SearchPattern.EscapeCharacter) ||
            (order.Table != null && EF.Functions.ILike(order.Table.TableNumber, pattern, SearchPattern.EscapeCharacter)) ||
            (order.Customer != null &&
                ((order.Customer.FullName != null && EF.Functions.ILike(order.Customer.FullName, pattern, SearchPattern.EscapeCharacter)) ||
                 (order.Customer.Email != null && EF.Functions.ILike(order.Customer.Email, pattern, SearchPattern.EscapeCharacter)))) ||
            order.OrderItems.Any(item => EF.Functions.ILike(item.MenuItemNameSnapshot, pattern, SearchPattern.EscapeCharacter)) ||
            (hasPickupNumber && order.PickupNumber == pickupNumber));
    }

    private static bool MatchesSessionSearch(
        FrontCounterTableSessionSummaryResponse session,
        string? search)
    {
        var normalized = search?.Trim();
        if (string.IsNullOrWhiteSpace(normalized))
        {
            return true;
        }

        return session.TableNumber.Contains(normalized, StringComparison.OrdinalIgnoreCase) ||
            session.RestaurantName.Contains(normalized, StringComparison.OrdinalIgnoreCase) ||
            session.LatestOrderStatus.Contains(normalized, StringComparison.OrdinalIgnoreCase);
    }

    private static bool MatchesTableSearch(
        FrontCounterTableSummaryResponse table,
        string? search)
    {
        var normalized = search?.Trim();
        if (string.IsNullOrWhiteSpace(normalized))
        {
            return true;
        }

        return table.TableNumber.Contains(normalized, StringComparison.OrdinalIgnoreCase) ||
            table.RestaurantName.Contains(normalized, StringComparison.OrdinalIgnoreCase) ||
            table.LatestOrderStatus.Contains(normalized, StringComparison.OrdinalIgnoreCase) ||
            table.MergedItems.Any(item => item.ItemName.Contains(normalized, StringComparison.OrdinalIgnoreCase)) ||
            table.ActiveOrders.Any(order =>
                order.OrderNumber.Contains(normalized, StringComparison.OrdinalIgnoreCase) ||
                order.PickupCode.Contains(normalized, StringComparison.OrdinalIgnoreCase));
    }

    private async Task<(Guid? RestaurantId, ActionResult? Error)> ResolveRestaurantIdAsync(
        Guid? requestedRestaurantId,
        CancellationToken cancellationToken)
    {
        if (User.IsInRole(ApplicationRoles.PlatformOwner))
        {
            if (!requestedRestaurantId.HasValue)
            {
                return (null, BadRequest(new { message = "restaurantId is required for PlatformOwner front counter access." }));
            }

            var exists = await dbContext.Restaurants
                .AsNoTracking()
                .AnyAsync(
                    restaurant => restaurant.Id == requestedRestaurantId.Value && restaurant.IsActive,
                    cancellationToken);

            return exists
                ? (requestedRestaurantId.Value, null)
                : (null, NotFound(new { message = "Restaurant not found." }));
        }

        var userId = User.FindFirstValue(ClaimTypes.NameIdentifier);
        var user = string.IsNullOrWhiteSpace(userId)
            ? null
            : await userManager.FindByIdAsync(userId);

        if (user?.RestaurantId is null)
        {
            return (null, StatusCode(StatusCodes.Status403Forbidden, new
            {
                message = "Current user is not assigned to a restaurant."
            }));
        }

        if (requestedRestaurantId.HasValue && requestedRestaurantId.Value != user.RestaurantId.Value)
        {
            return (null, Forbid());
        }

        return (user.RestaurantId.Value, null);
    }
}
