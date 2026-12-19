import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DashboardWidget } from '@/components/dashboard/dashboardLayout'
import { AdminDashboardPage } from './AdminDashboardPage'

const owner = vi.hoisted(() => ({ id: 'first', roles: ['PlatformOwner'] }))
const getRestaurants = vi.hoisted(() => vi.fn())
const getCurrentRestaurantTradingStatus = vi.hoisted(() => vi.fn())
const getRestaurantTables = vi.hoisted(() => vi.fn())
const getAdminOrderSummary = vi.hoisted(() => vi.fn(async () => ({
  total: 12, activeKitchen: 1, paid: 10, pendingPayment: 1, payable: 2, failedPayment: 1, revenue: [],
})))

vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ user: owner }) }))
vi.mock('@/api/auth', () => ({
  getAdminOrders: async () => ({ items: [] }),
  getAdminOrderSummary,
  getCurrentRestaurantTradingStatus,
  getRestaurantTables,
  getRestaurants,
}))
vi.mock('@/components/dashboard/DashboardCanvas', () => ({
  DashboardCanvas: ({ widgets }: { widgets: DashboardWidget[] }) => (
    <>{widgets.map((widget) => <div key={widget.id}>{widget.render()}</div>)}</>
  ),
}))
vi.mock('@/components/dashboard/WatchedMenuItemsWidget', () => ({
  WatchedMenuItemsWidget: ({ restaurantName }: { restaurantName: string }) => <span>Watching {restaurantName}</span>,
}))
vi.mock('@/components/restaurant/openingHours', async (original) => ({
  ...await original<typeof import('@/components/restaurant/openingHours')>(),
  OrderingPauseControl: ({ restaurant }: { restaurant: { name: string } }) => <span>Ordering at {restaurant.name}</span>,
  RestaurantStatusBanner: () => null,
  RestaurantOpeningHoursPanel: ({ restaurants, onDirtyChange }: {
    restaurants: { name: string }[]
    onDirtyChange: (dirty: boolean) => void
  }) => <button onClick={() => onDirtyChange(true)}>Edit hours at {restaurants[0].name}</button>,
  RestaurantSpecialCalendarPanel: ({ restaurants }: { restaurants: { name: string }[] }) =>
    <span>Calendar for {restaurants[0].name}</span>,
}))

const makeVenue = (name: string, isActive = true) => ({ id: name.toLowerCase(), name, isActive })
const venues = [makeVenue('Zinnia'), makeVenue('Alder'), makeVenue('Cedar'), makeVenue('Bridge'),
  makeVenue('Elm'), makeVenue('Archive', false)]
const stationKey = 'dineflow.globalPrintRestaurant.v1'
const dashboard = () => <MemoryRouter><AdminDashboardPage /></MemoryRouter>
const selector = () => screen.getByRole('combobox', { name: 'Primary restaurant' })

