const guestOrderCookieName = 'dineflow.guestOrderIds'
export const guestOrderRetentionDays = 90
const guestOrderCookieMaxAgeSeconds = 60 * 60 * 24 * guestOrderRetentionDays
const maximumStoredGuestOrders = 50

/**
 * A guest order is reachable only by presenting the token issued when it was placed. The order id
 * is a plain identifier that shows up in logs, printed tickets and support threads, so it is not
 * treated as a secret on its own.
 */
export type StoredGuestOrder = {
  orderId: string
  guestAccessToken: string | null
}

type GuestOrderAccess = {
  orders: StoredGuestOrder[]
  /** Expiry of this browser's saved links, separate from individual payment deadlines. */
  expiresAt: number | null
}

function readCookie(name: string) {
  try {
    const prefix = `${name}=`
    const cookie = document.cookie.split(';').map((entry) => entry.trim())
      .find((entry) => entry.startsWith(prefix))
    return cookie ? cookie.slice(prefix.length) : null
  } catch {
    return null
  }
}

function writeCookie(name: string, value: string) {
  try {
    document.cookie = [
      `${name}=${value}`,
      'Path=/',
      `Max-Age=${guestOrderCookieMaxAgeSeconds}`,
      'SameSite=Lax',
    ].join('; ')
  } catch {
    // A browser blocking cookies must not interrupt an already successful checkout.
  }
}

function expiryTime(value: unknown): number | null {
  return typeof value === 'number' && value > 0 && Number.isFinite(new Date(value).getTime())
    ? value
    : null
}

/**
 * Reads both the current shape and the original id-only array, so orders saved before tokens
 * existed are not silently dropped from a customer's order list.
 */
function parseGuestOrderAccess(rawValue?: string | null, browserExpiry?: unknown): GuestOrderAccess {
  const empty = { orders: [], expiresAt: null }
  if (!rawValue) return empty

  try {
    const parsed = JSON.parse(decodeURIComponent(rawValue))
    if (!Array.isArray(parsed)) {
      return empty
    }

    const orders = parsed
      .map((entry): StoredGuestOrder | null => {
        if (typeof entry === 'string' && entry.length > 0) {
          return { orderId: entry, guestAccessToken: null }
        }

        if (entry && typeof entry === 'object' && typeof entry.orderId === 'string' && entry.orderId) {
          return {
            orderId: entry.orderId,
            guestAccessToken: typeof entry.guestAccessToken === 'string' ? entry.guestAccessToken : null,
          }
        }

        return null
      })
      .filter((entry): entry is StoredGuestOrder => entry !== null)
      .slice(0, maximumStoredGuestOrders)
    if (!orders.length) return empty

    // A new checkout rewrites the entire cookie. Prefer the browser's actual
    // deadline where available, including for links saved by older versions.
    return { orders, expiresAt: expiryTime(browserExpiry) ?? expiryTime(parsed[0]?.expiresAt) }
  } catch {
    return empty
  }
}

export function getStoredGuestOrders(): StoredGuestOrder[] {
  return parseGuestOrderAccess(readCookie(guestOrderCookieName)).orders
}

export async function getGuestOrderAccess(): Promise<GuestOrderAccess> {
  try {
    const cookie = await globalThis.cookieStore?.get(guestOrderCookieName)
    if (cookie?.value) {
      return parseGuestOrderAccess(cookie.value, 'expires' in cookie ? cookie.expires : null)
    }
  } catch {
    // The Cookie Store API may be unavailable even when document.cookie works.
  }
  return parseGuestOrderAccess(readCookie(guestOrderCookieName))
}

export function getGuestOrderIds() {
  return getStoredGuestOrders().map((entry) => entry.orderId)
}

export function rememberGuestOrder(
  orderId: string | null | undefined,
  guestAccessToken: string | null = null,
) {
  if (!orderId) {
    return
  }

  const existing = getStoredGuestOrders()
  // Never downgrade a stored token to null: checkout returns it once, and later calls that only
  // know the id must not wipe the only copy the customer has.
  const previousToken = existing.find((entry) => entry.orderId === orderId)?.guestAccessToken ?? null

  // Keep the array readable by older clients. Only the first entry carries
  // the shared deadline, which the parser strips from every API request.
  const expiresAt = Date.now() + guestOrderCookieMaxAgeSeconds * 1000
  const nextOrders = [
    { orderId, guestAccessToken: guestAccessToken ?? previousToken, expiresAt },
    ...existing.filter((entry) => entry.orderId !== orderId),
  ].slice(0, maximumStoredGuestOrders)

  writeCookie(guestOrderCookieName, encodeURIComponent(JSON.stringify(nextOrders)))
}
