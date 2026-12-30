# Choosing Stripe or Square for restaurant orders

Each restaurant has one active online processor. Existing restaurants keep Stripe by default. A restaurant owner can change their own venue. A platform owner can change any venue and edit platform pricing.

## For restaurant owners

1. In **Restaurants → Restaurants**, open **Payments** for the venue. The badge shows which provider is active. Selecting a tab only opens its settings.
2. For **Square**, click **Connect Square** and authorise DineFlow as the seller. Return to the same signed-in browser. Choose the location that should receive the funds and click **Use Square for new payments**. A single available location is preselected for review. You still need to confirm it.
3. For **Stripe**, complete Stripe Connect onboarding or refresh its status. Click **Use Stripe for new payments** when switching back.
4. Check the provider badge, then place a sandbox order. Look for the provider on the payment row, refund confirmation and exported CSV.

Square currently supports Australian venues charging AUD. The selected Square location must belong to the connected seller, be active in Australia, use AUD and allow card processing. The counter payment policy works independently. DineFlow subscriptions and one-time setup charges continue through Stripe.

An existing Stripe session or submitted Square payment stays with the processor that opened it. An unsubmitted Square form has no reservation. If the owner changes provider or location while that form is open, the customer must refresh before paying. The server checks the eligible diner, order, location, amount and platform fee before it sends a charge.

**Keep both accounts connected after a switch.** Refunds, receipts, reconciliation and disputes follow the original payment. Disconnecting an active Square account pauses online payments. A pending payment, refund or refund request can prevent disconnection. After a transaction, reconnect the same Square seller to resume refunds. Revoking access in the Square dashboard can affect several locations.

### Reading payments and refunds

Open **Payments** and search for the order number. An unsuccessful attempt shows the attempted amount and has no refundable balance. A pending refund reserves its amount. Wait for confirmation before issuing another refund. Once confirmed, the customer's receipt shows the total returned and the amount they paid after refunds.

Square can report the processing fee after the payment or even after a refund. **Net before refunds** is the original charge less processing and platform fees. Check the refund history for money returned to the customer and the provider dashboard for the final payout.

The payment list updates when the restaurant receives a change. If an update is missed, the visible page makes a limited number of read-only checks. Use **Refresh** to reread DineFlow's records or **Re-sync from Square** to check the original provider when a fee or confirmation is still missing.

## For the platform operator

### Release order

