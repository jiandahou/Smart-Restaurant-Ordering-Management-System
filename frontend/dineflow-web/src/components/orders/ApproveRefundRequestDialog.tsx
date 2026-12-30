import { AlertTriangle, ShieldCheck } from 'lucide-react'
import type { AdminRefundRequest, PaymentEnvironment } from '../../api/auth'
import { Badge } from '../ui/badge'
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
import { parseRefundAmountCents } from './refundAmount'
import { canConfirmRefundApproval } from './refundApproval'
import { approvalKey, approvalLabel, sumPerItemApproval } from './perItemApproval'
import { formatMoney } from '@/lib/formatMoney'
import { ProviderIdentifier } from '@/components/orders/ProviderIdentifier'
import '@/styles/order-decisions.css'

/**
 * How much of a refund request staff are approving.
 *
 * <p>
 * 'items' is the one that says which dish. With only a total, a partial approval was spread across
 * every line the customer selected by proportion — figures nobody decided, which then became the
 * balance every later refund on those lines was measured against.
 * </p>
 */
export type RefundMode = 'full' | 'partial' | 'items'

const approvalModes = [
  { value: 'full', label: 'Full amount' },
  { value: 'partial', label: 'Partial amount' },
  { value: 'items', label: 'By item' },
] as const

function validAmount(value: string, maximum: number, minimum: number) {
  const cents = parseRefundAmountCents(value)
  return cents !== null && cents >= minimum && cents <= maximum && Number(value) === cents / 100
}

