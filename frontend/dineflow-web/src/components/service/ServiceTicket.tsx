import type { ReactNode } from 'react'
import { Banknote, CalendarClock, CreditCard, MessageSquareText, ShieldAlert, Store } from 'lucide-react'
import type { AdminOrder } from '@/api/auth'
import dineInArt from '@/assets/order-dine-in.svg'
import takeawayArt from '@/assets/order-takeaway.svg'
import { OrderItemDetails } from '@/components/orders/OrderItemOptionBadges'
import { OrderStatusBadge } from '@/components/orders/OrderStatusBadge'
import { PaymentStatusBadge } from '@/components/orders/PaymentStatusBadge'
import { adminOrderTypeLabels } from '@/lib/adminOrderManagement'
import { formatMoney } from '@/lib/formatMoney'
import { describeRefundedItem, remainingItemCount } from '@/lib/refundedItemDisplay'
import { formatServiceCode, hasServiceCode } from '@/lib/serviceCode'
import { canStaffProcessOrder, isSafetyNoteText } from '@/lib/staffOrderManagement'
import '@/styles/order-options.css'
import '@/styles/service-ticket.css'

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

type TicketProps = { order: AdminOrder; kitchen?: boolean }

export function TicketHeading({
  order, kitchen, restaurant, tools, showDate, context,
}: TicketProps & {
  restaurant?: boolean
  tools: ReactNode
  showDate?: boolean
  context?: ReactNode
}) {
  const count = remainingItemCount(order)
  const service = order.orderType === 'DineIn' && order.tableNumber
    ? `Table ${order.tableNumber}` : adminOrderTypeLabels[order.orderType]
  return (
    <header className="ticket-heading">
      <div className="ticket-id">
        {order.orderType === 'Scheduled'
          ? <CalendarClock className="ticket-art" aria-hidden="true" />
          : <img className="ticket-art" alt="" src={order.orderType === 'DineIn' ? dineInArt : takeawayArt} />}
        <div>
          <h2 id={`ticket-${order.id}`} data-fallback={!hasServiceCode(order)}>{formatServiceCode(order)}</h2>
          <p>{service}{order.customerName && ` · ${order.customerName}`}</p>
        </div>
      </div>
      <div className="ticket-tools">{tools}</div>
      {restaurant && order.restaurantName && <strong className="ticket-venue"><Store />{order.restaurantName}</strong>}
      <div className="ticket-meta">
        <OrderStatusBadge status={order.status} paymentStatus={order.paymentStatus} canProcess={canStaffProcessOrder(order)} />
        {context}
        {kitchen ? <span>{count} {count === 1 ? 'item' : 'items'}</span>
          : hasServiceCode(order) && <span>{order.orderNumber}</span>}
        <time dateTime={order.createdAt}>{(showDate ? date : clock).format(new Date(order.createdAt))}</time>
      </div>
      {order.scheduledTime && (
        <time className="ticket-scheduled" dateTime={order.scheduledTime}>
          <CalendarClock aria-hidden="true" />Due {date.format(new Date(order.scheduledTime))}
        </time>
      )}
    </header>
  )
}

export function TicketNote({ text, item = false }: { text?: string | null; item?: boolean }) {
  if (!text?.trim()) return null
  const safety = isSafetyNoteText(text)
  const Icon = safety ? ShieldAlert : MessageSquareText
  return (
    <div className="ticket-note" data-safety={safety}>
      <Icon aria-hidden="true" />
      <p><strong>{item ? 'Item' : 'Order'} {safety && 'safety '}note</strong> {text}</p>
    </div>
  )
}

/** Keep prep quantities separate from the original line price, including on partially refunded bills. */
export function TicketItems({ order, kitchen }: TicketProps) {
  return (
    <div className="ticket-items">
      <TicketNote text={order.customerNote} />
      {order.items.map((item) => {
        const refund = describeRefundedItem(item)
        return (
          <div key={item.id} className="ticket-item" data-refunded={refund.isFullyRefunded}>
            <div className="ticket-line">
              <span className="ticket-quantity">{refund.remainingQuantity || item.quantity}×</span>
              <strong>{item.itemNameSnapshot?.trim() || 'Unnamed item'}</strong>
              {!kitchen && <span className="ticket-price">{formatMoney(item.totalPrice, order.currency)}</span>}
            </div>
            {refund.refundLabel && <strong className="ticket-refunded">{refund.refundLabel}</strong>}
            <OrderItemDetails
              item={item} options={item.selectedOptions} currency={order.currency}
              showAdjustments={!kitchen} perItem={item.quantity > 1}
            />
            <TicketNote text={item.note} item />
          </div>
        )
      })}
    </div>
  )
}

export function TicketPayment({ order, children }: TicketProps & { children?: ReactNode }) {
  const counter = order.paymentMethod === 'PayAtCounter'
  const Icon = counter ? Banknote : CreditCard
  return (
    <div className="ticket-payment">
      <span><Icon aria-hidden="true" />{counter ? 'Counter' : 'Online'}</span>
      <PaymentStatusBadge status={order.paymentStatus} />
      {children}
    </div>
  )
}
