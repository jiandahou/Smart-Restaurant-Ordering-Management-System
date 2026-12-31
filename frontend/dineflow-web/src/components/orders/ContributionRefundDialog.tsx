import { useMemo, useState } from 'react'
import { AlertTriangle, Banknote, Loader2, Undo2 } from 'lucide-react'
import type { AdminOrder, AdminOrderPaymentContribution, PaymentEnvironment } from '@/api/auth'
import { formatMoney } from '@/lib/formatMoney'
import { canConfirmDirectRefund } from './directRefundConfirmation'
import {
  contributionLabel,
  getContributionPendingRefundCents,
  getContributionRefundKey,
  isOnlineContributionProvider,
} from './contributionRefundHelpers'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog'
import { Input } from '../ui/input'
import { Textarea } from '../ui/textarea'

export type ContributionRefundSubmission = {
  paymentId: string
  isOnline: boolean
  amountCents: number
  reason: string
  idempotencyKey: string
}

type Props = {
  target: { order: AdminOrder; contribution: AdminOrderPaymentContribution } | null
  environmentMode: PaymentEnvironment['mode'] | null
  submitting: boolean
  onClose: () => void
  onConfirm: (payload: ContributionRefundSubmission) => void
  onCloseAutoFocus?: (event: Event) => void
}

const shortPaidAt = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })

function parseStrictCents(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return null
  const cents = Math.round(value * 100)
  return cents > 0 ? cents : null
}

export function ContributionRefundDialog({
  target,
  environmentMode,
  submitting,
  onClose,
  onConfirm,
  onCloseAutoFocus,
}: Props) {
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose()
      }}
    >
      {target && (
        <ContributionRefundForm
          key={target.contribution.id}
          order={target.order}
          contribution={target.contribution}
          environmentMode={environmentMode}
          submitting={submitting}
          onClose={onClose}
          onConfirm={onConfirm}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
    </Dialog>
  )
}

