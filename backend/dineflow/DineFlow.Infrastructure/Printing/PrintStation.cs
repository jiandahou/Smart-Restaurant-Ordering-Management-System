namespace DineFlow.Infrastructure.Printing;

public class PrintStation
{
    public string? CloudPrntTokenHash { get; set; }
    public string? CloudPrntTokenPrefix { get; set; }
    public DateTime? CloudPrntTokenRotatedAt { get; set; }
    public string? CloudPrntPrinterMac { get; set; }
    public bool CloudPrntLockMac { get; set; }
    public string? CloudPrntStatusCode { get; set; }
    public string? CloudPrntRawStatus { get; set; }
    public bool CloudPrntPaperLow { get; set; }
    public bool CloudPrntPaperEmpty { get; set; }
    public bool CloudPrntCoverOpen { get; set; }
    public bool CloudPrntCutterError { get; set; }
    public bool CloudPrntPaperJam { get; set; }
    public bool CloudPrntPrintingInProgress { get; set; }
    public string? CloudPrntFirmwareVersion { get; set; }
    public string? CloudPrntModel { get; set; }
    public int? CloudPrntPollIntervalSeconds { get; set; }
    public string CloudPrntMediaTypesJson { get; set; } = "[]";
    public DateTime? CloudPrntInfoRequestedAt { get; set; }
    public DateTime? CloudPrntLastPollAt { get; set; }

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
