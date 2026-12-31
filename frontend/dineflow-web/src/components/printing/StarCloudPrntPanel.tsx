import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  Cloud,
  CloudOff,
  Copy,
  KeyRound,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  RotateCw,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, getAdminMenuCategories, type MenuCategory } from '@/api/auth'
import {
  deleteCloudPrntStation,
  getCloudPrntOverview,
  rotateCloudPrntToken,
  sendCloudPrntTestTicket,
  upsertCloudPrntStation,
  type PrintStation,
  type PrintStationRole,
  type StarCloudPrntHealth,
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
import { StarCloudPrntSetupGuide } from './StarCloudPrntSetupGuide'

const roleLabels: Record<string, string> = {
  kitchen: 'Kitchen',
  bar: 'Bar',
  'front-counter': 'Front counter',
  all: 'All items',
}

type IssuedUrl = {
  stationKey: string
  stationName: string
  serverUrl: string
  endpointPath: string
  reason: 'created' | 'rotated'
  timestamp: string
}

type CloudPrntDraft = {
  isNew: boolean
  stationKey: string
  name: string
  stationRole: PrintStationRole
  autoPrintEnabled: boolean
  paperWidthMm: 58 | 80
  cutPaper: boolean
  beepOnPrint: boolean
  openCashDrawer: boolean
  initialPrinterMac: string | null
  printerMac: string
  lockMac: boolean
  routingCategoryIds: string[]
}

function formatCloudPrntError(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'station_mode_conflict':
        return 'This station key is already used by another print mode (such as Print Bridge or QZ Tray). Choose a different key.'
      case 'station_already_exists':
        return 'A Star CloudPRNT station with this key already exists. Edit the existing station or choose a new key.'
      case 'station_has_open_jobs':
        return 'This station still has open print jobs. Resolve or cancel them in Print tasks before removing it.'
      case 'test_already_pending':
        return 'A test ticket is already waiting for this printer. Wait for it to finish or time out before sending another.'
      default:
        break
    }
  }
  return err instanceof Error ? err.message : fallback
}

function parseUrlOrigin(value: string): string | null {
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'Never polled'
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
  if (!taken.has('kitchen-star')) return 'kitchen-star'
  if (!taken.has('bar-star')) return 'bar-star'
  let index = 2
  while (taken.has(`star-${index}`)) index += 1
  return `star-${index}`
}

function normalizeMacInput(raw: string): string | null {
  const cleaned = raw.trim().replace(/[:-]/g, '').toUpperCase()
  if (!cleaned) return null
  if (!/^[0-9A-F]{12}$/.test(cleaned)) return null
  return cleaned.match(/.{2}/g)?.join(':') ?? null
}

function resolveStationHealth(station: PrintStation): StarCloudPrntHealth {
  if (station.cloudPrntHealth) return station.cloudPrntHealth
  if (!station.cloudPrntLastPollAt) return 'awaiting-setup'
  if (!station.cloudPrntOnline) return 'offline'
  if (
    station.cloudPrntPaperEmpty
    || station.cloudPrntCoverOpen
    || station.cloudPrntCutterError
    || station.cloudPrntPaperJam
  ) {
    return 'error'
  }
  if (station.cloudPrntPaperLow || station.lastError) return 'warning'
  return 'online'
}

function describeHardwareIssues(
  station: PrintStation,
  health: StarCloudPrntHealth,
): { severity: 'error' | 'warning'; messages: string[] } | null {
  const errors: string[] = []
  const warnings: string[] = []

  if (station.cloudPrntPaperEmpty) errors.push('Out of paper — load a new thermal roll.')
  if (station.cloudPrntCoverOpen) errors.push('Printer cover is open — snap it shut to resume.')
  if (station.cloudPrntPaperJam) errors.push('Paper jam detected — clear the feed path.')
  if (station.cloudPrntCutterError) errors.push('Auto-cutter error — power off, clear scraps, and restart.')

  if (errors.length === 0 && station.cloudPrntStatusCode && /^[45]/.test(station.cloudPrntStatusCode.trim())) {
    errors.push(`Printer reported status ${station.cloudPrntStatusCode}.`)
  }

  if (station.cloudPrntPaperLow) warnings.push('Paper roll is running low — keep a spare ready.')
  if (station.lastError && !errors.some((msg) => msg.includes(station.lastError!))) {
    if (errors.length > 0) errors.push(station.lastError)
    else warnings.push(station.lastError)
  }

  const combined = [...errors, ...warnings]
  if (combined.length === 0) return null
  if (health === 'offline') {
    return {
      severity: 'warning',
      messages: combined.map((msg) => `Last reported before going offline: ${msg}`),
    }
  }
  if (errors.length > 0) return { severity: 'error', messages: combined }
  return { severity: 'warning', messages: warnings }
}

