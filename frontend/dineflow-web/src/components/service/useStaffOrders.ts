import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { getAdminOrders, getStaffOrders, type AdminOrder, type StaffOrderPage, type StaffOrderQueue } from '@/api/auth'
import { getAdminOrderArrayValue, getAdminOrderPage } from '@/lib/adminOrderManagement'
import { compareByAcceptanceUrgency } from '@/lib/orderAcceptance'
import { canStaffProcessOrder, isCarriedOverOrder } from '@/lib/staffOrderManagement'
import { useOverdueAcceptanceAlert } from '@/components/orders/useOverdueAcceptanceAlert'

export const queueLabels = {
  active: 'Active', new: 'New', kitchen: 'Cooking', ready: 'Ready',
  late: 'Over 20 min', payment: 'Payment holds', carried: 'Carried over', closed: 'Closed',
} satisfies Record<StaffOrderQueue, string>
export const queues = Object.keys(queueLabels) as StaffOrderQueue[]
export const stageLabels = { new: 'New', preparing: 'Preparing', ready: 'Ready' }
export type KitchenStage = keyof typeof stageLabels
export const stages = Object.keys(stageLabels) as KitchenStage[]

export const sortOptions = {
  newest: ['Newest first', 'createdAt', 'desc'],
  oldest: ['Oldest first', 'createdAt', 'asc'],
  recentlyUpdated: ['Recently updated', 'updatedAt', 'desc'],
  amountHigh: ['Amount high to low', 'totalAmount', 'desc'],
  amountLow: ['Amount low to high', 'totalAmount', 'asc'],
  orderNumber: ['Order number', 'orderNumber', 'asc'],
} as const
export type StaffSort = keyof typeof sortOptions
export const sorts = Object.keys(sortOptions) as StaffSort[]

export function useStaffFilters(platform: boolean, station?: string | null) {
  const [params, setParams] = useSearchParams()
  // Browsing orders never reassigns the print station, even on a notification deep link.
  const [initialStation] = useState(station || 'all')
  const restaurant = platform ? params.get('restaurant') || initialStation : 'all'
  const queue = getAdminOrderArrayValue(params.get('queue'), queues, 'active')
  const sort = getAdminOrderArrayValue(params.get('sort'), sorts, 'newest')
  const kitchen = params.get('view') === 'kitchen'
  const lane = stages.find((stage) => stage === params.get('lane'))
  const requested = getAdminOrderPage(params.get('page'))
  const page = requested <= 21474836 ? requested : 1
  const query = (params.get('q') ?? '').trim()
  const [draft, setDraft] = useState({ original: query, value: query })
  if (draft.original !== query) setDraft({ original: query, value: query })
  const typing = draft.value.trim() !== query

  const change = useCallback((changes: {
    restaurant?: string; queue?: StaffOrderQueue; view?: string; lane?: KitchenStage | ''; sort?: StaffSort; q?: string; page?: number
  }) => {
    const next = new URLSearchParams(params)
    if ('restaurant' in changes || 'queue' in changes || 'q' in changes || 'sort' in changes) next.delete('page')
    for (const [key, value] of Object.entries(changes)) {
      if (!value || (key === 'page' && value === 1)) next.delete(key)
      else next.set(key, String(value))
    }
    setParams(next, { replace: true })
  }, [params, setParams])

  useEffect(() => {
    if (!typing) return
    const timer = window.setTimeout(() => change({ q: draft.value.trim() }), 250)
    return () => window.clearTimeout(timer)
  }, [change, draft, typing])

  return { platform, restaurant, queue, sort, kitchen, lane, page, query, typing, change,
    search: draft.value, setSearch: (value: string) => setDraft({ original: query, value }) }
}

export type StaffFilters = ReturnType<typeof useStaffFilters>

function groupKitchenOrders(active: AdminOrder[], now: Date) {
  const lanes: Record<KitchenStage, AdminOrder[]> = { new: [], preparing: [], ready: [] }
  for (const order of active) {
    if (!canStaffProcessOrder(order) || isCarriedOverOrder(order, now)) continue
    if (order.status === 'Pending') lanes.new.push(order)
    if (order.status === 'Accepted' || order.status === 'Preparing') lanes.preparing.push(order)
    if (order.status === 'Ready') lanes.ready.push(order)
  }
  const oldest = (a: AdminOrder, b: AdminOrder) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
  lanes.new.sort((a, b) => compareByAcceptanceUrgency(a, b, now.getTime()) || oldest(a, b))
  lanes.preparing.sort(oldest)
  lanes.ready.sort(oldest)
  return lanes
}

