import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'

type Updates = Record<string, string | number | null | undefined>
type Read<T> = () => Promise<T>
type Result<T> = { read: Read<T>; data?: T; error?: string }

/** Only show a previous page while refreshing the very same set of filters and scope. */
export function useDirectoryRequest<T>(read: Read<T> | null) {
  const [result, setResult] = useState<Result<T>>()
  const [refreshing, setRefreshing] = useState(false)
  const latest = useRef<symbol | null>(null)
  const scope = useRef<Read<T> | null>(null)
  const current = result?.read === read ? result : undefined

  const load = useCallback(async () => {
    // A save can finish after navigation. A refresh from that old view must not
    // invalidate the active request, or announce a failure in the new view.
    if (!read || scope.current !== read) return
    const token = Symbol()
    latest.current = token
    setRefreshing(true)
    try {
      const data = await read()
      if (latest.current !== token) return
      setResult({ read, data })
      return true
    } catch (err) {
      if (latest.current !== token) return
      const error = err instanceof Error ? err.message : 'The request failed.'
      setResult((old) => ({ read, data: old?.read === read ? old.data : undefined, error }))
      return false
    } finally {
      if (latest.current === token) setRefreshing(false)
    }
  }, [read])

  useEffect(() => {
    if (!read) return
    scope.current = read
    const timer = window.setTimeout(() => void load(), 0)
    return () => {
      scope.current = null
      latest.current = null
      window.clearTimeout(timer)
    }
  }, [load, read])

  function update(map: (previous: T) => T) {
    setResult((previous) => previous?.read === read && previous.data
      ? { ...previous, data: map(previous.data) } : previous)
  }

  async function refresh(label: string) {
    const refreshed = await load()
    if (refreshed === true) toast.success(label + ' refreshed')
    if (refreshed === false) toast.error('Could not refresh ' + label.toLowerCase())
  }

  const loading = !!read && !current
  return {
    data: current?.data, error: current?.error, loading, busy: loading || (!!read && refreshing),
    readOnly: !current?.data || !!current?.error, load, refresh, update,
  }
}

export const pageSizes = [10, 20, 50]

export function option<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
  return options.find((key) => key === value) ?? fallback
}

export function useDirectoryParams(replaceByDefault: boolean) {
  const [params, setParams] = useSearchParams()
  const query = params.get('q')?.trim() ?? ''
  const [draft, setDraft] = useState({ source: query, text: query })
  if (draft.source !== query) setDraft({ source: query, text: query })
  const search = draft.source === query ? draft.text : query
  const setSearch = (text: string) => setDraft({ source: query, text })
  const requestedPage = Number(params.get('page'))
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1
  const size = Number(params.get('pageSize'))
  const pageSize = pageSizes.includes(size) ? size : 10
  const direction: 'asc' | 'desc' = params.get('direction') === 'desc' ? 'desc' : 'asc'
  const change = useCallback((updates: Updates, replace = replaceByDefault) => {
    setParams((previous) => {
      const next = new URLSearchParams(previous)
      for (const [key, value] of Object.entries(updates)) {
        if (value == null || value === '') next.delete(key)
        else next.set(key, String(value))
      }
      return next
    }, { replace })
  }, [replaceByDefault, setParams])

  const typing = search.trim() !== query
  useEffect(() => {
    if (!typing) return
    const timer = window.setTimeout(() => change({ q: search.trim(), page: null }, true), 275)
    return () => window.clearTimeout(timer)
  }, [change, search, typing])

  function filter(updates: Updates) {
    if ('q' in updates) setSearch(String(updates.q || ''))
    change({ page: null, ...updates })
  }
  return {
    params, page, pageSize, direction, query, search, setSearch, typing, change, filter,
    paginate: (value: number) => change({ page: value === 1 ? null : value }, false),
    resize: (value: number) => filter({ pageSize: value === 10 ? null : value }),
  }
}

export type DirectoryParams = ReturnType<typeof useDirectoryParams>

export function usePageBounds({ change, page }: DirectoryParams, totalPages?: number) {
  useEffect(() => {
    if (totalPages !== undefined && page > Math.max(1, totalPages)) {
      change({ page: totalPages > 1 ? totalPages : null }, true)
    }
  }, [change, page, totalPages])
}
