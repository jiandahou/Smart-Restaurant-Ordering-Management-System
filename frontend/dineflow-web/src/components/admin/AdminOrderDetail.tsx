import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, ChevronDown, CreditCard, History, MessageSquareText, ReceiptText, ShieldAlert, Undo2, UserRound } from 'lucide-react'
import { getAdminOrderStatusHistory, type AdminOrder, type AdminOrderItem, type AdminOrderPaymentContribution, type AdminOrderStatusHistory } from '@/api/auth'
import { adminOrderTypeLabels } from '@/lib/adminOrderManagement'
import { formatMoney } from '@/lib/formatMoney'
import { buildReceiptLinePricing } from '@/lib/receipt'
import { describeRefundedItem } from '@/lib/refundedItemDisplay'
import { formatServiceCode, hasServiceCode } from '@/lib/serviceCode'
import { isSafetyNoteText } from '@/lib/staffOrderManagement'
import {
  contributionLabel,
  getContributionPendingRefundCents,
  isOnlineContributionProvider,
} from '../orders/contributionRefundHelpers'
import { OrderItemDetails } from '../orders/OrderItemOptionBadges'
import { PaymentRefundHistory } from '../orders/PaymentRefundHistory'
import { getPaymentStatusLabel, PaymentStatusBadge } from '../orders/PaymentStatusBadge'
import { Button } from '../ui/button'

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const shortTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })

function OrderTime({ value }: { value: string }) {
  return <time dateTime={value}>{dateTime.format(new Date(value))}</time>
}

function OrderNote({ note, label }: { note: string; label: string }) {
  const safety = isSafetyNoteText(note)
  const Icon = safety ? ShieldAlert : MessageSquareText
  return (
    <p className="orders-note" data-safety={safety}>
      <Icon aria-hidden="true" />
      <span><strong>{label} {safety && 'safety '}note</strong> {note}</span>
    </p>
  )
}

function OrderLine({ item, currency }: { item: AdminOrderItem; currency: string }) {
  // A replacement price or an older snapshot may not reconcile to base + extras.
  // In that case show the recorded unit price and the options without adding them again.
  const { baseAmount } = buildReceiptLinePricing({
    quantity: item.quantity,
    basePrice: item.basePriceSnapshot,
    unitPrice: item.unitPrice,
    options: item.selectedOptions,
    currency,
  })
  const price = baseAmount === null ? item.unitPrice : item.basePriceSnapshot
  const refund = describeRefundedItem(item)

  return (
    <li className="orders-line">
      <div className="orders-line-title">
        <strong>{item.itemNameSnapshot || 'Menu item'}</strong>
        <strong>{formatMoney(item.totalPrice, currency)}</strong>
      </div>
      <span>{item.quantity} × {formatMoney(price, currency)}</span>
      {refund.refundLabel && <strong className="orders-line-refund">{refund.refundLabel}</strong>}
      <OrderItemDetails
        item={item} options={item.selectedOptions} currency={currency}
        showAdjustments={baseAmount !== null} perItem={item.quantity > 1}
      />
      {item.note && <OrderNote label="Item" note={item.note} />}
    </li>
  )
}

