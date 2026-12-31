using DineFlow.Api.Contracts.Payments;
using DineFlow.Api.Options;
using DineFlow.Infrastructure.Menu;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace DineFlow.Api.Services.Square;

public sealed class SquareOrderPaymentProvider(
    AppDbContext db, SquareSellerService sellers, SquareApi api, IOptions<SquareOptions> options,
    StripeCheckoutSessionExpiry stripeExpiry, SquarePaymentReconciler reconciler, ReportLogWriter reports) : IOrderPaymentProvider
{
    private readonly SquareOptions _settings = options.Value;
    public string Name => PaymentProviders.Square;

    public Task<PaymentSyncResult> SyncAsync(Payment payment, string? actorUserId, CancellationToken cancellationToken) =>
        reconciler.SyncAsync(payment, actorUserId, cancellationToken);

    public async Task<CheckoutStartResult> StartAsync(Guid orderId, string? customerEmail, string? returnTo,
        CancellationToken cancellationToken, CheckoutOptions? options = null)
    {
        var ct = cancellationToken;
        Payment payment;
        string access;
        await using (var tx = await db.Database.BeginTransactionAsync(ct))
        {
            var order = await db.OrderForPayment(orderId).SingleOrDefaultAsync(ct);
            if (order == null) return CheckoutStartResult.Failure(404, "Order not found.");
            if (await db.HasSplitAsync(orderId, ct))
                return CheckoutStartResult.Failure(409, "Use split checkout for this order.");
            var refusal = OnlineCheckoutEligibility.Refuse(order.Status, order.PaymentStatus, order.PaymentMethod);
            if (refusal != null) return CheckoutStartResult.Failure(409, refusal);

            // Preparing a form has no financial side effects. Only a real token reserves the
            // order, so a diner can still choose the counter before pressing Pay.
            var submitting = options?.SquareToken != null;
            var pending = await db.Payments.FirstOrDefaultAsync(p =>
                p.OrderId == orderId && p.Status == PaymentStatus.Pending &&
                (!submitting || p.Provider != PaymentProviders.Stripe ||
                 p.ProviderCheckoutSessionId == null), ct);
            if (pending != null)
                return pending.Provider == Name ? Result(pending)
                    : CheckoutStartResult.Failure(409, "Another payment is being confirmed.");
            var venue = order.RestaurantId is Guid venueId
                ? await db.PaymentVenue(venueId, exclusive: options?.SquareToken != null).SingleOrDefaultAsync(ct)
                : null;
            if (venue == null || venue.OnlinePaymentProvider != Name || !_settings.AllowsOnlinePayment(venue))
                return CheckoutStartResult.Failure(409, "Online payment settings have changed. Please reopen checkout.");

            var amount = PricingCalculator.ToMinorCurrencyUnits(order.TotalAmount);
            if (amount <= 0 || !await db.OrderItems.AnyAsync(i => i.OrderId == order.Id, ct))
                return CheckoutStartResult.Failure(400, "Order has no items to pay for.");

            var fee = PlatformFeeCalculator.CalculateOrderFee(amount, venue.OrderPlatformFeeBps);
            if (!PlatformFeeCalculator.IsSupportedSquareAudFee(amount, fee))
                return CheckoutStartResult.Failure(409, "This total cannot be processed online. Please contact the restaurant.");

            if (options?.SquareToken is null)
            {
                return CheckoutStartResult.Success(new CreateCheckoutSessionResponse
                {
                    Provider = Name,
                    Mode = "square",
                    OrderId = order.Id,
                    Message = "Ready for payment.",
                    Square = new SquareCheckoutForm(_settings.ApplicationId, venue.SquareLocationId!,
                        _settings.Sandbox, amount, venue.Currency.ToUpperInvariant(), venue.CountryCode.ToUpperInvariant())
                });
            }
            if (options.AmountCents != amount || options.LocationId != venue.SquareLocationId)
                return CheckoutStartResult.Failure(409, "The amount or location changed. Reopen checkout before paying.");
            // Never accept Square's CASH or EXTERNAL sentinel or an arbitrary card-on-file ID.
            if (!IsWebToken(options.SquareToken))
                return CheckoutStartResult.Failure(400, "Enter a payment method in the secure form.");

            // A declined card can leave a retryable Checkout page. Keep the order locked
            // until Stripe confirms expiry and the Square reservation is durable.
            var sessions = await db.Payments.Where(p => p.OrderId == orderId &&
                p.Provider == PaymentProviders.Stripe && p.ProviderCheckoutSessionId != null &&
                (p.Status == PaymentStatus.Pending || p.Status == PaymentStatus.Failed)).ToListAsync(ct);
            foreach (var session in sessions)
                if (!await stripeExpiry.CloseForProviderSwitchAsync(order, session, ct))
                    return CheckoutStartResult.Failure(409, "Stripe checkout is still being confirmed. Please try again later.");

            try
            {
                access = await sellers.AccessTokenAsync(venue.Id, venue.SquareMerchantId!, ct);
            }
            catch (SquareException)
            {
                return CheckoutStartResult.Failure(503, "This restaurant cannot accept a Square payment right now.");
            }
            payment = new Payment
            {
                Provider = Name, Order = order, OrderId = order.Id,
                SquareMerchantId = venue.SquareMerchantId, SquareLocationId = venue.SquareLocationId,
                AmountCents = amount, Currency = venue.Currency.ToLowerInvariant(),
                PlatformFeeAmountCents = fee,
                ReceiptEmail = customerEmail?.Trim(), Status = PaymentStatus.Pending
            };
            payment.IdempotencyKey = "sq-" + payment.Id.ToString("N");
            db.Payments.Add(payment);
            order.PaymentStatus = PaymentStatus.Pending;
            order.UpdatedAt = payment.CreatedAt;
            reports.AddPaymentEvent(order, payment, null, "payment.requested", null, "Pending",
                "Square card payment requested.", new { payment.AmountCents, payment.Currency, payment.SquareLocationId });
            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
        }

        await ChargeAsync(payment, access, options!.SquareToken!);
        return Result(payment);
    }

    internal async Task ChargeSplitAsync(Payment payment, string token)
    {
        string access;
        try
        {
            access = await sellers.AccessTokenAsync(payment.Order!.RestaurantId!.Value,
                payment.SquareMerchantId!, CancellationToken.None);
        }
        catch (SquareException)
        {
            await reconciler.ReportUnconfirmedAsync(payment, true, CancellationToken.None);
            return;
        }
        await ChargeAsync(payment, access, token);
    }

    private async Task ChargeAsync(Payment payment, string access, string token)
    {
        // A browser closing after tokenisation must not interrupt saving the result.
        // The HTTP client bounds this call. Neither the token nor the request body is persisted.
        try
        {
            var result = await api.ChargeAsync(access, payment, token, CancellationToken.None);
            await reconciler.ApplyAsync(payment, result, null, CancellationToken.None);
        }
        catch (SquareException ex)
        {
            await reconciler.ReportUnconfirmedAsync(payment, ex.Declined || ex.Unauthorised, CancellationToken.None);
        }
    }

    internal static bool IsWebToken(string token) =>
        token.Length is > 9 and <= 1024 && !token.Any(char.IsWhiteSpace)
            && token.StartsWith("cnon:", StringComparison.Ordinal);

    private CheckoutStartResult Result(Payment payment)
    {
        if (payment.Status is PaymentStatus.Failed or PaymentStatus.Cancelled)
            return CheckoutStartResult.Failure(402, "Payment was declined. Check your details or choose another card.");
        var pending = payment.Status == PaymentStatus.Pending;
        return CheckoutStartResult.Success(new CreateCheckoutSessionResponse
        {
            Provider = Name,
            Mode = pending ? "pending" : "complete",
            PaymentStatus = payment.Status.ToString(),
            Message = pending ? "Square is confirming your payment. Please do not pay again." : "Payment processed.",
            OrderId = payment.OrderId,
            PaymentId = payment.Id
        });
    }
}
