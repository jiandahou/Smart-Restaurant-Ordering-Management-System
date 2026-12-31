using DineFlow.Api.Contracts.Order;

namespace DineFlow.Api.Contracts.Printing;

public sealed class PrintStationResponse
{
    public bool CloudPrntOnline { get; set; }
    public string? CloudPrntHealth { get; set; }
    public string? CloudPrntEndpointHint { get; set; }
    public string[] CloudPrntMediaTypes { get; set; } = [];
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
    public Guid? PendingTestId { get; set; }
    public string? LastTestStatus { get; set; }
    public string? LastTestError { get; set; }
    public DateTime? LastTestAt { get; set; }
    public string? BridgeDeviceName { get; set; }
    public bool BridgeOnline { get; set; }
    public Guid[] RoutingCategoryIds { get; set; } = [];
    public Guid Id { get; set; }
    public Guid RestaurantId { get; set; }
    public string StationKey { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public bool AutoPrintEnabled { get; set; }
    public DateTime? AutoPrintEnabledAt { get; set; }
    public bool LeaseHeldByAnotherClient { get; set; }
    public DateTime? LeaseExpiresAt { get; set; }
    public DateTime? LastSeenAt { get; set; }
    public string? QzStatus { get; set; }
    public string? PrinterStatus { get; set; }
    public string? PrinterName { get; set; }
    public string? ConnectionType { get; set; }
    public string? QzVersion { get; set; }
    public string? LastError { get; set; }
    public DateTime? LastSuccessfulPrintAt { get; set; }
    public DateTime UpdatedAt { get; set; }
}

public sealed class PrintJobResponse
{
    public Guid? TargetStationId { get; set; }
    public string? TargetStationKey { get; set; }
    public string? TargetStationRole { get; set; }
    public DateTime? SendStartedAt { get; set; }
    public Guid? TransportAttemptId { get; set; }
    public string? PayloadSha256 { get; set; }
    public DateTime? ResolvedAt { get; set; }
    public string? ResolutionNote { get; set; }
    public bool RequiresManualCheck { get; set; }
    public Guid Id { get; set; }
    public Guid OrderId { get; set; }
    public Guid RestaurantId { get; set; }
    public int TicketRevision { get; set; }
    public string Trigger { get; set; } = string.Empty;
    public string State { get; set; } = string.Empty;
    public int Attempts { get; set; }
    public DateTime? NextAttemptAt { get; set; }
    public Guid? StationId { get; set; }
    public Guid? LeaseToken { get; set; }
    public DateTime? LeaseExpiresAt { get; set; }
    public string? LastError { get; set; }
    public string? LastStatusDetail { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
    public DateTime? CompletedAt { get; set; }

    /// <summary>
    /// Which station and printer this ticket was meant for.
    /// </summary>
    /// <remarks>
    /// A kitchen has more than one printer, and "a ticket failed" is not actionable until someone
    /// knows which machine to go and look at. The job has always known — the station was on the
    /// entity and simply never loaded or sent.
    /// </remarks>
    public string? StationName { get; set; }

    public string? PrinterName { get; set; }

    public AdminOrderResponse Order { get; set; } = new();
}

public sealed class ClaimPrintJobsResponse
{
    public PrintStationResponse Station { get; set; } = new();
    public List<PrintJobResponse> Jobs { get; set; } = [];
    public int PendingCount { get; set; }
    public int UnknownNeedsManualCheckCount { get; set; }
    public int FailedCount { get; set; }
}

public sealed class PrintJobListResponse
{
    public List<PrintJobResponse> Jobs { get; set; } = [];
    public int PendingCount { get; set; }
    public int UnknownNeedsManualCheckCount { get; set; }
    public int FailedCount { get; set; }
    public int DeadLetterCount { get; set; }
}
