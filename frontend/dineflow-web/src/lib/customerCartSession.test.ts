import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkoutCart, getCart, joinCart, type Cart, type CheckoutCartResponse } from '@/api/carts'
import type { PublicOrderingContext } from '@/api/publicMenu'
import { rememberGuestOrder } from './guestOrders'
import { canApplyCartSnapshot, cartStorageKey, loadOrJoinCart, ownsCheckout, submitMenuCart } from './customerCartSession'

vi.mock('@/api/carts', () => ({ checkoutCart: vi.fn(), getCart: vi.fn(), joinCart: vi.fn() }))
vi.mock('./guestOrders', () => ({ rememberGuestOrder: vi.fn() }))

const venue = { restaurant: { id: 'store', isOrderingAvailable: true } } as PublicOrderingContext
const submitted = { id: 'a', restaurantId: 'store', orderType: 'DineIn', status: 'Submitted' } as Cart
const active = { ...submitted, status: 'Active' }
const answer = { order: { id: 'my-order' }, guestAccessToken: 'new' } as CheckoutCartResponse
const key = cartStorageKey('store', 'DineIn', 'table-one')
const stored = { cartId: 'a', participantId: 'diner', participantToken: 'mine', identity: 'guest' }

describe('updates arriving at the same table out of order', () => {
  const tableCheckout = { version: 3, participantId: 'diner', diners: [] }
  const current = { ...active, updatedAt: '2026-12-01T05:00:00Z', tableCheckout }

  it('ignores an older choice, older items and all replies for another cart', () => {
    expect(canApplyCartSnapshot(current, { ...current, tableCheckout: { ...tableCheckout, version: 2 } })).toBe(false)
    expect(canApplyCartSnapshot(current, { ...current, updatedAt: '2026-12-01T04:59:59Z' })).toBe(false)
    expect(canApplyCartSnapshot(current, { ...current, id: 'b' })).toBe(false)
    expect(canApplyCartSnapshot(null, current)).toBe(false)
  })

  it('accepts presence updates at the same timestamp but never reopens a submitted cart', () => {
    const completed = { ...current, status: 'Submitted' }
    expect(canApplyCartSnapshot(current, { ...current, tableCheckout: { ...tableCheckout, diners: [
      { participantId: 'diner', number: 1, isActive: true },
    ] } })).toBe(true)
    expect(canApplyCartSnapshot(current, completed)).toBe(true)
    expect(canApplyCartSnapshot(completed, current)).toBe(false)
  })
})

