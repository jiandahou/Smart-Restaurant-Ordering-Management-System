export const API_ORIGIN_STORAGE_KEY = 'dineflow.apiOrigin.v1'

type CapacitorGlobal = {
  isNativePlatform?: () => boolean
  getPlatform?: () => string
}

function getCapacitorGlobal(): CapacitorGlobal | undefined {
  return (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor
}

/** True only when running inside a Capacitor native shell (Android/iOS), never in a normal browser. */
export function isCapacitorNativeRuntime(): boolean {
  return Boolean(getCapacitorGlobal()?.isNativePlatform?.())
}

/** True only when running inside the Capacitor Android shell. */
export function isCapacitorAndroid(): boolean {
  const cap = getCapacitorGlobal()
  return Boolean(cap?.isNativePlatform?.()) && cap?.getPlatform?.() === 'android'
}

/** Validates an API server origin (http/https scheme, no credentials/query/fragment) and strips trailing slashes. */
export function normalizeApiOrigin(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
  if (parsed.pathname && parsed.pathname !== '/') return null

  return parsed.origin
}

/** Returns the configured API server origin inside Capacitor native runtimes; empty string on desktop/mobile web. */
export function getConfiguredApiOrigin(): string {
  if (!isCapacitorNativeRuntime() || typeof window === 'undefined') return ''
  try {
    const raw = window.localStorage.getItem(API_ORIGIN_STORAGE_KEY)
    return raw ? (normalizeApiOrigin(raw) ?? '') : ''
  } catch {
    return ''
  }
}

export function setConfiguredApiOrigin(raw: string | null): string {
  if (typeof window === 'undefined') return ''
  if (!raw || !raw.trim()) {
    window.localStorage.removeItem(API_ORIGIN_STORAGE_KEY)
    return ''
  }
  const normalized = normalizeApiOrigin(raw)
  if (!normalized) {
    throw new Error('Enter a valid server URL such as https://dineflow.theunknownfish.com')
  }
  window.localStorage.setItem(API_ORIGIN_STORAGE_KEY, normalized)
  return normalized
}

/**
 * Prefixes relative API / SignalR paths with the configured backend origin inside Capacitor native shells.
 * Strictly a no-op for normal web browsers and already-absolute URLs.
 */
export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path
  const origin = getConfiguredApiOrigin()
  if (!origin) return path
  return `${origin}${path.startsWith('/') ? '' : '/'}${path}`
}
