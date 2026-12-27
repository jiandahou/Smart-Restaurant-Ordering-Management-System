import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import {
  getFrontCounterTable, getFrontCounterTables, getFrontCounterTakeaway,
  getRestaurants, type AdminOrder, type FrontCounterTableSummary,
} from '@/api/auth'
import { getAdminOrderArrayValue } from '@/lib/adminOrderManagement'
import { matchesFrontCounterQueue, type FrontCounterQueue } from '@/lib/frontCounterManagement'
import { sameTableBalance } from '@/lib/frontCounterSettlement'
import { buildPickupDateGroups, queueLabels, typeFilterOptions } from '@/lib/frontCounterPickup'

type Read<T> = () => Promise<T>
type Snapshot<T> = { read: Read<T>; data?: T; updated?: Date; error?: string }

/**
 * Use a different request identity for each search, restaurant and selected table.
 * A late response can never replace a different table's bill. A failed refresh
 * preserves the last successful result for that request in read-only mode.
 */
export function useCounterFeed<T>(read: Read<T> | null, revision?: number) {
  const [snapshot, setSnapshot] = useState<Snapshot<T>>()
  const [refreshing, setRefreshing] = useState(false)
  const latest = useRef<symbol | null>(null)
  const current = snapshot?.read === read ? snapshot : undefined
  const load = useCallback(async () => {
    if (!read) return false
    const token = Symbol()
    latest.current = token
    setRefreshing(true)
    try {
      const data = await read()
      if (token !== latest.current) return false
      setSnapshot({ read, data, updated: new Date() })
      return true
    } catch (error) {
      if (token !== latest.current) return false
      setSnapshot((previous) => ({
        ...(previous?.read === read && previous), read,
        error: error instanceof Error ? error.message : 'The request failed.',
      }))
      return false
    } finally {
      if (token === latest.current) setRefreshing(false)
    }
  }, [read])

  const live = revision !== undefined
  useEffect(() => {
    if (!read) return
    const initial = window.setTimeout(() => void load(), 0)
    const poll = live ? window.setInterval(() => void load(), 15_000) : undefined
    return () => {
      latest.current = null
      window.clearTimeout(initial)
      window.clearInterval(poll)
    }
  }, [live, load, read])

  const lastRevision = useRef(revision)
  useEffect(() => {
    if (lastRevision.current === revision) return
    lastRevision.current = revision
    if (!read) return
    const timer = window.setTimeout(() => void load(), 300)
    return () => window.clearTimeout(timer)
  }, [load, read, revision])

  return {
    data: current?.data, updated: current?.updated, error: current?.error,
    readOnly: !current?.data || !!current.error, loading: !!read && !current, refreshing: !!read && refreshing, load,
  }
}

