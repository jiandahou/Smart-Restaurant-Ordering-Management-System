import { useRef, useState, type RefObject } from 'react'
import { CheckCircle2, CircleX, ExternalLink, RefreshCw, Undo2, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  ApiError, approveAdminRefundRequest, createOrderCheckoutSession, refundAdminOrder, refundAdminPayment,
  refundCounterPayment, rejectAdminRefundRequest, resendAdminPaymentReceipt, syncAdminPayment,
  type AdminOrder, type AdminOrderPaymentContribution, type AdminRefundRequest,
  type PaymentEnvironment, type RefundOrderRequest, type CreateCheckoutSessionResponse,
} from '@/api/auth'
import { ApproveRefundRequestDialog, type RefundMode as RefundApprovalMode } from '@/components/orders/ApproveRefundRequestDialog'
import { clearContributionRefundKey } from '@/components/orders/contributionRefundHelpers'
import {
  ContributionRefundDialog,
  type ContributionRefundSubmission,
} from '@/components/orders/ContributionRefundDialog'
import { OrderRefundDialog, type RefundMode } from '@/components/orders/OrderRefundDialog'
import { getPaymentStatusLabel } from '@/components/orders/PaymentStatusBadge'
import { formatMoney } from '@/lib/formatMoney'
import { approvalKey, prefillPerItemApproval } from '@/components/orders/perItemApproval'
import { parseRefundAmountCents } from '@/components/orders/refundAmount'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { publishOperationalStatusInvalidated } from '@/lib/operationalNotifications'
import { isOrderPayable } from '@/lib/orderStats'
import { canRefundOrder, processorMode } from '@/lib/paymentRefunds'
import { EmbeddedCheckout } from '@/components/ordering/EmbeddedCheckout'

