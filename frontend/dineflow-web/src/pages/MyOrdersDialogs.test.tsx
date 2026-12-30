import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getGuestOrders, getMyOrders } from '@/api/auth'
import { customerOrder } from '@/test/customerOrder'
import { MyOrdersPage } from './MyOrdersPage'

const auth = vi.hoisted(() => ({ token: 'customer' as string | null, loading: false }))
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => auth }))

vi.mock('@/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/auth')>()),
  getMyOrders: vi.fn(),
  getGuestOrders: vi.fn(),
}))

afterEach(() => {
  auth.token = 'customer'
  document.cookie = 'dineflow.guestOrderIds=; Max-Age=0; Path=/'
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  document.body.classList.remove('printing-receipt')
})

function showOrders() {
  vi.mocked(getMyOrders).mockResolvedValue([
    customerOrder,
    {
      ...customerOrder, id: 'order-2', orderNumber: 'ORD-2', status: 0,
      paymentStatus: 'Paid', paymentMethod: 'Online', canCancelForRefund: true,
    },
  ])
  render(<MemoryRouter><MyOrdersPage /></MemoryRouter>)
  return userEvent.setup()
}

describe('Guest order access', () => {
  const guest = { orderId: customerOrder.id, guestAccessToken: 'test-token' }
  const expiresAt = Date.parse('2027-03-19T06:18:00Z')

  function showGuest(links: unknown[]) {
    auth.token = null
    vi.stubGlobal('cookieStore', undefined)
    document.cookie = 'dineflow.guestOrderIds=' + encodeURIComponent(JSON.stringify(links)) + '; Path=/'
    vi.mocked(getGuestOrders).mockResolvedValue([customerOrder])
    render(<MemoryRouter><MyOrdersPage /></MemoryRouter>)
  }

  it('only shows the shared local deadline to guests and counts orders they can see', async () => {
    showGuest([{ ...guest, expiresAt }, 'old-id'])
    const notice = await screen.findByRole('complementary', { name: 'Guest order access' })
    expect(notice.querySelector('time')).toHaveAttribute('datetime', new Date(expiresAt).toISOString())
    expect(within(notice).getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login')
    expect(screen.getByText('1 guest order saved in this browser.')).toBeVisible()
    expect(getGuestOrders).toHaveBeenCalledWith([guest, { orderId: 'old-id', guestAccessToken: null }])
    expect(getMyOrders).not.toHaveBeenCalled()
  })

  it('keeps older links usable without guessing a calendar date', async () => {
    showGuest([guest])
    await screen.findByRole('article')
    const notice = screen.getByRole('complementary', { name: 'Guest order access' })
    expect(notice).toHaveTextContent('up to 90 days')
    expect(notice.querySelector('time')).toBeNull()
  })

  it.each([1, 48])('positions the guest reminder when %i hours remain', async (hours) => {
    showGuest([{ ...guest, expiresAt: Date.now() + hours * 3_600_000 }])
    const card = await screen.findByRole('article')
    const notice = screen.getByRole('complementary', { name: 'Guest order access' })
    const beforeCard = notice.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING
    expect(Boolean(beforeCard)).toBe(hours === 1)
    expect(notice).toHaveAttribute('data-soon', String(hours === 1))
  })

  it('removes expired links on returning to the tab, even if an older refresh finishes later', async () => {
    showGuest([{ ...guest, expiresAt }])
    await screen.findByRole('article')
    let finish!: (orders: typeof customerOrder[]) => void
    vi.mocked(getGuestOrders).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    fireEvent(document, new Event('visibilitychange'))
    await waitFor(() => expect(getGuestOrders).toHaveBeenCalledTimes(2))
    document.cookie = 'dineflow.guestOrderIds=; Max-Age=0; Path=/'
    fireEvent(document, new Event('visibilitychange'))
    await screen.findByText('No saved orders')
    await act(async () => finish([customerOrder]))
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
    expect(screen.getByRole('complementary')).toHaveTextContent('up to 90 days')
    expect(getGuestOrders).toHaveBeenCalledTimes(2)
  })

  it('does not show guest expiry on an account order', async () => {
    showOrders()
    await screen.findByRole('article', { name: customerOrder.orderNumber })
    expect(screen.queryByRole('complementary', { name: 'Guest order access' })).not.toBeInTheDocument()
    expect(getGuestOrders).not.toHaveBeenCalled()
  })
})

describe('My orders dialogs', () => {
  it('waits for provider confirmation before offering another refund or reporting returned money', async () => {
    const order = {
      ...customerOrder, status: 0, paymentMethod: 'Online', paymentStatus: 'Paid', canCancelForRefund: true,
      refundBalance: { ...customerOrder.refundBalance, hasPendingRefund: true, refundableAmountCents: 1700 },
    } as const
    vi.mocked(getMyOrders).mockResolvedValueOnce([order]).mockResolvedValue([{
      ...order, paymentStatus: 'PartiallyRefunded', canCancelForRefund: false,
      refundBalance: { ...order.refundBalance, alreadyRefundedAmountCents: 500, hasPendingRefund: false },
    }])
    render(<MemoryRouter><MyOrdersPage /></MemoryRouter>)
    const card = within(await screen.findByRole('article'))
    expect(card.getByText('Your refund is processing.')).toBeVisible()
    expect(card.queryByRole('button', { name: /refund/i })).not.toBeInTheDocument()
    expect(card.queryByText('Refunded to you')).not.toBeInTheDocument()
    fireEvent(document, new Event('visibilitychange'))
    expect(await card.findByText('Refunded to you')).toBeVisible()
    expect(card.getByRole('button', { name: 'Request refund' })).toBeEnabled()
    expect(card.queryByText('Your refund is processing.')).not.toBeInTheDocument()
  })

  it.each(['PayAtCounterAllowed', 'PrepayRequired'] as const)(
    'only offers an available route when online payment is off and the policy is %s',
    async (restaurantPaymentPolicy) => {
      vi.mocked(getMyOrders).mockResolvedValue([{
        ...customerOrder, status: 0, paymentMethod: 'Online',
        restaurantOnlinePaymentsEnabled: false, restaurantPaymentPolicy,
      }])
      render(<MemoryRouter><MyOrdersPage /></MemoryRouter>)
      const card = within(await screen.findByRole('article'))
      expect(card.queryByRole('button', { name: 'Pay now' })).not.toBeInTheDocument()
      expect(card.queryByText('Online')).not.toBeInTheDocument()
      if (restaurantPaymentPolicy === 'PayAtCounterAllowed') {
        expect(card.getByRole('button', { name: 'Continue checkout' })).toBeEnabled()
        expect(card.getByRole('status')).toHaveTextContent(/Pay at counter/)
      } else {
        expect(card.queryByRole('button', { name: 'Continue checkout' })).not.toBeInTheDocument()
        expect(card.getByRole('status')).toHaveTextContent(/contact the restaurant/)
      }
    },
  )

  it('puts active orders first, preserves recency and offers payment above the items only on an open order', async () => {
    const online = { ...customerOrder, paymentMethod: 'Online' } as const
    vi.mocked(getMyOrders).mockResolvedValue([
      { ...online, id: 'one', orderNumber: 'ORD-1', status: 4 },
      { ...online, id: 'two', orderNumber: 'ORD-2', status: 0 },
      { ...online, id: 'three', orderNumber: 'ORD-3', status: 0, paymentStatus: 'Refunded' },
      { ...customerOrder, id: 'four', orderNumber: 'ORD-4', status: 3 },
    ])
    render(<MemoryRouter><MyOrdersPage /></MemoryRouter>)
    const cards = await screen.findAllByRole('article')
    expect(cards).toHaveLength(4)
    for (const [index, number] of [2, 4, 1, 3].entries()) {
      expect(cards[index]).toHaveAccessibleName('ORD-' + number)
    }
    const pay = screen.getByRole('button', { name: 'Pay now' })
    expect(cards[0]).toContainElement(pay)
    const items = within(cards[0]).getByRole('list', { name: 'Order items' })
    expect(pay.compareDocumentPosition(items) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('prepares only the selected bill before the browser snapshots it, then restores the page', async () => {
    const user = showOrders()
    const card = await screen.findByRole('article', { name: customerOrder.orderNumber })
    const button = within(card).getByRole('button', { name: 'Receipt' })
    await user.click(button)
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText('Generated')).toBeVisible()
    expect(dialog.getByText('At counter')).toBeVisible()
    expect(dialog.queryByText('ORD-2')).not.toBeInTheDocument()

    // Capture at the call, before React has had time for another render.
    let snapshot: { printing: boolean; stamp?: string } | undefined
    const print = vi.spyOn(window, 'print').mockImplementation(() => {
      snapshot = {
        printing: document.body.classList.contains('printing-receipt'),
        stamp: dialog.queryByText('Printed')?.textContent,
      }
      window.dispatchEvent(new Event('afterprint'))
    })
    await user.click(dialog.getByRole('button', { name: 'Print' }))
    expect(print).toHaveBeenCalledOnce()
    expect(snapshot).toEqual({ printing: true, stamp: 'Printed' })
    expect(document.body).not.toHaveClass('printing-receipt')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button).toHaveFocus())
  })

  it('explains that the paid, unaccepted order will be refunded and returns to the same card', async () => {
    const user = showOrders()
    const card = await screen.findByRole('article', { name: 'ORD-2' })
    const button = within(card).getByRole('button', { name: 'Cancel and refund' })
    await user.click(button)
    const prompt = screen.getByRole('alertdialog')
    expect(prompt).toHaveTextContent('ORD-2 has been paid')
    expect(prompt).not.toHaveTextContent('has not been paid')
    await user.click(within(prompt).getByRole('button', { name: 'Keep order' }))
    await waitFor(() => expect(button).toHaveFocus())
  })
})
