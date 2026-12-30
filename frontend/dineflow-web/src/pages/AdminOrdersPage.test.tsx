import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type AdminOrder, type AdminOrderSummary, type StaffOrderPage } from '@/api/auth'
import { formatMoney } from '@/lib/formatMoney'
import { AdminOrdersPage } from './AdminOrdersPage'

const api = vi.hoisted(() => ({
  getAdminOrders: vi.fn(), getAdminOrderSummary: vi.fn(), getAdminOrderStatusHistory: vi.fn(),
  getRestaurants: vi.fn(), getPaymentEnvironment: vi.fn(), transitionAdminOrder: vi.fn(),
  recordCounterPayment: vi.fn(), refundAdminOrder: vi.fn(), approveAdminRefundRequest: vi.fn(),
}))
const session = vi.hoisted(() => ({ id: 'user', roles: ['PlatformOwner'] }))
const printing = vi.hoisted(() => ({ orderEventRevision: 0, orderRealtimeState: 'connected' }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }))

vi.mock('@/api/auth', async (original) => ({ ...await original<typeof import('@/api/auth')>(), ...api }))
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ user: session }) }))
vi.mock('@/printing/RestaurantPrintingContext', () => ({ useRestaurantPrinting: () => printing }))
vi.mock('sonner', () => ({ toast }))

const createdAt = '2026-09-20T08:30:00Z'
const request = {
  id: 'request', requestedAmountCents: 1700, currency: 'AUD', reason: 'Ordered twice', createdAt,
  fullRefundWouldCancelOrder: true,
}

function order(overrides: Partial<AdminOrder> = {}): AdminOrder {
  return {
    id: 'one', restaurantId: 'venue', restaurantName: 'Harbour & Hearth', currency: 'AUD',
    tableId: 'table', tableNumber: 'P2', tableSessionId: null, customerId: null, customerName: null,
    customerEmail: null, orderNumber: 'ORD-1', orderType: 'DineIn', pickupDate: null, pickupNumber: 7,
    pickupCode: 'P2-007', status: 'Pending', paymentStatus: 'Unpaid', paymentMethod: 'PayAtCounter',
    canProcess: true, availableActions: ['Accept', 'Reject', 'MarkReady', 'Cancel'], totalAmount: 17,
    customerNote: null, scheduledTime: null, createdAt, updatedAt: null, paymentAttempts: 0,
    latestPayment: null, pendingRefundRequest: null,
    items: [{
      id: 'spritz', menuItemId: 'drink', itemNameSnapshot: 'Harbour Spritz', quantity: 2,
      basePriceSnapshot: 7.5, unitPrice: 8.5, totalPrice: 17, refundedAmountCents: 0,
      refundableAmountCents: 1700, refundedQuantity: 0, refundableQuantity: 2, note: 'No ice',
      selectedOptions: [{
        id: 'opt', menuItemOptionId: null, groupNameSnapshot: 'Preparation',
        optionNameSnapshot: 'Extra seasoning', priceAdjustmentSnapshot: 1, quantity: 1,
      }],
    }],
    ...overrides,
  }
}

function page(items: AdminOrder[] = [order()]): StaffOrderPage {
  return {
    items, page: 1, pageSize: 20, totalItems: items.length, totalPages: 1,
    hasPreviousPage: false, hasNextPage: false,
    queueCounts: { active: 12, new: 7, kitchen: 3, ready: 2, payment: 0, late: 0, carried: 0, closed: 0 },
  }
}

