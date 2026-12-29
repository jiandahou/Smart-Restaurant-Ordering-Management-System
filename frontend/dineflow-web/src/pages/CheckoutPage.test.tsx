import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

const createPublicPaymentSession = vi.fn()
const guestHistory = vi.hoisted(() => ({ stored: vi.fn((): unknown[] => []), fetch: vi.fn() }))

vi.mock('@/lib/guestOrders', () => ({ getStoredGuestOrders: guestHistory.stored }))
vi.mock('@/api/auth', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getGuestOrders: guestHistory.fetch,
}))

vi.mock('@/api/carts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createPublicPaymentSession: (...args: unknown[]) => createPublicPaymentSession(...args),
}))

const { CheckoutPage } = await import('./CheckoutPage')
type CheckoutNavigationState = import('./CheckoutPage').CheckoutNavigationState

const navigationState: CheckoutNavigationState = {
  order: {
    id: 'order-1',
    restaurantId: 'restaurant-1',
    tableId: 'table-1',
    tableNumber: 'P2',
    customerId: null,
    orderNumber: 'ORD-MOBILE-001',
    currency: 'AUD',
    orderType: 0,
    status: 0,
    paymentStatus: 'Pending',
    paymentMethod: 'Online',
    totalAmount: 25,
    customerNote: null,
    scheduledTime: null,
    createdAt: '2026-08-12T00:00:00Z',
    updatedAt: null,
    orderItems: [],
  },
  cartId: 'cart-1',
  participantToken: 'test-participant-token',
  currency: 'AUD',
  restaurantName: 'Mobile Test Restaurant',
  restaurantLegalBusinessName: 'Mobile Test Restaurant Pty Ltd',
  restaurantAbn: null,
  gstRegistered: true,
  pricesIncludeGst: true,
  refundContactEmail: '',
  customerSurchargeNotice: null,
  tableNumber: 'P2',
  paymentPolicy: 'PayAtCounterAllowed',
  onlinePaymentsEnabled: true,
}

