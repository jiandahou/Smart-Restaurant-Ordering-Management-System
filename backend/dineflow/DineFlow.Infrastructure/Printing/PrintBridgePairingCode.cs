namespace DineFlow.Infrastructure.Printing;

public class PrintBridgePairingCode
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid RestaurantId { get; set; }
    public string CodeHash { get; set; } = string.Empty;
    public string CodeHint { get; set; } = string.Empty;
    public string? Label { get; set; }
    public DateTime ExpiresAt { get; set; }
    public DateTime? UsedAt { get; set; }
    public Guid? UsedByDeviceId { get; set; }
    public string? CreatedByUserId { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