function statusBadgeProps(station: PrintStation, health: StarCloudPrntHealth): {
  label: string
  className: string
  dotClass: string
} {
  if (health === 'awaiting-setup') {
    return { label: 'Awaiting setup', className: 'cloudprnt-badge is-awaiting', dotClass: 'is-awaiting' }
  }
  if (health === 'offline') {
    return { label: 'Offline', className: 'cloudprnt-badge is-offline', dotClass: 'is-offline' }
  }
  if (station.cloudPrntPaperEmpty) {
    return { label: 'Out of paper', className: 'cloudprnt-badge is-error', dotClass: 'is-error' }
  }
  if (station.cloudPrntCoverOpen) {
    return { label: 'Cover open', className: 'cloudprnt-badge is-error', dotClass: 'is-error' }
  }
  if (station.cloudPrntCutterError) {
    return { label: 'Cutter error', className: 'cloudprnt-badge is-error', dotClass: 'is-error' }
  }
  if (station.cloudPrntPaperJam) {
    return { label: 'Paper jam', className: 'cloudprnt-badge is-error', dotClass: 'is-error' }
  }
  if (health === 'error') {
    return { label: 'Hardware error', className: 'cloudprnt-badge is-error', dotClass: 'is-error' }
  }
  if (station.cloudPrntPrintingInProgress) {
    return { label: 'Printing…', className: 'cloudprnt-badge is-online', dotClass: 'is-online' }
  }
  if (station.cloudPrntPaperLow) {
    return { label: 'Paper low', className: 'cloudprnt-badge is-warning', dotClass: 'is-warning' }
  }
  if (health === 'warning') {
    return { label: 'Attention', className: 'cloudprnt-badge is-warning', dotClass: 'is-warning' }
  }
  return { label: 'Online', className: 'cloudprnt-badge is-online', dotClass: 'is-online' }
}

function emptyDraft(existingStations: PrintStation[], defaultPaperWidth: 58 | 80): CloudPrntDraft {
  const stationKey = uniqueDefaultStationKey(existingStations)
  return {
    isNew: true,
    stationKey,
    name: stationKey.startsWith('bar') ? 'Bar Star Printer' : 'Kitchen Star Printer',
    stationRole: stationKey.startsWith('bar') ? 'bar' : 'kitchen',
    autoPrintEnabled: true,
    paperWidthMm: defaultPaperWidth,
    cutPaper: true,
    beepOnPrint: true,
    openCashDrawer: false,
    initialPrinterMac: null,
    printerMac: '',
    lockMac: false,
    routingCategoryIds: [],
  }
}

function stationToDraft(station: PrintStation): CloudPrntDraft {
  return {
    isNew: false,
    stationKey: station.stationKey,
    name: station.name,
    stationRole: station.stationRole ?? 'kitchen',
    autoPrintEnabled: station.autoPrintEnabled,
    paperWidthMm: station.paperWidthMm === 58 ? 58 : 80,
    cutPaper: station.cutPaper ?? true,
    beepOnPrint: station.beepOnPrint ?? false,
    openCashDrawer: station.openCashDrawer ?? false,
    initialPrinterMac: station.cloudPrntPrinterMac ?? null,
    printerMac: station.cloudPrntPrinterMac ?? '',
    lockMac: Boolean(station.cloudPrntLockMac),
    routingCategoryIds: station.routingCategoryIds ?? [],
  }
}

