import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import {
  downloadReportLogsCsv, getActivityLogs, getActivitySummary, getAuditLogs,
  getOrderEventLogs, getPaymentEventLogs, getReportPolicy, getRestaurants,
} from '@/api/auth'
import { defaults, readReportQuery, reportFilters, reportSearchParams, type ReportQuery } from './reportQuery'

export function useReportQuery(platform: boolean) {
  const [params, setParams] = useSearchParams()
  const query = useMemo(() => readReportQuery(params, platform), [params, platform])
  const { section, q, type } = query
  const [draft, setDraft] = useState({ section, original: q, originalType: type, q, type })
  if (draft.section !== section || draft.original !== q || draft.originalType !== type) {
    setDraft({ section, original: q, originalType: type, q, type })
  }
  const typing = draft.q.trim() !== q || draft.type.trim() !== type
  const edit = (fields: Partial<Pick<ReportQuery, 'q' | 'type'>>) => setDraft({ ...draft, ...fields })

  const change = useCallback((updates: Partial<ReportQuery>) => {
    setParams(reportSearchParams({ ...query, page: 1, ...updates }), { replace: true })
  }, [query, setParams])

  useEffect(() => {
    if (!typing) return
    const timer = window.setTimeout(() => change({ q: draft.q.trim(), type: draft.type.trim() }), 300)
    return () => window.clearTimeout(timer)
  }, [change, draft, typing])

  const reset = () => {
    edit({ q: '', type: '' })
    change({ ...defaults, section, pageSize: query.pageSize })
  }
  return { query, change, draft, edit, typing, reset }
}

type Load<T> = (signal: AbortSignal) => Promise<T>

/** Each panel can be retried independently. A cancelled response must never replace the active venue. */
function useReportResource<T>(load: Load<T> | null, revision = 0) {
  const [attempt, setAttempt] = useState(0)
  const [snapshot, setSnapshot] = useState<{
    load: Load<T>
    attempt: number
    revision: number
    data?: T
    error?: string
  }>()
  const current = snapshot?.load === load ? snapshot : undefined
  const loading = !!load && (current?.revision !== revision || current.attempt !== attempt)

  useEffect(() => {
    if (!load) return
    const controller = new AbortController()
    const { signal } = controller
    load(signal).then((data) => {
      if (!signal.aborted) setSnapshot({ load, attempt, revision, data })
    }).catch((error) => {
      if (signal.aborted) return
      setSnapshot({ load, attempt, revision, error: error instanceof Error ? error.message : 'Could not load report data.' })
    })
    return () => controller.abort()
  }, [load, attempt, revision])

  return {
    data: current?.data, loading, error: loading ? undefined : current?.error,
    retry: () => setAttempt((value) => value + 1),
  }
}

const loadVenues = () => getRestaurants()
const loadPolicy = (signal: AbortSignal) => getReportPolicy({ signal })

export function useReportContext(restaurant: string, platform: boolean, assignedId?: string | null) {
  const venues = useReportResource(loadVenues)
  const policy = useReportResource(loadPolicy)
  const venueId = platform ? restaurant : assignedId
  const selected = venues.data?.find(({ id }) => id === venueId)
    ?? (!platform && venues.data?.length === 1 ? venues.data[0] : undefined)
  // The platform summary uses UTC across all restaurants, even if only one exists.
  const global = platform && !restaurant
  const timeZone = useMemo(() => {
    if (global || !selected?.timezone) return 'UTC'
    try {
      new Intl.DateTimeFormat('en-AU', { timeZone: selected.timezone })
      return selected.timezone
    } catch {
      return 'UTC'
    }
  }, [global, selected])
  const waitingForZone = !global && venues.loading
  const missingZone = !global && !venues.loading && !selected
  return { venues, policy, selected, timeZone, waitingForZone, missingZone }
}

export function useDailySummary({ section, restaurant }: ReportQuery, revision: number) {
  const load = useCallback((signal: AbortSignal) => getActivitySummary(restaurant || undefined, { signal }), [restaurant])
  return useReportResource(section === 'activity' ? load : null, revision)
}

async function loadRows(input: ReturnType<typeof reportFilters>, query: ReportQuery, signal: AbortSignal) {
  const page = { page: query.page, pageSize: query.pageSize }
  switch (input.section) {
    case 'activity':
      return { section: input.section, page: await getActivityLogs({ ...input.filters, ...page }, { signal }) } as const
    case 'audit':
      return { section: input.section, page: await getAuditLogs({ ...input.filters, ...page }, { signal }) } as const
    case 'orders':
      return { section: input.section, page: await getOrderEventLogs({ ...input.filters, ...page }, { signal }) } as const
    case 'payments':
      return { section: input.section, page: await getPaymentEventLogs({ ...input.filters, ...page }, { signal }) } as const
  }
}

export type ReportRows = Awaited<ReturnType<typeof loadRows>>

export function useReportRows(
  { query, change }: ReturnType<typeof useReportQuery>,
  { timeZone, waitingForZone, missingZone }: ReturnType<typeof useReportContext>,
  revision: number,
) {
  const invalidRange = !!query.from && !!query.to && query.from > query.to
  const zoneRequired = !!query.from || !!query.to
  const blocked = invalidRange || (zoneRequired && (missingZone || waitingForZone))
  const input = useMemo(() => reportFilters(query, timeZone), [query, timeZone])
  const load = useCallback((signal: AbortSignal) => loadRows(input, query, signal), [input, query])
  const rows = useReportResource(blocked ? null : load, revision)
  const lastPage = Math.max(1, rows.data?.page.totalPages ?? 1)
  const outOfRange = !!rows.data && query.page > lastPage

  useEffect(() => {
    if (outOfRange) change({ page: lastPage })
  }, [change, lastPage, outOfRange])

  return {
    ...rows, input, invalidRange,
    loading: rows.loading || outOfRange || (!invalidRange && zoneRequired && waitingForZone),
    data: outOfRange ? undefined : rows.data,
    error: invalidRange
      ? 'The start date must be on or before the end date.'
      : zoneRequired && missingZone
        ? 'The restaurant time zone is unavailable. Reload restaurants or clear the dates.'
        : rows.error,
  }
}

export function useReportExport({ section, filters }: ReturnType<typeof reportFilters>) {
  const [exporting, setExporting] = useState(false)
  const notice = { id: 'report-export', position: 'bottom-right' } as const
  const exportCsv = async () => {
    setExporting(true)
    try {
      const result = await downloadReportLogsCsv(section, filters)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(result.blob)
      link.download = `${section}-report-${new Date().toISOString().slice(0, 10)}.csv`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(link.href)
      if (result.truncated) {
        toast.warning(`CSV exported with the first ${result.rowLimit.toLocaleString('en-AU')} matching rows`, {
          ...notice,
          description: 'Narrow the filters and export again for the remaining records.',
        })
      } else {
        toast.success('CSV exported', notice)
      }
    } catch (error) {
      toast.error('Could not export CSV', {
        ...notice,
        description: error instanceof Error ? error.message : 'Report export failed.',
      })
    } finally {
      setExporting(false)
    }
  }
  return { exporting, exportCsv }
}