describe('Platform owner dashboard restaurant', () => {
  const scrollIntoView = HTMLElement.prototype.scrollIntoView
  beforeEach(() => {
    owner.id = 'first'
    owner.roles = ['PlatformOwner']
    getRestaurants.mockResolvedValue(venues)
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    HTMLElement.prototype.scrollIntoView = vi.fn()
  })
  afterEach(() => {
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    localStorage.clear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('selects beyond the first four, keeps platform totals and never redirects print jobs', async () => {
    const user = userEvent.setup()
    localStorage.setItem(stationKey, 'cedar')
    const { rerender } = render(dashboard())
    await screen.findByText('Watching Alder')
    expect(screen.getByText('Across all restaurants')).toBeVisible()
    expect(screen.getByText('Pending payments')).toBeVisible()
    expect(screen.getByText('2 payable · 1 failed')).toBeVisible()
    await user.click(selector())
    expect(screen.queryByRole('option', { name: /Archive/ })).toBeNull()
    await user.type(screen.getByPlaceholderText('Search restaurants...'), 'Zin')
    await user.click(screen.getByRole('option', { name: /Zinnia/ }))
    expect(selector()).toHaveTextContent('Zinnia')
    expect(screen.getByText('Watching Zinnia')).toBeVisible()
    expect(screen.getByText('Ordering at Zinnia')).toBeVisible()
    expect(screen.getByText('Calendar for Zinnia')).toBeVisible()
    expect(screen.getByText('Edit hours at Zinnia')).toBeVisible()
    expect(within(document.getElementById('dashboard-access')!).getByText('Zinnia')).toBeVisible()
    expect(getAdminOrderSummary).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(stationKey)).toBe('cedar')

    owner.id = 'second'
    rerender(dashboard())
    await screen.findByText('Watching Alder')
    owner.id = 'first'
    rerender(dashboard())
    await screen.findByText('Watching Zinnia')
  })

  it('shares a fifth restaurant independently and searches only its active table links', async () => {
    const user = userEvent.setup()
    const table = (id: string, isActive = true, qrToken: string | null = id) =>
      ({ id, tableNumber: id, isActive, capacity: 4, qrToken })
    getRestaurantTables.mockResolvedValue([table('11'), table('5', false), table('7', true, null), table('2')])
    render(dashboard())
    await screen.findByText('Watching Alder')
    await user.click(screen.getByRole('combobox', { name: 'Restaurant for menu links' }))
    await user.click(screen.getByRole('option', { name: /Zinnia/ }))
    expect(screen.getByRole('link', { name: 'Open menu' }).getAttribute('href')).toContain('/r/zinnia')
    expect(selector()).toHaveTextContent('Alder')
    expect(screen.getByText('Watching Alder')).toBeVisible()
    expect(getRestaurantTables).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Table links' }))
    const links = within(await screen.findByRole('dialog', { name: 'Table links' }))
    expect(getRestaurantTables).toHaveBeenCalledWith('zinnia')
    expect(links.getAllByRole('link').map((link) => link.getAttribute('aria-label')))
      .toEqual(['Open Table 2 menu', 'Open Table 11 menu'])
    await user.type(links.getByRole('searchbox'), '11')
    expect(links.getAllByRole('link')).toHaveLength(1)
    expect(links.getByRole('link', { name: 'Open Table 11 menu' }).getAttribute('href')).toMatch(/\/table\/11$/)
    await user.click(links.getByRole('button', { name: 'Show Table 11 QR code' }))
    const qr = within(await screen.findByRole('dialog', { name: 'Table 11 QR code' }))
    expect(qr.getByText(/\/table\/11$/)).toBeVisible()
  })

  it('protects unsaved schedule changes before switching', async () => {
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    render(dashboard())
    await user.click(await screen.findByText('Edit hours at Alder'))
    const change = async () => {
      await user.click(selector())
      await user.click(screen.getByRole('option', { name: /Bridge/ }))
    }
    await change()
    expect(selector()).toHaveTextContent('Alder')
    await change()
    expect(selector()).toHaveTextContent('Bridge')
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it('explains an unavailable choice, then disables the selector when no venue is active', async () => {
    localStorage.setItem('dineflow.dashboard.primaryRestaurant.first', 'archive')
    const user = userEvent.setup()
    render(dashboard())
    await screen.findByText('Watching Alder')
    expect(selector()).toHaveAccessibleDescription(/unavailable/)
    getRestaurants.mockResolvedValue([])
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    await screen.findByText(/No active restaurants/)
    expect(selector()).toBeDisabled()
    expect(screen.queryByText('Watching Alder')).toBeNull()
  })

  it('shows the next seven service days to staff without loading the admin directory or table links', async () => {
    owner.roles = ['Staff']
    getCurrentRestaurantTradingStatus.mockResolvedValue({
      id: 'alder', name: 'Alder', timezone: 'Australia/Adelaide',
      availability: { localNow: '2026-12-29T23:45:00' },
      specialOpeningDaysJson: JSON.stringify([
        { date: '2026-12-31', isClosed: false, note: 'Late service', windows: [{ opensAt: '17:00', closesAt: '01:00' }] },
        { date: '2027-01-01', isClosed: true, note: 'Public holiday', windows: [] },
      ]),
    })
    render(dashboard())
    await screen.findByText('Public holiday')
    const card = within(document.getElementById('dashboard-access')!)
    const days = card.getAllByRole('listitem')
    expect(days).toHaveLength(7)
    expect(days[0]).toHaveAttribute('aria-current', 'date')
    expect(days[0].querySelector('time')).toHaveAttribute('datetime', '2026-12-29')
    expect(days[2]).toHaveTextContent('17:00–01:00 next day')
    expect(days[3]).toHaveTextContent('Closed')
    expect(days[6].querySelector('time')).toHaveAttribute('datetime', '2027-01-04')
    expect(card.queryByRole('button')).toBeNull()
    expect(getRestaurants).not.toHaveBeenCalled()
    expect(getRestaurantTables).not.toHaveBeenCalled()
    expect(screen.queryByRole('link', { name: 'Open payments' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Table links' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Front counter' })).toHaveAttribute('href', '/staff/front-counter')
  })

  it('keeps the selector out of single restaurant accounts', async () => {
    owner.roles = ['RestaurantOwner']
    getRestaurants.mockResolvedValue([makeVenue('Alder')])
    render(dashboard())
    await screen.findByText('Watching Alder')
    expect(screen.queryByRole('combobox', { name: 'Primary restaurant' })).toBeNull()
  })
})
