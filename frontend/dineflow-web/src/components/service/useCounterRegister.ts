import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  completeFrontCounterOrder, getFrontCounterRecentPayments, recordFrontCounterPayment, refundCounterPayment,
  settleCompleteFrontCounterTableSession, switchFrontCounterOrderToCounterPayment, voidCounterPayment,
  type AdminOrder, type FrontCounterTableDetail, type FrontCounterTender,
} from '@/api/auth'
import { getCounterReversalActions, type CounterReversalAction } from '@/lib/counterReversalActions'
import { formatMoney } from '@/lib/formatMoney'
import { getFrontCounterOrderAction, getTableSettlementBlockReason } from '@/lib/frontCounterManagement'
import { buildReceipt, type CounterTenderDetails, type ReceiptPrintTarget } from '@/lib/frontCounterReceipt'
import { billStillMatches, orderStillMatches, settlementAmounts, type Settlement } from '@/lib/frontCounterSettlement'
import { formatServiceCode } from '@/lib/serviceCode'
import { useRestaurantPrinting } from '@/printing/RestaurantPrintingContext'
import { useCounterFeed, useCounterSearch, type CounterData } from './useCounterData'

type Reversal = { mode: CounterReversalAction; order: AdminOrder }
const message = (error: unknown) => error instanceof Error ? error.message : 'The request failed.'
const changed = 'The bill has changed. Close this window and check the latest amount and status.'
const stale = 'Close this window and refresh the counter before continuing.'

