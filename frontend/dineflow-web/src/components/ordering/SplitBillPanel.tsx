import '@/styles/split-bill.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  DollarSign,
  ListChecks,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Users,
  Utensils,
  X,
} from 'lucide-react'
import { BrandLogo } from '@/components/BrandLogo'
import { toast } from 'sonner'
import type { CreateCheckoutSessionResponse, SquareCheckoutForm } from '@/api/auth'
import {
  cancelSplitPayment,
  configureSplitBill,
  createSplitPayment,
  getSplitBill,
  getSplitPaymentStatus,
  quoteSplitBill,
  SplitBillApiError,
  type CreateSplitPaymentRequest,
  type CreateSplitPaymentResponse,
  type SplitBillMode,
  type SplitBillQuoteRequest,
  type SplitBillQuoteResponse,
  type SplitBillResponse,
} from '@/api/splitBill'
import { EmbeddedCheckout } from '@/components/ordering/EmbeddedCheckout'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { beginHostedCheckoutHandoff } from '@/lib/hostedCheckoutHandoff'
import { createUuid } from '@/lib/uuid'

type Props = {
  cartId: string
  participantToken: string
  onBackToFullPayment?: () => void
  onBillLoaded?: (bill: SplitBillResponse) => void
  onViewOrders: () => void
  onReturnToMenu: () => void
}

type CheckoutFlow =
  | { kind: 'select' }
  | { kind: 'quoting' }
  | { kind: 'squareForm'; quote: SplitBillQuoteResponse; selection: SplitBillQuoteRequest }
  | { kind: 'stripeForm'; payment: CreateSplitPaymentResponse; session: CreateCheckoutSessionResponse }
  | { kind: 'stripeHosted'; payment: CreateSplitPaymentResponse; url: string }
  | { kind: 'polling'; paymentId: string; amountCents: number }
  | { kind: 'paidShare'; amountCents: number; remainingCents: number; isFullyPaid: boolean }

function formatCents(cents: number, currency: string) {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: currency || 'AUD',
  }).format(cents / 100)
}

function parseDollarsToCents(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value <= 0) return null
  return Math.round(value * 100)
}

