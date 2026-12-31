using System.Security.Cryptography;
using System.Text.Json;
using DineFlow.Api.Authorization;
using DineFlow.Api.Contracts.Payments;
using DineFlow.Api.Options;
using DineFlow.Api.Services;
using DineFlow.Api.Services.Square;
using DineFlow.Infrastructure.Carts;
using DineFlow.Infrastructure.Orders;
using DineFlow.Infrastructure.Payments;
using DineFlow.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace DineFlow.Api.Controllers;

[ApiController, AllowAnonymous, EnableRateLimiting(RateLimitPolicies.CartAccess)]
[Route("api/public/carts/{cartId:guid}/split-bill")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[SplitErrors(Order = -3000)]
public sealed class SplitBillController(AppDbContext db, CartAccessService access, CartTokenFailureTracker failures,
    IOptions<SquareOptions> squareOptions, IOptions<StripeOptions> stripeOptions,
    StripeOrderCheckoutService stripe, SquareOrderPaymentProvider square, StripeCheckoutSessionExpiry expiry,
    OrderPaymentService payments, ReportLogWriter reports) : ControllerBase
{
    private async Task<SplitBill> LoadAsync(Guid cartId, CancellationToken ct)
    {
        var auth = await access.AuthorizeAsync(cartId, Request.Headers["X-Cart-Participant-Token"], ct);
        var source = HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        if (auth.Participant == null)
        {
            failures.RecordFailure(source);
            if (failures.IsLockedOut(source)) throw new BillError("RATE_LIMITED", "Try again later.", 429);
            throw new BillError("FORBIDDEN", "A valid cart participant token is required.", 403);
        }
        failures.Clear(source);
        if (auth.Cart is not { Status: CartStatus.Submitted, OrderType: OrderType.DineIn, OrderId: Guid id } cart)
            throw new BillError("BILL_UNAVAILABLE", "A submitted dine-in cart is required.");

        // Lock before reading any related rows. A waiting SELECT with joins can see stale allocations.
        var order = await db.OrderForPayment(id).SingleOrDefaultAsync(ct);
        if (order == null || order.CartId != cartId || order.RestaurantId != cart.RestaurantId ||
            order.OrderType != OrderType.DineIn) throw new BillError("BILL_UNAVAILABLE", "Order unavailable.");
        var venue = await db.PaymentVenue(cart.RestaurantId).SingleAsync(ct);
        await db.Entry(order).Reference(o => o.Table).LoadAsync(ct);
        await db.Entry(order).Collection(o => o.OrderItems).Query().Include(i => i.SelectedOptions).LoadAsync(ct);
        await db.Entry(order).Collection(o => o.Payments).Query().Include(p => p.Refunds).LoadAsync(ct);
        var plan = await db.OrderPaymentPlans.FindAsync([id], ct);
        var allocations = await db.PaymentSplitAllocations.Where(a => a.OrderId == id && a.ReleasedAt == null)
            .ToListAsync(ct);
        var provider = squareOptions.Value.AllowsOnlinePayment(venue) &&
            (venue.OnlinePaymentProvider != PaymentProviders.Stripe || !string.IsNullOrWhiteSpace(stripeOptions.Value.SecretKey))
            ? venue.OnlinePaymentProvider : null;
        HttpContext.Items["revision"] = order.PaymentRevision;
        return new SplitBill(order, auth.Participant.Id, cart.SubmittedByParticipantId == auth.Participant.Id,
            plan, allocations, provider);
    }

    private async Task<SplitBill> ReadAsync(Guid cartId, CancellationToken ct)
    {
        db.ChangeTracker.Clear();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var bill = await LoadAsync(cartId, ct);
        await tx.CommitAsync(ct);
        return bill;
    }

    [HttpPost("join")]
    public async Task<IActionResult> Join(Guid cartId, JoinSplitBillRequest request, CancellationToken ct)
    {
        var source = HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        if (failures.IsLockedOut(source)) throw new BillError("RATE_LIMITED", "Try again later.", 429);

        var cart = string.IsNullOrWhiteSpace(request.QrToken) ? null : await db.Carts
            .SingleOrDefaultAsync(c => c.Id == cartId && c.Table != null && c.Table.IsActive &&
                c.Table.RestaurantId == c.RestaurantId && c.Table.QrToken == request.QrToken, ct);
        if (cart == null)
        {
            if (failures.RecordFailure(source)) throw new BillError("RATE_LIMITED", "Try again later.", 429);
            throw new BillError("FORBIDDEN", "A valid table QR token is required to join this split bill.", 403);
        }
        failures.Clear(source);

        static BillError Unavailable() => new("BILL_UNAVAILABLE", "This table split bill is no longer open.");
        if (cart.Status != CartStatus.Submitted || cart.OrderType != OrderType.DineIn || cart.OrderId is not Guid id)
            throw Unavailable();

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var order = await SplitBill.OpenTableOrders(db.OrderForPayment(id), cart.RestaurantId)
            .SingleOrDefaultAsync(o => o.CartId == cartId, ct) ?? throw Unavailable();
        var venue = await db.PaymentVenue(cart.RestaurantId).SingleOrDefaultAsync(ct);
        if (venue == null || !venue.IsActive || !squareOptions.Value.AllowsOnlinePayment(venue))
            throw Unavailable();
        await db.Entry(order).Collection(o => o.Payments).Query().Include(p => p.Refunds).LoadAsync(ct);
        if (OrderPaymentBalanceService.Calculate(order).RemainingCents <= 0) throw Unavailable();

        var token = Request.Headers["X-Cart-Participant-Token"].ToString();
        var participant = (await access.AuthorizeAsync(cartId, token, ct)).Participant;
        if (participant == null)
        {
            (participant, token) = access.AddParticipant(cartId, null, DateTime.UtcNow);
            await db.SaveChangesAsync(ct);
        }
        await tx.CommitAsync(ct);
        return Ok(new { cartId, participantId = participant.Id, participantToken = token,
            orderId = order.Id, order.OrderNumber });
    }

    [HttpGet]
    public async Task<IActionResult> Get(Guid cartId, CancellationToken ct) =>
        Ok((await ReadAsync(cartId, ct)).Response());

    [HttpPut]
    public async Task<IActionResult> Configure(Guid cartId, ConfigureSplitBill request, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var bill = await LoadAsync(cartId, ct);
        if (Request.Headers.TryGetValue("Idempotency-Key", out var key))
        {
            var prefix = $"split-config:{Hash(key.ToString())}:";
            var stamp = prefix + Hash(new { bill.Participant, request });
            var previous = await db.CartMutations.Where(m => m.CartId == cartId && m.IdempotencyKey.StartsWith(prefix))
                .Select(m => m.IdempotencyKey).SingleOrDefaultAsync(ct);
            if (previous == stamp) return Ok(bill.Response());
            if (previous != null) throw new BillError("IDEMPOTENCY_CONFLICT", "This key was used for another configuration.");
            db.CartMutations.Add(new() { CartId = cartId, IdempotencyKey = stamp });
        }
        var create = bill.Plan == null;
        bill.Configure(request);
        if (create) db.OrderPaymentPlans.Add(bill.Plan!);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Ok(bill.Response());
    }

    [HttpPost("quote")]
    public async Task<IActionResult> Quote(Guid cartId, SplitSelection request, CancellationToken ct)
    {
        var bill = await ReadAsync(cartId, ct);
        var amount = bill.Select(request).Sum(a => a.AmountCents);
        var venue = bill.Order.Restaurant!;
        return Ok(new
        {
            bill.Balance.Revision, amountCents = amount, bill.Currency,
            remainingAfterPaymentCents = bill.Balance.RemainingCents - amount, bill.Provider,
            square = bill.Provider == PaymentProviders.Square ? new SquareCheckoutForm(
                squareOptions.Value.ApplicationId, venue.SquareLocationId!, squareOptions.Value.Sandbox,
                amount, bill.Currency, venue.CountryCode.ToUpperInvariant()) : null
        });
    }

    private static string Hash<T>(T value) =>
        Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(value)));

    private Guid Key() => Guid.TryParse(Request.Headers["Idempotency-Key"], out var key) && key != Guid.Empty
        ? key : throw new BillError("INVALID_IDEMPOTENCY_KEY", "A UUID Idempotency-Key is required.", 400);

    [HttpPost("payments")]
    public async Task<IActionResult> Pay(Guid cartId, SplitSelection request, CancellationToken ct)
    {
        var key = Key();
        var hash = Hash(request);
        Payment payment;
        bool replay;
        await using (var tx = await db.Database.BeginTransactionAsync(ct))
        {
            var bill = await LoadAsync(cartId, ct);
            var existing = bill.Order.Payments.SingleOrDefault(p => p.ClientRequestId == key);
            replay = existing != null;
            if (existing != null)
            {
                if (existing.CartParticipantId != bill.Participant || existing.RequestHash != hash)
                    throw new BillError("IDEMPOTENCY_CONFLICT", "This key was used for a different request.");
                payment = existing;
            }
            else
            {
                payment = Reserve(bill, request, key, hash);
                await db.SaveChangesAsync(ct);
            }
            await tx.CommitAsync(ct);
        }

        StripeCheckoutForm? form = null;
        if (payment.ReservationStatus == PaymentReservationStatus.Held)
        {
            if (payment.Provider == PaymentProviders.Stripe)
            {
                try
                {
                    form = await stripe.OpenSplitAsync(payment);
                }
                catch (Stripe.StripeException ex) when (ex.HttpStatusCode == System.Net.HttpStatusCode.BadRequest &&
                    ex.StripeError?.Type == "invalid_request_error")
                {
                    await ReleaseAsync(cartId, payment.Id, PaymentStatus.Failed, CancellationToken.None);
                }
                catch (Exception ex) when (ex is Stripe.StripeException or HttpRequestException or OperationCanceledException)
                {
                    // Never release an ambiguous create. Replaying this exact key recovers the same session.
                    throw new BillError("PROVIDER_PENDING", "Retry this payment with the same key.", 503);
                }
            }
            else if (!replay)
                await square.ChargeSplitAsync(payment, request.Checkout!.SquareToken!);
        }
        var current = await ReadAsync(cartId, ct);
        var p = Own(current, payment.Id);
        if (p.ReservationStatus == PaymentReservationStatus.Released)
            throw new BillError("PAYMENT_FAILED", "The attempt is closed. Start a new payment.", 402);
        var pending = p.ReservationStatus == PaymentReservationStatus.Held;
        var isStripe = p.Provider == PaymentProviders.Stripe;
        if (pending && isStripe && form == null && p.CheckoutUrl == null)
            throw new BillError("PROVIDER_PENDING", "Payment confirmation is pending.", 503);
        var b = current.Balance;
        return StatusCode(!isStripe && pending ? 202 : 200, new
        {
            paymentId = p.Id, p.OrderId, p.Provider,
            mode = isStripe ? (p.CheckoutUrl == null ? "embedded" : "hosted") : pending ? "pending" : "complete",
            p.AmountCents, current.Currency, paymentStatus = p.Status.ToString(),
            orderPaymentStatus = current.Status.ToString(), b.RemainingCents, b.IsFullyPaid, b.Revision,
            checkoutUrl = pending ? p.CheckoutUrl : null, stripe = pending ? form : null
        });
    }

    private Payment Reserve(SplitBill bill, SplitSelection request, Guid key, string hash)
    {
        var allocations = bill.Select(request);
        var order = bill.Order;
        var venue = order.Restaurant!;
        var amount = allocations.Sum(a => a.AmountCents);
        var isSquare = bill.Provider == PaymentProviders.Square;
        if (request.Checkout?.AmountCents is long supplied && supplied != amount)
            throw new BillError("STALE_BILL", "The payment amount changed.");
        if ((isSquare && (request.Checkout?.SquareToken is not string token ||
            !SquareOrderPaymentProvider.IsWebToken(token) || request.Checkout.AmountCents == null ||
            request.Checkout.LocationId != venue.SquareLocationId)) ||
            !isSquare && request.Checkout?.SquareToken != null) throw BillError.Invalid();

        var payment = new Payment
        {
            Order = order, OrderId = order.Id, CartParticipantId = bill.Participant,
            SplitMode = bill.Plan!.Mode, ClientRequestId = key, RequestHash = hash,
            AmountCents = amount, Currency = bill.Currency.ToLowerInvariant(), Provider = bill.Provider!,
            SquareMerchantId = isSquare ? venue.SquareMerchantId : null,
            SquareLocationId = isSquare ? venue.SquareLocationId : null,
            StripeAccountId = isSquare ? null : venue.StripeAccountId,
            ReservationStatus = PaymentReservationStatus.Held,
            ReservationExpiresAt = isSquare ? DateTime.UtcNow.AddMinutes(3) : HostedCheckoutExpiry.ExpiresAt(DateTime.UtcNow),
            ProviderRequestExpiresAt = DateTime.UtcNow.AddMinutes(isSquare ? 3 : 25)
        };
        payment.PlatformFeeAmountCents = PlatformFeeCalculator.CalculateOrderFee(payment.AmountCents, bill.Plan.PlatformFeeBps);
        payment.IdempotencyKey = isSquare ? $"sq-{payment.Id:N}" :
            request.Checkout?.Embedded == true ? $"split-embedded-{payment.Id:N}" : $"split-hosted-{payment.Id:N}";
        db.Payments.Add(payment);
        foreach (var allocation in allocations) allocation.PaymentId = payment.Id;
        db.PaymentSplitAllocations.AddRange(allocations);
        order.PaymentRevision++;
        order.PaymentStatus = bill.Status;
        order.UpdatedAt = payment.CreatedAt;
        reports.AddPaymentEvent(order, payment, null, "payment.requested", null, "Pending", "Split payment reserved.");
        return payment;
    }

    private static Payment Own(SplitBill bill, Guid id) =>
        bill.Order.Payments.SingleOrDefault(p => p.Id == id && p.CartParticipantId == bill.Participant && p.SplitMode != null)
        ?? throw new BillError("FORBIDDEN", "This payment does not belong to you.", 403);

    [HttpGet("payments/{paymentId:guid}")]
    public async Task<IActionResult> Poll(Guid cartId, Guid paymentId, CancellationToken ct)
    {
        var bill = await ReadAsync(cartId, ct);
        var payment = Own(bill, paymentId);
        var b = bill.Balance;
        return Ok(new { paymentId, paymentStatus = payment.Status.ToString(), orderPaymentStatus = bill.Status.ToString(),
            payment.AmountCents, b.RemainingCents, b.IsFullyPaid,
            canRetry = payment.ReservationStatus == PaymentReservationStatus.Released && bill.CanStart, b.Revision });
    }

    [HttpPost("payments/{paymentId:guid}/cancel")]
    public async Task<IActionResult> Cancel(Guid cartId, Guid paymentId, CancellationToken ct)
    {
        Key();
        var bill = await ReadAsync(cartId, ct);
        var payment = Own(bill, paymentId);
        if (payment.ReservationStatus == PaymentReservationStatus.Held)
        {
            if (payment.Provider == PaymentProviders.Stripe &&
                await expiry.CloseForProviderSwitchAsync(bill.Order, payment, ct))
                bill = await ReleaseAsync(cartId, paymentId, PaymentStatus.Expired, ct);
            else
            {
                await payments.SyncAsync(payment, null, ct);
                bill = await ReadAsync(cartId, ct);
            }
            payment = Own(bill, paymentId);
        }
        if (OrderPaymentBalanceService.Captured(payment))
            throw new BillError("PAYMENT_CAPTURED", "Payment has already been captured.");
        return StatusCode(payment.ReservationStatus == PaymentReservationStatus.Held ? 202 : 200, bill.Response());
    }

    private async Task<SplitBill> ReleaseAsync(Guid cartId, Guid id, PaymentStatus status, CancellationToken ct)
    {
        db.ChangeTracker.Clear();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var bill = await LoadAsync(cartId, ct);
        var payment = Own(bill, id);
        if (payment.ReservationStatus == PaymentReservationStatus.Held &&
            (status == PaymentStatus.Expired || payment.ProviderCheckoutSessionId == null))
        {
            payment.Status = status;
            payment.UpdatedAt = DateTime.UtcNow;
            await OrderPaymentBalanceService.RefreshAsync(db, bill.Order, payment, ct);
            await db.SaveChangesAsync(ct);
        }
        await tx.CommitAsync(ct);
        return bill;
    }
}

internal sealed class SplitErrorsAttribute : ActionFilterAttribute
{
    public override void OnActionExecuting(ActionExecutingContext context)
    {
        if (!context.ModelState.IsValid)
            context.Result = new BadRequestObjectResult(new { code = "INVALID_SELECTION", message = "Invalid split bill request." });
    }

    public override void OnActionExecuted(ActionExecutedContext context)
    {
        if (context.Exception is not BillError error) return;
        context.ExceptionHandled = true;
        context.Result = new ObjectResult(new
        {
            code = error.Code, message = error.Message, currentRevision = context.HttpContext.Items["revision"],
            retryable = error.Code is "STALE_BILL" or "PAYMENT_IN_PROGRESS" or "PROVIDER_PENDING"
        }) { StatusCode = error.Status };
    }
}
