import { MemoryRouter } from 'react-router-dom'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AdminOrder } from '@/api/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { StaffOrdersPage } from './StaffOrdersPage'

/**
 * What a realtime order event is allowed to do to the person using the screen.
 *
 * <p>
 * Every event jumped the list back to Active — and everything counts as an event: an order updated
 * at another till, an order deleted, even the realtime connection reconnecting. Someone halfway
 * through a refund on Payment holds, or looking up an order a customer was asking about in Closed,
 * was thrown back to Active by something that had nothing to do with them. On a busy service that
 * happens repeatedly, and the person eventually stops trusting the screen to stay where they put it.
 * </p>
 */

const getStaffOrders = vi.hoisted(() => vi.fn())
const getRestaurants = vi.hoisted(() => vi.fn())
const recordCounterPayment = vi.hoisted(() => vi.fn())
const transitionAdminOrder = vi.hoisted(() => vi.fn())
const printing = vi.hoisted(() => ({ orderEventRevision: 0 }))

const restaurantId = '11111111-1111-1111-1111-111111111111'

function order(overrides: Partial<AdminOrder> = {}): AdminOrder {
  return {
    id: 'order-1',
    pendingRefundRequest: null,
    restaurantId,
    restaurantName: 'The DineFlow Kitchen',
    currency: 'AUD',
    tableId: null,
    tableNumber: null,
    customerId: null,
    customerName: 'Customer One',
    customerEmail: 'customer.one@dineflow.test',
    orderNumber: 'ORD-1',
    pickupDate: null,
    pickupNumber: 1,
    pickupCode: '#001',
    tableSessionId: null,
    orderType: 'Takeaway',
    status: 'Cancelled',
    paymentStatus: 'Cancelled',
    paymentMethod: 'Online',
    canProcess: false,
    availableActions: ['Reopen'],
    totalAmount: 24,
    customerNote: null,
    scheduledTime: null,
    createdAt: '2026-08-14T01:00:00.000Z',
    updatedAt: null,
    paymentAttempts: 1,
    latestPayment: null,
    items: [{
      id: 'item-1',
      menuItemId: 'menu-1',
      itemNameSnapshot: 'Garlic Bread',
      quantity: 1,
      basePriceSnapshot: 24,
      unitPrice: 24,
      totalPrice: 24,
      refundedAmountCents: 0,
      refundableAmountCents: 2400,
      refundedQuantity: 0,
      refundableQuantity: 1,
      note: null,
      selectedOptions: [],
    }],
    ...overrides,
  } as AdminOrder
}

function pageOf(items: AdminOrder[]) {
  return {
    items,
    page: 1,
    pageSize: 100,
    totalItems: items.length,
    totalPages: 1,
    hasPreviousPage: false,
    hasNextPage: false,
    queueCounts: {
      active: 1, new: 1, kitchen: 0, ready: 0, late: 0, payment: 0, carried: 0, closed: 1,
    },
  }
}

vi.mock('@/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/auth')>()),
  getStaffOrders,
  getAdminOrders: vi.fn(),
  getRestaurants,
  transitionAdminOrder,
  recordCounterPayment,
}))

vi.mock('@/auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'staff', email: 'staff@dineflow.test', roles: ['RestaurantStaff'] } }),
}))

vi.mock('@/printing/RestaurantPrintingContext', () => ({
  useRestaurantPrinting: () => ({
    settings: { mode: 'browser', autoPrintNewOrders: false },
    printingOrderId: null,
    printJobs: { failedCount: 0, deadLetterCount: 0, items: [] },
    printStationLeaseHeld: false,
    // Read on every render, so a test can advance it and re-render to stand in for an order event
    // arriving over the wire.
    orderEventRevision: printing.orderEventRevision,
    printOrder: vi.fn(),
    setSettingsOpen: vi.fn(),
    setPlatformRestaurantId: vi.fn(),
    activeRestaurantId: restaurantId,
    isPlatformOwner: false,
  }),
}))

vi.mock('@/components/orders/useOverdueAcceptanceAlert', () => ({
  useOverdueAcceptanceAlert: () => undefined,
}))

beforeEach(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => undefined
  Element.prototype.releasePointerCapture = () => undefined
  Element.prototype.scrollIntoView = () => undefined

  printing.orderEventRevision = 0
  getRestaurants.mockResolvedValue([{ id: restaurantId, name: 'The DineFlow Kitchen' }])
  getStaffOrders.mockImplementation(async (params: { queue?: string }) => pageOf(
    params.queue === 'closed'
      ? [order()]
      // Live work, so the kitchen board has lanes to draw rather than its empty state.
      : [order({
          id: 'order-live',
          orderNumber: 'ORD-LIVE',
          status: 'Preparing',
          paymentStatus: 'Paid',
          canProcess: true,
          availableActions: ['MarkReady', 'Cancel'],
          // Raised just now: an order left open for a day is carried over, and the board leaves
          // those out on purpose.
          createdAt: new Date().toISOString(),
        })],
  ))
})

afterEach(() => {
  vi.clearAllMocks()
})