describe('returning to a menu after checkout', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    sessionStorage.clear()
    sessionStorage.setItem(key, JSON.stringify(stored))
    vi.mocked(getCart).mockResolvedValue(submitted)
    vi.mocked(checkoutCart).mockResolvedValue(answer)
    vi.mocked(joinCart).mockResolvedValue({ cart: { ...active, id: 'new' }, participantId: 'b', participantToken: 'next' })
  })

  it('rejoins the table when a different diner submitted the cart', async () => {
    const result = await loadOrJoinCart(venue, 'DineIn', 'guest', 'table-one')
    expect(result.cart.id).toBe('new')
    expect(joinCart).toHaveBeenCalledWith({ tableQrToken: 'table-one' })
    expect(checkoutCart).not.toHaveBeenCalled()
    expect(rememberGuestOrder).not.toHaveBeenCalled()
  })

  it('sends the reviewed version and skips recovery after another diner takes over', async () => {
    const tableCheckout = { version: 4, participantId: 'diner', diners: [] }
    const updatedAt = '2026-12-01T04:59:00.123456Z'
    vi.mocked(checkoutCart).mockRejectedValueOnce(new TypeError('offline'))
    await expect(submitMenuCart({ ...active, tableCheckout, updatedAt }, 'mine', 'table-one')).rejects.toThrow('offline')
    expect(checkoutCart).toHaveBeenCalledWith('a', 'mine', expect.objectContaining({
      expectedCheckoutVersion: 4, expectedCartUpdatedAt: updatedAt,
    }))
    vi.mocked(getCart).mockResolvedValueOnce({
      ...submitted, tableCheckout: { ...tableCheckout, version: 5, participantId: 'someone-else' },
    })
    const result = await loadOrJoinCart(venue, 'DineIn', 'guest', 'table-one')
    expect(result.cart.id).toBe('new')
    expect(checkoutCart).toHaveBeenCalledOnce()
    expect(rememberGuestOrder).not.toHaveBeenCalled()
  })

  it('leaves checkout to the owner if two diners submit at the same time', async () => {
    const otherGuest = { ...answer, guestAccessToken: null }
    const customer = { ...otherGuest, order: { ...answer.order, customerId: 'owner' } }
    expect(ownsCheckout(customer, 'owner')).toBe(true)
    expect(ownsCheckout(customer, 'other')).toBe(false)
    expect(ownsCheckout(customer, 'guest')).toBe(false)
    expect(ownsCheckout(otherGuest, 'guest')).toBe(false)
    sessionStorage.setItem(key, JSON.stringify({ ...stored, checkoutPending: true }))
    vi.mocked(checkoutCart).mockResolvedValue(otherGuest)
    const result = await loadOrJoinCart(venue, 'DineIn', 'guest', 'table-one')
    expect(result.recoveredOrder).toBeUndefined()
    expect(result.cart.id).toBe('new')
    expect(rememberGuestOrder).not.toHaveBeenCalled()
  })

  it('returns to a new takeaway cart after a successful response', async () => {
    const takeaway = cartStorageKey('store', 'Takeaway')
    sessionStorage.setItem(takeaway, JSON.stringify(stored))
    await submitMenuCart({ ...active, orderType: 'Takeaway' }, 'mine')
    expect(rememberGuestOrder).toHaveBeenCalledWith('my-order', 'new')
    expect(sessionStorage.getItem(takeaway)).toBeNull()
    expect(sessionStorage.getItem(key)).not.toBeNull()
    const result = await loadOrJoinCart(venue, 'Takeaway', 'guest')
    expect(result.cart.id).toBe('new')
    expect(checkoutCart).toHaveBeenCalledOnce()
  })

  it('recovers a committed checkout whose response was lost, exactly once', async () => {
    vi.mocked(checkoutCart).mockRejectedValueOnce(new TypeError('offline'))
    await expect(submitMenuCart(active, 'mine', 'table-one')).rejects.toThrow('offline')
    const result = await loadOrJoinCart(venue, 'DineIn', 'guest', 'table-one')
    expect(result.recoveredOrder).toEqual(answer)
    expect(rememberGuestOrder).toHaveBeenCalledWith('my-order', 'new')
    expect(sessionStorage.getItem(key)).toBeNull()
    await loadOrJoinCart(venue, 'DineIn', 'guest', 'table-one')
    expect(checkoutCart).toHaveBeenCalledTimes(2)
  })

  it('does not retry a rejected checkout after another diner submits', async () => {
    vi.mocked(checkoutCart).mockRejectedValueOnce({ status: 409 })
    await expect(submitMenuCart(active, 'mine', 'table-one')).rejects.toMatchObject({ status: 409 })
    await loadOrJoinCart(venue, 'DineIn', 'guest', 'table-one')
    expect(checkoutCart).toHaveBeenCalledOnce()
    expect(joinCart).toHaveBeenCalledOnce()
  })

  it('leaves a newer session untouched when an earlier reply arrives late', async () => {
    let finish!: (response: CheckoutCartResponse) => void
    vi.mocked(checkoutCart).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const request = submitMenuCart(active, 'mine', 'table-one')
    const newer = JSON.stringify({ ...stored, cartId: 'other' })
    sessionStorage.setItem(key, newer)
    finish(answer)
    await request
    expect(sessionStorage.getItem(key)).toBe(newer)
  })
})
