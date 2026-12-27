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

  it('keeps the 50 most recent issued links within one cookie, including after a token refresh', async () => {
    const entries = Array.from({ length: 54 }, (_, i) => ({
      orderId: `0123abcd-1234-4567-8932-${String(i).padStart(12, '0')}`,
      guestAccessToken: String(i).padStart(43, 'x'),
    }))
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    for (const entry of entries) {
      rememberGuestOrder(entry.orderId, entry.guestAccessToken)
      expect(document.cookie.length).toBeLessThan(4096)
      expect(getStoredGuestOrders()[0]).toEqual(entry)
    }
    const latest = entries.slice(-50).reverse()
    expect(await getGuestOrderAccess()).toEqual({ orders: latest, expiresAt: now + 90 * day })
    const renewed = { ...latest[3], guestAccessToken: 'y'.repeat(43) }
    rememberGuestOrder(renewed.orderId, renewed.guestAccessToken)
    expect(getStoredGuestOrders()).toEqual([renewed, ...latest.filter((link) => link.orderId !== renewed.orderId)])
  })

  it('retains legacy links and separators when an old history outgrows JSON', async () => {
    const legacy = { orderId: 'old|id:11', guestAccessToken: 'legacy:token|value' }
    save(['older', legacy])
    for (let i = 0; i < 34; i++) rememberGuestOrder(`order-${i}`, 't'.repeat(43))
    expect(getStoredGuestOrders().slice(-2)).toEqual([{ orderId: 'older', guestAccessToken: null }, legacy])
    const expires = Date.now() + day
    const value = document.cookie.slice(cookieName.length + 1)
    vi.stubGlobal('cookieStore', { get: vi.fn().mockResolvedValue({ value, expires }) })
    expect((await getGuestOrderAccess()).expiresAt).toBe(expires)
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
