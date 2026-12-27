import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, CreditCard, Loader2, RefreshCw } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import {
  createRestaurantPlatformFeeCheckout,
  getRestaurantOperations,
  openRestaurantBillingPortal,
  startRestaurantSubscriptionCheckout,
  syncRestaurantBilling,
  type RestaurantBillingStanding,
  type RestaurantOperations,
} from '../api/auth'
import { useAuth } from '../auth/AuthContext'
import { useRestaurantPrinting } from '../printing/RestaurantPrintingContext'
import { publishOperationalStatusInvalidated } from '../lib/operationalNotifications'
import { formatMoney } from '../lib/formatMoney'
import { RestaurantCombobox } from '../components/admin/RestaurantCombobox'
import { usePrimaryRestaurant } from '../components/admin/usePrimaryRestaurant'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card'

/** On the restaurant's clock, because that is the clock the moment was chosen on. */
function formatMoment(value: string | null, timeZone: string) {
  if (!value) return null

  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short', timeZone })
      .format(new Date(value))
  } catch {
    // An unknown zone should cost the reader a label, not the whole sentence.
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' })
      .format(new Date(value))
  }
}

/**
 * How long is left, in the words somebody reads once and acts on.
 *
 * <p>
 * Rounded down for the same reason the bell rounds down: this is time before a deadline, and a
 * number that overstates it costs somebody the day they thought they had.
 * </p>
 */
function describeRemaining(suspendsAt: string | null, now: number) {
  if (!suspendsAt) return null

  // Past the deadline there is no countdown to give. Saying "less than an hour" beside a date that
  // has already been and gone is worse than saying nothing.
  const remainingMs = new Date(suspendsAt).getTime() - now
  if (remainingMs <= 0) return null

  const hours = Math.floor(remainingMs / (60 * 60 * 1000))

  if (hours <= 1) return 'less than an hour'
  if (hours < 48) return `${hours} hours`

  return `${Math.floor(hours / 24)} days`
}

