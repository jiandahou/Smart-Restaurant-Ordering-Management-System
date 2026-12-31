namespace DineFlow.Infrastructure.Printing;

public class PrintBridgeDevice
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid RestaurantId { get; set; }
    public string Name { get; set; } = string.Empty;
    public string DeviceTokenHash { get; set; } = string.Empty;
    public string TokenPrefix { get; set; } = string.Empty;
    public string? Platform { get; set; }
    public string? AgentVersion { get; set; }
    public string? Hostname { get; set; }
    public string? LocalIpAddress { get; set; }
    public DateTime? LastHeartbeatAt { get; set; }
    public string? LastError { get; set; }
    public bool IsRevoked { get; set; }
    public DateTime? RevokedAt { get; set; }
    public string? CreatedByUserId { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
}
