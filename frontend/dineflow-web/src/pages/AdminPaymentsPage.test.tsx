import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminOrder, AdminRefundRequest } from '@/api/auth'
import { formatMoney } from '@/lib/formatMoney'
import { AdminPaymentsPage } from './AdminPaymentsPage'

const api = vi.hoisted(() => ({
  createOrderCheckoutSession: vi.fn(), getAdminOrders: vi.fn(), getAdminOrderSummary: vi.fn(), getRestaurants: vi.fn(),
  getPaymentEnvironment: vi.fn(), getAdminRefundRequests: vi.fn(), getAdminRefunds: vi.fn(),
  getAdminRefundSummary: vi.fn(), approveAdminRefundRequest: vi.fn(), rejectAdminRefundRequest: vi.fn(),
}))
const session = vi.hoisted(() => ({ roles: ['PlatformOwner'] }))
const realtime = vi.hoisted(() => ({ orderEventRevision: 0 }))
vi.mock('@/printing/RestaurantPrintingContext', () => ({ useRestaurantPrinting: () => realtime }))
vi.mock('@/api/auth', async (original) => ({ ...await original<typeof import('@/api/auth')>(), ...api }))
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ user: session }) }))
vi.mock('@/lib/operationalNotifications', () => ({ publishOperationalStatusInvalidated: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const shared = {
  createdAt: '2026-09-20T08:30:00Z', updatedAt: null, orderNumber: 'ORD-11', customerName: 'Sam',
  customerEmail: null, restaurantId: 'venue', restaurantName: 'Harbour & Hearth', currency: 'AUD',
}

const order: AdminOrder = {
  ...shared, id: 'order', customerId: null, tableId: null, tableNumber: null, tableSessionId: null,
  orderType: 'Takeaway', pickupDate: null, pickupNumber: 7, pickupCode: '007', status: 'Pending',
  paymentStatus: 'Unpaid', paymentMethod: 'Online', canProcess: false, availableActions: [],
  customerNote: null, scheduledTime: null, totalAmount: 14, paymentAttempts: 0, latestPayment: null,
  pendingRefundRequest: null, items: [],
}

const line = {
  orderItemId: 'bread', menuItemNameSnapshot: 'Garlic bread', quantity: 1,
  orderItemOptionId: null, optionNameSnapshot: null, amountCents: 800,
}
const request: AdminRefundRequest = {
  ...shared, id: 'request', orderId: order.id, paymentId: 'payment', paymentRefundId: null,
  status: 'Pending', requestedAmountCents: 1000, originalPaymentAmountCents: 1400, previousRefundCount: 0,
  alreadyRefundedAmountCents: 0, refundableAmountCents: 1400, providerPaymentIntentId: 'pi_example',
  reason: 'Missing items', adminNote: null, requestedByUserId: null, reviewedByUserId: null, reviewedAt: null,
  items: [line, { ...line, orderItemOptionId: 'cheese', optionNameSnapshot: 'Extra cheese', amountCents: 200 }],
}
const page = <T,>(items: T[]) => ({ items, pageSize: 20, page: 1, totalItems: items.length, totalPages: 1 })
const payments = (search = '') => render(
  <MemoryRouter initialEntries={['/admin/payments' + search]}><AdminPaymentsPage /></MemoryRouter>,
)
const button = (name: string) => screen.getByRole('button', { name })
const approve = () => screen.findByRole('button', { name: 'Approve refund for ORD-11' })
const checkout = () => screen.findByRole('button', { name: 'Checkout for ORD-11' })
const scroll = HTMLElement.prototype.scrollIntoView

beforeEach(() => {
  vi.resetAllMocks()
  realtime.orderEventRevision = 0
  session.roles = ['PlatformOwner']
  api.getPaymentEnvironment.mockResolvedValue({ mode: 'Test' })
  api.getRestaurants.mockResolvedValue([{ id: 'venue', name: shared.restaurantName }])
  api.getAdminOrders.mockResolvedValue(page([order]))
  api.getAdminOrderSummary.mockResolvedValue({ total: 1, paid: 0, payable: 1, failedPayment: 0 })
  api.getAdminRefundRequests.mockResolvedValue(page([request]))
  api.getAdminRefunds.mockResolvedValue(page([]))
  api.getAdminRefundSummary.mockResolvedValue({
    total: 2, pending: 0, succeeded: 2, failed: 0,
    amountsByCurrency: [{ currency: 'USD', succeededAmountCents: 430 }, { currency: 'AUD', succeededAmountCents: 700 }],
  })
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  HTMLElement.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  HTMLElement.prototype.scrollIntoView = scroll
  vi.unstubAllGlobals()
})

describe('Admin payments', () => {
  it('fills a late Square fee after a full refund and labels the original net without a second sync', async () => {
    const payment = {
      id: 'square', status: 'Refunded', provider: 'Square', amountCents: 741, createdAt: new Date().toISOString(),
      platformFeeAmountCents: 0, refundedAmountCents: 741, refundableAmountCents: 0, squareFeeAmountCents: null,
    }
    const refunded = { ...order, status: 'Cancelled', paymentStatus: 'Refunded', totalAmount: 7.41, latestPayment: payment }
    api.getAdminOrders.mockResolvedValueOnce(page([refunded])).mockResolvedValue(page([{
      ...refunded, latestPayment: { ...payment, squareFeeAmountCents: 16, netAmountCents: 725 },
    }]))
    vi.useFakeTimers()
    await act(async () => { payments() })
    fireEvent.click(button('Expand payment for ORD-11'))
    expect(screen.getByText('Net before refunds')).toBeVisible()
    expect(screen.queryByText('Net to restaurant')).not.toBeInTheDocument()
    expect(screen.queryByText('-A$0.00')).not.toBeInTheDocument()
    expect(screen.getAllByText('Not synced')).toHaveLength(2)
    await act(() => vi.advanceTimersByTimeAsync(3_500))
    expect(screen.getByText('-A$0.16')).toBeVisible()
    expect(screen.getByText('A$7.25')).toBeVisible()
    expect(screen.queryByText('Not synced')).not.toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(120_000))
    expect(api.getAdminOrders).toHaveBeenCalledTimes(2)
  })

  it('never describes a declined attempt as charged and leaves historical fees alone', async () => {
    const payment = { id: 'attempt', status: 'Failed', provider: 'Square', amountCents: 741, createdAt: shared.createdAt }
    api.getAdminOrders.mockResolvedValue(page([
      { ...order, paymentStatus: 'Failed', latestPayment: payment },
      { ...order, id: 'older', orderNumber: 'ORD-12', paymentStatus: 'Paid',
        latestPayment: { ...payment, id: 'settled', status: 'Paid', createdAt: '2020-01-01T00:00:00Z' } },
    ]))
    vi.useFakeTimers()
    await act(async () => { payments() })
    fireEvent.click(button('Expand payment for ORD-11'))
    expect(screen.getByText('Attempted amount')).toBeVisible()
    expect(screen.queryByText('Charged')).not.toBeInTheDocument()
    expect(screen.queryByText('Square fee')).not.toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(120_000))
    expect(api.getAdminOrders).toHaveBeenCalledTimes(1)
  })

  it('coalesces provider updates and refreshes the current order without another refund', async () => {
    const paid = { ...order, paymentStatus: 'Paid', latestPayment: { id: 'sq1', provider: 'Square', hasPendingRefund: true } }
    api.getAdminOrders.mockResolvedValueOnce(page([paid])).mockResolvedValue(page([{
      ...paid, status: 'Cancelled', paymentStatus: 'Refunded', latestPayment: { ...paid.latestPayment, hasPendingRefund: false },
    }]))
    const view = payments('?q=ORD-11')
    expect(await screen.findByText('Refund pending')).toBeVisible()
    vi.useFakeTimers()
    for (let i = 0; i < 2; i++) {
      realtime.orderEventRevision++
      view.rerender(<MemoryRouter><AdminPaymentsPage /></MemoryRouter>)
    }
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(screen.getByLabelText('Payment status: Refunded')).toBeVisible()
    expect(api.getAdminOrders).toHaveBeenCalledTimes(2)
    expect(api.getAdminOrders.mock.calls[1][0].search).toBe('ORD-11')
    expect(api.getAdminOrderSummary).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(120_000))
    expect(api.getAdminOrders).toHaveBeenCalledTimes(2)
  })

  it('recovers a missed refund event when returning to a hidden tab and stops after settlement', async () => {
    const processing = { ...request, status: 'Processing' }
    api.getAdminRefundRequests.mockResolvedValueOnce(page([processing])).mockResolvedValue(page([]))
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    vi.useFakeTimers()
    await act(async () => { payments('?view=requests&requestStatus=all') })
    await act(() => vi.advanceTimersByTimeAsync(15_000))
    expect(api.getAdminRefundRequests).toHaveBeenCalledTimes(1)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(api.getAdminRefundRequests).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(120_000))
    expect(api.getAdminRefundRequests).toHaveBeenCalledTimes(2)
  })

  it('bounds fallback checks on an outstanding refund and cancels them when leaving the page', async () => {
    api.getAdminRefunds.mockResolvedValue(page([{ ...shared, id: 'one', status: 'Pending',
      provider: 'Square', amountCents: 741, items: [], unattributedAmountCents: 0 }]))
    vi.useFakeTimers()
    const view = payments('?view=history')
    await act(async () => {})
    for (let i = 0; i < 7; i++) await act(() => vi.advanceTimersByTimeAsync(65_000))
    expect(api.getAdminRefunds).toHaveBeenCalledTimes(6)
    expect(api.getAdminRefundSummary).toHaveBeenCalledTimes(6)
    view.unmount()
    document.dispatchEvent(new Event('visibilitychange'))
    await act(() => vi.advanceTimersByTimeAsync(65_000))
    expect(api.getAdminRefunds).toHaveBeenCalledTimes(6)
  })

  it('uses the same venue, search and inclusive local dates for the active list and its totals', async () => {
    const user = userEvent.setup()
    payments('?view=history&restaurant=venue&q=Sam&from=2026-09-01&to=2026-09-20&refundStatus=Succeeded')
    await screen.findByText([formatMoney(4.3, 'USD'), formatMoney(7, 'AUD')].join(' · '))
    const filters = {
      restaurantId: 'venue', search: 'Sam', status: 'Succeeded',
      createdFromUtc: new Date(2026, 8, 1).toISOString(), createdToUtc: new Date(2026, 8, 21).toISOString(),
    }
    expect(api.getAdminRefunds.mock.calls[0][0]).toMatchObject(filters)
    expect(api.getAdminRefundSummary.mock.calls[0][0]).toEqual(filters)
    expect(api.getAdminOrders).not.toHaveBeenCalled()
    expect(api.getAdminRefundRequests).not.toHaveBeenCalled()
    await user.click(screen.getByRole('tab', { name: 'Refund requests' }))
    await approve()
    expect(api.getAdminRefundRequests.mock.calls[0][0]).toMatchObject({ ...filters, status: 'Pending' })
  })

  it('scopes orders to the signed-in venue and drops a conflicting paid filter', async () => {
    session.roles = ['Admin']
    payments('?restaurant=elsewhere&payable=yes&payment=Paid')
    await checkout()
    expect(api.getRestaurants).not.toHaveBeenCalled()
    expect(api.getAdminOrders.mock.calls[0][0]).toMatchObject({
      restaurantId: undefined, payableOnly: true, paymentStatus: undefined,
    })
    expect(api.getAdminOrderSummary.mock.calls[0][0]).toEqual(api.getAdminOrders.mock.calls[0][0])
  })

  it('keeps a failed refresh readable and disables transactions until the retry succeeds', async () => {
    const user = userEvent.setup()
    payments()
    const action = await checkout()
    api.getAdminOrders.mockRejectedValueOnce(new Error('Cannot read orders'))
    await user.click(button('Refresh'))
    await screen.findByRole('alert')
    expect(action).toBeDisabled()
    expect(button('Export CSV')).toBeDisabled()
    await user.click(button('Retry'))
    await waitFor(() => expect(action).toBeEnabled())
  })

  it('ignores a late response after changing views', async () => {
    let resolve!: (result: ReturnType<typeof page<AdminOrder>>) => void
    api.getAdminOrders.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    const user = userEvent.setup()
    payments()
    const signal = api.getAdminOrders.mock.calls[0][1].signal
    await user.click(screen.getByRole('tab', { name: 'Refund requests' }))
    await approve()
    expect(signal.aborted).toBe(true)
    await act(async () => resolve(page([order])))
    expect(button('Approve refund for ORD-11')).toBeEnabled()
    expect(screen.queryByText('Checkout')).not.toBeInTheDocument()
  })

  it('opens the selected payment form in the admin checkout dialog', async () => {
    const user = userEvent.setup()
    const checkoutPage = { mount: vi.fn(), destroy: vi.fn() }
    const Stripe = vi.fn(() => ({ createEmbeddedCheckoutPage: async () => checkoutPage }))
    vi.stubGlobal('Stripe', Stripe)
    api.createOrderCheckoutSession.mockResolvedValue({
      orderId: order.id, provider: 'Stripe', mode: 'stripeEmbedded',
      stripe: { accountId: 'acct_venue', publishableKey: 'pk_test', clientSecret: 'session' },
    })
    payments('?view=orders')
    await user.click(await checkout())
    expect(api.createOrderCheckoutSession).toHaveBeenCalledWith({ orderId: order.id, checkout: { embedded: true } })
    expect(await screen.findByRole('dialog')).toHaveTextContent('Secure checkout with Stripe')
    expect(Stripe).toHaveBeenCalledWith('pk_test', { stripeAccount: 'acct_venue' })
    expect(checkoutPage.mount).toHaveBeenCalledTimes(1)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(checkoutPage.destroy).toHaveBeenCalledTimes(1))
  })

  it('requires the original Square environment for a refund request after switching to Stripe', async () => {
    api.getPaymentEnvironment.mockResolvedValue({ mode: 'Live', squareMode: 'Test' })
    api.getAdminRefundRequests.mockResolvedValue(page([{ ...request, provider: 'Square' }]))
    const user = userEvent.setup()
    payments('?view=requests')
    await user.click(await approve())
    expect(button('Confirm Square refund')).toBeEnabled()
    expect(screen.queryByLabelText(/Type ORD-11/)).not.toBeInTheDocument()
  })

  it('requires the live order number and validates each selection even when the sum fits', async () => {
    api.getPaymentEnvironment.mockResolvedValue({ mode: 'Live' })
    const user = userEvent.setup()
    payments('?view=requests')
    await user.click(await approve())
    await user.click(button('By item'))
    const [dish, extra] = screen.getAllByRole('spinbutton')
    const confirm = button('Confirm Stripe refund')
    await user.clear(dish)
    await user.clear(extra)
    await user.type(extra, '2.01')
    await user.type(screen.getByLabelText(/Type ORD-11/), 'ORD-11')
    expect(confirm).toBeDisabled()
    await user.clear(extra)
    await user.type(extra, '1.25')
    await user.click(button('Full amount'))
    await user.click(button('By item'))
    expect(screen.getAllByRole('spinbutton')[1]).toHaveValue(1.25)
    await user.clear(screen.getByLabelText(/Type ORD-11/))
    expect(confirm).toBeDisabled()
    await user.type(screen.getByLabelText(/Type ORD-11/), 'ORD-11')
    await user.click(confirm)
    expect(api.approveAdminRefundRequest).toHaveBeenCalledWith(request.id, {
      items: [
        { orderItemId: 'bread', orderItemOptionId: null, amountCents: 0 },
        { orderItemId: 'bread', orderItemOptionId: 'cheese', amountCents: 125 },
      ],
    })
  })

  it('submits the displayed cap explicitly if another refund reduced the remaining balance', async () => {
    api.getAdminRefundRequests.mockResolvedValue(page([{
      ...request, refundableAmountCents: 495, alreadyRefundedAmountCents: 905, previousRefundCount: 1,
    }]))
    const user = userEvent.setup()
    payments('?view=requests')
    await user.click(await approve())
    expect(button('Full amount')).toBeDisabled()
    expect(screen.getByLabelText('Refund amount')).toHaveValue(4.95)
    await user.click(button('Confirm Stripe refund'))
    expect(api.approveAdminRefundRequest).toHaveBeenCalledWith(request.id, { amountCents: 495 })
  })

  it('returns keyboard focus to the initiating row when a review is cancelled', async () => {
    const user = userEvent.setup()
    payments('?view=requests')
    const trigger = await approve()
    trigger.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('dialog')).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(api.approveAdminRefundRequest).not.toHaveBeenCalled()
  })

  it('displays refunded platform fees and provider fee adjustments in refund history and order refund details', async () => {
    const user = userEvent.setup()
    const squareRefund = {
      ...shared,
      id: 'ref-sq-1',
      paymentId: 'pay-sq-1',
      orderId: order.id,
      provider: 'Square',
      providerRefundId: 'sq_ref_1',
      providerPaymentIntentId: 'sq_pay_1',
      amountCents: 300,
      platformFeeRefundedCents: 8,
      processingFeeAdjustmentCents: -5,
      status: 'Succeeded' as const,
      reason: 'Partial refund',
      failureReason: null,
      requestedByUserId: null,
      unattributedAmountCents: 0,
      items: [],
      refundedAt: shared.createdAt,
      failedAt: null,
    }
    api.getAdminOrders.mockResolvedValue(page([{
      ...order,
      paymentStatus: 'PartiallyRefunded',
      totalAmount: 10,
      latestPayment: {
        id: 'pay-sq-1',
        provider: 'Square',
        status: 'PartiallyRefunded',
        amountCents: 1000,
        currency: 'AUD',
        providerCheckoutSessionId: null,
        providerPaymentIntentId: 'sq_pay_1',
        providerChargeId: null,
        stripeAccountId: null,
        platformFeeAmountCents: 25,
        stripeFeeAmountCents: null,
        squareFeeAmountCents: 16,
        netAmountCents: 959,
        providerReceiptUrl: null,
        receiptEmail: null,
        disputeId: null,
        disputeStatus: null,
        disputeAmountCents: null,
        disputeEvidenceDueBy: null,
        disputeReason: null,
        disputedAt: null,
        lastProviderEventCreatedAt: null,
        lastSyncedAt: null,
        failureReason: null,
        refundCount: 1,
        refundedAmountCents: 300,
        refundableAmountCents: 700,
        hasPendingRefund: false,
        refunds: [squareRefund],
        createdAt: shared.createdAt,
        updatedAt: null,
        paidAt: shared.createdAt,
        failedAt: null,
      },
    }]))
    api.getAdminRefunds.mockResolvedValue(page([squareRefund]))

    payments('?view=orders')
    await user.click(await screen.findByRole('button', { name: 'Expand payment for ORD-11' }))
    expect(screen.getByText('Platform fee returned')).toBeVisible()
    expect(screen.getByText('A$0.08')).toBeVisible()
    expect(screen.getByText('Square fee adjustment')).toBeVisible()
    expect(screen.getByText('-A$0.05')).toBeVisible()

    await user.click(screen.getByRole('tab', { name: 'Refund history' }))
    await user.click(await screen.findByRole('button', { name: 'Expand refund for ORD-11' }))
    expect(screen.getByText('Platform fee returned')).toBeVisible()
    expect(screen.getByText('A$0.08')).toBeVisible()
    expect(screen.getByText('Square fee adjustment')).toBeVisible()
    expect(screen.getByText('-A$0.05')).toBeVisible()
  })

  it('requires a non-empty customer explanation before rejecting a request', async () => {
    const user = userEvent.setup()
    payments('?view=requests')
    await approve()
    await user.click(button('Reject refund for ORD-11'))
    const field = screen.getByLabelText('Reason shown to the customer')
    await user.type(field, '  ')
    expect(button('Reject request')).toBeDisabled()
    await user.type(field, 'Already replaced ')
    await user.click(button('Reject request'))
    expect(api.rejectAdminRefundRequest).toHaveBeenCalledWith(request.id, { note: 'Already replaced' })
  })
})
