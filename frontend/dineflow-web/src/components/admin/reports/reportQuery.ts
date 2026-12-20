import type { ActivityLogListParams, ReportLogListParams } from '@/api/auth'
import { getAdminOrderArrayValue, getAdminOrderPage, getAdminOrderPageSize } from '@/lib/adminOrderManagement'
import { readCalendarDate } from '@/lib/calendarDate'
import { toUtcDateBoundary } from '@/lib/reportActivity'

export const sections = ['activity', 'audit', 'orders', 'payments'] as const
export type ReportSection = typeof sections[number]
export const categories = ['Order', 'Payment', 'Refund', 'Account', 'User', 'Restaurant', 'Menu', 'System'] as const
export const actors = {
  User: 'Staff and administrators', Customer: 'Customers', Automation: 'DineFlow automation',
  Provider: 'Payment providers', System: 'System',
}
export const outcomes = { success: 'Successful', warning: 'Warnings', failed: 'Failed' }
export const searchLimit = 200

export function readReportQuery(params: URLSearchParams, platform: boolean) {
  const section = getAdminOrderArrayValue(params.get('section'), sections, 'activity')
  const activity = section === 'activity'
  const allowed = <T extends string>(key: string, options: readonly T[]): T | '' => {
    const value = params.get(key)
    return activity && options.includes(value as T) ? value as T : ''
  }
  const page = getAdminOrderPage(params.get('page'))
  return {
    section,
    restaurant: platform ? params.get('restaurant') || '' : '',
    q: (params.get('q') ?? '').slice(0, searchLimit).trim(),
    category: allowed('category', categories),
    actor: allowed('actor', Object.keys(actors) as (keyof typeof actors)[]),
    outcome: allowed('outcome', Object.keys(outcomes) as (keyof typeof outcomes)[]),
    type: activity ? '' : (params.get('type') ?? '').trim(),
    from: readCalendarDate(params.get('from')),
    to: readCalendarDate(params.get('to')),
    page: page <= 2147483647 ? page : 1,
    pageSize: getAdminOrderPageSize(params.get('pageSize')),
  }
}

export type ReportQuery = ReturnType<typeof readReportQuery>
export const defaults = readReportQuery(new URLSearchParams(), false)

export function reportSearchParams(query: ReportQuery) {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(query)) {
    if (value !== defaults[name as keyof ReportQuery]) params.set(name, String(value))
  }
  return params
}

// Reports use inclusive boundaries in the venue's time zone, including for CSV downloads.
export function reportFilters(query: ReportQuery, timeZone: string) {
  const shared = {
    restaurantId: query.restaurant || undefined,
    search: query.q || undefined,
    createdFrom: toUtcDateBoundary(query.from, false, timeZone),
    createdTo: toUtcDateBoundary(query.to, true, timeZone),
  }
  if (query.section === 'activity') {
    const filters: ActivityLogListParams = {
      ...shared, category: query.category || undefined, actorType: query.actor || undefined,
      outcome: query.outcome || undefined,
    }
    return { section: query.section, filters } as const
  }
  const filters: ReportLogListParams = {
    ...shared, sortBy: 'createdAt', sortDirection: 'desc',
    ...(query.section === 'audit' ? { action: query.type || undefined } : { eventType: query.type || undefined }),
  }
  return { section: query.section, filters } as const
}

/** Shift calendar dates, not 24-hour intervals. A local day can include a clock change. */
export function reportDateRange(days: number, timeZone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone,
  }).formatToParts(now)
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  const to = `${values.year}-${values.month}-${values.day}`
  const from = new Date(to)
  from.setUTCDate(from.getUTCDate() - days + 1)
  return { from: from.toISOString().slice(0, 10), to }
}