export function useCounterSearch() {
  const [search, setValue] = useState('')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(100)
  useEffect(() => {
    if (search.trim() === query) return
    const timer = window.setTimeout(() => {
      setQuery(search.trim())
      setLimit(100)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [search, query])
  function setSearch(value: string) {
    setValue(value)
    if (!value) {
      setQuery('')
      setLimit(100)
    }
  }
  return {
    search, setSearch, query, typing: search.trim() !== query, limit,
    more: () => setLimit((n) => Math.min(500, n + 100)),
  }
}

const queues = Object.keys(queueLabels) as FrontCounterQueue[]
const types = typeFilterOptions.map(({ value }) => value)
const emptyOrders: AdminOrder[] = []
const emptyTables: FrontCounterTableSummary[] = []

export function useCounterRestaurant(platform: boolean) {
  const [params, setParams] = useSearchParams()
  const venues = useCounterFeed(platform ? getRestaurants : null)
  const restaurantId = platform ? params.get('restaurant') || '' : ''
  const first = venues.data?.[0]?.id
  useEffect(() => {
    if (!restaurantId && first) {
      const next = new URLSearchParams(params)
      next.set('restaurant', first)
      setParams(next, { replace: true })
    }
  }, [first, params, restaurantId, setParams])
  function select(restaurant: string) {
    const next = new URLSearchParams(params)
    next.set('restaurant', restaurant)
    next.delete('table')
    next.delete('order')
    setParams(next, { replace: true })
  }
  return { ...venues, platform, restaurantId, select }
}

export function useCounterData(restaurantId: string, enabled: boolean, revision: number) {
  const [params, setParams] = useSearchParams()
  const scope = useMemo(() => restaurantId ? { restaurantId } : {}, [restaurantId])
  const tablesView = params.get('view') === 'tables'
  const requestedTable = params.get('table')
  const requestedOrder = params.get('order')
  const floor = getAdminOrderArrayValue(params.get('floor'), ['all', 'open', 'idle'] as const, 'all')
  const type = getAdminOrderArrayValue(params.get('type'), types, 'all')
  const queue = getAdminOrderArrayValue(params.get('queue'), queues, 'ready')
  const change = (updates: Partial<Record<'view' | 'table' | 'order' | 'floor' | 'type' | 'queue', string>>) => {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(updates)) {
      if (!value) next.delete(key)
      else next.set(key, value)
    }
    setParams(next, { replace: true })
  }

  const search = useCounterSearch()
  const { query, typing, limit } = search
  const read = useMemo(() => !enabled ? null : async () => {
    const request = { ...scope, search: query || undefined, pageSize: limit }
    const [pickup, floor] = await Promise.all([getFrontCounterTakeaway(request), getFrontCounterTables(request)])
    return { pickup, tables: floor.tables }
  }, [enabled, query, limit, scope])
  const list = useCounterFeed(read, revision)
  const orders = list.data?.pickup.orders ?? emptyOrders
  const tables = list.data?.tables ?? emptyTables
  const businessDate = list.data?.pickup.businessDate ?? null
  const totalOrders = list.data?.pickup.totalOrders ?? 0
  const visibleTables = floor === 'all' ? tables : tables.filter((t) => !!t.activeSessionId === (floor === 'open'))
  const selected = tablesView
    ? requestedTable ? visibleTables.find((t) => t.tableId === requestedTable) : visibleTables[0]
    : undefined
  const tableId = selected?.tableId
  const readBill = useMemo(() => !tableId ? null : async () => {
    const bill = await getFrontCounterTable(tableId, scope)
    if (bill.tableId !== tableId || (restaurantId && bill.restaurantId !== restaurantId)) {
      throw new Error('This bill no longer matches the selected table. Please refresh.')
    }
    return bill
  }, [restaurantId, scope, tableId])
  const details = useCounterFeed(readBill, revision)
  const outOfSync = !!selected && !!details.data && !sameTableBalance(selected, details.data)
  const bill = { ...details, readOnly: details.readOnly || outOfSync, outOfSync }

  const { groups, counts } = useMemo(() => {
    const filtered = orders.filter((order) => type === 'all' || (order.orderType === 'DineIn') === (type === 'dineIn'))
    const byQueue = (key: FrontCounterQueue) => filtered.filter((order) => matchesFrontCounterQueue(order, key, businessDate))
    const counts = Object.fromEntries(queues.map((key) => [key, byQueue(key).length])) as Record<FrontCounterQueue, number>
    return { counts, groups: buildPickupDateGroups(byQueue(queue), businessDate) }
  }, [businessDate, orders, queue, type])

  const selectedOrder = requestedOrder
    ? groups.flatMap((group) => group.orders).find((order) => order.id === requestedOrder)
    : groups[0]?.orders[0]
  // After a pickup leaves the queue, return to the list. A stale link should never select
  // another customer's bill for the operator.
  useEffect(() => {
    if (!list.data || list.error) return
    const missing = tablesView ? requestedTable && !selected : requestedOrder && !selectedOrder
    if (missing) {
      const next = new URLSearchParams(params)
      next.delete(tablesView ? 'table' : 'order')
      setParams(next, { replace: true })
    }
  }, [list.data, list.error, params, requestedOrder, requestedTable, selected, selectedOrder, setParams, tablesView])

  // Use the workspace's realtime connection for both lists and the selected bill.
  // The server sends the same order events to the print station and the counter.
  const refresh = async (manual = false) => {
    const [ok, detailsOk] = await Promise.all([list.load(), tableId ? bill.load() : true])
    if (manual && ok && detailsOk) toast.success('Front counter refreshed')
  }

  return {
    scope, restaurantId, enabled, revision, tablesView, requestedTable, type, queue, change, search,
    list, orders, totalOrders, tables, selected, bill, groups, counts, refresh,
    floor, visibleTables, requestedOrder, selectedOrder,
    busy: list.refreshing || bill.refreshing, readOnly: typing || list.readOnly,
    openTable: (id: string) => {
      // Pickup also searches customer names, which the table endpoint does not match.
      if (!tablesView) search.setSearch('')
      change({ view: 'tables', table: id, floor: tablesView ? floor : '' })
    },
  }
}

export type CounterData = ReturnType<typeof useCounterData>
export type CounterRestaurant = ReturnType<typeof useCounterRestaurant>
