import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import {
  getAdminOrderSummary, getAdminOrders, getAdminRefundRequests, getAdminRefundSummary, getAdminRefunds,
  getPaymentEnvironment, getRestaurants, type PaymentEnvironment, type Restaurant,
} from '@/api/auth'
import { paymentParameters, paymentSearchParams, readPaymentQuery, type ChangeQuery, type PaymentQuery } from './paymentQuery'

export function usePaymentQuery(platform: boolean) {
  const [params, setParams] = useSearchParams()
  const query = useMemo(() => readPaymentQuery(params, platform), [params, platform])
  const [draft, setDraft] = useState({ original: query.q, value: query.q })
  // A new search in the URL supersedes any edits for the previous URL.
  if (draft.original !== query.q) setDraft({ original: query.q, value: query.q })
  const search = draft.value
  const pendingSearch = search.trim() !== query.q

  const change: ChangeQuery = useCallback((changes: Partial<PaymentQuery>) => {
    const next = paymentSearchParams({ ...query, page: 1, ...changes })
    // Parse again when toggling payable-only to discard incompatible paid states.
    setParams(paymentSearchParams(readPaymentQuery(next, platform)), { replace: true })
  }, [platform, query, setParams])

  useEffect(() => {
    if (!pendingSearch) return
    const timer = window.setTimeout(() => change({ q: search.trim() }), 300)
    return () => window.clearTimeout(timer)
  }, [change, pendingSearch, search])

  return {
    query, search, pendingSearch, change,
    setSearch: (value: string) => setDraft({ original: query.q, value }),
  }
}

export function usePaymentContext(platform: boolean) {
  const [environment, setEnvironment] = useState<PaymentEnvironment>()
  const [restaurants, setRestaurants] = useState<Restaurant[]>()
  const [restaurantError, setRestaurantError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    getPaymentEnvironment().then((result) => {
      if (active) setEnvironment(result)
    }).catch(() => {
      if (active) setEnvironment({ provider: 'Stripe', mode: 'Unconfigured', destructiveActionsRequireConfirmation: true })
    })
    return () => { active = false }
  }, [])
  useEffect(() => {
    if (!platform) return
    let active = true
    getRestaurants().then((result) => {
      if (active) setRestaurants(result)
    }).catch((error) => {
      if (active) setRestaurantError(error instanceof Error ? error.message : 'Could not load restaurants.')
    })
    return () => { active = false }
  }, [platform, attempt])
  const retryRestaurants = () => {
    setRestaurantError(undefined)
    setAttempt((value) => value + 1)
  }
  return { environment, restaurants, restaurantError, retryRestaurants }
}

async function fetchPayments(query: PaymentQuery, signal: AbortSignal) {
  const input = paymentParameters(query)
  if (input.view === 'orders') {
    const [page, summary] = await Promise.all([
      getAdminOrders(input.params, { signal }), getAdminOrderSummary(input.params, { signal }),
    ])
    return { view: input.view, page, summary, loadedAt: Date.now() } as const
  }
  if (input.view === 'history') {
    const [page, summary] = await Promise.all([
      getAdminRefunds(input.params, { signal }), getAdminRefundSummary(input.filters, { signal }),
    ])
    return { view: input.view, page, summary } as const
  }
  const page = await getAdminRefundRequests(input.params, { signal })
  return { view: input.view, page } as const
}

export type PaymentResults = Awaited<ReturnType<typeof fetchPayments>>

// A provider can accept a refund and settle it later, after the first list reload.
// Only re-read this page. Never replay the charge or refund to check its status.
const followUpDelays = [3_000, 7_000, 15_000, 30_000, 60_000]

