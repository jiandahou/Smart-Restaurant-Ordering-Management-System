import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivityLog, AuditLog, PaymentEventLog } from '@/api/auth'
import { formatMinorCurrency, shortReportId } from '@/lib/reportActivity'
import { AdminReportsPage } from './AdminReportsPage'

const api = vi.hoisted(() => ({
  getRestaurants: vi.fn(), getReportPolicy: vi.fn(), getActivitySummary: vi.fn(), getActivityLogs: vi.fn(),
  getOrderEventLogs: vi.fn(), getPaymentEventLogs: vi.fn(), getAuditLogs: vi.fn(), downloadReportLogsCsv: vi.fn(),
}))
const user = vi.hoisted(() => ({ roles: ['PlatformOwner'], restaurantId: 'venue' }))
const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), success: vi.fn() }))

vi.mock('@/api/auth', async (original) => ({ ...await original<typeof import('@/api/auth')>(), ...api }))
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ user }) }))
vi.mock('sonner', () => ({ toast }))

const timestamp = '2026-10-03T14:32:00Z'
const venue = { id: 'venue', name: 'Harbour & Hearth', timezone: 'Australia/Adelaide' }
const activity: ActivityLog = {
  id: 'event', restaurantId: venue.id, restaurantName: venue.name, restaurantTimeZone: venue.timezone,
  occurredAt: timestamp, category: 'Payment', severity: 'Success', eventType: 'payment.succeeded',
  actionLabel: 'Payment received', actorType: 'Provider', actorName: 'Stripe', actorRoles: null,
  source: 'Webhook', description: 'received a card payment.', subjectType: 'Order', subjectId: 'order',
  subjectLabel: 'ORD-11', orderId: 'order', orderNumber: 'ORD-11', paymentId: 'payment', status: 'Paid',
  amountCents: 1250, currency: 'AUD', correlationId: 'internal-event', technicalJson: '{"event":"private"}',
}
const audit: AuditLog = {
  id: 'audit', restaurantId: venue.id, createdAt: timestamp, actorEmail: 'avery@example.test',
  actorUserId: 'user', actorType: 'User', actorRoles: 'RestaurantOwner', source: 'Admin',
  correlationId: 'internal-audit', action: 'MenuItem.Updated', summary: 'Stock changed', entityType: 'Menu',
  entityId: 'item', beforeJson: '{"stock":12}', afterJson: '{"stock":8}', ipAddress: null, userAgent: null,
}
const summary = {
  timeZone: venue.timezone, activityCountToday: 38, completedOrdersToday: 15, failedPaymentsToday: 1,
  ordersAwaitingAcceptance: 4, ordersOverdueForAcceptance: 2, longestAcceptanceWaitMinutes: 16,
  refundsSucceededToday: [], paymentsReceivedToday: [
    { amountCents: 12000, count: 8, currency: 'AUD' }, { amountCents: 3600, count: 2, currency: 'USD' },
  ],
}
const page = <T,>(items: T[]) => ({ items, totalItems: items.length, totalPages: 1, page: 1, pageSize: 20 })
const show = (query = '') => render(
  <MemoryRouter initialEntries={['/admin/reports' + query]}><AdminReportsPage /></MemoryRouter>,
)
const button = (name: string) => screen.getByRole('button', { name })
const loaded = () => screen.findByRole('button', { name: 'Payment received' })
const scroll = HTMLElement.prototype.scrollIntoView

