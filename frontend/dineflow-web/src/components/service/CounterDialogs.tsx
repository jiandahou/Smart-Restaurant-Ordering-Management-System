import { useLayoutEffect, useRef, type RefObject } from 'react'
import {
  Banknote, CheckCircle2, ClipboardCheck, CreditCard, History, Printer, RotateCcw, Search, Undo2, X,
} from 'lucide-react'
import type { AdminOrder } from '@/api/auth'
import { OrderStatusBadge } from '@/components/orders/OrderStatusBadge'
import { PaymentStatusBadge } from '@/components/orders/PaymentStatusBadge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { counterReversalLabel, getCounterReversalActions } from '@/lib/counterReversalActions'
import { formatMoney } from '@/lib/formatMoney'
import { formatServiceCode } from '@/lib/serviceCode'
import type { CounterRegister } from './useCounterRegister'
import '@/styles/order-decisions.css'
import '@/styles/counter-dialogs.css'

type Props = { till: CounterRegister }
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function RecentPayment({ order, till }: Props & { order: AdminOrder }) {
  const payment = order.latestPayment
  const reversals = getCounterReversalActions(order)
  const cash = payment?.provider === 'CounterCash'
  const Icon = cash ? Banknote : CreditCard
  const tender = cash ? 'Cash' : payment?.provider === 'CounterCard' ? 'Card' : 'Counter'
  return (
    <article className="recent-entry" aria-label={`Payment for ${formatServiceCode(order)}`}>
      <header>
        <Icon aria-hidden="true" />
        <div>
          <strong>{formatServiceCode(order)}</strong>
          <span>{order.orderNumber} · {order.customerName?.trim() || 'Guest'}</span>
        </div>
        <div>
          <strong>{formatMoney(payment ? payment.amountCents / 100 : order.totalAmount, order.currency)}</strong>
          <span>{tender}</span>
        </div>
      </header>
      <div className="recent-state">
        <OrderStatusBadge status={order.status} />
        <PaymentStatusBadge status={order.paymentStatus} />
        {payment?.paidAt && <time dateTime={payment.paidAt}>{date.format(new Date(payment.paidAt))}</time>}
      </div>
      <div className="recent-actions">
        {reversals.length ? reversals.map((mode) => (
          <Button key={mode} variant="outline" disabled={till.recentDisabled || till.busy}
            onClick={(event) => till.openReversal(order, mode, event.currentTarget)}>
            {mode === 'void' ? <RotateCcw /> : <Undo2 />}{counterReversalLabel(mode)}
          </Button>
        )) : <span>Nothing left to reverse.</span>}
      </div>
    </article>
  )
}

function RecentPayments({ till }: Props) {
  const { recent, recentSearch: search } = till
  const response = recent.data
  return (
    <>
      <DialogHeader>
        <DialogTitle><History aria-hidden="true" />Recent counter payments</DialogTitle>
        <DialogDescription>
          {response ? `Last ${response.windowHours} hours · ${response.totalOrders} ${response.totalOrders === 1 ? 'payment' : 'payments'}`
            : 'Includes payments for completed pickups.'}
        </DialogDescription>
      </DialogHeader>
      <div className="service-search">
        <Search aria-hidden="true" />
        <Input aria-label="Search counter payments" placeholder="Order, table, pickup or customer" value={search.search}
          onChange={(event) => search.setSearch(event.target.value)} />
        {search.search && <Button size="icon-sm" variant="ghost" aria-label="Clear payment search" onClick={() => search.setSearch('')}><X /></Button>}
      </div>
      {recent.error && (
        <div role="alert" className="service-notice">
          <span>{recent.error}</span>
          <Button variant="outline" disabled={recent.refreshing} onClick={() => void recent.load()}>Retry</Button>
        </div>
      )}
      <div className="recent-ledger" aria-busy={recent.loading || search.typing}>
        {recent.loading && <p role="status">Loading payments…</p>}
        {response && !response.orders.length && <p role="status">No {search.query && 'matching '}payments in the last {response.windowHours} hours.</p>}
        {response?.orders.map((order) => <RecentPayment key={order.id} order={order} till={till} />)}
        {response && response.totalOrders > response.orders.length && (
          search.limit < 500
            ? <Button variant="secondary" disabled={recent.refreshing} onClick={search.more}>Load 100 more</Button>
            : <p>Showing the latest 500 payments. Search to narrow the list.</p>
        )}
      </div>
    </>
  )
}

