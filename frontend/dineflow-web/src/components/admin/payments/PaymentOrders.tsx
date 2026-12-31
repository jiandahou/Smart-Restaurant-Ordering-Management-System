import { useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import type { AdminOrder, PaymentEnvironment } from '@/api/auth'
import { OrderCustomer, OrderReceipt, PaymentDetail } from '@/components/admin/AdminOrderDetail'
import { OrderIdentity } from '@/components/admin/AdminOrderRow'
import { SortButton } from '@/components/admin/AdminOrderToolbar'
import { OrderStatusBadge } from '@/components/orders/OrderStatusBadge'
import { PaymentStatusBadge } from '@/components/orders/PaymentStatusBadge'
import { PaymentSettlementPanel } from '@/components/orders/PaymentSettlementPanel'
import { processorMode } from '@/lib/paymentRefunds'
import { ProviderIdentifier } from '@/components/orders/ProviderIdentifier'
import type { AdminOrderSort, AdminOrderSortKey } from '@/lib/adminOrderManagement'
import { formatMoney } from '@/lib/formatMoney'
import type { PaymentActions } from './usePaymentActions'

const shortDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const shortTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const columns: AdminOrderSortKey[] = [
  'orderNumber', 'restaurantName', 'paymentStatus', 'status', 'createdAt', 'totalAmount',
]

type Props = {
  orders: AdminOrder[]
  environment?: PaymentEnvironment
  actions: PaymentActions
  sort: AdminOrderSort
  onSort: (column: AdminOrderSortKey) => void
  disabled: boolean
}

function TransactionDetails({ order, environment, actions, disabled }: Pick<Props, 'environment' | 'actions' | 'disabled'> & {
  order: AdminOrder
}) {
  const payment = order.latestPayment
  return (
    <div className="ledger-detail admin-order-detail" role="region" id={`order-detail-${order.id}`}
      aria-label={`Payment details for ${order.orderNumber}`}>
      <h2 className="sr-only">Payment details for {order.orderNumber}</h2>
      <div className="orders-panel-stack">
        <OrderReceipt order={order} />
        <OrderCustomer order={order} />
      </div>
      <PaymentDetail
        order={order}
        busy={disabled || actions.transactionBusy}
        onRefundContribution={(contribution, trigger) => actions.openContributionRefund(order, contribution, trigger)}
      >
        {payment && <>
          <dl className="ledger-identifiers">
            {payment.provider === 'Square' ? <div><dt>Provider</dt><dd>Square</dd></div> : (
              <div>
                <dt>Checkout session</dt>
                <dd><ProviderIdentifier value={payment.providerCheckoutSessionId} fallback="No checkout session" label="checkout session id" /></dd>
              </div>
            )}
            <div>
              <dt>{payment.provider === 'Square' ? 'Payment ID' : 'Payment intent'}</dt>
              <dd><ProviderIdentifier value={payment.providerPaymentIntentId} fallback="No payment reference" label="payment reference" /></dd>
            </div>
          </dl>
          <fieldset disabled={disabled || actions.transactionBusy} aria-label="Payment settlement">
            <PaymentSettlementPanel
              payment={payment} fallbackCurrency={order.currency} isLiveMode={processorMode(environment, payment.provider) === 'Live'}
              syncing={actions.syncingPaymentId === payment.id}
              resendingReceipt={actions.resendingReceiptPaymentId === payment.id}
              onSync={() => void actions.syncPayment(order)}
              onResendReceipt={() => void actions.resendReceipt(order)}
            />
          </fieldset>
        </>}
      </PaymentDetail>
    </div>
  )
}

export function PaymentOrders({ orders, actions, environment, sort, onSort, disabled }: Props) {
  const [expandedId, setExpandedId] = useState<string>()
  return (
    <div className="ledger-orders">
      <div className="ledger-columns" role="group" aria-label="Sort payment orders">
        {columns.map((column) => <SortButton key={column} column={column} sort={sort} onSort={onSort} />)}
        <span>Action</span>
      </div>
      {orders.map((order) => {
        const expanded = expandedId === order.id
        const created = new Date(order.createdAt)
        const method = order.paymentSummary?.isMixedTender
          ? 'Mixed'
          : order.paymentMethod === 'PayAtCounter'
            ? 'Pay at counter'
            : order.latestPayment?.provider ?? 'Online'
        const attempts = order.paymentAttempts
        return (
          <article key={order.id} className="ledger-order" data-expanded={expanded} aria-label={order.orderNumber}>
            <div className="ledger-row">
              <OrderIdentity
                order={order} expanded={expanded} payment
                onToggle={() => setExpandedId(expanded ? undefined : order.id)}
              />
              <div className="ledger-venue">
                <strong>{order.restaurantName || 'Unknown restaurant'}</strong>
                <span>{order.customerName || order.customerEmail || 'Guest'}</span>
              </div>
              <div className="ledger-payment">
                <PaymentStatusBadge status={order.paymentStatus} />
                <span>{method}{attempts > 1 && ` · ${attempts} attempts`}</span>
              </div>
              <div className="ledger-progress">
                <OrderStatusBadge status={order.status} paymentStatus={order.paymentStatus} canProcess={order.canProcess} />
                {order.latestPayment?.disputeStatus && <span className="ledger-warning"><ShieldAlert aria-hidden="true" />Dispute</span>}
              </div>
              <time dateTime={order.createdAt} className="ledger-created">
                <span>{shortDate.format(created)}</span> <span>{shortTime.format(created)}</span>
              </time>
              <strong className="ledger-amount">{formatMoney(order.totalAmount, order.currency)}</strong>
              <div className="ledger-action">{actions.renderPaymentAction(order)}</div>
            </div>
            {expanded && <TransactionDetails order={order} actions={actions} environment={environment} disabled={disabled} />}
          </article>
        )
      })}
    </div>
  )
}