/**
 * Which queues have been asked for since a given point.
 *
 * <p>
 * A load asks for two: the queue on screen, and the live work the kitchen board and the chime need
 * whatever tab is showing. So the question is which queues were fetched, not which was fetched last.
 * </p>
 */
function queuesAskedForSince(callCount: number) {
  const calls = getStaffOrders.mock.calls as [{ queue?: string }][]
  return calls.slice(callCount).map(([params]) => params.queue)
}

/**
 * The queue tabs, as opposed to the display toggle above them.
 *
 * <p>
 * These two lists used both to contain a tab called "Kitchen" — the toggle counting the whole board
 * and the queue counting only what was being made — which is why this helper had to exist at all.
 * The queue is called "Cooking" now, but the two lists are still distinct things and a test should
 * still say which one it means.
 * </p>
 */
function queueTab(name: RegExp) {
  const tabs = screen.getAllByRole('tablist')
    .find((list) => list.getAttribute('aria-label') !== 'Staff order display mode')!
  return within(tabs).getByRole('tab', { name })
}

describe('an order event arriving while someone is using the screen', () => {
  it('replaces a changed primary action and sends the status the operator actually saw', async () => {
    const user = userEvent.setup()
    let status: AdminOrder['status'] = 'Accepted'
    getStaffOrders.mockImplementation(async () => pageOf([order({
      id: 'order-live',
      orderNumber: 'ORD-LIVE',
      status,
      paymentStatus: 'Paid',
      canProcess: true,
      availableActions: status === 'Accepted' ? ['StartPreparing', 'Cancel'] : ['MarkReady', 'Cancel'],
      createdAt: new Date().toISOString(),
    })]))
    transitionAdminOrder.mockResolvedValue(order({ status: 'Ready' }))

    const { rerender } = render(<TooltipProvider><MemoryRouter><StaffOrdersPage /></MemoryRouter></TooltipProvider>)
    const oldButton = await screen.findByRole('button', { name: 'Start preparing' })

    status = 'Preparing'
    printing.orderEventRevision = 1
    rerender(<TooltipProvider><MemoryRouter><StaffOrdersPage /></MemoryRouter></TooltipProvider>)
    const newButton = await screen.findByRole('button', { name: 'Mark ready' })

    expect(newButton).not.toBe(oldButton)
    await user.click(newButton)
    await waitFor(() => expect(transitionAdminOrder).toHaveBeenCalledWith(
      'order-live',
      'MarkReady',
      undefined,
      'Preparing',
    ))
  })

  it('leaves them on the queue they chose', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<TooltipProvider><MemoryRouter><StaffOrdersPage /></MemoryRouter></TooltipProvider>)

    await screen.findAllByRole('tablist')
    await user.click(queueTab(/^Closed/))
    await screen.findByRole('article')

    const before = getStaffOrders.mock.calls.length
    printing.orderEventRevision = 1
    rerender(<TooltipProvider><MemoryRouter><StaffOrdersPage /></MemoryRouter></TooltipProvider>)

    // The event still refreshes what is on screen — it just refreshes it where they are.
    await waitFor(() => expect(queuesAskedForSince(before)).toContain('closed'))
    expect(queueTab(/^Closed/)).toHaveAttribute('aria-selected', 'true')
    expect(queueTab(/^Active/)).toHaveAttribute('aria-selected', 'false')
  })

  it('leaves a search they were in the middle of alone', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<TooltipProvider><MemoryRouter><StaffOrdersPage /></MemoryRouter></TooltipProvider>)

    const search = await screen.findByPlaceholderText(/order, pickup, customer/i)
    await user.type(search, 'Customer One')

    printing.orderEventRevision = 1
    rerender(<TooltipProvider><MemoryRouter><StaffOrdersPage /></MemoryRouter></TooltipProvider>)

    await waitFor(() => expect(getStaffOrders.mock.calls.length).toBeGreaterThan(1))
    expect(search).toHaveValue('Customer One')
  })

  it('leaves the kitchen board up when that is what they were watching', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<TooltipProvider><MemoryRouter><StaffOrdersPage /></MemoryRouter></TooltipProvider>)

    const viewTabs = await screen.findByRole('tablist', { name: 'Staff order display mode' })
    await user.click(within(viewTabs).getByRole('tab', { name: /Kitchen/ }))
    expect(await screen.findByLabelText('Kitchen order board')).toBeInTheDocument()

    printing.orderEventRevision = 1
    rerender(<TooltipProvider><MemoryRouter><StaffOrdersPage /></MemoryRouter></TooltipProvider>)

    await waitFor(() => expect(getStaffOrders.mock.calls.length).toBeGreaterThan(1))
    expect(screen.getByLabelText('Kitchen order board')).toBeInTheDocument()
  })
})

