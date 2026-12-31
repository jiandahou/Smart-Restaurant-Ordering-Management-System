import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AndroidPrinterStatus } from '@/lib/androidPrinter'

const { mockPlugin, mockPrintingApi } = vi.hoisted(() => ({
  mockPlugin: {
    getStatus: vi.fn(),
    pairBridge: vi.fn(),
    unpairBridge: vi.fn(),
    updateServiceConfig: vi.fn(),
    startService: vi.fn(),
    stopService: vi.fn(),
    runOnce: vi.fn(),
    requestPermissions: vi.fn(),
    listBluetoothPrinters: vi.fn(),
    listUsbPrinters: vi.fn(),
    requestUsbPermission: vi.fn(),
    printRaw: vi.fn(),
    isIgnoringBatteryOptimizations: vi.fn(),
    openBatteryOptimizationSettings: vi.fn(),
    addListener: vi.fn(),
  },
  mockPrintingApi: {
    createBridgePairingCode: vi.fn(),
    deleteBridgeStation: vi.fn(),
    getPrintBridgeOverview: vi.fn(),
    requestRasterTestTicket: vi.fn(),
    sendBridgeTestTicket: vi.fn(),
    upsertBridgeStation: vi.fn(),
  },
}))

vi.mock('@/lib/androidPrinter', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/androidPrinter')>()
  return {
    ...original,
    DineFlowPrinter: mockPlugin,
  }
})

vi.mock('@/api/printing', () => mockPrintingApi)

vi.mock('@/api/auth', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/api/auth')>()
  return {
    ...original,
    getAdminMenuCategories: vi.fn().mockResolvedValue([]),
  }
})

import { API_ORIGIN_STORAGE_KEY } from '@/lib/apiOrigin'
import { AndroidDirectPanel } from './AndroidDirectPanel'

const restaurantId = '11111111-1111-1111-1111-111111111111'

const baseStatus: AndroidPrinterStatus = {
  platform: 'android',
  apiLevel: 35,
  paired: false,
  deviceId: null,
  deviceName: null,
  restaurantId: null,
  restaurantName: null,
  serverUrl: null,
  pollIntervalSeconds: 3,
  heartbeatIntervalSeconds: 15,
  allowInsecureHttp: false,
  cooldownMs: 5000,
  autoStartOnBoot: false,
  keepScreenAwake: false,
  serviceRunning: false,
  lastPollAt: null,
  lastHeartbeatAt: null,
  lastPrintAt: null,
  lastError: null,
  pendingQueueCount: 0,
  permissions: { bluetoothConnect: true, bluetoothScan: true, notifications: true },
  ignoringBatteryOptimizations: false,
  assignedStations: [],
}

