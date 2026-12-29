# Stripe Connect production setup

Stripe is the default for existing venues. See [restaurant payment settings](square-payments.md)
for per-venue switching, Square setup and the refund behaviour after switching.

For Stripe orders, DineFlow uses Stripe Connect **direct charges**. Each customer charge is created
inside the restaurant's connected Stripe account. Stripe processing fees and
payment losses are assigned to that restaurant account; DineFlow can collect an
optional application fee from each order.

The platform also supports an optional one-time restaurant activation fee. Both
platform fees default to zero and can be changed by a PlatformOwner from
**Admin → Restaurants → Payments**.

## Required environment variables

```text
STRIPE_SECRET_KEY=sk_live_...
STRIPE_PUBLISHABLE_KEY=pk_live_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_CONNECT_WEBHOOK_SECRET=whsec_...
STRIPE_SUCCESS_URL=https://app.example.com/payment/success
STRIPE_CANCEL_URL=https://app.example.com/payment/cancelled
STRIPE_CONNECT_RETURN_URL=https://app.example.com/admin/restaurants?stripeConnect=return
STRIPE_CONNECT_REFRESH_URL=https://app.example.com/admin/restaurants?stripeConnect=refresh
STRIPE_PLATFORM_FEE_SUCCESS_URL=https://app.example.com/admin/restaurants?platformFee=success
STRIPE_PLATFORM_FEE_CANCEL_URL=https://app.example.com/admin/restaurants?platformFee=cancelled
STRIPE_SUBSCRIPTION_SUCCESS_URL=https://app.example.com/admin/billing?subscription=success
STRIPE_SUBSCRIPTION_CANCEL_URL=https://app.example.com/admin/billing?subscription=cancelled
STRIPE_BILLING_PORTAL_RETURN_URL=https://app.example.com/admin/billing
```

Never put Stripe secret keys or webhook signing secrets in frontend environment
variables.

## Webhook destinations

Create two Stripe event destinations that point to:

```text
https://dineflow.theunknownfish.com/api/payments/stripe/webhook
```

1. **Your account** destination. Store its signing secret in
   `STRIPE_WEBHOOK_SECRET`. Subscribe to:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, and `checkout.session.expired`.
   These events reconcile the optional one-time activation fee.
   If restaurants are billed by subscription, also subscribe to
   `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `invoice.paid`, and
   `invoice.payment_failed`. Without these a subscription that lapses is never
   noticed, and one that is paid never clears — the restaurant is stopped from
   taking orders over an invoice Stripe settled days earlier.
2. **Connected accounts** destination. Store its separate signing secret in
   `STRIPE_CONNECT_WEBHOOK_SECRET`. Subscribe to:
   `account.updated`, `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired`,
   `payment_intent.succeeded`, `payment_intent.payment_failed`,
   `payment_intent.canceled`, `refund.created`, `refund.updated`,
   `refund.failed`, and `charge.refunded`.
   Also subscribe to `charge.dispute.created`, `charge.dispute.updated`, and
   `charge.dispute.closed` so dispute activity appears in DineFlow reports.

The endpoint records every Stripe event ID, ignores duplicates, rejects events
from the wrong connected account, and prevents older events from regressing a
settled payment.

Each secret speaks only for its own destination: an event carrying a connected
account id is accepted only when signed with `STRIPE_CONNECT_WEBHOOK_SECRET`,
and one carrying none only with `STRIPE_WEBHOOK_SECRET`. A mismatch is refused
in exactly the words a bad signature gets, so probing the endpoint reveals
nothing about which secret belongs where.

**This binding needs both secrets to be set, and to differ.** Configure only one,
or paste the same value into both, and there is nothing to bind against: the
endpoint falls back to accepting whatever either secret signed. It says so at
startup —

```text
warn: Stripe.Webhooks[0]
      Stripe:ConnectWebhookSecret is not set, so webhook events cannot be bound
      to the endpoint that delivered them.
```

— which is worth reading the first time a deployment starts, because nothing
else about the running service looks any different.

## Sandbox testing workflow

Use separate sandbox connected accounts for independent scenarios instead of
trying to move one account backward through onboarding states.

1. **Onboarding happy path:** connect a new restaurant and confirm that Stripe
   receives the restaurant name, contact email, phone, address, and service
   description from DineFlow. The merchant must still supply or confirm legal
   entity, representative, tax, and payout bank details.
2. **Incomplete onboarding:** leave onboarding before submission, return to
   DineFlow, and verify that online payments remain unavailable and the
   restaurant status explains what information is still due.
3. **Successful direct charge:** complete checkout with a Stripe test payment
   method. Confirm that the charge is in the restaurant's connected account and
   that only the configured application fee appears in the platform account.
4. **Declined payment:** use an official Stripe declined-payment test method and
   verify that DineFlow never marks the payment or order as paid.
5. **Refunds:** run both partial and full refunds. Confirm that the refund is
   created in the connected account and that the proportional application fee
   is returned when applicable.
6. **Webhook reliability:** send connected-account events through the local
   Stripe CLI listener, replay an event with the same Stripe event ID, and
   confirm that no duplicate payment, refund, or activity entry is created.
7. **Account remediation:** create additional test connected accounts with
   Stripe's test verification values to exercise requirements-due, verification
   failure, and disabled-payment states.
8. **Reset:** delete the test-mode connected account in Stripe, then clear the
   restaurant's Stripe binding in DineFlow before starting the scenario again.

Only use Stripe-provided test data in a sandbox. Never enter a real person's
identity, tax, bank, or card details for automated testing.

## Go-live checklist

- Apply the latest EF Core migration before starting the new API version.
- Complete the platform's Stripe Connect profile and live-mode activation.
- Connect the real first restaurant in live mode, finish onboarding, then verify that both
  `charges_enabled` and `payouts_enabled` show as enabled in DineFlow.
- In Sandbox, place and pay a low-value order, then confirm the charge in the restaurant's
  connected account and any application fee in the platform account.
- In Sandbox, test a full refund and a partial refund. DineFlow issues the refund in the
  restaurant account and asks Stripe to return the corresponding application
  fee.
- Confirm both live webhook destinations receive their respective events and return HTTP 2xx;
  in Sandbox, replay the same event to verify idempotency.
- Do not create artificial real-card transactions just to test the live integration.
  Stripe's [testing guidance](https://docs.stripe.com/testing) says to use Sandbox
  for testing, not real payment details in live mode. During a controlled soft launch,
  reconcile the first genuine customer purchase and any genuine refund against DineFlow
  and both Stripe accounts.
