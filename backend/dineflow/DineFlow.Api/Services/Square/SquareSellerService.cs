using System.Security.Cryptography;
using DineFlow.Api.Options;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using RestaurantEntity = DineFlow.Infrastructure.Restaurant.Restaurant;

namespace DineFlow.Api.Services.Square;

public sealed class SquareSellerService(AppDbContext db, SquareApi api, SquareTokenStore store,
    IOptions<SquareOptions> options, ReportLogWriter reports)
{
    private readonly SquareOptions _settings = options.Value;

    public async Task<string> StartAsync(RestaurantEntity venue, string userId, CancellationToken ct)
    {
        if (!_settings.Configured) throw new SquareException();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await LockVenueAsync(venue.Id, ct);
        var connection = await db.SquareConnections.FindAsync([venue.Id], ct);
        if (connection is null)
        {
            connection = new SquareConnection { RestaurantId = venue.Id };
            db.SquareConnections.Add(connection);
        }

        connection.State = "df_sq_" + WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        connection.StartedByUserId = userId;
        connection.StateExpiresAt = DateTime.UtcNow.AddMinutes(10);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return QueryHelpers.AddQueryString(_settings.Origin + "/oauth2/authorize", new Dictionary<string, string?>
        {
            ["client_id"] = _settings.ApplicationId,
            ["scope"] = "MERCHANT_PROFILE_READ PAYMENTS_READ PAYMENTS_WRITE PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS DISPUTES_READ",
            ["session"] = _settings.Sandbox ? null : "false",
            ["redirect_uri"] = _settings.RedirectUrl,
            ["state"] = connection.State
        });
    }

    public async Task<bool> CompleteAsync(RestaurantEntity venue, string userId, string state, string code, CancellationToken ct)
    {
        // Claim exactly once, including when two browser tabs finish OAuth together.
        var claimed = await db.SquareConnections.Where(c => c.RestaurantId == venue.Id && c.State == state &&
                c.StartedByUserId == userId && c.StateExpiresAt > DateTime.UtcNow)
            .ExecuteUpdateAsync(set => set.SetProperty(c => c.State, (string?)null)
                .SetProperty(c => c.StartedByUserId, (string?)null).SetProperty(c => c.StateExpiresAt, (DateTime?)null), ct);
        if (claimed != 1) return false;

        var result = await api.ObtainAsync(code, ct);
        if (string.IsNullOrWhiteSpace(result.MerchantId) || string.IsNullOrWhiteSpace(result.AccessToken))
            throw new SquareException();

        var locations = await EligibleLocationsAsync(result.AccessToken, result.MerchantId, ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await LockVenueAsync(venue.Id, ct);
        await db.Entry(venue).ReloadAsync(ct);
        // Re-authorising the same seller restores old refunds. Replacing a seller
        // would orphan them or, worse, direct a historical request to another seller.
        if (venue.SquareMerchantId != null && venue.SquareMerchantId != result.MerchantId &&
            await db.Payments.AnyAsync(p => p.Order!.RestaurantId == venue.Id && p.Provider == PaymentProviders.Square, ct))
            return false;

        var connection = await db.SquareConnections.SingleOrDefaultAsync(c => c.RestaurantId == venue.Id, ct);
        if (connection == null || connection.State != null) return false;
        var location = locations.SingleOrDefault(item => item.Id == venue.SquareLocationId);
        venue.SquareMerchantId = result.MerchantId;
        venue.SquareApplicationId = _settings.ApplicationId;
        venue.SquareLocationId = location?.Id;
        venue.SquareLocationName = location?.Name;
        venue.SquareChargesEnabled = location != null;
        SaveTokens(connection, result, result.MerchantId);
        reports.AddAudit("Restaurant.SquareConnected", "Restaurant", venue.Id.ToString(), venue.Id,
            $"Connected Square for {venue.Name}.", after: new { venue.SquareMerchantId, venue.SquareLocationId });
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return true;
    }

    public async Task<IReadOnlyList<SquareLocation>> GetLocationsAsync(RestaurantEntity venue, CancellationToken ct)
    {
        if (!_settings.IsConnected(venue)) throw new SquareException();
        var token = await AccessTokenAsync(venue.Id, venue.SquareMerchantId!, ct);
        return await EligibleLocationsAsync(token, venue.SquareMerchantId!, ct);
    }

    private async Task<IReadOnlyList<SquareLocation>> EligibleLocationsAsync(string access, string seller, CancellationToken ct) =>
        (await api.LocationsAsync(access, ct)).Where(item =>
            !string.IsNullOrWhiteSpace(item.Id) && item.MerchantId == seller && item.Status == "ACTIVE"
            && item.Country == "AU" && item.Currency == "AUD"
            && item.Capabilities?.Contains("CREDIT_CARD_PROCESSING") == true).OrderBy(item => item.Name).ToList();

    public async Task<string> AccessTokenAsync(Guid restaurantId, string seller, CancellationToken ct)
    {
        if (!_settings.Configured || string.IsNullOrWhiteSpace(seller)) throw new SquareException();
        var credentials = await db.SquareConnections.AsNoTracking()
            .Where(c => c.RestaurantId == restaurantId && db.Restaurants.Any(r => r.Id == restaurantId
                && r.SquareApplicationId == _settings.ApplicationId && r.SquareMerchantId == seller))
            .SingleOrDefaultAsync(ct);
        if (credentials?.ProtectedTokens == null) throw new SquareException();

        if (credentials.RefreshedAt > DateTime.UtcNow.AddDays(-7) && credentials.ExpiresAt > DateTime.UtcNow.AddDays(1))
            return Read(credentials, seller).AccessToken;

        // A background renewal and an incoming order must not overwrite a fresh grant.
        await using var tx = db.Database.CurrentTransaction is null ? await db.Database.BeginTransactionAsync(ct) : null;
        await LockVenueAsync(restaurantId, ct);
        var current = await db.SquareConnections.SingleOrDefaultAsync(c => c.RestaurantId == restaurantId, ct)
            ?? throw new SquareException();
        await db.Entry(current).ReloadAsync(ct);
        if (current.ProtectedTokens == null) throw new SquareException();
        var tokens = Read(current, seller);
        if (current.RefreshedAt <= DateTime.UtcNow.AddDays(-7) || !(current.ExpiresAt > DateTime.UtcNow.AddDays(1)))
        {
            var result = await api.RenewAsync(tokens.RefreshToken, ct);
            if (result.MerchantId != seller) throw new SquareException();
            tokens = SaveTokens(current, result, seller, tokens.RefreshToken);
            await db.SaveChangesAsync(ct);
        }
        if (tx != null) await tx.CommitAsync(ct);
        return tokens.AccessToken;
    }

    public async Task DisconnectAsync(RestaurantEntity venue, CancellationToken ct)
    {
        var token = await AccessTokenAsync(venue.Id, venue.SquareMerchantId!, ct);
        await api.RevokeAsync(token, ct);
        // Disconnect this location only. Other venues can have grants for this seller.
        await db.SquareConnections.Where(c => c.RestaurantId == venue.Id).ExecuteDeleteAsync(ct);
        venue.SquareApplicationId = null;
        venue.SquareChargesEnabled = false;
        venue.SquareLocationId = null;
        venue.SquareLocationName = null;
        reports.AddAudit("Restaurant.SquareDisconnected", "Restaurant", venue.Id.ToString(), venue.Id,
            $"Disconnected Square for {venue.Name}.");
        await db.SaveChangesAsync(ct);
    }

    private Task LockVenueAsync(Guid id, CancellationToken ct) =>
        db.PaymentVenue(id, exclusive: true).AsNoTracking().ToListAsync(ct);

    private SquareCredentials SaveTokens(SquareConnection connection, SquareResponse result, string seller,
        string? existingRefresh = null)
    {
        var refresh = result.RefreshToken ?? existingRefresh;
        if (string.IsNullOrWhiteSpace(result.AccessToken) || string.IsNullOrWhiteSpace(refresh)
            || result.ExpiresAt == null || result.ExpiresAt <= DateTimeOffset.UtcNow)
            throw new SquareException();
        var tokens = new SquareCredentials { AccessToken = result.AccessToken, RefreshToken = refresh };
        connection.ProtectedTokens = store.Protect(connection.RestaurantId, seller, tokens);
        connection.RefreshedAt = DateTime.UtcNow;
        connection.ExpiresAt = result.ExpiresAt.Value.UtcDateTime;
        return tokens;
    }

    private SquareCredentials Read(SquareConnection connection, string seller)
    {
        try
        {
            return store.Read(connection.RestaurantId, seller, connection.ProtectedTokens!);
        }
        catch (Exception ex) when (ex is CryptographicException or FormatException or System.Text.Json.JsonException)
        {
            throw new SquareException();
        }
    }
}
