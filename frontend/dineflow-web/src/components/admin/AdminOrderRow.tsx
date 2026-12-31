import { useState } from 'react'
import {
  Ban, Banknote, BellRing, CalendarClock, Check, ChefHat, ChevronDown, ChevronRight, CircleCheck,
  CircleX, CreditCard, Ellipsis, MessageSquareText, RotateCcw, ShieldAlert, Undo2,
} from 'lucide-react'
import type { AdminOrder, AdminOrderPaymentContribution, OrderTransitionAction } from '@/api/auth'
import dineInArt from '@/assets/order-dine-in.svg'
import takeawayArt from '@/assets/order-takeaway.svg'
import { adminOrderTypeLabels, splitAdminOrderActions, transitionLabels } from '@/lib/adminOrderManagement'
import { formatMoney } from '@/lib/formatMoney'
import { canRefundOrder } from '@/lib/paymentRefunds'
import { buildPendingRefundNotice } from '@/lib/pendingRefundNotice'
import { formatPickupNumber } from '@/lib/serviceCode'
import { getStaffPaymentState, hasSafetyNote } from '@/lib/staffOrderManagement'
import { AcceptanceWaitBadge } from '../orders/AcceptanceWaitBadge'
import { OrderStatusBadge } from '../orders/OrderStatusBadge'
import { PaymentStatusBadge } from '../orders/PaymentStatusBadge'
import { Button } from '../ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { AdminOrderDetail } from './AdminOrderDetail'

const actionIcons = {
  Accept: Check, StartPreparing: ChefHat, MarkReady: BellRing, Complete: CircleCheck,
  Reopen: RotateCcw, Reject: CircleX, Cancel: Ban,
}
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const date = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const scheduled = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

type RowProps = {
  order: AdminOrder
  expanded: boolean
  busy: boolean
  onToggle: () => void
  onTransition?: (action: OrderTransitionAction) => void
  onSettle?: () => void
  onRefund?: () => void
  onRefundContribution?: (contribution: AdminOrderPaymentContribution, trigger?: HTMLButtonElement | null) => void
  canRefundOnline?: boolean
  canRefundOffline?: boolean
  onReview?: () => void
}

