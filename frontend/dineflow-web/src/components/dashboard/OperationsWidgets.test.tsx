import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adjustMenuItemStock, getWatchedMenuItems, type AdminOrder, type WatchedMenuItem } from '@/api/auth'
import { RecentOrdersWidget } from './RecentOrdersWidget'
import { WatchedMenuItemsWidget } from './WatchedMenuItemsWidget'

vi.mock('@/api/auth', () => ({
  adjustMenuItemStock: vi.fn(),
  getWatchedMenuItems: vi.fn(),
}))

const order = {
  id: 'first', orderNumber: 'ORD-1 & 2', restaurantName: 'Central', orderType: 'DineIn', tableNumber: '11', pickupNumber: 7,
  status: 'Pending', paymentStatus: 'Paid', paymentMethod: 'Online', currency: 'AUD', totalAmount: 12.39,
  createdAt: '2026-12-19T06:48:00Z',
} as AdminOrder

describe('Recent orders', () => {
  it('links the exact order, shows the table, and distinguishes a paid order awaiting acceptance', () => {
    render(<MemoryRouter>
      <RecentOrdersWidget recentOrders={[order]} loading={false} failed={false} isStaff={false} />
    </MemoryRouter>)
    expect(screen.getByRole('link', { name: order.orderNumber })).toHaveAttribute('href', '/admin/orders?q=ORD-1%20%26%202')
    expect(screen.getByText('Central · Table 11')).toBeVisible()
    expect(screen.getByText('Awaiting acceptance')).toBeVisible()
    expect(screen.getByText('Paid')).toBeVisible()
    expect(screen.getByRole('listitem').querySelector('time')).toHaveAttribute('datetime', order.createdAt)
  })

  it('keeps staff inside their order workspace, without links to admin orders or payments', () => {
    render(<MemoryRouter>
      <RecentOrdersWidget recentOrders={[order]} loading={false} failed={false} isStaff />
    </MemoryRouter>)
    expect(screen.getByText(order.orderNumber)).toBeVisible()
    expect(screen.getByText('Dine in · #11-007')).toBeVisible()
    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(screen.getByRole('link', { name: 'Open staff orders' })).toHaveAttribute('href', '/staff/orders')
  })
})

const dish = (name: string, stockQuantity: number): WatchedMenuItem => ({
  id: name, name, categoryName: 'Snacks', price: 8, restaurantId: 'central', isAvailable: true,
  stockQuantity, isSoldOut: stockQuantity === 0,
})
const watched = (refreshVersion = 0) => <MemoryRouter>
  <WatchedMenuItemsWidget restaurantId="central" restaurantName="Central" currency="AUD" refreshVersion={refreshVersion} />
</MemoryRouter>

describe('Watched menu items', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    vi.mocked(getWatchedMenuItems).mockResolvedValue([dish('Bread', 0), dish('Toast', 5)])
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('keeps pending rows independent and displays the server quantity after simultaneous sales', async () => {
    const user = userEvent.setup()
    type StockResponse = Awaited<ReturnType<typeof adjustMenuItemStock>>
    let resolveFirst!: (response: StockResponse) => void
    const first = new Promise<StockResponse>((resolve) => { resolveFirst = resolve })
    vi.mocked(adjustMenuItemStock).mockReturnValueOnce(first).mockResolvedValueOnce({
      itemId: 'Toast', message: 'Saved', stockQuantity: 2, isSoldOut: false,
    })
    const { rerender } = render(watched())
    const increase = await screen.findByRole('button', { name: 'Increase Bread stock' })
    expect(screen.getByRole('button', { name: 'Decrease Bread stock' })).toBeDisabled()
    await user.click(increase)
    await user.click(screen.getByRole('button', { name: 'Decrease Toast stock' }))
    expect(adjustMenuItemStock).toHaveBeenCalledWith('Bread', 1)
    expect(adjustMenuItemStock).toHaveBeenCalledWith('Toast', -1)
    expect(increase).toBeDisabled()
    vi.mocked(getWatchedMenuItems).mockResolvedValueOnce([dish('Bread', 1), dish('Toast', 3)])
    rerender(watched(1))
    expect(getWatchedMenuItems).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('Toast stock')).toHaveTextContent('2')
    await act(async () => resolveFirst({ itemId: 'Bread', message: 'Saved', stockQuantity: 1, isSoldOut: false }))
    expect(getWatchedMenuItems).toHaveBeenCalledTimes(2)
    expect(await screen.findByRole('button', { name: 'Increase Bread stock' })).toBeEnabled()
    expect(screen.getByLabelText('Toast stock')).toHaveTextContent('3')
    expect(screen.getByLabelText('Bread stock')).toHaveTextContent('1')
    expect(screen.getAllByText('Low stock')).toHaveLength(2)
  })

  it('allows a load retry and keeps the old count if a stock update fails', async () => {
    const user = userEvent.setup()
    vi.mocked(getWatchedMenuItems).mockRejectedValueOnce(new Error('Offline'))
    vi.mocked(adjustMenuItemStock).mockRejectedValueOnce(new Error('Request failed'))
    render(watched())
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    const button = await screen.findByRole('button', { name: 'Increase Toast stock' })
    await user.click(button)
    await waitFor(() => expect(button).toBeEnabled())
    expect(screen.getByLabelText('Toast stock')).toHaveTextContent('5')
    expect(screen.getByRole('link', { name: 'Manage menu' })).toHaveAttribute('href', '/admin/menu?restaurant=central')
  })
})