function ContributionRefundForm({
  order,
  contribution,
  environmentMode,
  submitting,
  onClose,
  onConfirm,
  onCloseAutoFocus,
}: {
  order: AdminOrder
  contribution: AdminOrderPaymentContribution
  environmentMode: PaymentEnvironment['mode'] | null
  submitting: boolean
  onClose: () => void
  onConfirm: (payload: ContributionRefundSubmission) => void
  onCloseAutoFocus?: (event: Event) => void
}) {
  const isOnline = isOnlineContributionProvider(contribution.provider)
  const label = contributionLabel(contribution)
  const shortRef = contribution.id.slice(0, 6)
  const maxCents = Math.max(0, contribution.refundableAmountCents)
  const pendingCents = getContributionPendingRefundCents(contribution)
  const [amountInput, setAmountInput] = useState(() => (maxCents / 100).toFixed(2))
  const [reason, setReason] = useState('')
  const [reasonTouched, setReasonTouched] = useState(false)
  const [liveConfirmation, setLiveConfirmation] = useState('')

  const parsedCents = useMemo(() => parseStrictCents(amountInput), [amountInput])
  const amountError = useMemo(() => {
    if (maxCents <= 0) return 'This contribution has no refundable balance remaining.'
    if (pendingCents > 0) return 'A refund is already awaiting confirmation on this contribution.'
    if (amountInput.trim() === '') return 'Enter a refund amount.'
    if (parsedCents === null) return 'Enter a valid amount with up to two decimal places.'
    if (parsedCents > maxCents) {
      return `Amount cannot exceed the ${formatMoney(maxCents / 100, order.currency)} refundable balance on this payment.`
    }
    return null
  }, [amountInput, parsedCents, maxCents, pendingCents, order.currency])

  const trimmedReason = reason.trim()
  const reasonRequired = !isOnline
  const reasonError = reasonRequired && !trimmedReason
    ? 'A reason is required to record an offline counter refund.'
    : trimmedReason.length > 1000
      ? 'Reason must be 1,000 characters or fewer.'
      : null
  const showReasonError = Boolean(reasonError && (reasonTouched || trimmedReason.length > 1000))

  const onlineConfirmationReady = !isOnline || canConfirmDirectRefund(order.orderNumber, environmentMode, liveConfirmation)
  const canSubmit = !submitting
    && pendingCents === 0
    && maxCents > 0
    && !amountError
    && !reasonError
    && parsedCents !== null
    && onlineConfirmationReady

  const handleSubmit = () => {
    setReasonTouched(true)
    if (!canSubmit || parsedCents === null) return
    onConfirm({
      paymentId: contribution.id,
      isOnline,
      amountCents: parsedCents,
      reason: trimmedReason,
      idempotencyKey: isOnline ? getContributionRefundKey(contribution.id, parsedCents, trimmedReason) : '',
    })
  }

  return (
    <DialogContent className="order-decision orders-dialog" onCloseAutoFocus={onCloseAutoFocus}>
      <DialogHeader>
        <DialogTitle>
          {isOnline ? <Undo2 aria-hidden="true" /> : <Banknote aria-hidden="true" />}
          {isOnline ? `Refund ${label} payment` : `Record offline refund (${label})`}
        </DialogTitle>
        <DialogDescription>
          {order.orderNumber}
          {` · #${shortRef}`}
          {contribution.paidAt ? ` · ${shortPaidAt.format(new Date(contribution.paidAt))}` : ''}
          {contribution.splitMode ? ` · Split (${contribution.splitMode})` : ''}
          {' · '}
          {formatMoney(contribution.amountCents / 100, order.currency)} paid
          {contribution.refundedAmountCents > 0
            ? `, ${formatMoney(contribution.refundedAmountCents / 100, order.currency)} already refunded`
            : ''}
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-4">
        <div className="rounded-xl border bg-muted/30 p-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Refundable on this contribution</span>
            <strong className="tabular-nums">{formatMoney(maxCents / 100, order.currency)}</strong>
          </div>
          {pendingCents > 0 && (
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-amber-800">
              <span>Refund awaiting confirmation</span>
              <span className="tabular-nums">{formatMoney(pendingCents / 100, order.currency)}</span>
            </div>
          )}
          {order.paymentSummary && (
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>Order collected</span>
              <span className="tabular-nums">
                {formatMoney(order.paymentSummary.paidCents / 100, order.currency)} of {formatMoney(order.paymentSummary.totalCents / 100, order.currency)}
              </span>
            </div>
          )}
        </div>

        {isOnline && (environmentMode === null || environmentMode === 'Unconfigured') && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950" role="alert">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
            <span>
              {environmentMode === null
                ? 'Checking payment processor environment before allowing online refunds…'
                : `${label} refunds are disabled because the processor environment is not configured.`}
            </span>
          </div>
        )}

        {isOnline && environmentMode === 'Live' && (
          <div className="grid gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
            <div className="flex items-start gap-2" role="alert">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
              <span>
                Live mode: this returns real funds to the customer’s original {label} payment method and cannot be undone.
              </span>
            </div>
            <label htmlFor="contribution-refund-live-confirm" className="font-medium text-amber-950">
              Type {order.orderNumber} to confirm
            </label>
            <Input
              id="contribution-refund-live-confirm"
              type="text"
              disabled={submitting}
              value={liveConfirmation}
              onChange={(event) => setLiveConfirmation(event.target.value)}
              placeholder={order.orderNumber}
              autoComplete="off"
            />
          </div>
        )}

        {!isOnline && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
            <Banknote className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
            <span>
              Records {label.toLowerCase()} money already returned at the counter. It does not send a refund to Square or Stripe.
            </span>
          </div>
        )}

        <div className="order-decision-field">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="contribution-refund-amount">Refund amount ({order.currency})</label>
            {maxCents > 0 && parsedCents !== maxCents && (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0 text-xs"
                disabled={submitting}
                onClick={() => setAmountInput((maxCents / 100).toFixed(2))}
              >
                Use full {formatMoney(maxCents / 100, order.currency)}
              </Button>
            )}
          </div>
          <Input
            id="contribution-refund-amount"
            type="text"
            inputMode="decimal"
            disabled={submitting || maxCents <= 0 || pendingCents > 0}
            value={amountInput}
            onChange={(event) => setAmountInput(event.target.value)}
            aria-invalid={Boolean(amountError)}
            aria-describedby={amountError ? 'contribution-refund-amount-error' : undefined}
          />
          {amountError && (
            <p id="contribution-refund-amount-error" className="text-xs text-destructive" role="alert">
              {amountError}
            </p>
          )}
        </div>

        <div className="order-decision-field">
          <label htmlFor="contribution-refund-reason">
            {reasonRequired ? 'Reason (required)' : 'Reason (optional)'}
          </label>
          <Textarea
            id="contribution-refund-reason"
            required={reasonRequired}
            disabled={submitting}
            value={reason}
            onBlur={() => setReasonTouched(true)}
            onChange={(event) => setReason(event.target.value)}
            placeholder={isOnline ? 'Optional note for audit trail…' : 'e.g. Dish sold out, cash returned at counter'}
            rows={3}
            maxLength={1000}
            aria-invalid={showReasonError}
            aria-describedby={showReasonError ? 'contribution-refund-reason-error' : undefined}
          />
          {showReasonError && (
            <p id="contribution-refund-reason-error" className="text-xs text-destructive" role="alert">
              {reasonError}
            </p>
          )}
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="destructive"
          disabled={!canSubmit}
          onClick={handleSubmit}
        >
          {submitting ? <Loader2 className="size-4 animate-spin" /> : isOnline ? <Undo2 className="size-4" /> : <Banknote className="size-4" />}
          {submitting
            ? 'Processing…'
            : parsedCents !== null
              ? `${isOnline ? 'Refund' : 'Record offline refund'} ${formatMoney(parsedCents / 100, order.currency)}`
              : isOnline ? 'Refund payment' : 'Record offline refund'}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
