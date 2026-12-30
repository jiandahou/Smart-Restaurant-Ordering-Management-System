import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createOrderCheckoutSession, selectPaymentProvider, transitionAdminOrder,
} from './auth'
import { createPublicPaymentSession } from './carts'

function response(data: unknown) {
  return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

describe('restaurant payment API', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('sends provider selection only for the chosen venue and keeps the Square location off Stripe requests', async () => {
    const fetch = vi.fn().mockImplementation(async () => response({}))
    vi.stubGlobal('fetch', fetch)
    await selectPaymentProvider('one', 'Square', 'mel')
    await selectPaymentProvider('two', 'Stripe')
    expect(fetch.mock.calls[0][0]).toBe('/api/restaurant/one/payment-provider')
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ provider: 'Square', locationId: 'mel' })
    expect(fetch.mock.calls[1][0]).toBe('/api/restaurant/two/payment-provider')
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ provider: 'Stripe' })
  })

  it('uses the cart credential header or guest order body and keeps tokens out of URLs and storage', async () => {
    const fetch = vi.fn().mockImplementation(async () => response({ mode: 'complete', paymentStatus: 'Paid' }))
    vi.stubGlobal('fetch', fetch)
    const checkout = { embedded: true, locationId: 'syd', amountCents: 1250, squareToken: 'cnon:order-card' }
    await createPublicPaymentSession('table', 'test-diner', checkout)
    await createOrderCheckoutSession({ orderId: 'dinner', guestAccessToken: 'guest', checkout })
    const [[cartUrl, cartOptions], [orderUrl, orderOptions]] = fetch.mock.calls
    expect(cartUrl).toBe('/api/public/carts/table/payment-session')
    expect(new Headers(cartOptions.headers).get('X-Cart-Participant-Token')).toBe('test-diner')
    expect(JSON.parse(cartOptions.body)).toEqual(checkout)
    expect(orderUrl).toBe('/api/payments/checkout-session/order')
    expect(JSON.parse(orderOptions.body)).toEqual({ orderId: 'dinner', guestAccessToken: 'guest', checkout })
    expect(JSON.stringify(localStorage)).not.toContain('cnon:order-card')
    expect(JSON.stringify(sessionStorage)).not.toContain('cnon:order-card')
  })

  it('keeps the updated order available when a rejection refund is pending or failed', async () => {
    const order = { id: 'one', status: 'Rejected' }
    const pending = { failed: false, pending: true, message: 'Waiting', amountCents: 200 }
    const failed = { failed: true, message: 'Reconnect', amountCents: 200 }
    const fetch = vi.fn().mockResolvedValueOnce(response({ order, refund: pending }))
      .mockResolvedValueOnce(response({ order, refund: failed }))
      .mockResolvedValueOnce(response(order))
    vi.stubGlobal('fetch', fetch)
    const reject = () => transitionAdminOrder('one', 'Reject', 'Kitchen closed', 'Pending')
    expect(await reject()).toEqual({ ...order, refundOutcome: pending })
    expect(await reject()).toEqual({ ...order, refundOutcome: failed })
    expect(await reject()).toEqual(order)
  })
})
