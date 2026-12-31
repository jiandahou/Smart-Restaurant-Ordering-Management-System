import '../styles/checkout.css'
import { BrandLogo } from '@/components/BrandLogo'
import { EmbeddedCheckout } from '@/components/ordering/EmbeddedCheckout'
import { SplitBillPanel, SplitCheckoutView } from '@/components/ordering/SplitBillPanel'
import { getSplitCartSession, saveSplitCartSession } from '@/api/splitBill'
import { useEffect, useState } from 'react'
import { Navigate, useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom'
import { AlertCircle, ArrowLeft, Banknote, CheckCircle, CreditCard, Loader2, Receipt, ShoppingBag, Users, Utensils } from 'lucide-react'
import { toast } from 'sonner'
import { createPublicPaymentSession, selectOrderPaymentMethod, type SubmittedOrder } from '@/api/carts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { buildRestaurantMenuPath } from '@/lib/customerMenuNavigation'
import { beginHostedCheckoutHandoff } from '@/lib/hostedCheckoutHandoff'
import { resolveCheckoutResumeState } from '@/lib/checkoutPageState'
import { describeSnapshotAdjustment } from '@/lib/menuOptionPricing'
import { buildCheckoutViewFromOrder, isCheckoutReopenable } from '@/lib/checkoutFromOrder'
import {
  changeOrderPaymentMethod,
  createOrderCheckoutSession,
  getGuestOrders,
  getMyOrders,
  getStoredToken,
  type CheckoutOptions, type CreateCheckoutSessionResponse, type SquareCheckoutForm,
} from '@/api/auth'
import { getStoredGuestOrders } from '@/lib/guestOrders'

export type CheckoutNavigationState = {
  order: SubmittedOrder
  cartId: string
  participantToken: string
  currency: string
  restaurantName: string
  restaurantLegalBusinessName: string
  restaurantAbn: string | null
  gstRegistered: boolean
  pricesIncludeGst: boolean
  refundContactEmail: string
  customerSurchargeNotice: string | null
  tableNumber: string | null
  paymentPolicy: 'PrepayRequired' | 'PayAtCounterAllowed'
  onlinePaymentProvider?: 'Stripe' | 'Square' | null
  onlinePaymentsEnabled: boolean
  returnPath?: string
}

type PageState =
  | { status: 'ready' }
  | { status: 'paying'; method: 'online' | 'counter' }
  /** Checkout is open in another tab and this one is the way back if it goes wrong. */
  | { status: 'awaiting_online_payment' }
  | { status: 'confirming' | 'waiting' }
  | { status: 'form'; session: CreateCheckoutSessionResponse }
  | { status: 'hosted'; url: string }
  | { status: 'error'; message: string }

export function CheckoutPage() {
  // History can point to different orders without leaving /checkout.
  return <CheckoutEntry key={useLocation().key} />
}

type SplitOnlyNavigationState = {
  splitCartId: string
  participantToken: string
  restaurantName?: string | null
  tableNumber?: string | null
  returnPath?: string
}

function CheckoutEntry() {
  const location = useLocation()
  const navigation = useNavigationType()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [pageState, setPageState] = useState<PageState>({ status: 'ready' })
  const rawState = location.state as (CheckoutNavigationState | SplitOnlyNavigationState | null)
  const handedOver = rawState && 'order' in rawState ? rawState : null
  const splitOnlyState = rawState && 'splitCartId' in rawState ? rawState : null
  const splitCartQuery = searchParams.get('cart')?.trim() || ''
  const splitRequested = searchParams.get('split') === '1'
  const [splitActive, setSplitActive] = useState(splitRequested)
  /**
   * An order id in the URL means this page was reopened from My Orders or the menu prompt rather
   * than reached at the end of a cart. Everything it needs is on the order itself — except the
   * cart, which is why the payment actions below fall back to the order-level routes.
   */
  const reopenOrderId = searchParams.get('order')
  const [reopened, setReopened] = useState<CheckoutNavigationState | null>(null)
  const [reopenError, setReopenError] = useState<string | null>(null)
  const routerState = handedOver ?? reopened

  useEffect(() => {
    if (handedOver || !reopenOrderId) {
      return
    }

    let cancelled = false

    async function reopen() {
      try {
        // Read straight from storage rather than through the auth context: this page is mostly
        // used by guests, and pulling in Redux for one boolean would make it unmountable without
        // a store.
        const orders = getStoredToken()
          ? await getMyOrders()
          : await (async () => {
              const stored = getStoredGuestOrders()
              return stored.length > 0 ? await getGuestOrders(stored) : []
            })()
        const order = orders.find((candidate) => candidate.id === reopenOrderId)

        if (cancelled) return

        if (!order) {
          setReopenError('That order could not be found on this device.')
          return
        }

        if (!isCheckoutReopenable(order)) {
          setReopenError('This order has already been dealt with.')
          return
        }

        setReopened(buildCheckoutViewFromOrder(order) as unknown as CheckoutNavigationState)
        if (order.restaurantOnlinePaymentProvider === 'Square' && order.paymentStatus === 'Pending') {
          setPageState({ status: 'confirming' })
        }
      } catch (error) {
        if (!cancelled) {
          setReopenError(error instanceof Error ? error.message : 'Could not load this order.')
        }
      }
    }

    void reopen()

    return () => {
      cancelled = true
    }
  }, [handedOver, reopenOrderId])
  const [latest, setLatest] = useState<Pick<SubmittedOrder, 'status' | 'paymentStatus' | 'paymentMethod'> | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const polling = pageState.status === 'confirming'
  const confirming = polling || pageState.status === 'waiting'
  const snapshot = routerState?.order

  // History holds the order as it was at submission. Staff may have collected the bill or
  // closed the order since then. Recheck the customer's own record on refresh and tab return.
  useEffect(() => {
    if (!snapshot) return
    let cancelled = false
    let running = false
    const startedAt = Date.now()
    async function refresh() {
      if (!snapshot || running || document.visibilityState === 'hidden') return
      running = true
      try {
        const entry = getStoredGuestOrders().find((item) => item.orderId === snapshot.id)
        const orders = entry?.guestAccessToken
          ? await getGuestOrders([entry])
          : snapshot.customerId && getStoredToken() ? await getMyOrders() : []
        const current = orders.find((item) => item.id === snapshot.id)
        if (current && !cancelled) {
          setLatest(current)
          if (confirming && resolveCheckoutResumeState(current) !== 'ready') {
            setPageState({ status: 'ready' })
          } else if (confirming && (['Failed', 'Cancelled', 'Expired'].includes(current.paymentStatus)
            || (current.paymentStatus === 'Unpaid' && Date.now() - startedAt >= 15_000))) {
            // A lost response can also mean the request never reached the server.
            // Offer a new form only after the order endpoint has confirmed no outstanding attempt.
            setPageState({ status: 'error', message: 'Payment did not complete. Please try again.' })
          } else if (!confirming && current.restaurantOnlinePaymentProvider === 'Square'
            && current.paymentStatus === 'Pending') {
            setPageState({ status: 'confirming' })
          }
        }
      } catch {
        // Keep the known order and the link to My orders if the network is unavailable.
      } finally {
        running = false
      }
    }

    if (polling || (!confirming && handedOver && navigation === 'POP')) void refresh()
    // Shared restaurant Wi-Fi uses the same guest-order rate limit for many diners.
    // Back off, and never submit a token again while the outcome is unknown.
    const checks = polling ? [5, 15, 30, 60, 90, 120, 150, 180].map(seconds =>
      window.setTimeout(refresh, seconds * 1000)) : []
    const pause = polling ? window.setTimeout(() => setPageState({ status: 'waiting' }), 185_000) : undefined
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      cancelled = true
      checks.forEach(timer => window.clearTimeout(timer))
      window.clearTimeout(pause)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [handedOver, navigation, snapshot, confirming, polling])

  if (!routerState?.order) {
    const activeSplitCartId = splitOnlyState?.splitCartId || splitCartQuery
    const activeSplitToken = splitOnlyState?.participantToken || (activeSplitCartId ? getSplitCartSession(activeSplitCartId) : null)
    if (activeSplitCartId && activeSplitToken) {
      const splitReturnPath = splitOnlyState?.returnPath ?? '/my-orders'
      return (
        <SplitCheckoutView
          cartId={activeSplitCartId}
          participantToken={activeSplitToken}
          initialRestaurantName={splitOnlyState?.restaurantName}
          initialTableNumber={splitOnlyState?.tableNumber}
          onBack={() => navigate(splitReturnPath)}
          onViewOrders={() => navigate('/my-orders')}
        />
      )
    }

    // Still fetching, or the fetch failed: either way there is nothing to bill for yet, and
    // redirecting mid-load would throw away an order the customer asked to reopen.
    if (reopenOrderId) {
      return <CheckoutReopenScreen error={reopenError} onLeave={() => navigate('/my-orders')} />
    }

    // Guests and signed-in customers can both recover recent orders here.
    return <Navigate to="/my-orders" replace />
  }

  const {
    order,
    cartId,
    participantToken,
    currency,
    restaurantName,
    restaurantLegalBusinessName,
    restaurantAbn,
    gstRegistered,
    refundContactEmail,
    customerSurchargeNotice,
    tableNumber,
    paymentPolicy,
    onlinePaymentsEnabled,
  } = routerState
  const returnPath = routerState.returnPath
    ?? (order.restaurantId ? buildRestaurantMenuPath(order.restaurantId, order.orderType) : '/my-orders')
  const isDineIn = order.orderType === 0
  const displayedTableNumber = order.tableNumber ?? tableNumber
  const orderScope = displayedTableNumber
    ? `Table ${displayedTableNumber}`
    : isDineIn
      ? 'Dine in'
      : 'Takeaway'
  const currencyFormatter = createCurrencyFormatter(currency)

  /**
   * What proves a guest owns this order once the cart behind it is gone. Orders saved before tokens
   * existed are stored with a null one, which is the same as having none to send.
   */
  const guestAccessTokenForOrder = (): string | undefined =>
    getStoredGuestOrders().find((entry) => entry.orderId === order.id)?.guestAccessToken ?? undefined

  const startCheckout = (checkout: CheckoutOptions) => cartId && participantToken
    ? createPublicPaymentSession(cartId, participantToken, checkout)
    : createOrderCheckoutSession({
        orderId: order.id, returnTo: returnPath, guestAccessToken: guestAccessTokenForOrder(), checkout,
      })

  const applySquareResult = (result: CreateCheckoutSessionResponse) => {
    if (result.mode === 'complete' && ['Paid', 'PartiallyRefunded', 'Refunded'].includes(result.paymentStatus ?? '')) {
      setLatest({ ...order, paymentStatus: result.paymentStatus! })
      setPageState({ status: 'ready' })
    } else {
      setPageState({ status: 'confirming' })
    }
  }

  const payWithSquare = async (squareToken: string, form: SquareCheckoutForm) => {
    try {
      applySquareResult(await startCheckout({
        embedded: true, squareToken, locationId: form.locationId, amountCents: form.amountCents,
      }))
    } catch (error) {
      const status = (error as { status?: number })?.status
      if (!status || status >= 500) {
        // Connectivity may have failed after Square took the payment. Never re-send the token.
        setPageState({ status: 'confirming' })
        return
      }
      setPageState({ status: 'error', message: error instanceof Error ? error.message : 'Refresh payment details.' })
    }
  }

  const handlePay = async () => {
    // Existing links and saved navigation state from the hosted-only build stay usable.
    const handoff = routerState.onlinePaymentProvider ? null : beginHostedCheckoutHandoff()
    setPageState({ status: 'paying', method: 'online' })
    try {
      const result = await startCheckout({ embedded: true })

      if (result.mode === 'square' || result.mode === 'stripeEmbedded') {
        handoff?.abort()
        setPageState({ status: 'form', session: result })
      } else if (result.mode === 'pending' || result.mode === 'complete') {
        handoff?.abort()
        applySquareResult(result)
      } else if (!result.checkoutUrl) {
        throw new Error('Could not open the payment form.')
      } else if (!handoff) {
        setPageState({ status: 'hosted', url: result.checkoutUrl })
      } else if (handoff.complete(result.checkoutUrl) === 'new-tab') {
        // This page survives, so a customer who meets Stripe's expired dead end still has somewhere
        // to come back to. When the popup was blocked we are navigating away and must not touch
        // state — there is no page left to render it on.
        setPageState({ status: 'awaiting_online_payment' })
      }
    } catch (error) {
      handoff?.abort()
      const message = error instanceof Error ? error.message : 'Could not start payment'
      setPageState({ status: 'error', message })
      toast.error('Payment failed', { description: message })
    }
  }

  const handlePayAtCounter = async () => {
    setPageState({ status: 'paying', method: 'counter' })
    try {
      const updated = cartId && participantToken
        ? (await selectOrderPaymentMethod(cartId, participantToken, 'PayAtCounter')).order
        : await changeOrderPaymentMethod(order.id, 'PayAtCounter', guestAccessTokenForOrder())
      // Written back into history state so a reload reads the order as it now stands. Without this
      // the page would reopen from the snapshot taken at checkout, which still says Online.
      navigate(location.pathname, {
        replace: true,
        state: { ...routerState, order: updated } satisfies CheckoutNavigationState,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not select counter payment'
      setPageState({ status: 'error', message })
      toast.error('Payment method could not be changed', { description: message })
    }
  }

  const handleBack = () => {
    navigate(returnPath)
  }

  const header = (
    <>
      <header className="checkout-header">
        <BrandLogo />
      </header>
      <div className="checkout-heading">
        <h1>{restaurantName}</h1>
        <Button type="button" variant="ghost" size="sm" onClick={handleBack}>
          <ArrowLeft /> {returnPath === '/my-orders' ? 'My orders' : 'Back to menu'}
        </Button>
      </div>
    </>
  )

  const currentOrder = latest ?? order
  const resume = resolveCheckoutResumeState(currentOrder)
  if (resume === 'ready' && pageState.status === 'awaiting_online_payment') {
    return (
      <main className="checkout-page checkout-confirmation">
        {header}
        <div className="checkout-result">
          <Badge variant="secondary" className="checkout-scope">{isDineIn ? <Utensils /> : <ShoppingBag />}{orderScope}</Badge>
          <Card size="sm">
            <CardContent className="flex flex-col items-center gap-4 p-6 text-center">
              <div className="flex size-12 items-center justify-center rounded-full bg-secondary text-secondary-foreground">
                <CreditCard className="size-6" />
              </div>
              <div className="space-y-1">
                <h2 className="font-heading text-lg font-semibold">Payment opened in a new tab</h2>
                <p className="text-sm leading-5 text-muted-foreground">
                  Finish paying for <span className="font-medium text-foreground">{order.orderNumber}</span> there.
                  Keep this page open — if the payment page expires or you close it by mistake, come back here.
                </p>
              </div>
              <Badge variant="secondary" className="h-8 px-3 text-sm">
                {currencyFormatter.format(order.totalAmount)}
              </Badge>
              <div className="flex w-full flex-col gap-2">
                <Button
                  type="button"
                  className="h-12 w-full rounded-xl"
                  onClick={() => void handlePay()}
                >
                  Start payment again
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-12 w-full rounded-xl"
                  onClick={() => navigate('/my-orders')}
                >
                  <Receipt className="size-4" />
                  Check this order
                </Button>
              </div>
              <p className="text-xs leading-4 text-muted-foreground">
                Starting again replaces the previous payment page, so you are only ever asked to pay once.
              </p>
            </CardContent>
          </Card>
        </div>
      </main>
    )
  }

  if (resume !== 'ready') {
    const closed = resume === 'closed'
    const ResultIcon = closed ? AlertCircle : CheckCircle
    const title = closed ? 'Order closed' : resume === 'settled' ? 'Order settled' : 'Order placed'
    const message = closed
      ? 'Check My orders for the latest order and refund details.'
      : resume === 'settled'
        ? 'No further payment is needed.'
        : 'You chose to pay at the counter. Check My orders for the latest payment status.'
    return (
      <main className="checkout-page checkout-confirmation">
        {header}
        <div className="checkout-result">
          <Badge variant="secondary" className="checkout-scope">{isDineIn ? <Utensils /> : <ShoppingBag />}{orderScope}</Badge>
          <Card size="sm">
            <CardContent className="flex flex-col items-center gap-3 p-6 text-center">
              <div className="flex size-12 items-center justify-center rounded-full bg-secondary text-secondary-foreground">
                <ResultIcon className="size-6" />
              </div>
              <div className="space-y-1">
                <h2 className="font-heading text-lg font-semibold">{title}</h2>
                <p className="text-sm leading-5 text-muted-foreground">
                  <span className="font-medium text-foreground">{order.orderNumber}</span> · {message}
                </p>
              </div>
              <Badge variant="secondary" className="h-8 px-3 text-sm">
                {currencyFormatter.format(order.totalAmount)}
              </Badge>
              <Button className="h-11 w-full" onClick={() => navigate('/my-orders')}>
                <Receipt /> View my orders
              </Button>
            </CardContent>
          </Card>
        </div>
      </main>
    )
  }

  const isPaying = pageState.status === 'paying' || submitting
  const isOnlinePaying = pageState.status === 'paying' && pageState.method === 'online'
  const isCounterPaying = pageState.status === 'paying' && pageState.method === 'counter'
  const canSplitBill = Boolean(isDineIn && cartId && participantToken && onlinePaymentsEnabled)
  const showingSplitBill = canSplitBill && (splitActive || (latest?.paymentStatus ?? order.paymentStatus) === 'PartiallyPaid')

  return (
    <main className="checkout-page">
      {header}
      <div className="checkout-grid">
        <Card className="checkout-receipt">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <Receipt className="size-4" />
                Order {order.orderNumber}
              </CardTitle>
              <Badge variant="secondary">{isDineIn ? <Utensils /> : <ShoppingBag />}{orderScope}</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="checkout-lines">
              {order.orderItems.map((item) => (
                <div key={item.id} className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="font-semibold leading-snug">{item.itemNameSnapshot}</p>
                    {item.selectedOptions.length > 0 ? (
                      <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-xs leading-5 text-muted-foreground">
                        {item.selectedOptions.map((option, index) => {
                          const adjustment = describeSnapshotAdjustment(option, currencyFormatter, false)
                          return (
                            <span key={`${option.menuItemOptionId ?? `${option.groupNameSnapshot}:${option.optionNameSnapshot}`}-${index}`}>
                              {option.groupNameSnapshot}: {option.optionNameSnapshot}
                              {(option.quantity ?? 1) > 1 ? ` x${option.quantity ?? 1}` : ''}
                              {adjustment && ` (${adjustment})`}
                            </span>
                          )
                        })}
                      </div>
                    ) : null}
                    {item.note ? (
                      <p className="text-xs leading-5 text-muted-foreground">{item.note}</p>
                    ) : null}
                  </div>
                  <div className="shrink-0 text-right text-sm tabular-nums">
                    <span className="text-muted-foreground">{item.quantity} ×</span>{' '}
                    <span className="font-medium">{currencyFormatter.format(item.unitPrice)}</span>
                  </div>
                </div>
              ))}
            </div>

            {order.customerNote ? (
              <>
                <Separator />
                <div className="space-y-1">
                  <p className="text-xs font-semibold uppercase text-muted-foreground">Order note</p>
                  <p className="text-sm leading-5">{order.customerNote}</p>
                </div>
              </>
            ) : null}

            <Separator />

            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Total</span>
              <span className="font-heading text-2xl font-semibold leading-none tabular-nums">
                {currencyFormatter.format(order.totalAmount)}
              </span>
            </div>
            {/* Consumer prices in Australia are shown GST-inclusive, so the charged total is the
                only honest base — pricesIncludeGst does not change what was charged. */}
            {gstRegistered ? <p className="text-right text-xs text-muted-foreground">Total price includes GST</p> : null}
            <div className="checkout-supplier">
              <p>Supplier: {restaurantLegalBusinessName || restaurantName}{restaurantAbn ? ` · ABN ${restaurantAbn}` : ''}</p>
              {customerSurchargeNotice ? <p className="font-semibold text-foreground">{customerSurchargeNotice}</p> : null}
              {refundContactEmail ? <p>Refund enquiries: {refundContactEmail}</p> : null}
            </div>
          </CardContent>
        </Card>

        <section className="checkout-methods" aria-labelledby="payment-heading">
          <h2 id="payment-heading">{showingSplitBill ? 'Split bill' : 'Payment'}</h2>
          {showingSplitBill ? (
            <SplitBillPanel
              cartId={cartId}
              participantToken={participantToken}
              onBackToFullPayment={() => setSplitActive(false)}
              onViewOrders={() => navigate('/my-orders')}
              onReturnToMenu={() => navigate(returnPath)}
            />
          ) : <>
          {pageState.status === 'error' ? (
            <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
              <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div className="flex-1 space-y-2">
                <p className="text-sm text-destructive">{pageState.message}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPageState({ status: 'ready' })}
                  className="h-7 border-destructive/40 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                >
                  Dismiss and try again
                </Button>
              </div>
            </div>
          ) : null}

          {pageState.status === 'form' ? (
            <EmbeddedCheckout session={pageState.session} onSquareToken={payWithSquare} onBusyChange={setSubmitting} />
          ) : pageState.status === 'hosted' ? (
            <Button className="min-h-12 w-full rounded-xl" onClick={() => {
              if (beginHostedCheckoutHandoff().complete(pageState.url) === 'new-tab') {
                setPageState({ status: 'awaiting_online_payment' })
              }
            }}>Continue to Stripe Checkout</Button>
          ) : confirming ? (
            <div className="grid gap-3">
              {polling ? (
                <p role="status" className="flex items-center gap-2 text-sm">
                  <Loader2 className="size-4 shrink-0 animate-spin" />Checking your payment. Please don’t pay again.
                </p>
              ) : <>
                <p role="status" className="text-sm">
                  Payment is still unconfirmed. Please check with the restaurant before paying again.
                </p>
                <Button onClick={() => setPageState({ status: 'confirming' })}>Check payment status</Button>
              </>}
              <Button variant="outline" onClick={() => navigate('/my-orders')}>View my orders</Button>
            </div>
          ) : (
          <Button
            type="button"
            className="min-h-12 w-full rounded-xl text-base whitespace-normal"
            disabled={isPaying || !onlinePaymentsEnabled}
            onClick={() => void handlePay()}
          >
            {isOnlinePaying ? (
              <Loader2 className="size-5 animate-spin" />
            ) : (
              <CreditCard className="size-5" />
            )}
            {!onlinePaymentsEnabled
              ? 'Online payment unavailable'
              : isOnlinePaying
              ? 'Opening secure checkout…'
              : `Pay ${currencyFormatter.format(order.totalAmount)}`}
          </Button>
          )}

          {canSplitBill && !confirming && pageState.status !== 'form' && pageState.status !== 'hosted' ? (
            <Button
              type="button"
              variant="secondary"
              className="min-h-12 w-full rounded-xl text-base whitespace-normal"
              disabled={isPaying}
              onClick={() => {
                saveSplitCartSession(cartId, participantToken)
                setSplitActive(true)
              }}
            >
              <Users className="size-5" />
              Split bill with table
            </Button>
          ) : null}

          {paymentPolicy === 'PayAtCounterAllowed' && !confirming && pageState.status !== 'hosted'
            && !(pageState.status === 'form' && pageState.session.mode === 'stripeEmbedded') ? (
            <Button
              type="button"
              variant="outline"
              // Stacked so the icon travels with the title as one centred row, the way the online
              // button above carries its own icon and label. Keeping the icon beside the whole text
              // block instead let the wrapping second line stretch the block to full width, which
              // pinned the icon to the left edge and left the two choices visibly out of line.
              className="h-auto min-h-14 w-full flex-col justify-center gap-1 rounded-xl px-3 py-3 text-center font-normal whitespace-normal sm:px-5 sm:py-2.5"
              disabled={isPaying}
              onClick={() => void handlePayAtCounter()}
            >
              <span className="flex min-w-0 max-w-full items-center justify-center gap-2 sm:gap-3">
                <span className="flex size-5 shrink-0 items-center justify-center">
                  {isCounterPaying ? <Loader2 className="size-5 animate-spin" /> : <Banknote className="size-5" />}
                </span>
                <span className="min-w-0 break-words text-base font-medium leading-5">
                  {isDineIn ? 'Pay at counter after your meal' : 'Pay at counter on pickup'}
                </span>
              </span>
              <span className="w-full break-words text-xs font-normal leading-4 text-muted-foreground">
                {isDineIn ? 'Confirm this order now and settle the bill when you are ready' : 'Confirm this order now and pay when you collect it'}
              </span>
            </Button>
          ) : null}

          <p className="text-center text-xs leading-5 text-muted-foreground">
            {!onlinePaymentsEnabled
              ? paymentPolicy === 'PayAtCounterAllowed'
                ? 'Online payment is not configured yet. You can still place the order and pay at the counter.'
                : 'This restaurant must finish payment setup before it can accept prepaid orders.'
              : confirming || pageState.status === 'form' || pageState.status === 'hosted'
              ? 'Your card details are handled securely by the payment provider.'
              : paymentPolicy === 'PrepayRequired'
              ? 'Online payment is required before the restaurant can process this order.'
              : 'Choose secure online payment or settle this order at the counter.'}
          </p>
          </>}
          <p className="text-center text-xs leading-5 text-muted-foreground">
            Your acceptance was recorded when the order was submitted.{' '}
            <a className="underline" href="/terms/customer" target="_blank">Terms</a>
            {' · '}
            <a className="underline" href="/privacy" target="_blank">Privacy</a>
            {' · '}
            <a className="underline" href="/refunds-and-cancellations" target="_blank">Refunds &amp; cancellations</a>
            {' · '}
            <a className="underline" href="/allergen-information" target="_blank">Allergen information</a>
          </p>
        </section>
      </div>
    </main>
  )
}

/**
 * Shown while an order is being fetched back, and when it cannot be.
 *
 * <p>
 * Redirecting on a failed load would silently drop the customer somewhere else with no idea why
 * the order they tapped did not open.
 * </p>
 */
function CheckoutReopenScreen({ error, onLeave }: { error: string | null; onLeave: () => void }) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center bg-background px-4">
      <BrandLogo className="mb-6" />
      <Card size="sm" className="w-full max-w-sm">
        <CardContent className="flex flex-col items-center gap-4 p-6 text-center">
          {error ? (
            <>
              <div className="flex size-12 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                <AlertCircle className="size-6" />
              </div>
              <p className="text-sm leading-5 text-muted-foreground">{error}</p>
              <Button type="button" className="h-11 w-full rounded-xl" onClick={onLeave}>
                Go to my orders
              </Button>
            </>
          ) : (
            <>
              <Loader2 className="size-6 animate-spin text-muted-foreground" />
              <p className="text-sm leading-5 text-muted-foreground">Opening your order…</p>
            </>
          )}
        </CardContent>
      </Card>
    </main>
  )
}

function createCurrencyFormatter(currency: string) {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: currency || 'AUD',
  })
}