function renderCheckout(state = navigationState) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/checkout', state }]}>
      <Routes>
        <Route path="/checkout" element={<CheckoutPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('embedded checkout', () => {
  it('labels a fixed size price consistently with the amount to pay', () => {
    renderCheckout({
      ...navigationState,
      onlinePaymentProvider: 'Square',
      order: {
        ...navigationState.order, totalAmount: 7.41, paymentStatus: 'Unpaid',
        orderItems: [{
          id: 'line-1', orderId: 'order-1', menuItemId: 'drink', itemNameSnapshot: 'Mango Lassi',
          quantity: 1, unitPrice: 7.41, totalPrice: 7.41, note: null,
          createdAt: navigationState.order.createdAt, updatedAt: null,
          selectedOptions: [{
            menuItemOptionId: 'size', groupNameSnapshot: 'Size', optionNameSnapshot: 'Regular',
            priceAdjustmentSnapshot: 7.41, adjustmentTypeSnapshot: 2, quantity: 1,
          }],
        }],
      },
    })
    expect(screen.getByText('Size: Regular (Set A$7.41)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pay A$7.41' })).toBeInTheDocument()
  })

  const form = {
    applicationId: 'sandbox-app', locationId: 'sydney', sandbox: true,
    amountCents: 2500, currency: 'AUD', countryCode: 'AU',
  }
  const squareSession = { provider: 'Square', mode: 'square', square: form }
  const guest = { orderId: navigationState.order.id, guestAccessToken: 'accessible' }

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    guestHistory.stored.mockReturnValue([])
    guestHistory.fetch.mockReset()
    createPublicPaymentSession.mockReset()
  })

  function squareSdk() {
    const card = {
      attach: vi.fn().mockResolvedValue(undefined),
      tokenize: vi.fn().mockResolvedValue({ status: 'OK', token: 'cnon:one-use' }),
      destroy: vi.fn().mockResolvedValue(true),
    }
    const sdk = {
      card: vi.fn().mockResolvedValue(card),
      paymentRequest: vi.fn(input => input),
      applePay: vi.fn().mockRejectedValue(new Error('Unavailable')),
      googlePay: vi.fn().mockRejectedValue(new Error('Unavailable')),
    }
    const payments = vi.fn(() => sdk)
    vi.stubGlobal('Square', { payments })
    createPublicPaymentSession.mockResolvedValueOnce(squareSession)
    return { payments, sdk, card }
  }

  function openCheckout(provider: 'Square' | 'Stripe') {
    return renderCheckout({
      ...navigationState, onlinePaymentProvider: provider,
      order: { ...navigationState.order, paymentStatus: 'Unpaid' },
    })
  }

  async function openSquare() {
    openCheckout('Square')
    await userEvent.click(screen.getByRole('button', { name: /^pay a\$/i }))
    await screen.findByText('Secure checkout with Square')
    return screen.findByRole('button', { name: 'Pay $25.00' })
  }

  it('uses the authorised cart for both steps, sends the token only once and disposes the card', async () => {
    const popup = vi.spyOn(window, 'open').mockReturnValue(null)
    const { payments, card } = squareSdk()
    createPublicPaymentSession.mockResolvedValueOnce({ mode: 'complete', paymentStatus: 'Paid' })
    const pay = await openSquare()
    expect(payments).toHaveBeenCalledWith('sandbox-app', 'sydney')
    expect(createPublicPaymentSession).toHaveBeenNthCalledWith(1, 'cart-1', 'test-participant-token', { embedded: true })
    expect(card.tokenize).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /pay at counter/i })).toBeEnabled()
    await userEvent.dblClick(pay)
    expect(await screen.findByText('Order settled')).toBeInTheDocument()
    expect(card.tokenize).toHaveBeenCalledTimes(1)
    expect(card.tokenize).toHaveBeenCalledWith({
      amount: '25.00', currencyCode: 'AUD', billingContact: { countryCode: 'AU' },
      intent: 'CHARGE', customerInitiated: true, sellerKeyedIn: false,
    })
    expect(createPublicPaymentSession).toHaveBeenCalledTimes(2)
    expect(createPublicPaymentSession).toHaveBeenNthCalledWith(2, 'cart-1', 'test-participant-token', {
      embedded: true, squareToken: 'cnon:one-use', amountCents: 2500, locationId: 'sydney',
    })
    expect(popup).not.toHaveBeenCalled()
    expect(card.destroy).toHaveBeenCalledTimes(1)
  })

  it('keeps validation failures and cancelled wallet prompts local to the SDK', async () => {
    vi.stubGlobal('ApplePaySession', {})
    const { card, sdk } = squareSdk()
    card.tokenize.mockResolvedValueOnce({ status: 'Invalid', errors: [{ message: 'private' }] })
    const wallet = { tokenize: vi.fn().mockResolvedValue({ status: 'Cancel' }) }
    sdk.applePay.mockResolvedValueOnce(wallet)
    const pay = await openSquare()
    await userEvent.click(await screen.findByRole('button', { name: 'Pay with Apple Pay' }))
    expect(wallet.tokenize).toHaveBeenCalledWith(undefined)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await userEvent.click(pay)
    expect(screen.getByRole('alert')).toHaveTextContent('Check the payment details')
    expect(screen.queryByText(/private/)).not.toBeInTheDocument()
    expect(createPublicPaymentSession).toHaveBeenCalledTimes(1)
    expect(pay).toBeEnabled()
  })

  it('displays a supported Google Pay button and submits its token for the same amount', async () => {
    const { sdk, card } = squareSdk()
    const wallet = {
      attach: async (selector: string) => {
        const button = document.createElement('button')
        button.textContent = 'Google Pay'
        document.querySelector(selector)!.append(button)
      },
      tokenize: vi.fn().mockResolvedValue({ status: 'OK', token: 'cnon:wallet' }),
    }
    sdk.googlePay.mockResolvedValueOnce(wallet)
    createPublicPaymentSession.mockResolvedValueOnce({ mode: 'complete', paymentStatus: 'Paid' })
    await openSquare()
    await userEvent.click(await screen.findByRole('button', { name: 'Google Pay' }))
    expect(await screen.findByText('Order settled')).toBeInTheDocument()
    expect(sdk.googlePay).toHaveBeenCalledWith({
      countryCode: 'AU', currencyCode: 'AUD', total: { amount: '25.00', label: 'Order total' },
    })
    expect(card.tokenize).not.toHaveBeenCalled()
    expect(createPublicPaymentSession.mock.calls[1][2].squareToken).toBe('cnon:wallet')
  })

  it('only reads order status after losing a response and stops when the server confirms payment', async () => {
    squareSdk()
    createPublicPaymentSession.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const pay = await openSquare()
    guestHistory.stored.mockReturnValue([guest])
    guestHistory.fetch.mockResolvedValueOnce([{ ...navigationState.order, paymentStatus: 'Pending' }])
      .mockResolvedValueOnce([{ ...navigationState.order, paymentStatus: 'Paid' }])
    await userEvent.click(pay)
    expect(await screen.findByRole('status')).toHaveTextContent('Checking your payment')
    expect(screen.queryByRole('button', { name: /^Pay /i })).not.toBeInTheDocument()
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(await screen.findByText('Order settled')).toBeInTheDocument()
    expect(createPublicPaymentSession).toHaveBeenCalledTimes(2)
    expect(guestHistory.fetch).toHaveBeenCalledWith([guest])
  })

  it('limits polling during an outage and lets the diner check again without sending a second charge', async () => {
    squareSdk()
    createPublicPaymentSession.mockResolvedValueOnce({ mode: 'pending' })
    const pay = await openSquare()
    guestHistory.stored.mockReturnValue([guest])
    guestHistory.fetch.mockRejectedValue(new Error('offline'))
    vi.useFakeTimers()
    await act(async () => pay.click())
    await act(async () => vi.advanceTimersByTimeAsync(240_000))
    expect(screen.getByRole('status')).toHaveTextContent('still unconfirmed')
    expect(guestHistory.fetch.mock.calls.length).toBeLessThanOrEqual(9)
    guestHistory.fetch.mockResolvedValue([{ ...navigationState.order, paymentStatus: 'Failed' }])
    await act(async () => screen.getByRole('button', { name: 'Check payment status' }).click())
    expect(screen.getByText(/Payment did not complete/)).toBeInTheDocument()
    expect(createPublicPaymentSession).toHaveBeenCalledTimes(2)
  })

  it('recovers from an SDK load failure without opening another session', async () => {
    const { sdk, card } = squareSdk()
    sdk.card.mockRejectedValueOnce(new Error('SDK error'))
    openCheckout('Square')
    await userEvent.click(screen.getByRole('button', { name: /^pay a\$/i }))
    await userEvent.click(await screen.findByRole('button', { name: 'Reload payment form' }))
    expect(await screen.findByRole('button', { name: 'Pay $25.00' })).toBeEnabled()
    expect(card.attach).toHaveBeenCalledTimes(1)
    expect(createPublicPaymentSession).toHaveBeenCalledTimes(1)
  })

  it('mounts Stripe for the original connected account without a popup, counter switch or saved secret', async () => {
    const popup = vi.spyOn(window, 'open').mockReturnValue(null)
    const checkout = { mount: vi.fn(), destroy: vi.fn() }
    const createEmbeddedCheckoutPage = vi.fn().mockResolvedValue(checkout)
    const Stripe = vi.fn(() => ({ createEmbeddedCheckoutPage }))
    vi.stubGlobal('Stripe', Stripe)
    createPublicPaymentSession.mockResolvedValueOnce({
      provider: 'Stripe', mode: 'stripeEmbedded',
      stripe: { publishableKey: 'pk_test_dineflow', accountId: 'acct_restaurant', clientSecret: 'private-session' },
    })
    const view = openCheckout('Stripe')
    await userEvent.click(screen.getByRole('button', { name: /^pay a\$/i }))
    await waitFor(() => expect(checkout.mount).toHaveBeenCalledWith(expect.any(HTMLDivElement)))
    expect(Stripe).toHaveBeenCalledWith('pk_test_dineflow', { stripeAccount: 'acct_restaurant' })
    expect(await createEmbeddedCheckoutPage.mock.calls[0][0].fetchClientSecret()).toBe('private-session')
    expect(document.body.textContent).not.toContain('private-session')
    expect(screen.queryByRole('button', { name: /pay at counter/i })).not.toBeInTheDocument()
    expect(popup).not.toHaveBeenCalled()
    view.unmount()
    expect(checkout.destroy).toHaveBeenCalledTimes(1)
  })
})

