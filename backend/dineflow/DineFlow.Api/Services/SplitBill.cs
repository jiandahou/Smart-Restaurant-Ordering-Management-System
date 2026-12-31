using DineFlow.Api.Contracts.Payments;
using DineFlow.Infrastructure.Menu;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;

namespace DineFlow.Api.Services;

internal sealed class BillError(string code, string message, int status = 409) : Exception(message)
{
    public string Code => code;
    public int Status => status;
    public static BillError Invalid() => new("INVALID_SELECTION", "Check the split mode, amount and selection.", 400);
}

internal sealed class SplitBill(Order order, Guid participant, bool submitter, OrderPaymentPlan? plan,
    List<PaymentSplitAllocation> allocations, string? provider)
{
    public static IQueryable<Order> OpenTableOrders(IQueryable<Order> orders, Guid restaurantId) =>
        orders.Where(o => o.RestaurantId == restaurantId && o.OrderType == OrderType.DineIn &&
            o.Status != OrderStatus.Cancelled && o.Status != OrderStatus.Rejected && o.Status != OrderStatus.Completed &&
            o.PaymentStatus != PaymentStatus.Paid && o.PaymentStatus != PaymentStatus.Refunded &&
            o.PaymentStatus != PaymentStatus.NotRequired);

    public Order Order => order;
    public Guid Participant => participant;
    public OrderPaymentPlan? Plan { get; set; } = plan;
    public string? Provider => provider;
    public string Currency => Plan?.Currency ?? order.Restaurant!.Currency.ToUpperInvariant();
    public OrderPaymentBalance Balance => OrderPaymentBalanceService.Calculate(order);
    public PaymentStatus Status => OrderPaymentBalanceService.Status(order, Balance);
    public bool Locked => order.Payments.Any(p => p.SplitMode != null || OrderPaymentBalanceService.Captured(p));
    private bool Busy => order.Payments.Any(p => p.ReservationStatus == PaymentReservationStatus.Held ||
        p.Status == PaymentStatus.Pending || StripeCheckoutSessionExpiry.IsStillChargeable(p) &&
        p.ReservationStatus != PaymentReservationStatus.Released);
    private bool Open => order.OrderItems.Count > 0 && provider != null && Plan?.ClosedAt == null && Balance.AvailableCents > 0 &&
        OnlineCheckoutEligibility.IsPayableOnline(order.Status, Status, order.PaymentMethod) &&
        order.Restaurant!.Currency.Equals(Currency, StringComparison.OrdinalIgnoreCase);
    public bool CanStart => Plan != null && !Busy && Open;
    public void CheckRevision(long? revision)
    {
        if (revision == null) throw BillError.Invalid();
        if (revision != order.PaymentRevision) throw new BillError("STALE_BILL", "Reload the bill and try again.");
    }

    public void Configure(ConfigureSplitBill request)
    {
        if (!submitter) throw new BillError("FORBIDDEN", "Only the submitter can configure this bill.", 403);
        if (Locked) throw new BillError("SPLIT_MODE_LOCKED", "A split payment has already started.");
        CheckRevision(request.ExpectedRevision);
        if (Busy || !Open) throw new BillError("BILL_UNAVAILABLE", "This bill cannot be configured.");
        if (request.Mode is not ("Equal" or "Items" or "Custom") ||
            (request.Mode == "Equal" ? request.SplitCount is not (>= 2 and <= 12) : request.SplitCount != null))
            throw BillError.Invalid();
        Plan ??= new OrderPaymentPlan { OrderId = order.Id, CreatedByParticipantId = participant,
            CreatedByUserId = order.CustomerId, TotalAmountCents = Balance.TotalCents, Currency = Currency,
            PlatformFeeBps = order.Restaurant!.OrderPlatformFeeBps };
        Plan.Mode = Enum.Parse<SplitBillMode>(request.Mode);
        Plan.SplitCount = request.SplitCount;
        order.PaymentRevision++;
    }

    private long Share(int index)
    {
        var count = Plan!.SplitCount!.Value;
        return Plan.TotalAmountCents / count + (index < Plan.TotalAmountCents % count ? 1 : 0);
    }

    public List<PaymentSplitAllocation> Select(SplitSelection request)
    {
        if (Balance.IsFullyPaid) throw new BillError("BILL_ALREADY_PAID", "This bill has been paid.");
        if (Busy) throw new BillError("PAYMENT_IN_PROGRESS", "Another payment is in progress.");
        CheckRevision(request.ExpectedRevision);
        if (!CanStart || Plan!.TotalAmountCents != Balance.TotalCents)
            throw new BillError("BILL_UNAVAILABLE", "This bill cannot take a payment.");
        var result = new List<PaymentSplitAllocation>();
        var selected = new HashSet<(Guid?, int)>();
        void Add(Guid? item, int index, long cents)
        {
            if (!selected.Add((item, index))) throw BillError.Invalid();
            if (allocations.Any(a => a.OrderItemId == item && (a.UnitIndex ?? a.ShareIndex) == index))
                throw new BillError("ALLOCATION_UNAVAILABLE", "That share or item has already been taken.");
            result.Add(new() { OrderId = order.Id, OrderItemId = item, AmountCents = cents,
                UnitIndex = item == null ? null : index, ShareIndex = item == null ? index : null });
        }

        switch (Plan.Mode)
        {
            case SplitBillMode.Equal when request is { ShareIndices.Length: > 0, Items: null, AmountCents: null }:
                foreach (var index in request.ShareIndices)
                {
                    if (index < 0 || index >= Plan.SplitCount) throw BillError.Invalid();
                    Add(null, index, Share(index));
                }
                break;
            case SplitBillMode.Items when request is { Items.Length: > 0, ShareIndices: null, AmountCents: null }:
                foreach (var line in request.Items)
                {
                    if (line?.UnitIndices is not { Length: > 0 }) throw BillError.Invalid();
                    var item = order.OrderItems.SingleOrDefault(i => i.Id == line.OrderItemId) ?? throw BillError.Invalid();
                    foreach (var index in line.UnitIndices)
                    {
                        if (index < 0 || index >= item.Quantity) throw BillError.Invalid();
                        Add(item.Id, index, PricingCalculator.ToMinorCurrencyUnits(item.UnitPrice));
                    }
                }
                break;
            case SplitBillMode.Custom when request is { AmountCents: > 0, ShareIndices: null, Items: null }:
                result.Add(new() { OrderId = order.Id, AmountCents = request.AmountCents.Value });
                break;
            default: throw BillError.Invalid();
        }
        var amount = result.Sum(a => a.AmountCents);
        if (amount > Balance.AvailableCents)
            throw new BillError("AMOUNT_EXCEEDS_BALANCE", "Amount exceeds the available balance.");
        var minimum = provider == PaymentProviders.Square ? 1 : 50;
        var remainder = Balance.AvailableCents - amount;
        if (amount < minimum || remainder > 0 && remainder < minimum)
            throw new BillError("AMOUNT_BELOW_MINIMUM", "The contribution or unpaid remainder is below the provider minimum.", 400);
        if (provider == PaymentProviders.Square && !PlatformFeeCalculator.IsSupportedSquareAudFee(amount,
            PlatformFeeCalculator.CalculateOrderFee(amount, Plan.PlatformFeeBps))) throw BillError.Invalid();
        return result;
    }

    public object Response()
    {
        var b = Balance;
        var payments = order.Payments.ToDictionary(p => p.Id);
        var claimed = allocations.Where(a => a.ReleasedAt == null && (a.ShareIndex != null || a.UnitIndex != null))
            .ToDictionary(a => (a.OrderItemId, a.ShareIndex ?? a.UnitIndex), a => payments[a.PaymentId]);
        (string Status, bool Mine) State(Guid? item, int index) =>
            claimed.TryGetValue((item, index), out var p)
                ? (OrderPaymentBalanceService.Captured(p) ? "Paid" : "Reserved", p.CartParticipantId == participant)
                : (b.IsFullyPaid ? "Paid" : "Available", false);
        return new
        {
            orderId = order.Id, order.OrderNumber, restaurantName = order.Restaurant!.Name,
            tableNumber = order.Table?.TableNumber, Currency, mode = Plan?.Mode.ToString(), splitCount = Plan?.SplitCount,
            b.Revision, orderStatus = order.Status.ToString(), paymentStatus = Status.ToString(),
            b.TotalCents, b.PaidCents, b.ReservedCents, b.RemainingCents, b.AvailableCents, b.RefundedCents, b.IsFullyPaid,
            canConfigure = submitter && !Locked && !Busy && Open, canStartPayment = CanStart, provider,
            shares = Enumerable.Range(0, Plan?.SplitCount ?? 0).Select(index => new
            {
                index, amountCents = Share(index), status = State(null, index).Status, isMine = State(null, index).Mine
            }),
            items = order.OrderItems.OrderBy(i => i.CreatedAt).ThenBy(i => i.Id).Select(i => new
            {
                orderItemId = i.Id, name = i.MenuItemNameSnapshot, i.Quantity,
                unitAmountCents = PricingCalculator.ToMinorCurrencyUnits(i.UnitPrice),
                options = i.SelectedOptions.Select(o => o.OptionNameSnapshot),
                units = Enumerable.Range(0, i.Quantity).Select(index => new
                    { index, status = State(i.Id, index).Status, isMine = State(i.Id, index).Mine })
            }),
            myActivePaymentId = order.Payments.SingleOrDefault(p => p.CartParticipantId == participant &&
                p.ReservationStatus == PaymentReservationStatus.Held)?.Id
        };
    }
}