const totals: AdminOrderSummary = {
  total: 12, activeKitchen: 12, paid: 3, pendingPayment: 2, payable: 3, failedPayment: 1,
  revenue: [{ currency: 'AUD', amount: 42, orders: 2 }, { currency: 'INR', amount: 320, orders: 1 }],
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const orders = (search = '') => <MemoryRouter initialEntries={['/admin/orders' + search]}><AdminOrdersPage /></MemoryRouter>
const button = (name: string) => screen.getByRole('button', { name })
const loaded = () => screen.findByRole('button', { name: 'Expand details for ORD-1' })
const scrollIntoView = HTMLElement.prototype.scrollIntoView

beforeEach(() => {
  vi.resetAllMocks()
  session.roles = ['PlatformOwner']
  printing.orderEventRevision = 0
  api.getRestaurants.mockResolvedValue([{ id: 'venue', name: 'Harbour & Hearth' }])
  api.getAdminOrders.mockResolvedValue(page())
  api.getAdminOrderSummary.mockResolvedValue(totals)
  api.getAdminOrderStatusHistory.mockResolvedValue([])
  api.getPaymentEnvironment.mockResolvedValue({ mode: 'Test' })
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  HTMLElement.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  HTMLElement.prototype.scrollIntoView = scrollIntoView
  vi.unstubAllGlobals()
})

describe('Admin order directory', () => {
  it('keeps the URL filters on the server and totals across all matches when sorting', async () => {
    const user = userEvent.setup()
    api.getAdminOrders.mockResolvedValue({ ...page(), totalItems: 12, page: 2, pageSize: 10, totalPages: 2 })
    render(orders('?q=%23007&restaurant=venue&status=Pending&payment=Unpaid&type=DineIn&page=2&pageSize=10'))
    await loaded()
    const filters = { search: '#007', restaurantId: 'venue', status: 'Pending', paymentStatus: 'Unpaid', orderType: 'DineIn' }
    expect(api.getAdminOrderSummary.mock.calls[0][0]).toEqual(filters)
    expect(api.getAdminOrders.mock.calls[0][0]).toEqual({
      ...filters, page: 2, pageSize: 10, sortBy: 'createdAt', sortDirection: 'desc',
    })
    expect(screen.getByText('7 new · 2 ready')).toBeVisible()
    expect(screen.getByText(`Net ${formatMoney(42, 'AUD')} · ${formatMoney(320, 'INR')}`)).toBeVisible()
    await user.click(button('Amount'))
    await waitFor(() => expect(api.getAdminOrders.mock.lastCall?.[0]).toEqual({
      ...filters, page: 1, pageSize: 10, sortBy: 'totalAmount', sortDirection: 'asc',
    }))
  })

  it('ignores the venue in a staff URL and reserves refund decisions for managers', async () => {
    session.roles = ['Staff']
    api.getAdminOrders.mockResolvedValue(page([order({ pendingRefundRequest: request })]))
    render(orders('?restaurant=another-venue'))
    await loaded()
    expect(api.getRestaurants).not.toHaveBeenCalled()
    expect(api.getPaymentEnvironment).not.toHaveBeenCalled()
    expect(api.getAdminOrders.mock.calls[0][0].restaurantId).toBeUndefined()
    expect(screen.queryByRole('combobox', { name: 'Filter by restaurant' })).toBeNull()
    expect(screen.getByText('Manager review needed')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Review refund request/ })).toBeNull()
    expect(button('Accept ORD-1')).toBeEnabled()
  })

  it('makes orders usable while totals are pending, without showing rows for a previous search', async () => {
    const user = userEvent.setup()
    const oldSummary = deferred<AdminOrderSummary>()
    const newPage = deferred<StaffOrderPage>()
    api.getAdminOrderSummary.mockReturnValueOnce(oldSummary.promise).mockRejectedValueOnce(new Error('Offline'))
    api.getAdminOrders.mockResolvedValueOnce(page()).mockReturnValueOnce(newPage.promise)
    render(orders('?q=ORD-1'))
    await loaded()
    const signal = api.getAdminOrderSummary.mock.calls[0][1].signal
    expect(button('Accept ORD-1')).toBeEnabled()
    expect(screen.queryByText('Order summary unavailable.')).toBeNull()
    await user.click(button('Clear search'))
    await waitFor(() => expect(api.getAdminOrders).toHaveBeenCalledTimes(2))
    expect(signal.aborted).toBe(true)
    expect(screen.queryByText('ORD-1')).toBeNull()
    await act(async () => newPage.resolve(page([order({ id: 'two', orderNumber: 'ORD-2' })])))
    await act(async () => oldSummary.resolve(totals))
    expect(screen.getByText('Order summary unavailable.')).toBeVisible()
    expect(button('Accept ORD-2')).toBeEnabled()
    expect(screen.queryByText(/Net /)).toBeNull()
  })

  it('refreshes the current search when a decision on an earlier search finishes', async () => {
    const user = userEvent.setup()
    const transition = deferred<AdminOrder>()
    api.transitionAdminOrder.mockReturnValue(transition.promise)
    render(orders('?q=ORD-1'))
    await loaded()
    await user.click(button('Accept ORD-1'))
    expect(button('Accept ORD-1')).toBeDisabled()
    api.getAdminOrders.mockResolvedValue(page([order({ id: 'two', orderNumber: 'ORD-2' })]))
    await user.click(button('Clear search'))
    await screen.findByText('ORD-2')
    await act(async () => transition.resolve(order({ status: 'Accepted' })))
    await waitFor(() => expect(api.getAdminOrders).toHaveBeenCalledTimes(3))
    expect(api.getAdminOrders.mock.lastCall?.[0].search).toBeUndefined()
    expect(screen.queryByText('ORD-1')).toBeNull()
    expect(button('Accept ORD-2')).toBeEnabled()
  })

  it('keeps the last successful list readable but disables actions until a failed refresh recovers', async () => {
    const user = userEvent.setup()
    render(orders())
    await loaded()
    api.getAdminOrders.mockRejectedValueOnce(new Error('Connection lost'))
    await user.click(button('Refresh orders'))
    expect(await screen.findByText('Orders may be out of date.')).toBeVisible()
    expect(button('Accept ORD-1')).toBeDisabled()
    expect(button('Mark ORD-1 as paid')).toBeDisabled()
    await user.click(button('Retry'))
    await waitFor(() => expect(button('Accept ORD-1')).toBeEnabled())
  })

  it('keeps the expanded receipt on a live update and refreshes its audit trail', async () => {
    const user = userEvent.setup()
    api.getAdminOrderStatusHistory.mockResolvedValueOnce([]).mockResolvedValue([{
      id: 'change', previousStatus: 'Pending', newStatus: 'Accepted', createdAt,
      action: 'Accept', changedByUserId: 'operator-id', reason: 'Confirmed at the counter',
    }])
    const { rerender } = render(orders('?q=ORD-1'))
    await user.click(await loaded())
    const panel = within(screen.getByRole('region', { name: 'Details for ORD-1' }))
    expect(screen.getByText(/Table P2 · #007 · 2 items/)).toBeVisible()
    expect(panel.getByText('#P2-007')).toBeVisible()
    expect(panel.getByText('Extra')).toBeVisible()
    expect(panel.getByText(`2 × ${formatMoney(7.5, 'AUD')}`)).toBeVisible()
    expect(await panel.findByText('Order placed')).toBeVisible()
    api.getAdminOrders.mockResolvedValue(page([order({ status: 'Accepted', availableActions: ['StartPreparing'] })]))
    printing.orderEventRevision++
    rerender(orders('?q=ORD-1'))
    expect(await panel.findByText('Confirmed at the counter')).toBeVisible()
    expect(api.getAdminOrders.mock.lastCall?.[0].search).toBe('ORD-1')
    expect(api.getAdminOrderStatusHistory).toHaveBeenCalledTimes(2)
    expect(panel.queryByText('operator-id')).toBeNull()
    await user.click(button('Show actions and user IDs for ORD-1'))
    expect(panel.getByText('operator-id')).toBeVisible()
  })

  it('cancels a previous history request when another order opens and retries just the failed history', async () => {
    const user = userEvent.setup()
    api.getAdminOrders.mockResolvedValue(page([order(), order({ id: 'two', orderNumber: 'ORD-2' })]))
    const first = deferred<[]>()
    api.getAdminOrderStatusHistory.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('Offline'))
    render(orders())
    await user.click(await loaded())
    await user.click(button('Expand details for ORD-2'))
    expect(api.getAdminOrderStatusHistory.mock.calls[0][1].signal.aborted).toBe(true)
    await act(async () => first.resolve([]))
    expect(screen.queryByRole('region', { name: 'Details for ORD-1' })).toBeNull()
    expect(screen.getByText('Could not load status history.')).toBeVisible()
    await user.click(button('Retry'))
    expect(await screen.findByText('Order placed')).toBeVisible()
    expect(api.getAdminOrderStatusHistory.mock.lastCall?.[0]).toBe('two')
    expect(api.getAdminOrders).toHaveBeenCalledTimes(1)
  })
})

