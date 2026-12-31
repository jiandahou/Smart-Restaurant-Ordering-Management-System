using System.Data;
using DineFlow.Api.Contracts.Payments;
using DineFlow.Api.Options;
using DineFlow.Infrastructure.Menu;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Stripe;
using Stripe.Checkout;
using OrderEntity = DineFlow.Infrastructure.Orders.Order;
using PaymentMethod = DineFlow.Infrastructure.Payments.PaymentMethod;

namespace DineFlow.Api.Services;

public sealed class StripeOrderCheckoutService : IOrderPaymentProvider
{
    public string Name => PaymentProviders.Stripe;

    public Task<PaymentSyncResult> SyncAsync(Payment payment, string? actorUserId, CancellationToken cancellationToken) =>
        _paymentSyncService.SyncCheckoutSessionAsync(payment, actorUserId, cancellationToken);

    private readonly AppDbContext _dbContext;
    private readonly IStripeClient _stripeClient;
    private readonly StripeOptions _stripeOptions;
    private readonly OrderRealtimeNotifier _orderRealtimeNotifier;
    private readonly PaymentSyncService _paymentSyncService;
    private readonly ReportLogWriter _reportLogWriter;
    private readonly ILogger<StripeOrderCheckoutService> _logger;

    public StripeOrderCheckoutService(
        AppDbContext dbContext,
        IStripeClient stripeClient,
        IOptions<StripeOptions> stripeOptions,
        OrderRealtimeNotifier orderRealtimeNotifier,
        PaymentSyncService paymentSyncService,
        ReportLogWriter reportLogWriter,
        ILogger<StripeOrderCheckoutService> logger)
    {
        _dbContext = dbContext;
        _stripeClient = stripeClient;
        _stripeOptions = stripeOptions.Value;
        _orderRealtimeNotifier = orderRealtimeNotifier;
        _paymentSyncService = paymentSyncService;
        _reportLogWriter = reportLogWriter;
        _logger = logger;
    }

    private enum CheckoutSessionReuse
    {
        Reusable,
        Unusable,
        AlreadyCompleted,
        Indeterminate
    }

    /// Only an "open", unexpired session can still take payment. Anything else must not be handed
    /// back to the customer as a live checkout URL.
    private async Task<(CheckoutSessionReuse Status, string? ClientSecret)> InspectCheckoutSessionAsync(
        string sessionId,
        string stripeAccountId,
        CancellationToken cancellationToken)
    {
        try
        {
            var session = await new SessionService(_stripeClient).GetAsync(
                sessionId,
                requestOptions: new RequestOptions { StripeAccount = stripeAccountId },
                cancellationToken: cancellationToken);

            if (string.Equals(session.Status, "complete", StringComparison.OrdinalIgnoreCase))
            {
                return (CheckoutSessionReuse.AlreadyCompleted, null);
            }

            if (!string.Equals(session.Status, "open", StringComparison.OrdinalIgnoreCase))
            {
                return (CheckoutSessionReuse.Unusable, null);
            }

            return session.ExpiresAt != default && session.ExpiresAt <= DateTime.UtcNow
                ? (CheckoutSessionReuse.Unusable, null)
                : (CheckoutSessionReuse.Reusable, session.ClientSecret);
        }
        catch (StripeException ex)
        {
            _logger.LogWarning(
                ex,
                "Could not verify checkout session {SessionId}; preserving it because its state is indeterminate.",
                sessionId);
            return (CheckoutSessionReuse.Indeterminate, null);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(
                ex,
                "Unexpected failure while verifying checkout session {SessionId}; preserving it because its state is indeterminate.",
                sessionId);
            return (CheckoutSessionReuse.Indeterminate, null);
        }
    }

