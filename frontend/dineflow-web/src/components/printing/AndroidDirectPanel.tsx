import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PluginListenerHandle } from '@capacitor/core'
import {
  AlertTriangle,
  BatteryCharging,
  Bluetooth,
  Check,
  Loader2,
  Pencil,
  Play,
  Plus,
  Printer,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  TabletSmartphone,
  Trash2,
  Unlink,
  Usb,
  Wifi,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, getAdminMenuCategories, type MenuCategory } from '@/api/auth'
import {
  createBridgePairingCode,
  deleteBridgeStation,
  getPrintBridgeOverview,
  requestRasterTestTicket,
  sendBridgeTestTicket,
  upsertBridgeStation,
  type PrintBridgeOverview,
  type PrintStation,
  type PrintStationRole,
} from '@/api/printing'
import {
  DineFlowPrinter,
  formatAndroidTransportEndpoint,
  getDefaultAndroidPacing,
  isLoopbackOrEmulatorHttpUrl,
  type AndroidBluetoothPrinter,
  type AndroidPrinterStatus,
  type AndroidTransport,
  type AndroidUsbPrinter,
} from '@/lib/androidPrinter'
import { getConfiguredApiOrigin } from '@/lib/apiOrigin'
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
import { AndroidServerUrlControl } from './AndroidServerUrlControl'

const roleLabels: Record<string, string> = {
  kitchen: 'Kitchen',
  bar: 'Bar',
  'front-counter': 'Front counter',
  all: 'All items',
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never'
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
  if (!taken.has('android-kitchen')) return 'android-kitchen'
  if (!taken.has('android-bar')) return 'android-bar'
  let index = 2
  while (taken.has(`android-station-${index}`)) index += 1
  return `android-station-${index}`
}

function normalizeAndroidTransport(transport?: string | null): AndroidTransport {
  if (transport === 'SerialBluetooth' || transport === 'Usb') return transport
  return 'Tcp9100'
}

type StationDraft = {
  isNew: boolean
  stationKey: string
  name: string
  stationRole: PrintStationRole
  autoPrintEnabled: boolean
  transport: AndroidTransport
  printerHost: string
  printerPort: string
  paperWidthMm: 58 | 80
  cutPaper: boolean
  beepOnPrint: boolean
  openCashDrawer: boolean
  bridgeDeviceId: string | null
  routingCategoryIds: string[]
}

function emptyDraft(
  existingStations: PrintStation[],
  paperWidthMm: 58 | 80,
  bridgeDeviceId: string | null,
): StationDraft {
  const stationKey = uniqueDefaultStationKey(existingStations)
  return {
    isNew: true,
    stationKey,
    name: stationKey === 'android-kitchen' ? 'Kitchen (Android)' : stationKey === 'android-bar' ? 'Bar (Android)' : 'Android Printer',
    stationRole: stationKey.includes('bar') ? 'bar' : 'kitchen',
    autoPrintEnabled: true,
    transport: 'Tcp9100',
    printerHost: '192.168.0.15',
    printerPort: '9100',
    paperWidthMm,
    cutPaper: true,
    beepOnPrint: true,
    openCashDrawer: false,
    bridgeDeviceId,
    routingCategoryIds: [],
  }
}

function stationToDraft(station: PrintStation): StationDraft {
  const transport = normalizeAndroidTransport(station.transport)
  return {
    isNew: false,
    stationKey: station.stationKey,
    name: station.name,
    stationRole: station.stationRole ?? 'kitchen',
    autoPrintEnabled: station.autoPrintEnabled,
    transport,
    printerHost: station.printerHost ?? '',
    printerPort: transport === 'Tcp9100' ? String(station.printerPort ?? 9100) : '',
    paperWidthMm: station.paperWidthMm === 58 ? 58 : 80,
    cutPaper: station.cutPaper ?? true,
    beepOnPrint: station.beepOnPrint ?? false,
    openCashDrawer: station.openCashDrawer ?? false,
    bridgeDeviceId: station.bridgeDeviceId ?? null,
    routingCategoryIds: station.routingCategoryIds ?? [],
  }
}

