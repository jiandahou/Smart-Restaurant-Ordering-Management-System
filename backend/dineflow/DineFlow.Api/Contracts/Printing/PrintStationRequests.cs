namespace DineFlow.Api.Contracts.Printing;

public sealed record RasterTestTicketRequest(
    Guid? RestaurantId = null,
    int PaperWidthMm = 80,
    string? Title = null,
    string? Subtitle = null,
    string? TransportLabel = null,
    bool CutPaper = true,
    bool BeepOnPrint = true,
    bool OpenCashDrawer = false);

public sealed record RasterTestTicketResponse(
    byte[] PayloadBase64, string PayloadSha256, int PaperWidthMm, int ByteCount);

public sealed record UpsertPrintStationRequest(
    string StationKey,
    string? Name,
    bool AutoPrintEnabled,
    Guid? RestaurantId,
    string? ClientInstanceId,
    string? QzStatus,
    string? PrinterStatus,
    string? PrinterName,
    string? ConnectionType,
    string? QzVersion,
    string? LastError);

public sealed record ClaimPrintJobsRequest(
    string StationKey,
    string ClientInstanceId,
    Guid? RestaurantId,
    int MaxJobs = 2);

public sealed record UpdatePrintJobStatusRequest(
    Guid LeaseToken,
    string Status,
    string? Detail,
    string? Error,
    Guid? TransportAttemptId = null);

public sealed record ReprintOrderRequest(
    string StationKey,
    Guid? RestaurantId,
    string? Reason);

public sealed record RetryPrintJobRequest(string? Reason, bool ConfirmManualReprint = false, string? StationKey = null);
