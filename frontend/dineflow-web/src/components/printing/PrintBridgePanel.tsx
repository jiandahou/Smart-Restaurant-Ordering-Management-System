import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Send,
  Server,
  Smartphone,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, getAdminMenuCategories, type MenuCategory } from '@/api/auth'
import {
  createBridgePairingCode,
  deleteBridgeStation,
  getPrintBridgeOverview,
  revokeBridgeDevice,
  sendBridgeTestTicket,
  upsertBridgeStation,
  type CreateBridgePairingCodeResult,
  type PrintBridgeDevice,
  type PrintBridgeOverview,
  type PrintStation,
  type PrintStationRole,
} from '@/api/printing'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { PrintBridgeSetupGuide } from './PrintBridgeSetupGuide'

const roleLabels: Record<string, string> = {
  kitchen: 'Kitchen',
  bar: 'Bar',
  'front-counter': 'Front counter',
  all: 'All items',
}

function formatRelativeHeartbeat(iso: string | null): string {
  if (!iso) return 'Never seen'
  const diffSeconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (diffSeconds < 10) return 'Just now'
  if (diffSeconds < 60) return `${diffSeconds}s ago`
  const diffMinutes = Math.round(diffSeconds / 60)
  if (diffMinutes < 60) return `${diffMinutes}m ago`
  return new Date(iso).toLocaleString()
}

function slugifyStationKey(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
}

function uniqueDefaultStationKey(existingStations: PrintStation[]): string {
  const taken = new Set(existingStations.map((s) => s.stationKey.toLowerCase()))
  if (!taken.has('kitchen')) return 'kitchen'
  if (!taken.has('bar')) return 'bar'
  let index = 2
  while (taken.has(`station-${index}`)) index += 1
  return `station-${index}`
}

type BridgeTransport = 'Tcp9100' | 'SerialBluetooth' | 'Usb'

const transportLabels: Record<BridgeTransport, string> = {
  Tcp9100: 'LAN / Wi-Fi (TCP 9100)',
  SerialBluetooth: 'Bluetooth / Serial',
  Usb: 'USB (Local)',
}

function normalizeBridgeTransport(transport?: string | null): BridgeTransport {
  if (transport === 'SerialBluetooth' || transport === 'Usb') return transport
  return 'Tcp9100'
}

function formatStationEndpoint(station: PrintStation): string {
  const transport = normalizeBridgeTransport(station.transport)
  if (transport === 'SerialBluetooth') {
    return `Bluetooth/Serial · ${station.printerHost ?? 'unset'} @ ${station.printerPort ?? 9600}`
  }
  if (transport === 'Usb') {
    return `USB · ${station.printerHost ?? 'unset'}`
  }
  return `${station.printerHost ?? 'unset'}:${station.printerPort ?? 9100}`
}

type StationDraft = {
  isNew: boolean
  stationKey: string
  name: string
  stationRole: PrintStationRole
  autoPrintEnabled: boolean
  transport: BridgeTransport
  printerHost: string
  printerPort: string
  paperWidthMm: 58 | 80
  cutPaper: boolean
  beepOnPrint: boolean
  openCashDrawer: boolean
  bridgeDeviceId: string
  routingCategoryIds: string[]
}

function emptyStationDraft(devices: PrintBridgeDevice[], existingStations: PrintStation[]): StationDraft {
  const defaultDevice = devices.find((device) => device.online && !device.isRevoked)
    ?? devices.find((device) => !device.isRevoked)
  const stationKey = uniqueDefaultStationKey(existingStations)
  return {
    isNew: true,
    stationKey,
    name: stationKey === 'kitchen' ? 'Kitchen' : stationKey === 'bar' ? 'Bar' : 'New station',
    stationRole: stationKey === 'bar' ? 'bar' : 'kitchen',
    autoPrintEnabled: Boolean(defaultDevice),
    transport: 'Tcp9100',
    printerHost: '192.168.1.50',
    printerPort: '9100',
    paperWidthMm: 80,
    cutPaper: true,
    beepOnPrint: true,
    openCashDrawer: false,
    bridgeDeviceId: defaultDevice?.id ?? '',
    routingCategoryIds: [],
  }
}

