import {
  AlertCircle, ArrowUpRight, Banknote, CalendarClock, CheckCheck, ChevronRight, LayoutList, MessageSquareText,
  Printer, ShieldAlert, ShoppingBag, Utensils, WalletCards,
} from 'lucide-react'
import bell from '@/assets/service-bell.svg'
import type { AdminOrder } from '@/api/auth'
import { OrderStatusBadge } from '@/components/orders/OrderStatusBadge'
import { PaymentStatusBadge } from '@/components/orders/PaymentStatusBadge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { adminOrderTypeLabels } from '@/lib/adminOrderManagement'
import { counterReversalLabel, getCounterReversalActions } from '@/lib/counterReversalActions'
import { formatMoney } from '@/lib/formatMoney'
import {
  getFrontCounterActionLabel, getFrontCounterAmountDue, getFrontCounterBlockReason,
  getFrontCounterOrderAction, type FrontCounterQueue,
} from '@/lib/frontCounterManagement'
import { queueLabels, typeFilterOptions } from '@/lib/frontCounterPickup'
import { remainingItemCount } from '@/lib/refundedItemDisplay'
import { formatServiceCode, hasServiceCode } from '@/lib/serviceCode'
import { canStaffProcessOrder, hasSafetyNote } from '@/lib/staffOrderManagement'
import { TicketItems } from './ServiceTicket'
import type { CounterData } from './useCounterData'
import type { CounterRegister } from './useCounterRegister'

const shortLabels = { ready: 'Ready', paymentDue: 'Due', paymentIssue: 'Issues', carried: 'Carried', all: 'All' }
const typeIcons = { all: LayoutList, takeaway: ShoppingBag, dineIn: Utensils }
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function amountOwed(orders: AdminOrder[]) {
  const amounts = new Map<string, number>()
  for (const order of orders) {
    const due = getFrontCounterAmountDue(order)
    if (due > 0) amounts.set(order.currency, (amounts.get(order.currency) ?? 0) + due)
  }
  return Array.from(amounts, ([currency, value]) => formatMoney(value, currency)).join(' + ')
}