export function SplitBillPanel({
  cartId,
  participantToken,
  onBackToFullPayment,
  onBillLoaded,
  onViewOrders,
  onReturnToMenu,
}: Props) {
  const [bill, setBill] = useState<SplitBillResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [configuring, setConfiguring] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [banner, setBanner] = useState<{ tone: 'info' | 'warning' | 'danger' | 'success'; text: string } | null>(null)

  const [draftSplitCount, setDraftSplitCount] = useState(2)
  const [selectedShares, setSelectedShares] = useState<number[]>([])
  const [selectedUnits, setSelectedUnits] = useState<Record<string, number[]>>({})
  const [customInput, setCustomInput] = useState('')
  const [flow, setFlow] = useState<CheckoutFlow>({ kind: 'select' })
  const [pendingRetry, setPendingRetry] = useState<{ key: string; body: CreateSplitPaymentRequest } | null>(null)

  const readSeqRef = useRef(0)
  const inFlightReadRef = useRef(false)
  const latestRevisionRef = useRef(-1)
  const onBillLoadedRef = useRef(onBillLoaded)
  useEffect(() => {
    onBillLoadedRef.current = onBillLoaded
  }, [onBillLoaded])

  const clearSelections = useCallback(() => {
    setSelectedShares([])
    setSelectedUnits({})
    setCustomInput('')
    setPendingRetry(null)
  }, [])

  const applyBill = useCallback((next: SplitBillResponse, fromMutation = false) => {
    if (!fromMutation && next.revision < latestRevisionRef.current) {
      return
    }
    if (fromMutation) {
      readSeqRef.current += 1
    }
    latestRevisionRef.current = Math.max(latestRevisionRef.current, next.revision)
    setBill(next)
    setLoadError(null)
    if (next.mode === 'Equal' && next.splitCount) {
      setDraftSplitCount(next.splitCount)
    }
    onBillLoadedRef.current?.(next)

    // Prune selections that are no longer available after another diner's update.
    setSelectedShares((current) => current.filter((idx) =>
      next.shares.some((share) => share.index === idx && share.status === 'Available'),
    ))
    setSelectedUnits((current) => {
      const updated: Record<string, number[]> = {}
      for (const item of next.items) {
        const picked = current[item.orderItemId]
        if (!picked?.length) continue
        const valid = picked.filter((unitIdx) =>
          item.units.some((unit) => unit.index === unitIdx && unit.status === 'Available'),
        )
        if (valid.length) updated[item.orderItemId] = valid
      }
      return updated
    })
  }, [])

  const refreshBill = useCallback(async (silent = false) => {
    if (silent && inFlightReadRef.current) return null
    inFlightReadRef.current = true
    const seq = ++readSeqRef.current
    if (!silent) setLoading(true)
    try {
      const next = await getSplitBill(cartId, participantToken)
      if (seq < readSeqRef.current) return null
      applyBill(next, false)
      return next
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not load split bill.'
      if (!silent) setLoadError(message)
      return null
    } finally {
      inFlightReadRef.current = false
      if (!silent) setLoading(false)
    }
  }, [applyBill, cartId, participantToken])

  useEffect(() => {
    void Promise.resolve().then(() => refreshBill(false))
  }, [refreshBill])

  // Active polling with gentle jittered interval (4-5.5s) to stay well within shared restaurant Wi-Fi rate limits.
  const shouldPollBill = flow.kind === 'select' && Boolean(bill && !bill.isFullyPaid)
  useEffect(() => {
    if (!shouldPollBill) return
    let cancelled = false
    let timer: number | undefined
    const schedule = () => {
      const delay = 4000 + Math.floor(Math.random() * 1500)
      timer = window.setTimeout(() => {
        if (cancelled) return
        if (document.visibilityState !== 'hidden') {
          void refreshBill(true)
        }
        schedule()
      }, delay)
    }
    schedule()
    const onFocus = () => {
      if (!cancelled && document.visibilityState !== 'hidden') void refreshBill(true)
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [refreshBill, shouldPollBill])

  // Poll an individual payment attempt when awaiting provider confirmation (Stripe embedded/hosted or Square 202).
  useEffect(() => {
    if (flow.kind !== 'polling' && flow.kind !== 'stripeForm' && flow.kind !== 'stripeHosted') return
    const paymentId = flow.kind === 'polling' ? flow.paymentId : flow.payment.paymentId
    const amountCents = flow.kind === 'polling' ? flow.amountCents : flow.payment.amountCents
    let cancelled = false
    let running = false

    const check = async () => {
      if (cancelled || running || document.visibilityState === 'hidden') return
      running = true
      try {
        const status = await getSplitPaymentStatus(cartId, participantToken, paymentId)
        if (cancelled) return
        if (status.paymentStatus === 'Paid') {
          setPendingRetry(null)
          clearSelections()
          await refreshBill(true)
          setFlow({
            kind: 'paidShare',
            amountCents: status.amountCents || amountCents,
            remainingCents: status.remainingCents,
            isFullyPaid: status.isFullyPaid,
          })
          setBanner(null)
        } else if (['Failed', 'Cancelled', 'Expired'].includes(status.paymentStatus)) {
          setPendingRetry(null)
          await refreshBill(true)
          setFlow({ kind: 'select' })
          setBanner({
            tone: 'danger',
            text: status.canRetry
              ? 'Payment did not complete. Your selection was released — you can try again.'
              : 'Payment was cancelled.',
          })
        }
      } catch {
        // Keep polling gently on transient network errors.
      } finally {
        running = false
      }
    }

    const timer = window.setInterval(() => void check(), 2500)
    const onFocus = () => void check()
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [cartId, clearSelections, flow, participantToken, refreshBill])

  const handleApiError = useCallback(async (error: unknown) => {
    if (error instanceof SplitBillApiError) {
      if (['STALE_BILL', 'ALLOCATION_UNAVAILABLE', 'AMOUNT_EXCEEDS_BALANCE', 'BILL_ALREADY_PAID', 'SPLIT_MODE_LOCKED', 'PAYMENT_CAPTURED'].includes(error.code)) {
        clearSelections()
        setFlow({ kind: 'select' })
        setBanner({ tone: error.code === 'PAYMENT_CAPTURED' ? 'success' : 'warning', text: error.message })
        await refreshBill(true)
        return
      }
      if (error.code === 'PAYMENT_IN_PROGRESS') {
        setFlow({ kind: 'select' })
        setBanner({ tone: 'info', text: error.message || 'Another diner is currently completing a payment. Please wait a moment.' })
        await refreshBill(true)
        return
      }
      if (error.code === 'PAYMENT_DECLINED' || error.code === 'PAYMENT_FAILED') {
        setPendingRetry(null)
        setFlow({ kind: 'select' })
        setBanner({ tone: 'danger', text: error.message || 'Card was declined. You can try another card.' })
        await refreshBill(true)
        return
      }
      if (error.code === 'PROVIDER_PENDING') {
        setFlow({ kind: 'select' })
        setBanner({ tone: 'warning', text: error.message || 'Payment provider timed out. Retry with the button below without starting a duplicate charge.' })
        await refreshBill(true)
        return
      }
      setBanner({ tone: 'danger', text: error.message })
      return
    }
    setBanner({ tone: 'danger', text: error instanceof Error ? error.message : 'Something went wrong. Please try again.' })
  }, [clearSelections, refreshBill])

  const handleConfigure = async (mode: SplitBillMode, splitCount?: number) => {
    if (!bill || configuring) return
    setConfiguring(true)
    setBanner(null)
    try {
      const updated = await configureSplitBill(cartId, participantToken, {
        mode,
        ...(mode === 'Equal' ? { splitCount: splitCount ?? draftSplitCount } : {}),
        expectedRevision: bill.revision,
      })
      clearSelections()
      applyBill(updated, true)
    } catch (error) {
      await handleApiError(error)
    } finally {
      setConfiguring(false)
    }
  }

  const currentSelection = useMemo<SplitBillQuoteRequest | null>(() => {
    if (!bill?.mode) return null
    if (bill.mode === 'Equal') {
      if (!selectedShares.length) return null
      return {
        expectedRevision: bill.revision,
        shareIndices: [...selectedShares].sort((a, b) => a - b),
      }
    }
    if (bill.mode === 'Items') {
      const items = Object.entries(selectedUnits)
        .filter(([, unitIndices]) => unitIndices.length > 0)
        .map(([orderItemId, unitIndices]) => ({
          orderItemId,
          unitIndices: [...unitIndices].sort((a, b) => a - b),
        }))
      if (!items.length) return null
      return { expectedRevision: bill.revision, items }
    }
    const cents = parseDollarsToCents(customInput)
    if (!cents) return null
    return { expectedRevision: bill.revision, amountCents: cents }
  }, [bill, customInput, selectedShares, selectedUnits])

  const previewCents = useMemo(() => {
    if (!bill?.mode) return 0
    if (bill.mode === 'Equal') {
      return bill.shares
        .filter((share) => selectedShares.includes(share.index))
        .reduce((sum, share) => sum + share.amountCents, 0)
    }
    if (bill.mode === 'Items') {
      return bill.items.reduce((sum, item) => sum + (selectedUnits[item.orderItemId]?.length ?? 0) * item.unitAmountCents, 0)
    }
    return parseDollarsToCents(customInput) ?? 0
  }, [bill, customInput, selectedShares, selectedUnits])

  const submitStripePayment = async (body: CreateSplitPaymentRequest, idempotencyKey: string) => {
    setBanner(null)
    setFlow({ kind: 'quoting' })
    try {
      const payment = await createSplitPayment(cartId, participantToken, body, idempotencyKey)
      setPendingRetry(null)
      await refreshBill(true)

      if (payment.mode === 'embedded' && payment.stripe) {
        setFlow({
          kind: 'stripeForm',
          payment,
          session: {
            provider: 'Stripe',
            mode: 'stripeEmbedded',
            orderId: payment.orderId,
            paymentId: payment.paymentId,
            sessionId: '',
            checkoutUrl: '',
            message: 'Complete your share below.',
            stripe: payment.stripe,
          },
        })
        return
      }

      if (payment.mode === 'hosted' && payment.checkoutUrl) {
        setFlow({ kind: 'stripeHosted', payment, url: payment.checkoutUrl })
        return
      }

      setFlow({ kind: 'polling', paymentId: payment.paymentId, amountCents: payment.amountCents })
    } catch (error) {
      if (error instanceof SplitBillApiError && error.code === 'PROVIDER_PENDING') {
        setPendingRetry({ key: idempotencyKey, body })
      }
      setFlow({ kind: 'select' })
      await handleApiError(error)
    }
  }

  const handleStartPayment = async () => {
    if (!bill || !currentSelection) return
    setBanner(null)
    setFlow({ kind: 'quoting' })
    try {
      const quote = await quoteSplitBill(cartId, participantToken, currentSelection)

      if (quote.provider === 'Square' && quote.square) {
        setFlow({ kind: 'squareForm', quote, selection: { ...currentSelection, expectedRevision: quote.revision } })
        return
      }

      const body: CreateSplitPaymentRequest = {
        ...currentSelection,
        expectedRevision: quote.revision,
        checkout: { embedded: true },
      }
      await submitStripePayment(body, createUuid())
    } catch (error) {
      setFlow({ kind: 'select' })
      await handleApiError(error)
    }
  }

  const handleSquareToken = async (token: string, form: SquareCheckoutForm) => {
    if (flow.kind !== 'squareForm') return
    setBanner(null)
    // Square web tokens are single-use and hashed into RequestHash; always use a fresh UUID per tokenization.
    const idempotencyKey = createUuid()
    try {
      const result = await createSplitPayment(
        cartId,
        participantToken,
        {
          ...flow.selection,
          checkout: {
            squareToken: token,
            locationId: form.locationId,
            amountCents: form.amountCents,
          },
        },
        idempotencyKey,
      )
      if (result.mode === 'complete' || result.paymentStatus === 'Paid') {
        setPendingRetry(null)
        clearSelections()
        const refreshed = await refreshBill(true)
        const remaining = result.remainingCents ?? refreshed?.remainingCents ?? 0
        const fullyPaid = Boolean(result.isFullyPaid ?? refreshed?.isFullyPaid ?? remaining === 0)
        toast.success(fullyPaid ? 'Bill fully paid' : 'Your share is paid')
        setFlow({
          kind: 'paidShare',
          amountCents: result.amountCents,
          remainingCents: remaining,
          isFullyPaid: fullyPaid,
        })
        return
      }
      setFlow({ kind: 'polling', paymentId: result.paymentId, amountCents: result.amountCents })
    } catch (error) {
      await handleApiError(error)
    }
  }

  const handleCancelActiveAttempt = async (paymentId: string) => {
    if (cancelling) return
    setCancelling(true)
    setBanner(null)
    try {
      const { status, bill: updated } = await cancelSplitPayment(cartId, participantToken, paymentId)
      setPendingRetry(null)
      applyBill(updated, true)
      if (status === 202) {
        setFlow({ kind: 'polling', paymentId, amountCents: updated.reservedCents })
        setBanner({ tone: 'info', text: 'Waiting for provider confirmation before releasing this reservation.' })
      } else {
        setFlow({ kind: 'select' })
      }
    } catch (error) {
      await handleApiError(error)
    } finally {
      setCancelling(false)
    }
  }

  const toggleShare = (index: number) => {
    setPendingRetry(null)
    setSelectedShares((current) =>
      current.includes(index) ? current.filter((item) => item !== index) : [...current, index],
    )
  }

  const toggleItemUnit = (orderItemId: string, unitIndex: number) => {
    setPendingRetry(null)
    setSelectedUnits((current) => {
      const existing = current[orderItemId] ?? []
      const next = existing.includes(unitIndex)
        ? existing.filter((idx) => idx !== unitIndex)
        : [...existing, unitIndex]
      return { ...current, [orderItemId]: next }
    })
  }

  if (loading && !bill) {
    return (
      <div className="split-bill" role="status">
        <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading shared table bill…
        </div>
      </div>
    )
  }

  if (loadError && !bill) {
    return (
      <div className="split-bill">
        <div className="split-banner" data-tone="danger" role="alert">
          <AlertCircle aria-hidden="true" />
          <span>{loadError}</span>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => void refreshBill(false)}>
            <RefreshCw className="size-4" /> Retry
          </Button>
          {onBackToFullPayment && (
            <Button variant="ghost" onClick={onBackToFullPayment}>Back to full payment</Button>
          )}
        </div>
      </div>
    )
  }

  if (!bill) return null

  const paidPct = bill.totalCents > 0 ? Math.min(100, (bill.paidCents / bill.totalCents) * 100) : 0
  const reservedPct = bill.totalCents > 0 ? Math.min(100 - paidPct, (bill.reservedCents / bill.totalCents) * 100) : 0
  const showPaidResult = flow.kind === 'paidShare'
  const showFullyPaid = bill.isFullyPaid && !showPaidResult
  const controlsBusy = configuring || flow.kind === 'quoting'

  return (
    <div className="split-bill">
      <div className="split-progress" aria-label="Split bill summary">
        <div className="split-progress-header">
          <strong>
            {bill.isFullyPaid
              ? 'Bill fully paid'
              : `${formatCents(bill.remainingCents, bill.currency)} remaining`}
          </strong>
          <span>
            {formatCents(bill.paidCents, bill.currency)} of {formatCents(bill.totalCents, bill.currency)} paid
          </span>
        </div>
        <div
          className="split-progress-track"
          role="progressbar"
          aria-label="Split bill payment progress"
          aria-valuenow={Math.round(paidPct)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className="split-progress-paid" style={{ width: `${paidPct}%` }} />
          {reservedPct > 0 && <div className="split-progress-reserved" style={{ width: `${reservedPct}%` }} />}
        </div>
        <div className="split-progress-stats">
          <div>
            <span>Total</span>
            <strong>{formatCents(bill.totalCents, bill.currency)}</strong>
          </div>
          <div>
            <span>Paid</span>
            <strong>{formatCents(bill.paidCents, bill.currency)}</strong>
          </div>
          <div>
            <span>Remaining</span>
            <strong>{formatCents(bill.remainingCents, bill.currency)}</strong>
          </div>
          {bill.reservedCents > 0 && (
            <div>
              <span>Processing</span>
              <strong>{formatCents(bill.reservedCents, bill.currency)}</strong>
            </div>
          )}
        </div>
      </div>

      {banner && (
        <div className="split-banner" data-tone={banner.tone} role={banner.tone === 'danger' ? 'alert' : 'status'}>
          <AlertCircle aria-hidden="true" />
          <span>{banner.text}</span>
        </div>
      )}

      {showPaidResult ? (
        <div className="split-result-card" role="status" aria-live="polite">
          <div className="split-result-icon">
            <CheckCircle2 className="size-6" />
          </div>
          <div className="space-y-1">
            <h3 className="font-heading text-lg font-semibold">
              {flow.isFullyPaid ? 'Bill fully paid!' : 'Your share is paid'}
            </h3>
            <p className="text-sm text-muted-foreground">
              {flow.isFullyPaid
                ? `You paid ${formatCents(flow.amountCents, bill.currency)}. The entire table bill is settled.`
                : `You paid ${formatCents(flow.amountCents, bill.currency)}. ${formatCents(flow.remainingCents, bill.currency)} is still remaining for the table.`}
            </p>
          </div>
          <div className="flex w-full flex-col gap-2">
            {!flow.isFullyPaid && (
              <Button type="button" className="min-h-11 w-full rounded-xl" onClick={() => setFlow({ kind: 'select' })}>
                Pay another share
              </Button>
            )}
            <Button
              type="button"
              variant={flow.isFullyPaid ? 'default' : 'outline'}
              className="min-h-11 w-full rounded-xl"
              onClick={flow.isFullyPaid ? onViewOrders : onReturnToMenu}
            >
              {flow.isFullyPaid ? 'View my orders' : 'Back to menu'}
            </Button>
          </div>
        </div>
      ) : showFullyPaid ? (
        <div className="split-result-card">
          <div className="split-result-icon">
            <CheckCircle2 className="size-6" />
          </div>
          <div className="space-y-1">
            <h3 className="font-heading text-lg font-semibold">This bill is fully paid</h3>
            <p className="text-sm text-muted-foreground">
              All {formatCents(bill.totalCents, bill.currency)} has been collected. No further payment is needed.
            </p>
          </div>
          <Button type="button" className="min-h-11 w-full rounded-xl" onClick={onViewOrders}>
            View my orders
          </Button>
        </div>
      ) : flow.kind === 'squareForm' && flow.quote.square ? (
        <div className="grid gap-3">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-medium">
              Paying {formatCents(flow.quote.amountCents, flow.quote.currency)}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={submitting}
              onClick={() => setFlow({ kind: 'select' })}
            >
              <X className="size-4" /> Change selection
            </Button>
          </div>
          <EmbeddedCheckout
            session={{
              provider: 'Square',
              mode: 'square',
              orderId: bill.orderId,
              paymentId: '',
              sessionId: '',
              checkoutUrl: '',
              message: 'Enter card details for your share.',
              square: flow.quote.square,
            }}
            onSquareToken={handleSquareToken}
            onBusyChange={setSubmitting}
          />
        </div>
      ) : flow.kind === 'stripeForm' ? (
        <div className="grid gap-3">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-medium">
              Paying {formatCents(flow.payment.amountCents, flow.payment.currency)}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={cancelling}
              onClick={() => void handleCancelActiveAttempt(flow.payment.paymentId)}
            >
              <X className="size-4" /> Cancel attempt
            </Button>
          </div>
          <EmbeddedCheckout
            session={flow.session}
            onSquareToken={async () => undefined}
            onBusyChange={setSubmitting}
          />
        </div>
      ) : flow.kind === 'stripeHosted' ? (
        <div className="grid gap-3">
          <Button
            type="button"
            className="min-h-12 w-full rounded-xl text-base"
            onClick={() => {
              if (beginHostedCheckoutHandoff().complete(flow.url) === 'new-tab') {
                setFlow({ kind: 'polling', paymentId: flow.payment.paymentId, amountCents: flow.payment.amountCents })
              }
            }}
          >
            <CreditCard className="size-5" /> Continue to Stripe ({formatCents(flow.payment.amountCents, flow.payment.currency)})
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={cancelling}
            onClick={() => void handleCancelActiveAttempt(flow.payment.paymentId)}
          >
            Cancel attempt
          </Button>
        </div>
      ) : flow.kind === 'polling' ? (
        <div className="grid gap-3">
          <div className="split-banner" data-tone="info" role="status">
            <Loader2 className="animate-spin" aria-hidden="true" />
            <span>
              Confirming your {formatCents(flow.amountCents, bill.currency)} payment. Please don’t pay again.
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={cancelling}
            onClick={() => void handleCancelActiveAttempt(flow.paymentId)}
          >
            {cancelling ? 'Checking…' : 'Cancel if you closed checkout'}
          </Button>
        </div>
      ) : (
        <>
          {!bill.canStartPayment && bill.reservedCents > 0 && (
            <div className="split-banner" data-tone="info" role="status">
              <Clock aria-hidden="true" />
              <span>
                {bill.myActivePaymentId
                  ? 'You have a payment in progress on this bill.'
                  : 'Another diner at your table is completing a payment. This view updates automatically.'}
              </span>
            </div>
          )}

          {pendingRetry && (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                className="min-h-11 w-full rounded-xl"
                disabled={controlsBusy}
                onClick={() => void submitStripePayment(pendingRetry.body, pendingRetry.key)}
              >
                <RefreshCw className="size-4" /> Retry pending payment safely
              </Button>
            </div>
          )}

          {bill.myActivePaymentId && (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setFlow({ kind: 'polling', paymentId: bill.myActivePaymentId!, amountCents: bill.reservedCents })}
              >
                <RefreshCw className="size-3.5" /> Check payment status
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={cancelling}
                onClick={() => void handleCancelActiveAttempt(bill.myActivePaymentId!)}
              >
                {cancelling ? 'Releasing…' : 'Cancel my pending payment'}
              </Button>
            </div>
          )}

          {bill.canConfigure && (
            <div className="grid gap-2.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                How would you like to split?
              </p>
              <div className="split-mode-grid" role="group" aria-label="Split bill mode">
                <button
                  type="button"
                  className="split-mode-card"
                  aria-pressed={bill.mode === 'Equal'}
                  disabled={controlsBusy}
                  onClick={() => void handleConfigure('Equal', draftSplitCount)}
                >
                  <Users aria-hidden="true" />
                  <strong>Equal (AA)</strong>
                  <small>Split evenly</small>
                </button>
                <button
                  type="button"
                  className="split-mode-card"
                  aria-pressed={bill.mode === 'Items'}
                  disabled={controlsBusy}
                  onClick={() => void handleConfigure('Items')}
                >
                  <ListChecks aria-hidden="true" />
                  <strong>By item</strong>
                  <small>Pay your dishes</small>
                </button>
                <button
                  type="button"
                  className="split-mode-card"
                  aria-pressed={bill.mode === 'Custom'}
                  disabled={controlsBusy}
                  onClick={() => void handleConfigure('Custom')}
                >
                  <DollarSign aria-hidden="true" />
                  <strong>Custom</strong>
                  <small>Any amount</small>
                </button>
              </div>

              {bill.mode === 'Equal' && (
                <div className="split-count-bar">
                  <span className="text-sm font-medium">Split between</span>
                  <div className="split-count-stepper">
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="size-10 rounded-full"
                      aria-label="Decrease split count"
                      disabled={controlsBusy || draftSplitCount <= 2}
                      onClick={() => {
                        const next = Math.max(2, draftSplitCount - 1)
                        setDraftSplitCount(next)
                        void handleConfigure('Equal', next)
                      }}
                    >
                      <Minus className="size-4" />
                    </Button>
                    <strong>{draftSplitCount}</strong>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="size-10 rounded-full"
                      aria-label="Increase split count"
                      disabled={controlsBusy || draftSplitCount >= 12}
                      onClick={() => {
                        const next = Math.min(12, draftSplitCount + 1)
                        setDraftSplitCount(next)
                        void handleConfigure('Equal', next)
                      }}
                    >
                      <Plus className="size-4" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {!bill.mode && !bill.canConfigure && (
            <div className="split-banner" data-tone="info" role="status">
              <Users aria-hidden="true" />
              <span>Waiting for the diner who submitted this order to choose how to split the bill.</span>
            </div>
          )}

          {bill.mode === 'Equal' && bill.shares.length > 0 && (
            <div className="grid gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Select one or more shares to pay
              </p>
              <div className="split-shares-grid">
                {bill.shares.map((share) => {
                  const picked = selectedShares.includes(share.index)
                  const disabled = controlsBusy || share.status !== 'Available' || !bill.canStartPayment
                  return (
                    <button
                      key={share.index}
                      type="button"
                      className="split-share-pill"
                      aria-pressed={picked}
                      disabled={disabled}
                      onClick={() => toggleShare(share.index)}
                    >
                      <span>
                        Share {share.index + 1}
                        {share.status === 'Paid' ? (
                          <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">
                            <Check className="size-3" /> Paid
                          </Badge>
                        ) : share.status === 'Reserved' ? (
                          <Badge variant="outline" className="h-5 px-1.5 text-[11px]">
                            {share.isMine ? 'Yours' : 'Paying'}
                          </Badge>
                        ) : picked ? (
                          <Badge variant="default" className="h-5 px-1.5 text-[11px]">
                            <Check className="size-3" /> Selected
                          </Badge>
                        ) : null}
                      </span>
                      <strong>{formatCents(share.amountCents, bill.currency)}</strong>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {bill.mode === 'Items' && bill.items.length > 0 && (
            <div className="grid gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Tap the items you want to pay for
              </p>
              <div className="split-items-list">
                {bill.items.map((item) => {
                  const pickedUnits = selectedUnits[item.orderItemId] ?? []
                  return (
                    <div key={item.orderItemId} className="split-item-card">
                      <div className="split-item-top">
                        <div className="min-w-0">
                          <strong>{item.name}</strong>
                          {item.options.length > 0 && (
                            <p className="split-item-options">{item.options.join(' · ')}</p>
                          )}
                        </div>
                        <span className="shrink-0 text-sm font-semibold">
                          {formatCents(item.unitAmountCents, bill.currency)} each
                        </span>
                      </div>
                      <div className="split-item-units">
                        {item.units.map((unit) => {
                          const picked = pickedUnits.includes(unit.index)
                          const disabled = controlsBusy || unit.status !== 'Available' || !bill.canStartPayment
                          const label = item.units.length === 1
                            ? (unit.status === 'Paid' ? 'Paid' : unit.status === 'Reserved' ? (unit.isMine ? 'Paying' : 'Reserved') : picked ? 'Selected' : 'Select')
                            : `#${unit.index + 1}${unit.status === 'Paid' ? ' · Paid' : unit.status === 'Reserved' ? ' · Paying' : ''}`
                          const ariaLabel = `${item.name}, portion ${unit.index + 1}, ${formatCents(item.unitAmountCents, bill.currency)}${unit.status !== 'Available' ? `, ${unit.status.toLowerCase()}` : ''}`
                          return (
                            <button
                              key={unit.index}
                              type="button"
                              className="split-unit-chip"
                              aria-label={ariaLabel}
                              aria-pressed={picked}
                              disabled={disabled}
                              onClick={() => toggleItemUnit(item.orderItemId, unit.index)}
                            >
                              {picked && <Check className="size-3.5" aria-hidden="true" />}
                              {label}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {bill.mode === 'Custom' && (
            <div className="split-custom-box">
              <label htmlFor="split-custom-amount" className="text-sm font-semibold">
                Amount to pay
              </label>
              <div className="split-custom-input-wrap">
                <span>{bill.currency}</span>
                <Input
                  id="split-custom-amount"
                  inputMode="decimal"
                  placeholder={(bill.availableCents / 100).toFixed(2)}
                  value={customInput}
                  disabled={controlsBusy || !bill.canStartPayment}
                  onChange={(event) => {
                    setPendingRetry(null)
                    setCustomInput(event.target.value)
                  }}
                />
              </div>
              {customInput.trim() && parseDollarsToCents(customInput) === null && (
                <p className="text-xs text-destructive" role="alert">
                  Enter a valid amount (for example 25.00).
                </p>
              )}
              {bill.availableCents > 0 && (
                <div className="split-quick-chips">
                  {bill.availableCents >= 200 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={controlsBusy || !bill.canStartPayment}
                      onClick={() => {
                        setPendingRetry(null)
                        setCustomInput((Math.ceil(bill.availableCents / 2) / 100).toFixed(2))
                      }}
                    >
                      Half ({formatCents(Math.ceil(bill.availableCents / 2), bill.currency)})
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={controlsBusy || !bill.canStartPayment}
                    onClick={() => {
                      setPendingRetry(null)
                      setCustomInput((bill.availableCents / 100).toFixed(2))
                    }}
                  >
                    Remaining ({formatCents(bill.availableCents, bill.currency)})
                  </Button>
                </div>
              )}
            </div>
          )}

          {bill.mode && (
            <Button
              type="button"
              className="min-h-12 w-full rounded-xl text-base"
              disabled={!bill.canStartPayment || !currentSelection || flow.kind === 'quoting' || !bill.provider}
              onClick={() => void handleStartPayment()}
            >
              {flow.kind === 'quoting' ? <Loader2 className="size-5 animate-spin" /> : <CreditCard className="size-5" />}
              {!bill.provider
                ? 'Online payment unavailable'
                : flow.kind === 'quoting'
                  ? 'Preparing payment…'
                  : previewCents > 0
                    ? `Pay ${formatCents(previewCents, bill.currency)}`
                    : 'Select your share to pay'}
            </Button>
          )}

          {onBackToFullPayment && bill.canConfigure && (
            <Button type="button" variant="ghost" className="w-full" onClick={onBackToFullPayment}>
              Pay full bill instead
            </Button>
          )}
        </>
      )}
    </div>
  )
}

export function SplitCheckoutView({
  cartId,
  participantToken,
  initialRestaurantName,
  initialTableNumber,
  onBack,
  onViewOrders,
}: {
  cartId: string
  participantToken: string
  initialRestaurantName?: string | null
  initialTableNumber?: string | null
  onBack: () => void
  onViewOrders: () => void
}) {
  const [meta, setMeta] = useState<{ restaurantName?: string | null; tableNumber?: string | null; orderNumber?: string | null }>({
    restaurantName: initialRestaurantName,
    tableNumber: initialTableNumber,
  })
  const handleLoaded = useCallback((bill: SplitBillResponse) => {
    setMeta({
      restaurantName: bill.restaurantName ?? initialRestaurantName,
      tableNumber: bill.tableNumber ?? initialTableNumber,
      orderNumber: bill.orderNumber,
    })
  }, [initialRestaurantName, initialTableNumber])

  return (
    <main className="checkout-page checkout-confirmation">
      <header className="checkout-header">
        <BrandLogo />
      </header>
      <div className="checkout-heading">
        <h1>{meta.restaurantName || 'Split table bill'}</h1>
        <Button type="button" variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft /> Back to menu
        </Button>
      </div>
      <section className="checkout-methods" aria-labelledby="split-payment-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="split-payment-heading">Split bill</h2>
          <div className="flex flex-wrap items-center gap-2">
            {meta.orderNumber && <Badge variant="outline">{meta.orderNumber}</Badge>}
            {meta.tableNumber && <Badge variant="secondary"><Utensils /> Table {meta.tableNumber}</Badge>}
          </div>
        </div>
        <SplitBillPanel
          cartId={cartId}
          participantToken={participantToken}
          onBillLoaded={handleLoaded}
          onViewOrders={onViewOrders}
          onReturnToMenu={onBack}
        />
      </section>
    </main>
  )
}
