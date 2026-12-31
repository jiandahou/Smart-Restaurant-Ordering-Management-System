using System.Data;
using System.Text.Json;
using DineFlow.Api.Contracts.Printing;
using DineFlow.Api.Services.Printing;
using DineFlow.Infrastructure.Identity;
using DineFlow.Infrastructure.Persistence;
using DineFlow.Infrastructure.Printing;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace DineFlow.Api.Controllers;

[ApiController]
[AllowAnonymous]
[Route("api/printing/star-cloudprnt/{token?}")]
public sealed class StarCloudPrntEndpointController(AppDbContext db, UserManager<ApplicationUser> users,
    IEscPosRasterRenderer renderer, StarCloudPrntAuthService auth) : PrintingControllerBase(db, users, renderer)
{
    private static readonly CloudPrntAction[] Info =
        [new("ClientType"), new("ClientVersion"), new("GetPollInterval"), new("Encodings")];

    [HttpPost]
    public Task<IActionResult> Poll([FromBody] CloudPrntPoll? poll, CancellationToken ct) =>
        Execute(poll?.PrinterMac, (s, now) => poll == null
            ? Task.FromResult<IActionResult>(BadRequest()) : Offer(s, poll, now, ct), ct);

    [HttpGet]
    public Task<IActionResult> Get(CancellationToken ct) =>
        Execute(null, (s, now) => Fetch(s, now, ct), ct);

    [HttpDelete]
    public Task<IActionResult> Delete(CancellationToken ct) =>
        Execute(null, (s, now) => Confirm(s, now, ct), ct);

    // Only return a file after commit. Retry whole aborted transactions with a fresh snapshot,
    // never a commit of uncertain outcome or an HTTP write.
    private async Task<IActionResult> Execute(string? printerMac,
        Func<PrintStation, DateTime, Task<IActionResult>> action, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        for (int attempt = 0; ; attempt++)
        {
            try
            {
                await using var tx = _dbContext.Database.IsRelational()
                    ? await _dbContext.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct) : null;
                var station = await auth.Authenticate(HttpContext, ct);
                if (station == null) return Unauthorized();
                if (station.CloudPrntLockMac && station.CloudPrntPrinterMac is { } pinned &&
                    Request.Query["mac"].Append(printerMac).Any(m =>
                        m != null && StarCloudPrntStatusParser.NormalizeMac(m) != pinned))
                    return StatusCode(403);
                var result = await action(station, DateTime.UtcNow);
                await _dbContext.SaveChangesAsync(ct);
                if (tx != null) await tx.CommitAsync(ct);
                if (result is FileContentResult { ContentType: "image/png" })
                {
                    Response.Headers["X-Star-Cut"] = station.CutPaper ? "partial; feed=true" : "none; feed=true";
                    if (station.BeepOnPrint) Response.Headers["X-Star-Buzzerstartpattern"] = "1";
                    Response.Headers["X-Star-CashDrawer"] = station.OpenCashDrawer ? "start" : "none";
                }
                return result;
            }
            catch (Exception ex) when (ex is DbUpdateConcurrencyException ||
                ex.GetBaseException() is PostgresException { SqlState: "40001" or "40P01" or "23505" })
            {
                if (attempt >= 5) return Conflict();
                _dbContext.ChangeTracker.Clear();
                await Task.Delay(Random.Shared.Next(5, 20) << attempt, ct);
            }
        }
    }

    private static string[] Media(PrintStation s, CloudPrntPoll poll)
    {
        string[]? types = poll.MediaTypes;
        foreach (var action in poll.ClientAction ?? [])
        {
            if (action?.Result is not { } value) continue;
            switch (action.Request?.Trim().ToLowerInvariant())
            {
                case "clienttype": s.CloudPrntModel = NormalizeOptional(value, 120); break;
                case "clientversion": s.CloudPrntFirmwareVersion = NormalizeOptional(value, 120); break;
                case "getpollinterval" when int.TryParse(value, out int seconds) && seconds > 0:
                    s.CloudPrntPollIntervalSeconds = seconds;
                    break;
                case "encodings" when types is not { Length: > 0 }: types = value.Split(';', ','); break;
            }
        }
        if (types != null)
            s.CloudPrntMediaTypesJson = JsonSerializer.Serialize(types.Where(t => !string.IsNullOrWhiteSpace(t))
                .Select(t => t.Trim().ToLowerInvariant()).Distinct().ToArray());
        var reported = JsonSerializer.Deserialize<string[]>(s.CloudPrntMediaTypesJson) ?? [];
        return StarCloudPrntAuthService.MediaTypes.Where(t => reported.Length == 0 || reported.Contains(t)).ToArray();
    }

    private async Task<IActionResult> Offer(PrintStation s, CloudPrntPoll poll, DateTime now, CancellationToken ct)
    {
        ExpireStaleCloudPrntTest(s, now);
        s.CloudPrntPrinterMac ??= StarCloudPrntStatusParser.NormalizeMac(poll.PrinterMac)
            ?? StarCloudPrntStatusParser.NormalizeMac(Request.Query["mac"]);
        s.CloudPrntStatusCode = NormalizeOptional(poll.StatusCode, 64);
        s.CloudPrntRawStatus = NormalizeOptional(poll.Status, 128);
        var status = StarCloudPrntStatusParser.Parse(s.CloudPrntStatusCode, s.CloudPrntRawStatus, poll.PrintingInProgress == true);
        s.CloudPrntPaperLow = status.PaperLow;
        s.CloudPrntPaperEmpty = status.PaperEmpty;
        s.CloudPrntCoverOpen = status.CoverOpen;
        s.CloudPrntCutterError = status.CutterError;
        s.CloudPrntPaperJam = status.PaperJam;
        s.CloudPrntPrintingInProgress = status.PrintingInProgress;
        s.PrinterStatus = status.Summary;
        s.LastSeenAt = s.CloudPrntLastPollAt = s.UpdatedAt = now;
        var media = Media(s, poll);
        s.LastError = media.Length == 0 ? "Incompatible printer media. Requires image/png or application/vnd.star.starprnt."
            : !status.IsReadyToPrint && status.Summary != "Printing" ? status.Summary : null;
        CloudPrntAction[]? info = null;
        if (s.CloudPrntModel == null || s.CloudPrntFirmwareVersion == null || s.CloudPrntPollIntervalSeconds == null ||
            s.CloudPrntMediaTypesJson == "[]" || s.CloudPrntInfoRequestedAt == null || s.CloudPrntInfoRequestedAt < now.AddMinutes(-10))
        {
            info = Info;
            s.CloudPrntInfoRequestedAt = now;
        }
        IActionResult Reply(string? token = null) =>
            Ok(new CloudPrntOffer(token != null, token, token == null ? null : media, info));

        await Sweep(s.RestaurantId, now, ct);
        if (s.AutoPrintEnabled) await Enqueue(s, now, ct);
        await _dbContext.SaveChangesAsync(ct);
        var jobs = _dbContext.PrintJobs.Where(j => j.TargetStationId == s.Id);
        if (media.Length == 0 || !status.IsReadyToPrint || s.LastTestStatus == "Sending" ||
            await jobs.AnyAsync(j => j.LeaseExpiresAt > now && (j.State == PrintJobState.Sending ||
                j.State == PrintJobState.SpoolAccepted || j.State == PrintJobState.PrinterResponded), ct))
            return Reply();

        var lease = await jobs.Where(j => j.State == PrintJobState.Claimed && j.LeaseExpiresAt > now)
            .Select(j => j.LeaseToken).FirstOrDefaultAsync(ct);
        if (lease.HasValue) return Reply(lease.Value.ToString("N"));
        if (s.PendingTestId is Guid id && s.LastTestStatus is "Pending" or "Claimed")
        {
            s.LastTestStatus = "Claimed";
            return Reply($"test_{id:N}");
        }

        while (true)
        {
            var job = await BuildJobQuery().Where(j => j.TargetStationId == s.Id &&
                (s.AutoPrintEnabled || j.Trigger != PrintJobTrigger.Automatic) &&
                (j.State == PrintJobState.Pending || (j.State == PrintJobState.Failed && (j.NextAttemptAt == null || j.NextAttemptAt <= now)) ||
                (j.State == PrintJobState.Claimed && j.LeaseExpiresAt <= now)))
                .OrderBy(j => j.CreatedAt).ThenBy(j => j.Id).FirstOrDefaultAsync(ct);
            if (job == null) return Reply();
            if (await Ticket(job.Order, s, job.TicketRevision, job.Trigger == PrintJobTrigger.Reprint, ct) != null)
            {
                Claim(job, s, now);
                return Reply(job.LeaseToken!.Value.ToString("N"));
            }
            Cancel(job, now);
            await _dbContext.SaveChangesAsync(ct);
        }
    }

    private static void Cancel(PrintJob job, DateTime now)
    {
        job.State = PrintJobState.Cancelled;
        job.LastStatusDetail = "No matching items for this station.";
        job.UpdatedAt = now;
        ClearJobLease(job);
    }

    private string JobToken => Request.Query["token"].FirstOrDefault() ?? Request.Headers["X-Star-Token"].ToString();

    private async Task<IActionResult> Fetch(PrintStation s, DateTime now, CancellationToken ct)
    {
        var type = Request.Query["type"].FirstOrDefault()?.Split(';')[0].Trim().ToLowerInvariant();
        if (type == null)
        {
            type = !Request.Headers.ContainsKey("Accept") ? "image/png" : Request.GetTypedHeaders().Accept?
                .Where(a => a.Quality != 0).OrderByDescending(a => a.Quality ?? 1)
                .Select(a => a.MediaType.Value?.ToLowerInvariant()).FirstOrDefault(StarCloudPrntAuthService.MediaTypes.Contains);
        }
        if (type == null || !StarCloudPrntAuthService.MediaTypes.Contains(type)) return StatusCode(415);
        bool png = type == "image/png";
        RasterPayload payload;
        if (s.PendingTestId is Guid id && JobToken == $"test_{id:N}")
        {
            if (s.LastTestStatus is not ("Pending" or "Claimed")) return Conflict();
            s.LastTestStatus = "Sending";
            s.PendingTestRequestedAt = s.UpdatedAt = now;
            payload = png ? new(Renderer.RenderTestTicketPng(s)) : Renderer.RenderTestTicketStarPrnt(s);
        }
        else
        {
            if (!Guid.TryParse(JobToken, out var token)) return NotFound();
            var job = await BuildJobQuery().SingleOrDefaultAsync(j => j.TargetStationId == s.Id && j.LeaseToken == token, ct);
            if (job == null) return NotFound();
            if (job.State != PrintJobState.Claimed || !(job.LeaseExpiresAt > now)) return Conflict();
            var ticket = await Ticket(job.Order, s, job.TicketRevision, job.Trigger == PrintJobTrigger.Reprint, ct);
            if (ticket == null)
            {
                Cancel(job, now);
                return Conflict();
            }
            payload = png ? new(Renderer.RenderTicketPng(ticket)) : Renderer.RenderStarPrntRaster(ticket);
            job.State = PrintJobState.Sending;
            job.SendStartedAt = job.UpdatedAt = now;
            job.TransportAttemptId = Guid.NewGuid();
            job.LeaseExpiresAt = now.Add(JobLeaseDuration);
            job.PayloadSha256 = payload.PayloadSha256;
            job.LastStatusDetail = "Sending to Star CloudPRNT.";
        }
        return File(payload.Bytes, type);
    }

    private async Task<IActionResult> Confirm(PrintStation s, DateTime now, CancellationToken ct)
    {
        var raw = NormalizeOptional(Request.Query["code"], 1900);
        var code = StarCloudPrntStatusParser.Code(raw);
        bool success = code is >= 200 and < 300;
        var error = $"Star CloudPRNT: {raw ?? "missing code"}";
        if (s.PendingTestId is Guid id && JobToken == $"test_{id:N}")
        {
            s.LastTestStatus = success ? "Completed" :
                s.LastTestStatus == "Sending" && code is not (510 or 520) ? "UnknownNeedsManualCheck" : "Failed";
            s.LastTestError = success ? null : error;
            s.PendingTestId = null;
            s.LastTestAt = s.UpdatedAt = now;
            if (success) s.LastSuccessfulPrintAt = now;
            return Ok();
        }

        if (!Guid.TryParse(JobToken, out var token)) return NotFound();
        var job = await _dbContext.PrintJobs.SingleOrDefaultAsync(j => j.TargetStationId == s.Id &&
            (j.LeaseToken == token || j.LastLeaseToken == token), ct);
        if (job == null) return NotFound();
        if (job.State is not (PrintJobState.Claimed or PrintJobState.Sending or PrintJobState.SpoolAccepted
            or PrintJobState.PrinterResponded) && !(success && job.State == PrintJobState.UnknownNeedsManualCheck))
            return Ok(new { idempotent = true });

        job.UpdatedAt = now;
        job.NextAttemptAt = null;
        if (success)
        {
            job.State = PrintJobState.Completed;
            job.CompletedAt = s.LastSuccessfulPrintAt = s.UpdatedAt = now;
            job.LastStatusDetail = "Confirmed by Star CloudPRNT.";
            job.LastError = s.LastError = null;
        }
        else if (code == 510 || job.State == PrintJobState.Claimed || (code == 520 && job.State == PrintJobState.Sending))
        {
            job.State = code == 510 || job.Attempts >= MaximumAutomaticAttempts ? PrintJobState.DeadLetter : PrintJobState.Failed;
            if (job.State == PrintJobState.Failed) job.NextAttemptAt = now.AddSeconds(CalculateRetryDelaySeconds(job.Attempts));
            job.LastError = job.LastStatusDetail = error;
        }
        else Unknown(job, now, error);
        ClearJobLease(job);
        return Ok();
    }
}
