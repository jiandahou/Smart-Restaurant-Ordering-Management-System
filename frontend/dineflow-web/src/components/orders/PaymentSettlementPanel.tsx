import { AlertTriangle, ExternalLink, Mail, ReceiptText, RefreshCw } from 'lucide-react'
import type { AdminOrderPayment } from '../../api/auth'
import { buildStripeDashboardUrl } from '../../lib/stripeDashboard'
import { Button } from '../ui/button'

function formatAmount(amountCents: number, currencyCode?: string | null) {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: (currencyCode || 'AUD').toUpperCase(),
  }).format(amountCents / 100)
}

function formatTimestamp(value: string | null) {
  if (!value) {
    return null
  }

  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(value))
}

/**
 * Fees and net are amounts on the original charge. A provider can supply them
 * later, even after the payment has been refunded.
 */
export function PaymentSettlementPanel({
  payment,
  fallbackCurrency,
  isLiveMode,
  syncing,
  resendingReceipt,
  onSync,
  onResendReceipt,
}: {
  payment: AdminOrderPayment | null
  fallbackCurrency: string
  isLiveMode: boolean
  syncing: boolean
  resendingReceipt: boolean
  onSync: () => void
  onResendReceipt: () => void
}) {
  if (!payment) {
    return null
  }

  const currency = payment.currency || fallbackCurrency
  const lastWebhook = formatTimestamp(payment.lastProviderEventCreatedAt ?? null)
  const lastSynced = formatTimestamp(payment.lastSyncedAt ?? null)
  // Treat a missing field the same as an unsynced null rather than formatting undefined into NaN.
  const provider = payment.provider
  const square = provider === 'Square'
  const providerFeeCents = (square ? payment.squareFeeAmountCents : payment.stripeFeeAmountCents) ?? null
  const netCents = payment.netAmountCents ?? null
  const platformFeeCents = payment.platformFeeAmountCents ?? 0
  const paymentIntentUrl = square ? null : buildStripeDashboardUrl(payment.providerPaymentIntentId, payment.stripeAccountId, isLiveMode)
  const chargeUrl = square ? null : buildStripeDashboardUrl(payment.providerChargeId, payment.stripeAccountId, isLiveMode)
  const hasSettlement = providerFeeCents !== null || netCents !== null
  const settled = ['Paid', 'PartiallyRefunded', 'Refunded'].includes(payment.status)
  const hasRefunds = payment.refundedAmountCents > 0 || payment.hasPendingRefund
    || payment.status === 'Refunded' || payment.status === 'PartiallyRefunded'
  const isDisputed = Boolean(payment.disputeStatus)
  const evidenceDueBy = formatTimestamp(payment.disputeEvidenceDueBy ?? null)
  const disputeUrl = square ? null : buildStripeDashboardUrl(
    payment.disputeId,
    payment.stripeAccountId,
    isLiveMode,
    'disputes',
  )
  const isStalled = payment.status === 'Pending' || payment.status === 'Failed'
  const canSync = square || Boolean(payment.providerPaymentIntentId || payment.providerCheckoutSessionId)
    && !payment.providerPaymentIntentId?.includes('_demo_')

  return (
    <div className="payment-settlement">
      {isDisputed ? (
        <div className="payment-settlement-alert is-dispute" role="alert">
          <AlertTriangle size={16} />
          <div>
            <strong>
              Disputed with the cardholder's bank
              {payment.disputeAmountCents !== null && payment.disputeAmountCents !== undefined
                ? ` · ${formatAmount(payment.disputeAmountCents, currency)}`
                : null}
            </strong>
            {/* The deadline is the urgent part: miss it and Stripe closes the dispute against
                the restaurant automatically. */}
            {evidenceDueBy ? (
              <strong className="payment-settlement-deadline">
                Respond in {provider} by {evidenceDueBy}
              </strong>
            ) : null}
            <span>
              Status {payment.disputeStatus}
              {payment.disputeReason ? ` · ${payment.disputeReason}` : null}
              {payment.disputedAt ? ` · opened ${formatTimestamp(payment.disputedAt)}` : null}
              {`. Resolve this dispute in ${provider} before issuing a refund.`}
            </span>
            {disputeUrl ? (
              <a href={disputeUrl} target="_blank" rel="noopener noreferrer">
                Open the dispute in Stripe
              </a>
            ) : null}
          </div>
        </div>
      ) : null}

      {isStalled ? (
        <div className="payment-settlement-alert is-stalled" role="status">
          <AlertTriangle size={16} />
          <div>
            <strong>Payment is {payment.status.toLowerCase()}</strong>
            <span>
              If the customer says they paid, re-sync with {provider} before taking another payment.
            </span>
          </div>
        </div>
      ) : null}

      <div className="payment-settlement-grid">
        <span>{settled ? 'Charged' : 'Attempted amount'}</span>
        <strong>{formatAmount(payment.amountCents, currency)}</strong>
        {settled && <>
          <span>Platform fee</span>
          <strong>{formatAmount(-platformFeeCents || 0, currency)}</strong>
          <span>{provider} fee</span>
          <strong>
            {providerFeeCents === null
              ? <em className="payment-settlement-unknown">Not synced</em>
              : formatAmount(-providerFeeCents || 0, currency)}
          </strong>
          <span>{hasRefunds ? 'Net before refunds' : 'Net to restaurant'}</span>
          <strong>
            {netCents === null
              ? <em className="payment-settlement-unknown">Not synced</em>
              : formatAmount(netCents, currency)}
          </strong>
        </>}
      </div>

      {settled && !hasSettlement && canSync ? (
        <p className="payment-settlement-hint">
          Re-sync with {provider} after settlement to update the processing fee.
        </p>
      ) : null}

      <div className="payment-settlement-meta">
        <span>{square ? 'Last provider update' : 'Last webhook'}: {lastWebhook ?? 'none received'}</span>
        <span>Last synced: {lastSynced ?? 'never'}</span>
        <span>Receipt sent to: {payment.receiptEmail || 'no email on file'}</span>
      </div>

      <div className="payment-settlement-actions">
        {paymentIntentUrl ? (
          <Button asChild type="button" variant="outline" size="sm">
            <a href={paymentIntentUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={14} />
              Payment intent
            </a>
          </Button>
        ) : null}
        {chargeUrl ? (
          <Button asChild type="button" variant="outline" size="sm">
            <a href={chargeUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={14} />
              Charge
            </a>
          </Button>
        ) : null}
        {payment.providerReceiptUrl ? (
          <Button asChild type="button" variant="outline" size="sm">
            <a href={payment.providerReceiptUrl} target="_blank" rel="noopener noreferrer">
              <ReceiptText size={14} />
              Receipt
            </a>
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={resendingReceipt || !payment.providerReceiptUrl || !payment.receiptEmail}
          onClick={onResendReceipt}
          title={
            !payment.providerReceiptUrl
              ? 'No receipt yet. Re-sync this payment first.'
              : !payment.receiptEmail
                ? 'No customer email on file for this payment.'
                : undefined
          }
        >
          <Mail size={14} />
          {resendingReceipt ? 'Sending' : 'Resend receipt'}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={syncing || !canSync}
          onClick={onSync}
          title={canSync ? undefined : 'This payment has no provider reference.'}
        >
          <RefreshCw size={14} className={syncing ? 'animate-spin' : undefined} />
          {syncing ? 'Syncing' : `Re-sync from ${provider}`}
        </Button>
      </div>
    </div>
  )
}