describe('staff queue navigation and actions', () => {
  const active = (props: Partial<AdminOrder> = {}) => order({
    status: 'Accepted', paymentStatus: 'Unpaid', paymentMethod: 'PayAtCounter',
    createdAt: new Date().toISOString(), canProcess: true,
    availableActions: ['StartPreparing', 'Cancel'], ...props,
  })
  function board(path = '/staff/orders') {
    return (
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}><StaffOrdersPage /></MemoryRouter>
      </TooltipProvider>
    )
  }

  it('opens the closed queue from a notification and keeps a staff member scoped to their assigned restaurant', async () => {
    render(board('/staff/orders?queue=closed&restaurant=another&q=ORD-1&sort=oldest'))
    await screen.findByRole('button', { name: 'Reopen' })
    expect(queueTab(/^Closed/)).toHaveAttribute('aria-selected', 'true')
    expect(getStaffOrders).toHaveBeenCalledWith(expect.objectContaining({
      queue: 'closed', search: 'ORD-1', restaurantId: undefined, sortBy: 'createdAt', sortDirection: 'asc',
    }))
  })

  it('includes later active pages in the kitchen, without repeating an order that moved between pages', async () => {
    const first = active()
    const next = active({ id: 'order-2', pickupNumber: 2, orderNumber: 'ORD-2', status: 'Ready', availableActions: ['Complete'] })
    getStaffOrders.mockImplementation(async ({ page }) => ({
      ...pageOf(page === 1 ? [first] : [first, next]), page, totalPages: 2,
    }))
    render(board('/staff/orders?view=kitchen'))
    await screen.findByRole('button', { name: 'Complete' })
    expect(screen.getAllByRole('article')).toHaveLength(2)
    expect(getStaffOrders).toHaveBeenCalledTimes(2)
    expect(getStaffOrders).toHaveBeenCalledWith(expect.objectContaining({ page: 2, queue: 'active' }))
  })

  it('ranks tickets by time in the current stage and keeps total age separate', async () => {
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    const ready = { status: 'Ready', availableActions: ['Complete'] } as Partial<AdminOrder>
    getStaffOrders.mockResolvedValue(pageOf([
      active({ ...ready, id: 'fresh', createdAt: ago(45), statusStartedAt: ago(1), pickupNumber: 2 }),
      active({ ...ready, id: 'waiting', createdAt: ago(30), statusStartedAt: ago(22), updatedAt: ago(1) }),
      active({ id: 'legacy', createdAt: ago(18), updatedAt: ago(2), pickupNumber: 3 }),
      active({ id: 'cooking', createdAt: ago(21), status: 'Preparing', statusStartedAt: ago(4), pickupNumber: 4 }),
    ]))
    render(board('/staff/orders?view=kitchen'))
    const lane = await screen.findByRole('region', { name: 'Ready' })
    const [waiting, fresh] = within(lane).getAllByRole('article')
    expect(waiting).toHaveTextContent('Ready 22m')
    expect(waiting).toHaveAttribute('data-late', 'true')
    expect(fresh).toHaveTextContent('Ready 1m')
    expect(fresh).toHaveTextContent('Total 45m')
    expect(fresh).toHaveAttribute('data-late', 'false')
    expect(screen.getByText('Cooking 4m')).toBeVisible()
    expect(screen.getByText('Total 18m')).toBeVisible()
    expect(screen.queryByText('Queued 2m')).not.toBeInTheDocument()
  })

  it('moves a ticket into Ready immediately while reconciliation is still pending', async () => {
    const user = userEvent.setup()
    const item = active({ status: 'Preparing', availableActions: ['MarkReady'] })
    getStaffOrders.mockResolvedValueOnce(pageOf([item])).mockReturnValueOnce(new Promise(() => {}))
    transitionAdminOrder.mockResolvedValueOnce({ ...item, status: 'Ready', availableActions: ['Complete'] })
    render(board('/staff/orders?view=kitchen'))
    await user.click(await screen.findByRole('button', { name: 'Mark ready' }))
    const ready = screen.getByRole('region', { name: 'Ready' })
    expect(await within(ready).findByRole('button', { name: 'Complete' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Mark ready' })).not.toBeInTheDocument()
  })

  it('leaves the last snapshot visible and read-only after a failed refresh, until Retry succeeds', async () => {
    const user = userEvent.setup()
    render(board())
    await screen.findByRole('button', { name: 'Mark ready' })
    getStaffOrders.mockRejectedValueOnce(new Error('Offline'))
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(screen.getByRole('button', { name: 'Mark ready' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Print kitchen ticket' })).toBeDisabled()
    await user.click(retry)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mark ready' })).toBeEnabled())
  })

  it('requires a confirmation and blocks it when another till has already collected the money', async () => {
    const user = userEvent.setup()
    let paid = false
    getStaffOrders.mockImplementation(async () => pageOf([active({ paymentStatus: paid ? 'Paid' : 'Unpaid' })]))
    const { rerender } = render(board())
    await user.click(await screen.findByRole('button', { name: 'Mark paid' }))
    expect(recordCounterPayment).not.toHaveBeenCalled()
    const confirm = screen.getByRole('button', { name: 'Confirm payment' })
    expect(confirm).toBeEnabled()
    paid = true
    printing.orderEventRevision++
    rerender(board())
    await waitFor(() => expect(confirm).toBeDisabled())
    await user.click(confirm)
    expect(recordCounterPayment).not.toHaveBeenCalled()
  })
})
