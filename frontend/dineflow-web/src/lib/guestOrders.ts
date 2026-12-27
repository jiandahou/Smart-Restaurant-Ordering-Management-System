const guestOrderCookieName = 'dineflow.guestOrderIds'
export const guestOrderRetentionDays = 90
const guestOrderCookieMaxAgeSeconds = 60 * 60 * 24 * guestOrderRetentionDays
const maximumStoredGuestOrders = 50
// Leave room for the cookie name and attributes. An oversized assignment is silently ignored.
const guestCookieValueLimit = 3900
const compactOrderId = /^([a-f\d]{8})([a-f\d]{4})([a-f\d]{4})([a-f\d]{4})([a-f\d]{12})$/i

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

// Keep short histories compatible with previous clients. With 28 normal orders the
// encoded JSON already fills the cookie. Store longer lists as deadline|id:token|…
// with UUID punctuation omitted so all 50 links fit in the same browser cookie.
function encodeGuestOrderAccess(orders: StoredGuestOrder[], expiresAt: number) {
  const json = encodeURIComponent(JSON.stringify([{ ...orders[0], expiresAt }, ...orders.slice(1)]))
  if (json.length <= guestCookieValueLimit) return json

  let value = `v2|${expiresAt}`
  for (const { orderId, guestAccessToken } of orders) {
    const hex = orderId.replaceAll('-', '')
    const id = compactOrderId.test(hex) && hex.replace(compactOrderId, '$1-$2-$3-$4-$5') === orderId
      ? hex
      : '_' + encodeURIComponent(orderId)
    const link = `|${id}:${encodeURIComponent(guestAccessToken ?? '')}`
    if (value.length + link.length > guestCookieValueLimit) break
    value += link
  }
  return value
}

function decodeCompactAccess(value: string) {
  const [, deadline, ...links] = value.split('|')
  const orders: StoredGuestOrder[] = []
  for (const link of links.slice(0, maximumStoredGuestOrders)) {
    const [id, token] = link.split(':')
    if (!id || token === undefined) continue
    const orderId = id.startsWith('_')
      ? decodeURIComponent(id.slice(1))
      : id.replace(compactOrderId, '$1-$2-$3-$4-$5')
    if (orderId) orders.push({ orderId, guestAccessToken: token ? decodeURIComponent(token) : null })
  }
  return { orders, expiresAt: expiryTime(Number(deadline)) }
}

/** Legacy id arrays, token-bearing JSON and compact histories share one browser deadline. */
function parseGuestOrderAccess(rawValue?: string | null, browserExpiry?: unknown): GuestOrderAccess {
  const empty = { orders: [], expiresAt: null }
  if (!rawValue) return empty

  try {
    if (rawValue.startsWith('v2|')) {
      const { orders, expiresAt } = decodeCompactAccess(rawValue)
      return orders.length ? { orders, expiresAt: expiryTime(browserExpiry) ?? expiresAt } : empty
    }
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

  const expiresAt = Date.now() + guestOrderCookieMaxAgeSeconds * 1000
  const nextOrders = [
    { orderId, guestAccessToken: guestAccessToken ?? previousToken },
    ...existing.filter((entry) => entry.orderId !== orderId),
  ].slice(0, maximumStoredGuestOrders)

  writeCookie(guestOrderCookieName, encodeGuestOrderAccess(nextOrders, expiresAt))
}
