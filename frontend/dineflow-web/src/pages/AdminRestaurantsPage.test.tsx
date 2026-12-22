import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminRestaurantsPage } from './AdminRestaurantsPage'

const api = vi.hoisted(() => ({
  getRestaurantPage: vi.fn(), getRestaurants: vi.fn(), getRestaurantTables: vi.fn(),
  getRestaurantPaymentSettings: vi.fn(), getPaymentEnvironment: vi.fn(),
}))
const owner = vi.hoisted(() => ({ id: 'owner', roles: ['PlatformOwner'] }))
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ user: owner }) }))
vi.mock('@/api/auth', async (original) => ({ ...await original<typeof import('@/api/auth')>(), ...api }))

const venues = ['Adelaide', 'Hills', 'Archived'].map((name, index) => ({
  id: name.toLowerCase(), name, address: 'Street', countryCode: 'AU', currency: 'AUD',
  isActive: index !== 2, timezone: 'Australia/Adelaide', acceptingOrders: true,
}))
const table = (number: string, active = true) => ({
  id: number, tableNumber: number, capacity: 2, isActive: active, qrToken: number,
})
function directory(query = '') {
  render(<MemoryRouter initialEntries={['/admin/restaurants' + query]}><AdminRestaurantsPage /></MemoryRouter>)
  return userEvent.setup()
}

describe('Restaurant management', () => {
  const scroll = HTMLElement.prototype.scrollIntoView
  beforeEach(() => {
    owner.roles = ['PlatformOwner']
    api.getRestaurants.mockResolvedValue(venues)
    api.getRestaurantPage.mockResolvedValue({ items: venues, totalItems: 3, totalPages: 1 })
    api.getRestaurantTables.mockResolvedValue([])
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    HTMLElement.prototype.scrollIntoView = vi.fn()
  })
  afterEach(() => {
    localStorage.clear()
    vi.unstubAllGlobals()
    vi.resetAllMocks()
    HTMLElement.prototype.scrollIntoView = scroll
  })

  it('shares the owner’s dashboard choice without reassigning the print station or offering an inactive venue', async () => {
    localStorage.setItem('dineflow.globalPrintRestaurant.v1', 'station')
    const user = directory()
    await user.click(await screen.findByRole('button', { name: 'Actions for Hills' }))
    await user.click(screen.getByRole('menuitem', { name: 'Make dashboard primary' }))
    expect(localStorage.getItem('dineflow.dashboard.primaryRestaurant.owner')).toBe('hills')
    expect(localStorage.getItem('dineflow.globalPrintRestaurant.v1')).toBe('station')
    expect(within(screen.getByRole('article', { name: 'Hills' })).getByText('Dashboard primary')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Actions for Archived' }))
    expect(screen.queryByRole('menuitem', { name: 'Make dashboard primary' })).toBeNull()
  })

  it('opens just one payments dialog for a venue outside the current results and retries a failed request', async () => {
    api.getRestaurantPage.mockResolvedValue({ items: [venues[0]], totalItems: 1, totalPages: 1 })
    api.getRestaurantPaymentSettings.mockRejectedValueOnce(new Error('Offline')).mockResolvedValue({
      stripeRestrictions: [], currency: 'AUD', orderPlatformFeePercent: 0, oneTimePlatformFeeCents: 0,
      oneTimePlatformFeeStatus: 'NotRequired', stripeConnectStatus: 'Ready',
    })
    api.getPaymentEnvironment.mockResolvedValue({ mode: 'Test' })
    const user = directory('?q=Adelaide&payments=hills')
    const dialog = within(await screen.findByRole('dialog', { name: 'Hills payments' }))
    await user.click(await dialog.findByRole('button', { name: 'Retry' }))
    expect(await dialog.findByText('Stripe Connect')).toBeVisible()
    expect(api.getRestaurantPaymentSettings.mock.calls).toEqual([['hills'], ['hills']])
    await user.keyboard('{Escape}')
    expect(screen.getByRole('textbox', { name: 'Search restaurants' })).toHaveValue('Adelaide')
  })

  it('limits restaurant admins to their venue and leaves owner-only actions out of their menu', async () => {
    owner.roles = ['Admin']
    api.getRestaurants.mockResolvedValue([venues[0]])
    const user = directory()
    await waitFor(() => expect(api.getRestaurantTables).toHaveBeenCalledWith('adelaide'))
    expect(screen.queryByRole('combobox', { name: /table management/ })).toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Restaurants' }))
    expect(screen.queryByRole('button', { name: 'Create restaurant' })).toBeNull()
    await user.click(await screen.findByRole('button', { name: 'Actions for Adelaide' }))
    expect(screen.getByRole('menuitem', { name: 'Edit restaurant' })).toBeVisible()
    expect(screen.queryByRole('menuitem', { name: /Delete restaurant|Make dashboard primary/ })).toBeNull()
  })

  it('keeps the selected restaurant and its table actions together when a previous request resolves late', async () => {
    let resolveFirst!: (rows: unknown[]) => void
    api.getRestaurantTables
      .mockReturnValueOnce(new Promise<unknown[]>((resolve) => { resolveFirst = resolve }))
      .mockResolvedValueOnce([table('H2'), table('H1')])
    const user = directory('?section=tables&restaurant=adelaide')
    await waitFor(() => expect(api.getRestaurantTables).toHaveBeenCalledWith('adelaide'))
    await user.click(screen.getByRole('combobox', { name: /table management/ }))
    await user.click(screen.getByRole('option', { name: /Hills/ }))
    await screen.findByRole('button', { name: 'Edit table H1' })
    await act(async () => resolveFirst([table('Other')]))
    expect(screen.queryByRole('button', { name: 'Edit table Other' })).toBeNull()
    expect(screen.getAllByRole('article').map((row) => row.getAttribute('aria-label'))).toEqual(['Table H1', 'Table H2'])
    await user.click(screen.getByRole('button', { name: 'Open QR access for H1' }))
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toMatch(/\/table\/H1$/)
  })
})
