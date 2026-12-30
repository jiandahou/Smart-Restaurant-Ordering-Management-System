using System.ComponentModel.DataAnnotations;
using System.Security.Claims;
using DineFlow.Api.Authorization;
using DineFlow.Api.Services;
using DineFlow.Api.Services.Square;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Restaurant;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DineFlow.Api.Controllers;

public partial class RestaurantController
{
    public sealed record SelectProviderRequest([Required] string Provider, [StringLength(128)] string? LocationId);
    public sealed record SquareGrantRequest([Required, StringLength(96)] string State, [Required, StringLength(2048)] string Code);

    // Only an owner can change where payments settle. Platform fees are managed separately.
    [Authorize(Policy = AuthorizationPolicies.RestaurantOwnerApi)]
    [HttpPut("{id:guid}/payment-provider")]
    public Task<IActionResult> SetPaymentProvider(Guid id, SelectProviderRequest request, CancellationToken ct) =>
        WithPaymentSettingsAsync(id, async (venue, _) =>
        {
            if (!PaymentProviders.IsOnline(request.Provider))
                return BadRequest(new { message = "Select Stripe or Square." });

            var previous = new { venue.OnlinePaymentProvider, venue.SquareLocationId };
            if (request.Provider == PaymentProviders.Square)
            {
                if (!_squareOptions.IsConnected(venue) || !OrderPaymentMethodPolicy.SupportsSquare(venue))
                    return Conflict(new { message = "Connect an Australian Square account for this AUD restaurant first." });
                var locations = await _square.GetLocationsAsync(venue, ct);
                var selected = locations.SingleOrDefault(location => location.Id == request.LocationId);
                if (selected is null)
                    return Conflict(new { message = "Select an active Square location enabled for AUD card payments." });

                venue.SquareLocationId = selected.Id;
                venue.SquareLocationName = selected.Name;
                venue.SquareChargesEnabled = true;
            }
            else if (!OrderPaymentMethodPolicy.IsReady(venue, PaymentProviders.Stripe) ||
                string.IsNullOrWhiteSpace(_stripeOptions.SecretKey))
            {
                return Conflict(new { message = "Finish Stripe onboarding before switching payments to Stripe." });
            }

            venue.OnlinePaymentProvider = request.Provider;
            venue.UpdatedAt = DateTime.UtcNow;
            _reportLogWriter.AddAudit("Restaurant.PaymentProviderChanged", "Restaurant", id.ToString(), id,
                $"New online orders at {venue.Name} use {request.Provider}.",
                before: previous, after: new { venue.OnlinePaymentProvider, venue.SquareLocationId });
            await _dbContext.SaveChangesAsync(ct);
            return Ok(MapPaymentSettings(venue));
        }, ct, lockVenue: true);

    [Authorize(Policy = AuthorizationPolicies.RestaurantOwnerApi)]
    [HttpPost("{id:guid}/square/connect-link")]
    public Task<IActionResult> CreateSquareLink(Guid id, CancellationToken ct) =>
        WithPaymentSettingsAsync(id, async (venue, user) =>
        {
            if (!OrderPaymentMethodPolicy.SupportsSquare(venue))
                return Conflict(new { message = "Square checkout currently supports Australian restaurants charging AUD." });
            if (!_squareOptions.Configured)
                return StatusCode(503, new { message = "Square is not configured for this environment." });
            return Ok(new { url = await _square.StartAsync(venue, user, ct) });
        }, ct);

    [Authorize(Policy = AuthorizationPolicies.RestaurantOwnerApi)]
    [HttpPost("square/callback")]
    public async Task<IActionResult> CompleteSquareConnection(SquareGrantRequest request, CancellationToken ct)
    {
        var userId = User.FindFirstValue(ClaimTypes.NameIdentifier);
        var id = await _dbContext.SquareConnections.AsNoTracking()
            .Where(c => c.State == request.State && c.StartedByUserId == userId && c.StateExpiresAt > DateTime.UtcNow)
            .Select(c => (Guid?)c.RestaurantId).SingleOrDefaultAsync(ct);
        if (id is null)
            return BadRequest(new { message = "This Square connection link is invalid or has expired. Start again." });

        return await WithPaymentSettingsAsync(id.Value, async (venue, user) =>
        {
            if (!await _square.CompleteAsync(venue, user, request.State, request.Code, ct))
                return Conflict(new { message = "Restart the connection with the original Square seller account." });
            return Ok(MapPaymentSettings(venue));
        }, ct);
    }

    [Authorize(Policy = AuthorizationPolicies.RestaurantOwnerApi)]
    [HttpGet("{id:guid}/square/locations")]
    public Task<IActionResult> GetSquareLocations(Guid id, CancellationToken ct) =>
        WithPaymentSettingsAsync(id, async (venue, _) =>
        {
            if (!_squareOptions.IsConnected(venue)) return Conflict(new { message = "Connect Square first." });
            var locations = await _square.GetLocationsAsync(venue, ct);
            return Ok(locations.Select(item => new { item.Id, item.Name }));
        }, ct);

    [Authorize(Policy = AuthorizationPolicies.RestaurantOwnerApi)]
    [HttpDelete("{id:guid}/square/connection")]
    public Task<IActionResult> DisconnectSquare(Guid id, CancellationToken ct) =>
        WithPaymentSettingsAsync(id, async (venue, _) =>
        {
            if (!_squareOptions.IsConnected(venue)) return Ok(MapPaymentSettings(venue));
            if (await _dbContext.Payments.AnyAsync(p => p.Provider == PaymentProviders.Square && p.Order!.RestaurantId == id
                && (p.Status == PaymentStatus.Pending || p.Refunds.Any(r => r.Status == PaymentRefundStatus.Pending)
                    || p.RefundRequests.Any(r => r.Status == PaymentRefundRequestStatus.Pending
                        || r.Status == PaymentRefundRequestStatus.Processing)), ct))
                return Conflict(new { message = "Wait for outstanding Square payments and refunds to finish first." });
            await _square.DisconnectAsync(venue, ct);
            return Ok(MapPaymentSettings(venue));
        }, ct, lockVenue: true);

    private async Task<IActionResult> WithPaymentSettingsAsync(Guid id,
        Func<Restaurant, string, Task<IActionResult>> action, CancellationToken ct, bool lockVenue = false)
    {
        var userId = User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrEmpty(userId) || !await CanAccessRestaurantAsync(id)) return Forbid();
        await using var tx = lockVenue ? await _dbContext.Database.BeginTransactionAsync(ct) : null;
        var venue = lockVenue
            ? await _dbContext.PaymentVenue(id, exclusive: true).SingleOrDefaultAsync(ct)
            : await _dbContext.Restaurants.SingleOrDefaultAsync(r => r.Id == id, ct);
        if (venue == null) return NotFound(new { message = "Restaurant not found." });
        try
        {
            var result = await action(venue, userId);
            if (tx != null) await tx.CommitAsync(ct);
            return result;
        }
        catch (SquareException ex)
        {
            return StatusCode(502, new
            {
                message = ex.Unauthorised ? "Reconnect Square to grant access to this restaurant."
                    : "Square could not confirm the connection. Check the account and try again."
            });
        }
    }
}
