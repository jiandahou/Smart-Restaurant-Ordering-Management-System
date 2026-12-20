import { Loader2, Undo2 } from 'lucide-react'

import type { AdminOrder } from '@/api/auth'
import { buildPendingRefundNotice } from '@/lib/pendingRefundNotice'
import { approvalCancelsOrder, resolveRefundReviewAmount } from '@/lib/refundReviewAmount'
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
import { formatMoney } from '@/lib/formatMoney'
import '@/styles/order-decisions.css'

/**
 * Answering a customer's refund request, wherever the order is being worked on.
 *
 * <p>
 * Shared rather than written once per screen. Both the order list and the kitchen view need to
 * answer these — the person who sees the request should be the person who can act on it — and two
 * copies of a dialog that moves money would drift apart, which is how one screen ends up warning
 * that the kitchen will be stood down and the other does not.
 * </p>
 */

export type RefundRequestReviewDialogProps = {
  /** The order under review, or null when the dialog is closed. */
  order: AdminOrder | null
  submitting: boolean
  blockedReason?: string
  onCloseAutoFocus?: (event: Event) => void
  onClose: () => void
  onDecide: (decision: 'approve' | 'reject', note: string, approvedCents: number | null) => void
  note: string
  onNoteChange: (note: string) => void
  /** Blank means the whole request. */
  amount: string
  onAmountChange: (amount: string) => void
}

export function RefundRequestReviewDialog({
  order,
  submitting,
  blockedReason,
  onCloseAutoFocus,
  onClose,
  onDecide,
  note,
  onNoteChange,
  amount,
  onAmountChange,
}: RefundRequestReviewDialogProps) {
  const request = order?.pendingRefundRequest
  const notice = buildPendingRefundNotice(request)
  const resolved = resolveRefundReviewAmount(amount, request?.requestedAmountCents ?? 0)
  const cancelsOrder = approvalCancelsOrder(resolved, request?.fullRefundWouldCancelOrder ?? false)

  return (
    <Dialog
      open={order !== null}
      onOpenChange={(open) => {
        // Not while a decision is in flight: closing would leave staff unsure whether it went
        // through, on the one action where that matters most.
        if (!open && !submitting) {
          onClose()
        }
      }}
    >
      <DialogContent className="order-decision" showCloseButton={!submitting} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle><Undo2 aria-hidden="true" />Refund requested</DialogTitle>
          <DialogDescription>{order?.orderNumber}</DialogDescription>
        </DialogHeader>
        {notice && (
          <div className="order-decision-balance">
            <div><span>Requested amount</span><strong>{notice.amountLabel}</strong></div>
            {notice.reason && <p>{notice.reason}</p>}
          </div>
        )}
        <div className="order-decision-field">
          <label htmlFor="review-refund-amount">Amount to refund</label>
          <Input
            type="number"
            id="review-refund-amount"
            aria-describedby="review-refund-hint"
            inputMode="decimal"
            disabled={submitting}
            min="0.01"
            step="0.01"
            value={amount}
            onChange={(event) => onAmountChange(event.target.value)}
            placeholder={notice ? `Whole request (${notice.amountLabel})` : 'Whole request'}
            aria-invalid={resolved.error !== null}
          />
          <span className="order-decision-help" id="review-refund-hint" role={resolved.error ? 'alert' : undefined}>
            {resolved.error ?? 'Leave blank for the full amount, or enter a smaller amount.'}
          </span>
        </div>

        {/* Follows the amount, not the request: granting part of it leaves money on the order, so
            the order is not called off — and warning that it would teaches staff to ignore this. */}
        {cancelsOrder ? (
          <p className="admin-order-refund-request-warning">
            Approving this in full cancels the order, so the kitchen will stop work on it.
          </p>
        ) : (
          !resolved.error && <p className="order-decision-help">
            {resolved.isFull
              ? 'The order status will stay the same.'
              : 'A partial refund keeps the order open for the kitchen.'}
          </p>
        )}

        <div className="order-decision-field">
          <label htmlFor="review-refund-note">Internal note (optional)</label>
          <Textarea
            id="review-refund-note"
            value={note}
            disabled={submitting}
            onChange={(event) => onNoteChange(event.target.value)}
            placeholder="Only your team can see this"
            rows={3}
          />
        </div>

        {blockedReason && !submitting && <p role="alert" className="order-decision-help">{blockedReason}</p>}
        <DialogFooter>
          <div className="order-decision-total" aria-live="polite">
            Refund total
            <strong>{resolved.approvedCents === null ? '—' : formatMoney(resolved.approvedCents / 100, request?.currency)}</strong>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={submitting || !!blockedReason}
            onClick={() => onDecide('reject', note, null)}
          >
            Decline
          </Button>
          <Button
            type="button"
            disabled={submitting || !!blockedReason || resolved.approvedCents === null}
            onClick={() => onDecide('approve', note, resolved.approvedCents)}
          >
            {submitting ? <Loader2 className="animate-spin" size={16} /> : null}
            {resolved.isFull ? 'Approve refund' : 'Approve part refund'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
