import {
  Ban, BellRing, Check, ChefHat, CircleAlert, CircleCheck, CircleX, Clock3, Printer,
  RefreshCw, RotateCcw, ShieldAlert, Undo2,
} from 'lucide-react'
import type { AdminOrder, OrderTransitionAction } from '@/api/auth'
import { AcceptanceWaitBadge } from '@/components/orders/AcceptanceWaitBadge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { transitionLabels } from '@/lib/adminOrderManagement'
import { formatMoney } from '@/lib/formatMoney'
import { isAwaitingAcceptance } from '@/lib/orderAcceptance'
import {
  getStaffDestructiveActions, getStaffPaymentMessage, getStaffPaymentState, getStaffPrimaryAction,
  getStaffRecoveryAction, isCarriedOverOrder, isStaffPaymentHold,
} from '@/lib/staffOrderManagement'
import { TicketHeading, TicketItems, TicketPayment } from './ServiceTicket'

export type StaffAction = OrderTransitionAction | 'Settle'
const icons = {
  Accept: Check, StartPreparing: ChefHat, MarkReady: BellRing, Complete: CircleCheck,
  Reopen: RotateCcw, Reject: CircleX, Cancel: Ban,
}

function elapsedTime(minutes: number) {
  if (minutes < 1) return '<1 min'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`
}

type StaffTicketProps = {
  order: AdminOrder
  now: Date
  kitchen: boolean
  showRestaurant: boolean
  busy: boolean
  readOnly: boolean
  printing: boolean
  printer: string
  onPrint: () => void
  onSettle?: (trigger: HTMLButtonElement) => void
  onTransition: (action: OrderTransitionAction, trigger: HTMLButtonElement) => void
  onReview: (trigger: HTMLButtonElement) => void
}

export function StaffTicket({
  order, now, kitchen, showRestaurant, busy, readOnly, printing, printer, onPrint, onSettle, onTransition, onReview,
}: StaffTicketProps) {
  const closed = ['Completed', 'Cancelled', 'Rejected'].includes(order.status)
  const carried = isCarriedOverOrder(order, now)
  const hold = isStaffPaymentHold(order)
  const state = getStaffPaymentState(order)
  const owed = state === 'unsettledClosure'
  const notice = !closed || owed ? getStaffPaymentMessage(order) : null
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(order.createdAt)) / 60_000))
  const late = !hold && !closed && !carried && minutes >= 20
  const primary = !hold && getStaffPrimaryAction(order)
  const destructive = getStaffDestructiveActions(order)
  const recover = getStaffRecoveryAction(order)
  const disabled = busy || readOnly
  const verb = (action: OrderTransitionAction, kind: 'danger' | 'primary' | 'recover') => {
    const Icon = icons[action]
    return (
      <Button
        key={`${order.status}-${action}`}
        variant={kind === 'danger' ? 'ghost' : kind === 'recover' ? 'outline' : 'default'}
        className={`staff-order-${kind}-action`} disabled={disabled}
        onClick={(event) => onTransition(action, event.currentTarget)}
      >
        <Icon />{transitionLabels[action]}
      </Button>
    )
  }

  return (
    <article
      className="service-ticket staff-ticket" data-status={order.status} data-kitchen={kitchen}
      data-held={hold && (!closed || owed)} data-late={late} aria-labelledby={`ticket-${order.id}`}
      aria-busy={busy}
    >
      <TicketHeading
        order={order} kitchen={kitchen} restaurant={showRestaurant} showDate={closed || carried}
        context={carried && <b>Carried over</b>}
        tools={<>
          {!closed && !carried && !hold && (
            isAwaitingAcceptance(order)
              ? <AcceptanceWaitBadge order={order} className="ticket-wait" />
              : <span className="ticket-age"><Clock3 aria-hidden="true" />{elapsedTime(minutes)}</span>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline" size="icon" className="ticket-print" aria-label="Print kitchen ticket"
                disabled={printing || hold || readOnly} onClick={onPrint}
              >
                {printing ? <RefreshCw className="animate-spin" /> : <Printer />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" align="end">Print kitchen ticket via {printer}</TooltipContent>
          </Tooltip>
        </>}
      />
      {notice && (
        <div className="ticket-message" data-danger={owed || state === 'refunded'}>
          {owed || state === 'refunded' ? <ShieldAlert aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
          <span>{notice}</span>
        </div>
      )}
      {order.pendingRefundRequest && (
        <button type="button" disabled={disabled} className="ticket-request" onClick={(event) => onReview(event.currentTarget)}>
          <Undo2 aria-hidden="true" />
          <span>Refund requested</span><strong>Review</strong>
        </button>
      )}
      <TicketItems order={order} kitchen={kitchen} />
      <footer className="ticket-footer">
        <TicketPayment order={order}>
          {(!kitchen || onSettle) && <strong>{formatMoney(order.totalAmount, order.currency)}</strong>}
          {onSettle && (
            <Button variant="outline" size="sm" disabled={disabled} onClick={(event) => onSettle(event.currentTarget)}>
              Mark paid
            </Button>
          )}
        </TicketPayment>
        <div className="ticket-actions">
          {destructive.map((action) => verb(action, 'danger'))}
          {recover && verb(recover, 'recover')}
          {primary && verb(primary, 'primary')}
          {!primary && !recover && !destructive.length && !onSettle && <span>No action available.</span>}
        </div>
      </footer>
    </article>
  )
}
