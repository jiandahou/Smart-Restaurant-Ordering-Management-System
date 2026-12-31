import type { AdminOrder, FrontCounterTableDetail, FrontCounterTableSummary, FrontCounterTender } from '@/api/auth'
import { getCashEntryNotice, parseCashReceived } from './cashEntryNotice'
import { formatMoney } from './formatMoney'
import { getFrontCounterAmountDue, getFrontCounterOrderAction, getTableSettlementBlockReason } from './frontCounterManagement'
import type { CounterTenderDetails } from './frontCounterReceipt'

export type Settlement =
  | { kind: 'order'; order: AdminOrder; action: 'recordPayment' | 'payAndComplete' | 'complete'; taken?: CounterTenderDetails }
  | { kind: 'table'; table: FrontCounterTableDetail }

export function settlementAmounts(pending: Settlement, tender: FrontCounterTender, cash: string) {
  const order = pending.kind === 'order' ? pending.order : pending.table
  const currency = order.currency
  const due = pending.kind === 'table' ? pending.table.amountDue
    : pending.action === 'complete' ? 0 : getFrontCounterAmountDue(pending.order)
  const collectingCash = tender === 'Cash' && due > 0
  const received = collectingCash ? parseCashReceived(cash) : due
  const notice = collectingCash ? getCashEntryNotice(cash, due, (amount) => formatMoney(amount, currency)) : null
  const change = received === null || notice ? null : (Math.round(received * 100) - Math.round(due * 100)) / 100
  return { currency, total: order.totalAmount, due, notice, change, received }
}

export function orderStillMatches(pending: Extract<Settlement, { kind: 'order' }>, current?: AdminOrder) {
  const { order, taken, action } = pending
  if (!current || current.id !== order.id || current.restaurantId !== order.restaurantId
    || current.tableSessionId !== order.tableSessionId || current.currency !== order.currency || current.totalAmount !== order.totalAmount) {
    return false
  }
  // Payment succeeded but completing failed. Even if the read model is catching up,
  // the only request the till may retry for this customer is Complete.
  if (taken) return current.status === 'Ready'
    && (current.paymentStatus === order.paymentStatus || current.paymentStatus === 'Unpaid')
  return current.status === order.status && current.paymentStatus === order.paymentStatus
    && current.paymentMethod === order.paymentMethod && getFrontCounterOrderAction(current) === action
    && current.paymentRevision === order.paymentRevision
    && current.paymentSummary?.remainingCents === order.paymentSummary?.remainingCents
    && current.paymentSummary?.reservedCents === order.paymentSummary?.reservedCents
}

// The floor and the bill arrive independently. Do not collect while they disagree.
export function sameTableBalance(before: FrontCounterTableSummary, current: FrontCounterTableSummary) {
  if (current.restaurantId !== before.restaurantId || current.activeSessionId !== before.activeSessionId
    || current.tableId !== before.tableId || current.amountDue !== before.amountDue
    || current.totalAmount !== before.totalAmount || current.currency !== before.currency
    || current.activeOrders.length !== before.activeOrders.length) return false

  const active = new Map(current.activeOrders.map((order) => [order.id, order]))
  return before.activeOrders.every((order) => {
    const latest = active.get(order.id)
    return !!latest && latest.paymentStatus === order.paymentStatus && latest.paymentMethod === order.paymentMethod
      && latest.totalAmount === order.totalAmount && latest.status === order.status
      && latest.latestPayment?.id === order.latestPayment?.id
      && latest.latestPayment?.refundedAmountCents === order.latestPayment?.refundedAmountCents
  })
}

export function billStillMatches(before: FrontCounterTableDetail, current?: FrontCounterTableDetail) {
  return !!current && !getTableSettlementBlockReason(current) && sameTableBalance(before, current)
}