function stationToDraft(station: PrintStation): StationDraft {
  const transport = normalizeBridgeTransport(station.transport)
  return {
    isNew: false,
    stationKey: station.stationKey,
    name: station.name,
    stationRole: station.stationRole ?? 'kitchen',
    autoPrintEnabled: station.autoPrintEnabled,
    transport,
    printerHost: station.printerHost ?? '',
    printerPort: transport === 'Usb'
      ? ''
      : String(station.printerPort ?? (transport === 'SerialBluetooth' ? 9600 : 9100)),
    paperWidthMm: station.paperWidthMm === 58 ? 58 : 80,
    cutPaper: station.cutPaper ?? true,
    beepOnPrint: station.beepOnPrint ?? false,
    openCashDrawer: station.openCashDrawer ?? false,
    bridgeDeviceId: station.bridgeDeviceId ?? '',
    routingCategoryIds: station.routingCategoryIds ?? [],
  }
}

export function PrintBridgePanel({
  restaurantId,
  defaultStationKey,
  onDefaultStationKeyChange,
  paperWidthMm,
  onJobsChanged,
}: {
  restaurantId?: string
  defaultStationKey?: string
  onDefaultStationKeyChange?: (stationKey: string) => void
  paperWidthMm: 58 | 80
  onJobsChanged?: () => void
}) {
  const [overview, setOverview] = useState<PrintBridgeOverview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [categoryState, setCategoryState] = useState<{
    restaurantId: string | null
    items: MenuCategory[]
    loading: boolean
    denied: boolean
    error: string | null
  }>({ restaurantId: null, items: [], loading: false, denied: false, error: null })
  const [categoryReloadToken, setCategoryReloadToken] = useState(0)
  const overviewGenRef = useRef(0)
  const prevRestaurantIdRef = useRef<string | undefined>(restaurantId)

  const [pairingLabel, setPairingLabel] = useState('')
  const [pairingBusy, setPairingBusy] = useState(false)
  const [issuedCode, setIssuedCode] = useState<CreateBridgePairingCodeResult | null>(null)
  const [copiedField, setCopiedField] = useState<'code' | 'command' | null>(null)

  const [stationDraft, setStationDraft] = useState<StationDraft | null>(null)
  const [stationKeyTouched, setStationKeyTouched] = useState(false)
  const [stationSaving, setStationSaving] = useState(false)
  const [testingStationKey, setTestingStationKey] = useState<string | null>(null)

  const [deviceToRevoke, setDeviceToRevoke] = useState<PrintBridgeDevice | null>(null)
  const [stationToDelete, setStationToDelete] = useState<PrintStation | null>(null)
  const [actionBusy, setActionBusy] = useState(false)

  const loadOverview = useCallback(async (silent = false) => {
    const gen = ++overviewGenRef.current
    if (!restaurantId) {
      setOverview(null)
      setError(null)
      return
    }
    if (!silent) setLoading(true)
    setError(null)
    try {
      const data = await getPrintBridgeOverview(restaurantId)
      if (gen !== overviewGenRef.current) return
      setOverview(data)
      setIssuedCode((current) => {
        if (!current) return null
        if (current.restaurantId !== restaurantId) return null
        const stillActive = data.activePairingCodes.some((item) => item.id === current.id)
        if (!stillActive || new Date(current.expiresAt).getTime() <= Date.now()) return null
        return current
      })
    } catch (err) {
      if (gen !== overviewGenRef.current) return
      setError(err instanceof Error ? err.message : 'Could not load Print Bridge status.')
    } finally {
      if (!silent && gen === overviewGenRef.current) setLoading(false)
    }
  }, [restaurantId])

  useEffect(() => {
    const changed = prevRestaurantIdRef.current !== restaurantId
    prevRestaurantIdRef.current = restaurantId
    const initial = window.setTimeout(() => {
      if (changed) {
        setOverview(null)
        setIssuedCode(null)
        setPairingLabel('')
        setStationDraft(null)
        setDeviceToRevoke(null)
        setStationToDelete(null)
        setError(null)
      }
      void loadOverview()
    }, 0)
    if (!restaurantId) return () => window.clearTimeout(initial)
    const timer = window.setInterval(() => void loadOverview(true), 10_000)
    return () => {
      window.clearTimeout(initial)
      window.clearInterval(timer)
    }
  }, [loadOverview, restaurantId])

  useEffect(() => {
    let cancelled = false
    if (!restaurantId) return
    const markLoading = window.setTimeout(() => {
      if (!cancelled) {
        setCategoryState((current) => current.restaurantId === restaurantId
          ? { ...current, loading: true, error: null }
          : { restaurantId, items: [], loading: true, denied: false, error: null })
      }
    }, 0)
    void getAdminMenuCategories(restaurantId)
      .then((list) => {
        if (!cancelled) {
          setCategoryState({ restaurantId, items: list, loading: false, denied: false, error: null })
        }
      })
      .catch((err) => {
        if (cancelled) return
        const denied = err instanceof ApiError && err.status === 403
        setCategoryState({
          restaurantId,
          items: [],
          loading: false,
          denied,
          error: denied ? null : (err instanceof Error ? err.message : 'Could not load categories.'),
        })
      })
    return () => {
      cancelled = true
      window.clearTimeout(markLoading)
    }
  }, [categoryReloadToken, restaurantId])

  const categories = restaurantId && categoryState.restaurantId === restaurantId ? categoryState.items : []
  const categoriesLoading = Boolean(restaurantId && categoryState.restaurantId === restaurantId && categoryState.loading)
  const categoriesDenied = Boolean(restaurantId && categoryState.restaurantId === restaurantId && categoryState.denied)
  const categoriesError = restaurantId && categoryState.restaurantId === restaurantId ? categoryState.error : null

  const activeDevices = useMemo(
    () => (overview?.devices ?? []).filter((device) => !device.isRevoked),
    [overview?.devices],
  )
  const onlineDeviceCount = activeDevices.filter((device) => device.online).length
  const bridgeStations = useMemo(
    () => (overview?.stations ?? []).filter((station) => station.mode === 'PrintBridge'),
    [overview?.stations],
  )

  const copyText = async (value: string, field: 'code' | 'command') => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedField(field)
      window.setTimeout(() => setCopiedField((current) => (current === field ? null : current)), 1800)
      toast.success(field === 'code' ? 'Pairing code copied' : 'Pair command copied')
    } catch {
      toast.error('Clipboard is unavailable. Select and copy the text manually.')
    }
  }

  const handleGenerateCode = async () => {
    if (!restaurantId) return
    const targetRestaurantId = restaurantId
    setPairingBusy(true)
    try {
      const created = await createBridgePairingCode({
        restaurantId: targetRestaurantId,
        label: pairingLabel.trim() || undefined,
        ttlMinutes: 10,
      })
      if (prevRestaurantIdRef.current !== targetRestaurantId) return
      setIssuedCode(created)
      setPairingLabel('')
      await loadOverview(true)
      toast.success('Pairing code ready', { description: `Expires ${new Date(created.expiresAt).toLocaleTimeString()}.` })
    } catch (err) {
      toast.error('Could not generate pairing code', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setPairingBusy(false)
    }
  }

  const handleRevokeDevice = async () => {
    if (!deviceToRevoke || !restaurantId) return
    setActionBusy(true)
    try {
      await revokeBridgeDevice(deviceToRevoke.id, restaurantId)
      toast.success('Bridge device revoked', { description: `${deviceToRevoke.name} can no longer claim tickets.` })
      setDeviceToRevoke(null)
      await loadOverview(true)
    } catch (err) {
      toast.error('Could not revoke bridge device', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setActionBusy(false)
    }
  }

  const handleSaveStation = async () => {
    if (!stationDraft || !restaurantId) return
    const stationKey = stationDraft.stationKey.trim().toLowerCase()
    const transport = stationDraft.transport
    const printerHost = stationDraft.printerHost.trim()
    const portRaw = stationDraft.printerPort.trim()
    let printerPort: number | null = null
    if (!stationKey || !/^[a-z0-9][a-z0-9-_]{0,119}$/.test(stationKey)) {
      toast.error('Enter a valid station key', { description: 'Use lowercase letters, numbers, hyphens, or underscores (max 120).' })
      return
    }
    if (stationDraft.isNew && (overview?.stations ?? []).some((s) => s.stationKey.toLowerCase() === stationKey)) {
      toast.error('Station key already exists', {
        description: `Choose a unique key instead of "${stationKey}" to avoid overwriting an existing station.`,
      })
      return
    }
    if (!stationDraft.name.trim()) {
      toast.error('Enter a station name')
      return
    }
    if (transport === 'Tcp9100') {
      const parsedPort = /^\d+$/.test(portRaw) ? Number(portRaw) : NaN
      if (!printerHost || /\s/.test(printerHost)) {
        toast.error('Enter a valid printer IP address or hostname')
        return
      }
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        toast.error('Printer port must be a whole number between 1 and 65535')
        return
      }
      printerPort = parsedPort
    } else if (transport === 'SerialBluetooth') {
      const parsedBaud = portRaw === '' ? 9600 : (/^\d+$/.test(portRaw) ? Number(portRaw) : NaN)
      if (!printerHost || printerHost.startsWith('-')) {
        toast.error('Enter a valid Bluetooth / serial port', { description: 'Examples: COM4, /dev/cu.StarMicronics, /dev/rfcomm0' })
        return
      }
      if (!Number.isInteger(parsedBaud) || parsedBaud < 1200 || parsedBaud > 921600) {
        toast.error('Baud rate must be between 1200 and 921600 (usually 9600 or 115200)')
        return
      }
      printerPort = parsedBaud
    } else {
      if (!printerHost || printerHost.startsWith('-')) {
        toast.error('Enter a USB printer queue name or device path', { description: 'Examples: star, POS80 Printer, or /dev/usb/lp0' })
        return
      }
    }

    setStationSaving(true)
    try {
      const saved = await upsertBridgeStation(stationKey, {
        stationKey,
        restaurantId,
        name: stationDraft.name.trim(),
        stationRole: stationDraft.stationRole,
        autoPrintEnabled: stationDraft.autoPrintEnabled,
        transport,
        printerHost,
        printerPort,
        paperWidthMm: stationDraft.paperWidthMm,
        cutPaper: stationDraft.cutPaper,
        beepOnPrint: stationDraft.beepOnPrint,
        openCashDrawer: stationDraft.openCashDrawer,
        bridgeDeviceId: stationDraft.bridgeDeviceId || null,
        routingCategoryIds: stationDraft.routingCategoryIds,
      })
      if (!defaultStationKey && onDefaultStationKeyChange) {
        onDefaultStationKeyChange(saved.stationKey)
      }
      toast.success('Print station saved', { description: `${saved.name} → ${formatStationEndpoint(saved)}` })
      setStationDraft(null)
      await loadOverview(true)
      onJobsChanged?.()
    } catch (err) {
      toast.error('Could not save print station', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setStationSaving(false)
    }
  }

  const handleDeleteStation = async () => {
    if (!stationToDelete || !restaurantId) return
    setActionBusy(true)
    try {
      await deleteBridgeStation(stationToDelete.stationKey, restaurantId)
      toast.success('Print station removed', { description: stationToDelete.name })
      if (defaultStationKey === stationToDelete.stationKey && onDefaultStationKeyChange) {
        onDefaultStationKeyChange('')
      }
      setStationToDelete(null)
      await loadOverview(true)
    } catch (err) {
      toast.error('Could not remove print station', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setActionBusy(false)
    }
  }

  const handleSendTestTicket = async (stationKey: string, stationName: string) => {
    if (!restaurantId) return
    setTestingStationKey(stationKey)
    try {
      await sendBridgeTestTicket(stationKey, restaurantId)
      toast.success('Test ticket queued', {
        description: `Print Bridge will send a Chinese + English raster test ticket to ${stationName}.`,
      })
      await loadOverview(true)
    } catch (err) {
      toast.error('Could not queue test ticket', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setTestingStationKey(null)
    }
  }

  const toggleCategory = (categoryId: string) => {
    setStationDraft((current) => {
      if (!current) return current
      const exists = current.routingCategoryIds.includes(categoryId)
      return {
        ...current,
        routingCategoryIds: exists
          ? current.routingCategoryIds.filter((id) => id !== categoryId)
          : [...current.routingCategoryIds, categoryId],
      }
    })
  }

  const serverOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://your-dineflow-server'
  const isLoopbackOrigin = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(serverOrigin)
  const pairCommand = issuedCode
    ? `./DineFlow.PrintBridgeAgent pair --server ${serverOrigin} --code ${issuedCode.code}`
    : ''

  if (!restaurantId) {
    return (
      <section className="staff-printer-route-card">
        <header>
          <strong>Print Bridge</strong>
        </header>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Select a restaurant above to pair a Print Bridge box and configure LAN TCP 9100 stations.
        </p>
      </section>
    )
  }

  return (
    <section className="staff-printer-route-card print-bridge-panel" aria-label="Print Bridge configuration">
      <div className="print-bridge-hero">
        <div className="print-bridge-hero-copy">
          <div className="flex flex-wrap items-center gap-2">
            <strong>DineFlow Print Bridge</strong>
            <Badge variant={onlineDeviceCount > 0 ? 'secondary' : 'outline'} className="print-bridge-status-badge">
              <span
                className={cn(
                  'print-bridge-dot',
                  onlineDeviceCount > 0 ? 'is-online' : 'is-offline',
                )}
                aria-hidden="true"
              />
              {onlineDeviceCount > 0 ? `${onlineDeviceCount} online` : 'No bridge online'}
            </Badge>
          </div>
          <p>
            <Smartphone aria-hidden="true" />
            Phones and tablets can lock or close freely. Your small local Print Bridge box prints server-rendered
            Chinese + English raster tickets to LAN TCP 9100 printers 24/7.
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh Print Bridge status"
          onClick={() => void loadOverview()}
          disabled={loading}
        >
          <RefreshCw size={14} className={cn(loading && 'animate-spin')} />
        </Button>
      </div>

      {error ? (
        <div className="print-bridge-alert" role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      ) : null}

      {/* Paired Bridge Devices */}
      <div className="print-bridge-section">
        <div className="print-bridge-section-head">
          <div>
            <h3><Server size={15} aria-hidden="true" /> Bridge devices</h3>
            <p>Pair a Raspberry Pi, mini PC, or Mac running the Print Bridge agent.</p>
          </div>
        </div>

        <PrintBridgeSetupGuide
          serverOrigin={serverOrigin}
          activePairingCode={issuedCode?.code}
          defaultOpen={activeDevices.length === 0}
        />

        <div className="print-bridge-pair-bar">
          <Input
            aria-label="Bridge device label"
            placeholder="Optional label (e.g. Back office Pi)"
            value={pairingLabel}
            onChange={(event) => setPairingLabel(event.target.value)}
            maxLength={80}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleGenerateCode()}
            disabled={pairingBusy}
          >
            {pairingBusy ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
            Generate pairing code
          </Button>
        </div>

        {issuedCode ? (
          <div className="print-bridge-code-card" role="status" aria-live="polite">
            <div className="print-bridge-code-top">
              <div>
                <span className="print-bridge-code-label">Single-use pairing code</span>
                <div className="print-bridge-code-value">{issuedCode.code}</div>
                <span className="print-bridge-code-expiry">
                  Expires at {new Date(issuedCode.expiresAt).toLocaleTimeString()} · shown once
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void copyText(issuedCode.code, 'code')}
                >
                  {copiedField === 'code' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedField === 'code' ? 'Copied' : 'Copy code'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIssuedCode(null)}
                >
                  Dismiss
                </Button>
              </div>
            </div>
            <div className="print-bridge-command">
              <code>{pairCommand}</code>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Copy pairing command"
                onClick={() => void copyText(pairCommand, 'command')}
              >
                {copiedField === 'command' ? <Check size={14} /> : <Copy size={14} />}
              </Button>
            </div>
            {isLoopbackOrigin ? (
              <p className="text-xs text-muted-foreground">
                Note: replace <code>{serverOrigin}</code> with your server’s reachable HTTPS address when running on a separate Raspberry Pi or mini PC.
              </p>
            ) : null}
          </div>
        ) : null}

        {overview && overview.activePairingCodes.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            Pending unused codes: {overview.activePairingCodes.map((item) => item.codeHint).join(', ')}
          </p>
        ) : null}

        {activeDevices.length === 0 ? (
          <div className="print-bridge-empty">
            No Print Bridge devices paired yet. Generate a pairing code above to link your first box.
          </div>
        ) : (
          <div className="print-bridge-list">
            {activeDevices.map((device) => (
              <div key={device.id} className="print-bridge-item">
                <div className="print-bridge-item-main">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn('print-bridge-dot', device.online ? 'is-online' : 'is-offline')}
                      aria-hidden="true"
                    />
                    <strong>{device.name}</strong>
                    <Badge variant={device.online ? 'secondary' : 'outline'}>
                      {device.online ? <Wifi size={12} /> : <WifiOff size={12} />}
                      {device.online ? 'Online' : 'Offline'}
                    </Badge>
                    {device.platform ? <Badge variant="outline">{device.platform}</Badge> : null}
                  </div>
                  <p className="print-bridge-item-meta">
                    Last heartbeat: {formatRelativeHeartbeat(device.lastHeartbeatAt)}
                    {device.localIpAddress ? ` · ${device.localIpAddress}` : ''}
                    {device.agentVersion ? ` · v${device.agentVersion}` : ''}
                    {` · ${device.assignedStationCount} ${device.assignedStationCount === 1 ? 'station' : 'stations'}`}
                  </p>
                  {device.lastError ? (
                    <p className="text-xs text-destructive">{device.lastError}</p>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setDeviceToRevoke(device)}
                >
                  <Trash2 size={14} />
                  Revoke
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* LAN TCP 9100 Stations */}
      <div className="print-bridge-section">
        <div className="print-bridge-section-head">
          <div>
            <h3><Printer size={15} aria-hidden="true" /> Printer stations (LAN / USB / Bluetooth)</h3>
            <p>Each station receives its own split ticket with independent deduplication.</p>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setStationKeyTouched(false)
              setStationDraft({ ...emptyStationDraft(activeDevices, bridgeStations), paperWidthMm })
            }}
          >
            <Plus size={14} />
            Add station
          </Button>
        </div>

        {bridgeStations.length === 0 ? (
          <div className="print-bridge-empty">
            No LAN stations configured yet. Add a kitchen or bar station (e.g. 192.168.1.50:9100) to enable split auto-printing.
          </div>
        ) : (
          <div className="print-bridge-list">
            {bridgeStations.map((station) => {
              const roleLabel = roleLabels[station.stationRole ?? 'kitchen'] ?? station.stationRole ?? 'Kitchen'
              const categoryCount = station.routingCategoryIds?.length ?? 0
              const isDefault = defaultStationKey === station.stationKey
              const testBusy = testingStationKey === station.stationKey
                || station.lastTestStatus === 'Pending'
                || station.lastTestStatus === 'Claimed'
              return (
                <div key={station.id} className="print-bridge-item print-bridge-station-item">
                  <div className="print-bridge-item-main">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong>{station.name}</strong>
                      <Badge variant="outline">{roleLabel}</Badge>
                      <Badge variant={station.autoPrintEnabled ? 'secondary' : 'outline'}>
                        {station.autoPrintEnabled ? 'Auto-print on' : 'Manual only'}
                      </Badge>
                      {isDefault ? <Badge variant="secondary">Manual default</Badge> : null}
                    </div>
                    <p className="print-bridge-item-meta">
                      <code>{formatStationEndpoint(station)}</code>
                      {' · '}
                      {station.paperWidthMm ?? 80} mm
                      {' · '}
                      {station.bridgeDeviceName
                        ? `${station.bridgeDeviceName} (${station.bridgeOnline ? 'online' : 'offline'})`
                        : 'No bridge assigned'}
                      {' · '}
                      {categoryCount > 0 ? `${categoryCount} routed ${categoryCount === 1 ? 'category' : 'categories'}` : 'All items'}
                    </p>
                    {station.lastTestStatus ? (
                      <p className={cn(
                        'text-xs',
                        station.lastTestStatus === 'Completed'
                          ? 'text-emerald-700'
                          : station.lastTestStatus === 'Pending'
                            ? 'text-muted-foreground'
                            : 'text-destructive',
                      )}>
                        Last test: {station.lastTestStatus}
                        {station.lastTestAt ? ` · ${formatRelativeHeartbeat(station.lastTestAt)}` : ''}
                        {station.lastTestError ? ` · ${station.lastTestError}` : ''}
                      </p>
                    ) : station.pendingTestId ? (
                      <p className="text-xs text-muted-foreground">Test ticket queued — waiting for Print Bridge…</p>
                    ) : null}
                  </div>
                  <div className="print-bridge-station-actions">
                    {onDefaultStationKeyChange && !isDefault ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => onDefaultStationKeyChange(station.stationKey)}
                      >
                        Set default
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={testBusy || !station.bridgeDeviceId}
                      onClick={() => void handleSendTestTicket(station.stationKey, station.name)}
                    >
                      {testBusy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                      Test
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Edit ${station.name}`}
                      onClick={() => {
                        setStationKeyTouched(true)
                        setStationDraft(stationToDraft(station))
                      }}
                    >
                      <Pencil size={14} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${station.name}`}
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => setStationToDelete(station)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Add / Edit Station Dialog */}
      <Dialog open={Boolean(stationDraft)} onOpenChange={(open) => { if (!open) setStationDraft(null) }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{stationDraft?.isNew ? 'Add print station' : 'Edit print station'}</DialogTitle>
            <DialogDescription>
              Route tickets via LAN/Wi-Fi (TCP 9100), USB, or Bluetooth/Serial through your paired Print Bridge box.
            </DialogDescription>
          </DialogHeader>
          {stationDraft ? (
            <div className="grid gap-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="staff-printer-field">
                  <span>Station name</span>
                  <Input
                    value={stationDraft.name}
                    placeholder="Kitchen"
                    onChange={(event) => {
                      const name = event.target.value
                      setStationDraft((current) => {
                        if (!current) return current
                        if (!current.isNew || stationKeyTouched) return { ...current, name }
                        const slug = slugifyStationKey(name)
                        return { ...current, name, stationKey: slug || current.stationKey }
                      })
                    }}
                  />
                </label>
                <label className="staff-printer-field">
                  <span>Station key</span>
                  <Input
                    value={stationDraft.stationKey}
                    disabled={!stationDraft.isNew}
                    placeholder="kitchen"
                    onChange={(event) => {
                      setStationKeyTouched(true)
                      setStationDraft((current) => current ? { ...current, stationKey: event.target.value } : current)
                    }}
                  />
                </label>
              </div>

              <div className="staff-printer-field">
                <span>Connection type</span>
                <Select
                  value={stationDraft.transport}
                  onValueChange={(value) => {
                    const next = value as BridgeTransport
                    setStationDraft((current) => {
                      if (!current) return current
                      const nextHost = next === 'Tcp9100'
                        ? (current.transport === 'Tcp9100' ? current.printerHost : '192.168.1.50')
                        : next === 'SerialBluetooth'
                          ? (current.transport === 'SerialBluetooth' ? current.printerHost : 'COM4')
                          : (current.transport === 'Usb' ? current.printerHost : 'star')
                      const nextPort = next === 'Tcp9100'
                        ? '9100'
                        : next === 'SerialBluetooth'
                          ? '9600'
                          : ''
                      return { ...current, transport: next, printerHost: nextHost, printerPort: nextPort }
                    })
                  }}
                >
                  <SelectTrigger aria-label="Station transport">
                    <SelectValue>{transportLabels[stationDraft.transport]}</SelectValue>
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="Tcp9100">LAN / Wi-Fi (TCP 9100 · Recommended)</SelectItem>
                    <SelectItem value="Usb">USB Printer (Local Queue / /dev/usb)</SelectItem>
                    <SelectItem value="SerialBluetooth">Bluetooth / Serial (COM / /dev)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {stationDraft.transport === 'Tcp9100' ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="staff-printer-field sm:col-span-2">
                    <span>Printer IP / host</span>
                    <Input
                      value={stationDraft.printerHost}
                      placeholder="192.168.1.50"
                      onChange={(event) => setStationDraft((current) => current ? { ...current, printerHost: event.target.value } : current)}
                    />
                  </label>
                  <label className="staff-printer-field">
                    <span>Port</span>
                    <Input
                      inputMode="numeric"
                      value={stationDraft.printerPort}
                      placeholder="9100"
                      onChange={(event) => setStationDraft((current) => current ? { ...current, printerPort: event.target.value } : current)}
                    />
                  </label>
                </div>
              ) : stationDraft.transport === 'SerialBluetooth' ? (
                <div className="grid gap-2">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="staff-printer-field sm:col-span-2">
                      <span>Bluetooth / Serial port</span>
                      <Input
                        value={stationDraft.printerHost}
                        placeholder="COM4 or /dev/cu.StarMicronics or /dev/rfcomm0"
                        onChange={(event) => setStationDraft((current) => current ? { ...current, printerHost: event.target.value } : current)}
                      />
                    </label>
                    <label className="staff-printer-field">
                      <span>Baud rate</span>
                      <Input
                        inputMode="numeric"
                        value={stationDraft.printerPort}
                        placeholder="9600"
                        onChange={(event) => setStationDraft((current) => current ? { ...current, printerPort: event.target.value } : current)}
                      />
                    </label>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Run <code>DineFlow.PrintBridgeAgent list-devices</code> on the bridge box to see available COM / Bluetooth ports.
                    Note: LAN / Wi-Fi (TCP 9100) is more reliable than Bluetooth for busy kitchens.
                  </p>
                </div>
              ) : (
                <div className="grid gap-2">
                  <label className="staff-printer-field">
                    <span>USB printer queue name or device path</span>
                    <Input
                      value={stationDraft.printerHost}
                      placeholder="star, POS80 Printer, or /dev/usb/lp0"
                      onChange={(event) => setStationDraft((current) => current ? { ...current, printerHost: event.target.value } : current)}
                    />
                  </label>
                  <p className="text-xs text-muted-foreground">
                    On Windows/macOS enter the OS printer queue name (e.g. <code>star</code>); on Raspberry Pi enter <code>/dev/usb/lp0</code> or a CUPS queue name.
                    Run <code>DineFlow.PrintBridgeAgent list-devices</code> to list detected printers.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="staff-printer-field">
                  <span>Role</span>
                  <Select
                    value={stationDraft.stationRole}
                    onValueChange={(value) => setStationDraft((current) => current ? { ...current, stationRole: value } : current)}
                  >
                    <SelectTrigger aria-label="Station role">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value="kitchen">Kitchen</SelectItem>
                      <SelectItem value="bar">Bar</SelectItem>
                      <SelectItem value="front-counter">Front counter</SelectItem>
                      <SelectItem value="all">All items</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="staff-printer-field">
                  <span>Paper width</span>
                  <Select
                    value={String(stationDraft.paperWidthMm)}
                    onValueChange={(value) => setStationDraft((current) => current ? {
                      ...current,
                      paperWidthMm: value === '58' ? 58 : 80,
                    } : current)}
                  >
                    <SelectTrigger aria-label="Station paper width">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value="80">80 mm (576 dots)</SelectItem>
                      <SelectItem value="58">58 mm (384 dots)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="staff-printer-field">
                <span>Assigned Print Bridge</span>
                <Select
                  value={stationDraft.bridgeDeviceId || '__none__'}
                  onValueChange={(value) => setStationDraft((current) => current ? {
                    ...current,
                    bridgeDeviceId: value === '__none__' ? '' : value,
                  } : current)}
                >
                  <SelectTrigger aria-label="Assigned Print Bridge">
                    <SelectValue placeholder="Choose a paired device" />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="__none__">Unassigned</SelectItem>
                    {activeDevices.map((device) => (
                      <SelectItem key={device.id} value={device.id}>
                        {device.name} ({device.online ? 'online' : 'offline'})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {stationDraft.autoPrintEnabled && !stationDraft.bridgeDeviceId ? (
                <p className="text-xs font-medium text-amber-800">
                  No Print Bridge is assigned yet — automatic jobs will queue safely until you bind a paired device.
                </p>
              ) : null}

              <div className="print-bridge-switches">
                <label>
                  <span>Auto-print new orders</span>
                  <Switch
                    checked={stationDraft.autoPrintEnabled}
                    onCheckedChange={(checked) => setStationDraft((current) => current ? { ...current, autoPrintEnabled: checked } : current)}
                  />
                </label>
                <label>
                  <span>Cut paper after ticket</span>
                  <Switch
                    checked={stationDraft.cutPaper}
                    onCheckedChange={(checked) => setStationDraft((current) => current ? { ...current, cutPaper: checked } : current)}
                  />
                </label>
                <label>
                  <span>Beep buzzer on print</span>
                  <Switch
                    checked={stationDraft.beepOnPrint}
                    onCheckedChange={(checked) => setStationDraft((current) => current ? { ...current, beepOnPrint: checked } : current)}
                  />
                </label>
                <label>
                  <span>Pulse cash drawer</span>
                  <Switch
                    checked={stationDraft.openCashDrawer}
                    onCheckedChange={(checked) => setStationDraft((current) => current ? { ...current, openCashDrawer: checked } : current)}
                  />
                </label>
              </div>

              <div className="staff-printer-field">
                <span>Menu category routing (optional)</span>
                {categoriesDenied ? (
                  <p className="text-xs text-muted-foreground">Category list requires admin/owner role. Existing filter will be preserved.</p>
                ) : categoriesLoading ? (
                  <p className="text-xs text-muted-foreground">Loading menu categories…</p>
                ) : categoriesError ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
                    <span>{categoriesError}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setCategoryReloadToken((n) => n + 1)}
                    >
                      Retry
                    </Button>
                  </div>
                ) : categories.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Leave empty to print all items on this station.</p>
                ) : (
                  <div className="print-bridge-chips">
                    {categories.map((category) => {
                      const active = stationDraft.routingCategoryIds.includes(category.id)
                      return (
                        <button
                          key={category.id}
                          type="button"
                          className={cn('print-bridge-chip', active && 'is-active')}
                          aria-pressed={active}
                          onClick={() => toggleCategory(category.id)}
                        >
                          {active ? <Check size={12} /> : null}
                          {category.name}
                        </button>
                      )
                    })}
                  </div>
                )}
                {stationDraft.routingCategoryIds.length > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Only selected categories print here. Orders with no matching items skip this station.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No category filter selected — this station prints every item on the order.
                  </p>
                )}
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setStationDraft(null)}>Cancel</Button>
            <Button type="button" disabled={stationSaving} onClick={() => void handleSaveStation()}>
              {stationSaving ? <Loader2 size={14} className="animate-spin" /> : null}
              Save station
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revoke device confirm */}
      <AlertDialog open={Boolean(deviceToRevoke)} onOpenChange={(open) => { if (!open) setDeviceToRevoke(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {deviceToRevoke?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This immediately invalidates its device token. Stations bound to it will stop auto-printing until assigned to another paired Print Bridge.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={actionBusy} onClick={() => void handleRevokeDevice()}>
              Revoke device
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete station confirm */}
      <AlertDialog open={Boolean(stationToDelete)} onOpenChange={(open) => { if (!open) setStationToDelete(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {stationToDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Past print jobs remain in history, but new orders will no longer route to {stationToDelete ? formatStationEndpoint(stationToDelete) : ''}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={actionBusy} onClick={() => void handleDeleteStation()}>
              Remove station
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
