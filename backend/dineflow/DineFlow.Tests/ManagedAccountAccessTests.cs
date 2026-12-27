using System.Net;
using System.Net.Http.Json;
using DineFlow.Application.Authorization;
using DineFlow.Tests.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace DineFlow.Tests;

public sealed class ManagedAccountAccessTests : IAsyncLifetime
{
    private readonly DineFlowApiFactory _api = new();
    private readonly Guid _restaurantId = Guid.NewGuid();

    public async Task InitializeAsync()
    {
        await _api.InitializeAsync();
        if (_api.ConnectionString is null) return;

        await _api.UseDbAsync(async db =>
        {
            db.Restaurants.Add(FrontCounterScenario.Restaurant(_restaurantId, "Account Kitchen"));
            await db.SaveChangesAsync();
        });
    }

    public Task DisposeAsync() => _api.DisposeAsync();

    [RequiresPostgresFact]
    public async Task InvalidRestaurantIsRejectedBeforeCreatingAnyManagedAccount()
    {
        using var owner = await _api.SignInAsAsync(DineFlowApiFactory.OwnerEmail, ApplicationRoles.PlatformOwner);
        foreach (var suffix in new[] { "restaurant-owner", "admin", "staff" })
        {
            var email = $"invalid-{suffix}@dineflow.test";
            using var result = await owner.PostAsJsonAsync($"/api/auth/register-{suffix}", new
            {
                FullName = "Kitchen Staff",
                Email = email,
                Password = $"{Guid.NewGuid():N}Aa9!",
                RestaurantId = Guid.NewGuid(),
                SendPasswordSetupEmail = false
            });
            Assert.Equal(HttpStatusCode.BadRequest, result.StatusCode);
            Assert.Contains("Restaurant not found", await result.Content.ReadAsStringAsync());
            await _api.UseDbAsync(async db => Assert.False(await db.Users.AnyAsync(user => user.Email == email)));
        }
    }

    [RequiresPostgresFact]
    public async Task StaffCanReadTheirRestaurantStatusButCannotManageItsSubscription()
    {
        using var staff = await _api.SignInAsAsync("staff@dineflow.test", ApplicationRoles.Staff, _restaurantId);
        (await staff.GetAsync($"/api/staff/restaurants/{_restaurantId}/operations")).EnsureSuccessStatusCode();
        foreach (var action in new[] { "subscription/checkout", "portal", "sync" })
        {
            using var result = await staff.PostAsync($"/api/restaurant/{_restaurantId}/billing/{action}", null);
            Assert.Equal(HttpStatusCode.Forbidden, result.StatusCode);
        }
    }

    [RequiresPostgresFact]
    public async Task RestaurantManagersCannotChangeTheirOwnPlanOrManageAnotherSubscription()
    {
        foreach (var role in new[] { ApplicationRoles.Admin, ApplicationRoles.RestaurantOwner })
        {
            using var manager = await _api.SignInAsAsync($"{role}@dineflow.test", role, _restaurantId);
            using var plan = await manager.PatchAsJsonAsync($"/api/restaurant/{_restaurantId}/billing/plan", new { });
            Assert.Equal(HttpStatusCode.Forbidden, plan.StatusCode);
            using var portal = await manager.PostAsync($"/api/restaurant/{Guid.NewGuid()}/billing/portal", null);
            Assert.Equal(HttpStatusCode.Forbidden, portal.StatusCode);
        }
    }
}