beforeEach(() => {
  vi.resetAllMocks()
  user.roles = ['PlatformOwner']
  api.getRestaurants.mockResolvedValue([venue])
  api.getReportPolicy.mockResolvedValue({
    maxExportRows: 5000, auditRetentionDays: 365, orderEventRetentionDays: 90, paymentEventRetentionDays: 180,
    logsAreImmutable: true, sensitiveTechnicalDetailsRequirePlatformOwner: true,
    retentionEnforcementConfigured: true, restoreDrillAgeDays: null,
  })
  api.getActivityLogs.mockResolvedValue(page([activity]))
  api.getAuditLogs.mockResolvedValue(page([audit]))
  api.getActivitySummary.mockResolvedValue(summary)
  api.getOrderEventLogs.mockResolvedValue(page([]))
  api.getPaymentEventLogs.mockResolvedValue(page([]))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  HTMLElement.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  HTMLElement.prototype.scrollIntoView = scroll
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Admin reports', () => {
  it('keeps the venue-wide daily summary separate from filtered activity and its local date range', async () => {
    show('?restaurant=venue&category=Payment&actor=Provider&outcome=success&from=2026-10-04&to=2026-10-04')
    await loaded()
    expect(api.getActivityLogs).toHaveBeenCalledTimes(1)
    expect(api.getActivityLogs.mock.calls[0][0]).toMatchObject({
      category: 'Payment', actorType: 'Provider', outcome: 'success', restaurantId: 'venue',
      createdFrom: '2026-10-03T14:30:00.000Z', createdTo: '2026-10-04T13:29:59.999Z',
    })
    expect(api.getActivitySummary).toHaveBeenCalledWith('venue', expect.anything())
    expect(screen.getByText('2 overdue')).toBeVisible()
    for (const total of summary.paymentsReceivedToday) {
      expect(screen.getByText(formatMinorCurrency(total.amountCents, total.currency), { normalizer: (text) => text.trim() })).toBeVisible()
    }
    expect(screen.getByRole('link', { name: 'ORD-11' })).toHaveAttribute('href', '/admin/orders?q=ORD-11')
    await userEvent.click(button('Remove Payment'))
    expect(api.getActivitySummary).toHaveBeenCalledTimes(1)
  })

  it('uses UTC for all venues, retains shared filters and replaces tab-specific ones', async () => {
    const actor = userEvent.setup()
    show('?q=order&category=Order&from=2026-10-04')
    await loaded()
    expect(api.getActivityLogs.mock.calls[0][0].createdFrom).toBe('2026-10-04T00:00:00.000Z')
    await actor.click(screen.getByRole('tab', { name: 'Orders' }))
    await screen.findByText('No matching records')
    const params = api.getOrderEventLogs.mock.calls[0][0]
    expect(params).toMatchObject({ search: 'order', createdFrom: '2026-10-04T00:00:00.000Z', page: 1 })
    expect(params).not.toHaveProperty('category')
    expect(api.getPaymentEventLogs).not.toHaveBeenCalled()
  })

  it('restricts raw records to platform owners and uses the assigned venue for dates', async () => {
    user.roles = ['RestaurantOwner']
    show('?restaurant=other&from=2026-10-04')
    await userEvent.click(await loaded())
    expect(api.getActivityLogs.mock.calls[0][0]).toMatchObject({
      restaurantId: undefined, createdFrom: '2026-10-03T14:30:00.000Z',
    })
    expect(screen.queryByRole('combobox', { name: 'Filter reports by restaurant' })).not.toBeInTheDocument()
    expect(screen.queryByText('Technical details')).not.toBeInTheDocument()
    expect(screen.queryByText('Correlation ID')).not.toBeInTheDocument()
  })

  it('shows both audit snapshots on demand and uses the exact action as a filter', async () => {
    const actor = userEvent.setup()
    show('?section=audit')
    await actor.click(await screen.findByRole('button', { name: 'Menu item updated' }))
    expect(screen.getByText(audit.action)).toBeVisible()
    await actor.click(button('Technical details'))
    const dialog = screen.getByRole('dialog', { name: 'Technical details' })
    expect(dialog).toHaveTextContent('"stock": 12')
    expect(dialog).toHaveTextContent('"stock": 8')
    await actor.keyboard('{Escape}')
    await actor.click(button('Filter by this event'))
    await waitFor(() => expect(api.getAuditLogs.mock.lastCall?.[0].action).toBe(audit.action))
    expect(api.getActivitySummary).not.toHaveBeenCalled()
  })

  it('labels refund events without an order number and keeps their exact key for filtering', async () => {
    const refund: PaymentEventLog = {
      id: 'provider-record', restaurantId: venue.id, orderNumber: null, orderId: null, createdAt: timestamp,
      actorUserId: null, actorDisplayName: null, actorRoles: null, actorType: 'Provider', source: 'Webhook',
      correlationId: null, provider: 'Stripe', paymentRefundId: 'refund-reference-12345678', paymentId: 'payment',
      providerEventId: 'event', eventType: 'refund_request.approved', status: 'Approved', message: 'Approved', dataJson: null,
    }
    api.getPaymentEventLogs.mockResolvedValue(page([refund]))
    show('?section=payments')
    const toggle = await screen.findByRole('button', { name: 'Refund request approved' })
    expect(toggle).toHaveAttribute('title', refund.eventType)
    expect(screen.getByText(shortReportId(refund.paymentRefundId))).toBeVisible()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    await userEvent.click(toggle)
    expect(screen.getByText(refund.eventType)).toBeVisible()
    expect(button('Copy refund id')).toBeEnabled()
    await userEvent.click(button('Filter by this event'))
    await waitFor(() => expect(api.getPaymentEventLogs.mock.lastCall?.[0].eventType).toBe(refund.eventType))
  })

  it('shows the affected item and a single copy action when the activity subject is the order', async () => {
    const subjectId = 'menu-item-12345678'
    api.getActivityLogs.mockResolvedValue(page([activity, {
      ...activity, id: 'item-edit', actionLabel: 'Item updated', category: 'Menu', subjectType: 'MenuItem',
      subjectId, subjectLabel: subjectId, orderId: null, orderNumber: null, paymentId: null, amountCents: null,
    }]))
    show()
    await userEvent.click(await loaded())
    expect(button('Copy order id')).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Copy subject id' })).not.toBeInTheDocument()
    expect(screen.getByText('Menu item')).toBeVisible()
    expect(screen.getByText(shortReportId(subjectId))).toBeVisible()
    await userEvent.click(button('Item updated'))
    expect(button('Copy subject id')).toBeEnabled()
  })

  it('identifies the parent payment when a refund activity has no separate refund reference', async () => {
    api.getActivityLogs.mockResolvedValue(page([{
      ...activity, category: 'Refund', actionLabel: 'Refund requested', orderId: null, orderNumber: null,
      subjectType: 'Refund', subjectId: 'payment', subjectLabel: 'payment', correlationId: 'payment',
    }]))
    show()
    await userEvent.click(await screen.findByRole('button', { name: 'Refund requested' }))
    expect(screen.getByText('Payment')).toBeVisible()
    expect(button('Copy payment id')).toBeEnabled()
    expect(screen.queryByText('Correlation ID')).not.toBeInTheDocument()
  })

  it('keeps the list and policy available if the daily summary fails', async () => {
    api.getActivitySummary.mockRejectedValueOnce(new Error('Offline'))
    show()
    await loaded()
    expect(button('Export CSV')).toBeEnabled()
    expect(screen.getByText(/5,000 rows/)).toBeVisible()
    await userEvent.click(button('Retry summary'))
    await screen.findByText('2 overdue')
    expect(api.getActivityLogs).toHaveBeenCalledTimes(1)
  })

  it('does not fetch or export an inverted date range and recovers on reset', async () => {
    show('?section=audit&from=2026-12-10&to=2026-12-01')
    const clear = await screen.findByRole('button', { name: 'Clear dates' })
    expect(api.getAuditLogs).not.toHaveBeenCalled()
    expect(button('Export CSV')).toBeDisabled()
    await userEvent.click(clear)
    await screen.findByText('Menu item updated')
    expect(button('Export CSV')).toBeEnabled()
  })

  it('discards a late result after a tab change', async () => {
    let resolve!: (value: ReturnType<typeof page<ActivityLog>>) => void
    api.getActivityLogs.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    show()
    const { signal } = api.getActivityLogs.mock.calls[0][1]
    await userEvent.click(screen.getByRole('tab', { name: 'Audit' }))
    await screen.findByText('Menu item updated')
    expect(signal.aborted).toBe(true)
    await act(async () => resolve(page([activity])))
    expect(button('Menu item updated')).toBeVisible()
    expect(screen.queryByText('Payment received')).not.toBeInTheDocument()
  })

  it('uses the active filters for the full CSV and announces server truncation', async () => {
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const revoke = vi.fn()
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = () => 'blob:report'
      static revokeObjectURL = revoke
    })
    api.downloadReportLogsCsv.mockResolvedValue({ blob: new Blob(['report']), truncated: true, rowLimit: 5000 })
    show('?section=audit&restaurant=venue&type=MenuItem.Updated&pageSize=50&q=Garlic')
    await screen.findByText('Menu item updated')
    await userEvent.click(button('Export CSV'))
    const exported = api.downloadReportLogsCsv.mock.calls[0]
    expect(exported[0]).toBe('audit')
    expect(exported[1]).toMatchObject({ action: audit.action, restaurantId: venue.id, search: 'Garlic' })
    expect(exported[1]).not.toHaveProperty('pageSize')
    expect(exported[1]).not.toHaveProperty('page')
    expect(download).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledWith('blob:report')
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('5,000'), expect.anything())
  })
})