export function ApproveRefundRequestDialog({
  request,
  environmentMode,
  note,
  mode,
  amount,
  itemAmounts,
  confirmation,
  submitting,
  onNoteChange,
  onModeChange,
  onAmountChange,
  onItemAmountChange,
  onConfirmationChange,
  onOpenChange,
  onCloseAutoFocus,
  onConfirm,
}: {
  request: AdminRefundRequest | null
  environmentMode: PaymentEnvironment['mode'] | null
  note: string
  mode: RefundMode
  amount: string
  itemAmounts: Record<string, string>
  confirmation: string
  submitting: boolean
  onNoteChange: (value: string) => void
  onModeChange: (mode: RefundMode) => void
  onAmountChange: (value: string) => void
  onItemAmountChange: (key: string, value: string) => void
  onConfirmationChange: (value: string) => void
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: (event: Event) => void
  onConfirm: () => void
}) {
  const provider = request?.provider ?? 'Stripe'
  const isLive = environmentMode === 'Live'
  const ceiling = request ? Math.min(request.requestedAmountCents, request.refundableAmountCents) : 0
  const total = mode === 'full'
    ? request?.requestedAmountCents ?? 0
    : mode === 'items'
      ? sumPerItemApproval(request?.items ?? [], itemAmounts)
      : parseRefundAmountCents(amount)
  const money = (cents: number) => formatMoney(cents / 100, request?.currency)
  const invalidItem = (key: string, maximum: number) => {
    const value = itemAmounts[key]
    return !!value && !validAmount(value, maximum, 0)
  }
  const invalid = mode === 'items'
    ? request?.items.some((item) => invalidItem(approvalKey(item), item.amountCents))
    : mode === 'partial' && !validAmount(amount, ceiling, 1)
  const validTotal = total !== null && total > 0 && total <= ceiling && !invalid
  const canConfirm = validTotal && canConfirmRefundApproval(request, environmentMode, confirmation, total)

  return (
    <Dialog open={request !== null} onOpenChange={onOpenChange}>
      <DialogContent className="order-decision ledger-approval" showCloseButton={!submitting} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle><ShieldCheck />Approve refund</DialogTitle>
          <DialogDescription>{request?.orderNumber} · {request?.restaurantName || 'Unknown restaurant'}</DialogDescription>
        </DialogHeader>

        {request && (
          <>
            <div className="order-decision-balance">
              <div>Requested<strong>{money(request.requestedAmountCents)}</strong></div>
              <div>Refundable<strong>{money(request.refundableAmountCents)}</strong></div>
              <Badge variant={isLive ? 'destructive' : 'outline'} data-environment={environmentMode}>
                {provider} {environmentMode ?? 'Checking'}
              </Badge>
              <p><b>{request.customerName || request.customerEmail || 'Guest'}</b> · {request.reason || 'No customer reason provided'}</p>
            </div>

            <div className="ledger-approval-lines">
              <div className="order-refund-mode" role="group" aria-label="Approval amount">
                {approvalModes.map(({ value, label }) => (
                  (value !== 'items' || request.items.length > 0) && (
                    <Button
                      key={value}
                      type="button"
                      size="sm"
                      variant={mode === value ? 'default' : 'outline'}
                      aria-pressed={mode === value}
                      disabled={submitting || (value === 'full' && request.requestedAmountCents > ceiling)}
                      onClick={() => onModeChange(value)}
                    >
                      {label}
                    </Button>
                  )
                ))}
              </div>
              {mode === 'items' && <p className="order-decision-help">Leave an item blank or enter zero to skip it.</p>}
              {request.items.map((item) => {
                const key = approvalKey(item)
                const id = `refund-item-${key}`
                const name = `${approvalLabel(item)} × ${item.quantity}`
                const error = invalidItem(key, item.amountCents)
                return (
                  <div className="ledger-approval-line" key={key}>
                    {mode === 'items' ? (
                      <>
                        <div>
                          <label htmlFor={id}>{name}</label>
                          <p id={`${id}-limit`} role={error ? 'alert' : undefined} className="order-decision-help">
                            {error ? 'Enter up to' : 'Requested'} {money(item.amountCents)}
                          </p>
                        </div>
                        <Input
                          id={id}
                          aria-describedby={`${id}-limit`}
                          aria-invalid={error}
                          type="number"
                          min="0"
                          max={item.amountCents / 100}
                          step="0.01"
                          inputMode="decimal"
                          value={itemAmounts[key] ?? ''}
                          onChange={(event) => onItemAmountChange(key, event.target.value)}
                          disabled={submitting}
                        />
                      </>
                    ) : <><span>{name}</span><strong>{money(item.amountCents)}</strong></>}
                  </div>
                )
              })}
              {mode === 'partial' && (
                <div className="order-decision-field">
                  <label htmlFor="refund-approval-amount">Refund amount</label>
                  <Input
                    id="refund-approval-amount"
                    aria-invalid={!!amount && invalid}
                    aria-describedby="refund-approval-limit"
                    type="number"
                    min="0.01"
                    max={ceiling / 100}
                    step="0.01"
                    inputMode="decimal"
                    value={amount}
                    onChange={(event) => onAmountChange(event.target.value)}
                    disabled={submitting}
                  />
                  <p className="order-decision-help" id="refund-approval-limit" role={amount && invalid ? 'alert' : undefined}>
                    Enter up to {money(ceiling)} with up to two decimal places.
                  </p>
                </div>
              )}
              {mode === 'items' && !invalid && !validTotal && (
                <p role="alert" className="order-decision-help">The total must be above zero and at most {money(ceiling)}.</p>
              )}
            </div>

            <details className="ledger-approval-info">
              <summary>Payment details · {request.previousRefundCount} previous {request.previousRefundCount === 1 ? 'refund' : 'refunds'}</summary>
              <dl>
                <div><dt>Original payment</dt><dd>{money(request.originalPaymentAmountCents)}</dd></div>
                <div><dt>Already refunded</dt><dd>{money(request.alreadyRefundedAmountCents)}</dd></div>
                <div>
                  <dt>{provider} payment</dt>
                  <dd>
                    <ProviderIdentifier
                      value={request.providerPaymentIntentId}
                      fallback="No payment reference"
                      label="payment reference"
                    />
                  </dd>
                </div>
              </dl>
            </details>

            <div className="order-decision-field">
              <label htmlFor="refund-approval-note">Internal approval note</label>
              <Textarea
                id="refund-approval-note"
                rows={2}
                value={note}
                onChange={(event) => onNoteChange(event.target.value)}
                placeholder="Optional note for the audit trail"
                maxLength={1000}
                disabled={submitting}
              />
            </div>
            {isLive && (
              <div className="order-decision-field">
                <label htmlFor="refund-approval-confirmation">
                  Type {request.orderNumber} to confirm this live refund
                </label>
                <Input
                  id="refund-approval-confirmation"
                  value={confirmation}
                  onChange={(event) => onConfirmationChange(event.target.value)}
                  autoComplete="off"
                  disabled={submitting}
                />
              </div>
            )}
          </>
        )}
        <DialogFooter>
          <div className="order-decision-total" aria-live="polite">
            <span>Refund total</span><strong>{validTotal ? money(total) : '—'}</strong>
          </div>
          <p className="ledger-approval-warning">
            <AlertTriangle aria-hidden="true" />
            {environmentMode === 'Unconfigured'
              ? `${provider} is not configured. Refund approval is disabled.`
              : `${provider} will process this refund. A successful refund cannot be undone.`}
          </p>
          <Button type="button" variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
            Keep pending
          </Button>
          <Button type="button" variant="destructive" disabled={submitting || !canConfirm} onClick={onConfirm}>
            <ShieldCheck size={16} />
            {submitting ? 'Submitting refund' : `Confirm ${provider} refund`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