    public async Task<CheckoutStartResult> StartAsync(
        Guid orderId,
        string? customerEmail,
        string? returnTo,
        CancellationToken cancellationToken,
        CheckoutOptions? options = null)
    {
        if (string.IsNullOrWhiteSpace(_stripeOptions.SecretKey))
        {
            return CheckoutStartResult.Failure(
                StatusCodes.Status503ServiceUnavailable,
                "Stripe is not configured.");
        }

        await using var transaction = await _dbContext.Database.BeginTransactionAsync(
            IsolationLevel.ReadCommitted,
            cancellationToken);

        var order = await _dbContext.OrderForPayment(orderId)
            .Include(item => item.OrderItems)
            .Include(item => item.Table)
            .FirstOrDefaultAsync(item => item.Id == orderId, cancellationToken);

        if (order is null)
        {
            return CheckoutStartResult.Failure(StatusCodes.Status404NotFound, "Order not found.");
        }

        if (await _dbContext.HasSplitAsync(orderId, cancellationToken))
            return CheckoutStartResult.Failure(409, "Use split checkout for this order.");

        if (order.OrderItems.Count == 0)
        {
            return CheckoutStartResult.Failure(StatusCodes.Status400BadRequest, "Order has no items to pay for.");
        }

        var refusal = OnlineCheckoutEligibility.Refuse(order.Status, order.PaymentStatus, order.PaymentMethod);
        if (refusal is not null)
        {
            return CheckoutStartResult.Failure(StatusCodes.Status409Conflict, refusal);
        }

        var restaurant = order.RestaurantId is Guid venueId
            ? await _dbContext.PaymentVenue(venueId).SingleOrDefaultAsync(cancellationToken)
            : null;
        if (restaurant is null ||
            string.IsNullOrWhiteSpace(restaurant.StripeAccountId) ||
            !restaurant.StripeChargesEnabled)
        {
            return CheckoutStartResult.Failure(
                StatusCodes.Status409Conflict,
                "Online payment is not available until this restaurant completes Stripe onboarding.");
        }

        var payment = await _dbContext.Payments
            .Where(item =>
                item.OrderId == order.Id &&
                item.Provider == PaymentProviders.Stripe &&
                item.Status == PaymentStatus.Pending &&
                item.StripeAccountId == restaurant.StripeAccountId &&
                item.IdempotencyKey != null)
            .OrderByDescending(item => item.CreatedAt)
            .FirstOrDefaultAsync(cancellationToken);

        if (await _dbContext.Payments.AnyAsync(p => p.OrderId == order.Id &&
            p.Status == PaymentStatus.Pending && (p.Provider != Name ||
                p.StripeAccountId != restaurant.StripeAccountId || p.IdempotencyKey == null), cancellationToken))
            return CheckoutStartResult.Failure(409, "Another payment is being confirmed.");

        if (payment is not null && !string.IsNullOrWhiteSpace(payment.ProviderCheckoutSessionId))
        {
            // A locally-Pending payment says nothing about whether Stripe still accepts the
            // session — they expire (24h by default). Ask Stripe before handing the URL back.
            var (reuse, clientSecret) = await InspectCheckoutSessionAsync(
                payment.ProviderCheckoutSessionId!,
                restaurant.StripeAccountId!,
                cancellationToken);

            if (reuse == CheckoutSessionReuse.Reusable)
            {
                await transaction.CommitAsync(cancellationToken);
                return MapResponse(order, payment, "Existing checkout session reused.", clientSecret);
            }

            if (reuse == CheckoutSessionReuse.AlreadyCompleted)
            {
                // Stripe already took payment and we simply have not processed the webhook yet.
                // Reconcile immediately so "refresh" is an actual recovery path, while still
                // refusing to mint the second session that could charge the customer twice.
                var syncResult = await _paymentSyncService.SyncCheckoutSessionAsync(
                    payment,
                    actorUserId: null,
                    cancellationToken);
                await transaction.CommitAsync(cancellationToken);

                if (!syncResult.IsSuccess)
                {
                    return CheckoutStartResult.Failure(
                        syncResult.StatusCode,
                        "This order has already been paid, but its local status could not be refreshed yet.",
                        syncResult.Message);
                }

                return CheckoutStartResult.Failure(
                    StatusCodes.Status409Conflict,
                    "Payment confirmed. The order status has been updated.");
            }

            if (reuse == CheckoutSessionReuse.Indeterminate)
            {
                // The old URL may still be live or may even have completed. Preserve both the
                // session and its idempotency key; replacing either while Stripe is unreachable
                // can create a second payable Checkout Session.
                await transaction.CommitAsync(cancellationToken);
                return CheckoutStartResult.Failure(
                    StatusCodes.Status502BadGateway,
                    "The existing checkout session could not be confirmed with Stripe.",
                    "The original payment link was preserved. Please wait and try again; no new checkout session was created.");
            }

            _logger.LogInformation(
                "Replacing unusable checkout session {SessionId} for payment {PaymentId}.",
                payment.ProviderCheckoutSessionId,
                payment.Id);

            // Drop the dead session and rotate the idempotency key, otherwise Stripe would just
            // replay the expired session instead of creating a new one.
            payment.ProviderCheckoutSessionId = null;
            payment.CheckoutUrl = null;
            payment.IdempotencyKey = $"order-checkout-{payment.Id:N}-{Guid.NewGuid():N}";
            payment.UpdatedAt = DateTime.UtcNow;
            await _dbContext.SaveChangesAsync(cancellationToken);
        }

        if (restaurant.OnlinePaymentProvider != Name)
        {
            if (payment is not null)
            {
                payment.Status = PaymentStatus.Expired;
                order.PaymentStatus = PaymentStatus.Expired;
                await _dbContext.SaveChangesAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);
            }
            return CheckoutStartResult.Failure(409, "Payment settings have changed. Reopen checkout.");
        }

