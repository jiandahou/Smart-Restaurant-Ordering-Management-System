import { checkoutCart, getCart, joinCart, type Cart, type CheckoutCartResponse } from '@/api/carts'
import type { PublicOrderingContext } from '@/api/publicMenu'
import { LEGAL_VERSIONS } from '@/legal/legalConfig'
import { cartSessionBelongsToSomeoneElse } from './cartSessionIdentity'
import { cartSessionIsGone } from './cartSessionRecovery'
import type { CustomerMenuOrderType } from './customerMenuNavigation'
import { rememberGuestOrder } from './guestOrders'

type StoredCart = {
  cartId: string
  participantToken: string
  participantId: string
  identity: string
  checkoutPending?: boolean
}

export type MenuCartSession = {
  cart: Cart
  participantToken: string
  participantId: string
  recoveredOrder?: CheckoutCartResponse
}

export function cartStorageKey(restaurantId: string, orderType: string, qrToken?: string) {
  return qrToken
    ? `dineflow.customer-cart.table:${qrToken}`
    : `dineflow.customer-cart.restaurant:${restaurantId}:${orderType.toLowerCase()}`
}

function storedCart(key: string): StoredCart | null {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) ?? 'null') as StoredCart | null
    return data?.cartId && data.participantToken && data.participantId && data.identity ? data : null
  } catch {
    return null
  }
}

// A replay can return the order reference to a different diner. Only the owner can pay.
export function ownsCheckout(result: CheckoutCartResponse, identity: string) {
  return result.order.customerId
    ? result.order.customerId === identity
    : Boolean(result.guestAccessToken)
}

// Polls, SignalR and responses to edits can arrive in any order, including after submission.
export function canApplyCartSnapshot(current: Cart | null, next: Cart) {
  if (!current || current.id !== next.id) return false
  if (current.status !== 'Active' && next.status !== current.status) return false
  if ((next.tableCheckout?.version ?? 0) < (current.tableCheckout?.version ?? 0)) return false
  return Date.parse(next.updatedAt ?? next.createdAt) >= Date.parse(current.updatedAt ?? current.createdAt)
}

// This tab can retry a lost reply. Simply seeing a Submitted cart on another diner's
// phone is never a reason to submit it again or replace the owner's guest credential.
export async function submitMenuCart(cart: Cart, participantToken: string, qrToken?: string) {
  const key = cartStorageKey(cart.restaurantId, cart.orderType, qrToken)
  const stored = storedCart(key)
  const ownsSession = () => {
    const current = storedCart(key)
    return current?.cartId === cart.id && current.participantToken === participantToken
  }
  if (stored && ownsSession()) {
    sessionStorage.setItem(key, JSON.stringify({ ...stored, checkoutPending: true }))
  }

  try {
    const result = await checkoutCart(cart.id, participantToken, {
      expectedCheckoutVersion: cart.tableCheckout?.version,
      expectedCartUpdatedAt: cart.tableCheckout ? cart.updatedAt ?? cart.createdAt : undefined,
      acceptedCustomerTermsVersion: LEGAL_VERSIONS.customerTerms,
      acknowledgedPrivacyPolicyVersion: LEGAL_VERSIONS.privacyPolicy,
      acknowledgedAllergenNoticeVersion: LEGAL_VERSIONS.allergenNotice,
    })
    if (result.guestAccessToken) rememberGuestOrder(result.order.id, result.guestAccessToken)
    // History keeps the checkout details. The menu needs a fresh cart on the next visit.
    if (ownsSession()) sessionStorage.removeItem(key)
    return result
  } catch (error) {
    // Preserve intent across disconnects, timeouts and server errors. A rejected
    // mutation (e.g. sold out) should never recover another participant's later order.
    const status = (error as { status?: number } | null)?.status
    if (stored && status && status >= 400 && status < 500 && status !== 408 && ownsSession()) {
      sessionStorage.setItem(key, JSON.stringify({ ...stored, checkoutPending: false }))
    }
    throw error
  }
}

export async function loadOrJoinCart(
  context: PublicOrderingContext,
  orderType: CustomerMenuOrderType,
  identity: string,
  qrToken?: string,
): Promise<MenuCartSession> {
  if (!context.restaurant.isOrderingAvailable) throw new Error(context.restaurant.orderingStatusMessage)

  const restaurantId = context.restaurant.id
  const key = cartStorageKey(restaurantId, orderType, qrToken)
  const stored = storedCart(key)
  if (stored && !cartSessionBelongsToSomeoneElse(stored.identity, identity)) {
    const { cartId, participantToken, participantId } = stored
    try {
      const cart = await getCart(cartId, participantToken)
      if (cart.status === 'Active') return { cart, participantToken, participantId }
      const submitter = cart.tableCheckout?.participantId
      if (cart.status === 'Submitted' && stored.checkoutPending === true && (!submitter || submitter === participantId)) {
        const recoveredOrder = await submitMenuCart(cart, participantToken, qrToken)
        if (ownsCheckout(recoveredOrder, identity)) return { cart, participantToken, participantId, recoveredOrder }
      }
    } catch (error) {
      if (!cartSessionIsGone(error)) throw error
    }
  }

  if (stored) sessionStorage.removeItem(key)
  const { cart, participantId, participantToken } = await joinCart(
    qrToken ? { tableQrToken: qrToken } : { restaurantId, orderType },
  )
  sessionStorage.setItem(key, JSON.stringify({
    cartId: cart.id,
    participantToken,
    participantId,
    identity,
  } satisfies StoredCart))
  return { cart, participantToken, participantId }
}
