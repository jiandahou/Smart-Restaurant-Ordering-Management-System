import { afterEach, describe, expect, it } from 'vitest'
import {
  API_ORIGIN_STORAGE_KEY,
  getConfiguredApiOrigin,
  isCapacitorAndroid,
  isCapacitorNativeRuntime,
  normalizeApiOrigin,
  resolveApiUrl,
  setConfiguredApiOrigin,
} from './apiOrigin'

const originalCapacitor = (globalThis as { Capacitor?: unknown }).Capacitor

function setCapacitorMock(value: unknown) {
  if (value === undefined) {
    delete (globalThis as { Capacitor?: unknown }).Capacitor
  } else {
    ;(globalThis as { Capacitor?: unknown }).Capacitor = value
  }
}

afterEach(() => {
  window.localStorage.clear()
  setCapacitorMock(originalCapacitor)
})

describe('apiOrigin', () => {
  it('validates and normalizes http/https origins', () => {
    expect(normalizeApiOrigin('https://dineflow.theunknownfish.com/')).toBe('https://dineflow.theunknownfish.com')
    expect(normalizeApiOrigin('http://192.168.0.10:5000')).toBe('http://192.168.0.10:5000')
    expect(normalizeApiOrigin('ftp://example.com')).toBeNull()
    expect(normalizeApiOrigin('https://user:pass@example.com')).toBeNull()
    expect(normalizeApiOrigin('https://example.com/api')).toBeNull()
    expect(normalizeApiOrigin('https://example.com?foo=bar')).toBeNull()
  })

  it('leaves relative paths untouched on normal web browsers even if localStorage has an origin', () => {
    setCapacitorMock(undefined)
    window.localStorage.setItem(API_ORIGIN_STORAGE_KEY, 'https://evil.example.com')

    expect(isCapacitorNativeRuntime()).toBe(false)
    expect(isCapacitorAndroid()).toBe(false)
    expect(getConfiguredApiOrigin()).toBe('')
    expect(resolveApiUrl('/api/orders')).toBe('/api/orders')
  })

  it('prefixes relative paths when running inside Capacitor Android with a configured server origin', () => {
    setCapacitorMock({
      isNativePlatform: () => true,
      getPlatform: () => 'android',
    })
    setConfiguredApiOrigin('https://dineflow.theunknownfish.com/')

    expect(isCapacitorNativeRuntime()).toBe(true)
    expect(isCapacitorAndroid()).toBe(true)
    expect(resolveApiUrl('/api/orders')).toBe('https://dineflow.theunknownfish.com/api/orders')
    expect(resolveApiUrl('api/hubs/orders')).toBe('https://dineflow.theunknownfish.com/api/hubs/orders')
    expect(resolveApiUrl('https://other.example.com/health')).toBe('https://other.example.com/health')
  })
})
