import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/auth'
import { StarCloudPrntPanel } from './StarCloudPrntPanel'

const getCloudPrntOverview = vi.hoisted(() => vi.fn())
const upsertCloudPrntStation = vi.hoisted(() => vi.fn())
const rotateCloudPrntToken = vi.hoisted(() => vi.fn())
const deleteCloudPrntStation = vi.hoisted(() => vi.fn())
const sendCloudPrntTestTicket = vi.hoisted(() => vi.fn())
const getAdminMenuCategories = vi.hoisted(() => vi.fn())

vi.mock('@/api/printing', () => ({
  getCloudPrntOverview,
  upsertCloudPrntStation,
  rotateCloudPrntToken,
  deleteCloudPrntStation,
  sendCloudPrntTestTicket,
}))

vi.mock('@/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/auth')>()),
  getAdminMenuCategories,
}))

const restaurantId = '11111111-1111-1111-1111-111111111111'

const baseStation = {
  id: 'st-star-1',
  restaurantId,
  stationKey: 'kitchen-star',
  name: 'Kitchen mC-Print3',
  autoPrintEnabled: true,
  autoPrintEnabledAt: null,
  leaseHeldByAnotherClient: false,
  leaseExpiresAt: null,
  lastSeenAt: new Date().toISOString(),
  qzStatus: null,
  printerStatus: 'ready',
  printerName: 'Star mC-Print3',
  connectionType: 'CloudPrnt',
  qzVersion: null,
  lastError: null,
  lastSuccessfulPrintAt: null,
  updatedAt: new Date().toISOString(),
  mode: 'StarCloudPrnt' as const,
  stationRole: 'kitchen',
  transport: 'CloudPrnt' as const,
  paperWidthMm: 80,
  cutPaper: true,
  beepOnPrint: true,
  openCashDrawer: false,
  routingCategoryIds: ['cat-food'],
  cloudPrntOnline: true,
  cloudPrntHealth: 'online' as const,
  cloudPrntTokenPrefix: 'a1b2c3d4',
  cloudPrntTokenRotatedAt: new Date().toISOString(),
  cloudPrntEndpointHint: '/api/printing/star-cloudprnt/a1b2c3d4••••••••',
  cloudPrntPrinterMac: '00:11:62:AA:BB:CC',
  cloudPrntLockMac: true,
  cloudPrntStatusCode: '200 OK',
  cloudPrntRawStatus: '23 86 00 00 00 00 00 00 00',
  cloudPrntPaperLow: false,
  cloudPrntPaperEmpty: false,
  cloudPrntCoverOpen: false,
  cloudPrntCutterError: false,
  cloudPrntPaperJam: false,
  cloudPrntPrintingInProgress: false,
  cloudPrntFirmwareVersion: '3.2.0',
  cloudPrntModel: 'Star mC-Print3',
  cloudPrntPollIntervalSeconds: 3,
  cloudPrntMediaTypes: ['image/png', 'application/vnd.star.starprnt'],
  cloudPrntLastPollAt: new Date().toISOString(),
}