function Reversal({ till }: Props) {
  const { reversal, reason, setReason, busy, reversalBlock, problem } = till
  if (!reversal?.order.latestPayment) return null
  const { order, mode } = reversal
  const payment = reversal.order.latestPayment
  const isVoid = mode === 'void'
  const cents = isVoid ? payment.amountCents : payment.refundableAmountCents
  return (
    <>
      <DialogHeader>
        <DialogTitle><Undo2 aria-hidden="true" />{isVoid ? 'Void counter payment' : 'Record offline refund'}</DialogTitle>
        <DialogDescription>{order.orderNumber}</DialogDescription>
      </DialogHeader>
      <div className="counter-amount" data-reversal="true">
        <div><span>{isVoid ? 'Void' : 'Refund'}</span><strong>{formatServiceCode(order)}</strong></div>
        <strong>{formatMoney(cents / 100, order.currency)}</strong>
      </div>
      <p>{isVoid
        ? 'Use this only for a payment taken by mistake. The order will be unpaid and can be charged again.'
        : 'Only record money you have already returned to the customer. This does not move any funds.'}</p>
      <div className="order-decision-field">
        <Label htmlFor="counter-reversal-reason">Reason (required)</Label>
        <Textarea id="counter-reversal-reason" rows={3} maxLength={1000} disabled={busy}
          value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why is this being reversed?" />
        <span className="order-decision-help">The reason will be recorded against your account.</span>
      </div>
      {(reversalBlock || problem) && <p role="alert" className="order-decision-help">{reversalBlock || problem}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={till.close}>Cancel</Button>
        <Button variant="destructive" disabled={busy || !!reversalBlock || !reason.trim()} onClick={() => void till.confirmReversal()}>
          {isVoid ? 'Void payment' : 'Record refund'}
        </Button>
      </DialogFooter>
    </>
  )
}

function CashEntry({ till }: Props) {
  const { amounts, cash, setCash, busy } = till
  if (!amounts) return null
  const { currency, due, notice, change } = amounts
  // Keep a single larger banknote within reach even when two smaller round-ups are closer.
  const next = (unit: number) => (Math.floor(due / unit) + 1) * unit
  const banknote = [20, 50, 100].find((value) => value > due)
  const presets = [next(5), next(10), banknote ?? next(50), next(20), next(50), next(100)]
  const quick = [...new Set(presets)].slice(0, 3).sort((a, b) => a - b)
  return (
    <div className="cash-entry">
      <Label htmlFor="cash-received">Cash received</Label>
      <Input id="cash-received" type="text" inputMode="decimal" value={cash} autoComplete="off" disabled={busy}
        placeholder={due.toFixed(2)} onChange={(event) => setCash(event.target.value)}
        aria-invalid={!!notice} aria-describedby={notice ? 'cash-error' : undefined} />
      <div className="cash-presets">
        <Button variant="secondary" disabled={busy} onClick={() => setCash(due.toFixed(2))}>Exact</Button>
        {quick.map((value) => (
          <Button variant="outline" key={value} disabled={busy} onClick={() => setCash(value.toFixed(2))}>
            {formatMoney(value, currency).replace(/[.,]00$/, '')}
          </Button>
        ))}
      </div>
      {notice && <p role="alert" className="order-decision-help" id="cash-error">{notice}</p>}
      <div className="cash-change" aria-live="polite">
        <span>Change due</span><strong>{change === null ? '—' : formatMoney(change, currency)}</strong>
      </div>
    </div>
  )
}

function Settlement({ till }: Props) {
  const { pending, tender, setTender, blocked, amounts, busy, problem } = till
  if (!pending || !amounts) return null
  const { due, total, currency, received, notice } = amounts
  const order = pending.kind === 'order' ? pending.order : null
  const taken = pending.kind === 'order' && pending.taken
  const title = pending.kind === 'table' ? 'Settle table' : pending.action === 'recordPayment' ? 'Record payment'
    : pending.action === 'complete' ? 'Complete pickup' : 'Take payment & complete'
  const code = pending.kind === 'table' ? `Table ${pending.table.tableNumber}` : formatServiceCode(pending.order)
  return (
    <>
      <DialogHeader>
        <DialogTitle><ClipboardCheck aria-hidden="true" />{title}</DialogTitle>
        <DialogDescription>{pending.kind === 'table'
          ? `${code} · ${pending.table.activeOrderCount} active ${pending.table.activeOrderCount === 1 ? 'order' : 'orders'}`
          : order?.orderNumber}</DialogDescription>
      </DialogHeader>
      <div className="counter-amount">
        <div><span>{code}</span><strong>Amount due</strong></div>
        <strong>{formatMoney(due, currency)}</strong>
        {total !== due && <p>Bill total {formatMoney(total, currency)}</p>}
      </div>
      {taken && (
        <div className="payment-taken" role="status">
          <CheckCircle2 aria-hidden="true" />
          <div><strong>Payment already recorded for {code}.</strong>
            <p>Finish the pickup only. Do not take payment again.</p>
            {!!taken.changeDue && <strong>Change due {formatMoney(taken.changeDue, currency)}</strong>}
          </div>
        </div>
      )}
      {due > 0 && (
        <>
          <div className="counter-tender" role="group" aria-label="Counter payment tender">
            {(['Card', 'Cash'] as const).map((method) => (
              <button type="button" key={method} disabled={busy} aria-pressed={tender === method} onClick={() => setTender(method)}>
                {method === 'Card' ? <CreditCard aria-hidden="true" /> : <Banknote aria-hidden="true" />}{method}
              </button>
            ))}
          </div>
          {tender === 'Cash' ? <CashEntry till={till} /> : <p>Confirm once the card terminal has approved the payment.</p>}
        </>
      )}
      {!taken && <p className="order-decision-help">
        {pending.kind === 'table' ? 'This completes all active orders and closes the table.'
          : pending.action === 'recordPayment' ? `The order stays in ${pending.order.status}. This records payment only.`
          : 'Completing pickup removes this order from the active queue.'}
      </p>}
      {(blocked || problem) && <p role="alert" className="order-decision-help">{blocked || problem}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={till.close}>Cancel</Button>
        <Button disabled={busy || !!blocked || received === null || !!notice} onClick={() => void till.confirm()}>
          {busy ? 'Saving…' : due > 0 ? `Confirm ${formatMoney(due, currency)}` : 'Confirm completion'}
        </Button>
      </DialogFooter>
    </>
  )
}

function ReceiptPrompt({ till }: Props) {
  const { receipt } = till
  if (!receipt) return null
  const code = receipt.kind === 'table' ? `Table ${receipt.table.tableNumber}` : formatServiceCode(receipt.order)
  const currency = receipt.kind === 'table' ? receipt.table.currency : receipt.order.currency
  const change = receipt.changeDue ?? 0
  return (
    <>
      <DialogHeader>
        <DialogTitle><CheckCircle2 aria-hidden="true" />{receipt.kind === 'table'
          ? 'Table settled' : receipt.completed ? 'Pickup completed' : 'Payment recorded'}</DialogTitle>
        <DialogDescription>{code} · Print a customer receipt?</DialogDescription>
      </DialogHeader>
      {receipt.tender === 'Cash' && receipt.amountReceived !== undefined && (
        <div className="counter-amount">
          <div><span>Received {formatMoney(receipt.amountReceived, currency)}</span><strong>Change due</strong></div>
          <strong>{formatMoney(change, currency)}</strong>
        </div>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={till.close}>Not now</Button>
        <Button onClick={() => { void till.printReceipt(receipt); till.close() }}><Printer />Print receipt</Button>
      </DialogFooter>
    </>
  )
}

export function CounterDialogs({ till, fallback }: Props & { fallback: RefObject<HTMLElement | null> }) {
  const mode = till.reversal ? 'reversal' : till.pending ? 'settlement' : till.receipt ? 'receipt'
    : till.recentOpen ? 'recent' : null
  const content = useRef<HTMLDivElement>(null)
  const previous = useRef<typeof mode>(null)
  useLayoutEffect(() => {
    if (previous.current && mode && previous.current !== mode && content.current) {
      content.current.scrollTop = 0
      const target = content.current.querySelector<HTMLElement>('input, textarea, [data-slot="dialog-footer"] button')
      target?.focus({ preventScroll: true })
    }
    previous.current = mode
  }, [mode])
  const restore = (event: Event) => {
    event.preventDefault()
    const from = till.trigger.current
    const target = from?.isConnected && !from.matches(':disabled') && from.getClientRects().length ? from : fallback.current
    target?.focus({ preventScroll: true })
  }
  return (
    <Dialog open={!!mode} onOpenChange={(open) => { if (!open) till.close() }}>
      <DialogContent className="order-decision counter-dialog" data-mode={mode} ref={content}
        showCloseButton={!till.busy || mode === 'receipt'} onCloseAutoFocus={restore}>
        {mode === 'recent' && <RecentPayments till={till} />}
        {mode === 'reversal' && <Reversal till={till} />}
        {mode === 'settlement' && <Settlement till={till} />}
        {mode === 'receipt' && <ReceiptPrompt till={till} />}
      </DialogContent>
    </Dialog>
  )
}
