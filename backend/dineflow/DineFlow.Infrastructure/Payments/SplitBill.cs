namespace DineFlow.Infrastructure.Payments;

public enum SplitBillMode { Equal = 1, Items = 2, Custom = 3 }
public enum PaymentReservationStatus { Held = 1, Captured = 2, Released = 3 }

public class OrderPaymentPlan
{
    public Guid OrderId { get; set; }
    public SplitBillMode Mode { get; set; }
    public int? SplitCount { get; set; }
    public long TotalAmountCents { get; set; }
    public string Currency { get; set; } = "AUD";
    public int PlatformFeeBps { get; set; }
    public Guid CreatedByParticipantId { get; set; }
    public string? CreatedByUserId { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? ClosedAt { get; set; }
}

public class PaymentSplitAllocation
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid OrderId { get; set; }
    public Guid PaymentId { get; set; }
    public Guid? OrderItemId { get; set; }
    public int? UnitIndex { get; set; }
    public int? ShareIndex { get; set; }
    public long AmountCents { get; set; }
    public DateTime? ReleasedAt { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
