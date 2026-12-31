namespace DineFlow.Api.Contracts.Printing;

public record ResolvePrintJobRequest(string Action, string? Note, string? StationKey);
public record PairingCodeRequest(Guid? RestaurantId, string? Label, int? TtlMinutes);
public record TestStationRequest(Guid? RestaurantId);
public record BridgeStationRequest(string StationKey, Guid? RestaurantId, string Name, string StationRole,
    bool AutoPrintEnabled, string PrinterHost, int? PrinterPort, int PaperWidthMm, bool CutPaper,
    bool BeepOnPrint, bool OpenCashDrawer, Guid? BridgeDeviceId, Guid[]? RoutingCategoryIds, string? Transport = null,
    bool CreateOnly = false);
public record PairRequest(string PairingCode, string Name, string? Platform, string? AgentVersion,
    string? Hostname, string? LocalIpAddress);
public record StationStatus(string StationKey, string PrinterStatus, string? LastError);
public record HeartbeatRequest(string? AgentVersion, string? Hostname, string? LocalIpAddress,
    string? LastError, StationStatus[]? StationStatuses);
public record BridgeClaimRequest(int MaxJobs = 5);
public record BridgeJobStatus(Guid LeaseToken, Guid? TransportAttemptId, string Status,
    string? Detail, string? Error, long? BytesSent);
public record BridgeTestStatus(string Status, string? Error);
public record BridgeClaimedJobResponse(Guid JobId, Guid LeaseToken, DateTime LeaseExpiresAt,
    Guid OrderId, string StationKey, string PrinterHost, int PrinterPort, byte[] PayloadBase64, string PayloadSha256, string Transport);
public record BridgeTestTicketResponse(Guid TestId, string StationKey, string PrinterHost,
    int PrinterPort, byte[] PayloadBase64, string PayloadSha256, string Transport);
public record PrintBridgeDeviceResponse(Guid Id, Guid RestaurantId, string Name, string TokenPrefix,
    string? Platform, string? AgentVersion, string? Hostname, string? LocalIpAddress, bool Online,
    DateTime? LastHeartbeatAt, string? LastError, bool IsRevoked, DateTime? RevokedAt, DateTime CreatedAt,
    int AssignedStationCount);
public record PrintBridgePairingCodeResponse(Guid Id, Guid RestaurantId, string CodeHint,
    string? Label, DateTime ExpiresAt, DateTime CreatedAt);