describe('Order decisions', () => {
  it('recognises a counter order as ready to accept and only records money after confirmation', async () => {
    const user = userEvent.setup()
    render(orders())
    await loaded()
    expect(screen.getByText('Awaiting acceptance')).toBeVisible()
    const markPaid = button('Mark ORD-1 as paid')
    await user.click(markPaid)
    expect(screen.getByRole('alertdialog')).toHaveTextContent(formatMoney(17, 'AUD'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(markPaid).toHaveFocus())
    expect(api.recordCounterPayment).not.toHaveBeenCalled()
    const paid = order({ paymentStatus: 'Paid' })
    api.recordCounterPayment.mockResolvedValue(paid)
    api.getAdminOrders.mockResolvedValue(page([paid]))
    await user.click(markPaid)
    await user.click(button('Confirm payment'))
    expect(api.recordCounterPayment).toHaveBeenCalledExactlyOnceWith('one')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Mark ORD-1 as paid' })).toBeNull())
  })

  it('keeps a shortcut behind confirmation and reloads on a status conflict without trying it again', async () => {
    const user = userEvent.setup()
    render(orders())
    await loaded()
    const more = button('More actions for ORD-1')
    await user.click(more)
    await user.click(button('Mark ready ORD-1'))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('skipping acceptance and preparation')
    expect(api.transitionAdminOrder).not.toHaveBeenCalled()
    api.transitionAdminOrder.mockRejectedValue(new ApiError('Already accepted.', 409))
    api.getAdminOrders.mockResolvedValue(page([order({ status: 'Accepted', availableActions: ['StartPreparing'] })]))
    await user.click(button('Confirm change'))
    expect(await screen.findByRole('button', { name: 'Start preparing ORD-1' })).toBeEnabled()
    expect(api.transitionAdminOrder).toHaveBeenCalledExactlyOnceWith('one', 'MarkReady', undefined, 'Pending')
    expect(toast.error).toHaveBeenCalledWith('Could not update order status', {
      description: 'Already accepted. Check the latest order status.',
    })
  })

  it('does not offer an unavailable next step and returns to the menu trigger after cancelling', async () => {
    const user = userEvent.setup()
    api.getAdminOrders.mockResolvedValue(page([order({
      canProcess: false, paymentMethod: 'Online', paymentStatus: 'Pending', availableActions: ['Cancel'],
    })]))
    render(orders())
    await loaded()
    expect(screen.getByText('Awaiting payment')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Accept ORD-1' })).toBeNull()
    const origin = button('More actions for ORD-1')
    await user.click(origin)
    await user.click(button('Cancel ORD-1'))
    expect(button('Confirm change')).toBeDisabled()
    await user.click(button('Keep current status'))
    await waitFor(() => expect(origin).toHaveFocus())
    expect(api.transitionAdminOrder).not.toHaveBeenCalled()
  })

  it('does not count a whole payment as an adjustment when choosing individual items', async () => {
    const user = userEvent.setup()
    const paid = order({
      paymentMethod: 'Online', paymentStatus: 'Paid', paymentAttempts: 1,
      latestPayment: {
        provider: 'Stripe', providerPaymentIntentId: 'pi_example', refundableAmountCents: 1700,
        hasPendingRefund: false, currency: 'AUD',
      } as AdminOrder['latestPayment'],
    })
    api.getAdminOrders.mockResolvedValue(page([paid]))
    api.refundAdminOrder.mockResolvedValue(paid)
    render(orders())
    await loaded()
    await user.click(button('More actions for ORD-1'))
    await user.click(button('Refund ORD-1'))
    await user.click(button('Choose items'))
    const adjustment = screen.getByRole('spinbutton', { name: 'General adjustment (optional)' })
    expect(adjustment).toHaveValue(null)
    expect(button('Confirm refund')).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'Refund Harbour Spritz' }))
    const amount = screen.getByRole('spinbutton', { name: 'Item refund' })
    await user.clear(amount)
    await user.type(amount, '7.50')
    await user.type(adjustment, '-1')
    expect(button('Confirm refund')).toBeDisabled()
    await user.clear(adjustment)
    expect(screen.getByRole('dialog')).toHaveTextContent(formatMoney(7.5, 'AUD'))
    await user.click(button('Confirm refund'))
    expect(api.refundAdminOrder).toHaveBeenCalledExactlyOnceWith('one', {
      amountCents: 750, items: [{ orderItemId: 'spritz', amountCents: 750, quantity: 2 }],
    })
  })

  it('uses the original Square live mode even if Stripe is in test mode and leaves processing refunds pending', async () => {
    const user = userEvent.setup()
    api.getPaymentEnvironment.mockResolvedValue({ mode: 'Test', squareMode: 'Live' })
    api.getAdminOrders.mockResolvedValue(page([order({
      paymentMethod: 'Online', paymentStatus: 'Paid', pendingRefundRequest: request,
      latestPayment: { provider: 'Square', currency: 'AUD' } as AdminOrder['latestPayment'],
    })]))
    api.approveAdminRefundRequest.mockResolvedValue({ status: 'Processing' })
    render(orders())
    await loaded()
    await user.click(button('Review refund request for ORD-1'))
    const confirm = button('Approve refund')
    expect(confirm).toBeDisabled()
    await user.type(await screen.findByLabelText('Type ORD-1 to confirm this live Square refund'), 'ORD-1')
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    expect(toast.info).toHaveBeenCalledWith('Refund awaiting confirmation', expect.anything())
    expect(toast.success).not.toHaveBeenCalledWith('Refund approved', expect.anything())
  })

  it('ties the order cancellation warning to the amount being approved', async () => {
    const user = userEvent.setup()
    api.getAdminOrders.mockResolvedValue(page([order({
      paymentMethod: 'Online', paymentStatus: 'Paid', pendingRefundRequest: request,
    })]))
    api.approveAdminRefundRequest.mockResolvedValue(undefined)
    render(orders())
    await loaded()
    await user.click(button('Review refund request for ORD-1'))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('Approving this in full cancels the order')
    const amount = within(dialog).getByRole('spinbutton', { name: 'Amount to refund' })
    await user.type(amount, '20')
    expect(within(dialog).getByRole('button', { name: /Approve/ })).toBeDisabled()
    await user.clear(amount)
    await user.type(amount, '4.25')
    expect(dialog).not.toHaveTextContent('cancels the order')
    expect(dialog).toHaveTextContent(formatMoney(4.25, 'AUD'))
    await user.click(button('Approve part refund'))
    expect(api.approveAdminRefundRequest).toHaveBeenCalledExactlyOnceWith('request', { amountCents: 425 })
  })
})
