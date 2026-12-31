using System.Data;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using DineFlow.Api.Authorization;
using DineFlow.Api.Contracts.Printing;
using DineFlow.Api.Services.Printing;
using DineFlow.Infrastructure.Identity;
using DineFlow.Infrastructure.Persistence;
using DineFlow.Infrastructure.Printing;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Controllers;

[ApiController]
[Route("api/printing/bridge")]
[Authorize(Policy = AuthorizationPolicies.StaffApi)]
public sealed class PrintBridgeController(AppDbContext db, UserManager<ApplicationUser> users,
    IEscPosRasterRenderer renderer, PrintBridgeAuthService auth) : PrintingControllerBase(db, users, renderer)
{
    private const int PollSeconds = 3;
    private const int HeartbeatSeconds = 15;
    private string? StaffId => User.FindFirstValue(ClaimTypes.NameIdentifier);

    private IQueryable<PrintStation> Stations(Guid restaurant) => _dbContext.PrintStations.Include(s => s.BridgeDevice)
        .Where(s => s.RestaurantId == restaurant);
    private IQueryable<PrintStation> Assigned(PrintBridgeDevice device) => Stations(device.RestaurantId)
        .Where(s => s.Mode == "PrintBridge" && s.BridgeDeviceId == device.Id);

    [HttpGet("overview")]
    public async Task<IActionResult> Overview([FromQuery] Guid? restaurantId, CancellationToken ct)
    {
        var access = await ResolveRestaurantAsync(restaurantId, ct);
        if (access.Error != null) return access.Error;
        var now = DateTime.UtcNow;
        var stations = await Stations(access.RestaurantId).OrderBy(s => s.Name).ToListAsync(ct);
        var devices = await _dbContext.PrintBridgeDevices.Where(d => d.RestaurantId == access.RestaurantId).ToListAsync(ct);
        var activePairingCodes = await _dbContext.PrintBridgePairingCodes.Where(c => c.RestaurantId == access.RestaurantId &&
            c.UsedAt == null && c.ExpiresAt > now).Select(c => new PrintBridgePairingCodeResponse(
                c.Id, c.RestaurantId, c.CodeHint, c.Label, c.ExpiresAt, c.CreatedAt)).ToListAsync(ct);
        return Ok(new
        {
            devices = devices.Select(d => new PrintBridgeDeviceResponse(d.Id, d.RestaurantId, d.Name, d.TokenPrefix,
                d.Platform, d.AgentVersion, d.Hostname, d.LocalIpAddress, Online(d, now), d.LastHeartbeatAt,
                d.LastError, d.IsRevoked, d.RevokedAt, d.CreatedAt, stations.Count(s => s.BridgeDeviceId == d.Id))),
            stations = stations.Select(s => MapStation(s, null, now)),
            activePairingCodes
        });
    }

    [HttpPost("pairing-codes")]
    public async Task<IActionResult> Code(PairingCodeRequest request, CancellationToken ct)
    {
        var access = await ResolveRestaurantAsync(request.RestaurantId, ct);
        if (access.Error != null) return access.Error;
        if (!await _dbContext.Restaurants.AnyAsync(r => r.Id == access.RestaurantId, ct)) return NotFound();
        const string alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        string Block() => new(Enumerable.Range(0, 4).Select(_ => alphabet[RandomNumberGenerator.GetInt32(alphabet.Length)]).ToArray());
        var code = $"DF-{Block()}-{Block()}";
        var row = new PrintBridgePairingCode
        {
            RestaurantId = access.RestaurantId, CodeHash = PrintBridgeAuthService.CodeHash(code),
            CodeHint = "DF-••••-" + code[^4..], CreatedByUserId = StaffId, Label = NormalizeOptional(request.Label, 160),
            ExpiresAt = DateTime.UtcNow.AddMinutes(Math.Clamp(request.TtlMinutes ?? 10, 1, 60))
        };
        _dbContext.PrintBridgePairingCodes.Add(row);
        await _dbContext.SaveChangesAsync(ct);
        Response.Headers.CacheControl = "no-store";
        return Ok(new { row.Id, row.RestaurantId, code, row.CodeHint, row.Label, row.ExpiresAt });
    }

    [HttpDelete("devices/{deviceId:guid}")]
    public async Task<IActionResult> Revoke(Guid deviceId, [FromQuery] Guid? restaurantId, CancellationToken ct)
    {
        var access = await ResolveRestaurantAsync(restaurantId, ct);
        if (access.Error != null) return access.Error;
        var device = await _dbContext.PrintBridgeDevices.SingleOrDefaultAsync(d => d.RestaurantId == access.RestaurantId && d.Id == deviceId, ct);
        if (device == null) return NotFound();
        device.IsRevoked = true;
        device.RevokedAt = device.UpdatedAt = DateTime.UtcNow;
        foreach (var station in await Assigned(device).ToListAsync(ct)) station.BridgeDeviceId = null;
        await _dbContext.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpPut("stations/{stationKey}")]
    public async Task<IActionResult> Upsert(string stationKey, BridgeStationRequest request, CancellationToken ct)
    {
        var key = NormalizeRequired(stationKey, 120)?.ToLowerInvariant();
        var host = NormalizeRequired(request.PrinterHost, 255);
        var name = NormalizeRequired(request.Name, 160);
        var role = request.StationRole.Trim().ToLowerInvariant().Replace(' ', '-').Replace('_', '-');
        if (key == null || key.Contains(':') || key != request.StationKey.Trim().ToLowerInvariant() || name == null ||
            host == null || request.PrinterHost.Any(char.IsControl) ||
            request.PaperWidthMm is not (58 or 80) || role is not ("kitchen" or "bar" or "front-counter" or "all"))
            return BadRequest(new { message = "Invalid station key, name, role, host or paper width." });

        var port = request.PrinterPort;
        string transport;
        switch (request.Transport?.Trim().ToLowerInvariant() ?? "tcp9100")
        {
            case "tcp9100" when !request.PrinterHost.Any(char.IsWhiteSpace) &&
                Uri.CheckHostName(host) != UriHostNameType.Unknown && port is >= 1 and <= 65535:
                transport = "Tcp9100";
                break;
            case "serialbluetooth" when !host.StartsWith('-') && port is null or 0 or (>= 1200 and <= 921600):
                transport = "SerialBluetooth";
                if (port is null or 0) port = 9600;
                break;
            case "usb" when !host.StartsWith('-') && port is null or 0:
                transport = "Usb";
                port = null;
                break;
            default:
                return BadRequest(new { message = "Invalid printer transport, host, port or baud rate." });
        }
        var access = await ResolveRestaurantAsync(request.RestaurantId, ct);
        if (access.Error != null) return access.Error;
        var device = request.BridgeDeviceId == null ? null : await _dbContext.PrintBridgeDevices.SingleOrDefaultAsync(
            d => d.Id == request.BridgeDeviceId && d.RestaurantId == access.RestaurantId && !d.IsRevoked, ct);
        if (request.BridgeDeviceId != null && device == null) return BadRequest(new { message = "Invalid device." });

        var now = DateTime.UtcNow;
        var station = await Stations(access.RestaurantId).SingleOrDefaultAsync(s => s.StationKey == key, ct);
        if (request.CreateOnly && station != null)
            return Conflict(new { code = "station_key_exists", message = "A print station with this key already exists." });
        if (station == null)
        {
            station = new PrintStation { RestaurantId = access.RestaurantId, StationKey = key, Mode = "PrintBridge" };
            _dbContext.PrintStations.Add(station);
        }
        if (station.Mode != "PrintBridge") return Conflict();
        bool enabled = !station.AutoPrintEnabled && request.AutoPrintEnabled;
        station.AutoPrintEnabledAt = request.AutoPrintEnabled ? station.AutoPrintEnabledAt ?? now : null;
        station.AutoPrintEnabled = request.AutoPrintEnabled;
        station.Name = name;
        station.StationRole = role;
        station.Transport = station.ConnectionType = transport;
        station.PrinterHost = host;
        station.PrinterPort = port;
        station.PrinterName = NormalizeOptional(BridgePrinterName(station), 240);
        station.BridgeDevice = device;
        station.BridgeDeviceId = device?.Id;
        station.PaperWidthMm = request.PaperWidthMm;
        station.CutPaper = request.CutPaper;
        station.BeepOnPrint = request.BeepOnPrint;
        station.OpenCashDrawer = request.OpenCashDrawer;
        station.RoutingCategoryIdsJson = JsonSerializer.Serialize(request.RoutingCategoryIds?.Distinct().ToArray() ?? []);
        station.UpdatedAt = now;
        if (enabled) await Enqueue(station, now, ct, baseline: true);
        await _dbContext.SaveChangesAsync(ct);
        return Ok(MapStation(station, null, now));
    }

    [HttpDelete("stations/{stationKey}")]
    public async Task<IActionResult> DeleteStation(string stationKey, [FromQuery] Guid? restaurantId, CancellationToken ct)
    {
        var access = await ResolveRestaurantAsync(restaurantId, ct);
        if (access.Error != null) return access.Error;
        var station = await Stations(access.RestaurantId).SingleOrDefaultAsync(
            s => s.Mode == "PrintBridge" && s.StationKey == stationKey.Trim().ToLowerInvariant(), ct);
        if (station == null) return NotFound();
        if (await _dbContext.PrintJobs.AnyAsync(j => j.TargetStationId == station.Id &&
            j.State != PrintJobState.Completed && j.State != PrintJobState.Cancelled, ct))
            return Conflict(new { code = "station_has_open_jobs", message = "This station still has open print jobs. Resolve or cancel them before removing the station." });
        _dbContext.PrintStations.Remove(station);
        await _dbContext.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpPost("stations/{stationKey}/test")]
    public async Task<IActionResult> TestStation(string stationKey, TestStationRequest request, CancellationToken ct)
    {
        var access = await ResolveRestaurantAsync(request.RestaurantId, ct);
        if (access.Error != null) return access.Error;
        var station = await Stations(access.RestaurantId).SingleOrDefaultAsync(
            s => s.Mode == "PrintBridge" && s.StationKey == stationKey.Trim().ToLowerInvariant(), ct);
        if (station == null) return NotFound();
        if (station.BridgeDeviceId == null) return Conflict(new { code = "device_required", message = "Assign a paired Print Bridge device to this station before sending a test ticket." });
        if (station.PendingTestId != null && station.LastTestStatus is "Pending" or "Claimed")
            return Conflict(new { code = "test_already_pending", message = "A test ticket is already waiting for the Print Bridge on this station." });
        var now = DateTime.UtcNow;
        station.PendingTestId = Guid.NewGuid();
        station.PendingTestRequestedAt = station.UpdatedAt = now;
        station.PendingTestRequestedByUserId = StaffId;
        station.LastTestStatus = "Pending";
        station.LastTestError = null;
        await _dbContext.SaveChangesAsync(ct);
        return Ok(new { testId = station.PendingTestId, station.StationKey, requestedAt = now, station = MapStation(station, null, now) });
    }

    [AllowAnonymous, EnableRateLimiting(RateLimitPolicies.Authentication), HttpPost("agent/pair")]
    public async Task<IActionResult> Pair(PairRequest request, CancellationToken ct)
    {
        if (NormalizeRequired(request.Name, 160) is not { } name) return BadRequest();
        var hash = PrintBridgeAuthService.CodeHash(request.PairingCode);
        var now = DateTime.UtcNow;
        var code = await _dbContext.PrintBridgePairingCodes.SingleOrDefaultAsync(c =>
            c.CodeHash == hash && c.UsedAt == null && c.ExpiresAt > now, ct);
        if (code == null) return Unauthorized();
        var restaurant = await _dbContext.Restaurants.FindAsync([code.RestaurantId], ct);
        if (restaurant == null) return Unauthorized();
        var deviceToken = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        var device = new PrintBridgeDevice
        {
            RestaurantId = restaurant.Id, Name = name, TokenPrefix = deviceToken[..8],
            DeviceTokenHash = PrintBridgeAuthService.Hash(deviceToken), CreatedByUserId = code.CreatedByUserId,
            Hostname = NormalizeOptional(request.Hostname, 160), Platform = NormalizeOptional(request.Platform, 80),
            AgentVersion = NormalizeOptional(request.AgentVersion, 40), LocalIpAddress = NormalizeOptional(request.LocalIpAddress, 64)
        };
        _dbContext.PrintBridgeDevices.Add(device);
        code.UsedAt = now;
        code.UsedByDeviceId = device.Id;
        try { await _dbContext.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException) { return Unauthorized(); }
        Response.Headers.CacheControl = "no-store";
        return Ok(new { deviceId = device.Id, device.RestaurantId, restaurantName = restaurant.Name,
            deviceName = name, deviceToken, pollIntervalSeconds = PollSeconds, heartbeatIntervalSeconds = HeartbeatSeconds });
    }

    [AllowAnonymous, HttpPost("agent/heartbeat")]
    public async Task<IActionResult> Heartbeat(HeartbeatRequest request, CancellationToken ct)
    {
        var device = await auth.Authenticate(Request, ct);
        if (device == null) return Unauthorized();
        var now = DateTime.UtcNow;
        device.LastHeartbeatAt = device.UpdatedAt = now;
        device.LastError = NormalizeOptional(request.LastError, 2000);
        device.Hostname = NormalizeOptional(request.Hostname, 160) ?? device.Hostname;
        device.AgentVersion = NormalizeOptional(request.AgentVersion, 40) ?? device.AgentVersion;
        device.LocalIpAddress = NormalizeOptional(request.LocalIpAddress, 64) ?? device.LocalIpAddress;
        var stations = await Assigned(device).ToListAsync(ct);
        foreach (var station in stations)
        {
            station.LastSeenAt = now;
            var status = request.StationStatuses?.FirstOrDefault(x => x.StationKey == station.StationKey);
            if (status == null) continue;
            station.PrinterStatus = NormalizeOptional(status.PrinterStatus, 80);
            station.LastError = NormalizeOptional(status.LastError, 2000);
        }
        await _dbContext.SaveChangesAsync(ct);
        return Ok(new { serverTimeUtc = now, deviceId = device.Id, device.RestaurantId, pollIntervalSeconds = PollSeconds,
            heartbeatIntervalSeconds = HeartbeatSeconds, assignedStations = stations.Select(s => MapStation(s, null, now)) });
    }

    [AllowAnonymous, HttpPost("agent/jobs/claim")]
    public async Task<IActionResult> ClaimJobs(BridgeClaimRequest request, CancellationToken ct)
    {
        await using var tx = _dbContext.Database.IsRelational()
            ? await _dbContext.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct) : null;
        var device = await auth.Authenticate(Request, ct);
        if (device == null) return Unauthorized();
        var now = DateTime.UtcNow;
        await Sweep(device.RestaurantId, now, ct);
        var stations = await Assigned(device).OrderBy(s => s.StationKey).ToListAsync(ct);
        List<BridgeTestTicketResponse> testTickets = [];
        foreach (var station in stations)
        {
            if (station.AutoPrintEnabled) await Enqueue(station, now, ct);
            if (station.PendingTestId is not Guid testId || station.LastTestStatus != "Pending") continue;
            var payload = Renderer.RenderTestTicket(station);
            testTickets.Add(new(testId, station.StationKey, station.PrinterHost!, station.PrinterPort ?? 0,
                payload.Bytes, payload.PayloadSha256, station.Transport));
            station.LastTestStatus = "Claimed";
        }
        await _dbContext.SaveChangesAsync(ct);

        List<BridgeClaimedJobResponse> jobs = [];
        var stationIds = stations.Select(s => s.Id).ToArray();
        var enabled = stations.Where(s => s.AutoPrintEnabled).Select(s => s.Id).ToArray();
        var candidates = await BuildJobQuery().Where(j => j.RestaurantId == device.RestaurantId &&
            j.TargetStationId.HasValue && stationIds.Contains(j.TargetStationId.Value) &&
            (j.Trigger != PrintJobTrigger.Automatic || enabled.Contains(j.TargetStationId.Value)) &&
            (j.State == PrintJobState.Pending || (j.State == PrintJobState.Claimed && j.LeaseExpiresAt <= now) ||
             (j.State == PrintJobState.Failed && (j.NextAttemptAt == null || j.NextAttemptAt <= now))))
            .OrderBy(j => j.NextAttemptAt ?? j.CreatedAt).ThenBy(j => j.Id)
            .Take(Math.Clamp(request.MaxJobs, 1, 10)).ToListAsync(ct);
        foreach (var job in candidates)
        {
            var station = stations.Single(s => s.Id == job.TargetStationId);
            var ticket = await Ticket(job.Order, station, job.TicketRevision, job.Trigger == PrintJobTrigger.Reprint, ct);
            if (ticket == null)
            {
                job.State = PrintJobState.Cancelled;
                job.LastStatusDetail = "No matching items for this station.";
                job.UpdatedAt = now;
                ClearJobLease(job);
                continue;
            }
            var payload = Renderer.RenderKitchenTicket(ticket);
            Claim(job, station, now);
            job.PayloadSha256 = payload.PayloadSha256;
            jobs.Add(new(job.Id, job.LeaseToken!.Value, job.LeaseExpiresAt!.Value, job.OrderId,
                station.StationKey, station.PrinterHost!, station.PrinterPort ?? 0, payload.Bytes, payload.PayloadSha256, station.Transport));
        }
        await _dbContext.SaveChangesAsync(ct);
        var counts = await GetOpenCountsAsync(device.RestaurantId, ct);
        if (tx != null) await tx.CommitAsync(ct);
        return Ok(new { serverTimeUtc = now, deviceId = device.Id, device.RestaurantId,
            unknownNeedsManualCheckCount = counts.Unknown, jobs, testTickets });
    }

    [AllowAnonymous, HttpPost("agent/jobs/{jobId:guid}/status")]
    public async Task<IActionResult> Status(Guid jobId, BridgeJobStatus request, CancellationToken ct)
    {
        var device = await auth.Authenticate(Request, ct);
        if (device == null) return Unauthorized();
        var job = await _dbContext.PrintJobs.SingleOrDefaultAsync(j => j.Id == jobId && j.RestaurantId == device.RestaurantId, ct);
        if (job?.TargetStationId == null) return NotFound();
        var station = await Assigned(device).SingleOrDefaultAsync(s => s.Id == job.TargetStationId, ct);
        if (station == null) return NotFound();
        var now = DateTime.UtcNow;
        bool match = job.LeaseToken == request.LeaseToken || job.LastLeaseToken == request.LeaseToken ||
            (request.TransportAttemptId.HasValue && job.TransportAttemptId == request.TransportAttemptId);
        IActionResult Result(bool idempotent) => Ok(new { jobId, state = job.State.ToString(), idempotent, job.UpdatedAt });
        if (!match || (request.Status != "Completed" && job.State != PrintJobState.UnknownNeedsManualCheck &&
            request.LeaseToken != job.LeaseToken)) return Conflict(new { code = "print_job_lease_lost" });
        if (request.Status == "Completed" && job.State == PrintJobState.Completed ||
            request.Status == "UnknownNeedsManualCheck" && job.State == PrintJobState.UnknownNeedsManualCheck)
            return Result(true);
        job.LastStatusDetail = NormalizeOptional(request.Detail, 2000);
        job.UpdatedAt = now;
        switch (request.Status)
        {
            case "Sending":
                if (job.State != PrintJobState.Claimed || job.LeaseToken != request.LeaseToken || !(job.LeaseExpiresAt > now))
                    return Conflict(new { code = "print_job_lease_lost" });
                job.State = PrintJobState.Sending;
                job.SendStartedAt = now;
                job.TransportAttemptId = request.TransportAttemptId ?? job.TransportAttemptId ?? Guid.NewGuid();
                job.LeaseExpiresAt = now.Add(JobLeaseDuration);
                break;
            case "Completed":
                if (job.State is not (PrintJobState.Sending or PrintJobState.PrinterResponded or
                    PrintJobState.SpoolAccepted or PrintJobState.UnknownNeedsManualCheck or PrintJobState.Claimed))
                    return Conflict();
                job.State = PrintJobState.Completed;
                job.CompletedAt = station.LastSuccessfulPrintAt = now;
                job.LastError = station.LastError = null;
                job.NextAttemptAt = null;
                ClearJobLease(job);
                break;
            case "Failed":
                if (job.State != PrintJobState.Claimed || request.BytesSent is not (null or 0)) return Conflict();
                job.LastError = station.LastError = NormalizeOptional(request.Error, 2000) ?? "TCP connection failed.";
                job.State = job.Attempts >= MaximumAutomaticAttempts ? PrintJobState.DeadLetter : PrintJobState.Failed;
                job.NextAttemptAt = job.State == PrintJobState.Failed ? now.AddSeconds(CalculateRetryDelaySeconds(job.Attempts)) : null;
                ClearJobLease(job);
                break;
            case "UnknownNeedsManualCheck":
                if (job.State is not (PrintJobState.Sending or PrintJobState.Claimed)) return Conflict();
                Unknown(job, now, request.Error);
                station.LastError = job.LastError;
                break;
            default: return BadRequest();
        }
        station.LastSeenAt = station.UpdatedAt = now;
        try { await _dbContext.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException) { return StatusCode(StatusCodes.Status503ServiceUnavailable); }
        return Result(false);
    }

    [AllowAnonymous, HttpPost("agent/tests/{testId:guid}/status")]
    public async Task<IActionResult> TestStatus(Guid testId, BridgeTestStatus request, CancellationToken ct)
    {
        var device = await auth.Authenticate(Request, ct);
        if (device == null) return Unauthorized();
        if (request.Status is not ("Completed" or "Failed" or "UnknownNeedsManualCheck")) return BadRequest();
        var station = await Assigned(device).SingleOrDefaultAsync(s => s.PendingTestId == testId, ct);
        if (station == null) return NotFound();
        station.LastTestAt = station.UpdatedAt = DateTime.UtcNow;
        station.LastTestStatus = request.Status;
        station.LastTestError = NormalizeOptional(request.Error, 2000);
        station.PendingTestId = null;
        await _dbContext.SaveChangesAsync(ct);
        return Ok(new { testId, request.Status, station.UpdatedAt });
    }
}
