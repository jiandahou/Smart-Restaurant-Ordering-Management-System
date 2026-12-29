namespace DineFlow.Api.Contracts.Payments;

public sealed class CreateCheckoutSessionResponse
{
    public string Provider { get; set; } = DineFlow.Infrastructure.Payments.PaymentProviders.Stripe;
    public string Mode { get; set; } = "hosted";
    public StripeCheckoutForm? Stripe { get; set; }
    public SquareCheckoutForm? Square { get; set; }
    public string? PaymentStatus { get; set; }

    public string Message { get; set; } = string.Empty;

    public string SessionId { get; set; } = string.Empty;

    public string CheckoutUrl { get; set; } = string.Empty;

    public Guid OrderId { get; set; }

    public Guid? PaymentId { get; set; }
}
