namespace DineFlow.Api.Contracts.Payments;

public sealed record JoinSplitBillRequest(string? QrToken);
public sealed record ConfigureSplitBill(string Mode, int? SplitCount, long? ExpectedRevision);
public sealed record SplitItemSelection(Guid OrderItemId, int[] UnitIndices);
public sealed record SplitSelection(long? ExpectedRevision, int[]? ShareIndices = null,
    SplitItemSelection[]? Items = null, long? AmountCents = null, CheckoutOptions? Checkout = null);