export function usePaymentActions(
  paymentEnvironment: PaymentEnvironment | undefined,
  refresh: () => void,
  disabled: boolean,
  directory: RefObject<HTMLDivElement | null>,
) {
  const origin = useRef<HTMLButtonElement | null>(null)
  // A successful review may remove the entire request from the pending list.
  const restoreFocus = (event: Event) => {
    event.preventDefault()
    const opener = origin.current
    const target = opener?.isConnected && !opener.disabled ? opener : directory.current
    target?.focus()
    origin.current = null
  }
  const [checkout, setCheckout] = useState<CreateCheckoutSessionResponse | null>(null)
  const [charging, setCharging] = useState(false)
  const [submittingOrderId, setSubmittingOrderId] = useState<string | null>(null)
  const [refundingOrderId, setRefundingOrderId] = useState<string | null>(null)
  const [syncingPaymentId, setSyncingPaymentId] = useState<string | null>(null)
  const [resendingReceiptPaymentId, setResendingReceiptPaymentId] = useState<string | null>(null)
  const [reviewingRefundRequestId, setReviewingRefundRequestId] = useState<string | null>(null)
  const [pendingRefundOrder, setPendingRefundOrder] = useState<AdminOrder | null>(null)
  const [pendingContributionRefund, setPendingContributionRefund] = useState<{
    order: AdminOrder
    contribution: AdminOrderPaymentContribution
  } | null>(null)
  const contributionRefundInFlightRef = useRef(false)
  const [approvingRefundRequest, setApprovingRefundRequest] = useState<AdminRefundRequest | null>(null)
  const [rejectingRefundRequest, setRejectingRefundRequest] = useState<AdminRefundRequest | null>(null)
  const [refundReason, setRefundReason] = useState('')
  const [refundMode, setRefundMode] = useState<RefundMode>('full')
  const [refundAmount, setRefundAmount] = useState('')
  const [refundApprovalNote, setRefundApprovalNote] = useState('')
  const [refundApprovalMode, setRefundApprovalMode] = useState<RefundApprovalMode>('full')
  const [refundApprovalAmount, setRefundApprovalAmount] = useState('')
  // Keyed by order item so zeroing one line leaves the others exactly as staff typed them.
  const [refundApprovalItemAmounts, setRefundApprovalItemAmounts] = useState<Record<string, string>>({})
  const [refundApprovalConfirmation, setRefundApprovalConfirmation] = useState('')
  const [refundRequestRejectNote, setRefundRequestRejectNote] = useState('')

  const handleCheckout = async (order: AdminOrder) => {
    setSubmittingOrderId(order.id)

    try {
      const response = await createOrderCheckoutSession({
        orderId: order.id, checkout: { embedded: true },
      })

      if (response.mode === 'square' || response.mode === 'stripeEmbedded') {
        setCheckout(response)
      } else if (response.checkoutUrl) {
        window.location.assign(response.checkoutUrl)
      } else {
        toast.info(response.message)
        refresh()
      }
    } catch (error) {
      toast.error('Could not create checkout session', {
        description: error instanceof Error ? error.message : 'Checkout failed',
      })
    } finally {
      setSubmittingOrderId(null)
    }
  }

  const syncPayment = async (order: AdminOrder) => {
    const payment = order.latestPayment
    if (!payment) {
      return
    }

    setSyncingPaymentId(payment.id)
    try {
      const synced = await syncAdminPayment(payment.id)
      toast.success(`Synced from ${payment.provider}`, {
        description: `${order.orderNumber} · ${getPaymentStatusLabel(synced.status)}`,
      })
      refresh()
    } catch (error) {
      toast.error(`Could not sync from ${payment.provider}`, {
        description: error instanceof Error ? error.message : 'The payment provider could not be reached.',
      })
    } finally {
      setSyncingPaymentId(null)
    }
  }

  const resendReceipt = async (order: AdminOrder) => {
    const payment = order.latestPayment
    if (!payment) {
      return
    }

    setResendingReceiptPaymentId(payment.id)
    try {
      const result = await resendAdminPaymentReceipt(payment.id)
      toast.success('Receipt sent', { description: result.message })
    } catch (error) {
      toast.error('Could not send receipt', {
        description: error instanceof Error ? error.message : 'The receipt could not be sent.',
      })
    } finally {
      setResendingReceiptPaymentId(null)
    }
  }

  const submitRefund = async (payload: RefundOrderRequest) => {
    if (!pendingRefundOrder) {
      return
    }

    setRefundingOrderId(pendingRefundOrder.id)

    try {
      const updatedOrder = await refundAdminOrder(pendingRefundOrder.id, payload)
      refresh()
      const payment = updatedOrder.latestPayment
      if (payment?.hasPendingRefund) {
        toast.info('Refund awaiting confirmation', { description: `${updatedOrder.orderNumber} · ${payment.provider}` })
      } else {
        const balance = payment && payment.refundableAmountCents > 0
          ? ` · ${formatMoney(payment.refundableAmountCents / 100, payment.currency)} still refundable`
          : ''
        toast.success(getPaymentStatusLabel(updatedOrder.paymentStatus), {
          description: `${updatedOrder.orderNumber}${payment ? ' · ' + payment.provider : ''}${balance}`,
        })
      }
      setPendingRefundOrder(null)
      setRefundReason('')
      setRefundMode('full')
      setRefundAmount('')
    } catch (error) {
      toast.error('Could not refund payment', {
        description: error instanceof Error ? error.message : 'Refund failed',
      })
    } finally {
      setRefundingOrderId(null)
    }
  }

  const approveRefundRequest = async (refundRequest: AdminRefundRequest) => {
    setReviewingRefundRequestId(refundRequest.id)

    try {
      const updated = await approveAdminRefundRequest(refundRequest.id, {
        note: refundApprovalNote.trim() || undefined,
        // One or the other, never both: the server refuses two answers to "how much".
        amountCents: refundApprovalMode === 'partial'
          ? (parseRefundAmountCents(refundApprovalAmount) ?? undefined)
          : undefined,
        items: refundApprovalMode === 'items'
          ? refundRequest.items.map((item) => ({
            orderItemId: item.orderItemId,
            orderItemOptionId: item.orderItemOptionId,
            amountCents: parseRefundAmountCents(refundApprovalItemAmounts[approvalKey(item)] ?? '') ?? 0,
          }))
          : undefined,
      })
      refresh()
      // The bell counts what is still waiting. Without this it keeps saying so for up to a minute
      // after the thing was dealt with, which is how a badge stops being believed.
      publishOperationalStatusInvalidated(refundRequest.restaurantId ?? undefined)
      toast.success(updated?.status === 'Processing' ? 'Refund awaiting confirmation' : 'Refund request approved', {
        description: `${refundRequest.orderNumber} has been sent to ${refundRequest.provider ?? 'Stripe'} for refund.`,
      })
      setApprovingRefundRequest(null)
      setRefundApprovalNote('')
      setRefundApprovalMode('full')
      setRefundApprovalAmount('')
      setRefundApprovalConfirmation('')
    } catch (error) {
      toast.error('Could not approve refund request', {
        description: error instanceof Error ? error.message : 'Refund approval failed.',
      })
    } finally {
      setReviewingRefundRequestId(null)
    }
  }

  const rejectRefundRequest = async () => {
    if (!rejectingRefundRequest) {
      return
    }

    setReviewingRefundRequestId(rejectingRefundRequest.id)

    try {
      await rejectAdminRefundRequest(rejectingRefundRequest.id, {
        note: refundRequestRejectNote.trim(),
      })
      refresh()
      publishOperationalStatusInvalidated(rejectingRefundRequest.restaurantId ?? undefined)
      toast.success('Refund request rejected', {
        description: `${rejectingRefundRequest.orderNumber} now shows the rejection reason to the customer.`,
      })
      setRejectingRefundRequest(null)
      setRefundRequestRejectNote('')
    } catch (error) {
      toast.error('Could not reject refund request', {
        description: error instanceof Error ? error.message : 'Refund rejection failed.',
      })
    } finally {
      setReviewingRefundRequestId(null)
    }
  }

  const transactionBusy = charging || submittingOrderId !== null || refundingOrderId !== null ||
    syncingPaymentId !== null || resendingReceiptPaymentId !== null || reviewingRefundRequestId !== null

  const renderPaymentAction = (order: AdminOrder) => {
    const payable = isOrderPayable(order)
    const refundable = canRefundOrder(order)
    const submitting = submittingOrderId === order.id

    if (payable) {
      return (
        <Button
          type="button"
          size="sm"
          aria-label={`Checkout for ${order.orderNumber}`}
          onClick={(event) => {
            event.stopPropagation()
            origin.current = event.currentTarget
            void handleCheckout(order)
          }}
          disabled={disabled || transactionBusy}
        >
          <ExternalLink size={16} />
          {submitting ? 'Opening' : 'Checkout'}
        </Button>
      )
    }

    if (refundable) {
      return (
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`Refund ${order.orderNumber}`}
          onClick={(event) => {
            event.stopPropagation()
            origin.current = event.currentTarget
            setRefundReason('')
            setRefundMode('full')
            setRefundAmount('')
            setPendingRefundOrder(order)
          }}
          disabled={disabled || transactionBusy}
        >
          <Undo2 size={16} />
          {refundingOrderId === order.id ? 'Refunding' : 'Refund'}
        </Button>
      )
    }

    return (
      <span className="ledger-action-note">
        {order.latestPayment?.hasPendingRefund
          ? 'Refund pending'
          : order.paymentStatus === 'Paid'
            ? 'Paid'
            : order.paymentMethod === 'PayAtCounter' && order.paymentStatus === 'Unpaid'
              ? 'Counter only'
              : 'Not payable'}
      </span>
    )
  }

  const renderRefundRequestActions = (refundRequest: AdminRefundRequest) => {
    const isPendingRequest = refundRequest.status === 'Pending'
    const isReviewing = reviewingRefundRequestId === refundRequest.id

    if (!isPendingRequest) {
      return <span className="ledger-action-note">{refundRequest.status === 'Processing' ? 'In progress' : refundRequest.status === 'Cancelled' ? 'Closed' : 'Reviewed'}</span>
    }

    return (
      <div className="ledger-review-actions">
        <Button
          type="button"
          size="sm"
          aria-label={`Approve refund for ${refundRequest.orderNumber}`}
          onClick={(event) => {
            origin.current = event.currentTarget
            setRefundApprovalNote('')
            setRefundApprovalItemAmounts({})
            setRefundApprovalMode(refundRequest.requestedAmountCents > refundRequest.refundableAmountCents ? 'partial' : 'full')
            setRefundApprovalAmount((Math.min(refundRequest.requestedAmountCents, refundRequest.refundableAmountCents) / 100).toFixed(2))
            setRefundApprovalConfirmation('')
            setApprovingRefundRequest(refundRequest)
          }}
          disabled={disabled || transactionBusy}
        >
          {isReviewing ? <RefreshCw className="animate-spin" /> : <CheckCircle2 />}
          Approve
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          aria-label={`Reject refund for ${refundRequest.orderNumber}`}
          onClick={(event) => {
            origin.current = event.currentTarget
            setRefundRequestRejectNote('')
            setRejectingRefundRequest(refundRequest)
          }}
          disabled={disabled || transactionBusy}
        >
          <X size={16} />
          Reject
        </Button>
      </div>
    )
  }

  const dialogs = (
    <>
      <Dialog open={!!checkout} onOpenChange={next => { if (!next && !charging) setCheckout(null) }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto" onCloseAutoFocus={restoreFocus} showCloseButton={!charging}>
          <DialogHeader>
            <DialogTitle>Customer checkout</DialogTitle>
            <DialogDescription>Ask the customer to enter their own payment details.</DialogDescription>
          </DialogHeader>
          {checkout && <EmbeddedCheckout session={checkout} onBusyChange={setCharging}
            onSquareToken={async (squareToken, form) => {
              try {
                const result = await createOrderCheckoutSession({
                  orderId: checkout.orderId,
                  checkout: { embedded: true, squareToken, amountCents: form.amountCents, locationId: form.locationId },
                })
                if (result.mode === 'complete') toast.success(result.message)
                else toast.info(result.message)
              } catch (error) {
                toast.error('Check the payment before retrying', {
                  description: error instanceof Error ? error.message : 'Re-sync the order to confirm the outcome.',
                })
              } finally {
                setCheckout(null)
                refresh()
              }
            }} />}
        </DialogContent>
      </Dialog>
      <ApproveRefundRequestDialog
        onCloseAutoFocus={restoreFocus}
        request={approvingRefundRequest}
        environmentMode={processorMode(paymentEnvironment, approvingRefundRequest?.provider)}
        note={refundApprovalNote}
        mode={refundApprovalMode}
        amount={refundApprovalAmount}
        itemAmounts={refundApprovalItemAmounts}
        confirmation={refundApprovalConfirmation}
        submitting={reviewingRefundRequestId !== null}
        onNoteChange={setRefundApprovalNote}
        onModeChange={(nextMode) => {
          // Opening the per-item view starts from what the customer asked for, so the common
          // "everything except this one" is a single edit rather than several.
          if (nextMode === 'items' && approvingRefundRequest && !Object.keys(refundApprovalItemAmounts).length) {
            setRefundApprovalItemAmounts(prefillPerItemApproval(approvingRefundRequest.items))
          }
          setRefundApprovalMode(nextMode)
        }}
        onAmountChange={setRefundApprovalAmount}
        onItemAmountChange={(key, value) => {
          setRefundApprovalItemAmounts((current) => ({ ...current, [key]: value }))
        }}
        onConfirmationChange={setRefundApprovalConfirmation}
        onOpenChange={(open) => {
          if (!open && reviewingRefundRequestId === null) {
            setApprovingRefundRequest(null)
            setRefundApprovalNote('')
            setRefundApprovalMode('full')
            setRefundApprovalAmount('')
            setRefundApprovalItemAmounts({})
            setRefundApprovalConfirmation('')
          }
        }}
        onConfirm={() => {
          if (approvingRefundRequest) {
            void approveRefundRequest(approvingRefundRequest)
          }
        }}
      />

      <Dialog
        open={rejectingRefundRequest !== null}
        onOpenChange={(open) => {
          if (!open && reviewingRefundRequestId === null) {
            setRejectingRefundRequest(null)
            setRefundRequestRejectNote('')
          }
        }}
      >
        <DialogContent className="order-decision" showCloseButton={reviewingRefundRequestId === null} onCloseAutoFocus={restoreFocus}>
          <DialogHeader>
            <DialogTitle><CircleX />Reject refund request</DialogTitle>
            <DialogDescription>
              {rejectingRefundRequest
                ? `${rejectingRefundRequest.orderNumber} · The customer will receive your explanation.`
                : 'Explain why this refund request cannot be approved.'}
            </DialogDescription>
          </DialogHeader>
          <div className="order-decision-field">
            <label htmlFor="rejection-note">Reason shown to the customer</label>
            <Textarea
              id="rejection-note"
              disabled={reviewingRefundRequestId !== null}
              value={refundRequestRejectNote}
              onChange={(event) => setRefundRequestRejectNote(event.target.value)}
              placeholder="Explain the decision…"
              rows={4}
              maxLength={1000}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setRejectingRefundRequest(null)
                setRefundRequestRejectNote('')
              }}
              disabled={reviewingRefundRequestId !== null}
            >
              Keep pending
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void rejectRefundRequest()}
              disabled={reviewingRefundRequestId !== null || refundRequestRejectNote.trim() === ''}
            >
              {reviewingRefundRequestId !== null ? <RefreshCw className="animate-spin" /> : <X />}
              Reject request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <OrderRefundDialog
        onCloseAutoFocus={restoreFocus}
        order={pendingRefundOrder}
        environmentMode={processorMode(paymentEnvironment, pendingRefundOrder?.latestPayment?.provider)}
        reason={refundReason}
        mode={refundMode}
        amount={refundAmount}
        submitting={refundingOrderId !== null}
        onReasonChange={setRefundReason}
        onModeChange={setRefundMode}
        onAmountChange={setRefundAmount}
        onOpenChange={(open) => {
          if (!open && refundingOrderId === null) {
            setPendingRefundOrder(null)
            setRefundReason('')
            setRefundMode('full')
            setRefundAmount('')
          }
        }}
        onConfirm={(payload) => void submitRefund(payload)}
      />

      <ContributionRefundDialog
        onCloseAutoFocus={restoreFocus}
        target={pendingContributionRefund}
        environmentMode={processorMode(paymentEnvironment, pendingContributionRefund?.contribution.provider)}
        submitting={refundingOrderId !== null}
        onClose={() => setPendingContributionRefund(null)}
        onConfirm={async (payload: ContributionRefundSubmission) => {
          if (!pendingContributionRefund || contributionRefundInFlightRef.current) return
          contributionRefundInFlightRef.current = true
          const { order } = pendingContributionRefund
          setRefundingOrderId(order.id)
          try {
            if (payload.isOnline) {
              const result = await refundAdminPayment(
                payload.paymentId,
                { amountCents: payload.amountCents, reason: payload.reason || undefined },
                payload.idempotencyKey,
              )
              clearContributionRefundKey(payload.paymentId, payload.amountCents, payload.reason)
              if (result.status === 'Pending') {
                toast.info('Refund awaiting confirmation', {
                  description: `${order.orderNumber} · ${formatMoney(result.amountCents / 100, order.currency)}`,
                })
              } else {
                toast.success('Refund created', {
                  description: `${order.orderNumber} · ${formatMoney(result.amountCents / 100, order.currency)}`,
                })
              }
            } else {
              await refundCounterPayment(
                payload.paymentId,
                { reason: payload.reason, amountCents: payload.amountCents },
                { restaurantId: order.restaurantId ?? undefined },
              )
              toast.success('Offline refund recorded', {
                description: `${order.orderNumber} · ${formatMoney(payload.amountCents / 100, order.currency)}`,
              })
            }
            publishOperationalStatusInvalidated('payments-contribution-refund')
            setPendingContributionRefund(null)
            refresh()
          } catch (error) {
            if (payload.isOnline && error instanceof ApiError && error.status >= 400 && error.status < 500) {
              clearContributionRefundKey(payload.paymentId, payload.amountCents, payload.reason)
            }
            if (!payload.isOnline && !(error instanceof ApiError && error.status >= 400 && error.status < 500)) {
              setPendingContributionRefund(null)
              toast.error('Offline refund outcome could not be confirmed', {
                description: 'Payments refreshed — check this contribution balance before retrying.',
              })
              refresh()
            } else {
              toast.error(payload.isOnline ? 'Could not refund payment' : 'Could not record offline refund', {
                description: error instanceof Error ? error.message : 'Refund failed.',
              })
            }
          } finally {
            contributionRefundInFlightRef.current = false
            setRefundingOrderId(null)
          }
        }}
      />
    </>
  )

  const openContributionRefund = (
    order: AdminOrder,
    contribution: AdminOrderPaymentContribution,
    trigger?: HTMLButtonElement | null,
  ) => {
    origin.current = trigger ?? null
    setPendingContributionRefund({ order, contribution })
  }

  return {
    renderPaymentAction, renderRefundRequestActions, dialogs,
    dialogOpen: !!(checkout || pendingRefundOrder || pendingContributionRefund || approvingRefundRequest || rejectingRefundRequest),
    syncingPaymentId, resendingReceiptPaymentId, syncPayment, resendReceipt, transactionBusy, openContributionRefund,
  }
}

export type PaymentActions = ReturnType<typeof usePaymentActions>