function StandingBadge({ billing }: { billing: RestaurantBillingStanding }) {
  const behind = billing.standing === 'PastDue' || billing.standing === 'Suspended'
  const tone = billing.blocksOrdering ? 'error' : behind ? 'warning' : 'ok'

  const label = billing.blocksOrdering
    ? 'Online ordering paused'
    : behind
      ? 'Payment due'
      : billing.standing === 'Current'
        ? 'Paid up'
        : 'No charge'

  return (
    <span className="billing-standing-badge" data-tone={tone}>
      {tone === 'ok' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
      {label}
    </span>
  )
}

/**
 * What this restaurant owes the platform, and the one button that settles it.
 *
 * <p>
 * Its own page rather than a tab inside the restaurant admin dialog, because the person who has to
 * pay is a restaurant owner arriving from a warning that says their ordering is about to stop. That
 * warning needs somewhere to send them. A dialog reached by searching a list of restaurants is not
 * a place you can link to.
 * </p>
 */
export function AdminBillingPage() {
  const { user } = useAuth()
  const { printRestaurants, isPlatformOwner } = useRestaurantPrinting()
  const [searchParams, setSearchParams] = useSearchParams()
  const { primaryRestaurant } = usePrimaryRestaurant(isPlatformOwner ? user?.id : undefined, printRestaurants)
  const requested = searchParams.get('restaurantId')
  // A stale billing link must never fall through to the charges of another shop.
  const restaurantId = isPlatformOwner
    ? requested ? printRestaurants.find((item) => item.id === requested)?.id : primaryRestaurant?.id
    : user?.restaurantId

  return (
    <main className="content-grid admin-billing">
      <header className="workspace-heading">
        <div>
          <h1>Platform billing</h1>
          <p>Fees, payment status and billing details</p>
        </div>
        {isPlatformOwner && (
          <RestaurantCombobox
            aria-label="Billing restaurant"
            restaurants={printRestaurants}
            value={restaurantId ?? ''}
            compact
            onValueChange={(id) => {
              const next = new URLSearchParams(searchParams)
              next.set('restaurantId', id)
              next.delete('platformFee')
              setSearchParams(next)
            }}
          />
        )}
      </header>
      {restaurantId ? (
        <RestaurantBilling key={restaurantId} restaurantId={restaurantId} />
      ) : (
        <Card>
          <CardHeader>
            <CardDescription>
              {isPlatformOwner
                ? 'Select a restaurant to see its platform charges.'
                : 'This account is not assigned to a restaurant.'}
            </CardDescription>
          </CardHeader>
        </Card>
      )}
    </main>
  )
}

function RestaurantBilling({ restaurantId }: { restaurantId: string }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const [operations, setOperations] = useState<RestaurantOperations | null>(null)
  const [loading, setLoading] = useState(true)
  const active = useRef(false)
  const [startingCheckout, setStartingCheckout] = useState(false)
  // The countdown has to move. A page left open on "13 days" for a week is worse than no
  // countdown, because it is a number somebody will act on.
  const [now, setNow] = useState(() => Date.now())
  const returnHandledRef = useRef<string | null>(null)

  const load = useCallback(async () => {
    try {
      const result = await getRestaurantOperations(restaurantId)
      if (active.current && result.id === restaurantId) setOperations(result)
    } catch (error) {
      if (!active.current) return
      toast.error('Could not load billing', {
        description: error instanceof Error ? error.message : 'Please try again.',
      })
    } finally {
      if (active.current) setLoading(false)
    }
  }, [restaurantId])

  useEffect(() => {
    active.current = true
    let cancelled = false
    void Promise.resolve().then(() => { if (!cancelled) return load() })
    return () => {
      cancelled = true
      active.current = false
    }
  }, [load])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  // Returning from Stripe. The truth arrives by webhook moments later, so this refetches rather
  // than claiming the payment landed. Guarded by a ref and done off an await, the same shape the
  // restaurants page uses for this return, so a re-render cannot replay it.
  useEffect(() => {
    const result = searchParams.get('platformFee')
    if (!result || returnHandledRef.current === result) return

    returnHandledRef.current = result
    if (result === 'success') {
      toast.success('Payment submitted', {
        description: 'Stripe confirmation can take a moment. Use Check with Stripe to refresh.',
      })
      publishOperationalStatusInvalidated(restaurantId)
    } else if (result === 'cancelled') {
      toast.info('Checkout cancelled')
    }

    const next = new URLSearchParams(searchParams)
    next.delete('platformFee')
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams, restaurantId])

  const billing = operations?.billing ?? null
  const remaining = useMemo(
    () => describeRemaining(billing?.suspendsAt ?? null, now),
    [billing?.suspendsAt, now],
  )

  /**
   * Hands the browser to Stripe, or explains why there was nothing to hand it.
   *
   * <p>
   * Shared by the activation fee, the subscription and the portal, because to the person clicking
   * they are one action — settle this — and three copies of the same handler is three chances for
   * one of them to swallow an error the others report.
   * </p>
   */
  const goToStripe = async (
    start: (id: string) => Promise<{ checkoutUrl?: string | null; message?: string }>,
    failureTitle: string,
  ) => {
    if (startingCheckout) return
    setStartingCheckout(true)

    try {
      const response = await start(restaurantId)
      if (!active.current) return
      if (response.checkoutUrl) {
        window.location.assign(response.checkoutUrl)
        return
      }

      toast.info(response.message ?? 'Nothing to do.')
      await load()
    } catch (error) {
      if (!active.current) return
      toast.error(failureTitle, {
        description: error instanceof Error ? error.message : 'Please try again.',
      })
    } finally {
      setStartingCheckout(false)
    }
  }

  const syncFromStripe = async () => {
    if (startingCheckout) return
    setStartingCheckout(true)

    try {
      await syncRestaurantBilling(restaurantId)
      if (!active.current) return
      publishOperationalStatusInvalidated(restaurantId)
      await load()
      toast.success('Checked with Stripe')
    } catch (error) {
      if (!active.current) return
      toast.error('Could not check with Stripe', {
        description: error instanceof Error ? error.message : 'Please try again.',
      })
    } finally {
      setStartingCheckout(false)
    }
  }

  const owes = billing !== null
    && (billing.standing === 'PastDue' || billing.standing === 'Suspended')

  if (loading) {
    return (
      <div className="admin-billing-loading">
        <Loader2 className="animate-spin" size={20} />
        <span>Loading billing…</span>
      </div>
    )
  }
  if (!billing) {
    return (
      <Card>
        <CardHeader>
          <CardDescription>Could not load billing for this restaurant.</CardDescription>
          <Button variant="outline" onClick={() => { setLoading(true); void load() }}>Try again</Button>
        </CardHeader>
      </Card>
    )
  }
  return (
    <Card className="billing-overview">
      <CardHeader>
        <div className="admin-billing-heading">
          <div>
            <CardTitle>
              {operations?.name ?? 'Your restaurant'}
            </CardTitle>
            <CardDescription>
              DineFlow fees exclude Stripe processing fees and customer payments.
            </CardDescription>
          </div>
          <StandingBadge billing={billing} />
        </div>
      </CardHeader>

      <CardContent className="admin-billing-body">
        {billing.blocksOrdering ? (
          <p className="admin-billing-alert" data-tone="error">
            <AlertTriangle size={16} />
            <span>
              Customers cannot order online right now. Your orders, history and settings are
              untouched — paying reopens ordering straight away.
            </span>
          </p>
        ) : null}

        {!billing.blocksOrdering && owes ? (
          <p className="admin-billing-alert" data-tone={remaining ? 'warning' : 'error'}>
            <AlertTriangle size={16} />
            {remaining ? (
              <span>
                Online ordering stops in <strong>{remaining}</strong>
                {billing.suspendsAt
                  ? ` — ${formatMoment(billing.suspendsAt, billing.timezone)}, restaurant time`
                  : null}.
              </span>
            ) : (
              <span>
                This account is <strong>overdue</strong>
                {billing.suspendsAt
                  ? `. Payment was due ${formatMoment(billing.suspendsAt, billing.timezone)}, restaurant time`
                  : null}
                . Online ordering can be paused at any time until it is settled.
              </span>
            )}
          </p>
        ) : null}

        <dl className="admin-billing-facts">
          <div>
            <dt>Charge</dt>
            <dd>
              {billing.model === 'OneTimeActivation'
                ? 'One-time activation fee'
                : billing.model === 'Subscription'
                  ? 'Subscription'
                  : 'Nothing — this restaurant is not charged'}
            </dd>
          </div>
          {owes && billing.amountDueCents > 0 ? (
            <div>
              <dt>Amount due</dt>
              <dd>
                <strong>{formatMoney(billing.amountDueCents / 100, billing.currency)}</strong>
              </dd>
            </div>
          ) : null}
          {billing.standing === 'Current' ? (
            <div>
              <dt>Status</dt>
              <dd>Settled. Nothing is outstanding.</dd>
            </div>
          ) : null}
          {billing.currentPeriodEndAt ? (
            <div>
              <dt>{billing.subscriptionCancelAtPeriodEnd ? 'Ends' : 'Renews'}</dt>
              <dd>{formatMoment(billing.currentPeriodEndAt, billing.timezone)}</dd>
            </div>
          ) : null}
        </dl>

        <div className="admin-billing-actions">
          {billing.model === 'OneTimeActivation' && billing.standing !== 'Current'
            && billing.standing !== 'NotBilled' ? (
            <Button
              type="button"
              onClick={() => void goToStripe(createRestaurantPlatformFeeCheckout, 'Could not start checkout')}
              disabled={startingCheckout}
            >
              {startingCheckout ? <Loader2 className="animate-spin" size={16} /> : <CreditCard size={16} />}
              Pay activation fee
            </Button>
          ) : null}

          {billing.model === 'Subscription' && billing.standing !== 'Current' ? (
            <Button
              type="button"
              onClick={() => void goToStripe(startRestaurantSubscriptionCheckout, 'Could not start subscription')}
              disabled={startingCheckout}
            >
              {startingCheckout ? <Loader2 className="animate-spin" size={16} /> : <CreditCard size={16} />}
              Start subscription
            </Button>
          ) : null}

          {/* Cards, invoices and cancellation all live in Stripe's portal, so no card number
              ever reaches DineFlow and the invoice history is already there. */}
          {billing.model === 'Subscription' && operations?.billing.factsSyncedAt !== null ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => void goToStripe(openRestaurantBillingPortal, 'Could not open billing portal')}
              disabled={startingCheckout}
            >
              Manage billing
            </Button>
          ) : null}

          {/* For the payment whose webhook never arrived. The sweep finds it within the hour;
              somebody who has already paid should not have to wait that long to be believed. */}
          <Button
            type="button"
            variant="outline"
            onClick={() => void syncFromStripe()}
            disabled={startingCheckout}
          >
            <RefreshCw size={16} />
            Check with Stripe
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
