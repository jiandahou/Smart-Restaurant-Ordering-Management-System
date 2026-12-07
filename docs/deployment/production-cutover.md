# DineFlow first live cutover

Status: **not executed**. This is a one-time runbook, not permission to erase whichever
database happens to be reachable. The approved scope is DineFlow's production
PostgreSQL data (including users, restaurants, menus, carts, orders, payments and
audit records) and DineFlow test uploads in its production S3 bucket. Stripe
accounts, charges, refunds, disputes and Stripe's own records are **out of scope**.

## Stop conditions before deletion

1. Identify the actual EC2 host, Compose project, PostgreSQL database and S3
   bucket/prefix from the running deployment. Do not infer them from example files.
2. Confirm whether any real customers, live-mode Stripe charges, refunds,
   disputes, privacy requests or legal holds exist. If they do, stop and review
   record-keeping obligations; a blanket database wipe is not approved for them.
3. Disable public ordering and stop API writes. Capture a timestamped `pg_dump`
   and an inventory of the exact S3 objects to be removed. Protect the backup
   outside the source checkout, and restore it into a disposable database to
   prove it works. A `pg_restore --list` check alone is insufficient.
4. Complete real platform legal identity, retention job/archive/hold register
   and restore-drill evidence. Production startup refuses invented or missing
   values. Verify these before the destructive step.

## Cutover sequence

1. Freeze a release commit after CI passes. Deploy the production Compose changes
   and verify `ASPNETCORE_ENVIRONMENT=Production`, startup migrations disabled,
   demo seeding disabled, and public demo login disabled.
2. With writes stopped and the exact targets recorded, remove only the approved
   DineFlow database contents and approved test upload objects. Do not use a
   broad `docker compose down -v` or an unqualified S3 bucket deletion.
3. Start PostgreSQL, run the API's one-off `--migrate` command, then start the
   application. Verify the schema, a single bootstrap owner, no demo users,
   restaurants or orders, and working login. Rotate the bootstrap password.
4. Enter the real restaurant identity and menu. The restaurant ABN decision is
   documented separately. The platform operator can leave its own ABN blank
   if it has none.
5. In the Stripe platform's **live** mode, complete activation and use live API
   keys in the server-only `.env.prod`. Never put them in Git, frontend variables
   or chat. The first restaurant must complete a new live Connect onboarding;
   a Sandbox connection does not become a live one.
6. Create two live webhook destinations at
   `https://dineflow.theunknownfish.com/api/payments/stripe/webhook`: one for
   platform events and one for connected-account events. Use their distinct
   signing secrets in `STRIPE_WEBHOOK_SECRET` and
   `STRIPE_CONNECT_WEBHOOK_SECRET`. Event lists are in `docs/stripe-connect.md`.
7. Check Connect `charges_enabled` and `payouts_enabled`, merchant identity,
   platform fee settings, allowed payment methods, webhook 2xx responses,
   readiness and the four DineFlow payment/order views. Keep public ordering
   closed until these checks pass.
8. Use Sandbox for synthetic payments, declines, duplicate webhooks and
   refunds. Stripe's testing guidance prohibits artificial real-card testing
   in live mode. During a controlled soft launch, reconcile the first genuine
   purchase and any genuine refund across DineFlow and the restaurant/platform
   Stripe accounts before wider release.

## Rollback

If migration or startup fails, leave ordering disabled. Do not restore a
pre-cutover database after a live payment has occurred without reconciling
Stripe first. Recover the database from the tested backup only into a known
target, then redeploy the previous release commit. S3 object restoration and
old user/session invalidation are separate checks.

## Outstanding handoffs

- EC2 and S3 read-only access for target inventory, backup and restore drill.
- Confirmation of no live financial/legal records in the database to be erased.
- User completion of Stripe live activation, real legal/bank details and
  Connect onboarding; never transmit these details through this document.
- Production retention maintenance and archive evidence.

References: [Stripe testing](https://docs.stripe.com/testing),
[Stripe Connect direct charges](https://docs.stripe.com/connect/direct-charges.md?platform=web&ui=stripe-hosted),
[Stripe webhooks](https://docs.stripe.com/webhooks),
`docs/reporting-retention-policy.md`.
