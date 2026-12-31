using System.Security.Claims;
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
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Controllers;

[ApiController]
[Route("api/printing/cloudprnt")]
[Authorize(Policy = AuthorizationPolicies.StaffApi)]
public sealed class StarCloudPrntController(AppDbContext db, UserManager<ApplicationUser> users,
    IEscPosRasterRenderer renderer) : PrintingControllerBase(db, users, renderer)
{
    private IQueryable<PrintStation> Stations(Guid restaurant) => _dbContext.PrintStations
        .Where(s => s.RestaurantId == restaurant && s.Mode == "StarCloudPrnt");

    private string? ServerUrl(string? path) => path == null ? null :
        $"{Request.Scheme}://{Request.Host}{Request.PathBase}{path}";

    [HttpGet("overview")]
    public async Task<IActionResult> Overview(Guid? restaurantId, CancellationToken ct)
    {
        var access = await ResolveRestaurantAsync(restaurantId, ct);
        if (access.Error != null) return access.Error;
        var now = DateTime.UtcNow;
        var stations = await Stations(access.RestaurantId).AsNoTracking().OrderBy(s => s.Name).ToListAsync(ct);
        return Ok(new { stations = stations.Select(s => MapStation(s, null, now)),
            supportedMediaTypes = StarCloudPrntAuthService.MediaTypes });
    }

    [HttpPut("stations/{stationKey}")]
    public async Task<IActionResult> Upsert(string stationKey, CloudPrntStationRequest request, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        var access = await ResolveRestaurantAsync(request.RestaurantId, ct);
        if (access.Error != null) return access.Error;
        var key = NormalizeRequired(stationKey, 120)?.ToLowerInvariant();
        var name = NormalizeRequired(request.Name, 160);
        var role = request.StationRole.Trim().ToLowerInvariant().Replace(' ', '-').Replace('_', '-');
        var mac = StarCloudPrntStatusParser.NormalizeMac(request.PrinterMac);
        if (key == null || key.Contains(':') || key != request.StationKey.Trim().ToLowerInvariant() || name == null ||
            request.PaperWidthMm is not (58 or 80) || role is not ("kitchen" or "bar" or "front-counter" or "all") ||
            (!string.IsNullOrWhiteSpace(request.PrinterMac) && mac == null)) return BadRequest();

        var now = DateTime.UtcNow;
        var station = await _dbContext.PrintStations.SingleOrDefaultAsync(
            s => s.RestaurantId == access.RestaurantId && s.StationKey == key, ct);
        string? endpointPath = null;
        bool isNew = station == null;
        if (isNew)
        {
            station = new PrintStation { RestaurantId = access.RestaurantId, StationKey = key,
                Mode = "StarCloudPrnt", Transport = "CloudPrnt", ConnectionType = "CloudPrnt" };
            endpointPath = StarCloudPrntAuthService.Rotate(station, now);
            _dbContext.PrintStations.Add(station);
        }
        if (station!.Mode != "StarCloudPrnt") return Conflict(new { code = "station_mode_conflict" });
        if (request.CreateOnly && !isNew) return Conflict(new { code = "station_already_exists" });
        bool enabled = !station.AutoPrintEnabled && request.AutoPrintEnabled;
        station.AutoPrintEnabledAt = request.AutoPrintEnabled ? station.AutoPrintEnabledAt ?? now : null;
        station.AutoPrintEnabled = request.AutoPrintEnabled;
        station.Name = name;
        station.StationRole = role;
        station.PaperWidthMm = request.PaperWidthMm;
        station.CutPaper = request.CutPaper;
        station.BeepOnPrint = request.BeepOnPrint;
        station.OpenCashDrawer = request.OpenCashDrawer;
        if (request.PrinterMac != null) station.CloudPrntPrinterMac = mac;
        station.CloudPrntLockMac = request.LockMac ?? station.CloudPrntLockMac;
        station.RoutingCategoryIdsJson = JsonSerializer.Serialize(request.RoutingCategoryIds?.Distinct().ToArray() ?? []);
        station.UpdatedAt = now;
        if (enabled) await Enqueue(station, now, ct, baseline: true);
        await _dbContext.SaveChangesAsync(ct);
        return Ok(new { station = MapStation(station, null, now), serverUrl = ServerUrl(endpointPath),
            endpointPath, tokenCreated = endpointPath != null });
    }

    [HttpPost("stations/{stationKey}/rotate-token")]
    public async Task<IActionResult> Rotate(string stationKey, TestStationRequest request, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        var access = await ResolveRestaurantAsync(request.RestaurantId, ct);
        if (access.Error != null) return access.Error;
        var station = await Stations(access.RestaurantId).SingleOrDefaultAsync(
            s => s.StationKey == stationKey.Trim().ToLowerInvariant(), ct);
        if (station == null) return NotFound();
        var rotatedAt = DateTime.UtcNow;
        var endpointPath = StarCloudPrntAuthService.Rotate(station, rotatedAt);
        await _dbContext.SaveChangesAsync(ct);
        return Ok(new { station = MapStation(station, null, rotatedAt), serverUrl = ServerUrl(endpointPath),
            endpointPath, rotatedAt });
    }

    [HttpDelete("stations/{stationKey}")]
    public async Task<IActionResult> Delete(string stationKey, Guid? restaurantId, CancellationToken ct)
    {
        var access = await ResolveRestaurantAsync(restaurantId, ct);
        if (access.Error != null) return access.Error;
        var station = await Stations(access.RestaurantId).SingleOrDefaultAsync(
            s => s.StationKey == stationKey.Trim().ToLowerInvariant(), ct);
        if (station == null) return NotFound();
        if (await _dbContext.PrintJobs.AnyAsync(j => j.TargetStationId == station.Id &&
            j.State != PrintJobState.Completed && j.State != PrintJobState.Cancelled, ct))
            return Conflict(new { code = "station_has_open_jobs" });
        _dbContext.PrintStations.Remove(station);
        await _dbContext.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpPost("stations/{stationKey}/test")]
    public async Task<IActionResult> Test(string stationKey, TestStationRequest request, CancellationToken ct)
    {
        var access = await ResolveRestaurantAsync(request.RestaurantId, ct);
        if (access.Error != null) return access.Error;
        var station = await Stations(access.RestaurantId).SingleOrDefaultAsync(
            s => s.StationKey == stationKey.Trim().ToLowerInvariant(), ct);
        if (station == null) return NotFound();
        var now = DateTime.UtcNow;
        ExpireStaleCloudPrntTest(station, now);
        if (station.LastTestStatus is "Pending" or "Claimed" or "Sending")
            return Conflict(new { code = "test_already_pending" });
        station.PendingTestId = Guid.NewGuid();
        station.PendingTestRequestedAt = station.UpdatedAt = now;
        station.PendingTestRequestedByUserId = User.FindFirstValue(ClaimTypes.NameIdentifier);
        station.LastTestStatus = "Pending";
        station.LastTestError = null;
        try { await _dbContext.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException) { return Conflict(new { code = "test_already_pending" }); }
        return Ok(new { testId = station.PendingTestId, station.StationKey, requestedAt = now,
            station = MapStation(station, null, now) });
    }
}