export function AndroidDirectPanel({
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
  const [status, setStatus] = useState<AndroidPrinterStatus | null>(null)
  const [overview, setOverview] = useState<PrintBridgeOverview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [categoryState, setCategoryState] = useState<{
    restaurantId: string | null
    items: MenuCategory[]
    denied: boolean
  }>({ restaurantId: null, items: [], denied: false })

  const [deviceName, setDeviceName] = useState('DineFlow Android Station')
  const [manualPairingCode, setManualPairingCode] = useState('')
  const [cooldownInput, setCooldownInput] = useState('5000')
  const [cooldownDirty, setCooldownDirty] = useState(false)
  const cooldownDirtyRef = useRef(false)
  const [allowInsecureHttp, setAllowInsecureHttp] = useState(false)
  const [pairBusy, setPairBusy] = useState(false)
  const [serviceBusy, setServiceBusy] = useState(false)
  const [pollBusy, setPollBusy] = useState(false)
  const [unpairOpen, setUnpairOpen] = useState(false)

  const [stationDraft, setStationDraft] = useState<StationDraft | null>(null)
  const [stationKeyTouched, setStationKeyTouched] = useState(false)
  const [stationSaving, setStationSaving] = useState(false)
  const [stationToDelete, setStationToDelete] = useState<PrintStation | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [testingKey, setTestingKey] = useState<string | null>(null)
  const [directTestBusy, setDirectTestBusy] = useState(false)

  const [bluetoothPrinters, setBluetoothPrinters] = useState<AndroidBluetoothPrinter[]>([])
  const [btLoading, setBtLoading] = useState(false)
  const [usbPrinters, setUsbPrinters] = useState<AndroidUsbPrinter[]>([])
  const [usbLoading, setUsbLoading] = useState(false)
  const [usbRequestingKey, setUsbRequestingKey] = useState<string | null>(null)

  const [showAllBridgeStations, setShowAllBridgeStations] = useState(false)
  const genRef = useRef(0)

  const loadAll = useCallback(async (silent = false) => {
    const gen = ++genRef.current
    if (!silent) setLoading(true)
    setError(null)
    try {
      const nativeStatus = await DineFlowPrinter.getStatus()
      if (gen !== genRef.current) return
      setStatus(nativeStatus)
      if (!cooldownDirtyRef.current) setCooldownInput(String(nativeStatus.cooldownMs))
      if (restaurantId) {
        const data = await getPrintBridgeOverview(restaurantId)
        if (gen !== genRef.current) return
        setOverview(data)
      } else {
        setOverview(null)
      }
    } catch (err) {
      if (gen !== genRef.current) return
      setOverview(null)
      setError(err instanceof Error ? err.message : 'Could not load Android printer station status.')
    } finally {
      if (!silent && gen === genRef.current) setLoading(false)
    }
  }, [restaurantId])

  useEffect(() => {
    const initial = window.setTimeout(() => void loadAll(), 0)
    const timer = window.setInterval(() => void loadAll(true), 10_000)
    const handles: PluginListenerHandle[] = []
    let disposed = false

    void DineFlowPrinter.addListener('serviceStatus', (nextStatus) => {
      if (disposed) return
      setStatus(nextStatus)
      if (!cooldownDirtyRef.current) setCooldownInput(String(nextStatus.cooldownMs))
    }).then((handle) => {
      if (disposed) void handle.remove()
      else handles.push(handle)
    }).catch(() => undefined)

    void DineFlowPrinter.addListener('printEvent', (event) => {
      if (disposed) return
      if (event.type === 'completed' || event.type === 'testCompleted') {
        onJobsChanged?.()
      } else if (event.type === 'unknown') {
        toast.warning('Printer delivery unknown — manual check needed', {
          description: event.error ?? `${event.stationKey} interrupted during print.`,
        })
        onJobsChanged?.()
      } else if (event.type === 'failed' || event.type === 'testFailed') {
        toast.error('Android print failed', {
          description: event.error ?? `${event.stationKey} could not reach printer.`,
        })
        onJobsChanged?.()
      }
    }).then((handle) => {
      if (disposed) void handle.remove()
      else handles.push(handle)
    }).catch(() => undefined)

    return () => {
      disposed = true
      window.clearTimeout(initial)
      window.clearInterval(timer)
      for (const handle of handles) void handle.remove()
    }
  }, [loadAll, onJobsChanged])

  useEffect(() => {
    if (!restaurantId) return
    let cancelled = false
    void getAdminMenuCategories(restaurantId)
      .then((list) => {
        if (!cancelled) {
          setCategoryState({ restaurantId, items: list, denied: false })
        }
      })
      .catch((err) => {
        if (cancelled) return
        setCategoryState({
          restaurantId,
          items: [],
          denied: err instanceof ApiError && err.status === 403,
        })
      })
    return () => { cancelled = true }
  }, [restaurantId])

  const categories = restaurantId && categoryState.restaurantId === restaurantId ? categoryState.items : []
  const categoriesDenied = Boolean(restaurantId && categoryState.restaurantId === restaurantId && categoryState.denied)

  const allBridgeStations = useMemo(
    () => (overview?.stations ?? []).filter((station) => station.mode === 'PrintBridge'),
    [overview?.stations],
  )
  const visibleStations = useMemo(() => {
    if (!status?.deviceId || showAllBridgeStations) return allBridgeStations
    return allBridgeStations.filter((station) => station.bridgeDeviceId === status.deviceId)
  }, [allBridgeStations, showAllBridgeStations, status?.deviceId])

  const parseCooldown = (): number => {
    const parsed = Number(cooldownInput.trim())
    if (!Number.isFinite(parsed)) return 5000
    return Math.max(0, Math.min(60_000, Math.round(parsed)))
  }

  const handlePair = async (useManualCode: boolean) => {
    if (!restaurantId) {
      toast.error('Select a restaurant before pairing this device')
      return
    }
    const serverUrl = getConfiguredApiOrigin()
    if (!serverUrl) {
      toast.error('Save the backend server URL first')
      return
    }
    setPairBusy(true)
    try {
      const pairingCode = useManualCode
        ? manualPairingCode.trim()
        : (await createBridgePairingCode({
          restaurantId,
          label: deviceName.trim() || 'Android Print Station',
          ttlMinutes: 10,
        })).code
      if (!pairingCode) {
        toast.error('Enter a pairing code')
        return
      }
      const needsInsecure = serverUrl.startsWith('http://') && !isLoopbackOrEmulatorHttpUrl(serverUrl)
      const next = await DineFlowPrinter.pairBridge({
        serverUrl,
        pairingCode,
        deviceName: deviceName.trim() || 'DineFlow Android Station',
        allowInsecureHttp: needsInsecure ? allowInsecureHttp : false,
        cooldownMs: parseCooldown(),
        autoStartOnBoot: status?.autoStartOnBoot ?? false,
      })
      setStatus(next)
      setManualPairingCode('')
      toast.success('Android print station paired', {
        description: next.restaurantName ? `Linked to ${next.restaurantName}` : 'Ready to start background printing.',
      })
      await loadAll(true)
    } catch (err) {
      toast.error('Could not pair Android device', {
        description: err instanceof Error ? err.message : 'Pairing failed.',
      })
    } finally {
      setPairBusy(false)
    }
  }

  const handleUnpair = async () => {
    setActionBusy(true)
    try {
      const next = await DineFlowPrinter.unpairBridge()
      setStatus(next)
      setUnpairOpen(false)
      toast.success('Device unpaired from print station')
      await loadAll(true)
    } catch (err) {
      toast.error('Could not unpair device', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setActionBusy(false)
    }
  }

  const handleToggleService = async (start: boolean) => {
    setServiceBusy(true)
    try {
      const next = start
        ? await DineFlowPrinter.startService()
        : await DineFlowPrinter.stopService()
      setStatus(next)
      toast.success(start ? 'Background auto-print started' : 'Background auto-print stopped')
    } catch (err) {
      toast.error(start ? 'Could not start background service' : 'Could not stop background service', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setServiceBusy(false)
    }
  }

  const handleRunOnce = async () => {
    setPollBusy(true)
    try {
      const result = await DineFlowPrinter.runOnce()
      const summary = `Jobs: ${result.claimedJobs}, tests: ${result.claimedTests}, ok: ${result.completed}, failed: ${result.failed}, unknown: ${result.unknown}`
      if (result.lastError) {
        toast.error('Poll cycle reported an error', { description: `${result.lastError} (${summary})` })
      } else if (result.unknown > 0) {
        toast.warning('Poll cycle needs manual check', { description: summary })
      } else if (result.failed > 0) {
        toast.error('Poll cycle had failed prints', { description: summary })
      } else {
        toast.success('Poll cycle finished', { description: summary })
      }
      await loadAll(true)
      onJobsChanged?.()
    } catch (err) {
      toast.error('Poll cycle failed', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setPollBusy(false)
    }
  }

  const handleUpdateConfig = async (updates: {
    cooldownMs?: number
    autoStartOnBoot?: boolean
    keepScreenAwake?: boolean
  }) => {
    try {
      const next = await DineFlowPrinter.updateServiceConfig(updates)
      setStatus(next)
      if (updates.cooldownMs !== undefined) {
        cooldownDirtyRef.current = false
        setCooldownDirty(false)
        setCooldownInput(String(next.cooldownMs))
      }
      toast.success('Print station settings updated')
    } catch (err) {
      toast.error('Could not update print station settings', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    }
  }

  const handleRequestPermissions = async () => {
    try {
      const permissions = await DineFlowPrinter.requestPermissions()
      setStatus((current) => current ? { ...current, permissions } : current)
      toast.success('Permissions updated')
    } catch (err) {
      toast.error('Permission request failed', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    }
  }

  const handleBatteryOptimization = async () => {
    try {
      await DineFlowPrinter.openBatteryOptimizationSettings()
      window.setTimeout(() => void loadAll(true), 1200)
    } catch (err) {
      toast.error('Could not open battery settings', {
        description: err instanceof Error ? err.message : 'Open Android Settings → Apps → DineFlow → Battery manually.',
      })
    }
  }

  const handleRefreshBluetooth = async () => {
    setBtLoading(true)
    try {
      const result = await DineFlowPrinter.listBluetoothPrinters()
      setBluetoothPrinters(result.printers)
      if (result.printers.length === 0) {
        toast.info('No paired Bluetooth devices found', {
          description: 'Pair your thermal printer in Android Bluetooth settings first, then refresh.',
        })
      }
    } catch (err) {
      toast.error('Could not list Bluetooth printers', {
        description: err instanceof Error ? err.message : 'Grant Bluetooth permission and try again.',
      })
    } finally {
      setBtLoading(false)
    }
  }

  const handleRefreshUsb = async () => {
    setUsbLoading(true)
    try {
      const result = await DineFlowPrinter.listUsbPrinters()
      setUsbPrinters(result.printers)
      if (result.printers.length === 0) {
        toast.info('No USB printers detected', {
          description: 'Plug the printer in via a USB OTG cable and refresh.',
        })
      }
    } catch (err) {
      toast.error('Could not list USB printers', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setUsbLoading(false)
    }
  }

  const handleGrantUsbPermission = async (key: string) => {
    setUsbRequestingKey(key)
    try {
      const res = await DineFlowPrinter.requestUsbPermission({ key })
      if (res.granted) {
        toast.success('USB permission granted')
        setUsbPrinters((list) => list.map((p) => (p.key === key ? { ...p, hasPermission: true } : p)))
      } else {
        toast.error('USB permission denied')
      }
    } catch (err) {
      toast.error('Could not request USB permission', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setUsbRequestingKey(null)
    }
  }

  const handleInstantTest = async (target: {
    transport: AndroidTransport
    printerHost: string
    printerPort?: number | null
    paperWidthMm: 58 | 80
    cutPaper: boolean
    beepOnPrint: boolean
    openCashDrawer: boolean
  }) => {
    const host = target.printerHost.trim()
    if (!host) {
      toast.error('Enter or select a printer target first')
      return
    }
    setDirectTestBusy(true)
    try {
      const ticket = await requestRasterTestTicket({
        restaurantId,
        paperWidthMm: target.paperWidthMm,
        title: 'DineFlow Android Test',
        subtitle: 'Direct native print check',
        transportLabel: formatAndroidTransportEndpoint(target.transport, host, target.printerPort),
        cutPaper: target.cutPaper,
        beepOnPrint: target.beepOnPrint,
        openCashDrawer: target.openCashDrawer,
      })
      const cooldownMs = status?.cooldownMs ?? parseCooldown()
      const res = await DineFlowPrinter.printRaw({
        transport: target.transport,
        printerHost: host,
        printerPort: target.transport === 'Tcp9100' ? (target.printerPort ?? 9100) : undefined,
        payloadBase64: ticket.payloadBase64,
        payloadSha256: ticket.payloadSha256,
        pacing: getDefaultAndroidPacing(target.transport, cooldownMs),
      })
      toast.success('Direct test ticket sent', {
        description: `${res.bytesSent} bytes in ${res.durationMs} ms via ${target.transport}.`,
      })
    } catch (err) {
      toast.error('Direct test ticket failed', {
        description: err instanceof Error ? err.message : 'Check power, connection, and permissions.',
      })
    } finally {
      setDirectTestBusy(false)
    }
  }

  const handleSaveStation = async () => {
    if (!stationDraft || !restaurantId) return
    const stationKey = stationDraft.stationKey.trim().toLowerCase()
    const host = stationDraft.printerHost.trim()
    if (!stationKey || !/^[a-z0-9][a-z0-9-_]{0,119}$/.test(stationKey)) {
      toast.error('Enter a valid station key')
      return
    }
    if (stationDraft.isNew && (overview?.stations ?? []).some((s) => s.stationKey.toLowerCase() === stationKey)) {
      toast.error('Station key already exists', {
        description: `Choose a unique key instead of "${stationKey}" to avoid overwriting an existing station.`,
      })
      return
    }
    if (stationDraft.isNew && (!status?.paired || !status.deviceId)) {
      toast.error('Pair this Android device first', {
        description: 'Direct test print works now, or pair above to save a managed auto-print station.',
      })
      return
    }
    if (!stationDraft.name.trim()) {
      toast.error('Enter a station name')
      return
    }
    if (!host) {
      toast.error(stationDraft.transport === 'Tcp9100'
        ? 'Enter a printer IP address'
        : stationDraft.transport === 'SerialBluetooth'
          ? 'Select a paired Bluetooth printer or enter its MAC address'
          : 'Select a USB printer')
      return
    }
    let printerPort: number | null = null
    if (stationDraft.transport === 'Tcp9100') {
      const parsed = /^\d+$/.test(stationDraft.printerPort.trim()) ? Number(stationDraft.printerPort.trim()) : NaN
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        toast.error('TCP port must be between 1 and 65535')
        return
      }
      printerPort = parsed
    }

    setStationSaving(true)
    try {
      const saved = await upsertBridgeStation(stationKey, {
        stationKey,
        restaurantId,
        name: stationDraft.name.trim(),
        stationRole: stationDraft.stationRole,
        autoPrintEnabled: stationDraft.autoPrintEnabled,
        transport: stationDraft.transport,
        printerHost: host,
        printerPort,
        paperWidthMm: stationDraft.paperWidthMm,
        cutPaper: stationDraft.cutPaper,
        beepOnPrint: stationDraft.beepOnPrint,
        openCashDrawer: stationDraft.openCashDrawer,
        bridgeDeviceId: stationDraft.isNew ? (status?.deviceId ?? null) : stationDraft.bridgeDeviceId,
        routingCategoryIds: stationDraft.routingCategoryIds,
        createOnly: stationDraft.isNew,
      })
      if (!defaultStationKey && onDefaultStationKeyChange) {
        onDefaultStationKeyChange(saved.stationKey)
      }
      toast.success('Android station saved', {
        description: `${saved.name} → ${formatAndroidTransportEndpoint(saved.transport, saved.printerHost, saved.printerPort)}`,
      })
      setStationDraft(null)
      await loadAll(true)
      onJobsChanged?.()
    } catch (err) {
      toast.error('Could not save station', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setStationSaving(false)
    }
  }

  const handleQueueTest = async (stationKey: string) => {
    if (!restaurantId) return
    setTestingKey(stationKey)
    try {
      await sendBridgeTestTicket(stationKey, restaurantId)
      toast.success('Test ticket queued for background service')
      await loadAll(true)
    } catch (err) {
      toast.error('Could not queue test ticket', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setTestingKey(null)
    }
  }

  const handleDeleteStation = async () => {
    if (!stationToDelete || !restaurantId) return
    setActionBusy(true)
    try {
      await deleteBridgeStation(stationToDelete.stationKey, restaurantId)
      toast.success('Station removed', { description: stationToDelete.name })
      if (defaultStationKey === stationToDelete.stationKey && onDefaultStationKeyChange) {
        onDefaultStationKeyChange('')
      }
      setStationToDelete(null)
      await loadAll(true)
    } catch (err) {
      toast.error('Could not remove station', {
        description: err instanceof Error ? err.message : 'Request failed.',
      })
    } finally {
      setActionBusy(false)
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

  const configuredOrigin = getConfiguredApiOrigin()
  const needsInsecureToggle = configuredOrigin.startsWith('http://') && !isLoopbackOrEmulatorHttpUrl(configuredOrigin)

  return (
    <section className="staff-printer-route-card print-bridge-panel" aria-label="Android direct printer station">
      <div className="print-bridge-hero">
        <div className="print-bridge-hero-copy">
          <div className="flex flex-wrap items-center gap-2">
            <strong>Android Direct Print Station</strong>
            <Badge variant={status?.serviceRunning ? 'secondary' : 'outline'} className="print-bridge-status-badge">
              <span
                className={cn(
                  'print-bridge-dot',
                  status?.serviceRunning ? 'is-online' : status?.paired ? 'is-warning' : 'is-offline',
                )}
                aria-hidden="true"
              />
              {status?.serviceRunning ? 'Running in background' : status?.paired ? 'Paired · Stopped' : 'Not paired'}
            </Badge>
          </div>
          <p>
            <TabletSmartphone aria-hidden="true" />
            Connect commodity LAN TCP 9100, Bluetooth SPP, or USB OTG thermal printers directly from this Android device
            using server-rendered Chinese + English raster tickets and the anti-double-print queue.
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh Android print station status"
          onClick={() => void loadAll()}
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

      <AndroidServerUrlControl
        pairedServerUrl={status?.paired ? status.serverUrl : null}
        onSaved={() => {
          setAllowInsecureHttp(false)
          void loadAll(true)
        }}
      />

      <div className="print-bridge-section">
        <div className="print-bridge-section-head">
          <div>
            <h3><Zap size={15} aria-hidden="true" /> Background print service</h3>
            <p>Keeps this tablet polling and printing even when the screen locks or DineFlow is minimized.</p>
          </div>
        </div>

        {!status?.paired ? (
          <div className="space-y-3">
            <div className="print-bridge-pair-bar">
              <Input
                aria-label="Android station device name"
                placeholder="Station name (e.g. Kitchen Tablet)"
                value={deviceName}
                onChange={(event) => setDeviceName(event.target.value)}
                maxLength={80}
              />
              <Button
                type="button"
                size="sm"
                onClick={() => void handlePair(false)}
                disabled={pairBusy || !restaurantId}
              >
                {pairBusy ? <Loader2 size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
                Pair this device
              </Button>
            </div>
            {needsInsecureToggle ? (
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch checked={allowInsecureHttp} onCheckedChange={setAllowInsecureHttp} />
                <span>Allow insecure LAN HTTP for local testing ({configuredOrigin})</span>
              </label>
            ) : null}
            <details>
              <summary className="cursor-pointer text-xs font-medium text-primary">Use an existing pairing code</summary>
              <div className="print-bridge-pair-bar mt-2">
                <Input
                  aria-label="Manual pairing code"
                  placeholder="DF-XXXX-XXXX"
                  value={manualPairingCode}
                  onChange={(event) => setManualPairingCode(event.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handlePair(true)}
                  disabled={pairBusy || !manualPairingCode.trim()}
                >
                  Link code
                </Button>
              </div>
            </details>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="print-bridge-item">
              <div className="print-bridge-item-main">
                <strong>{status.deviceName ?? 'Android Print Station'}</strong>
                <p className="print-bridge-item-meta">
                  {status.restaurantName ?? 'Linked restaurant'}
                  {' · '}Last poll: {formatRelativeTime(status.lastPollAt)}
                  {' · '}Last heartbeat: {formatRelativeTime(status.lastHeartbeatAt)}
                  {' · '}Last print: {formatRelativeTime(status.lastPrintAt)}
                  {status.pendingQueueCount > 0 ? ` · ${status.pendingQueueCount} queued` : ''}
                </p>
                {status.lastError ? <p className="text-xs text-destructive">{status.lastError}</p> : null}
              </div>
              <div className="print-bridge-station-actions">
                <Button
                  type="button"
                  size="sm"
                  variant={status.serviceRunning ? 'outline' : 'default'}
                  disabled={serviceBusy}
                  onClick={() => void handleToggleService(!status.serviceRunning)}
                >
                  {serviceBusy ? <Loader2 size={14} className="animate-spin" /> : status.serviceRunning ? <Square size={14} /> : <Play size={14} />}
                  {status.serviceRunning ? 'Stop service' : 'Start service'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pollBusy}
                  onClick={() => void handleRunOnce()}
                >
                  {pollBusy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                  Poll now
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setUnpairOpen(true)}
                >
                  <Unlink size={14} />
                  Unpair
                </Button>
              </div>
            </div>

            <div className="print-bridge-switches">
              <label>
                <span>Keep screen awake</span>
                <Switch
                  checked={status.keepScreenAwake}
                  onCheckedChange={(keepScreenAwake) => void handleUpdateConfig({ keepScreenAwake })}
                />
              </label>
              <label>
                <span>Auto-start on boot</span>
                <Switch
                  checked={status.autoStartOnBoot}
                  onCheckedChange={(autoStartOnBoot) => void handleUpdateConfig({ autoStartOnBoot })}
                />
              </label>
            </div>

            <div className="print-bridge-pair-bar">
              <div className="staff-printer-field flex-1">
                <label htmlFor="android-cooldown-ms">Same-printer cooldown (ms, HS-M80 default 5000)</label>
                <Input
                  id="android-cooldown-ms"
                  aria-label="Same-printer cooldown in milliseconds"
                  inputMode="numeric"
                  value={cooldownInput}
                  onChange={(event) => {
                    cooldownDirtyRef.current = true
                    setCooldownDirty(true)
                    setCooldownInput(event.target.value)
                  }}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-end"
                disabled={!cooldownDirty}
                onClick={() => void handleUpdateConfig({ cooldownMs: parseCooldown() })}
              >
                Save pacing
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => void handleRequestPermissions()}>
                <Bluetooth size={14} />
                Grant Bluetooth & notification permissions
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => void handleBatteryOptimization()}>
                <BatteryCharging size={14} />
                {status.ignoringBatteryOptimizations ? 'Battery unrestricted' : 'Disable battery optimization'}
              </Button>
              {status.ignoringBatteryOptimizations ? (
                <Badge variant="secondary"><Check size={12} /> Unrestricted</Badge>
              ) : (
                <Badge variant="outline">Battery restricted</Badge>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Stations */}
      <div className="print-bridge-section">
        <div className="print-bridge-section-head">
          <div>
            <h3><Printer size={15} aria-hidden="true" /> Direct printer stations</h3>
            <p>Each station supports TCP 9100, paired Bluetooth SPP, or USB OTG with split-ticket deduplication.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {allBridgeStations.length > visibleStations.length || showAllBridgeStations ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowAllBridgeStations((v) => !v)}
              >
                {showAllBridgeStations ? 'This device only' : 'Show all'}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              disabled={!restaurantId}
              onClick={() => {
                setStationKeyTouched(false)
                setStationDraft(emptyDraft(overview?.stations ?? [], paperWidthMm, status?.deviceId ?? null))
              }}
            >
              <Plus size={14} />
              Add printer
            </Button>
          </div>
        </div>

        {visibleStations.length === 0 ? (
          <div className="print-bridge-empty">
            No printer stations assigned to this Android device yet. Tap <strong>Add printer</strong> to configure TCP 9100, Bluetooth, or USB.
          </div>
        ) : (
          <div className="print-bridge-list">
            {visibleStations.map((station) => {
              const roleLabel = roleLabels[station.stationRole ?? 'kitchen'] ?? station.stationRole ?? 'Kitchen'
              const isDefault = defaultStationKey === station.stationKey
              const transport = normalizeAndroidTransport(station.transport)
              const queueBusy = testingKey === station.stationKey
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
                      <code>{formatAndroidTransportEndpoint(station.transport, station.printerHost, station.printerPort)}</code>
                      {' · '}{station.paperWidthMm ?? 80} mm
                      {station.lastTestStatus ? ` · Test: ${station.lastTestStatus}` : ''}
                    </p>
                    {station.lastTestError ? <p className="text-xs text-destructive">{station.lastTestError}</p> : null}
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
                      disabled={directTestBusy}
                      onClick={() => void handleInstantTest({
                        transport,
                        printerHost: station.printerHost ?? '',
                        printerPort: station.printerPort,
                        paperWidthMm: station.paperWidthMm === 58 ? 58 : 80,
                        cutPaper: station.cutPaper ?? true,
                        beepOnPrint: station.beepOnPrint ?? false,
                        openCashDrawer: station.openCashDrawer ?? false,
                      })}
                    >
                      <Zap size={14} />
                      Direct test
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={queueBusy || !station.bridgeDeviceId}
                      onClick={() => void handleQueueTest(station.stationKey)}
                    >
                      {queueBusy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                      Queue test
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
                      aria-label={`Delete ${station.name}`}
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

      {/* Add/Edit Station Dialog */}
      <Dialog open={Boolean(stationDraft)} onOpenChange={(open) => { if (!open) setStationDraft(null) }}>
        <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{stationDraft?.isNew ? 'Add Android printer' : 'Edit Android printer'}</DialogTitle>
            <DialogDescription>
              Prints server-rendered Chinese + English ESC/POS raster tickets with HS-M80 burst pacing.
            </DialogDescription>
          </DialogHeader>
          {stationDraft ? (
            <div className="grid gap-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="staff-printer-field">
                  <label htmlFor="android-station-name">Station name</label>
                  <Input
                    id="android-station-name"
                    value={stationDraft.name}
                    onChange={(event) => {
                      const nextName = event.target.value
                      setStationDraft((current) => current ? {
                        ...current,
                        name: nextName,
                        stationKey: current.isNew && !stationKeyTouched ? slugifyStationKey(nextName) : current.stationKey,
                      } : current)
                    }}
                  />
                </div>
                <div className="staff-printer-field">
                  <label htmlFor="android-station-key">Station key</label>
                  <Input
                    id="android-station-key"
                    disabled={!stationDraft.isNew}
                    value={stationDraft.stationKey}
                    onChange={(event) => {
                      setStationKeyTouched(true)
                      setStationDraft((current) => current ? { ...current, stationKey: event.target.value } : current)
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="staff-printer-field">
                  <span>Connection type</span>
                  <Select
                    value={stationDraft.transport}
                    onValueChange={(value) => {
                      const transport = value as AndroidTransport
                      setStationDraft((current) => current ? {
                        ...current,
                        transport,
                        printerHost: transport === 'Tcp9100' ? (current.printerHost || '192.168.0.15') : '',
                        printerPort: transport === 'Tcp9100' ? '9100' : '',
                      } : current)
                    }}
                  >
                    <SelectTrigger aria-label="Android printer transport">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value="Tcp9100"><Wifi size={14} /> LAN / Wi-Fi (TCP 9100)</SelectItem>
                      <SelectItem value="SerialBluetooth"><Bluetooth size={14} /> Bluetooth SPP</SelectItem>
                      <SelectItem value="Usb"><Usb size={14} /> USB OTG</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="staff-printer-field">
                  <span>Role</span>
                  <Select
                    value={stationDraft.stationRole}
                    onValueChange={(stationRole) => setStationDraft((current) => current ? { ...current, stationRole } : current)}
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
              </div>

              {stationDraft.transport === 'Tcp9100' ? (
                <div className="grid grid-cols-[1fr_7rem] gap-3">
                  <div className="staff-printer-field">
                    <label htmlFor="android-printer-host">Printer IP / hostname</label>
                    <Input
                      id="android-printer-host"
                      placeholder="192.168.0.15"
                      value={stationDraft.printerHost}
                      onChange={(event) => setStationDraft((current) => current ? { ...current, printerHost: event.target.value } : current)}
                    />
                  </div>
                  <div className="staff-printer-field">
                    <label htmlFor="android-printer-port">Port</label>
                    <Input
                      id="android-printer-port"
                      inputMode="numeric"
                      value={stationDraft.printerPort}
                      onChange={(event) => setStationDraft((current) => current ? { ...current, printerPort: event.target.value } : current)}
                    />
                  </div>
                </div>
              ) : stationDraft.transport === 'SerialBluetooth' ? (
                <div className="grid gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="android-bt-mac" className="text-sm font-semibold">Paired Bluetooth printer</label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button type="button" variant="ghost" size="sm" onClick={() => void handleRequestPermissions()}>
                        Grant permission
                      </Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => void handleRefreshBluetooth()} disabled={btLoading}>
                        {btLoading ? <Loader2 size={14} className="animate-spin" /> : <Bluetooth size={14} />}
                        Refresh paired
                      </Button>
                    </div>
                  </div>
                  <Input
                    id="android-bt-mac"
                    placeholder="AA:BB:CC:DD:EE:FF"
                    value={stationDraft.printerHost}
                    onChange={(event) => setStationDraft((current) => current ? { ...current, printerHost: event.target.value } : current)}
                  />
                  {bluetoothPrinters.length > 0 ? (
                    <div className="print-bridge-list max-h-40 overflow-y-auto">
                      {bluetoothPrinters.map((bt) => (
                        <button
                          key={bt.address}
                          type="button"
                          className={cn(
                            'print-bridge-item text-left transition-colors hover:border-primary',
                            stationDraft.printerHost.toUpperCase() === bt.address.toUpperCase() && 'border-primary bg-secondary',
                          )}
                          onClick={() => setStationDraft((current) => current ? { ...current, printerHost: bt.address } : current)}
                        >
                          <div className="print-bridge-item-main">
                            <div className="flex items-center gap-2">
                              <strong>{bt.name}</strong>
                              {bt.isLikelyPrinter ? <Badge variant="secondary">Printer</Badge> : null}
                            </div>
                            <span className="print-bridge-item-meta">{bt.address}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="grid gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="android-usb-key" className="text-sm font-semibold">USB OTG printer</label>
                    <Button type="button" variant="outline" size="sm" onClick={() => void handleRefreshUsb()} disabled={usbLoading}>
                      {usbLoading ? <Loader2 size={14} className="animate-spin" /> : <Usb size={14} />}
                      Detect USB
                    </Button>
                  </div>
                  <Input
                    id="android-usb-key"
                    placeholder="0416:5011"
                    value={stationDraft.printerHost}
                    onChange={(event) => setStationDraft((current) => current ? { ...current, printerHost: event.target.value } : current)}
                  />
                  {usbPrinters.length > 0 ? (
                    <div className="print-bridge-list max-h-44 overflow-y-auto">
                      {usbPrinters.map((usb) => (
                        <div
                          key={usb.key}
                          className={cn(
                            'print-bridge-item',
                            stationDraft.printerHost === usb.key && 'border-primary bg-secondary',
                          )}
                        >
                          <button
                            type="button"
                            className="print-bridge-item-main text-left"
                            onClick={() => setStationDraft((current) => current ? { ...current, printerHost: usb.key } : current)}
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <strong>{usb.productName || usb.manufacturerName || usb.key}</strong>
                              {usb.isLikelyPrinter ? <Badge variant="secondary">Printer</Badge> : null}
                              <Badge variant={usb.hasPermission ? 'secondary' : 'outline'}>
                                {usb.hasPermission ? 'Permitted' : 'Permission needed'}
                              </Badge>
                            </div>
                            <span className="print-bridge-item-meta">{usb.key} · {usb.deviceName}</span>
                          </button>
                          {!usb.hasPermission ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={usbRequestingKey === usb.key}
                              onClick={() => void handleGrantUsbPermission(usb.key)}
                            >
                              {usbRequestingKey === usb.key ? <Loader2 size={14} className="animate-spin" /> : null}
                              Allow
                            </Button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="staff-printer-field">
                  <span>Paper width</span>
                  <Select
                    value={String(stationDraft.paperWidthMm)}
                    onValueChange={(value) => setStationDraft((current) => current ? { ...current, paperWidthMm: value === '58' ? 58 : 80 } : current)}
                  >
                    <SelectTrigger aria-label="Paper width">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value="80">80 mm (576 dots)</SelectItem>
                      <SelectItem value="58">58 mm (384 dots)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="print-bridge-switches">
                <label>
                  <span>Auto-print new orders</span>
                  <Switch
                    checked={stationDraft.autoPrintEnabled}
                    onCheckedChange={(autoPrintEnabled) => setStationDraft((current) => current ? { ...current, autoPrintEnabled } : current)}
                  />
                </label>
                <label>
                  <span>Cut paper</span>
                  <Switch
                    checked={stationDraft.cutPaper}
                    onCheckedChange={(cutPaper) => setStationDraft((current) => current ? { ...current, cutPaper } : current)}
                  />
                </label>
                <label>
                  <span>Beep on print</span>
                  <Switch
                    checked={stationDraft.beepOnPrint}
                    onCheckedChange={(beepOnPrint) => setStationDraft((current) => current ? { ...current, beepOnPrint } : current)}
                  />
                </label>
                <label>
                  <span>Open cash drawer</span>
                  <Switch
                    checked={stationDraft.openCashDrawer}
                    onCheckedChange={(openCashDrawer) => setStationDraft((current) => current ? { ...current, openCashDrawer } : current)}
                  />
                </label>
              </div>

              {!stationDraft.isNew && status?.paired && status.deviceId && stationDraft.bridgeDeviceId !== status.deviceId ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background p-2.5 text-xs">
                  <span className="text-muted-foreground">
                    Assigned to another bridge device. Keep that assignment unless you explicitly reassign it here.
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setStationDraft((current) => current ? { ...current, bridgeDeviceId: status.deviceId } : current)}
                  >
                    Assign to this device
                  </Button>
                </div>
              ) : null}

              {!status?.paired && stationDraft.isNew ? (
                <p className="text-xs text-muted-foreground">
                  Pair this Android device above before saving a managed auto-print station. You can run <strong>Test print now</strong> immediately.
                </p>
              ) : null}

              {!categoriesDenied && categories.length > 0 ? (
                <div className="grid gap-1.5">
                  <span className="text-sm font-semibold">Category routing (empty = all items)</span>
                  <div className="print-bridge-chips">
                    {categories.map((category) => {
                      const active = stationDraft.routingCategoryIds.includes(category.id)
                      return (
                        <button
                          key={category.id}
                          type="button"
                          aria-pressed={active}
                          className={cn('print-bridge-chip', active && 'is-active')}
                          onClick={() => toggleCategory(category.id)}
                        >
                          {category.name}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
          <DialogFooter className="flex-wrap gap-2">
            {stationDraft ? (
              <Button
                type="button"
                variant="outline"
                disabled={directTestBusy || !stationDraft.printerHost.trim()}
                onClick={() => void handleInstantTest({
                  transport: stationDraft.transport,
                  printerHost: stationDraft.printerHost,
                  printerPort: stationDraft.transport === 'Tcp9100' ? Number(stationDraft.printerPort || 9100) : null,
                  paperWidthMm: stationDraft.paperWidthMm,
                  cutPaper: stationDraft.cutPaper,
                  beepOnPrint: stationDraft.beepOnPrint,
                  openCashDrawer: stationDraft.openCashDrawer,
                })}
              >
                {directTestBusy ? <Loader2 size={14} className="animate-spin" /> : <Zap size={14} />}
                Test print now
              </Button>
            ) : null}
            <Button type="button" variant="ghost" onClick={() => setStationDraft(null)}>Cancel</Button>
            <Button
              type="button"
              onClick={() => void handleSaveStation()}
              disabled={stationSaving || (Boolean(stationDraft?.isNew) && !status?.paired)}
            >
              {stationSaving ? <Loader2 size={14} className="animate-spin" /> : null}
              Save printer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={unpairOpen} onOpenChange={setUnpairOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unpair this Android print station?</AlertDialogTitle>
            <AlertDialogDescription>
              This stops background printing and clears the stored device token from this device.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={actionBusy} onClick={() => void handleUnpair()}>
              Unpair
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={Boolean(stationToDelete)} onOpenChange={(open) => { if (!open) setStationToDelete(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove printer station?</AlertDialogTitle>
            <AlertDialogDescription>
              Remove <strong>{stationToDelete?.name}</strong> from DineFlow print routing. Open print jobs must be resolved first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={actionBusy} onClick={() => void handleDeleteStation()}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