describe('checkout recovery without navigation state', () => {
  it('returns an empty or stale checkout to My Orders instead of the undefined root route', async () => {
    render(
      <MemoryRouter initialEntries={['/checkout']}>
        <Routes>
          <Route path="/checkout" element={<CheckoutPage />} />
          <Route path="/my-orders" element={<p>Recovered in My Orders</p>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('Recovered in My Orders')).toBeInTheDocument()
  })
})

/**
 * Stripe's expired Checkout page is a dead end — it says the session timed out and offers no link
 * back to the restaurant and no retry. Replacing DineFlow with it left the customer with nothing but
 * the browser Back button, so Checkout now opens beside this page instead of on top of it.
 */
describe('handing the customer over to hosted Checkout', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    createPublicPaymentSession.mockReset()
  })

  it('keeps this page alive with a retry when Checkout opened in its own tab', async () => {
    const tab = { location: { assign: vi.fn() }, focus: vi.fn(), close: vi.fn(), closed: false, opener: {} }
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    createPublicPaymentSession.mockResolvedValue({
      orderId: 'order-1',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_1',
    })

    renderCheckout()
    await userEvent.click(screen.getByRole('button', { name: /^pay a\$/i }))

    await waitFor(() => expect(screen.getByText('Payment opened in a new tab')).toBeInTheDocument())
    expect(tab.location.assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_1')
    // The way back that Stripe's expired page does not provide.
    expect(screen.getByRole('button', { name: /start payment again/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /check this order/i })).toBeInTheDocument()
  })

  it('does not draw a panel on a page it just navigated away from', async () => {
    // Popup blocked: the customer is sent to Checkout in this very tab, so there is no page left.
    vi.spyOn(window, 'open').mockReturnValue(null)
    const assign = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, assign } as Location)
    createPublicPaymentSession.mockResolvedValue({
      orderId: 'order-1',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_1',
    })

    renderCheckout()
    await userEvent.click(screen.getByRole('button', { name: /^pay a\$/i }))

    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_1'))
    expect(screen.queryByText('Payment opened in a new tab')).not.toBeInTheDocument()
  })

  it('closes the waiting tab when the session could not be created', async () => {
    const tab = { location: { assign: vi.fn() }, focus: vi.fn(), close: vi.fn(), closed: false, opener: {} }
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    createPublicPaymentSession.mockRejectedValue(new Error('Stripe is unavailable'))

    renderCheckout()
    await userEvent.click(screen.getByRole('button', { name: /^pay a\$/i }))

    await waitFor(() => expect(tab.close).toHaveBeenCalled())
    expect(tab.location.assign).not.toHaveBeenCalled()
  })
})

