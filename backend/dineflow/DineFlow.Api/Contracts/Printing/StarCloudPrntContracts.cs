using System.Text.Json.Serialization;

namespace DineFlow.Api.Contracts.Printing;

public sealed record CloudPrntStationRequest(string StationKey, Guid? RestaurantId, string Name, string StationRole,
    bool AutoPrintEnabled, int PaperWidthMm, bool CutPaper, bool BeepOnPrint, bool OpenCashDrawer,
    string? PrinterMac, bool? LockMac, Guid[]? RoutingCategoryIds, bool CreateOnly = false);

public sealed record CloudPrntPoll(string? PrinterMac, string? StatusCode, string? Status,
    bool? PrintingInProgress, string[]? MediaTypes, CloudPrntAction[]? ClientAction);

public sealed record CloudPrntAction(string Request,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Result = null);

public sealed record CloudPrntOffer(bool JobReady,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? JobToken,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string[]? MediaTypes,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] CloudPrntAction[]? ClientAction);
