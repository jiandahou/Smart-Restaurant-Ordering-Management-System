using System.Data;
using System.Security.Claims;
using DineFlow.Api.Authorization;
using DineFlow.Api.Contracts.Printing;
using DineFlow.Infrastructure.Identity;
using DineFlow.Infrastructure.Persistence;
using DineFlow.Infrastructure.Printing;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Controllers;

[ApiController]
[Route("api/printing")]
[Authorize(Policy = AuthorizationPolicies.StaffApi)]
public class PrintingController : PrintingControllerBase
{
    private const int MaximumClaimSize = 10;

    private static readonly TimeSpan StationLeaseDuration = TimeSpan.FromSeconds(45);

    /// <summary>
    /// How long a station may be silent before the tickets it owns go back into the pool.
    /// </summary>
    /// <remarks>
    /// <para>
    /// A job keeps the station that last handled it, and the claim offers a job only to its own
    /// station or to none. A station is per-browser, so closing a tab retires one for good — and the
    /// tickets it owned became unclaimable by every other station in the kitchen. One sat Pending for
    /// a week beside a working printer, with no button to press: Retry only shows on a failed job,
    /// and this one was Pending.
    /// </para>
    /// <para>
    /// Generous next to the forty-five second lease, because the cost of being wrong runs one way. A
    /// station that is merely slow reclaims its own job on its next poll; one that is gone must not
    /// take a ticket with it.
    /// </para>
    /// </remarks>
    private static readonly TimeSpan AbandonedStationAfter = TimeSpan.FromMinutes(5);

    public PrintingController(AppDbContext db, UserManager<ApplicationUser> users, IEscPosRasterRenderer renderer)
        : base(db, users, renderer) { }

    [HttpPost("raster/test-ticket")]
    public async Task<ActionResult<RasterTestTicketResponse>> RasterTestTicket(
        RasterTestTicketRequest request, CancellationToken ct)
    {
        if (request.PaperWidthMm is not (58 or 80))
            return BadRequest(new { message = "paperWidthMm must be 58 or 80." });

        // A generic sample has no restaurant data and needs no saved station.
        if (request.RestaurantId.HasValue)
        {
            var access = await ResolveRestaurantAsync(request.RestaurantId, ct);
            if (access.Error != null) return access.Error;
        }

        List<string> lines =
        [
            NormalizeOptional(request.Title, 120) ?? "DineFlow Android Test",
            "TEST",
            $"English raster test · {request.PaperWidthMm} mm",
            "中文热敏光栅打印测试"
        ];
        if (NormalizeOptional(request.Subtitle, 160) is { } subtitle) lines.Add(subtitle);
        if (NormalizeOptional(request.TransportLabel, 255) is { } label) lines.Add(label);
        var payload = Renderer.RenderKitchenTicket(new RasterTicket(request.PaperWidthMm, lines,
            request.CutPaper, request.BeepOnPrint, request.OpenCashDrawer));
        Response.Headers.CacheControl = "no-store";
        return Ok(new RasterTestTicketResponse(payload.Bytes, payload.PayloadSha256,
            request.PaperWidthMm, payload.Bytes.Length));
    }

