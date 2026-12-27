import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  getAdminOrders, getAdminOrderSummary, type AdminOrder, type AdminOrderSummary, type StaffOrderPage,
} from '@/api/auth'
import type { AdminOrderSort } from '@/lib/adminOrderManagement'
import type { OrderFilters } from './AdminOrderToolbar'

type Result = {
  key: string
  page: StaffOrderPage | null
  summary: AdminOrderSummary | null | undefined
  updatedAt: Date | null
  error: string | null
}

export function useAdminOrders(
  { q, restaurant, status, payment, type }: OrderFilters,
  { key: sortBy, direction: sortDirection }: AdminOrderSort,
  page: number,
  pageSize: number,
  revision: number,
  onPageOutOfRange: (lastPage: number) => void,
) {
  const [result, setResult] = useState<Result | null>(null)
  const [fetching, setFetching] = useState(false)
  const request = useRef<AbortController | null>(null)
  const lastRevision = useRef(revision)
  const key = JSON.stringify([q, restaurant, status, payment, type, sortBy, sortDirection, page, pageSize])

  const load = useCallback(async (manual = false) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    setFetching(true)
    const query = {
      search: q || undefined,
      restaurantId: restaurant === 'all' ? undefined : restaurant,
      status: status === 'all' ? undefined : status,
      paymentStatus: payment === 'all' ? undefined : payment,
      orderType: type === 'all' ? undefined : type,
    }

    // The figures cover all matches and can take longer than one page. Never hold up
    // the kitchen while they load. Undefined means still loading, null means unavailable.
    const totals = getAdminOrderSummary(query, { signal }).catch(() => null)
    let response: StaffOrderPage
    try {
      response = await getAdminOrders({ ...query, page, pageSize, sortBy, sortDirection }, { signal })
    } catch (reason) {
      if (signal.aborted) return
      setFetching(false)
      const error = reason instanceof Error ? reason.message : 'Order loading failed.'
      setResult((previous) => ({
        key, error, summary: null,
        page: previous?.key === key ? previous.page : null,
        updatedAt: previous?.key === key ? previous.updatedAt : null,
      }))
      toast.error('Could not load orders', { description: error })
      return
    }

    if (signal.aborted) return
    setFetching(false)
    if (page > Math.max(1, response.totalPages)) {
      onPageOutOfRange(Math.max(1, response.totalPages))
      return
    }
    setResult({ key, page: response, summary: undefined, updatedAt: new Date(), error: null })
    void totals.then((summary) => {
      if (signal.aborted) return
      setResult((previous) => previous?.key === key ? { ...previous, summary } : previous)
      if (!summary) toast.error('Could not load order summary')
      else if (manual) toast.success('Orders refreshed')
    })
  }, [key, q, restaurant, status, payment, type, sortBy, sortDirection, page, pageSize, onPageOutOfRange])

  // A mutation can complete after a filter or page changed. Always reload the current view.
  const latestLoad = useRef<typeof load | null>(null)
  useLayoutEffect(() => {
    latestLoad.current = load
    return () => {
      latestLoad.current = null
      request.current?.abort()
    }
  }, [load])
  const refresh = useCallback((manual = false) => latestLoad.current?.(manual), [])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void load() })
    return () => { active = false }
  }, [load])

  useEffect(() => {
    if (lastRevision.current === revision) return
    lastRevision.current = revision
    const timer = window.setTimeout(() => void refresh(), 250)
    return () => window.clearTimeout(timer)
  }, [revision, refresh])

  const replaceOrder = (updated: AdminOrder) => {
    setResult((previous) => {
      if (!previous?.page) return previous
      const items = previous.page.items.map((order) => order.id === updated.id ? updated : order)
      return { ...previous, page: { ...previous.page, items } }
    })
  }

  // Never offer actions for the previous venue while the new search is pending.
  const current = result?.key === key ? result : null
  return {
    orders: current?.page ?? null,
    summary: current?.summary,
    updatedAt: current?.updatedAt ?? null,
    error: current?.error ?? null,
    loading: !current,
    fetching: fetching || !current,
    refresh,
    replaceOrder,
  }
}