function pendingRecords(result?: PaymentResults) {
  if (!result) return ''
  switch (result.view) {
    case 'orders':
      return result.page.items.filter(row => {
        const payment = row.latestPayment
        if (payment?.hasPendingRefund || row.paymentStatus === 'Pending') return true
        // Square can confirm the fee after an immediate refund. Only watch recent
        // charges, so browsing historical payments never starts a fee poll.
        return payment?.provider === 'Square' && payment.squareFeeAmountCents == null
          && ['Paid', 'PartiallyRefunded', 'Refunded'].includes(payment.status)
          && Date.parse(payment.paidAt ?? payment.createdAt) >= result.loadedAt - 5 * 60_000
      })
        .map(row => [row.id, row.latestPayment?.id, row.latestPayment?.refundCount].join(':')).join(',')
    case 'history':
      return result.page.items.filter(row => row.status === 'Pending').map(row => row.id).join(',')
    case 'requests':
      return result.page.items.filter(row => row.status === 'Processing').map(row => row.id).join(',')
  }
}

export function usePaymentUpdates(
  result: PaymentResults | undefined, orderRevision: number, paused: boolean, refresh: () => void,
) {
  const seen = useRef(orderRevision)
  const pending = pendingRecords(result)
  const retry = useRef({ pending, count: 0 })
  useEffect(() => {
    if (retry.current.pending !== pending) retry.current = { pending, count: 0 }
    if (paused) return
    const changed = seen.current !== orderRevision
    if (!changed && !pending) return

    // A short debounce combines related order/payment events. A bounded fallback
    // covers missed messages, including a webhook arriving during reconnection.
    const delay = changed ? 250 : followUpDelays[retry.current.count]
    let timer: number | undefined
    const schedule = (wait: number | undefined) => {
      window.clearTimeout(timer)
      if (document.hidden || wait === undefined) return
      timer = window.setTimeout(() => {
        seen.current = orderRevision
        if (!changed) retry.current.count++
        refresh()
      }, wait)
    }
    const onVisibility = () => schedule(250)
    schedule(delay)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [pending, orderRevision, paused, refresh])
}

type Snapshot = {
  query: PaymentQuery
  revision: number
  result?: PaymentResults
  error?: string
}

export function usePaymentResults(query: PaymentQuery, change: ChangeQuery) {
  const [revision, setRevision] = useState(0)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const invalidRange = !!query.from && !!query.to && query.from > query.to
  const result = snapshot?.query === query ? snapshot.result : undefined
  const loading = !invalidRange && (snapshot?.query !== query || snapshot.revision !== revision)
  const error = invalidRange ? 'The start date must be on or before the end date.' : loading ? undefined : snapshot?.error

  useEffect(() => {
    if (invalidRange) return
    const controller = new AbortController()
    const { signal } = controller
    fetchPayments(query, signal).then((result) => {
      if (signal.aborted) return
      const lastPage = Math.max(1, result.page.totalPages)
      if (query.page > lastPage) {
        change({ page: lastPage })
        return
      }
      setSnapshot({ query, revision, result })
    }).catch((error) => {
      if (signal.aborted) return
      // Keep a failed refresh readable, but never show another venue's records
      // or enable transactions against an outdated snapshot.
      setSnapshot((previous) => ({
        query, revision,
        result: previous?.query === query ? previous.result : undefined,
        error: error instanceof Error ? error.message : 'Could not load payment records.',
      }))
    })
    return () => controller.abort()
  }, [query, revision, change, invalidRange])

  const refresh = useCallback(() => setRevision((value) => value + 1), [])
  return { result, refresh, loading, invalidRange, error }
}

export function usePaymentExport(query: PaymentQuery) {
  const [exporting, setExporting] = useState(false)
  const exportCsv = async () => {
    setExporting(true)
    try {
      const { exportPayments } = await import('./exportPayments')
      await exportPayments(query)
      toast.success('CSV export created')
    } catch (error) {
      toast.error('Could not export payment data', {
        description: error instanceof Error ? error.message : 'CSV export failed',
      })
    } finally {
      setExporting(false)
    }
  }
  return { exporting, exportCsv }
}