    [HttpPut("stations/{stationKey}")]
    public async Task<ActionResult<PrintStationResponse>> UpsertStation(
        string stationKey,
        UpsertPrintStationRequest request,
        CancellationToken cancellationToken)
    {
        var normalizedStationKey = NormalizeRequired(stationKey, 120);
        var bodyStationKey = NormalizeRequired(request.StationKey, 120);
        var clientInstanceId = NormalizeOptional(request.ClientInstanceId, 120);
        if (normalizedStationKey is null || bodyStationKey is null ||
            !string.Equals(normalizedStationKey, bodyStationKey, StringComparison.Ordinal))
        {
            return BadRequest(new { message = "The station key is missing or does not match the route." });
        }

        var access = await ResolveRestaurantAsync(request.RestaurantId, cancellationToken);
        if (access.Error is not null) return access.Error;

        var now = DateTime.UtcNow;
        var becameEnabled = false;
        var station = await _dbContext.PrintStations
            .SingleOrDefaultAsync(
                item => item.RestaurantId == access.RestaurantId && item.StationKey == normalizedStationKey,
                cancellationToken);

        if (IsStationTargeted(station)) return Conflict();
        if (station is null)
        {
            station = new PrintStation
            {
                Id = Guid.NewGuid(),
                RestaurantId = access.RestaurantId,
                StationKey = normalizedStationKey,
                Name = NormalizeOptional(request.Name, 160) ?? "Kitchen printer",
                AutoPrintEnabled = request.AutoPrintEnabled,
                AutoPrintEnabledAt = request.AutoPrintEnabled ? now : null,
                CreatedAt = now,
                UpdatedAt = now
            };
            _dbContext.PrintStations.Add(station);
            becameEnabled = request.AutoPrintEnabled;
        }
        else
        {
            if (!station.AutoPrintEnabled && request.AutoPrintEnabled)
            {
                station.AutoPrintEnabledAt = now;
                becameEnabled = true;
            }
            else if (station.AutoPrintEnabled && !request.AutoPrintEnabled)
            {
                station.AutoPrintEnabledAt = null;
                if (clientInstanceId is not null &&
                    string.Equals(station.LeaseOwner, clientInstanceId, StringComparison.Ordinal))
                {
                    station.LeaseOwner = null;
                    station.LeaseExpiresAt = null;
                }
            }

            station.AutoPrintEnabled = request.AutoPrintEnabled;
            station.Name = NormalizeOptional(request.Name, 160) ?? station.Name;
            station.UpdatedAt = now;
        }

        station.LastSeenAt = now;
        station.QzStatus = NormalizeOptional(request.QzStatus, 40);
        station.PrinterStatus = NormalizeOptional(request.PrinterStatus, 80);
        station.PrinterName = NormalizeOptional(request.PrinterName, 240);
        station.ConnectionType = NormalizeOptional(request.ConnectionType, 80);
        station.QzVersion = NormalizeOptional(request.QzVersion, 40);
        station.LastError = NormalizeOptional(request.LastError, 2_000);

        // Persist the "do not print historical stock" baseline at the moment the
        // switch is enabled. Unlike a component useRef/localStorage first scan,
        // this survives refreshes and other computers. Orders that are not yet
        // actionable (for example unpaid online orders) are intentionally not
        // suppressed; when they become paid later they receive a real print job.
        if (becameEnabled)
        {
            await Enqueue(station, now, cancellationToken, baseline: true);
        }

        await _dbContext.SaveChangesAsync(cancellationToken);
        return Ok(MapStation(station, clientInstanceId, now));
    }

    [HttpPost("jobs/claim")]
    public async Task<ActionResult<ClaimPrintJobsResponse>> ClaimJobs(
        ClaimPrintJobsRequest request,
        CancellationToken cancellationToken)
    {
        var stationKey = NormalizeRequired(request.StationKey, 120);
        var clientInstanceId = NormalizeRequired(request.ClientInstanceId, 120);
        if (stationKey is null || clientInstanceId is null)
        {
            return BadRequest(new { message = "stationKey and clientInstanceId are required." });
        }

        var access = await ResolveRestaurantAsync(request.RestaurantId, cancellationToken);
        if (access.Error is not null) return access.Error;

        var maxJobs = Math.Clamp(request.MaxJobs, 1, MaximumClaimSize);
        var now = DateTime.UtcNow;

        await using var transaction = _dbContext.Database.IsRelational()
            ? await _dbContext.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken) : null;

        var station = await _dbContext.PrintStations
            .SingleOrDefaultAsync(
                item => item.RestaurantId == access.RestaurantId && item.StationKey == stationKey,
                cancellationToken);

        if (IsStationTargeted(station)) return Conflict();
        if (station is null)
        {
            return NotFound(new
            {
                message = "Print station is not registered. Save printer settings before claiming jobs."
            });
        }

        if (station.LeaseExpiresAt > now &&
            !string.Equals(station.LeaseOwner, clientInstanceId, StringComparison.Ordinal))
        {
            return Conflict(new
            {
                code = "station_lease_held",
                message = "Another browser tab or computer currently owns this print station.",
                leaseExpiresAt = station.LeaseExpiresAt
            });
        }

        station.LeaseOwner = clientInstanceId;
        station.LeaseExpiresAt = now.Add(StationLeaseDuration);
        station.LastSeenAt = now;
        station.UpdatedAt = now;