const pageSize = 100
type StaffResult = { page: StaffOrderPage; active: AdminOrder[]; updated: Date }
const empty: AdminOrder[] = []

export function useStaffOrders(filters: StaffFilters, revision: number) {
  const { queue, sort, query, restaurant, platform, page, change, kitchen } = filters
  const list = kitchen ? 'active' : queue
  const number = kitchen ? 1 : page
  const request = useMemo(() => {
    const [, sortBy, sortDirection] = sortOptions[sort]
    const fetch = platform ? getAdminOrders : getStaffOrders
    return (queue: StaffOrderQueue, page: number) => fetch({
      queue, page, pageSize, sortBy, sortDirection, search: query || undefined,
      restaurantId: platform && restaurant !== 'all' ? restaurant : undefined,
    })
  }, [platform, sort, query, restaurant])
  const [snapshot, setSnapshot] = useState<{
    request: typeof request; list: StaffOrderQueue; number: number; result?: StaffResult; error?: string
  }>()
  const [refreshing, setRefreshing] = useState(false)
  const generation = useRef<symbol | null>(null)
  const current = snapshot?.request === request && snapshot.list === list && snapshot.number === number ? snapshot : undefined

  const load = useCallback(async (manual = false) => {
    const id = Symbol()
    generation.current = id
    setRefreshing(true)
    try {
      // The board and overdue chime need active work even when the cashier is paging through Closed.
      const [response, live] = await Promise.all([
        request(list, number), list === 'active' && number === 1 ? null : request('active', 1),
      ])
      if (generation.current !== id) return
      const first = live ?? response
      const active = new Map(first.items.map((order) => [order.id, order]))
      // The server excludes payment holds, carried orders and closed history from Active.
      // Deduplicate in case another till updates a ticket between pages.
      for (let next = 2; next <= first.totalPages; next++) {
        const batch = list === 'active' && number === next ? response : await request('active', next)
        if (generation.current !== id) return
        for (const order of batch.items) active.set(order.id, order)
      }
      const result = { page: response, active: [...active.values()], updated: new Date() }
      setSnapshot({ request, list, number, result })
      if (manual) toast.success('Staff order queue refreshed')
    } catch (error) {
      if (generation.current !== id) return
      const message = error instanceof Error ? error.message : 'Could not load orders.'
      setSnapshot((old) => ({
        request, list, number, error: message,
        result: old?.request === request && old.list === list && old.number === number ? old.result : undefined,
      }))
      if (manual) toast.error('Could not refresh orders', { description: message })
    } finally {
      if (generation.current === id) setRefreshing(false)
    }
  }, [request, list, number])

  useEffect(() => {
    const initial = window.setTimeout(() => void load(), 0)
    const timer = window.setInterval(() => void load(), 15_000)
    return () => {
      generation.current = null
      window.clearTimeout(initial)
      window.clearInterval(timer)
    }
  }, [load])

  const lastRevision = useRef(revision)
  useEffect(() => {
    if (lastRevision.current === revision) return
    lastRevision.current = revision
    const timer = window.setTimeout(() => void load(), 300)
    return () => window.clearTimeout(timer)
  }, [revision, load])

  const result = current?.result
  const lastPage = Math.max(result?.page.totalPages ?? 1, 1)
  useEffect(() => {
    if (result && number > lastPage) change({ page: lastPage })
  }, [result, number, lastPage, change])

  const active = result?.active ?? empty
  useOverdueAcceptanceAlert(active)
  const lanes = useMemo(() => groupKitchenOrders(active, result?.updated ?? new Date()), [active, result])
  const refresh = useRef(load)
  useEffect(() => { refresh.current = load }, [load])

  // Reflect a successful action immediately in both views. Then reconcile with server counts and membership.
  const commit = async (order?: AdminOrder) => {
    if (order) {
      const replace = (row: AdminOrder) => row.id === order.id ? order : row
      setSnapshot((old) => old?.result ? { ...old, result: {
        ...old.result, active: old.result.active.map(replace),
        page: { ...old.result.page, items: old.result.page.items.map(replace) },
      } } : old)
    }
    await refresh.current()
  }

  return {
    load, commit, result, lanes, refreshing, loading: !current, error: current?.error,
    readOnly: !!current?.error || filters.typing || !result,
  }
}
