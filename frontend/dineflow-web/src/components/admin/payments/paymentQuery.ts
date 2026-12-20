import type { AdminOrderListParams, AdminRefundListParams, AdminRefundRequestListParams } from '@/api/auth'
import { orderStatusOptions } from '@/components/orders/OrderStatusBadge'
import { paymentStatusOptions } from '@/components/orders/PaymentStatusBadge'
import {
  adminOrderSortKeys, getAdminOrderArrayValue, getAdminOrderPage, getAdminOrderPageSize,
} from '@/lib/adminOrderManagement'
import { payablePaymentStatuses } from '@/lib/orderStats'
import { normalizePaymentSearch } from '@/lib/paymentSearch'

export const views = ['orders', 'requests', 'history'] as const
export const refundStatuses = ['Pending', 'Succeeded', 'Failed'] as const
export const requestStatuses = ['Pending', 'Processing', 'Approved', 'Rejected', 'Cancelled'] as const
export const orderTypes = ['DineIn', 'Takeaway', 'Scheduled'] as const
export const payableStatuses: readonly string[] = payablePaymentStatuses

function readDate(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return ''
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : ''
}

export function readPaymentQuery(params: URLSearchParams, platform: boolean) {
  const allowed = getAdminOrderArrayValue
  const payable = allowed(params.get('payable'), ['yes', 'no'] as const, 'no')
  const status = allowed(params.get('payment'), ['all', ...paymentStatusOptions] as const, 'all')
  return {
    view: allowed(params.get('view'), views, 'orders'),
    restaurant: platform ? params.get('restaurant') || 'all' : 'all',
    q: normalizePaymentSearch(params.get('q') ?? '').trim(),
    from: readDate(params.get('from')),
    to: readDate(params.get('to')),
    payable,
    payment: payable === 'yes' && !payableStatuses.includes(status) ? 'all' as const : status,
    orderStatus: allowed(params.get('orderStatus'), ['all', ...orderStatusOptions] as const, 'all'),
    orderType: allowed(params.get('orderType'), ['all', ...orderTypes] as const, 'all'),
    requestStatus: allowed(params.get('requestStatus'), ['all', ...requestStatuses] as const, 'Pending'),
    refundStatus: allowed(params.get('refundStatus'), ['all', ...refundStatuses] as const, 'all'),
    sortBy: allowed(params.get('sortBy'), adminOrderSortKeys, 'createdAt'),
    direction: allowed(params.get('direction'), ['asc', 'desc'] as const, 'desc'),
    page: getAdminOrderPage(params.get('page')),
    pageSize: getAdminOrderPageSize(params.get('pageSize')),
  }
}

export type PaymentQuery = ReturnType<typeof readPaymentQuery>
export type PaymentView = PaymentQuery['view']
export const defaults = readPaymentQuery(new URLSearchParams(), false)
export type ChangeQuery = (changes: Partial<PaymentQuery>) => void

export function paymentSearchParams(query: PaymentQuery) {
  const next = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== defaults[key as keyof PaymentQuery]) next.set(key, String(value))
  }
  return next
}

// The form uses local calendar days. Advance by one calendar day for the exclusive
// upper bound so a daylight saving transition never loses the last hour.
function dateBoundary(value: string, end = false) {
  if (!value) return undefined
  const date = new Date(`${value}T00:00:00`)
  if (end) date.setDate(date.getDate() + 1)
  return date.toISOString()
}

/** Summary, list and CSV share the same filters and date boundaries. */
export function paymentParameters(query: PaymentQuery) {
  const common = {
    restaurantId: query.restaurant === 'all' ? undefined : query.restaurant,
    search: query.q || undefined,
    createdFromUtc: dateBoundary(query.from),
    createdToUtc: dateBoundary(query.to, true),
  }
  const page = { page: query.page, pageSize: query.pageSize }
  const newest = { ...page, sortBy: 'createdAt', sortDirection: 'desc' as const }

  if (query.view === 'requests') {
    const params: AdminRefundRequestListParams = {
      ...common, ...newest, status: query.requestStatus === 'all' ? undefined : query.requestStatus,
    }
    return { view: query.view, params } as const
  }
  if (query.view === 'history') {
    const filters = { ...common, status: query.refundStatus === 'all' ? undefined : query.refundStatus }
    const params: AdminRefundListParams = { ...filters, ...newest }
    return { view: query.view, params, filters } as const
  }
  const params: AdminOrderListParams = {
    ...common, ...page, sortBy: query.sortBy, sortDirection: query.direction,
    status: query.orderStatus === 'all' ? undefined : query.orderStatus,
    paymentStatus: query.payment === 'all' ? undefined : query.payment,
    orderType: query.orderType === 'all' ? undefined : query.orderType,
    payableOnly: query.payable === 'yes' ? true : undefined,
  }
  return { view: query.view, params } as const
}