1. Back up PostgreSQL. Apply `20261227093249_AddRestaurantPaymentProviders` with the existing release migration command, `dotnet DineFlow.Api.dll --migrate`. The new column defaults to Stripe and existing payment identifiers are preserved.
2. Release the backend and frontend together. The customer terms and privacy version fields must match. Keep the [Stripe Connect settings and both webhook destinations](stripe-connect.md) in place. The production API still validates the Stripe configuration at startup.
3. Leave the Square credentials empty until an app is ready. This keeps the existing Stripe path available. Use distinct Square apps or credentials and encryption keys for test and live environments.
4. In the Square Developer Console, configure [OAuth](https://developer.squareup.com/docs/oauth-api/create-urls-for-square-authorization) and a webhook subscription for the same environment. Use the exact public URLs below, substituting the real hosts. For separate control and ordering domains, use the signed-in control origin for OAuth and the externally reachable API origin for notifications.

| Backend variable | Value |
| --- | --- |
| `SQUARE_ENVIRONMENT` | `Sandbox` for development and staging, `Production` for live. The production API disables Sandbox. |
| `SQUARE_APPLICATION_ID` | Application ID for that environment. Sandbox IDs start with `sandbox-`. |
| `SQUARE_APPLICATION_SECRET` | OAuth application secret from the Developer Console. |
| `SQUARE_TOKEN_ENCRYPTION_KEY` | Base64 encoding of 32 random bytes, generated once for this environment. |
| `SQUARE_REDIRECT_URL` | `https://app.example.com/admin/restaurants` |
| `SQUARE_WEBHOOK_URL` | `https://app.example.com/api/payments/square/webhook` |
| `SQUARE_WEBHOOK_SIGNATURE_KEY` | Signature key of this exact webhook subscription. |

Generate the encryption key with `openssl rand -base64 32` in a secure environment. Keep it in the deployment secret store and back it up separately from PostgreSQL. All API replicas need the same value. Replacing this key without migrating the encrypted grants requires reauthorisation. Never put secrets in a `VITE_` variable, screenshots, source control or browser storage. Keep callback query strings, authorisation headers and payment bodies out of proxy and application logs. The supplied Nginx config omits query strings and referrers from its access log.

The server requests `MERCHANT_PROFILE_READ`, `PAYMENTS_READ`, `PAYMENTS_WRITE`, `PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS` and `DISPUTES_READ`. The OAuth state is bound to the signed-in owner and venue, expires in ten minutes and can be claimed once. The API encrypts the seller grant and [renews the token](https://developer.squareup.com/docs/oauth-api/receive-and-manage-tokens) every seven days, including when Stripe is selected.

### Windows test deployment

The `jianda` workflow uses the GitHub environment `jianda-square-sandbox`. Restrict deployment to the exact branch `jianda` with no tag rules. Store `SQUARE_APPLICATION_ID`, `SQUARE_APPLICATION_SECRET`, `SQUARE_WEBHOOK_SIGNATURE_KEY` and `SQUARE_TOKEN_ENCRYPTION_KEY` as environment secrets. The workflow passes these to the backend at startup. Keep the shared Windows base file and the separate demo environment free of these sandbox values.

The test override pins Sandbox and the two addresses registered in Square.

- OAuth returns to `https://control-test-dineflow.theunknownfish.com/admin/restaurants`.
- Webhooks go to `https://api-test-dineflow.theunknownfish.com/api/payments/square/webhook`.

The isolated Compose project is `dineflow-jianda-test`. The runner builds the triggering revision and serves the compiled frontend on port 5273. An unsigned POST with an empty JSON object to the local webhook must return HTTP 401. HTTP 503 indicates missing configuration. Verify an actual subscribed event and its response in the Square developer console before accepting the integration. If the local checks succeed and Cloudflare returns [error 1033](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1033/), check the tunnel assigned to these test hosts.

### Webhooks and fees

Use Square API version `2026-12-16` for parity with the client. Subscribe to the following events.

| Events | Effect |
| --- | --- |
| `payment.created`, `payment.updated` | Confirm charges, update settlement fees and handle payments that arrive after cancellation. |
| `refund.created`, `refund.updated` | Update partial, full and seller-dashboard refunds. |
| `dispute.created`, `dispute.state.updated` | Record the amount, reason, state and evidence deadline. Manage evidence in Square. |
| `oauth.authorization.revoked` | Disable the revoked grant and prompt the restaurant to reconnect. |

Preserve the raw request body and the `x-square-hmacsha256-signature` header. The [signature calculation](https://developer.squareup.com/docs/webhooks/step3validate) uses the exact configured notification URL, including the scheme, host and path. Redirects and an extra trailing slash can cause validation failures. Monitor repeated 401 or 503 responses and failed token renewals.

The platform's configured per-order percentage applies to both providers. Square charges the seller location. A nonzero application fee requires an eligible platform account in the same country and currency. Check [Square’s Australian fee requirements and limits](https://developer.squareup.com/docs/payments-api/take-payments-and-collect-fees). The server rejects a fee above 60% for orders below A$8 or above 90% for orders of A$8 or more. Square handles [proportional application fee refunds](https://developer.squareup.com/docs/payments-api/collect-fees/payment-with-app-fee-refund) by default. Confirm actual figures in the seller and platform dashboards.

### Customer checkout

Use HTTPS for the page and all callbacks. The browser loads [Stripe Embedded Checkout](https://docs.stripe.com/checkout/embedded/quickstart) or the [Square Web Payments SDK](https://developer.squareup.com/docs/web-payments/take-card-payment) directly from the provider. The backend receives a one-time Square token. A Stripe session secret is returned only to the authorised checkout. Older hosted Stripe links remain usable.

The production Nginx config limits script sources. Check any additional CDN or reverse-proxy rules against [Square’s CSP guide](https://developer.squareup.com/docs/web-payments/content-security-policy) and [Stripe’s integration guidance](https://docs.stripe.com/security/guide). Test scripts, frames and outbound requests on the public domain. Register and verify each [Apple Pay domain](https://developer.squareup.com/docs/web-payments/apple-pay) before offering it. Verify [Google Pay](https://developer.squareup.com/docs/web-payments/google-pay) on supported devices. Wallet availability depends on the browser, device, merchant and domain.

### Acceptance and rollback

Use a Square Sandbox test seller and Stripe test connected account in staging. Use provider-supplied test methods only. Automated tests use local doubles and cannot establish real account eligibility or settlement.

Before connecting a Sandbox seller, open the [Square Developer Console](https://developer.squareup.com/apps) in the same browser profile as DineFlow. Under **Sandbox test accounts**, open **Square Dashboard** for the Australian test seller and leave it open. [Square requires this seller session](https://developer.squareup.com/docs/oauth-api/walkthrough) before showing the permission screen. Generating an authorisation in the console alone does not connect a DineFlow venue.

If Square opens a blank page, return to **Payments → Square**, check the seller dashboard is still signed in and click **Connect Square** again. Each link expires after ten minutes and starting over replaces the previous link. After approval, check that DineFlow shows **Sandbox · Connected** before selecting the location.

- Connect a seller, cancel a second connection attempt, and check that the active provider stays unchanged. Verify that a second restaurant remains on Stripe.
- Submit one Square order from a phone. Confirm the receipt, location, fee, order status, customer history and kitchen ticket. Exercise a decline, a cancelled wallet and a repeated click.
- Leave the payment and refund request lists open while a guest requests a refund. Approve it once. Check the transition from processing to approved, the remaining balance and any delayed fee without manually refreshing. Confirm that a full refund still appears on the customer receipt.
- Interrupt the browser response after submitting. Verify a single charge in Square, then allow a signed webhook or background sync to settle it. Check that a replay creates no additional receipt, ticket or refund.
- Switch to Stripe and finish a new Stripe order. Check the connected account, return page and Stripe webhook. Partially refund the Square order, then refund its remaining balance. Reverse the test with an older Stripe order while Square is active.
- Verify that live-mode refund confirmation is determined by the original processor. Compare payment references and amounts in the exported CSV and both dashboards.

For a per-venue rollback, choose an onboarded Stripe account and keep Square configured. Monitor outstanding payments and refunds until resolved. If a charge is uncertain, use **Payments → Re-sync** and inspect the original provider dashboard before collecting any more money. The worker checks pending attempts every two minutes. It retries a lost refund response with the same key for up to 24 hours. Investigate older unresolved requests manually. Preserve the new tables, keys, webhook subscriptions and compatible backend while historical payments need them.
