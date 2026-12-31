using System.Text.Json;
using System.Security.Claims;
using DineFlow.Api.Contracts.Printing;
using DineFlow.Application.Authorization;
using DineFlow.Infrastructure.Identity;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using DineFlow.Infrastructure.Printing;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Controllers;

public abstract class PrintingControllerBase(AppDbContext db, UserManager<ApplicationUser> users,
    IEscPosRasterRenderer renderer) : ControllerBase
{
    protected readonly AppDbContext _dbContext = db;
    protected readonly IEscPosRasterRenderer Renderer = renderer;
    private readonly UserManager<ApplicationUser> _userManager = users;
    protected const int MaximumAutomaticAttempts = 10;
    protected static readonly TimeSpan JobLeaseDuration = TimeSpan.FromSeconds(90);

    protected IQueryable<PrintJob> BuildJobQuery() =>
        _dbContext.PrintJobs
            .Include(job => job.Order)
                .ThenInclude(order => order.OrderItems)
                    .ThenInclude(item => item.SelectedOptions)
            .Include(job => job.Order)
                .ThenInclude(order => order.Payments)
                    .ThenInclude(payment => payment.Refunds)
            .Include(job => job.Order.Customer)
            .Include(job => job.Order.Restaurant)
            .Include(job => job.Order.Table)
            // Which printer the ticket was meant for. Without it "a ticket failed" leaves someone
            // walking a kitchen looking for the machine that did not print.
            .Include(job => job.Station);

    protected async Task<(Guid RestaurantId, ActionResult? Error)> ResolveRestaurantAsync(
        Guid? requestedRestaurantId,
        CancellationToken cancellationToken)
    {
        if (User.IsInRole(ApplicationRoles.PlatformOwner))
        {
            if (!requestedRestaurantId.HasValue)
            {
                return (Guid.Empty, BadRequest(new
                {
                    message = "restaurantId is required for a platform owner print station."
                }));
            }
            return (requestedRestaurantId.Value, null);
        }

        var userId = User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrWhiteSpace(userId))
        {
            return (Guid.Empty, Forbid());
        }

        var currentUser = await _userManager.FindByIdAsync(userId);
        if (currentUser?.RestaurantId is null)
        {
            return (Guid.Empty, Forbid());
        }

        if (requestedRestaurantId.HasValue && requestedRestaurantId != currentUser.RestaurantId)
        {
            return (Guid.Empty, Forbid());
        }

        return (currentUser.RestaurantId.Value, null);
    }

    protected async Task<(int Pending, int Failed, int DeadLetter, int Unknown)> GetOpenCountsAsync(
        Guid restaurantId,
        CancellationToken cancellationToken)
    {
        var counts = await _dbContext.PrintJobs
            .AsNoTracking()
            .Where(job => job.RestaurantId == restaurantId)
            .GroupBy(_ => 1)
            .Select(group => new
            {
                Pending = group.Count(job =>
                    job.State == PrintJobState.Pending ||
                    job.State == PrintJobState.Claimed ||
                    job.State == PrintJobState.Sending ||
                    job.State == PrintJobState.SpoolAccepted ||
                    job.State == PrintJobState.PrinterResponded),
                Failed = group.Count(job => job.State == PrintJobState.Failed),
                Unknown = group.Count(job => job.State == PrintJobState.UnknownNeedsManualCheck),
                DeadLetter = group.Count(job => job.State == PrintJobState.DeadLetter)
            })
            .SingleOrDefaultAsync(cancellationToken);

        return counts is null
            ? (0, 0, 0, 0)
            : (counts.Pending, counts.Failed, counts.DeadLetter, counts.Unknown);
    }

    // The stored display name is limited to 240 characters, but a host can be 255.
    protected static string BridgePrinterName(PrintStation station) => station.Transport switch
    {
        "Usb" => $"USB {station.PrinterHost}",
        "SerialBluetooth" => $"Serial {station.PrinterHost} @ {station.PrinterPort}",
        _ => $"{station.PrinterHost}:{station.PrinterPort}"
    };

    protected static PrintStationResponse MapStation(
        PrintStation station,
        string? clientInstanceId,
        DateTime now) =>
        new()
        {
            CloudPrntTokenPrefix = station.CloudPrntTokenPrefix,
            CloudPrntTokenRotatedAt = station.CloudPrntTokenRotatedAt,
            CloudPrntPrinterMac = station.CloudPrntPrinterMac,
            CloudPrntLockMac = station.CloudPrntLockMac,
            CloudPrntStatusCode = station.CloudPrntStatusCode,
            CloudPrntRawStatus = station.CloudPrntRawStatus,
            CloudPrntPaperLow = station.CloudPrntPaperLow,
            CloudPrntPaperEmpty = station.CloudPrntPaperEmpty,
            CloudPrntCoverOpen = station.CloudPrntCoverOpen,
            CloudPrntCutterError = station.CloudPrntCutterError,
            CloudPrntPaperJam = station.CloudPrntPaperJam,
            CloudPrntPrintingInProgress = station.CloudPrntPrintingInProgress,
            CloudPrntFirmwareVersion = station.CloudPrntFirmwareVersion,
            CloudPrntModel = station.CloudPrntModel,
            CloudPrntPollIntervalSeconds = station.CloudPrntPollIntervalSeconds,
            CloudPrntLastPollAt = station.CloudPrntLastPollAt,
            CloudPrntOnline = CloudOnline(station, now),
            CloudPrntHealth = CloudHealth(station, now),
            CloudPrntEndpointHint = station.CloudPrntTokenPrefix is { } prefix
                ? $"/api/printing/star-cloudprnt/{prefix}••••••••" : null,
            CloudPrntMediaTypes = JsonSerializer.Deserialize<string[]>(station.CloudPrntMediaTypesJson) ?? [],
            BridgeDeviceName = station.BridgeDevice?.Name,
            BridgeOnline = Online(station.BridgeDevice, now),
            RoutingCategoryIds = Categories(station),
            Mode = station.Mode,
            StationRole = station.StationRole,
            Transport = station.Transport,
            PrinterHost = station.PrinterHost,
            PrinterPort = station.PrinterPort,
            PaperWidthMm = station.PaperWidthMm,
            CutPaper = station.CutPaper,
            BeepOnPrint = station.BeepOnPrint,
            OpenCashDrawer = station.OpenCashDrawer,
            BridgeDeviceId = station.BridgeDeviceId,
            PendingTestId = station.PendingTestId,
            LastTestStatus = station.LastTestStatus,
            LastTestError = station.LastTestError,
            LastTestAt = station.LastTestAt,
            Id = station.Id,
            RestaurantId = station.RestaurantId,
            StationKey = station.StationKey,
            Name = station.Name,
            AutoPrintEnabled = station.AutoPrintEnabled,
            AutoPrintEnabledAt = station.AutoPrintEnabledAt,
            LeaseHeldByAnotherClient = station.LeaseExpiresAt > now &&
                !string.IsNullOrWhiteSpace(station.LeaseOwner) &&
                !string.Equals(station.LeaseOwner, clientInstanceId, StringComparison.Ordinal),
            LeaseExpiresAt = station.LeaseExpiresAt,
            LastSeenAt = station.LastSeenAt,
            QzStatus = station.QzStatus,
            PrinterStatus = station.PrinterStatus,
            PrinterName = station.Mode == "PrintBridge" ? BridgePrinterName(station) : station.PrinterName,
            ConnectionType = station.ConnectionType,
            QzVersion = station.QzVersion,
            LastError = station.LastError,
            LastSuccessfulPrintAt = station.LastSuccessfulPrintAt,
            UpdatedAt = station.UpdatedAt
        };

    protected static PrintJobResponse MapJob(PrintJob job) =>
        new()
        {
            RequiresManualCheck = job.State == PrintJobState.UnknownNeedsManualCheck,
            TargetStationId = job.TargetStationId,
            TargetStationKey = job.TargetStationKey,
            TargetStationRole = job.TargetStationRole,
            SendStartedAt = job.SendStartedAt,
            TransportAttemptId = job.TransportAttemptId,
            PayloadSha256 = job.PayloadSha256,
            ResolvedAt = job.ResolvedAt,
            ResolutionNote = job.ResolutionNote,
            Id = job.Id,
            OrderId = job.OrderId,
            RestaurantId = job.RestaurantId,
            TicketRevision = job.TicketRevision,
            Trigger = job.Trigger.ToString(),
            State = job.State.ToString(),
            Attempts = job.Attempts,
            NextAttemptAt = job.NextAttemptAt,
            StationId = job.StationId,
            LeaseToken = job.LeaseToken,
            LeaseExpiresAt = job.LeaseExpiresAt,
            LastError = job.LastError,
            LastStatusDetail = job.LastStatusDetail,
            CreatedAt = job.CreatedAt,
            UpdatedAt = job.UpdatedAt,
            CompletedAt = job.CompletedAt,
            StationName = job.Station?.Name,
            PrinterName = job.Station?.PrinterName,
            Order = AdminOrdersController.MapToAdminResponse(job.Order)
        };

    protected static void ClearJobLease(PrintJob job)
    {
        job.LastLeaseToken = job.LeaseToken ?? job.LastLeaseToken;
        job.LeaseToken = null;
        job.LeaseExpiresAt = null;
    }

    private static bool CloudOnline(PrintStation s, DateTime now) =>
        s.Mode == "StarCloudPrnt" && s.CloudPrntLastPollAt >= now.AddSeconds(-45);

    private static string? CloudHealth(PrintStation s, DateTime now)
    {
        if (s.Mode != "StarCloudPrnt") return null;
        if (s.CloudPrntLastPollAt == null) return "awaiting-setup";
        if (!CloudOnline(s, now)) return "offline";
        if (s.CloudPrntPaperEmpty || s.CloudPrntCoverOpen || s.CloudPrntCutterError || s.CloudPrntPaperJam ||
            StarCloudPrntStatusParser.Code(s.CloudPrntStatusCode) is >= 400 and < 600) return "error";
        return s.CloudPrntPaperLow || s.LastError != null ? "warning" : "online";
    }

    protected static bool IsStationTargeted(PrintStation? s) => s?.Mode is "PrintBridge" or "StarCloudPrnt";

    protected static string AutomaticDeduplicationKey(Guid orderId, int ticketRevision, PrintStation station) =>
        $"auto:{orderId:N}:{ticketRevision}" + (IsStationTargeted(station) ? $":station:{station.StationKey}" : "");

    protected static int CalculateRetryDelaySeconds(int attempts)
    {
        var exponent = Math.Clamp(attempts - 1, 0, 5);
        return Math.Min(15 * (1 << exponent), 300);
    }

    protected static string? NormalizeRequired(string? value, int maxLength)
    {
        var normalized = value?.Trim();
        if (string.IsNullOrWhiteSpace(normalized) || normalized.Length > maxLength) return null;
        return normalized;
    }

    protected static string? NormalizeOptional(string? value, int maxLength)
    {
        var normalized = value?.Trim();
        if (string.IsNullOrWhiteSpace(normalized)) return null;
        return normalized.Length <= maxLength ? normalized : normalized[..maxLength];
    }

    protected static bool Online(PrintBridgeDevice? device, DateTime now) =>
        device is { IsRevoked: false } && device.LastHeartbeatAt >= now.AddSeconds(-45);

    protected static Guid[] Categories(PrintStation s) => JsonSerializer.Deserialize<Guid[]>(s.RoutingCategoryIdsJson) ?? [];

    protected static void Target(PrintJob job, PrintStation station)
    {
        job.StationId = station.Id;
        bool targeted = IsStationTargeted(station);
        job.TargetStationId = targeted ? station.Id : null;
        job.TargetStationKey = targeted ? station.StationKey : null;
        job.TargetStationRole = targeted ? station.StationRole : null;
    }

    private const string CheckPrinter = "Check the physical printer before reprinting. This ticket may already have printed.";

    protected static void Unknown(PrintJob job, DateTime now, string? error = null)
    {
        job.State = PrintJobState.UnknownNeedsManualCheck;
        job.UpdatedAt = now;
        job.LastStatusDetail = CheckPrinter;
        job.LastError = NormalizeOptional(error, 2000) ?? job.LastStatusDetail;
        job.NextAttemptAt = null;
        ClearJobLease(job);
    }

    protected static void ExpireStaleCloudPrntTest(PrintStation station, DateTime now)
    {
        if (station.Mode == "StarCloudPrnt" && station.LastTestStatus == "Sending" &&
            (station.PendingTestRequestedAt ?? station.UpdatedAt) <= now.Subtract(JobLeaseDuration))
        {
            station.LastTestStatus = "UnknownNeedsManualCheck";
            station.LastTestError = "Test ticket confirmation timed out. Check the physical printer before sending another test.";
            station.PendingTestId = null;
            station.LastTestAt = station.UpdatedAt = now;
        }
    }

    protected async Task Sweep(Guid restaurantId, DateTime now, CancellationToken ct)
    {
        var stale = _dbContext.PrintJobs.Where(j => j.RestaurantId == restaurantId &&
            j.LeaseExpiresAt <= now && (j.State == PrintJobState.Sending ||
                j.State == PrintJobState.SpoolAccepted || j.State == PrintJobState.PrinterResponded));
        if (_dbContext.Database.IsRelational())
        {
            // Recheck the lease predicate at update time so a simultaneous ACK cannot be overwritten.
            await stale.ExecuteUpdateAsync(update => update
                .SetProperty(j => j.State, PrintJobState.UnknownNeedsManualCheck)
                .SetProperty(j => j.UpdatedAt, now)
                .SetProperty(j => j.LastStatusDetail, CheckPrinter)
                .SetProperty(j => j.LastError, CheckPrinter)
                .SetProperty(j => j.NextAttemptAt, (DateTime?)null)
                .SetProperty(j => j.LastLeaseToken, j => j.LeaseToken ?? j.LastLeaseToken)
                .SetProperty(j => j.LeaseToken, (Guid?)null)
                .SetProperty(j => j.LeaseExpiresAt, (DateTime?)null), ct);
            return;
        }
        foreach (var job in await stale.ToListAsync(ct)) Unknown(job, now);
        await _dbContext.SaveChangesAsync(ct);
    }

    protected static void Claim(PrintJob job, PrintStation station, DateTime now)
    {
        job.State = PrintJobState.Claimed;
        job.StationId = station.Id;
        job.LeaseToken = Guid.NewGuid();
        job.LastLeaseToken = null;
        job.TransportAttemptId = null;
        job.SendStartedAt = null;
        job.LeaseExpiresAt = now.Add(JobLeaseDuration);
        job.ClaimedAt = now;
        job.UpdatedAt = now;
        job.Attempts++;
        job.NextAttemptAt = null;
        job.LastStatusDetail = "Claimed by print station.";
    }

    protected async Task Enqueue(PrintStation station, DateTime now, CancellationToken ct, bool baseline = false)
    {
        bool targeted = IsStationTargeted(station);
        // A retry can change both Trigger and TargetStationId. The original dedup key is immutable.
        var suffix = ":station:" + station.StationKey;
        var orders = _dbContext.Orders.AsNoTracking()
            .Where(order => order.RestaurantId == station.RestaurantId)
            .Where(order => order.Status != OrderStatus.Completed &&
                            order.Status != OrderStatus.Cancelled &&
                            order.Status != OrderStatus.Rejected)
            .Where(order => order.PaymentMethod == PaymentMethod.PayAtCounter ||
                            order.PaymentStatus == PaymentStatus.Paid)
            .Where(order => !_dbContext.PrintJobs.Any(job =>
                job.OrderId == order.Id && job.TicketRevision == order.TicketRevision &&
                job.DeduplicationKey.StartsWith("auto:") &&
                (targeted ? job.DeduplicationKey.EndsWith(suffix) : !job.DeduplicationKey.Contains(":station:"))));
        if (targeted)
        {
            var categories = Categories(station);
            bool custom = station.StationRole is "kitchen" or "all";
            orders = orders.Where(o => o.OrderItems.Any(i => categories.Length == 0 ||
                (i.MenuItemId == null && custom) || _dbContext.MenuItems.Any(m =>
                    m.RestaurantId == station.RestaurantId && m.Id == i.MenuItemId && categories.Contains(m.CategoryId))));
        }
        var query = orders.OrderBy(o => o.CreatedAt).Select(o => new { o.Id, o.TicketRevision, o.CreatedAt });
        var eligible = await (baseline ? query : query.Take(500)).ToListAsync(ct);
        foreach (var order in eligible)
        {
            var job = new PrintJob
            {
                OrderId = order.Id, RestaurantId = station.RestaurantId, TicketRevision = order.TicketRevision,
                DeduplicationKey = AutomaticDeduplicationKey(order.Id, order.TicketRevision, station),
                Trigger = PrintJobTrigger.Automatic,
                State = baseline ? PrintJobState.Cancelled : PrintJobState.Pending,
                LastStatusDetail = baseline ? "Existing order suppressed when auto-print was enabled." : null,
                CreatedAt = baseline ? now : order.CreatedAt, UpdatedAt = now
            };
            Target(job, station);
            _dbContext.PrintJobs.Add(job);
        }
    }

    protected async Task<RasterTicket?> Ticket(Order order, PrintStation station, int revision, bool reprint, CancellationToken ct)
    {
        var categories = Categories(station);
        IEnumerable<OrderItem> items = order.OrderItems.OrderBy(i => i.CreatedAt).ThenBy(i => i.Id);
        if (categories.Length != 0)
        {
            var ids = items.Select(i => i.MenuItemId).ToArray();
            var matches = await _dbContext.MenuItems.Where(m => m.RestaurantId == station.RestaurantId &&
                ids.Contains(m.Id) && categories.Contains(m.CategoryId)).Select(m => m.Id).ToListAsync(ct);
            items = items.Where(i => i.MenuItemId is Guid id ? matches.Contains(id) : station.StationRole is "kitchen" or "all");
        }
        if (!items.Any()) return null;
        var table = order.Table?.TableNumber.Trim();
        var scope = order.OrderType == OrderType.DineIn ? "Dine in" : order.OrderType.ToString();
        var service = order.OrderNumber;
        if (order.PickupNumber is > 0)
        {
            var pickup = $"{order.PickupNumber.Value:D3}";
            service = string.IsNullOrEmpty(table) ? pickup : $"{table}-{pickup}";
        }
        if (!string.IsNullOrEmpty(table)) scope += $" - Table {table}";
        var printedTime = FormatRestaurantTimestamp(order.Restaurant?.Timezone, DateTime.UtcNow);
        List<string> lines = [station.StationRole.ToUpperInvariant(), service, scope,
            $"Order {order.OrderNumber} / Rev {revision}", $"Printed {printedTime} · {station.Name}"];
        if (reprint) lines.Add("*** REPRINT ***");
        void Warning(string label, string? message)
        {
            if (!string.IsNullOrWhiteSpace(message)) lines.Add($"! {label} {message.Trim()}");
        }
        void Disclosure(string? contains, string? mayContain, string? crossContact)
        {
            Warning("CONTAINS", contains);
            Warning("MAY CONTAIN", mayContain);
            Warning("CROSS CONTACT", crossContact);
        }
        foreach (var item in items)
        {
            lines.Add("------------------------");
            lines.Add($"{item.Quantity} x {item.MenuItemNameSnapshot}");
            foreach (var option in item.SelectedOptions.OrderBy(o => o.CreatedAt).ThenBy(o => o.Id))
            {
                lines.Add($" + {option.Quantity} x {option.GroupNameSnapshot} {option.OptionNameSnapshot}");
                Disclosure(option.AllergensSnapshot, option.MayContainAllergensSnapshot, option.CrossContactStatementSnapshot);
            }
            if (!string.IsNullOrWhiteSpace(item.ItemInstructions)) lines.Add("Note: " + item.ItemInstructions);
            Warning("ALLERGY", item.AllergyInfo);
            Disclosure(item.AllergensSnapshot, item.MayContainAllergensSnapshot, item.CrossContactStatementSnapshot);
        }
        if (!string.IsNullOrWhiteSpace(order.CustomerNote)) lines.Add("Order note: " + order.CustomerNote);
        return new(station.PaperWidthMm, lines, station.CutPaper, station.BeepOnPrint, station.OpenCashDrawer);
    }

    private static string FormatRestaurantTimestamp(string? timezoneId, DateTime utcNow)
    {
        var display = utcNow;
        if (!string.IsNullOrWhiteSpace(timezoneId))
        {
            try
            {
                var tz = TimeZoneInfo.FindSystemTimeZoneById(timezoneId.Trim());
                display = TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utcNow, DateTimeKind.Utc), tz);
            }
            catch (TimeZoneNotFoundException) { }
            catch (InvalidTimeZoneException) { }
        }
        return display.ToString("dd MMM HH:mm", System.Globalization.CultureInfo.InvariantCulture);
    }
}