describe('CheckoutPage mobile counter payment option', () => {
  it('allows the dine-in title and supporting copy to wrap inside the button', () => {
    render(
      <MemoryRouter initialEntries={[{ pathname: '/checkout', state: navigationState }]}>
        <Routes>
          <Route path="/checkout" element={<CheckoutPage />} />
        </Routes>
      </MemoryRouter>,
    )

    const button = screen.getByRole('button', { name: /pay at counter after your meal/i })
    const title = screen.getByText('Pay at counter after your meal')
    const description = screen.getByText('Confirm this order now and settle the bill when you are ready')

    expect(button).toHaveClass('h-auto', 'whitespace-normal', 'px-3')
    expect(title).toHaveClass('break-words', 'min-w-0')
    expect(description).toHaveClass('w-full', 'break-words')
    // min-w-0 is what lets the title row shrink below its content and wrap. It must never stretch:
    // a full-width text block pushes the icon to the far edge, which is what left this option's
    // icon and label lined up with nothing, least of all the online button above it.
    expect(title.parentElement).toHaveClass('min-w-0')
    expect(title.parentElement).not.toHaveClass('flex-1')
    expect(title.parentElement).not.toHaveClass('w-full')
  })

  it('lays the counter option out like the online button above it', () => {
    render(
      <MemoryRouter initialEntries={[{ pathname: '/checkout', state: navigationState }]}>
        <Routes>
          <Route path="/checkout" element={<CheckoutPage />} />
        </Routes>
      </MemoryRouter>,
    )

    const counter = screen.getByRole('button', { name: /pay at counter after your meal/i })
    const title = screen.getByText('Pay at counter after your meal')

    // Both choices centre their icon and label as one group; the counter option used to left-align
    // its text instead, so the two buttons read as different kinds of control.
    expect(counter).toHaveClass('justify-center', 'text-center')
    expect(title.parentElement).toHaveClass('items-center')
  })
})

/**
 * The refresh case: choosing counter payment used to live only in React state, so reloading the
 * page put a settled order back in front of the customer with a "Pay" button on it.
 */
describe('reopening checkout after a refresh', () => {
  it('confirms the order instead of billing again when it is set to counter payment', () => {
    render(
      <MemoryRouter
        initialEntries={[{
          pathname: '/checkout',
          state: {
            ...navigationState,
            order: { ...navigationState.order, paymentMethod: 'PayAtCounter' },
          },
        }]}
      >
        <Routes>
          <Route path="/checkout" element={<CheckoutPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByText('Order placed')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^pay a\$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /pay at counter/i })).not.toBeInTheDocument()
  })

  it('shows settlement when an old checkout is restored after cash was taken', async () => {
    const credential = { orderId: 'order-1', guestAccessToken: 'guest-token' }
    guestHistory.stored.mockReturnValue([credential, { orderId: 'other' }])
    guestHistory.fetch.mockResolvedValue([{ ...navigationState.order, paymentMethod: 'PayAtCounter', paymentStatus: 'Paid' }])
    try {
      renderCheckout()
      expect(await screen.findByText('Order settled')).toBeInTheDocument()
      expect(guestHistory.fetch).toHaveBeenCalledWith([credential])
      expect(screen.queryByRole('button', { name: /^pay /i })).not.toBeInTheDocument()
      expect(screen.queryByText(/pay at the counter/i)).not.toBeInTheDocument()
    } finally {
      guestHistory.stored.mockReturnValue([])
      guestHistory.fetch.mockReset()
    }
  })

  it('still offers payment for an order that has not chosen counter payment', () => {
    render(
      <MemoryRouter initialEntries={[{ pathname: '/checkout', state: navigationState }]}>
        <Routes>
          <Route path="/checkout" element={<CheckoutPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByRole('button', { name: /^pay a\$/i })).toBeInTheDocument()
    expect(screen.queryByText('Order placed')).not.toBeInTheDocument()
  })
})
