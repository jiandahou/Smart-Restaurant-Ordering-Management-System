import { getStoredToken, request, type AdminOrder } from '@/api/auth'

export type PrintJobState =
  | 'Pending'
  | 'Claimed'
  | 'Sending'
  | 'SpoolAccepted'
  | 'PrinterResponded'
  | 'Completed'
  | 'Failed'
  | 'DeadLetter'
  | 'Cancelled'
  | 'UnknownNeedsManualCheck'

export type PrintStationMode = 'QzTray' | 'PrintBridge'
export type PrintStationTransport = 'Qz' | 'Tcp9100' | 'SerialBluetooth' | 'Usb'
export type PrintStationRole = 'kitchen' | 'bar' | 'front-counter' | 'all' | string
export type PrintJobResolutionAction = 'ConfirmPrinted' | 'Reprint' | 'Cancel'

export type PrintStation = {
  id: string
  restaurantId: string
  stationKey: string
  name: string
  autoPrintEnabled: boolean
  autoPrintEnabledAt: string | null
  leaseHeldByAnotherClient: boolean
  leaseExpiresAt: string | null
  lastSeenAt: string | null
  qzStatus: string | null
  printerStatus: string | null
  printerName: string | null
  connectionType: string | null
  qzVersion: string | null
  lastError: string | null
  lastSuccessfulPrintAt: string | null
  updatedAt: string
  mode?: PrintStationMode
  stationRole?: PrintStationRole
  transport?: PrintStationTransport
  printerHost?: string | null
  printerPort?: number | null
  paperWidthMm?: number
  cutPaper?: boolean
  beepOnPrint?: boolean
  openCashDrawer?: boolean
  bridgeDeviceId?: string | null
  bridgeDeviceName?: string | null
  bridgeOnline?: boolean
  routingCategoryIds?: string[]
  pendingTestId?: string | null
  lastTestStatus?: string | null
  lastTestError?: string | null
  lastTestAt?: string | null
}

export type PrintJob = {
  id: string
  orderId: string
  restaurantId: string
  ticketRevision: number
  trigger: 'Automatic' | 'Manual' | 'Reprint'
  state: PrintJobState
  attempts: number
  nextAttemptAt: string | null
  stationId: string | null
  leaseToken: string | null
  leaseExpiresAt: string | null
  lastError: string | null
  lastStatusDetail: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
  /** Which station and printer the ticket was meant for; null when it was never claimed. */
  stationName: string | null
  printerName: string | null
  targetStationId?: string | null
  targetStationKey?: string | null
  targetStationRole?: string | null
  sendStartedAt?: string | null
  transportAttemptId?: string | null
  payloadSha256?: string | null
  resolvedAt?: string | null
  resolutionNote?: string | null
  requiresManualCheck?: boolean
  order: AdminOrder
}

export type PrintJobList = {
  jobs: PrintJob[]
  pendingCount: number
  failedCount: number
  deadLetterCount: number
  unknownNeedsManualCheckCount?: number
}

export type ClaimPrintJobsResult = {
  station: PrintStation
  jobs: PrintJob[]
  pendingCount: number
  failedCount: number
  unknownNeedsManualCheckCount?: number
}

export type PrintStationHealth = {
  autoPrintEnabled: boolean
  restaurantId?: string
  clientInstanceId: string
  qzStatus?: string
  printerStatus?: string
  printerName?: string
  connectionType?: string
  qzVersion?: string
  lastError?: string
}

export type PrintBridgeDevice = {
  id: string
  restaurantId: string
  name: string
  tokenPrefix: string
  platform: string | null
  agentVersion: string | null
  hostname: string | null
  localIpAddress: string | null
  online: boolean
  lastHeartbeatAt: string | null
  lastError: string | null
  isRevoked: boolean
  revokedAt: string | null
  createdAt: string
  assignedStationCount: number
}

export type PrintBridgePairingCode = {
  id: string
  restaurantId: string
  codeHint: string
  label: string | null
  expiresAt: string
  createdAt: string
}

export type CreateBridgePairingCodeResult = {
  id: string
  restaurantId: string
  code: string
  codeHint: string
  label: string | null
  expiresAt: string
}

export type PrintBridgeOverview = {
  devices: PrintBridgeDevice[]
  stations: PrintStation[]
  activePairingCodes: PrintBridgePairingCode[]
}

export type UpsertBridgeStationRequest = {
  stationKey: string
  restaurantId?: string
  name: string
  stationRole: PrintStationRole
  autoPrintEnabled: boolean
  transport: 'Tcp9100' | 'SerialBluetooth' | 'Usb'
  printerHost: string
  printerPort?: number | null
  paperWidthMm: 58 | 80
  cutPaper: boolean
  beepOnPrint: boolean
  openCashDrawer: boolean
  bridgeDeviceId?: string | null
  routingCategoryIds?: string[]
}

