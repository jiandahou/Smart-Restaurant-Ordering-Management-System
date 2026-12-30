import { useState } from 'react'
import { ChevronDown, CircleAlert, FileText, ReceiptText, Undo2 } from 'lucide-react'
import type { AdminRefund, AdminRefundRequest } from '@/api/auth'
import { ProviderIdentifier } from '@/components/orders/ProviderIdentifier'
import { refundedItemLabel } from '@/components/orders/refundedItemLabel'
import { refundRequestSummary } from '@/components/orders/refundRequestSummary'
import { formatMoney } from '@/lib/formatMoney'
import type { PaymentActions } from './usePaymentActions'

type Entry = AdminRefund | AdminRefundRequest
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function RefundDetails({ entry }: { entry: Entry }) {
  const request = 'requestedAmountCents' in entry
  const money = (cents: number) => formatMoney(cents / 100, entry.currency)
  const reviewed = request ? entry.reviewedAt : entry.refundedAt || entry.failedAt

  return (
    <div className="ledger-refund-detail admin-order-detail" id={`refund-${entry.id}`}>
      <section className="orders-panel">
        <h3><ReceiptText aria-hidden="true" />{request ? 'Request breakdown' : 'Refund breakdown'}</h3>
        <dl>
          {entry.items.map((line, index) => (
            <div key={`${line.orderItemId}-${index}`}>
              <dt>{line.quantity} × {refundedItemLabel(line)}</dt>
              <dd>{money(line.amountCents)}</dd>
            </div>
          ))}
          {!request && entry.unattributedAmountCents > 0 && (
            <div><dt>General refund</dt><dd>{money(entry.unattributedAmountCents)}</dd></div>
          )}
          {!request && entry.platformFeeRefundedCents != null && (
            <div><dt>Platform fee returned</dt><dd>{money(entry.platformFeeRefundedCents)}</dd></div>
          )}
          {!request && entry.processingFeeAdjustmentCents != null && (
            <div><dt>{entry.provider ?? 'Provider'} fee adjustment</dt><dd>{money(entry.processingFeeAdjustmentCents)}</dd></div>
          )}
          {request && <>
            <div><dt>Original payment</dt><dd>{money(entry.originalPaymentAmountCents)}</dd></div>
            <div><dt>Already refunded</dt><dd>{money(entry.alreadyRefundedAmountCents)}</dd></div>
            <div><dt>Refundable balance</dt><dd>{money(entry.refundableAmountCents)}</dd></div>
          </>}
        </dl>
        <p className="orders-receipt-total">
          {request ? 'Requested' : 'Refund amount'}
          <strong>{money(request ? entry.requestedAmountCents : entry.amountCents)}</strong>
        </p>
      </section>
      <section className="orders-panel">
        <h3><FileText aria-hidden="true" />Transaction details</h3>
        <dl>
          {entry.customerEmail && <div><dt>Customer email</dt><dd>{entry.customerEmail}</dd></div>}
          <div><dt>Created</dt><dd>{timestamp.format(new Date(entry.createdAt))}</dd></div>
          {reviewed && <div><dt>{request ? 'Reviewed' : 'Processed'}</dt><dd>{timestamp.format(new Date(reviewed))}</dd></div>}
          {entry.updatedAt && entry.updatedAt !== reviewed && <div><dt>Updated</dt><dd>{timestamp.format(new Date(entry.updatedAt))}</dd></div>}
          {request && <div><dt>Request ID</dt><dd><ProviderIdentifier value={entry.id} fallback="Unavailable" label="refund request id" /></dd></div>}
          <div><dt>Refund ID</dt><dd>
            <ProviderIdentifier value={request ? entry.paymentRefundId : entry.providerRefundId || entry.id} fallback="No refund yet" label="refund id" />
          </dd></div>
          <div><dt>{entry.provider ?? 'Stripe'} payment</dt><dd>
            <ProviderIdentifier value={entry.providerPaymentIntentId} fallback="No payment reference" label="payment reference" />
          </dd></div>
          {entry.restaurantId && <div><dt>Restaurant ID</dt><dd>
            <ProviderIdentifier value={entry.restaurantId} fallback="Unavailable" label="restaurant id" />
          </dd></div>}
        </dl>
      </section>
    </div>
  )
}

export function RefundList({ entries, actions }: {
  entries: Entry[]
  actions: PaymentActions
}) {
  const [expandedId, setExpandedId] = useState<string>()
  return (
    <div className="ledger-refunds">
      {entries.map((entry) => {
        const request = 'requestedAmountCents' in entry
        const expanded = expandedId === entry.id
        const amount = request ? entry.requestedAmountCents : entry.amountCents
        const date = (request ? entry.reviewedAt : entry.refundedAt || entry.failedAt) || entry.updatedAt || entry.createdAt
        const itemSummary = refundRequestSummary(entry.items)
        const label = request ? 'refund request' : 'refund'
        return (
          <article className="ledger-refund" key={entry.id} data-expanded={expanded} aria-label={entry.orderNumber}>
            <div className="ledger-refund-row" data-request={request}>
              <div className="ledger-reference">
                <h2>
                  <button
                    type="button" className="ledger-refund-toggle"
                    aria-expanded={expanded} aria-controls={expanded ? `refund-${entry.id}` : undefined}
                    aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label} for ${entry.orderNumber}`}
                    onClick={() => setExpandedId(expanded ? undefined : entry.id)}
                  >
                    <Undo2 aria-hidden="true" />{entry.orderNumber || 'Unknown order'}<ChevronDown aria-hidden="true" />
                  </button>
                </h2>
                <span>{entry.restaurantName || 'Unknown restaurant'}</span>
                <span>{entry.customerName || entry.customerEmail || 'Guest'}</span>
              </div>
              <div className="ledger-reason">
                {itemSummary && <strong>{itemSummary}</strong>}
                <p>{entry.reason || (request ? 'No customer reason' : 'No reason recorded')}</p>
                {request && entry.adminNote && <p className="ledger-note">Admin note · {entry.adminNote}</p>}
                {!request && entry.failureReason && (
                  <p className="ledger-warning"><CircleAlert aria-hidden="true" />{entry.failureReason}</p>
                )}
              </div>
              <div className="ledger-refund-state">
                <span className="ledger-badge" data-status={entry.status}>{entry.status}</span>
                <time dateTime={date}>{timestamp.format(new Date(date))}</time>
              </div>
              <div className="ledger-refund-amount">
                <span>{request ? 'Requested' : 'Refund amount'}</span>
                <strong className="ledger-amount">{formatMoney(amount / 100, entry.currency)}</strong>
              </div>
              {request && <div className="ledger-action">{actions.renderRefundRequestActions(entry)}</div>}
            </div>
            {expanded && <RefundDetails entry={entry} />}
          </article>
        )
      })}
    </div>
  )
}
