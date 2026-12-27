import { useState } from 'react'
import { AlertCircle, ArrowRight, CalendarClock, CircleCheck, Printer, ReceiptText, Table2 } from 'lucide-react'
import type { AdminOrder, FrontCounterTableDetail, FrontCounterTableSummary } from '@/api/auth'
import { OrderItemDetails } from '@/components/orders/OrderItemOptionBadges'
import { OrderStatusBadge } from '@/components/orders/OrderStatusBadge'
import { PaymentStatusBadge } from '@/components/orders/PaymentStatusBadge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatMoney } from '@/lib/formatMoney'
import { getFrontCounterActionLabel, getFrontCounterOrderAction, getTableSettlementBlockReason } from '@/lib/frontCounterManagement'
import { formatServiceCode } from '@/lib/serviceCode'
import { canStaffProcessOrder, isStaffPaymentHold } from '@/lib/staffOrderManagement'
import { TicketItems, TicketNote } from './ServiceTicket'
import type { CounterData } from './useCounterData'
import type { CounterRegister } from './useCounterRegister'

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })

function FloorTile({ table, selected, onSelect }: {
  table: FrontCounterTableSummary
  selected: boolean
  onSelect: () => void
}) {
  const active = !!table.activeSessionId
  const count = table.activeOrderCount
  const issue = table.activeOrders.some(isStaffPaymentHold)
  const seats = Math.max(1, Math.min(table.capacity, 8))
  const state = !active ? 'idle' : issue ? 'hold' : table.amountDue > 0 ? 'due' : 'open'
  return (
    <button type="button" className="floor-tile" aria-pressed={selected} data-state={state}
      aria-controls="counter-detail" onClick={onSelect}>
      <span className="floor-number">
        <span className="sr-only">Table </span>{table.tableNumber}
        <span aria-hidden="true">{Array.from({ length: seats }, (_, i) => <i key={i} />)}</span>
      </span>
      {active && <span className="sr-only">{table.capacity} seats</span>}
      <span>{active ? `${count} ${count === 1 ? 'order' : 'orders'}` : 'Idle'}</span>
      <strong>{!active ? `${table.capacity} seats` : issue ? 'Payment issue'
        : table.amountDue > 0 ? `${formatMoney(table.amountDue, table.currency)} due` : 'No balance'}</strong>
    </button>
  )
}

export function CounterFloor({ data, onSelect }: { data: CounterData; onSelect: (id: string) => void }) {
  const { tables, floor, change, visibleTables, selected } = data
  const open = tables.filter((t) => t.activeSessionId).length
  const active = tables.reduce((sum, t) => sum + t.activeOrderCount, 0)
  const choices = { all: tables.length, open, idle: tables.length - open }
  return (
    <>
      <div className="floor-filter" role="group" aria-label="Filter tables">
        {(['all', 'open', 'idle'] as const).map((filter) => (
          <button type="button" aria-pressed={floor === filter} key={filter}
            onClick={() => change({ floor: filter === 'all' ? '' : filter, table: '' })}>
            {{ all: 'All', open: 'Open', idle: 'Idle' }[filter]} <b>{choices[filter]}</b>
          </button>
        ))}
        <span>{active} active {active === 1 ? 'order' : 'orders'}</span>
      </div>
      {visibleTables.length ? (
        <div className="floor-grid">
          {visibleTables.map((table) => <FloorTile key={table.tableId} table={table}
            selected={selected?.tableId === table.tableId} onSelect={() => onSelect(table.tableId)} />)}
        </div>
      ) : (
        <div className="service-empty">
          <Table2 aria-hidden="true" /><h2>{tables.length || data.search.query ? 'No matching tables' : 'No tables available'}</h2>
          {data.search.query ? <Button variant="secondary" onClick={() => data.search.setSearch('')}>Clear search</Button>
            : floor !== 'all' && <Button variant="secondary" onClick={() => change({ floor: '', table: '' })}>Show all tables</Button>}
        </div>
      )}
    </>
  )
}

function TableOrder({ order, till, disabled, history }: {
  order: AdminOrder; till: CounterRegister; disabled: boolean; history?: boolean
}) {
  const action = !history && getFrontCounterOrderAction(order)
  return (
    <section className="table-order">
      <header><h3>{formatServiceCode(order)}</h3><strong>{formatMoney(order.totalAmount, order.currency)}</strong></header>
      <p>{order.orderNumber} · {when.format(new Date(order.createdAt))}</p>
      <div className="counter-bill-status">
        <OrderStatusBadge status={order.status} paymentStatus={order.paymentStatus} canProcess={canStaffProcessOrder(order)} />
        <PaymentStatusBadge status={order.paymentStatus} />
      </div>
      {history ? (
        <Button variant="outline" disabled={disabled} onClick={() => void till.printReceipt({ kind: 'order', order, requestedAt: 0 })}>
          <Printer />Print receipt
        </Button>
      ) : (
        <>
          <TicketItems order={order} />
          {action && <Button variant="secondary" disabled={disabled} onClick={(event) => void till.openOrder(order, event.currentTarget)}>
            {getFrontCounterActionLabel(order)}<ArrowRight />
          </Button>}
        </>
      )}
    </section>
  )
}

