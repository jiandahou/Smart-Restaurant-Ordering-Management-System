using System.ComponentModel.DataAnnotations;

namespace DineFlow.Api.Contracts.Payments;

public sealed class CheckoutOptions
{
    // Omitted by older clients that only understand a hosted Stripe session.
    public bool Embedded { get; set; }

    // Only the opaque, single-use token produced by Square's SDK crosses this boundary.
    [StringLength(1024)]
    public string? SquareToken { get; set; }

    [StringLength(128)]
    public string? LocationId { get; set; }

    public long? AmountCents { get; set; }
}

public sealed record SquareCheckoutForm(
    string ApplicationId,
    string LocationId,
    bool Sandbox,
    long AmountCents,
    string Currency,
    string CountryCode);

public sealed record StripeCheckoutForm(string PublishableKey, string AccountId, string ClientSecret);