function MoreActions({ order, actions, busy, onTransition, onRefund }: Pick<RowProps, 'order' | 'busy' | 'onTransition' | 'onRefund'> & {
  actions: OrderTransitionAction[]
}) {
  const [open, setOpen] = useState(false)
  if ((!actions.length || !onTransition) && !onRefund) return null
  const label = `More actions for ${order.orderNumber}`

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="icon" disabled={busy} aria-label={label} title="More actions">
          <Ellipsis />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="orders-more-menu" align="end" aria-label={label}>
        <strong>{order.orderNumber}</strong>
        {onTransition && actions.map((action) => {
          const Icon = actionIcons[action]
          return (
            <Button
              key={action}
              type="button"
              variant="ghost"
              data-danger={action === 'Reject' || action === 'Cancel'}
              aria-label={`${transitionLabels[action]} ${order.orderNumber}`}
              disabled={busy}
              onClick={() => { setOpen(false); onTransition(action) }}
            >
              <Icon />{transitionLabels[action]}
            </Button>
          )
        })}
        {onRefund && (
          <Button
            type="button"
            variant="ghost"
            data-danger="true"
            aria-label={`Refund ${order.orderNumber}`}
            disabled={busy}
            onClick={() => { setOpen(false); onRefund() }}
          >
            <Undo2 />Refund
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}

function OrderActions({ order, expanded, busy, onToggle, onTransition, onRefund }: RowProps) {
  const { primary, secondary } = splitAdminOrderActions(order)
  const Icon = primary && actionIcons[primary]
  const refund = canRefundOrder(order) ? onRefund : undefined
  const refundDue = refund && getStaffPaymentState(order) === 'unsettledClosure'

  return (
    <div className="orders-actions">
      {primary && Icon && onTransition ? (
        <Button
          type="button"
          size="sm"
          variant={primary === 'Accept' ? 'default' : 'secondary'}
          aria-label={`${transitionLabels[primary]} ${order.orderNumber}`}
          disabled={busy}
          onClick={() => onTransition(primary)}
        >
          <Icon />{transitionLabels[primary]}
        </Button>
      ) : refundDue ? (
        <Button type="button" variant="destructive" size="sm" aria-label={`Refund ${order.orderNumber}`} disabled={busy} onClick={refund}>
          <Undo2 />Refund
        </Button>
      ) : (
        <Button type="button" size="sm" variant="ghost" aria-label={`${expanded ? 'Hide' : 'View'} order ${order.orderNumber}`} aria-expanded={expanded} onClick={onToggle}>
          {expanded ? 'Hide details' : 'Details'} <ChevronDown />
        </Button>
      )}
      <MoreActions order={order} actions={secondary} busy={busy} onTransition={onTransition} onRefund={refundDue ? undefined : refund} />
    </div>
  )
}

export function OrderIdentity({ order, expanded, onToggle, payment = false }: Pick<RowProps, 'order' | 'expanded' | 'onToggle'> & { payment?: boolean }) {
  const quantity = order.items.reduce((total, item) => total + item.quantity, 0)
  const pickup = formatPickupNumber(order.pickupNumber)
  const scope = order.tableNumber ? `Table ${order.tableNumber}` : adminOrderTypeLabels[order.orderType]
  return (
    <button
      type="button"
      className="orders-toggle"
      aria-label={`${expanded ? 'Collapse' : 'Expand'} ${payment ? 'payment' : 'details'} for ${order.orderNumber}`}
      aria-expanded={expanded}
      aria-describedby={`order-scope-${order.id}`}
      aria-controls={expanded ? `order-detail-${order.id}` : undefined}
      onClick={onToggle}
    >
      {order.orderType === 'Scheduled'
        ? <CalendarClock className="orders-art" aria-hidden="true" />
        : <img className="orders-art" alt="" src={order.orderType === 'DineIn' ? dineInArt : takeawayArt} />}
      <span>
        <strong>{order.orderNumber} <ChevronDown aria-hidden="true" /></strong>
        <span id={`order-scope-${order.id}`}>{scope}{pickup && ` · #${pickup}`} · {quantity} {quantity === 1 ? 'item' : 'items'}</span>
        {order.scheduledTime && (
          <time dateTime={order.scheduledTime}>Due {scheduled.format(new Date(order.scheduledTime))}</time>
        )}
      </span>
    </button>
  )
}

function OrderNotice({ order, onReview, busy }: Pick<RowProps, 'order' | 'onReview' | 'busy'>) {
  const request = buildPendingRefundNotice(order.pendingRefundRequest)
  const refundDue = getStaffPaymentState(order) === 'unsettledClosure'
  if (!request && !refundDue) return null
  return (
    <div className="orders-notice">
      <Undo2 aria-hidden="true" />
      <div>
        {request ? (
          <>
            <strong>{request.badge}</strong> {request.summary}
            {request.warnsOrderWouldBeCancelled && <p>Approving in full will cancel this order.</p>}
          </>
        ) : (
          <strong>Payment received on a {order.status.toLowerCase()} order. Check the refund.</strong>
        )}
      </div>
      {request && (onReview ? (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onReview} aria-label={`Review refund request for ${order.orderNumber}`}>
          Review <ChevronRight />
        </Button>
      ) : <span>Manager review needed</span>)}
    </div>
  )
}

export function AdminOrderRow(props: RowProps) {
  const { order, expanded, onSettle, onReview, busy } = props
  const created = new Date(order.createdAt)
  const counter = order.paymentMethod === 'PayAtCounter'
  const hasNote = order.customerNote || order.items.some((item) => item.note)
  const safety = hasNote && hasSafetyNote(order)
  const NoteIcon = safety ? ShieldAlert : MessageSquareText

  return (
    <tbody role="rowgroup" data-open={expanded}>
      <tr role="row" className="orders-row" data-expanded={expanded}>
        <td role="cell" className="orders-id"><OrderIdentity {...props} /></td>
        <td role="cell" className="orders-venue">
          <strong>{order.restaurantName || 'Unknown restaurant'}</strong>
          <span><span className="sr-only">Customer </span>{order.customerName || order.customerEmail || 'Guest'}</span>
        </td>
        <td role="cell" className="orders-status" data-status={order.status}>
          <OrderStatusBadge status={order.status} paymentStatus={order.paymentStatus} canProcess={order.canProcess} />
          <span>
            <AcceptanceWaitBadge order={order} />
            {hasNote && <span className="orders-note-flag" data-safety={safety}><NoteIcon />{safety ? 'Safety note' : 'Note'}</span>}
          </span>
        </td>
        <td role="cell" className="orders-payment">
          <span>
            {onSettle && <span className="sr-only">Pay at counter</span>}
            {counter ? <Banknote aria-hidden="true" /> : <CreditCard aria-hidden="true" />}
            <PaymentStatusBadge status={order.paymentStatus} />
          </span>
          {onSettle ? (
            <Button type="button" size="sm" variant="outline" aria-label={`Mark ${order.orderNumber} as paid`} onClick={onSettle} disabled={busy}>
              Mark paid
            </Button>
          ) : order.paymentStatus === 'PartiallyPaid' && order.paymentSummary ? (
            <small>
              {formatMoney(order.paymentSummary.paidCents / 100, order.currency)} / {formatMoney(order.paymentSummary.totalCents / 100, order.currency)}
            </small>
          ) : <small>{order.paymentSummary?.isMixedTender ? 'Mixed' : counter ? 'Pay at counter' : 'Online'}</small>}
        </td>
        <td role="cell" className="orders-created">
          <time dateTime={order.createdAt}><strong>{time.format(created)}</strong> <span>{date.format(created)}</span></time>
        </td>
        <td role="cell" className="orders-amount">{formatMoney(order.totalAmount, order.currency)}</td>
        <td role="cell" className="orders-next">
          <OrderNotice order={order} onReview={onReview} busy={busy} />
          <OrderActions {...props} />
        </td>
      </tr>
      {expanded && (
        <tr role="row" className="orders-detail-row">
          <td role="cell" colSpan={7}>
            <AdminOrderDetail
              order={order}
              onRefundContribution={props.onRefundContribution}
              canRefundOnline={props.canRefundOnline}
              canRefundOffline={props.canRefundOffline}
              busy={busy}
            />
          </td>
        </tr>
      )}
    </tbody>
  )
}