export function useCounterRegister(data: CounterData) {
  const { scope, revision, refresh, readOnly, orders, bill, tablesView } = data
  const { printFrontCounterReceipt, frontCounterSettings } = useRestaurantPrinting()
  const [pending, setPending] = useState<Settlement>()
  const [tender, setTender] = useState<FrontCounterTender>('Card')
  const [cash, setCash] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<ReceiptPrintTarget>()
  const [print, setPrint] = useState<ReceiptPrintTarget>()
  const [last, setLast] = useState<ReceiptPrintTarget>()
  const [recentOpen, setRecentOpen] = useState(false)
  const [reversal, setReversal] = useState<Reversal>()
  const [reason, setReason] = useState('')
  const trigger = useRef<HTMLElement | null>(null)
  const recentSearch = useCounterSearch()
  const { query, limit } = recentSearch
  const readPayments = useMemo(() => !recentOpen ? null : () =>
    getFrontCounterRecentPayments({ ...scope, search: query || undefined, pageSize: limit }),
  [recentOpen, scope, query, limit])
  const recent = useCounterFeed(readPayments, revision)
  const recentDisabled = recent.readOnly || recentSearch.typing

  const amounts = pending && settlementAmounts(pending, tender, cash)
  const tableOrder = tablesView && pending?.kind === 'order'
  const liveOrder = pending?.kind === 'order'
    ? (tableOrder ? bill.data?.activeOrders : orders)?.find((o) => o.id === pending.order.id)
    : undefined
  const blocked = !pending ? undefined
    : readOnly || ((pending.kind === 'table' || tableOrder) && bill.readOnly) ? stale
    : pending.kind === 'table'
      ? billStillMatches(pending.table, bill.data) ? undefined : changed
      : orderStillMatches(pending, liveOrder) ? undefined : changed

  const latest = reversal && (recentOpen ? recent.data?.orders : orders)?.find((o) => o.id === reversal.order.id)
  const reversalBlock = !reversal ? undefined
    : (recentOpen ? recentDisabled : readOnly) ? stale
    : !latest || !getCounterReversalActions(latest).includes(reversal.mode)
      || latest.latestPayment?.id !== reversal.order.latestPayment?.id
      || latest.latestPayment?.refundableAmountCents !== reversal.order.latestPayment?.refundableAmountCents
      ? changed : undefined

  function showRecent(from: HTMLButtonElement) {
    trigger.current = from
    recentSearch.setSearch('')
    setRecentOpen(true)
  }

  function close() {
    if (busy && !receipt) return
    setProblem('')
    if (reversal) setReversal(undefined)
    else if (pending) setPending(undefined)
    else if (receipt) setReceipt(undefined)
    else setRecentOpen(false)
  }

  async function printReceipt(target: ReceiptPrintTarget) {
    const now = new Date()
    const next = { ...target, requestedAt: now.getTime() }
    setLast(next)
    try {
      if (await printFrontCounterReceipt(buildReceipt(next, now)) === 'browser') setPrint(next)
    } catch (error) {
      toast.error('Could not print receipt', { description: message(error) })
    }
  }

  function start(next: Settlement, from: HTMLButtonElement) {
    trigger.current = from
    setProblem('')
    setCash('')
    setTender('Card')
    setPending(next)
  }

  function openBill(table: FrontCounterTableDetail, from: HTMLButtonElement) {
    if (busy || readOnly || bill.readOnly || getTableSettlementBlockReason(table)) return
    start({ kind: 'table', table }, from)
  }

  async function openOrder(order: AdminOrder, from: HTMLButtonElement) {
    const action = getFrontCounterOrderAction(order)
    if (busy || readOnly || !action) return
    if (action !== 'switchToCounter') {
      start({ kind: 'order', order, action }, from)
      return
    }
    // Switching the method releases the kitchen. Tender is always a separate confirmation.
    setBusy(true)
    try {
      const { order: switched } = await switchFrontCounterOrderToCounterPayment(order.id, scope)
      const next = getFrontCounterOrderAction(switched)
      if (next === 'recordPayment' || next === 'payAndComplete') {
        start({ kind: 'order', order: switched, action: next }, from)
      } else {
        toast.success('This order is now payable at the counter', { description: formatServiceCode(order) })
      }
    } catch (error) {
      toast.error('Could not move this order to the counter', { description: message(error) })
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  function openReversal(order: AdminOrder, mode: CounterReversalAction, from: HTMLButtonElement) {
    if (busy || (recentOpen ? recentDisabled : readOnly) || !getCounterReversalActions(order).includes(mode)) return
    if (!recentOpen) trigger.current = from
    setReason('')
    setProblem('')
    setReversal({ mode, order })
  }

  async function confirmReversal() {
    if (!reversal || busy || reversalBlock || !reason.trim()) return
    const { mode, order } = reversal
    const payment = order.latestPayment
    if (!payment) return
    setBusy(true)
    setProblem('')
    try {
      const reverse = mode === 'void' ? voidCounterPayment : refundCounterPayment
      await reverse(payment.id, { reason: reason.trim() }, scope)
      const code = formatServiceCode(order)
      if (mode === 'void') toast.success('Payment voided', { description: `${code} is payable again.` })
      else toast.success('Offline refund recorded', {
        description: `${formatMoney(payment.refundableAmountCents / 100, order.currency)} for ${code}.`,
      })
      setReversal(undefined)
      // A reprint must not claim that a payment just voided or refunded still stands.
      setLast((previous) => previous?.kind === 'order' && previous.order.id === order.id
        || previous?.kind === 'table' && previous.table.activeOrders.some((o) => o.id === order.id)
        ? undefined : previous)
    } catch (error) {
      setProblem(message(error))
      toast.error('Counter reversal failed', { description: message(error) })
    } finally {
      await Promise.all([refresh(), recent.load()])
      setBusy(false)
    }
  }

  async function confirm() {
    if (!pending || !amounts || busy || blocked || amounts.received === null || amounts.notice) return
    const payload = { tender, amountReceived: amounts.received }
    setBusy(true)
    setProblem('')
    let taken: CounterTenderDetails | undefined
    let paidOrder: AdminOrder | undefined
    try {
      let target: ReceiptPrintTarget
      const requestedAt = Date.now()
      if (pending.kind === 'table') {
        const { table } = pending
        if (!table.activeSessionId) return
        const response = await settleCompleteFrontCounterTableSession(table.activeSessionId, payload, scope)
        target = {
          kind: 'table', table, requestedAt, paid: true, completed: true,
          tender: table.amountDue > 0 ? tender : undefined,
          amountReceived: response.amountReceived, changeDue: response.changeDue,
        }
        toast.success('Table settled', { description: `Table ${table.tableNumber} has been completed.` })
      } else {
        const { order, action } = pending
        if (action !== 'complete') {
          const orderPayload = order.paymentSummary?.isSplit || order.paymentStatus === 'PartiallyPaid' || order.paymentRevision !== undefined
            ? {
                ...payload,
                amountCents: Math.round(amounts.due * 100),
                ...(order.paymentRevision !== undefined ? { expectedRevision: order.paymentRevision } : {}),
              }
            : payload
          const response = await recordFrontCounterPayment(order.id, orderPayload, scope)
          paidOrder = response.order
          taken = { tender, amountReceived: response.amountReceived, changeDue: response.changeDue }
        }
        const completed = action !== 'recordPayment'
        const updated = completed ? (await completeFrontCounterOrder(order.id, scope)).order : paidOrder ?? order
        target = {
          kind: 'order', order: updated, requestedAt, paid: true, completed, ...(taken ?? pending.taken),
        }
        toast.success(completed ? 'Pickup completed' : 'Payment recorded', { description: formatServiceCode(order) })
      }
      setPending(undefined)
      setLast(target)
      setReceipt(target)
    } catch (error) {
      if (paidOrder && taken) {
        // Never repeat a successful tender. Keep its details for change and the eventual receipt.
        setPending({ kind: 'order', order: paidOrder, action: 'complete', taken })
        setLast({ kind: 'order', order: paidOrder, requestedAt: Date.now(), paid: true, ...taken })
        toast.error('Payment recorded, but the pickup was not completed', {
          description: `${formatServiceCode(paidOrder)} · ${message(error)} Do not take payment again.`,
        })
      } else {
        setProblem(message(error))
        toast.error(pending.kind === 'table' ? 'Could not settle table' : 'Counter action failed', {
          description: message(error),
        })
      }
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  return {
    pending, amounts, tender, setTender, cash, setCash, blocked, busy, problem, openBill, openOrder, confirm,
    recent, recentOpen, recentSearch, recentDisabled, showRecent, openReversal, reversal, reason, setReason,
    reversalBlock, confirmReversal, close, trigger, last, receipt, print, printReceipt,
    finishPrint: () => setPrint(undefined), paperWidth: frontCounterSettings.paperWidth,
  }
}

export type CounterRegister = ReturnType<typeof useCounterRegister>