export type SendBridgeTestTicketResult = {
  testId: string
  stationKey: string
  requestedAt: string
  station: PrintStation
}

export type ResolvePrintJobResult = {
  resolvedJob: PrintJob
  reprintJob: PrintJob | null
}

export function upsertPrintStation(
  stationKey: string,
  name: string,
  health: PrintStationHealth,
) {
  return request<PrintStation>(`/api/printing/stations/${encodeURIComponent(stationKey)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      stationKey,
      name,
      ...health,
    }),
  })
}

export function getPrintStations(restaurantId?: string) {
  const query = restaurantId ? `?restaurantId=${encodeURIComponent(restaurantId)}` : ''
  return request<{ stations: PrintStation[] }>(`/api/printing/stations${query}`)
}

export function claimPrintJobs(params: {
  stationKey: string
  clientInstanceId: string
  restaurantId?: string
  maxJobs?: number
}) {
  return request<ClaimPrintJobsResult>('/api/printing/jobs/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  })
}

export function updatePrintJobStatus(
  jobId: string,
  leaseToken: string,
  status: Exclude<PrintJobState, 'Pending' | 'Claimed'>,
  details: { detail?: string; error?: string; transportAttemptId?: string } = {},
) {
  return request<PrintJob>(`/api/printing/jobs/${jobId}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ leaseToken, status, ...details }),
  })
}

export function getPrintJobs(params: { restaurantId?: string; state?: PrintJobState; take?: number } = {}) {
  const query = new URLSearchParams()
  if (params.restaurantId) query.set('restaurantId', params.restaurantId)
  if (params.state) query.set('state', params.state)
  if (params.take) query.set('take', String(params.take))
  const suffix = query.size > 0 ? `?${query}` : ''
  return request<PrintJobList>(`/api/printing/jobs${suffix}`)
}

export function retryPrintJob(
  jobId: string,
  reasonOrOptions?: string | { reason?: string; confirmManualReprint?: boolean; stationKey?: string },
) {
  const body = typeof reasonOrOptions === 'string'
    ? { reason: reasonOrOptions }
    : (reasonOrOptions ?? {})
  return request<PrintJob>(`/api/printing/jobs/${jobId}/retry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export function resolvePrintJob(
  jobId: string,
  payload: { action: PrintJobResolutionAction; note?: string; stationKey?: string },
) {
  return request<ResolvePrintJobResult>(`/api/printing/jobs/${jobId}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export function requestOrderReprint(
  orderId: string,
  params: { stationKey: string; restaurantId?: string; reason?: string },
) {
  return request<PrintJob>(`/api/printing/orders/${orderId}/reprint`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  })
}

export function getPrintBridgeOverview(restaurantId?: string) {
  const query = restaurantId ? `?restaurantId=${encodeURIComponent(restaurantId)}` : ''
  return request<PrintBridgeOverview>(`/api/printing/bridge/overview${query}`)
}

export function createBridgePairingCode(params: {
  restaurantId?: string
  label?: string
  ttlMinutes?: number
}) {
  return request<CreateBridgePairingCodeResult>('/api/printing/bridge/pairing-codes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  })
}

export function revokeBridgeDevice(deviceId: string, restaurantId?: string) {
  const query = restaurantId ? `?restaurantId=${encodeURIComponent(restaurantId)}` : ''
  return request<void>(`/api/printing/bridge/devices/${encodeURIComponent(deviceId)}${query}`, {
    method: 'DELETE',
  })
}

export function upsertBridgeStation(stationKey: string, payload: UpsertBridgeStationRequest) {
  return request<PrintStation>(`/api/printing/bridge/stations/${encodeURIComponent(stationKey)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export function deleteBridgeStation(stationKey: string, restaurantId?: string) {
  const query = restaurantId ? `?restaurantId=${encodeURIComponent(restaurantId)}` : ''
  return request<void>(`/api/printing/bridge/stations/${encodeURIComponent(stationKey)}${query}`, {
    method: 'DELETE',
  })
}

export function sendBridgeTestTicket(stationKey: string, restaurantId?: string) {
  return request<SendBridgeTestTicketResult>(
    `/api/printing/bridge/stations/${encodeURIComponent(stationKey)}/test`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ restaurantId }),
    },
  )
}

export async function fetchPrintJobRasterPreviewBlob(jobId: string): Promise<Blob> {
  const token = getStoredToken()
  const headers: Record<string, string> = {}
  if (token) headers.Authorization = `Bearer ${token}`
  const response = await fetch(`/api/printing/jobs/${encodeURIComponent(jobId)}/raster-preview`, {
    method: 'GET',
    headers,
  })
  if (!response.ok) {
    throw new Error(`Could not load ticket preview (HTTP ${response.status}).`)
  }
  return response.blob()
}
