namespace DineFlow.Infrastructure.Printing;

public class PrintStation
{
    public string Mode { get; set; } = "QzTray";
    public string StationRole { get; set; } = "kitchen";
    public string Transport { get; set; } = "Qz";
    public string? PrinterHost { get; set; }
    public int? PrinterPort { get; set; }
    public int PaperWidthMm { get; set; } = 80;
    public bool CutPaper { get; set; } = true;
    public bool BeepOnPrint { get; set; } = false;
    public bool OpenCashDrawer { get; set; } = false;
    public Guid? BridgeDeviceId { get; set; }
    public string RoutingCategoryIdsJson { get; set; } = "[]";
    public Guid? PendingTestId { get; set; }
    public DateTime? PendingTestRequestedAt { get; set; }
    public string? PendingTestRequestedByUserId { get; set; }
    public string? LastTestStatus { get; set; }
    public string? LastTestError { get; set; }
    public DateTime? LastTestAt { get; set; }
    public PrintBridgeDevice? BridgeDevice { get; set; }

    public Guid Id { get; set; } = Guid.NewGuid();

    public Guid RestaurantId { get; set; }

    public string StationKey { get; set; } = string.Empty;

    public string Name { get; set; } = string.Empty;

    public bool AutoPrintEnabled { get; set; }

    public DateTime? AutoPrintEnabledAt { get; set; }

    public string? LeaseOwner { get; set; }

    public DateTime? LeaseExpiresAt { get; set; }

    public DateTime? LastSeenAt { get; set; }

    public string? QzStatus { get; set; }

    public string? PrinterStatus { get; set; }

    public string? PrinterName { get; set; }

    public string? ConnectionType { get; set; }

    public string? QzVersion { get; set; }

    public string? LastError { get; set; }

    public DateTime? LastSuccessfulPrintAt { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;

    public ICollection<PrintJob> Jobs { get; set; } = [];
}