export function StarCloudPrntPanel({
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
  const [stations, setStations] = useState<PrintStation[]>([])
  const [supportedMediaTypes, setSupportedMediaTypes] = useState<string[]>([
    'image/png',
    'application/vnd.star.starprnt',
  ])
  const [loading, setLoading] = useState(false)
  const [loadedRestaurantId, setLoadedRestaurantId] = useState<string | null>(null)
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
  const foregroundLoadsRef = useRef(0)
  const prevRestaurantIdRef = useRef<string | undefined>(restaurantId)

  const [issuedUrl, setIssuedUrl] = useState<IssuedUrl | null>(null)
  const [copiedUrl, setCopiedUrl] = useState(false)
  const [useBrowserOrigin, setUseBrowserOrigin] = useState(false)

  const [draft, setDraft] = useState<CloudPrntDraft | null>(null)
  const [stationKeyTouched, setStationKeyTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testingStationKey, setTestingStationKey] = useState<string | null>(null)
  const [stationToRotate, setStationToRotate] = useState<PrintStation | null>(null)
  const [stationToDelete, setStationToDelete] = useState<PrintStation | null>(null)
  const [actionBusy, setActionBusy] = useState(false)

  const loadOverview = useCallback(async (silent = false) => {
    const gen = ++overviewGenRef.current
    const targetRestaurantId = restaurantId
    if (!targetRestaurantId) {
      setStations([])
      setLoadedRestaurantId(null)
      setError(null)
      return
    }
    if (!silent) {
      foregroundLoadsRef.current += 1
      setLoading(true)
    }
    setError(null)
    try {
      const data = await getCloudPrntOverview(targetRestaurantId)
      if (gen !== overviewGenRef.current || prevRestaurantIdRef.current !== targetRestaurantId) return
      setStations(data.stations.filter((s) => s.mode === 'StarCloudPrnt'))
      setLoadedRestaurantId(targetRestaurantId)
      if (data.supportedMediaTypes?.length) setSupportedMediaTypes(data.supportedMediaTypes)
    } catch (err) {
      if (gen !== overviewGenRef.current || prevRestaurantIdRef.current !== targetRestaurantId) return
      setError(formatCloudPrntError(err, 'Could not load Star CloudPRNT status.'))
    } finally {
      if (!silent) {
        foregroundLoadsRef.current = Math.max(0, foregroundLoadsRef.current - 1)
        if (foregroundLoadsRef.current === 0) setLoading(false)
      }
    }
  }, [restaurantId])

  useEffect(() => {
    const changed = prevRestaurantIdRef.current !== restaurantId
    prevRestaurantIdRef.current = restaurantId
    const initial = window.setTimeout(() => {
      if (changed) {
        setStations([])
        setLoadedRestaurantId(null)
        setIssuedUrl(null)
        setDraft(null)
        setStationToRotate(null)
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

  const summary = useMemo(() => {
    let online = 0
    let attention = 0
    for (const station of stations) {
      const health = resolveStationHealth(station)
      if (station.cloudPrntOnline) online += 1
      if (health === 'error' || health === 'warning') attention += 1
    }
    return { online, attention }
  }, [stations])

  const browserOrigin = typeof window !== 'undefined' ? window.location.origin : ''
  const displayedServerUrl = useMemo(() => {
    if (!issuedUrl) return ''
    if (useBrowserOrigin && browserOrigin && issuedUrl.endpointPath) {
      return `${browserOrigin}${issuedUrl.endpointPath}`
    }
    return issuedUrl.serverUrl
  }, [browserOrigin, issuedUrl, useBrowserOrigin])

  const originsDiffer = useMemo(() => {
    if (!issuedUrl || !browserOrigin || !issuedUrl.endpointPath) return false
    const apiOrigin = parseUrlOrigin(issuedUrl.serverUrl)
    return Boolean(apiOrigin && apiOrigin !== browserOrigin)
  }, [browserOrigin, issuedUrl])
  const isLoopbackUrl = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(displayedServerUrl)
  const isInsecureHttpUrl = /^http:\/\//i.test(displayedServerUrl) && !isLoopbackUrl
  const overviewReady = Boolean(restaurantId && loadedRestaurantId === restaurantId && !error)

  const copyServerUrl = async () => {
    if (!displayedServerUrl) return
    try {
      await navigator.clipboard.writeText(displayedServerUrl)
      setCopiedUrl(true)
      window.setTimeout(() => setCopiedUrl(false), 1800)
      toast.success('CloudPRNT Server URL copied')
    } catch {
      toast.error('Clipboard is unavailable. Select and copy the URL manually.')
    }
  }

  const handleSaveStation = async () => {
    if (!draft || !restaurantId) return
    const stationKey = draft.stationKey.trim().toLowerCase()
    if (!stationKey || !/^[a-z0-9][a-z0-9-_]{0,119}$/.test(stationKey)) {
      toast.error('Enter a valid station key', {
        description: 'Use lowercase letters, numbers, hyphens, or underscores (max 120).',
      })
      return
    }
    if (draft.isNew && stations.some((s) => s.stationKey.toLowerCase() === stationKey)) {
      toast.error('Station key already exists', {
        description: `Choose a unique key instead of "${stationKey}".`,
      })
      return
    }
    if (!draft.name.trim()) {
      toast.error('Enter a station name')
      return
    }

    const rawMac = draft.printerMac.trim()
    let normalizedMac: string | null = null
    if (rawMac) {
      normalizedMac = normalizeMacInput(rawMac)
      if (!normalizedMac) {
        toast.error('Enter a valid printer MAC address', {
          description: 'Example: 00:11:62:AA:BB:CC (12 hex characters). Leave empty to auto-detect.',
        })
        return
      }
    }

    const targetRestaurantId = restaurantId
    let printerMacPayload: string | undefined
    if (draft.isNew) {
      printerMacPayload = normalizedMac ?? undefined
    } else if (draft.initialPrinterMac && !normalizedMac) {
      printerMacPayload = ''
    } else if (normalizedMac && normalizedMac !== normalizeMacInput(draft.initialPrinterMac ?? '')) {
      printerMacPayload = normalizedMac
    }

    setSaving(true)
    try {
      const result = await upsertCloudPrntStation(stationKey, {
        stationKey,
        restaurantId: targetRestaurantId,
        name: draft.name.trim(),
        stationRole: draft.stationRole,
        autoPrintEnabled: draft.autoPrintEnabled,
        paperWidthMm: draft.paperWidthMm,
        cutPaper: draft.cutPaper,
        beepOnPrint: draft.beepOnPrint,
        openCashDrawer: draft.openCashDrawer,
        ...(printerMacPayload !== undefined ? { printerMac: printerMacPayload } : {}),
        lockMac: draft.lockMac,
        routingCategoryIds: draft.routingCategoryIds,
        createOnly: draft.isNew,
      })

      if (prevRestaurantIdRef.current !== targetRestaurantId) return

      if (!defaultStationKey && onDefaultStationKeyChange) {
        onDefaultStationKeyChange(result.station.stationKey)
      }

      if (result.serverUrl && result.endpointPath) {
        setUseBrowserOrigin(false)
        setIssuedUrl({
          stationKey: result.station.stationKey,
          stationName: result.station.name,
          serverUrl: result.serverUrl,
          endpointPath: result.endpointPath,
          reason: 'created',
          timestamp: new Date().toISOString(),
        })
        toast.success('Star CloudPRNT station created', {
          description: 'Copy the one-time Server URL below into your printer’s Web Config.',
        })
      } else {
        toast.success('Star CloudPRNT station updated', { description: result.station.name })
      }

      setDraft(null)
      await loadOverview(true)
      onJobsChanged?.()
    } catch (err) {
      if (prevRestaurantIdRef.current !== targetRestaurantId) return
      toast.error('Could not save Star CloudPRNT station', {
        description: formatCloudPrntError(err, 'Request failed.'),
      })
    } finally {
      setSaving(false)
    }
  }

  const handleRotateToken = async () => {
    if (!stationToRotate || !restaurantId) return
    const targetRestaurantId = restaurantId
    setActionBusy(true)
    try {
      const result = await rotateCloudPrntToken(stationToRotate.stationKey, targetRestaurantId)
      if (prevRestaurantIdRef.current !== targetRestaurantId) return
      setUseBrowserOrigin(false)
      setIssuedUrl({
        stationKey: result.station.stationKey,
        stationName: result.station.name,
        serverUrl: result.serverUrl,
        endpointPath: result.endpointPath,
        reason: 'rotated',
        timestamp: result.rotatedAt,
      })
      toast.success('Server URL rotated', {
        description: `Update ${result.station.name}’s Web Config with the new URL — the old URL is disabled immediately.`,
      })
      setStationToRotate(null)
      await loadOverview(true)
    } catch (err) {
      if (prevRestaurantIdRef.current !== targetRestaurantId) return
      toast.error('Could not rotate Server URL', {
        description: formatCloudPrntError(err, 'Request failed.'),
      })
    } finally {
      setActionBusy(false)
    }
  }

  const handleDeleteStation = async () => {
    if (!stationToDelete || !restaurantId) return
    const targetRestaurantId = restaurantId
    const deletedStation = stationToDelete
    setActionBusy(true)
    try {
      await deleteCloudPrntStation(deletedStation.stationKey, targetRestaurantId)
      if (prevRestaurantIdRef.current !== targetRestaurantId) return
      toast.success('Star CloudPRNT station removed', { description: deletedStation.name })
      if (defaultStationKey === deletedStation.stationKey && onDefaultStationKeyChange) {
        onDefaultStationKeyChange('')
      }
      if (issuedUrl?.stationKey === deletedStation.stationKey) setIssuedUrl(null)
      setStationToDelete(null)
      await loadOverview(true)
    } catch (err) {
      if (prevRestaurantIdRef.current !== targetRestaurantId) return
      toast.error('Could not remove station', {
        description: formatCloudPrntError(err, 'Request failed.'),
      })
    } finally {
      setActionBusy(false)
    }
  }

  const handleSendTest = async (station: PrintStation) => {
    if (!restaurantId) return
    const targetRestaurantId = restaurantId
    setTestingStationKey(station.stationKey)
    try {
      await sendCloudPrntTestTicket(station.stationKey, targetRestaurantId)
      if (prevRestaurantIdRef.current !== targetRestaurantId) return
      toast.success('CloudPRNT test ticket queued', {
        description: `${station.name} will pull the Chinese + English PNG test ticket on its next poll.`,
      })
      await loadOverview(true)
    } catch (err) {
      if (prevRestaurantIdRef.current !== targetRestaurantId) return
      toast.error('Could not queue test ticket', {
        description: formatCloudPrntError(err, 'Request failed.'),
      })
    } finally {
      if (prevRestaurantIdRef.current === targetRestaurantId) setTestingStationKey(null)
    }
  }

  const toggleCategory = (categoryId: string) => {
    setDraft((current) => {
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

  if (!restaurantId) {
    return (
      <section className="staff-printer-route-card">
        <header>
          <strong>Star CloudPRNT</strong>
        </header>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Select a restaurant above to configure Star CloudPRNT printers (mC-Print3 / TSP143III / TSP100IV).
        </p>
      </section>
    )
  }

  return (
    <section className="staff-printer-route-card print-bridge-panel" aria-label="Star CloudPRNT configuration">
      <div className="print-bridge-hero cloudprnt-hero">
        <div className="print-bridge-hero-copy">
          <div className="flex flex-wrap items-center gap-2">
            <strong>DineFlow Star CloudPRNT</strong>
            <Badge
              variant="outline"
              className={cn(
                'print-bridge-status-badge cloudprnt-badge',
                summary.online > 0 ? 'is-online' : 'is-offline',
              )}
            >
              <span
                className={cn('print-bridge-dot', summary.online > 0 ? 'is-online' : 'is-offline')}
                aria-hidden="true"
              />
              {summary.online > 0 ? `${summary.online} online` : 'No printer online'}
            </Badge>
            {summary.attention > 0 ? (
              <Badge variant="outline" className="cloudprnt-badge is-error">
                <AlertTriangle size={12} aria-hidden="true" />
                {summary.attention} {summary.attention === 1 ? 'alert' : 'alerts'}
              </Badge>
            ) : null}
          </div>
          <p>
            <Cloud aria-hidden="true" />
            Zero bridge box, zero laptop. Plug Ethernet/Wi-Fi into a Star mC-Print3 or TSP143III, paste the private
            CloudPRNT URL once, and DineFlow serves crisp Chinese + English raster PNG tickets directly.
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh Star CloudPRNT status"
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

      {issuedUrl ? (
        <div className="print-bridge-code-card cloudprnt-url-card">
          <span className="sr-only" role="status" aria-live="polite">
            {issuedUrl.reason === 'rotated'
              ? `New CloudPRNT Server URL generated for ${issuedUrl.stationName} and ready to copy.`
              : `One-time CloudPRNT Server URL generated for ${issuedUrl.stationName} and ready to copy.`}
          </span>
          <div className="print-bridge-code-top">
            <div className="min-w-0">
              <span className="print-bridge-code-label">
                <KeyRound size={12} aria-hidden="true" className="mr-1 inline-block" />
                {issuedUrl.reason === 'rotated' ? 'New CloudPRNT Server URL' : 'One-time CloudPRNT Server URL'} ·{' '}
                {issuedUrl.stationName}
              </span>
              <span className="print-bridge-code-expiry">
                Shown once — DineFlow only stores a SHA-256 hash. Paste this URL into the printer’s Star Web Config.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button type="button" variant="secondary" size="sm" onClick={() => void copyServerUrl()}>
                {copiedUrl ? <Check size={14} /> : <Copy size={14} />}
                {copiedUrl ? 'Copied' : 'Copy URL'}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setIssuedUrl(null)}>
                Dismiss
              </Button>
            </div>
          </div>

          <div className="print-bridge-command">
            <code>{displayedServerUrl}</code>
          </div>

          {originsDiffer ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                {useBrowserOrigin
                  ? 'Showing current browser origin (proxied URL).'
                  : 'Showing API server origin.'}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-auto px-2 py-1 text-xs"
                onClick={() => setUseBrowserOrigin((current) => !current)}
              >
                Switch to {useBrowserOrigin ? 'API origin' : 'browser origin'}
              </Button>
            </div>
          ) : null}

          {isLoopbackUrl ? (
            <p className="text-xs text-amber-800">
              Localhost note: a physical Star printer cannot reach <code>localhost</code>. Replace the host with your
              HTTPS domain or reachable LAN IP before saving on the printer.
            </p>
          ) : isInsecureHttpUrl ? (
            <p className="text-xs text-amber-800">
              Security note: this URL uses plain <code>http://</code>. Production Star CloudPRNT printers require an{' '}
              <strong>https://</strong> URL with a valid TLS certificate so the secret token stays encrypted in transit.
            </p>
          ) : null}
        </div>
      ) : null}

      <StarCloudPrntSetupGuide defaultOpen={stations.length === 0} />

      <div className="print-bridge-section">
        <div className="print-bridge-section-head">
          <div>
            <h3><Printer size={15} aria-hidden="true" /> Star CloudPRNT stations</h3>
            <p>
              Each station gets its own secret URL, independent split-ticket deduplication, and media negotiation (
              {supportedMediaTypes.join(' / ')}).
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={!overviewReady}
            title={!overviewReady ? 'Wait for CloudPRNT station list to load before adding a station' : undefined}
            onClick={() => {
              setStationKeyTouched(false)
              setDraft(emptyDraft(stations, paperWidthMm))
            }}
          >
            <Plus size={14} />
            Add CloudPRNT printer
          </Button>
        </div>

        {stations.length === 0 ? (
          <div className="print-bridge-empty">
            No Star CloudPRNT printers configured yet. Add a station above to generate its private Server URL.
          </div>
        ) : (
          <div className="print-bridge-list">
            {stations.map((station) => {
              const health = resolveStationHealth(station)
              const badge = statusBadgeProps(station, health)
              const issues = describeHardwareIssues(station, health)
              const roleLabel = roleLabels[station.stationRole ?? 'kitchen'] ?? station.stationRole ?? 'Kitchen'
              const categoryCount = station.routingCategoryIds?.length ?? 0
              const isDefault = defaultStationKey === station.stationKey
              const testBusy = testingStationKey === station.stationKey
                || station.lastTestStatus === 'Pending'
                || station.lastTestStatus === 'Claimed'
                || station.lastTestStatus === 'Sending'
              const hardwareLabel = [station.cloudPrntModel, station.cloudPrntFirmwareVersion]
                .filter(Boolean)
                .join(' · ')

              return (
                <div key={station.id} className={cn('print-bridge-item cloudprnt-station-item', health === 'error' && 'is-error')}>
                  <div className="print-bridge-item-main">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong>{station.name}</strong>
                      <Badge variant="outline" className={cn('print-bridge-status-badge', badge.className)}>
                        <span className={cn('print-bridge-dot', badge.dotClass)} aria-hidden="true" />
                        {badge.label}
                      </Badge>
                      <Badge variant="outline">{roleLabel}</Badge>
                      <Badge variant={station.autoPrintEnabled ? 'secondary' : 'outline'}>
                        {station.autoPrintEnabled ? 'Auto-print on' : 'Manual only'}
                      </Badge>
                      {station.cloudPrntLockMac && station.cloudPrntPrinterMac ? (
                        <Badge variant="outline" className="gap-1">
                          <Lock size={11} aria-hidden="true" />
                          MAC locked
                        </Badge>
                      ) : null}
                      {isDefault ? <Badge variant="secondary">Manual default</Badge> : null}
                    </div>

                    <p className="print-bridge-item-meta">
                      <code>{station.cloudPrntEndpointHint || `/api/printing/star-cloudprnt/${station.cloudPrntTokenPrefix ?? '••••••••'}••••`}</code>
                      {' · '}
                      {station.paperWidthMm ?? 80} mm
                      {' · '}
                      {categoryCount > 0 ? `${categoryCount} routed ${categoryCount === 1 ? 'category' : 'categories'}` : 'All items'}
                    </p>

                    <p className="print-bridge-item-meta">
                      {station.cloudPrntOnline ? (
                        <Cloud size={12} aria-hidden="true" className="mr-1 inline-block text-emerald-600" />
                      ) : (
                        <CloudOff size={12} aria-hidden="true" className="mr-1 inline-block text-muted-foreground" />
                      )}
                      Last poll: {formatRelativeTime(station.cloudPrntLastPollAt)}
                      {station.cloudPrntPrinterMac ? ` · MAC ${station.cloudPrntPrinterMac}` : ' · MAC pending first poll'}
                      {hardwareLabel ? ` · ${hardwareLabel}` : ''}
                      {station.cloudPrntPollIntervalSeconds ? ` · poll ${station.cloudPrntPollIntervalSeconds}s` : ''}
                      {station.cloudPrntMediaTypes?.length ? ` · ${station.cloudPrntMediaTypes.join(', ')}` : ''}
                    </p>

                    {issues ? (
                      <div
                        className={cn('cloudprnt-hardware-alert', issues.severity === 'error' ? 'is-error' : 'is-warning')}
                        role="alert"
                      >
                        <AlertTriangle size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
                        <div>
                          {issues.messages.map((msg, idx) => (
                            <p key={idx}>{msg}</p>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {station.lastTestStatus ? (
                      <p className={cn(
                        'text-xs',
                        station.lastTestStatus === 'Completed'
                          ? 'text-emerald-700'
                          : (station.lastTestStatus === 'Pending' || station.lastTestStatus === 'Claimed' || station.lastTestStatus === 'Sending')
                            ? 'text-muted-foreground'
                            : 'text-destructive',
                      )}>
                        Last test: {station.lastTestStatus === 'UnknownNeedsManualCheck' ? 'Needs manual check' : station.lastTestStatus}
                        {station.lastTestAt ? ` · ${formatRelativeTime(station.lastTestAt)}` : ''}
                        {station.lastTestError ? ` · ${station.lastTestError}` : ''}
                      </p>
                    ) : null}
                  </div>

                  <div className="print-bridge-station-actions">
                    {onDefaultStationKeyChange && !isDefault ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Set ${station.name} as default`}
                        onClick={() => onDefaultStationKeyChange(station.stationKey)}
                      >
                        Set default
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Send test ticket to ${station.name}`}
                      disabled={testBusy}
                      onClick={() => void handleSendTest(station)}
                    >
                      {testBusy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                      Test
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Rotate URL for ${station.name}`}
                      title="Generate a new secret URL and revoke the previous one"
                      onClick={() => setStationToRotate(station)}
                    >
                      <RotateCw size={14} />
                      Rotate URL
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Edit ${station.name}`}
                      onClick={() => {
                        setStationKeyTouched(true)
                        setDraft(stationToDraft(station))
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
      <Dialog open={Boolean(draft)} onOpenChange={(open) => { if (!open) setDraft(null) }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{draft?.isNew ? 'Add Star CloudPRNT printer' : 'Edit Star CloudPRNT printer'}</DialogTitle>
            <DialogDescription>
              {draft?.isNew
                ? 'Creating this station issues a private Server URL once. Paste it into the printer’s Web Config.'
                : 'Updating settings preserves your existing CloudPRNT Server URL token.'}
            </DialogDescription>
          </DialogHeader>
          {draft ? (
            <div className="grid gap-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="staff-printer-field">
                  <span>Station name</span>
                  <Input
                    value={draft.name}
                    placeholder="Kitchen mC-Print3"
                    onChange={(event) => {
                      const name = event.target.value
                      setDraft((current) => {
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
                    value={draft.stationKey}
                    disabled={!draft.isNew}
                    placeholder="kitchen-star"
                    onChange={(event) => {
                      setStationKeyTouched(true)
                      setDraft((current) => current ? { ...current, stationKey: event.target.value } : current)
                    }}
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="staff-printer-field">
                  <span>Role</span>
                  <Select
                    value={draft.stationRole}
                    onValueChange={(value) => setDraft((current) => current ? { ...current, stationRole: value } : current)}
                  >
                    <SelectTrigger aria-label="CloudPRNT station role">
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
                    value={String(draft.paperWidthMm)}
                    onValueChange={(value) => setDraft((current) => current ? {
                      ...current,
                      paperWidthMm: value === '58' ? 58 : 80,
                    } : current)}
                  >
                    <SelectTrigger aria-label="CloudPRNT paper width">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value="80">80 mm (576 dots)</SelectItem>
                      <SelectItem value="58">58 mm (384 dots)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid gap-2 rounded-lg border border-border bg-background/60 p-3">
                <label className="staff-printer-field">
                  <span className="flex items-center gap-1.5">
                    <ShieldCheck size={14} aria-hidden="true" />
                    Printer MAC address (optional)
                  </span>
                  <Input
                    value={draft.printerMac}
                    placeholder="Auto-detected on first poll (e.g. 00:11:62:AA:BB:CC)"
                    onChange={(event) => setDraft((current) => current ? { ...current, printerMac: event.target.value } : current)}
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-3 text-xs font-medium">
                  <span>Lock this URL to the bound MAC address</span>
                  <Switch
                    checked={draft.lockMac}
                    onCheckedChange={(checked) => setDraft((current) => current ? { ...current, lockMac: checked } : current)}
                  />
                </label>
                <p className="text-[0.72rem] text-muted-foreground">
                  When locked, requests carrying a different <code>printerMAC</code> are rejected with HTTP 403.
                </p>
              </div>

              <div className="print-bridge-switches">
                <label>
                  <span>Auto-print new orders</span>
                  <Switch
                    checked={draft.autoPrintEnabled}
                    onCheckedChange={(checked) => setDraft((current) => current ? { ...current, autoPrintEnabled: checked } : current)}
                  />
                </label>
                <label>
                  <span>Cut paper after ticket</span>
                  <Switch
                    checked={draft.cutPaper}
                    onCheckedChange={(checked) => setDraft((current) => current ? { ...current, cutPaper: checked } : current)}
                  />
                </label>
                <label>
                  <span>Beep buzzer on print</span>
                  <Switch
                    checked={draft.beepOnPrint}
                    onCheckedChange={(checked) => setDraft((current) => current ? { ...current, beepOnPrint: checked } : current)}
                  />
                </label>
                <label>
                  <span>Pulse cash drawer</span>
                  <Switch
                    checked={draft.openCashDrawer}
                    onCheckedChange={(checked) => setDraft((current) => current ? { ...current, openCashDrawer: checked } : current)}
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
                      const active = draft.routingCategoryIds.includes(category.id)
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
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDraft(null)}>Cancel</Button>
            <Button type="button" disabled={saving} onClick={() => void handleSaveStation()}>
              {saving ? <Loader2 size={14} className="animate-spin" /> : null}
              {draft?.isNew ? 'Create & generate URL' : 'Save station'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rotate URL confirm */}
      <AlertDialog open={Boolean(stationToRotate)} onOpenChange={(open) => { if (!open) setStationToRotate(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rotate URL for {stationToRotate?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The previous CloudPRNT Server URL will stop working immediately. You must paste the newly generated URL
              into the Star printer’s Web Config and restart it to resume printing.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={actionBusy} onClick={() => void handleRotateToken()}>
              {actionBusy ? <Loader2 size={14} className="animate-spin" /> : null}
              Rotate URL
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
              Past print jobs stay in history, and this station’s CloudPRNT Server URL is revoked immediately. Remove
              or resolve any open print jobs first.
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