        var amountCents = PricingCalculator.ToMinorCurrencyUnits(order.TotalAmount);
        var currency = NormalizeCurrency(restaurant.Currency);

        if (payment is null)
        {
            payment = new Payment
            {
                OrderId = order.Id,
                Provider = PaymentProviders.Stripe,
                StripeAccountId = restaurant.StripeAccountId,
                AmountCents = amountCents,
                Currency = currency,
                PlatformFeeAmountCents = PlatformFeeCalculator.CalculateOrderFee(
                    amountCents,
                    restaurant.OrderPlatformFeeBps),
                Status = PaymentStatus.Pending,
                CreatedAt = DateTime.UtcNow
            };
            payment.IdempotencyKey = $"order-checkout-{payment.Id:N}";
            _dbContext.Payments.Add(payment);
            await _dbContext.SaveChangesAsync(cancellationToken);
        }

        var metadata = new Dictionary<string, string>
        {
            ["mode"] = "order",
            ["restaurantId"] = restaurant.Id.ToString(),
            ["orderId"] = order.Id.ToString(),
            ["paymentId"] = payment.Id.ToString()
        };
        var embed = options?.Embedded == true && !string.IsNullOrWhiteSpace(_stripeOptions.PublishableKey);
        var successUrl = AppendSessionId(AddReturnTo(_stripeOptions.SuccessUrl, returnTo));
        var sessionOptions = new SessionCreateOptions
        {
            Mode = "payment",
            UiMode = embed ? "embedded_page" : null,
            ReturnUrl = embed ? successUrl : null,
            SuccessUrl = embed ? null : successUrl,
            CancelUrl = embed ? null : AddReturnTo(_stripeOptions.CancelUrl, returnTo),
            // Bounded on purpose. Stripe's default leaves the link payable for 24 hours, long after
            // the kitchen has closed on the order it belongs to. Deliberately no AfterExpiration:
            // Stripe's recovery URL mints a second payable session this service cannot see, and the
            // reuse guard above exists precisely so one order never has two live checkouts.
            ExpiresAt = HostedCheckoutExpiry.ExpiresAt(DateTime.UtcNow),
            CustomerEmail = string.IsNullOrWhiteSpace(customerEmail) ? null : customerEmail.Trim(),
            LineItems = order.OrderItems
                .OrderBy(item => item.CreatedAt)
                .ThenBy(item => item.Id)
                .Select(item => new SessionLineItemOptions
                {
                    Quantity = item.Quantity,
                    PriceData = new SessionLineItemPriceDataOptions
                    {
                        Currency = currency,
                        UnitAmount = PricingCalculator.ToMinorCurrencyUnits(item.UnitPrice),
                        ProductData = new SessionLineItemPriceDataProductDataOptions
                        {
                            Name = string.IsNullOrWhiteSpace(item.MenuItemNameSnapshot)
                                ? "Menu item"
                                : item.MenuItemNameSnapshot.Trim()
                        }
                    }
                })
                .ToList(),
            Metadata = metadata,
            PaymentIntentData = new SessionPaymentIntentDataOptions
            {
                ApplicationFeeAmount = payment.PlatformFeeAmountCents > 0
                    ? payment.PlatformFeeAmountCents
                    : null,
                Metadata = metadata
            }
        };
        var requestOptions = new RequestOptions
        {
            StripeAccount = restaurant.StripeAccountId,
            IdempotencyKey = payment.IdempotencyKey
        };

