import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getGuestOrderAccess, getStoredGuestOrders, rememberGuestOrder } from './guestOrders'

const cookieName = 'dineflow.guestOrderIds'
const day = 86_400_000
const first = { orderId: 'order-1', guestAccessToken: 'test-token' }

function save(value: unknown) {
  document.cookie = `${cookieName}=${encodeURIComponent(JSON.stringify(value))}; Path=/`
}

beforeEach(() => {
  vi.stubGlobal('cookieStore', undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.cookie = `${cookieName}=; Max-Age=0; Path=/`
})

describe('guest order access', () => {
  it('renews one shared deadline on writes and never sends metadata to the orders API', async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    rememberGuestOrder(first.orderId, first.guestAccessToken)
    clock.mockReturnValue(now + day)
    expect(await getGuestOrderAccess()).toEqual({ orders: [first], expiresAt: now + 90 * day })
    rememberGuestOrder('order-2')
    expect(await getGuestOrderAccess()).toEqual({
      orders: [{ orderId: 'order-2', guestAccessToken: null }, first], expiresAt: now + 91 * day,
    })
    rememberGuestOrder(first.orderId)
    expect(getStoredGuestOrders()).toEqual([first, { orderId: 'order-2', guestAccessToken: null }])
  })

  it('uses the browser deadline even when it is earlier than the requested lifetime', async () => {
    const expires = Date.now() + day
    const value = encodeURIComponent(JSON.stringify([{ ...first, expiresAt: expires + day }]))
    const get = vi.fn().mockResolvedValue({ value, expires })
    vi.stubGlobal('cookieStore', { get })
    expect(await getGuestOrderAccess()).toEqual({ orders: [first], expiresAt: expires })
    expect(get).toHaveBeenCalledWith(cookieName)
  })

  it('keeps legacy links without inventing an expiry when the browser only returns the value', async () => {
    const value = encodeURIComponent(JSON.stringify(['legacy', first]))
    vi.stubGlobal('cookieStore', { get: vi.fn().mockResolvedValue({ value }) })
    expect(await getGuestOrderAccess()).toEqual({
      orders: [{ orderId: 'legacy', guestAccessToken: null }, first], expiresAt: null,
    })
  })

  it('falls back to document.cookie when cookieStore is unavailable or blocked', async () => {
    vi.stubGlobal('cookieStore', { get: vi.fn().mockRejectedValue(new Error('Blocked')) })
    save([{ ...first, expiresAt: 1e99 }])
    expect(await getGuestOrderAccess()).toEqual({ orders: [first], expiresAt: null })
    document.cookie = `${cookieName}=%ZZ; Path=/`
    expect(await getGuestOrderAccess()).toEqual({ orders: [], expiresAt: null })
  })

  it('does not interrupt checkout when cookies are disabled', async () => {
    vi.spyOn(document, 'cookie', 'get').mockImplementation(() => { throw new Error('Blocked') })
    vi.spyOn(document, 'cookie', 'set').mockImplementation(() => { throw new Error('Blocked') })
    expect(() => rememberGuestOrder(first.orderId, first.guestAccessToken)).not.toThrow()
    expect(await getGuestOrderAccess()).toEqual({ orders: [], expiresAt: null })
  })
})
