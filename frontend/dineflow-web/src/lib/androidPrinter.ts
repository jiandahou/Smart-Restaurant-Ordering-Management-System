import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { isCapacitorAndroid } from '@/lib/apiOrigin'

export type AndroidTransport = 'Tcp9100' | 'SerialBluetooth' | 'Usb'

export interface EscPosPacingConfig {
  chunkSizeBytes: number
  chunkDelayMs: number
  drainDelayMs: number
  cooldownMs: number
  connectTimeoutMs: number
  writeTimeoutMs: number
}

export interface AndroidPermissionStatus {
  bluetoothConnect: boolean
  bluetoothScan: boolean
  notifications: boolean
}

export interface AndroidAssignedStationSummary {
  stationKey: string
  name: string
  stationRole: string
  transport: string
  printerHost: string | null
  printerPort: number | null
  autoPrintEnabled: boolean
  paperWidthMm: number
}

export interface AndroidPrinterStatus {
  platform: 'android'
  apiLevel: number
  paired: boolean
  deviceId: string | null
  deviceName: string | null
  restaurantId: string | null
  restaurantName: string | null
  serverUrl: string | null
  pollIntervalSeconds: number
  heartbeatIntervalSeconds: number
  allowInsecureHttp: boolean
  cooldownMs: number
  autoStartOnBoot: boolean
  keepScreenAwake: boolean
  serviceRunning: boolean
  lastPollAt: string | null
  lastHeartbeatAt: string | null
  lastPrintAt: string | null
  lastError: string | null
  pendingQueueCount: number
  permissions: AndroidPermissionStatus
  ignoringBatteryOptimizations: boolean
  assignedStations: AndroidAssignedStationSummary[]
}

export interface AndroidBluetoothPrinter {
  name: string
  address: string
  bonded: boolean
  isLikelyPrinter: boolean
}

export interface AndroidUsbPrinter {
  deviceId: number
  deviceName: string
  vendorId: number
  productId: number
  manufacturerName: string | null
  productName: string | null
  serialNumber: string | null
  key: string
  hasPermission: boolean
  isLikelyPrinter: boolean
  interfaceClass: number
  hasBulkOut: boolean
}

export interface AndroidPrintEvent {
  type: 'claimed' | 'sending' | 'completed' | 'failed' | 'unknown' | 'testCompleted' | 'testFailed'
  id: string
  stationKey: string
  detail?: string | null
  error?: string | null
}

export interface AndroidRunOnceResult {
  claimedJobs: number
  claimedTests: number
  completed: number
  failed: number
  unknown: number
  lastError: string | null
}

export interface AndroidPrintRawResult {
  bytesSent: number
  durationMs: number
  transport: string
  printerHost: string
  printerPort: number
  transportAttemptId: string
}

export interface DineFlowPrinterPlugin {
  getStatus(): Promise<AndroidPrinterStatus>
  pairBridge(opts: {
    serverUrl: string
    pairingCode: string
    deviceName: string
    allowInsecureHttp?: boolean
    cooldownMs?: number
    autoStartOnBoot?: boolean
  }): Promise<AndroidPrinterStatus>
  unpairBridge(): Promise<AndroidPrinterStatus>
  updateServiceConfig(opts: {
    cooldownMs?: number
    autoStartOnBoot?: boolean
    keepScreenAwake?: boolean
  }): Promise<AndroidPrinterStatus>
  startService(): Promise<AndroidPrinterStatus>
  stopService(): Promise<AndroidPrinterStatus>
  runOnce(): Promise<AndroidRunOnceResult>
  requestPermissions(): Promise<AndroidPermissionStatus>
  listBluetoothPrinters(): Promise<{ printers: AndroidBluetoothPrinter[] }>
  listUsbPrinters(): Promise<{ printers: AndroidUsbPrinter[] }>
  requestUsbPermission(opts: { key: string }): Promise<{ granted: boolean; key: string }>
  printRaw(opts: {
    transport: AndroidTransport
    printerHost: string
    printerPort?: number
    payloadBase64: string
    payloadSha256?: string
    pacing?: Partial<EscPosPacingConfig>
  }): Promise<AndroidPrintRawResult>
  isIgnoringBatteryOptimizations(): Promise<{ ignoring: boolean }>
  openBatteryOptimizationSettings(): Promise<{ opened: boolean }>
  addListener(
    eventName: 'serviceStatus',
    listenerFunc: (status: AndroidPrinterStatus) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'printEvent',
    listenerFunc: (event: AndroidPrintEvent) => void,
  ): Promise<PluginListenerHandle>
}

export const DineFlowPrinter = registerPlugin<DineFlowPrinterPlugin>('DineFlowPrinter')

export { isCapacitorAndroid }

export function formatAndroidTransportEndpoint(
  transport: string | null | undefined,
  host: string | null | undefined,
  port: number | null | undefined,
): string {
  const normalized = (transport ?? 'Tcp9100').toLowerCase()
  if (normalized === 'serialbluetooth') {
    return `Bluetooth · ${host || 'unset'}`
  }
  if (normalized === 'usb') {
    return `USB · ${host || 'unset'}`
  }
  return `TCP · ${host || 'unset'}:${port ?? 9100}`
}

export function isLoopbackOrEmulatorHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '::1', '[::1]', '10.0.2.2'].includes(parsed.hostname)
  } catch {
    return false
  }
}

export function getDefaultAndroidPacing(transport: AndroidTransport, cooldownMs = 5000): EscPosPacingConfig {
  const safeCooldown = Math.max(0, Math.min(60_000, Math.round(cooldownMs)))
  if (transport === 'SerialBluetooth') {
    return {
      chunkSizeBytes: 1024,
      chunkDelayMs: 20,
      drainDelayMs: 300,
      cooldownMs: safeCooldown,
      connectTimeoutMs: 10_000,
      writeTimeoutMs: 15_000,
    }
  }
  if (transport === 'Usb') {
    return {
      chunkSizeBytes: 2048,
      chunkDelayMs: 10,
      drainDelayMs: 250,
      cooldownMs: safeCooldown,
      connectTimeoutMs: 5_000,
      writeTimeoutMs: 15_000,
    }
  }
  return {
    chunkSizeBytes: 2048,
    chunkDelayMs: 15,
    drainDelayMs: 250,
    cooldownMs: safeCooldown,
    connectTimeoutMs: 5_000,
    writeTimeoutMs: 30_000,
  }
}