        if (station.AutoPrintEnabled && station.AutoPrintEnabledAt is not null)
        {
            await Enqueue(station, now, cancellationToken);
            await _dbContext.SaveChangesAsync(cancellationToken);
        }

        await Sweep(access.RestaurantId, now, cancellationToken);
        var abandonedBefore = now - AbandonedStationAfter;

        var jobs = await BuildJobQuery()
            .Where(job => job.TargetStationId == null && job.TargetStationKey == null)
            .Where(job => job.RestaurantId == access.RestaurantId)
            .Where(job =>
                job.StationId == null
                || job.StationId == station.Id
                // Owned by a station that has stopped polling: the ticket is nobody's now, and
                // leaving it there means no printer in the building can pick it up.
                || job.Station!.LastSeenAt == null
                || job.Station.LastSeenAt < abandonedBefore)
            .Where(job => station.AutoPrintEnabled || job.Trigger != PrintJobTrigger.Automatic)
            .Where(job =>
                job.State == PrintJobState.Pending ||
                (job.State == PrintJobState.Failed && (job.NextAttemptAt == null || job.NextAttemptAt <= now)) ||
                (job.State == PrintJobState.Claimed && job.LeaseExpiresAt <= now))
            .Where(job => job.State == PrintJobState.Claimed || job.Attempts < MaximumAutomaticAttempts || job.Trigger != PrintJobTrigger.Automatic)
            .OrderBy(job => job.NextAttemptAt ?? job.CreatedAt)
            .ThenBy(job => job.CreatedAt)
            .Take(maxJobs)
            .ToListAsync(cancellationToken);

        foreach (var job in jobs) Claim(job, station, now);

        await _dbContext.SaveChangesAsync(cancellationToken);

        var counts = await GetOpenCountsAsync(access.RestaurantId, cancellationToken);
        if (transaction != null) await transaction.CommitAsync(cancellationToken);