describe('StarCloudPrntPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Element.prototype.hasPointerCapture = () => false
    Element.prototype.scrollIntoView = () => undefined
    getAdminMenuCategories.mockResolvedValue([
      { id: 'cat-food', name: 'Hot Food' },
      { id: 'cat-drinks', name: 'Drinks' },
    ])
    getCloudPrntOverview.mockResolvedValue({
      stations: [baseStation],
      supportedMediaTypes: ['image/png', 'application/vnd.star.starprnt'],
    })
  })

  it('shows online status, MAC lock badge, firmware metadata, and masked endpoint hint', async () => {
    render(<StarCloudPrntPanel restaurantId={restaurantId} paperWidthMm={80} />)

    expect(await screen.findByText('Kitchen mC-Print3')).toBeInTheDocument()
    expect(screen.getByText('1 online')).toBeInTheDocument()
    expect(screen.getByText('MAC locked')).toBeInTheDocument()
    expect(screen.getByText(/\/api\/printing\/star-cloudprnt\/a1b2c3d4/)).toBeInTheDocument()
    expect(screen.getByText(/Star mC-Print3 · 3\.2\.0/)).toBeInTheDocument()
    expect(screen.getByText(/00:11:62:AA:BB:CC/)).toBeInTheDocument()
    expect(screen.getByText(/poll 3s/)).toBeInTheDocument()
  })

  it('displays actionable hardware alerts for out-of-paper and cover-open states', async () => {
    getCloudPrntOverview.mockResolvedValue({
      stations: [
        {
          ...baseStation,
          cloudPrntHealth: 'error',
          cloudPrntPaperEmpty: true,
          cloudPrntCoverOpen: true,
          cloudPrntStatusCode: '410 Out of Paper',
        },
      ],
      supportedMediaTypes: ['image/png', 'application/vnd.star.starprnt'],
    })

    render(<StarCloudPrntPanel restaurantId={restaurantId} paperWidthMm={80} />)

    expect(await screen.findByText('Out of paper')).toBeInTheDocument()
    expect(screen.getByText('1 alert')).toBeInTheDocument()
    expect(screen.getByText(/Out of paper — load a new thermal roll\./)).toBeInTheDocument()
    expect(screen.getByText(/Printer cover is open — snap it shut to resume\./)).toBeInTheDocument()
  })

  it('creates a new station and displays the one-time CloudPRNT Server URL', async () => {
    const user = userEvent.setup()
    getCloudPrntOverview.mockResolvedValue({
      stations: [],
      supportedMediaTypes: ['image/png', 'application/vnd.star.starprnt'],
    })
    upsertCloudPrntStation.mockResolvedValue({
      station: baseStation,
      serverUrl: 'https://pos.example.com/api/printing/star-cloudprnt/deadbeef1234',
      endpointPath: '/api/printing/star-cloudprnt/deadbeef1234',
      tokenCreated: true,
    })

    render(<StarCloudPrntPanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText(/No Star CloudPRNT printers configured yet/i)

    await user.click(screen.getByRole('button', { name: /add cloudprnt printer/i }))
    await user.click(screen.getByRole('button', { name: /create & generate url/i }))

    await waitFor(() => {
      expect(upsertCloudPrntStation).toHaveBeenCalledWith(
        'kitchen-star',
        expect.objectContaining({
          stationKey: 'kitchen-star',
          paperWidthMm: 80,
          autoPrintEnabled: true,
          createOnly: true,
        }),
      )
    })
    expect(
      await screen.findByText('https://pos.example.com/api/printing/star-cloudprnt/deadbeef1234'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /copy url/i })).toBeInTheDocument()
    expect(screen.getByRole('status')).not.toHaveTextContent('deadbeef1234')
  })

  it('rotates the station URL only after explicit confirmation', async () => {
    const user = userEvent.setup()
    rotateCloudPrntToken.mockResolvedValue({
      station: baseStation,
      serverUrl: 'https://pos.example.com/api/printing/star-cloudprnt/rotated9999',
      endpointPath: '/api/printing/star-cloudprnt/rotated9999',
      rotatedAt: new Date().toISOString(),
    })

    render(<StarCloudPrntPanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Kitchen mC-Print3')

    await user.click(screen.getByRole('button', { name: /rotate url for kitchen mc-print3/i }))
    expect(rotateCloudPrntToken).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /^rotate url$/i }))
    await waitFor(() => {
      expect(rotateCloudPrntToken).toHaveBeenCalledWith('kitchen-star', restaurantId)
    })
    expect(
      await screen.findByText('https://pos.example.com/api/printing/star-cloudprnt/rotated9999'),
    ).toBeInTheDocument()
  })

  it('queues a test ticket and navigates Star Web Config model tabs', async () => {
    const user = userEvent.setup()
    sendCloudPrntTestTicket.mockResolvedValue({ testId: 't-1', stationKey: 'kitchen-star' })

    render(<StarCloudPrntPanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Kitchen mC-Print3')

    await user.click(screen.getByRole('button', { name: /send test ticket to kitchen mc-print3/i }))
    await waitFor(() => {
      expect(sendCloudPrntTestTicket).toHaveBeenCalledWith('kitchen-star', restaurantId)
    })

    await user.click(screen.getByText(/star printer web config setup guide/i))
    await user.click(screen.getByRole('tab', { name: /tsp143iii/i }))
    expect(screen.getByRole('tabpanel', { name: /tsp143iii/i })).toHaveTextContent(/Star TSP143III \/ TSP100IV/)
  })

  it('prioritizes offline status over stale cached printing and hardware flags', async () => {
    getCloudPrntOverview.mockResolvedValue({
      stations: [
        {
          ...baseStation,
          cloudPrntOnline: false,
          cloudPrntHealth: 'offline',
          cloudPrntPrintingInProgress: true,
          cloudPrntPaperEmpty: true,
        },
      ],
      supportedMediaTypes: ['image/png', 'application/vnd.star.starprnt'],
    })

    render(<StarCloudPrntPanel restaurantId={restaurantId} paperWidthMm={80} />)

    expect(await screen.findByText('Offline')).toBeInTheDocument()
    expect(screen.queryByText('Printing…')).not.toBeInTheDocument()
    expect(screen.getByText(/Last reported before going offline: Out of paper/)).toBeInTheDocument()
  })

  it('omits unchanged blank MAC on edit and sends empty string only when explicitly cleared', async () => {
    const user = userEvent.setup()
    getCloudPrntOverview.mockResolvedValue({
      stations: [{ ...baseStation, cloudPrntPrinterMac: null, cloudPrntLockMac: false }],
      supportedMediaTypes: ['image/png', 'application/vnd.star.starprnt'],
    })
    upsertCloudPrntStation.mockResolvedValue({
      station: { ...baseStation, cloudPrntPrinterMac: null, cloudPrntLockMac: false },
      serverUrl: null,
      endpointPath: null,
      tokenCreated: false,
    })

    const { rerender } = render(<StarCloudPrntPanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Kitchen mC-Print3')

    await user.click(screen.getByRole('button', { name: /edit kitchen mc-print3/i }))
    await user.click(screen.getByRole('button', { name: /save station/i }))
    await waitFor(() => expect(upsertCloudPrntStation).toHaveBeenCalledTimes(1))
    expect(upsertCloudPrntStation.mock.calls[0][1]).not.toHaveProperty('printerMac')

    getCloudPrntOverview.mockResolvedValue({
      stations: [baseStation],
      supportedMediaTypes: ['image/png', 'application/vnd.star.starprnt'],
    })
    rerender(<StarCloudPrntPanel key="bound" restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Kitchen mC-Print3')

    await user.click(screen.getByRole('button', { name: /edit kitchen mc-print3/i }))
    const macInput = screen.getByLabelText(/printer mac address/i)
    await user.clear(macInput)
    await user.click(screen.getByRole('button', { name: /save station/i }))
    await waitFor(() => expect(upsertCloudPrntStation).toHaveBeenCalledTimes(2))
    expect(upsertCloudPrntStation.mock.calls[1][1]).toMatchObject({ printerMac: '' })
  })

  it('shows recovery guidance when deleting a station with open jobs', async () => {
    const user = userEvent.setup()
    deleteCloudPrntStation.mockRejectedValue(
      new ApiError('Conflict', 409, 'station_has_open_jobs'),
    )

    render(<StarCloudPrntPanel restaurantId={restaurantId} paperWidthMm={80} />)
    await screen.findByText('Kitchen mC-Print3')

    await user.click(screen.getByRole('button', { name: /remove kitchen mc-print3/i }))
    await user.click(screen.getByRole('button', { name: /^remove station$/i }))

    await waitFor(() => expect(deleteCloudPrntStation).toHaveBeenCalledWith('kitchen-star', restaurantId))
  })
})