        try
        {
            var service = new SessionService(_stripeClient);
            var session = await service.CreateAsync(
                sessionOptions,
                requestOptions,
                cancellationToken);

            payment.ProviderCheckoutSessionId = session.Id;
            payment.ProviderPaymentIntentId = session.PaymentIntentId;
            payment.CheckoutUrl = session.Url;
            payment.UpdatedAt = DateTime.UtcNow;
            order.PaymentStatus = PaymentStatus.Pending;
            order.UpdatedAt = DateTime.UtcNow;

            _reportLogWriter.AddAudit(
                "Payment.CheckoutSessionCreated",
                "Order",
                order.Id.ToString(),
                order.RestaurantId,
                $"Stripe Connect checkout session created for {order.OrderNumber}.",
                after: new
                {
                    orderId = order.Id,
                    paymentId = payment.Id,
                    stripeAccountId = restaurant.StripeAccountId,
                    sessionId = session.Id,
                    payment.AmountCents,
                    payment.PlatformFeeAmountCents,
                    payment.Currency
                });
            _reportLogWriter.AddPaymentEvent(
                order,
                payment,
                null,
                "checkout_session.created",
                session.Id,
                payment.Status.ToString(),
                "Stripe Connect direct-charge checkout session created.",
                new
                {
                    stripeAccountId = restaurant.StripeAccountId,
                    sessionId = session.Id,
                    payment.AmountCents,
                    payment.PlatformFeeAmountCents
                });

            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            await _orderRealtimeNotifier.OrderPaymentUpdatedAsync(order, cancellationToken);

            return MapResponse(order, payment, "Checkout session created.", session.ClientSecret);
        }
        catch (StripeException ex)
        {
            _logger.LogError(ex, "Stripe Connect failed to create checkout for order {OrderId}.", order.Id);

            payment.FailureReason = ex.StripeError?.Message ?? ex.Message;
            payment.UpdatedAt = DateTime.UtcNow;

            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            await _orderRealtimeNotifier.OrderPaymentUpdatedAsync(order, cancellationToken);

            return CheckoutStartResult.Failure(
                StatusCodes.Status400BadRequest,
                "Payment could not be started. Please try again.",
                ex.StripeError?.Message ?? ex.Message);
        }
    }

    internal async Task<StripeCheckoutForm?> OpenSplitAsync(Payment payment)
    {
        var order = payment.Order!;
        var service = new SessionService(_stripeClient);
        var request = new RequestOptions { StripeAccount = payment.StripeAccountId };
        Session session;
        if (payment.ProviderCheckoutSessionId != null)
        {
            if (payment.CheckoutUrl != null) return null;
            session = await service.GetAsync(payment.ProviderCheckoutSessionId, requestOptions: request);
        }
        else
        {
            // Stable parameters let a retry recover a lost Create response with the original key.
            if (payment.ProviderRequestExpiresAt <= DateTime.UtcNow) return null;
            request.IdempotencyKey = payment.IdempotencyKey;
            var metadata = new Dictionary<string, string>
            {
                ["mode"] = "order", ["paymentId"] = payment.Id.ToString(),
                ["orderId"] = order.Id.ToString(), ["restaurantId"] = order.RestaurantId.ToString()!
            };
            var returnTo = $"/checkout?cart={order.CartId}&split=1";
            var success = AppendSessionId(AddReturnTo(_stripeOptions.SuccessUrl, returnTo));
            var embed = payment.IdempotencyKey!.StartsWith("split-embedded-", StringComparison.Ordinal) && !string.IsNullOrWhiteSpace(_stripeOptions.PublishableKey);
            session = await service.CreateAsync(new SessionCreateOptions
            {
                Mode = "payment", UiMode = embed ? "embedded_page" : null,
                SuccessUrl = embed ? null : success, ReturnUrl = embed ? success : null,
                CancelUrl = embed ? null : AddReturnTo(_stripeOptions.CancelUrl, returnTo),
                ExpiresAt = payment.ReservationExpiresAt,
                Metadata = metadata,
                PaymentIntentData = new()
                {
                    ApplicationFeeAmount = payment.PlatformFeeAmountCents > 0 ? payment.PlatformFeeAmountCents : null,
                    Metadata = metadata
                },
                LineItems = [new()
                {
                    Quantity = 1,
                    PriceData = new()
                    {
                        Currency = payment.Currency, UnitAmount = payment.AmountCents,
                        ProductData = new() { Name = $"DineFlow Order #{order.OrderNumber} — Split payment" }
                    }
                }]
            }, request);

            await using var tx = await _dbContext.Database.BeginTransactionAsync();
            await _dbContext.OrderForPayment(order.Id).SingleAsync();
            await _dbContext.Entry(payment).ReloadAsync();
            if (payment.ReservationStatus != PaymentReservationStatus.Held) return null;
            payment.ProviderCheckoutSessionId = session.Id;
            payment.ProviderPaymentIntentId ??= session.PaymentIntentId;
            payment.CheckoutUrl = session.Url;
            payment.UpdatedAt = DateTime.UtcNow;
            await _dbContext.SaveChangesAsync();
            await tx.CommitAsync();
        }
        return session.ClientSecret == null ? null :
            new StripeCheckoutForm(_stripeOptions.PublishableKey, payment.StripeAccountId!, session.ClientSecret);
    }

    private CheckoutStartResult MapResponse(OrderEntity order, Payment payment, string message, string? secret)
    {
        // Never persist client secrets. Get the current one from Stripe on a resume.
        var embedded = string.IsNullOrWhiteSpace(payment.CheckoutUrl);
        if (embedded && (string.IsNullOrWhiteSpace(secret) || string.IsNullOrWhiteSpace(_stripeOptions.PublishableKey)))
            return CheckoutStartResult.Failure(502, "This checkout could not be reopened. Try again shortly.");

        return CheckoutStartResult.Success(new CreateCheckoutSessionResponse
        {
            Message = message,
            SessionId = payment.ProviderCheckoutSessionId!,
            CheckoutUrl = payment.CheckoutUrl ?? "",
            Mode = embedded ? "stripeEmbedded" : "hosted",
            Stripe = embedded ? new StripeCheckoutForm(_stripeOptions.PublishableKey, payment.StripeAccountId!, secret!) : null,
            OrderId = order.Id,
            PaymentId = payment.Id
        });
    }

    private static string NormalizeCurrency(string? currency) =>
        string.IsNullOrWhiteSpace(currency) ? "aud" : currency.Trim().ToLowerInvariant();

    private static string AddReturnTo(string url, string? returnTo) =>
        string.IsNullOrWhiteSpace(returnTo)
            ? url
            : QueryHelpers.AddQueryString(url, "returnTo", returnTo);

    private static string AppendSessionId(string url) =>
        StripeCheckoutReturnUrl.WithSessionId(url);
}