describe('AndroidDirectPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
    if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => undefined
    if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined
    ;(globalThis as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
    }
    window.localStorage.setItem(API_ORIGIN_STORAGE_KEY, 'https://dineflow.example.com')
    mockPlugin.addListener.mockResolvedValue({ remove: vi.fn() })
    mockPlugin.getStatus.mockResolvedValue(baseStatus)
    mockPrintingApi.getPrintBridgeOverview.mockResolvedValue({
      devices: [],
      stations: [],
      activePairingCodes: [],
    })
  })

  it('pairs the Android tablet in one tap using a generated bridge pairing code', async () => {
    const user = userEvent.setup()
    mockPrintingApi.createBridgePairingCode.mockResolvedValue({
      id: 'code-1',
      restaurantId,
      code: 'DF-ABCD-1234',
      codeHint: 'DF-••••-1234',
      label: 'DineFlow Android Station',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    })
    mockPlugin.pairBridge.mockResolvedValue({
      ...baseStatus,
      paired: true,
      deviceId: 'dev-1',
      deviceName: 'DineFlow Android Station',
      restaurantId,
      restaurantName: 'The DineFlow Kitchen',
      serverUrl: 'https://dineflow.example.com',
    })

    render(<AndroidDirectPanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Android Direct Print Station')

    await user.click(screen.getByRole('button', { name: /pair this device/i }))

    await waitFor(() => {
      expect(mockPrintingApi.createBridgePairingCode).toHaveBeenCalledWith({
        restaurantId,
        label: 'DineFlow Android Station',
        ttlMinutes: 10,
      })
      expect(mockPlugin.pairBridge).toHaveBeenCalledWith(expect.objectContaining({
        serverUrl: 'https://dineflow.example.com',
        pairingCode: 'DF-ABCD-1234',
        deviceName: 'DineFlow Android Station',
        cooldownMs: 5000,
      }))
    })
  })

  it('lists Bluetooth printers and runs a direct server-rendered raster test ticket', async () => {
    const user = userEvent.setup()
    mockPlugin.getStatus.mockResolvedValue({
      ...baseStatus,
      paired: true,
      deviceId: 'dev-1',
      deviceName: 'Kitchen Tablet',
      restaurantId,
      restaurantName: 'The DineFlow Kitchen',
      serviceRunning: true,
    })
    mockPlugin.listBluetoothPrinters.mockResolvedValue({
      printers: [{ name: 'HS-M80 BT', address: 'AA:BB:CC:DD:EE:FF', bonded: true, isLikelyPrinter: true }],
    })
    mockPrintingApi.requestRasterTestTicket.mockResolvedValue({
      payloadBase64: 'G0A=',
      payloadSha256: 'abc123',
      paperWidthMm: 80,
      byteCount: 2,
    })
    mockPlugin.printRaw.mockResolvedValue({
      bytesSent: 2,
      durationMs: 42,
      transport: 'SerialBluetooth',
      printerHost: 'AA:BB:CC:DD:EE:FF',
      printerPort: 0,
      transportAttemptId: 'attempt-1',
    })

    render(<AndroidDirectPanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Running in background')

    await user.click(screen.getByRole('button', { name: /add printer/i }))
    await user.click(screen.getByRole('combobox', { name: /android printer transport/i }))
    await user.click(screen.getByRole('option', { name: /bluetooth spp/i }))
    await user.click(screen.getByRole('button', { name: /refresh paired/i }))
    await user.click(await screen.findByRole('button', { name: /HS-M80 BT/i }))
    await user.click(screen.getByRole('button', { name: /test print now/i }))

    await waitFor(() => {
      expect(mockPrintingApi.requestRasterTestTicket).toHaveBeenCalledWith(expect.objectContaining({
        restaurantId,
        paperWidthMm: 80,
      }))
      expect(mockPlugin.printRaw).toHaveBeenCalledWith(expect.objectContaining({
        transport: 'SerialBluetooth',
        printerHost: 'AA:BB:CC:DD:EE:FF',
        payloadBase64: 'G0A=',
        payloadSha256: 'abc123',
      }))
    })
  })

  it('detects USB OTG printers and requests dynamic USB permission', async () => {
    const user = userEvent.setup()
    mockPlugin.getStatus.mockResolvedValue({
      ...baseStatus,
      paired: true,
      deviceId: 'dev-1',
      deviceName: 'Kitchen Tablet',
      restaurantId,
      restaurantName: 'The DineFlow Kitchen',
      serviceRunning: false,
    })
    mockPlugin.listUsbPrinters.mockResolvedValue({
      printers: [{
        deviceId: 1002,
        deviceName: '/dev/bus/usb/001/002',
        vendorId: 0x0416,
        productId: 0x5011,
        manufacturerName: 'POS',
        productName: 'HS-M80 USB',
        serialNumber: 'SN1',
        key: '0416:5011:sn1',
        hasPermission: false,
        isLikelyPrinter: true,
        interfaceClass: 7,
        hasBulkOut: true,
      }],
    })
    mockPlugin.requestUsbPermission.mockResolvedValue({ granted: true, key: '0416:5011:sn1' })

    render(<AndroidDirectPanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Paired · Stopped')

    await user.click(screen.getByRole('button', { name: /add printer/i }))
    await user.click(screen.getByRole('combobox', { name: /android printer transport/i }))
    await user.click(screen.getByRole('option', { name: /usb otg/i }))
    await user.click(screen.getByRole('button', { name: /detect usb/i }))
    await screen.findByText('HS-M80 USB')
    await user.click(screen.getByRole('button', { name: /^allow$/i }))

    await waitFor(() => {
      expect(mockPlugin.requestUsbPermission).toHaveBeenCalledWith({ key: '0416:5011:sn1' })
    })
    expect(await screen.findByText('Permitted')).toBeInTheDocument()
  })
})
