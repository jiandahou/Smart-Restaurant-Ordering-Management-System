import { ArrowUpRight, Banknote, CalendarClock, ClipboardList, CreditCard } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { AdminOrder } from '@/api/auth'
import dineInArt from '@/assets/order-dine-in.svg'
import takeawayArt from '@/assets/order-takeaway.svg'
import { formatMoney } from '@/lib/formatMoney'
import { formatServiceCode, hasServiceCode } from '@/lib/serviceCode'
import { OrderStatusBadge } from '../orders/OrderStatusBadge'
import { PaymentStatusBadge } from '../orders/PaymentStatusBadge'
import { Button } from '../ui/button'
import { Card, CardContent } from '../ui/card'
import { WidgetHeading } from './WidgetHeading'

const orderTime = new Intl.DateTimeFormat(undefined, {
  day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
})

function RecentOrder({ order, isStaff }: { order: AdminOrder; isStaff: boolean }) {
  const dineIn = order.orderType === 'DineIn'
  const service = order.tableNumber ? `Table ${order.tableNumber}` : dineIn ? 'Dine in' : order.orderType
  const detail = isStaff && hasServiceCode(order)
    ? `${dineIn ? 'Dine in' : order.orderType} · #${formatServiceCode(order)}`
    : [order.restaurantName, service].filter(Boolean).join(' · ')
  const createdAt = new Date(order.createdAt)
  const PaymentIcon = order.paymentMethod === 'PayAtCounter' ? Banknote : CreditCard

  return (
    <li className="dashboard-order-row">
      {order.orderType === 'Scheduled'
        ? <CalendarClock className="dashboard-order-art" aria-hidden="true" />
        : <img className="dashboard-order-art" alt="" src={dineIn ? dineInArt : takeawayArt} />}
      <div className="dashboard-order-copy">
        {isStaff ? <strong>{order.orderNumber}</strong> : (
          <Link to={`/admin/orders?q=${encodeURIComponent(order.orderNumber)}`}>
            {order.orderNumber}<ArrowUpRight aria-hidden="true" />
          </Link>
        )}
        <span>{detail}</span>
      </div>
      <div className="dashboard-order-state" data-status={order.status}>
        <OrderStatusBadge status={order.status} paymentStatus={order.paymentStatus} />
        <span>
          <PaymentIcon aria-hidden="true" />
          <span className="sr-only">{order.paymentMethod === 'PayAtCounter' ? 'Pay at counter' : 'Online'}</span>
          <PaymentStatusBadge status={order.paymentStatus} />
        </span>
      </div>
      <div className="dashboard-order-total">
        <strong>{formatMoney(order.totalAmount, order.currency)}</strong>
        {Number.isFinite(createdAt.getTime()) && <time dateTime={order.createdAt}>{orderTime.format(createdAt)}</time>}
      </div>
    </li>
  )
}

export function RecentOrdersWidget({ isStaff, recentOrders, loading, failed }: {
  isStaff: boolean
  recentOrders: AdminOrder[]
  loading: boolean
  failed: boolean
}) {
  return (
    <Card className="dashboard-panel-card" id="dashboard-orders">
      <WidgetHeading icon={ClipboardList} title="Recent orders">
        <div className="dashboard-order-links">
          {!isStaff && (
            <Button variant="ghost" size="sm" asChild>
              <Link to="/admin/payments" aria-label="Open payments"><CreditCard /> Payments</Link>
            </Button>
          )}
          <Button variant="secondary" size="sm" asChild>
            <Link to={isStaff ? '/staff/orders' : '/admin/orders'}>
              {isStaff ? 'Open staff orders' : 'All orders'} <ArrowUpRight />
            </Link>
          </Button>
        </div>
      </WidgetHeading>
      <CardContent aria-busy={loading}>
        {recentOrders.length > 0 ? (
          <ul className="dashboard-order-list">
            {recentOrders.map((order) => <RecentOrder key={order.id} order={order} isStaff={isStaff} />)}
          </ul>
        ) : (
          <p className="dashboard-empty-state">
            {loading ? 'Loading orders…' : failed ? 'Orders could not be loaded.' : 'No orders are visible yet.'}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
