import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PrintBridgePanel } from './PrintBridgePanel'

const getPrintBridgeOverview = vi.hoisted(() => vi.fn())
const createBridgePairingCode = vi.hoisted(() => vi.fn())
const upsertBridgeStation = vi.hoisted(() => vi.fn())
const sendBridgeTestTicket = vi.hoisted(() => vi.fn())
const getAdminMenuCategories = vi.hoisted(() => vi.fn())

vi.mock('@/api/printing', () => ({
  getPrintBridgeOverview,
  createBridgePairingCode,
  revokeBridgeDevice: vi.fn(),
  upsertBridgeStation,
  deleteBridgeStation: vi.fn(),
  sendBridgeTestTicket,
}))

vi.mock('@/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/auth')>()),
  getAdminMenuCategories,
}))

const restaurantId = '11111111-1111-1111-1111-111111111111'

describe('PrintBridgePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Element.prototype.hasPointerCapture = () => false
    Element.prototype.scrollIntoView = () => undefined
    getAdminMenuCategories.mockResolvedValue([
      { id: 'cat-food', name: 'Hot Food' },
      { id: 'cat-drinks', name: 'Drinks' },
    ])
    getPrintBridgeOverview.mockResolvedValue({
      devices: [
        {
          id: 'dev-1',
          restaurantId,
          name: 'Back Office Pi',
          tokenPrefix: 'dfbr_1234',
          platform: 'linux-arm64',
          agentVersion: '1.0.0',
          hostname: 'pi-kitchen',
          localIpAddress: '192.168.1.10',
          online: true,
          lastHeartbeatAt: new Date().toISOString(),
          lastError: null,
          isRevoked: false,
          revokedAt: null,
          createdAt: new Date().toISOString(),
          assignedStationCount: 1,
        },
      ],
      stations: [
        {
          id: 'st-1',
          restaurantId,
          stationKey: 'kitchen',
          name: 'Hot Kitchen',
          autoPrintEnabled: true,
          autoPrintEnabledAt: null,
          leaseHeldByAnotherClient: false,
          leaseExpiresAt: null,
          lastSeenAt: new Date().toISOString(),
          qzStatus: null,
          printerStatus: 'ready',
          printerName: '192.168.1.50:9100',
          connectionType: 'Tcp9100',
          qzVersion: null,
          lastError: null,
          lastSuccessfulPrintAt: null,
          updatedAt: new Date().toISOString(),
          mode: 'PrintBridge',
          stationRole: 'kitchen',
          transport: 'Tcp9100',
          printerHost: '192.168.1.50',
          printerPort: 9100,
          paperWidthMm: 80,
          cutPaper: true,
          beepOnPrint: true,
          openCashDrawer: false,
          bridgeDeviceId: 'dev-1',
          bridgeDeviceName: 'Back Office Pi',
          bridgeOnline: true,
          routingCategoryIds: ['cat-food'],
        },
      ],
      activePairingCodes: [],
    })
  })

  it('shows online bridge devices and configured LAN stations', async () => {
    render(<PrintBridgePanel restaurantId={restaurantId} paperWidthMm={80} />)

    expect(await screen.findByText('Back Office Pi')).toBeInTheDocument()
    expect(screen.getByText('1 online')).toBeInTheDocument()
    expect(screen.getByText('Hot Kitchen')).toBeInTheDocument()
    expect(screen.getByText('192.168.1.50:9100')).toBeInTheDocument()
  })

  it('generates and displays a single-use pairing code and command', async () => {
    const user = userEvent.setup()
    const futureExpiry = new Date(Date.now() + 10 * 60_000).toISOString()
    createBridgePairingCode.mockResolvedValue({
      id: 'pc-1',
      restaurantId,
      code: 'DF-7K9M-2P4X',
      codeHint: 'DF-••••-2P4X',
      label: 'Bar Box',
      expiresAt: futureExpiry,
    })

    render(<PrintBridgePanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Back Office Pi')

    getPrintBridgeOverview.mockResolvedValue({
      devices: [],
      stations: [],
      activePairingCodes: [
        {
          id: 'pc-1',
          restaurantId,
          codeHint: 'DF-••••-2P4X',
          label: 'Bar Box',
          expiresAt: futureExpiry,
          createdAt: new Date().toISOString(),
        },
      ],
    })

    await user.type(screen.getByLabelText('Bridge device label'), 'Bar Box')
    await user.click(screen.getByRole('button', { name: /generate pairing code/i }))

    expect(createBridgePairingCode).toHaveBeenCalledWith({
      restaurantId,
      label: 'Bar Box',
      ttlMinutes: 10,
    })
    expect(await screen.findByText('DF-7K9M-2P4X')).toBeInTheDocument()
    const pairCommands = screen.getAllByText(/DineFlow\.PrintBridgeAgent(?:\.exe)? pair --server .* --code DF-7K9M-2P4X/)
    expect(pairCommands.length).toBeGreaterThanOrEqual(1)
  })

  it('queues a test ticket for a configured station', async () => {
    const user = userEvent.setup()
    sendBridgeTestTicket.mockResolvedValue({ testId: 't-1', stationKey: 'kitchen' })

    render(<PrintBridgePanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Hot Kitchen')

    await user.click(screen.getByRole('button', { name: /^test$/i }))
    await waitFor(() => {
      expect(sendBridgeTestTicket).toHaveBeenCalledWith('kitchen', restaurantId)
    })
  })

  it('shows platform download guide and auto-start commands', async () => {
    const user = userEvent.setup()
    render(<PrintBridgePanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Back Office Pi')

    await user.click(screen.getByText(/download print bridge & auto-start setup guide/i))
    expect(screen.getByText(/DineFlow\.PrintBridgeAgent(\.exe)? install-autostart$/i)).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: /raspberry pi/i }))
    expect(screen.getByText(/systemd service/i)).toBeInTheDocument()
  })

  it('allows creating a USB or Bluetooth/Serial station', async () => {
    const user = userEvent.setup()
    upsertBridgeStation.mockResolvedValue({
      id: 'st-usb',
      restaurantId,
      stationKey: 'bar',
      name: 'Bar',
      autoPrintEnabled: true,
      mode: 'PrintBridge',
      stationRole: 'bar',
      transport: 'Usb',
      printerHost: 'star',
      printerPort: null,
      paperWidthMm: 80,
      bridgeDeviceId: 'dev-1',
    })

    render(<PrintBridgePanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Hot Kitchen')

    await user.click(screen.getByRole('button', { name: /add station/i }))
    await user.click(screen.getByRole('combobox', { name: /station transport/i }))
    await user.click(screen.getByRole('option', { name: /usb printer/i }))
    await user.click(screen.getByRole('button', { name: /save station/i }))

    await waitFor(() => {
      expect(upsertBridgeStation).toHaveBeenCalledWith(
        'bar',
        expect.objectContaining({
          transport: 'Usb',
          printerHost: 'star',
          printerPort: null,
        }),
      )
    })
  })
})
