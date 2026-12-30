import type { ReactNode } from 'react'
import { Banknote, BellRing, CalendarClock, Clock3, CreditCard, MessageSquareText, ReceiptText, Timer } from 'lucide-react'
import type { CustomerOrder, CustomerOrderItem } from '@/api/auth'
import dineInArt from '@/assets/order-dine-in.svg'
import takeawayArt from '@/assets/order-takeaway.svg'
import { DishArtwork } from '@/components/ordering/MenuArtwork'
import { formatMoney } from '@/lib/formatMoney'
import { hasOpenPayment, isCurrentOrder, nextOrderStep } from '@/lib/customerOrderGuidance'
import { buildOrderClosureNotice } from '@/lib/orderClosureNotice'
import { buildReceiptLinePricing } from '@/lib/receipt'
import { isAwaitingPayment } from '@/lib/unpaidOrderPrompt'
import { OrderItemDetails } from './OrderItemOptionBadges'
import { OrderProgressStepper } from './OrderProgressStepper'
import { OrderRefundHistory } from './OrderRefundHistory'
import { PaymentStatusBadge } from './PaymentStatusBadge'
import '@/styles/customer-orders.css'

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function OrderHeader({ order, scope }: { order: CustomerOrder; scope: string }) {
  const count = order.orderItems.reduce((total, item) => total + item.quantity, 0)
  const table = order.orderType === 0 && order.tableNumber?.trim()
  const code = isCurrentOrder(order) && (table || order.pickupCode?.trim())
  const codeLabel = table ? 'Table' : order.orderType === 0 ? 'Order' : 'Pickup'
  const venue = order.restaurantName?.trim()

  return (
    <header className="my-order-header">
      <img src={order.orderType === 0 ? dineInArt : takeawayArt} width="68" height="61" alt="" />
      <div className="my-order-heading">
        <p className="my-order-kicker">{table && code ? 'Dine in' : scope} <span>·</span> {count} item{count === 1 ? '' : 's'}</p>
        <h2 id={venue ? undefined : `order-${order.id}`}>{venue || order.orderNumber}</h2>
      </div>
      {code && code !== order.orderNumber && (
        <div className="my-order-code">
          <span>{codeLabel}</span>
          <strong>{code}</strong>
        </div>
      )}
      <div className="my-order-reference">
        {venue && <span id={`order-${order.id}`}><ReceiptText />{order.orderNumber}</span>}
        <time dateTime={order.createdAt}><Clock3 />{dateTime.format(new Date(order.createdAt))}</time>
        {order.scheduledTime && (
          <time dateTime={order.scheduledTime}>
            <CalendarClock />Scheduled for {dateTime.format(new Date(order.scheduledTime))}
          </time>
        )}
      </div>
    </header>
  )
}

function OrderItem({ item, currency }: { item: CustomerOrderItem; currency: string }) {
  // A choice can replace the base price. Only show additions when they reconcile, as on the receipt.
  const { baseAmount } = buildReceiptLinePricing({
    quantity: item.quantity,
    basePrice: item.basePriceSnapshot,
    unitPrice: item.unitPrice,
    options: item.selectedOptions,
    currency,
  })
  const price = baseAmount === null ? item.unitPrice : item.basePriceSnapshot
  const name = item.itemNameSnapshot || 'Menu item'

  return (
    <li className="my-order-item">
      <DishArtwork name={name} url={item.imageUrl} />
      <div className="my-order-item-main">
        <div>
          <h3>{name}</h3>
          <p>{item.quantity} × {formatMoney(price, currency)}</p>
        </div>
        <strong>{formatMoney(item.totalPrice, currency)}</strong>
      </div>
      <OrderItemDetails
        item={item}
        options={item.selectedOptions}
        currency={currency}
        showAdjustments={baseAmount !== null}
        perItem={item.quantity > 1}
      />
      {item.note && (
        <p className="my-order-note">
          <MessageSquareText /><span><strong>Item note</strong> {item.note}</span>
        </p>
      )}
    </li>
  )
}

export function CustomerOrderCard({ order, scope, paymentAction, children }: {
  order: CustomerOrder
  scope: string
  paymentAction?: ReactNode
  children: ReactNode
}) {
  const counter = order.paymentMethod === 'PayAtCounter'
  const closure = buildOrderClosureNotice(order.closureReason)
  const paymentDeadline = isAwaitingPayment(order) && order.unpaidExpiresAt
    ? Date.parse(order.unpaidExpiresAt)
    : NaN
  const step = nextOrderStep(order)
  const needsPayment = hasOpenPayment(order)
  const ready = order.status === 3 && !needsPayment

  return (
    <article className="my-order-card" aria-labelledby={`order-${order.id}`}>
      <OrderHeader order={order} scope={scope} />
      <div className="my-order-tracking">
        {step && (
          <div className="my-order-next" data-ready={ready}>
            <p role="status">{ready && <BellRing aria-hidden="true" />}{step}</p>
            {paymentAction}
          </div>
        )}
        <OrderProgressStepper status={order.status} paymentStatus={order.paymentStatus} paymentMethod={order.paymentMethod} />
        {closure && (
          <div className="my-order-closure">
            <strong>{closure.heading}</strong>
            {(closure.reason || closure.fallback) && <p>{closure.reason || closure.fallback}</p>}
          </div>
        )}
        <div className="my-order-payment">
          <div className="my-order-method">
            {(!needsPayment || order.restaurantOnlinePaymentsEnabled !== false) && (
              <span>{counter ? <Banknote /> : <CreditCard />}{counter ? 'Pay at counter' : 'Online'}</span>
            )}
            <PaymentStatusBadge status={order.paymentStatus} />
          </div>
          <p className="my-order-total"><span>Total</span> <strong>{formatMoney(order.totalAmount, order.currency)}</strong></p>
        </div>
        {Number.isFinite(paymentDeadline) && (
          <p className="my-order-deadline">
            <Timer aria-hidden="true" />
            <span>Payment deadline <time dateTime={new Date(paymentDeadline).toISOString()}>{dateTime.format(paymentDeadline)}</time></span>
          </p>
        )}
        {order.refundBalance?.hasPendingRefund && !order.refundRequests.some(request => request.status === 'Processing') && (
          <p className="my-order-next" role="status">Your refund is processing.</p>
        )}
        <OrderRefundHistory
          requests={order.refundRequests}
          refundedTotalCents={order.refundBalance?.alreadyRefundedAmountCents ?? 0}
          currency={order.currency}
        />
      </div>
      <div className="my-order-body">
        <ul className="my-order-item-list" aria-label="Order items">
          {order.orderItems.map((item) => <OrderItem key={item.id} item={item} currency={order.currency} />)}
        </ul>
        {order.customerNote && (
          <p className="my-order-note">
            <MessageSquareText /><span><strong>Order note</strong> {order.customerNote}</span>
          </p>
        )}
      </div>
      <footer className="my-order-action-bar">{children}</footer>
    </article>
  )
}
