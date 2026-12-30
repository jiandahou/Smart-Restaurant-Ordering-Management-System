using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using RestaurantEntity = DineFlow.Infrastructure.Restaurant.Restaurant;

namespace DineFlow.Api.Options;

public sealed class SquareOptions
{
    public string Environment { get; set; } = "Sandbox";
    public string ApplicationId { get; set; } = "";
    public string ApplicationSecret { get; set; } = "";
    public string TokenEncryptionKey { get; set; } = "";
    public string RedirectUrl { get; set; } = "";
    public string WebhookUrl { get; set; } = "";
    public string WebhookSignatureKey { get; set; } = "";

    public bool Sandbox => Environment == "Sandbox";
    public string Origin => Sandbox ? "https://connect.squareupsandbox.com" : "https://connect.squareup.com";

    public bool Configured =>
        Environment is "Sandbox" or "Production"
        && !string.IsNullOrWhiteSpace(ApplicationId)
        && Sandbox == ApplicationId.StartsWith("sandbox-", StringComparison.Ordinal)
        && !string.IsNullOrWhiteSpace(ApplicationSecret)
        && !string.IsNullOrWhiteSpace(WebhookSignatureKey)
        && Https(RedirectUrl) && Https(WebhookUrl)
        && Convert.TryFromBase64String(TokenEncryptionKey, stackalloc byte[32], out var bytes) && bytes == 32;

    public bool IsConnected(RestaurantEntity venue) =>
        Configured && venue.SquareApplicationId == ApplicationId && !string.IsNullOrEmpty(venue.SquareMerchantId);

    public bool AllowsOnlinePayment(RestaurantEntity? venue) =>
        OrderPaymentMethodPolicy.AllowsOnlinePayment(venue)
        && (venue!.OnlinePaymentProvider != PaymentProviders.Square || IsConnected(venue));

    private static bool Https(string? value) => Uri.TryCreate(value, UriKind.Absolute, out var uri)
        && uri.Scheme == Uri.UriSchemeHttps && uri.UserInfo.Length == 0 && uri.Fragment.Length == 0;
}