        return Ok(new ClaimPrintJobsResponse
        {
            Station = MapStation(station, clientInstanceId, now),
            Jobs = jobs.Select(MapJob).ToList(),
            UnknownNeedsManualCheckCount = counts.Unknown,
            PendingCount = counts.Pending,
            FailedCount = counts.Failed
        });
    }

    [HttpPost("jobs/{jobId:guid}/status")]
    public async Task<ActionResult<PrintJobResponse>> UpdateJobStatus(
        Guid jobId,
        UpdatePrintJobStatusRequest request,
        CancellationToken cancellationToken)
    {
        if (!Enum.TryParse<PrintJobState>(request.Status, true, out var requestedState) ||
            !Enum.IsDefined(requestedState) || requestedState is PrintJobState.Pending or PrintJobState.Claimed)
        {
            return BadRequest(new
            {
                message = "Unsupported print status.",
                allowedValues = new[]
                {
                    "Sending", "SpoolAccepted", "PrinterResponded", "Completed",
                    "Failed", "DeadLetter", "Cancelled", "UnknownNeedsManualCheck"
                }
            });
        }

        var job = await BuildJobQuery()
            .SingleOrDefaultAsync(item => item.Id == jobId, cancellationToken);
        if (job is null) return NotFound(new { message = "Print job not found." });

        var access = await ResolveRestaurantAsync(job.RestaurantId, cancellationToken);
        if (access.Error is not null) return access.Error;

        if (job.TargetStationKey != null || job.LeaseToken is null || job.LeaseToken != request.LeaseToken ||
            job.LeaseExpiresAt < DateTime.UtcNow)
        {
            return Conflict(new
            {
                code = "print_job_lease_lost",
                message = "This print job lease has expired or belongs to another station."
            });
        }

        var now = DateTime.UtcNow;
        job.LastStatusDetail = NormalizeOptional(request.Detail, 2_000);
        job.UpdatedAt = now;

        if (requestedState == PrintJobState.UnknownNeedsManualCheck)
        {
            Unknown(job, now, request.Error);
        }
        else if (requestedState == PrintJobState.Failed)
        {
            job.LastError = NormalizeOptional(request.Error, 2_000) ?? "The print attempt failed.";
            if (job.Trigger == PrintJobTrigger.Automatic && job.Attempts >= MaximumAutomaticAttempts)
            {
                job.State = PrintJobState.DeadLetter;
                job.NextAttemptAt = null;
            }
            else
            {
                job.State = PrintJobState.Failed;
                job.NextAttemptAt = now.AddSeconds(CalculateRetryDelaySeconds(job.Attempts));
            }
            ClearJobLease(job);
        }
        else if (requestedState is PrintJobState.Completed or PrintJobState.DeadLetter or PrintJobState.Cancelled)
        {
            job.State = requestedState;
            job.LastError = NormalizeOptional(request.Error, 2_000);
            job.CompletedAt = requestedState == PrintJobState.Completed ? now : null;
            job.NextAttemptAt = null;

            if (requestedState == PrintJobState.Completed && job.StationId.HasValue)
            {
                var station = await _dbContext.PrintStations
                    .SingleOrDefaultAsync(item => item.Id == job.StationId.Value, cancellationToken);
                if (station is not null)
                {
                    station.LastSuccessfulPrintAt = now;
                    station.LastError = null;
                    station.LastSeenAt = now;
                    station.UpdatedAt = now;
                }
            }

            ClearJobLease(job);
        }
        else
        {
            job.State = requestedState;
            if (requestedState == PrintJobState.Sending)
            {
                job.SendStartedAt = now;
                job.TransportAttemptId = request.TransportAttemptId ?? job.TransportAttemptId ?? Guid.NewGuid();
            }
            job.LeaseExpiresAt = now.Add(JobLeaseDuration);
        }

        await _dbContext.SaveChangesAsync(cancellationToken);
        return Ok(MapJob(job));
    }

    [HttpGet("jobs")]
    public async Task<ActionResult<PrintJobListResponse>> GetJobs(
        [FromQuery] Guid? restaurantId,
        [FromQuery] string? state,
        [FromQuery] int take = 100,
        CancellationToken cancellationToken = default)
    {
        var access = await ResolveRestaurantAsync(restaurantId, cancellationToken);
        if (access.Error is not null) return access.Error;

        PrintJobState? parsedState = null;
        if (!string.IsNullOrWhiteSpace(state))
        {
            if (!Enum.TryParse<PrintJobState>(state, true, out var stateValue))
            {
                return BadRequest(new { message = "Unsupported print job state." });
            }
            parsedState = stateValue;
        }

        await Sweep(access.RestaurantId, DateTime.UtcNow, cancellationToken);
        var query = BuildJobQuery()
            .AsNoTracking()
            .Where(job => job.RestaurantId == access.RestaurantId);
        if (parsedState.HasValue)
        {
            query = query.Where(job => job.State == parsedState.Value);
        }

        var jobs = await query
            // Anything still needing attention comes first, before the window is applied. The counts
            // below are taken over every job in the restaurant while this list was only the most
            // recently updated few, so a failure old enough to be pushed out reported as "1 failed"
            // with nothing in the list to show for it — the badge and the list have to describe the
            // same jobs.
            .OrderByDescending(job => job.State == PrintJobState.UnknownNeedsManualCheck)
            .ThenByDescending(job =>
                job.State == PrintJobState.Failed || job.State == PrintJobState.DeadLetter)
            .ThenByDescending(job => job.UpdatedAt)
            .ThenByDescending(job => job.Id)
            .Take(Math.Clamp(take, 1, 200))
            .ToListAsync(cancellationToken);
        var counts = await GetOpenCountsAsync(access.RestaurantId, cancellationToken);

        return Ok(new PrintJobListResponse
        {
            Jobs = jobs.Select(MapJob).ToList(),
            UnknownNeedsManualCheckCount = counts.Unknown,
            PendingCount = counts.Pending,
            FailedCount = counts.Failed,
            DeadLetterCount = counts.DeadLetter
        });
    }

    [HttpPost("orders/{orderId:guid}/reprint")]
    public async Task<ActionResult<PrintJobResponse>> ReprintOrder(
        Guid orderId,
        ReprintOrderRequest request,
        CancellationToken cancellationToken)
    {
        var stationKey = NormalizeRequired(request.StationKey, 120);
        if (stationKey is null) return BadRequest(new { message = "stationKey is required." });

        var order = await _dbContext.Orders
            .Include(item => item.OrderItems)
                .ThenInclude(item => item.SelectedOptions)
            .Include(item => item.Payments)
                .ThenInclude(payment => payment.Refunds)
            .Include(item => item.Customer)
            .Include(item => item.Restaurant)
            .Include(item => item.Table)
            .SingleOrDefaultAsync(item => item.Id == orderId, cancellationToken);
        if (order is null || order.RestaurantId is null)
        {
            return NotFound(new { message = "Order not found or is not assigned to a restaurant." });
        }

        var access = await ResolveRestaurantAsync(order.RestaurantId, cancellationToken);
        if (access.Error is not null) return access.Error;

        var station = await _dbContext.PrintStations.SingleOrDefaultAsync(
            item => item.RestaurantId == order.RestaurantId && item.StationKey == stationKey,
            cancellationToken);
        if (station is null) return NotFound(new { message = "Print station not found." });

        var now = DateTime.UtcNow;
        var job = new PrintJob
        {
            Id = Guid.NewGuid(),
            OrderId = order.Id,
            Order = order,
            RestaurantId = order.RestaurantId.Value,
            TicketRevision = order.TicketRevision,
            DeduplicationKey = $"reprint:{order.Id:N}:{Guid.NewGuid():N}",
            Trigger = PrintJobTrigger.Reprint,
            State = PrintJobState.Pending,
            StationId = station.Id,
            CreatedByUserId = User.FindFirstValue(ClaimTypes.NameIdentifier),
            LastStatusDetail = NormalizeOptional(request.Reason, 2_000) ?? "Manual reprint requested.",
            CreatedAt = now,
            UpdatedAt = now
        };
        if (IsStationTargeted(station))
        {
            if (await _dbContext.PrintJobs.AnyAsync(j =>
                j.OrderId == order.Id &&
                j.TicketRevision == job.TicketRevision &&
                j.TargetStationId == station.Id &&
                j.State == PrintJobState.UnknownNeedsManualCheck, cancellationToken))
            {
                return Conflict(new
                {
                    code = "manual_check_required",
                    message = "An earlier ticket for this order and station has unknown delivery status. Resolve it in Print tasks before reprinting."
                });
            }
            if (await Ticket(order, station, job.TicketRevision, true, cancellationToken) == null)
                return Conflict(new { code = "no_matching_items", message = "This order has no items routed to the selected station." });
        }
        Target(job, station);
        _dbContext.PrintJobs.Add(job);
        await _dbContext.SaveChangesAsync(cancellationToken);
        return Ok(MapJob(job));
    }

    [HttpPost("jobs/{jobId:guid}/retry")]
    public async Task<ActionResult<PrintJobResponse>> RetryJob(
        Guid jobId,
        RetryPrintJobRequest request,
        CancellationToken cancellationToken)
    {
        var job = await BuildJobQuery()
            .SingleOrDefaultAsync(item => item.Id == jobId, cancellationToken);
        if (job is null) return NotFound(new { message = "Print job not found." });

        var access = await ResolveRestaurantAsync(job.RestaurantId, cancellationToken);
        if (access.Error is not null) return access.Error;

        if (job.State is PrintJobState.Sending or PrintJobState.SpoolAccepted or PrintJobState.PrinterResponded)
            return Conflict(new { code = "manual_check_required", message = "This ticket is currently being sent or awaiting confirmation. Check the physical printer before retrying." });
        if (job.State == PrintJobState.UnknownNeedsManualCheck && !request.ConfirmManualReprint)
            return Conflict(new { code = "manual_check_required", message = "Check the physical printer first and confirm before reprinting this ticket." });
        if (request.StationKey != null)
        {
            var station = await FindStation(job.RestaurantId, request.StationKey, cancellationToken);
            if (station == null) return NotFound();
            Target(job, station);
        }
        else if (job.TargetStationKey != null && job.TargetStationId == null) return Conflict();
        job.State = PrintJobState.Pending;
        job.Trigger = PrintJobTrigger.Manual;
        job.Attempts = 0;
        job.NextAttemptAt = null;
        job.LastError = null;
        job.LastStatusDetail = NormalizeOptional(request.Reason, 2_000) ?? "Manual retry requested.";
        job.UpdatedAt = DateTime.UtcNow;
        ClearJobLease(job);

        job.StationId = job.TargetStationId;
        job.LastLeaseToken = job.TransportAttemptId = null;
        job.CompletedAt = job.SendStartedAt = null;
        job.PayloadSha256 = null;
        await _dbContext.SaveChangesAsync(cancellationToken);
        return Ok(MapJob(job));
    }

    private Task<PrintStation?> FindStation(Guid restaurant, string key, CancellationToken ct) =>
        _dbContext.PrintStations.SingleOrDefaultAsync(s => s.RestaurantId == restaurant && s.StationKey == key.Trim(), ct);

    [HttpGet("stations")]
    public async Task<IActionResult> Stations([FromQuery] Guid? restaurantId, CancellationToken ct)
    {
        var access = await ResolveRestaurantAsync(restaurantId, ct);
        if (access.Error != null) return access.Error;
        var stations = await _dbContext.PrintStations.Include(s => s.BridgeDevice)
            .Where(s => s.RestaurantId == access.RestaurantId).OrderBy(s => s.Name).ToListAsync(ct);
        return Ok(new { stations = stations.Select(s => MapStation(s, null, DateTime.UtcNow)) });
    }

    [HttpGet("jobs/{jobId:guid}/raster-preview")]
    public async Task<IActionResult> Preview(Guid jobId, CancellationToken ct)
    {
        var job = await BuildJobQuery().SingleOrDefaultAsync(x => x.Id == jobId, ct);
        if (job == null) return NotFound();
        var access = await ResolveRestaurantAsync(job.RestaurantId, ct);
        if (access.Error != null) return access.Error;
        var station = job.Station ?? new PrintStation { StationRole = job.TargetStationRole ?? "kitchen" };
        var ticket = await Ticket(job.Order, station, job.TicketRevision, job.Trigger == PrintJobTrigger.Reprint, ct);
        if (ticket == null) return Conflict(new { code = "no_matching_items", message = "This order has no items routed to this station." });
        return File(Renderer.RenderPreviewPng(ticket), "image/png");
    }

    [HttpPost("jobs/{jobId:guid}/resolve")]
    public async Task<IActionResult> Resolve(Guid jobId, ResolvePrintJobRequest request, CancellationToken ct)
    {
        var job = await BuildJobQuery().SingleOrDefaultAsync(x => x.Id == jobId, ct);
        if (job == null) return NotFound();
        var access = await ResolveRestaurantAsync(job.RestaurantId, ct);
        if (access.Error != null) return access.Error;
        if (job.State != PrintJobState.UnknownNeedsManualCheck) return Conflict();
        if (request.Action is not ("ConfirmPrinted" or "Reprint" or "Cancel")) return BadRequest();

        var now = DateTime.UtcNow;
        job.ResolvedAt = job.UpdatedAt = now;
        job.ResolvedByUserId = User.FindFirstValue(ClaimTypes.NameIdentifier);
        job.ResolutionNote = NormalizeOptional(request.Note, 2000);
        job.LastStatusDetail = request.Action;
        job.State = request.Action == "ConfirmPrinted" ? PrintJobState.Completed : PrintJobState.Cancelled;
        if (job.State == PrintJobState.Completed)
        {
            job.CompletedAt = now;
            job.LastError = null;
            if (job.Station != null) job.Station.LastSuccessfulPrintAt = now;
        }
        PrintJob? reprint = null;
        if (request.Action == "Reprint")
        {
            var station = request.StationKey == null ? job.Station : await FindStation(job.RestaurantId, request.StationKey, ct);
            if (station == null) return NotFound(new { message = "Select an available station." });
            if (IsStationTargeted(station) && await Ticket(job.Order, station, job.TicketRevision, true, ct) == null)
                return Conflict(new { code = "no_matching_items" });
            reprint = new PrintJob
            {
                RestaurantId = job.RestaurantId, Order = job.Order, OrderId = job.OrderId,
                Trigger = PrintJobTrigger.Reprint, TicketRevision = job.TicketRevision,
                DeduplicationKey = $"reprint:{job.OrderId:N}:{Guid.NewGuid():N}",
                CreatedByUserId = job.ResolvedByUserId, LastStatusDetail = job.ResolutionNote
            };
            Target(reprint, station);
            _dbContext.PrintJobs.Add(reprint);
        }
        try { await _dbContext.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException) { return Conflict(); }
        return Ok(new { resolvedJob = MapJob(job), reprintJob = reprint == null ? null : MapJob(reprint) });
    }
}
