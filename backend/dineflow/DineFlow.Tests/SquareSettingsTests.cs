using System.Security.Cryptography;
using DineFlow.Api.Options;
using DineFlow.Api.Services;
using DineFlow.Api.Services.Square;
using DineFlow.Tests.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Xunit;

namespace DineFlow.Tests;

public sealed class SquareSettingsTests
{
    [RequiresPostgresFact]
    public async Task SandboxCanStartWithoutAPlatformStripeKey()
    {
        // Use the real SDK registration. An injected Stripe stub skips the
        // constructor used by the hosted billing worker on startup.
        await using var api = new DineFlowApiFactory
        {
            ConfigureServices = services =>
            {
                services.PostConfigure<SquareOptions>(SquareTestHandler.Configure);
                services.PostConfigure<StripeOptions>(options => options.SecretKey = "");
            }
        };
        await api.InitializeAsync();
        Assert.True(api.Services.GetRequiredService<IOptions<SquareOptions>>().Value.Configured);
        Assert.Null(api.Services.GetRequiredService<Stripe.IStripeClient>().ApiKey);
        using var client = api.CreateClient();
        using var ready = await client.GetAsync("/health/ready");
        ready.EnsureSuccessStatusCode();
    }

    [Theory]
    [InlineData(799, 479, true)]
    [InlineData(799, 480, false)]
    [InlineData(800, 720, true)]
    [InlineData(800, 721, false)]
    [InlineData(1499, 0, true)]
    public void ApplicationFeeRespectsAudTiers(long amount, long fee, bool supported) =>
        Assert.Equal(supported, PlatformFeeCalculator.IsSupportedSquareAudFee(amount, fee));

    [Fact]
    public void SquareIsOptInAndRequiresMatchingCredentialsAndSecureEndpoints()
    {
        var options = new SquareOptions();
        Assert.False(options.Configured);
        SquareTestHandler.Configure(options);
        Assert.True(options.Configured);
        options.Environment = "Production";
        Assert.False(options.Configured);
        options.ApplicationId = "sq0idp-test-app";
        Assert.True(options.Configured);
        options.WebhookUrl = "http://shop.test/hook";
        Assert.False(options.Configured);
        options.WebhookUrl = SquareTestHandler.Url;
        options.TokenEncryptionKey = Convert.ToBase64String(new byte[31]);
        Assert.False(options.Configured);
    }

    [Fact]
    public void CredentialsOnlyOpenForTheirOriginalRestaurantSellerAndApp()
    {
        var options = new SquareOptions();
        SquareTestHandler.Configure(options);
        var store = new SquareTokenStore(Options.Create(options));
        var venue = Guid.NewGuid();
        var grant = new SquareCredentials { AccessToken = "test-access", RefreshToken = "test-refresh" };
        var stored = store.Protect(venue, "account", grant);
        Assert.NotEqual(stored, store.Protect(venue, "account", grant));
        Assert.Equal(grant.AccessToken, store.Read(venue, "account", stored).AccessToken);
        Assert.Equal(grant.RefreshToken, store.Read(venue, "account", stored).RefreshToken);
        Assert.ThrowsAny<CryptographicException>(() => store.Read(Guid.NewGuid(), "account", stored));
        Assert.ThrowsAny<CryptographicException>(() => store.Read(venue, "another-seller", stored));
        options.ApplicationId = "sandbox-new-application";
        Assert.ThrowsAny<CryptographicException>(() => store.Read(venue, "account", stored));
    }
}
