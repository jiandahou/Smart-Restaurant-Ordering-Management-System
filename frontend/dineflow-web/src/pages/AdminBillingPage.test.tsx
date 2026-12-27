import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AdminBillingPage } from './AdminBillingPage'

const billing = vi.hoisted(() => ({
  platform: true,
  operations: vi.fn(),
  restaurants: [
    { id: 'one', name: 'Adelaide', isActive: true },
    { id: 'two', name: 'Brisbane', isActive: true },
  ],
}))

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'operator', restaurantId: billing.platform ? null : 'one' } }),
}))
vi.mock('../printing/RestaurantPrintingContext', () => ({
  useRestaurantPrinting: () => ({
    isPlatformOwner: billing.platform, printRestaurants: billing.restaurants, activeRestaurantId: 'one',
  }),
}))
vi.mock('../api/auth', async (original) => ({
  ...(await original<typeof import('../api/auth')>()),
  getRestaurantOperations: billing.operations,
}))

function renderBilling(search = '') {
  billing.operations.mockImplementation(async (id: string) => ({
    id, name: 'Billing for ' + id, billing: { model: 'None', standing: 'NotBilled' },
  }))
  render(<MemoryRouter initialEntries={['/admin/billing' + search]}><AdminBillingPage /></MemoryRouter>)
}

afterEach(() => {
  cleanup()
  localStorage.removeItem('dineflow.dashboard.primaryRestaurant.operator')
  billing.platform = true
  vi.clearAllMocks()
})

describe('restaurant scope for platform charges', () => {
  it('uses the dashboard choice independently of the print station', async () => {
    localStorage.setItem('dineflow.dashboard.primaryRestaurant.operator', 'two')
    renderBilling()
    expect(await screen.findByText('Billing for two')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Billing restaurant' })).toHaveTextContent('Brisbane')
  })

  it('honours the specific restaurant in a billing alert', async () => {
    renderBilling('?restaurantId=two')
    expect(await screen.findByText('Billing for two')).toBeInTheDocument()
  })

  it('offers no payment actions from a stale link to a missing restaurant', () => {
    renderBilling('?restaurantId=deleted')
    expect(screen.getByText(/Select a restaurant to see/)).toBeInTheDocument()
    expect(billing.operations).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /Stripe/ })).not.toBeInTheDocument()
  })

  it('keeps restaurant managers in their own shop even with a different restaurant in the link', async () => {
    billing.platform = false
    renderBilling('?restaurantId=two')
    expect(await screen.findByText('Billing for one')).toBeInTheDocument()
    expect(billing.operations).toHaveBeenCalledWith('one')
    expect(billing.operations).not.toHaveBeenCalledWith('two')
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })
})
