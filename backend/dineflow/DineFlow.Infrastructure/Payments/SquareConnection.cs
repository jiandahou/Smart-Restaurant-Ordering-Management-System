using System.Text.Json.Serialization;

namespace DineFlow.Infrastructure.Payments;

/// <summary>Kept separate from the restaurant and all restaurant projections and audit snapshots.</summary>
public sealed class SquareConnection
{
    public Guid RestaurantId { get; set; }

    [JsonIgnore]
    public string? ProtectedTokens { get; set; }
    public DateTime? ExpiresAt { get; set; }
    public DateTime? RefreshedAt { get; set; }

    // Only the last authorisation started by this restaurant can be completed.
    [JsonIgnore]
    public string? State { get; set; }
    public string? StartedByUserId { get; set; }
    public DateTime? StateExpiresAt { get; set; }
}

public sealed class SquareWebhookEvent
{
    public string EventId { get; set; } = string.Empty;
    public DateTime ProcessedAt { get; set; } = DateTime.UtcNow;
}