export function PickupFilters({ data }: { data: CounterData }) {
  const { type, change, counts, queue, orders, list } = data
  return (
    <>
      <div className="counter-segments" role="group" aria-label="Filter by order type">
        {typeFilterOptions.map(({ value, label }) => {
          const Icon = typeIcons[value]
          const items = value === 'all' ? orders : orders.filter((order) => (order.orderType === 'DineIn') === (value === 'dineIn'))
          const due = amountOwed(items)
          return (
            <button type="button" key={value} aria-pressed={type === value}
              onClick={() => change({ type: value === 'all' ? '' : value, order: '' })}>
              <span><Icon aria-hidden="true" />{label} <b>{list.data ? items.length : '–'}</b></span>
              <small>{!list.data ? '–' : due ? `${due} due` : 'Nothing due'}</small>
            </button>
          )
        })}
      </div>
      <Tabs value={queue} onValueChange={(next) => change({ queue: next, order: '' })}>
        <TabsList aria-label="Pickup queue filters" className="counter-filters">
          {(Object.keys(queueLabels) as FrontCounterQueue[]).map((key) => (
            <TabsTrigger value={key} key={key} id={`pickup-${key}`} aria-controls="pickup-list"
              aria-label={`${queueLabels[key]} ${list.data ? counts[key] : ''}`} data-queue={key}>
              <span>{queueLabels[key]}</span><span>{shortLabels[key]}</span>
              <strong>{list.data ? counts[key] : '–'}</strong>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </>
  )
}

function PickupRow({ order, selected, onSelect }: { order: AdminOrder; selected: boolean; onSelect: () => void }) {
  const safety = hasSafetyNote(order)
  const note = order.customerNote || order.items.some((item) => item.note)
  const due = getFrontCounterAmountDue(order)
  const count = remainingItemCount(order)
  const code = formatServiceCode(order)
  const type = order.tableNumber ? `Table ${order.tableNumber}` : adminOrderTypeLabels[order.orderType]
  const Icon = order.orderType === 'Scheduled' ? CalendarClock : order.orderType === 'DineIn' ? Utensils : ShoppingBag
  return (
    <button type="button" className="pickup-row" aria-pressed={selected} aria-controls="counter-detail"
      onClick={onSelect} data-code={hasServiceCode(order)} data-due={due > 0}>
      <span className="pickup-code"><strong>{code}</strong><span><Icon aria-hidden="true" />{type}</span></span>
      <span className="pickup-customer">
        <strong>{order.customerName?.trim() || 'Guest'}</strong>
        <span>{count} {count === 1 ? 'item' : 'items'} · <time dateTime={order.createdAt}>{clock.format(new Date(order.createdAt))}</time></span>
        {order.scheduledTime && <b>Due {date.format(new Date(order.scheduledTime))}</b>}
      </span>
      <span className="pickup-status">
        <OrderStatusBadge status={order.status} paymentStatus={order.paymentStatus} canProcess={canStaffProcessOrder(order)} />
        {safety ? <span className="pickup-warning"><ShieldAlert aria-hidden="true" />Safety note</span>
          : note && <span><MessageSquareText aria-hidden="true" />Note</span>}
      </span>
      <span className="pickup-balance">
        <strong>{formatMoney(due > 0 ? due : order.totalAmount, order.currency)}</strong>
        {order.paymentStatus === 'PartiallyPaid' && due > 0 && order.paymentSummary ? (
          <b>{formatMoney(order.paymentSummary.paidCents / 100, order.currency)} paid of {formatMoney(order.paymentSummary.totalCents / 100, order.currency)}</b>
        ) : due > 0 ? <b>Payment due</b> : <PaymentStatusBadge status={order.paymentStatus} />}
      </span>
      <ChevronRight className="pickup-arrow" aria-hidden="true" />
    </button>
  )
}

export function PickupList({ data, onSelect }: { data: CounterData; onSelect: (id: string) => void }) {
  return (
    <div role="tabpanel" tabIndex={0} id="pickup-list" aria-labelledby={`pickup-${data.queue}`} className="pickup-list">
      {data.groups.map((group) => (
        <section className="pickup-day" key={group.key} data-day={group.kind}>
          <h2>{group.heading}
            {group.dayLabel && group.dayLabel !== group.heading && <span>{group.dayLabel}</span>}
            <small>{group.orders.length} {group.orders.length === 1 ? 'order' : 'orders'}</small>
          </h2>
          {group.orders.map((order) => (
            <PickupRow key={order.id} order={order} selected={data.selectedOrder?.id === order.id} onSelect={() => onSelect(order.id)} />
          ))}
        </section>
      ))}
      {!data.groups.length && (
        <div className="service-empty">
          <img src={bell} alt="" />
          <h2>{data.search.query ? 'No matching orders' : data.queue === 'ready' ? 'No pickups ready' : 'No orders in this queue'}</h2>
          {data.search.query
            ? <Button variant="secondary" onClick={() => data.search.setSearch('')}>Clear search</Button>
            : (data.type !== 'all' || data.queue !== 'all') && data.orders.length > 0 &&
              <Button variant="secondary" onClick={() => data.change({ type: '', queue: 'all', order: '' })}>Show all active orders</Button>}
        </div>
      )}
    </div>
  )
}

export function CounterOrderBill({ order, till, disabled, openTable }: {
  order: AdminOrder
  till: CounterRegister
  disabled: boolean
  openTable: (table: string) => void
}) {
  const action = getFrontCounterOrderAction(order)
  const due = getFrontCounterAmountDue(order)
  const reason = getFrontCounterBlockReason(order)
  const reversals = getCounterReversalActions(order)
  const Icon = due > 0 ? Banknote : action === 'complete' ? CheckCheck : WalletCards
  const tableId = order.tableId
  return (
    <article aria-label={`Bill for ${formatServiceCode(order)}`} className="counter-bill">
      <header className="counter-display">
        <div>
          <span>{order.tableNumber ? `Table ${order.tableNumber}` : adminOrderTypeLabels[order.orderType]}</span>
          <h2 data-fallback={!hasServiceCode(order)}>{formatServiceCode(order)}</h2>
        </div>
        <div>
          <span>{due > 0 ? 'Amount due' : 'Order total'}</span>
          <strong>{formatMoney(due > 0 ? due : order.totalAmount, order.currency)}</strong>
          {order.paymentStatus === 'PartiallyPaid' && due > 0 && order.paymentSummary && (
            <small>
              {formatMoney(order.paymentSummary.paidCents / 100, order.currency)} paid of {formatMoney(order.paymentSummary.totalCents / 100, order.currency)}
            </small>
          )}
        </div>
      </header>
      <div className="counter-bill-meta">
        <div>
          <strong>{order.customerName?.trim() || 'Guest'}</strong>
          <span>{hasServiceCode(order) && order.orderNumber}</span>
          <time dateTime={order.createdAt}>{date.format(new Date(order.createdAt))}</time>
        </div>
        <Button size="icon-lg" variant="outline" disabled={disabled} aria-label={`Print receipt for ${formatServiceCode(order)}`}
          onClick={() => void till.printReceipt({ kind: 'order', order, requestedAt: 0 })}><Printer /></Button>
      </div>
      <div className="counter-bill-status">
        <OrderStatusBadge status={order.status} paymentStatus={order.paymentStatus} canProcess={canStaffProcessOrder(order)} />
        <PaymentStatusBadge status={order.paymentStatus} />
        <span>{order.paymentSummary?.isMixedTender ? 'Mixed' : order.paymentMethod === 'Online' ? 'Online' : order.latestPayment?.provider === 'CounterCash' ? 'Cash' : order.latestPayment?.provider === 'CounterCard' ? 'Card' : 'Pay at counter'}</span>
      </div>
      {order.scheduledTime && <time className="ticket-scheduled" dateTime={order.scheduledTime}>
        <CalendarClock aria-hidden="true" />Due {date.format(new Date(order.scheduledTime))}
      </time>}
      <TicketItems order={order} />
      <footer className="counter-bill-actions">
        {reason && <p className="counter-hint" data-danger={order.paymentStatus === 'Refunded'}><AlertCircle aria-hidden="true" />{reason}</p>}
        {action && <Button className="counter-primary" disabled={disabled}
          onClick={(event) => void till.openOrder(order, event.currentTarget)}>
          <Icon />{getFrontCounterActionLabel(order)}
        </Button>}
        {(!!reversals.length || tableId) && (
          <div className="counter-secondary">
            {tableId && <Button variant="secondary" disabled={disabled} onClick={() => openTable(tableId)}>Open table<ArrowUpRight /></Button>}
            {reversals.map((mode) => (
              <Button key={mode} variant="outline" disabled={disabled} onClick={(event) => till.openReversal(order, mode, event.currentTarget)}>
                {counterReversalLabel(mode)}
              </Button>
            ))}
          </div>
        )}
      </footer>
    </article>
  )
}