export function CounterTableBill({ table, till, disabled }: {
  table: FrontCounterTableDetail; till: CounterRegister; disabled: boolean
}) {
  const [view, setView] = useState('bill')
  const active = table.activeOrders.length > 0 || table.mergedItems.length > 0
  const blocked = getTableSettlementBlockReason(table)
  const last = till.last?.kind === 'table' && till.last.table.tableId === table.tableId ? till.last : null
  const history = table.historyOrders[0]
  const target = active ? { kind: 'table' as const, table, requestedAt: 0 }
    : last ?? (history ? { kind: 'order' as const, order: history, requestedAt: 0 } : null)
  return (
    <article className="counter-bill" aria-label={`Table ${table.tableNumber} bill`}>
      <header className="counter-display">
        <div><span>Table</span><h2>{table.tableNumber}</h2></div>
        <div><span>Amount due</span><strong>{formatMoney(table.amountDue, table.currency)}</strong></div>
      </header>
      <div className="counter-bill-meta">
        <div>
          <strong>{table.itemCount} {table.itemCount === 1 ? 'item' : 'items'} · {formatMoney(table.totalAmount, table.currency)} total</strong>
          <span>{table.capacity} seats{table.openedAt && ` · Opened ${when.format(new Date(table.openedAt))}`}</span>
        </div>
        {target && (
          <Button variant="outline" size="icon-lg" disabled={disabled}
            aria-label={target.kind === 'table' ? 'Print table receipt' : 'Print latest table order receipt'}
            onClick={() => void till.printReceipt(target)}><Printer /></Button>
        )}
      </div>
      <Tabs value={view} onValueChange={setView} className="table-bill-tabs">
        <TabsList className="counter-filters" aria-label="Table bill sections">
          <TabsTrigger value="bill">Bill</TabsTrigger>
          <TabsTrigger value="orders">Orders <strong>{table.activeOrders.length}</strong></TabsTrigger>
          <TabsTrigger value="history">History <strong>{table.historyOrders.length}</strong></TabsTrigger>
        </TabsList>
        <TabsContent value="bill" aria-label="Current bill">
          {table.mergedItems.length ? (
            <div className="ticket-items">
              {table.activeOrders.map((order) => <TicketNote key={order.id} text={order.customerNote} />)}
              {table.mergedItems.map((item) => (
                <div key={item.orderItemIds.join('-')} className="ticket-item">
                  <div className="ticket-line">
                    <span className="ticket-quantity">{item.quantity}×</span>
                    <strong>{item.itemName}</strong>
                    <span className="ticket-price">{formatMoney(item.totalPrice, table.currency)}</span>
                  </div>
                  <OrderItemDetails item={item} options={item.selectedOptions} currency={table.currency}
                    showAdjustments perItem={item.quantity > 1} />
                  <TicketNote text={item.note} item />
                </div>
              ))}
            </div>
          ) : <p className="table-clear"><CircleCheck aria-hidden="true" />No active bill for this table.</p>}
        </TabsContent>
        <TabsContent value="orders">
          {table.activeOrders.map((order) => <TableOrder key={order.id} order={order} till={till} disabled={disabled} />)}
          {!table.activeOrders.length && <p className="table-clear">No active orders.</p>}
        </TabsContent>
        <TabsContent value="history">
          {table.historyOrders.map((order) => <TableOrder key={order.id} order={order} till={till} disabled={disabled} history />)}
          {!table.historyOrders.length && <p className="table-clear"><CalendarClock aria-hidden="true" />No recent history.</p>}
        </TabsContent>
      </Tabs>
      {active && view !== 'history' && (
        <footer className="counter-bill-actions">
          {blocked && <p className="counter-hint"><AlertCircle aria-hidden="true" />{blocked}</p>}
          {blocked && view === 'bill' && <Button variant="secondary" onClick={() => setView('orders')}>Check orders<ArrowRight /></Button>}
          <Button className="counter-primary" disabled={disabled || !!blocked} onClick={(event) => till.openBill(table, event.currentTarget)}>
            <ReceiptText />Settle table
          </Button>
        </footer>
      )}
    </article>
  )
}