function OrderHistory({ order }: { order: AdminOrder }) {
  const [history, setHistory] = useState<AdminOrderStatusHistory[]>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [showDetails, setShowDetails] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void getAdminOrderStatusHistory(order.id, { signal })
      .then((events) => { if (!signal.aborted) setHistory(events) })
      .catch(() => { if (!signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [order.id, attempt])

  return (
    <section className="orders-panel orders-history">
      <div className="orders-history-heading">
        <h3><History aria-hidden="true" />Status history</h3>
        {history?.some((event) => event.action || event.changedByUserId) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={showDetails}
            aria-controls={`order-events-${order.id}`}
            aria-label={`Show actions and user IDs for ${order.orderNumber}`}
            onClick={() => setShowDetails((shown) => !shown)}
          >
            Details <ChevronDown aria-hidden="true" />
          </Button>
        )}
      </div>
      {failed ? (
        <div className="orders-error" role="alert">
          Could not load status history.
          <Button type="button" size="sm" variant="outline" onClick={() => {
            setFailed(false)
            setAttempt(attempt + 1)
          }}>Retry</Button>
        </div>
      ) : history ? (
        <ol id={`order-events-${order.id}`}>
          {history.map((entry) => (
            <li key={entry.id}>
              <strong>
                {entry.previousStatus} <ArrowRight aria-label="to" /> {entry.newStatus}
              </strong>
              <OrderTime value={entry.createdAt} />
              {showDetails && (entry.action || entry.changedByUserId) && (
                <div className="orders-event-meta">
                  {entry.action && <span>{entry.action.replace(/([a-z])([A-Z])/g, '$1 $2')}</span>}
                  {entry.changedByUserId && <span>User <code>{entry.changedByUserId}</code></span>}
                </div>
              )}
              {entry.reason && <p>{entry.reason}</p>}
            </li>
          ))}
          <li><strong>Order placed</strong><OrderTime value={order.createdAt} /></li>
        </ol>
      ) : <p role="status">Loading status history…</p>}
    </section>
  )
}

export function PaymentDetail({
  order,
  children,
  onRefundContribution,
  canRefundOnline = true,
  canRefundOffline = true,
  busy = false,
}: {
  order: AdminOrder
  children?: ReactNode
  onRefundContribution?: (contribution: AdminOrderPaymentContribution, trigger?: HTMLButtonElement | null) => void
  canRefundOnline?: boolean
  canRefundOffline?: boolean
  busy?: boolean
}) {
  const payment = order.latestPayment
  const summary = order.paymentSummary
  const contributions = order.payments ?? []
  const showSplitSummary = Boolean(summary && (summary.isSplit || contributions.length > 1 || order.paymentStatus === 'PartiallyPaid'))
  const showContributionsList = contributions.length > 1
    || ((Boolean(summary?.isSplit) || order.paymentStatus === 'PartiallyPaid') && contributions.length > 0)
  const counter = order.paymentMethod === 'PayAtCounter'
  return (
    <section className="orders-panel orders-payment-detail">
      <h3><CreditCard aria-hidden="true" />Payment <PaymentStatusBadge status={order.paymentStatus} /></h3>
      <dl>
        <div><dt>Method</dt><dd>{summary?.isMixedTender ? 'Mixed payment methods' : counter ? 'Pay at counter' : 'Online'}</dd></div>
        <div><dt>Attempts</dt><dd>{order.paymentAttempts}</dd></div>
        {showSplitSummary && summary && (
          <>
            <div><dt>Collected</dt><dd>{formatMoney(summary.paidCents / 100, order.currency)} of {formatMoney(summary.totalCents / 100, order.currency)}</dd></div>
            {summary.remainingCents > 0 && order.status !== 'Cancelled' && order.status !== 'Rejected' && (
              <div><dt>Remaining due</dt><dd>{formatMoney(summary.remainingCents / 100, order.currency)}</dd></div>
            )}
            {summary.reservedCents > 0 && (
              <div><dt>In progress</dt><dd>{formatMoney(summary.reservedCents / 100, order.currency)}</dd></div>
            )}
            <div><dt>Contributions</dt><dd>{summary.paymentCount}</dd></div>
          </>
        )}
        {payment && (
          <>
            {payment.status !== order.paymentStatus && (
              <div><dt>Latest status</dt><dd>{getPaymentStatusLabel(payment.status)}</dd></div>
            )}
            <div><dt>Latest amount</dt><dd>{formatMoney(payment.amountCents / 100, payment.currency || order.currency)}</dd></div>
            <div><dt>Attempt created</dt><dd><OrderTime value={payment.createdAt} /></dd></div>
            {payment.paidAt && <div><dt>Paid at</dt><dd><OrderTime value={payment.paidAt} /></dd></div>}
            {payment.failedAt && <div><dt>Failed at</dt><dd><OrderTime value={payment.failedAt} /></dd></div>}
            {payment.updatedAt && <div><dt>Last updated</dt><dd><OrderTime value={payment.updatedAt} /></dd></div>}
          </>
        )}
      </dl>
      {showContributionsList && (
        <div className="mt-3 space-y-1.5 border-t pt-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Split contributions</p>
          <ul className="space-y-1.5 text-xs">
            {contributions.map((entry) => {
              const isOnline = isOnlineContributionProvider(entry.provider)
              const label = contributionLabel(entry)
              const shortRef = entry.id.slice(0, 6)
              const pendingCents = getContributionPendingRefundCents(entry)
              const allowedByRole = isOnline ? canRefundOnline : canRefundOffline
              const canRefundEntry = Boolean(
                onRefundContribution
                && allowedByRole
                && entry.refundableAmountCents > 0
                && pendingCents === 0
                && entry.status !== 'Pending'
                && entry.status !== 'Failed',
              )
              return (
                <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-2.5 py-2">
                  <div className="min-w-0">
                    <span className="font-medium text-foreground">
                      {label}
                      {entry.splitMode ? ` · ${entry.splitMode}` : ''}
                    </span>
                    <p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                      #{shortRef}
                      {entry.paidAt ? ` · ${shortTime.format(new Date(entry.paidAt))}` : ''}
                      {entry.refundedAmountCents > 0
                        ? ` · Refunded ${formatMoney(entry.refundedAmountCents / 100, order.currency)}`
                        : ''}
                      {entry.refundedAmountCents > 0 && entry.refundableAmountCents > 0
                        ? ` · Left ${formatMoney(entry.refundableAmountCents / 100, order.currency)}`
                        : ''}
                    </p>
                    {pendingCents > 0 && (
                      <p className="mt-0.5 text-[11px] font-medium text-amber-800 tabular-nums">
                        Refund awaiting confirmation ({formatMoney(pendingCents / 100, order.currency)})
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 tabular-nums">
                    <PaymentStatusBadge status={entry.status} />
                    <strong>{formatMoney(entry.amountCents / 100, order.currency)}</strong>
                    {canRefundEntry && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={busy}
                        aria-label={`${isOnline ? 'Refund' : 'Record offline refund for'} ${label} payment #${shortRef} of ${formatMoney(entry.refundableAmountCents / 100, order.currency)}`}
                        onClick={(event) => onRefundContribution?.(entry, event.currentTarget)}
                      >
                        <Undo2 className="size-3" aria-hidden="true" />
                        {isOnline ? 'Refund' : 'Offline refund'}
                      </Button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {children}
      {payment?.failureReason && <p className="orders-payment-failure">{payment.failureReason}</p>}
      {payment && (
        <>
          <h3><Undo2 aria-hidden="true" />Refunds</h3>
          <PaymentRefundHistory
            payment={payment}
            fallbackCurrency={order.currency}
            orderRefundSummary={showSplitSummary && summary ? (() => {
              const onlineRefundableCents = contributions
                .filter((entry) => entry.provider === 'Square' || entry.provider === 'Stripe')
                .reduce((sum, entry) => sum + Math.max(0, entry.refundableAmountCents), 0)
              const counterRefundableCents = contributions
                .filter((entry) => entry.provider !== 'Square' && entry.provider !== 'Stripe')
                .reduce((sum, entry) => sum + Math.max(0, entry.refundableAmountCents), 0)
              const totalRefundableCents = contributions.length > 0
                ? onlineRefundableCents + counterRefundableCents
                : Math.max(0, summary.paidCents - summary.refundedCents)
              return {
                refundedAmountCents: summary.refundedCents,
                refundableAmountCents: totalRefundableCents,
                onlineRefundableCents,
                counterRefundableCents,
              }
            })() : null}
          />
        </>
      )}
    </section>
  )
}

export function OrderReceipt({ order }: { order: AdminOrder }) {
  return (
    <section className="orders-panel orders-receipt">
      <h3><ReceiptText aria-hidden="true" />Items</h3>
      {order.customerNote && <OrderNote label="Order" note={order.customerNote} />}
      <ul>
        {order.items.map((item) => <OrderLine key={item.id} item={item} currency={order.currency} />)}
      </ul>
      <p className="orders-receipt-total">Order total <strong>{formatMoney(order.totalAmount, order.currency)}</strong></p>
    </section>
  )
}

export function OrderCustomer({ order }: { order: AdminOrder }) {
  return (
    <section className="orders-panel orders-customer">
      <h3><UserRound aria-hidden="true" />Customer</h3>
      <p>{order.customerName || (order.customerEmail || order.customerId ? 'Customer' : 'Guest')}</p>
      {(order.customerEmail || order.customerId) && <p>{order.customerEmail || order.customerId}</p>}
      <dl>
        <div><dt>Restaurant</dt><dd>{order.restaurantName || 'Unknown restaurant'}</dd></div>
        <div><dt>Service</dt><dd>{adminOrderTypeLabels[order.orderType]}{order.tableNumber && ` · Table ${order.tableNumber}`}</dd></div>
        {hasServiceCode(order) && <div><dt>Pickup</dt><dd>#{formatServiceCode(order)}</dd></div>}
        {order.scheduledTime && <div><dt>Scheduled for</dt><dd><OrderTime value={order.scheduledTime} /></dd></div>}
      </dl>
    </section>
  )
}

export function AdminOrderDetail({
  order,
  onRefundContribution,
  canRefundOnline = true,
  canRefundOffline = true,
  busy = false,
}: {
  order: AdminOrder
  onRefundContribution?: (contribution: AdminOrderPaymentContribution, trigger?: HTMLButtonElement | null) => void
  canRefundOnline?: boolean
  canRefundOffline?: boolean
  busy?: boolean
}) {
  // With no recorded transaction the payment is just two lines. Keep it below the receipt
  // in the two-column layout, so the customer and timeline can sit together opposite it.
  const payment = (
    <PaymentDetail
      order={order}
      onRefundContribution={onRefundContribution}
      canRefundOnline={canRefundOnline}
      canRefundOffline={canRefundOffline}
      busy={busy}
    />
  )
  const customer = <OrderCustomer order={order} />

  return (
    <div
      className="admin-order-detail"
      role="region"
      aria-label={`Details for ${order.orderNumber}`}
      id={`order-detail-${order.id}`}
      data-has-payment={Boolean(order.latestPayment)}
    >
      <h2 className="sr-only">Order details for {order.orderNumber}</h2>
      <div className="orders-panel-stack">
        <OrderReceipt order={order} />
        {order.latestPayment ? customer : payment}
      </div>
      <div className="orders-panel-stack">
        {order.latestPayment ? payment : customer}
        <OrderHistory key={`${order.id}-${order.status}-${order.updatedAt}`} order={order} />
      </div>
    </div>
  )
}
