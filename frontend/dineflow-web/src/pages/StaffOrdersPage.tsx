import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle, AlertTriangle, Banknote, Bluetooth, Cable, CheckCircle2, ChefHat, ChevronDown, ChevronLeft, ChevronRight,
  CircleHelp, Cloud, Copy, Download, Eye, ListChecks, Printer, RefreshCw, ReceiptText, RotateCcw,
  Scissors, Server, TabletSmartphone, Volume2, Monitor, Check, ShieldCheck, ShieldOff, Usb,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  getRestaurants,
  recordCounterPayment,
  transitionAdminOrder,
  ApiError,
  type AdminOrder,
  type Restaurant,
} from '@/api/auth'
import type { PrintJob, PrintJobList, PrintJobResolutionAction } from '@/api/printing'
import { useAuth } from '@/auth/AuthContext'
import { OrderTransitionReasonField } from '@/components/orders/OrderTransitionReasonField'
import { RefundRequestReviewDialog } from '@/components/orders/RefundRequestReviewDialog'
import { useRefundRequestReview } from '@/components/orders/useRefundRequestReview'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { getBackgroundBrowserGuidance } from '@/lib/backgroundBrowser'
import { publishOperationalSuccess } from '@/lib/operationalNotifications'
import { downloadPrinterDiagnostics, recordPrinterDiagnostic } from '@/lib/printerDiagnostics'
import {
  lastPrinterConnectionCheck,
  loadPrinterConnectionChecks,
  printerRouteKey,
  recordPrinterConnectionCheck,
  type PrinterCheckOutcome,
  type PrinterTransport,
} from '@/lib/printerConnectionChecks'
import ticketRail from '@/assets/service-rail.svg'
import chefHat from '@/assets/service-chef.svg'
import { ServicePaper } from '@/components/service/ServicePaper'
import { ServiceGrid } from '@/components/service/ServiceGrid'
import { StaffControls, KitchenColumn } from '@/components/service/StaffControls'
import { StaffTicket, type StaffAction } from '@/components/service/StaffTicket'
import { queueLabels, stages, useStaffFilters, useStaffOrders } from '@/components/service/useStaffOrders'
import { transitionLabels } from '@/lib/adminOrderManagement'
import { formatMoney } from '@/lib/formatMoney'
import '@/styles/staff-orders.css'
import { useRestaurantPrinting } from '@/printing/RestaurantPrintingContext'
import {
  canManageQzTrustCertificate,
  checkQzPrinterHealth,
  createKitchenTicket,
  clearQzPrinterQueue,
  defaultThermalPrinterSettings,
  detectWebUsbPrinter,
  downloadQzTrustCertificate,
  getQzHostNetwork,
  getQzRuntimeInfo,
  getQzTrayDefaultPrinter,
  hasQzTrayConnectedBefore,
  installQzTrustCertificate,
  isQzTrayConnected,
  formatQzPrinterConnectionLabel,
  listQzSerialPorts,
  listQzTrayPrinterDescriptors,
  probeQzNetworkPrinter,
  removeQzTrustCertificate,
  selectWebSerialPort,
  selectWebBluetoothPrinter,
  probeQzTrayStatus,
  QZ_TRAY_DOWNLOAD_URL,
  QzTrayError,
  subscribeQzTrayConnectionStatus,
  testQzSerialConnection,
  testWebSerialConnection,
  testWebUsbConnection,
  type QzTargetType,
  type QzPrintEncoding,
  type QzTrayConnectionStatus,
  type QzTrayPrinterDescriptor,
  type ThermalPrinterMode,
  type ThermalPrinterSettings,
} from '@/lib/thermalPrinter'
import { ClearPrintQueue, PaperChoice, TicketPreview } from '@/components/printing/PrinterSetup'
import { PrintBridgePanel } from '@/components/printing/PrintBridgePanel'
import { StarCloudPrntPanel } from '@/components/printing/StarCloudPrntPanel'
import { PrintJobPreviewDialog } from '@/components/printing/PrintJobPreviewDialog'
import { isCapacitorAndroid } from '@/lib/apiOrigin'

const AndroidDirectPanel = lazy(() =>
  import('@/components/printing/AndroidDirectPanel').then((module) => ({
    default: module.AndroidDirectPanel,
  })),
)
import '../styles/printer.css'
import { PrinterReadinessPanel } from '@/components/printing/PrinterReadinessPanel'
import type { PrinterReadiness } from '@/lib/thermalPrinter'
import { formatServiceCode } from '@/lib/serviceCode'
import { cn } from '@/lib/utils'
import { canSettleAtCounter } from '@/lib/orderStats'

type PrintTicketRequest = {
  order: AdminOrder
  requestedAt: number
}
type ConnectionTestStatus = 'untested' | 'testing' | 'succeeded' | 'failed'

const printerModeLabels: Record<ThermalPrinterMode, string> = {
  browser: 'Browser',
  'android-direct': 'Android Direct',
  'star-cloudprnt': 'Star CloudPRNT',
  'print-bridge': 'Print Bridge',
  'qz-tray': 'QZ Tray',
  'web-serial': 'Web Serial',
  'web-usb': 'WebUSB',
  'web-bluetooth': 'Web Bluetooth',
}

type Decision = { order: AdminOrder; action: StaffAction }
const reasonRequired = new Set<StaffAction>(['Reject', 'Cancel', 'Reopen'])

export function StaffOrdersPage() {
  const { user } = useAuth()
  const platform = user?.roles.includes('PlatformOwner') ?? false
  const printing = useRestaurantPrinting()
  const { settings, printJobs, orderEventRevision, activeRestaurantId, setSettingsOpen } = printing
  const filters = useStaffFilters(platform, activeRestaurantId)
  const { query, kitchen, lane, queue, restaurant, change } = filters
  const { result, lanes, loading, error, refreshing, readOnly, load, commit } = useStaffOrders(filters, orderEventRevision)
  const [restaurants, setRestaurants] = useState<Restaurant[]>([])
  const [venueError, setVenueError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [printTicket, setPrintTicket] = useState<PrintTicketRequest | null>(null)
  const [decision, setDecision] = useState<Decision>()
  const [reason, setReason] = useState('')
  const [updating, setUpdating] = useState<Set<string>>(new Set())
  const opener = useRef<HTMLElement | null>(null)
  const results = useRef<HTMLDivElement>(null)
  const refund = useRefundRequestReview(() => commit())
  const assigned = restaurants.find((item) => item.id === activeRestaurantId)
  const selected = restaurants.find((item) => item.id === restaurant)
  const mismatched = platform && activeRestaurantId && restaurant !== 'all' && activeRestaurantId !== restaurant
  const unknownJobs = printJobs.unknownNeedsManualCheckCount ?? 0
  const failedJobs = printJobs.failedCount + printJobs.deadLetterCount + unknownJobs
  const orders = result?.page.items ?? []
  const activeStage = lane ?? stages.find((stage) => lanes[stage].length) ?? 'new'
  const pending = decision && updating.has(decision.order.id)
  const settle = decision?.action === 'Settle'

  useEffect(() => {
    if (!platform) return
    let active = true
    getRestaurants().then((data) => {
      if (active) setRestaurants(data)
    }).catch(() => {
      if (active) setVenueError(true)
    })
    return () => { active = false }
  }, [platform, attempt])

  const print = useCallback(async (order: AdminOrder) => {
    if (await printing.printOrder(order) === 'browser') setPrintTicket({ order, requestedAt: Date.now() })
  }, [printing])

  const restore = (event: Event) => {
    event.preventDefault()
    const trigger = opener.current
    const target = trigger?.isConnected && !trigger.matches(':disabled') ? trigger : results.current
    target?.focus({ preventScroll: true })
  }

  const submit = async ({ order, action }: Decision, explanation?: string) => {
    if (updating.has(order.id) || readOnly) return
    setUpdating((old) => new Set(old).add(order.id))
    try {
      const updated = action === 'Settle'
        ? await recordCounterPayment(order.id)
        : await transitionAdminOrder(order.id, action, explanation, order.status)
      if (action === 'Settle' || reasonRequired.has(action)) setDecision(undefined)
      if (action === 'Settle') {
        toast.success('Counter payment recorded', { description: order.orderNumber })
      } else if (updated.refundOutcome) {
        const notify = updated.refundOutcome.failed ? toast.error : toast.info
        notify(`${order.orderNumber} is now ${updated.status}`, { description: updated.refundOutcome.message })
      } else {
        toast.success(`${order.orderNumber} · ${transitionLabels[action]}`, { description: `Order is now ${updated.status}.` })
        if (action === 'Accept') publishOperationalSuccess(
          `${formatServiceCode(updated)} accepted`, 'The order was accepted successfully and is ready for kitchen processing.',
        )
      }
      await commit(updated)
    } catch (failure) {
      const conflict = failure instanceof ApiError && failure.status === 409
      if (conflict) {
        setDecision((open) => open?.order.id === order.id ? undefined : open)
        await commit()
      }
      toast.error(action === 'Settle' ? 'Counter payment could not be recorded' : 'Order could not be processed', {
        description: conflict ? `${failure.message} Check the latest order status.`
          : failure instanceof Error ? failure.message : 'The request failed.',
      })
    } finally {
      setUpdating((old) => {
        const next = new Set(old)
        next.delete(order.id)
        return next
      })
    }
  }

  function act(order: AdminOrder, action: StaffAction, trigger: HTMLButtonElement) {
    if (action === 'Settle' || reasonRequired.has(action)) {
      opener.current = trigger
      setDecision({ order, action })
      setReason('')
    } else {
      void submit({ order, action })
    }
  }
  const ticket = (order: AdminOrder) => (
    <StaffTicket
      key={order.id} order={order} kitchen={kitchen} now={result?.updated ?? new Date()}
      busy={updating.has(order.id)} readOnly={readOnly} showRestaurant={platform && restaurant === 'all'}
      printer={printerModeLabels[settings.mode]} printing={printing.printingOrderId === order.id}
      onPrint={() => void print(order)} onTransition={(action, trigger) => act(order, action, trigger)}
      onSettle={canSettleAtCounter(order) ? (trigger) => act(order, 'Settle', trigger) : undefined}
      onReview={(trigger) => { opener.current = trigger; refund.open(order) }}
    />
  )
  function paginate(page: number) {
    change({ page })
    results.current?.focus({ preventScroll: true })
    results.current?.scrollIntoView({ block: 'start' })
  }

  const page = result?.page
  const empty = kitchen ? !stages.some((stage) => lanes[stage].length) : !orders.length
  const visible = kitchen ? result?.active ?? [] : orders
  const changed = decision && result && !visible.some((order) =>
    order.id === decision.order.id && order.status === decision.order.status &&
    (decision.action === 'Settle'
      ? canSettleAtCounter(order) && order.totalAmount === decision.order.totalAmount && order.currency === decision.order.currency
      : order.availableActions?.includes(decision.action)),
  )
  const requested = refund.order?.pendingRefundRequest
  const latest = requested && visible.find((order) => order.id === refund.order?.id)?.pendingRefundRequest
  const canReviewRefunds = platform || user?.roles.some(role => role === 'Admin' || role === 'RestaurantOwner')
  const reviewBlock = !canReviewRefunds ? 'A manager must review this refund request.'
    : readOnly ? 'Refresh the queue before deciding this request.'
    : requested && (latest?.id !== requested.id || latest.requestedAmountCents !== requested.requestedAmountCents ||
      latest.fullRefundWouldCancelOrder !== requested.fullRefundWouldCancelOrder)
      ? 'The request has changed. Close this window and check the latest order.'
      : undefined
  return (
    <main className="content-grid staff-orders-page service-page">
      <header className="workspace-heading service-heading">
        <h1><img alt="" src={chefHat} />Staff orders</h1>
        {platform && (
          <Select value={restaurant} onValueChange={(restaurant) => change({ restaurant })}>
            <SelectTrigger aria-label="Filter staff orders by restaurant">
              <SelectValue placeholder="Select restaurant" />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="all">All restaurants</SelectItem>
              {restaurants.map((venue) => <SelectItem key={venue.id} value={venue.id}>{venue.name}</SelectItem>)}
              {restaurant !== 'all' && !selected && <SelectItem value={restaurant}>Selected restaurant</SelectItem>}
            </SelectContent>
          </Select>
        )}
        <div className="service-heading-tools">
          {result && (
            <time dateTime={result.updated.toISOString()}>
              Updated {result.updated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </time>
          )}
          <Button variant="secondary" aria-label="Refresh" disabled={refreshing} onClick={() => void load(true)}>
            <RefreshCw className={refreshing ? 'animate-spin' : undefined} /><span>Refresh</span>
          </Button>
        </div>
      </header>
      {venueError && (
        <div className="service-notice" role="alert">
          <AlertCircle /><span>Could not load the restaurant filter.</span>
          <Button variant="outline" onClick={() => { setVenueError(false); setAttempt(attempt + 1) }}>Retry restaurants</Button>
        </div>
      )}
      {platform && (!activeRestaurantId || mismatched) && (
        <div className="service-notice">
          <Printer />
          <span>{mismatched
            ? `You are viewing ${selected?.name ?? 'another restaurant'}. This print station still prints for ${assigned?.name ?? 'the restaurant it is assigned to'}.`
            : 'Automatic printing is paused because this print station is not assigned to a restaurant.'}</span>
          <Button variant="outline" onClick={() => setSettingsOpen(true)}>
            {mismatched ? 'Change print restaurant' : 'Choose print restaurant'}
          </Button>
        </div>
      )}
      {failedJobs > 0 && (
        <div className="service-notice" role="alert">
          <AlertCircle />
          <span>
            {unknownJobs > 0
              ? `${failedJobs} print ${failedJobs === 1 ? 'job needs' : 'jobs need'} attention (${unknownJobs} awaiting manual check before reprinting).`
              : `${failedJobs} print ${failedJobs === 1 ? 'job needs' : 'jobs need'} attention.`}
          </span>
          <Button variant="outline" onClick={printing.openPrintTasks}>Open print tasks</Button>
        </div>
      )}
      {printing.printStationLeaseHeld && (
        <div className="service-notice">
          <Printer /><span>Another tab or computer currently owns this print station. This page is standing by to prevent duplicate tickets.</span>
        </div>
      )}
      <StaffControls filters={filters} counts={page?.queueCounts} stage={activeStage} lanes={lanes} />
      {error && (
        <div role="alert" className="service-notice">
          <AlertCircle /><span>{error} {result && 'Showing the last update. Refresh to resume actions.'}</span>
          <Button variant="outline" disabled={refreshing} onClick={() => void load()}>Retry</Button>
        </div>
      )}
      <div id="staff-results" ref={results} tabIndex={0} role="tabpanel"
        aria-busy={loading || filters.typing}
        aria-labelledby={kitchen ? 'staff-view-kitchen' : `staff-view-orders staff-queue-${queue}`}>
        {loading ? (
          <div role="status" className="service-loading">
            <span className="sr-only">Loading restaurant orders</span><div /><div /><div />
          </div>
        ) : empty ? !error && (
          <div className="service-empty">
            <img src={ticketRail} alt="" />
            <h2>{query ? 'No matching orders' : kitchen ? 'No active kitchen orders' : 'No orders in this queue'}</h2>
            {query ? <Button variant="secondary" onClick={() => filters.setSearch('')}>Clear search</Button>
              : !kitchen && queue !== 'active' && !!page?.queueCounts.active &&
                <Button variant="secondary" onClick={() => change({ queue: 'active' })}>Show active orders</Button>}
          </div>
        ) : kitchen ? (
          <div className="staff-kitchen-board" role="group" aria-label="Kitchen order board">
            {stages.map((stage) => (
              <KitchenColumn key={stage} stage={stage} count={lanes[stage].length} active={activeStage === stage}>
                {lanes[stage].map(ticket)}
              </KitchenColumn>
            ))}
          </div>
        ) : (
          <>
            <ServiceGrid>{orders.map(ticket)}</ServiceGrid>
            {page && page.totalPages > 1 && (
              <nav className="staff-paging" aria-label="Staff order pages">
                <Button variant="outline" disabled={readOnly || page.page === 1} onClick={() => paginate(page.page - 1)}>
                  <ChevronLeft />Previous
                </Button>
                <span>{queueLabels[queue]} · Page {page.page} of {page.totalPages}</span>
                <Button variant="outline" disabled={readOnly || page.page >= page.totalPages} onClick={() => paginate(page.page + 1)}>
                  Next<ChevronRight />
                </Button>
              </nav>
            )}
          </>
        )}
      </div>

      {printTicket && (
        <ServicePaper key={printTicket.requestedAt} paperWidth={settings.paperWidth} onFinish={() => setPrintTicket(null)}>
          <OrderPrintTicket order={printTicket.order} printedAt={new Date(printTicket.requestedAt)} />
        </ServicePaper>
      )}
      <RefundRequestReviewDialog
        blockedReason={reviewBlock} order={refund.order} submitting={refund.submitting} note={refund.note} onNoteChange={refund.setNote}
        amount={refund.amount} onAmountChange={refund.setAmount} onClose={refund.close} onCloseAutoFocus={restore}
        onDecide={(decision, note, cents) => void refund.decide(decision, note, cents)}
      />
      <Dialog open={!!decision} onOpenChange={(open) => { if (!open && !pending) setDecision(undefined) }}>
        <DialogContent className="order-decision orders-dialog" showCloseButton={!pending} onCloseAutoFocus={restore}>
          {decision && <>
            <DialogHeader>
              <DialogTitle>
                {decision.action === 'Settle'
                  ? <><Banknote aria-hidden="true" />Record counter payment</>
                  : <><ReceiptText aria-hidden="true" />{transitionLabels[decision.action]} order</>}
              </DialogTitle>
              <DialogDescription>{decision.order.orderNumber}</DialogDescription>
            </DialogHeader>
            <div className="order-decision-balance">
              <strong>{formatServiceCode(decision.order)}</strong>
              <strong>{formatMoney(decision.order.totalAmount, decision.order.currency)}</strong>
              {settle && <p>Confirm that you have received the full amount at the counter.</p>}
            </div>
            {decision.action !== 'Settle' && (
              <OrderTransitionReasonField action={decision.action} value={reason} onChange={setReason} />
            )}
            {changed && !pending && <p role="alert" className="order-decision-help">The order has changed. Close this window and check its latest status.</p>}
            {error && <p role="alert" className="order-decision-help">Refresh the queue before confirming this change.</p>}
            <DialogFooter>
              <Button variant="outline" disabled={pending} onClick={() => setDecision(undefined)}>
                {settle ? 'Cancel' : 'Keep current status'}
              </Button>
              <Button
                variant={decision.action === 'Reject' || decision.action === 'Cancel' ? 'destructive' : 'default'}
                disabled={pending || readOnly || changed || (!settle && !reason.trim())}
                onClick={() => void submit(decision, reason.trim())}
              >
                {pending ? 'Updating' : settle ? 'Confirm payment' : 'Confirm change'}
              </Button>
            </DialogFooter>
          </>}
        </DialogContent>
      </Dialog>
    </main>
  )
}

function ConnectionTestBadge({ status }: { status: ConnectionTestStatus }) {
  if (status === 'testing') {
    return (
      <Badge role="status" aria-live="polite" variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">
        <RefreshCw className="animate-spin" />
        Testing…
      </Badge>
    )
  }

  if (status === 'succeeded') {
    return (
      <Badge role="status" aria-live="polite" variant="outline" className="border-emerald-300 bg-emerald-50 text-emerald-800">
        <CheckCircle2 />
        Passed
      </Badge>
    )
  }

  if (status === 'failed') {
    return (
      <Badge role="status" aria-live="polite" variant="destructive">
        <AlertCircle />
        Failed
      </Badge>
    )
  }

  return (
    <Badge role="status" aria-live="polite" variant="secondary">
      <CircleHelp />
      Not tested
    </Badge>
  )
}

const qzSettingsProbeTimeoutMs = 10_000

async function withSettingsTimeout<T>(operation: Promise<T>, message: string): Promise<T> {
  let timeoutId: number | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_, reject) => {
        timeoutId = window.setTimeout(() => reject(new Error(message)), qzSettingsProbeTimeoutMs)
      }),
    ])
  } finally {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId)
  }
}

export function PrinterSettingsDialog({
  open,
  kitchenSettings,
  frontCounterSettings,
  printJobs,
  printJobsLoading,
  showPrintTasks,
  onPrintTasksShown,
  onOpenChange,
  onKitchenSettingsChange,
  onFrontCounterSettingsChange,
  onRefreshPrintJobs,
  onRetryPrintJob,
  onResolvePrintJob,
  onPrintTestTicket,
  printerReadiness,
  lastSuccessfulPrintAt,
  onCheckPrinterReadiness,
  showPrintRestaurantSelector = false,
  printRestaurants = [],
  activePrintRestaurantId,
  onPrintRestaurantChange,
}: {
  open: boolean
  kitchenSettings: ThermalPrinterSettings
  frontCounterSettings: ThermalPrinterSettings
  printJobs: PrintJobList
  printJobsLoading: boolean
  /** Set when someone arrived here from the attention banner, so the task list opens for them. */
  showPrintTasks: boolean
  onPrintTasksShown: () => void
  onOpenChange: (open: boolean) => void
  onKitchenSettingsChange: (updates: Partial<ThermalPrinterSettings>) => void
  onFrontCounterSettingsChange: (updates: Partial<ThermalPrinterSettings>) => void
  onRefreshPrintJobs: () => void
  onRetryPrintJob: (jobId: string) => void
  onResolvePrintJob?: (jobId: string, action: PrintJobResolutionAction, options?: { note?: string; stationKey?: string }) => void
  onPrintTestTicket: (target: 'kitchen' | 'front-counter') => void
  printerReadiness: PrinterReadiness | null
  lastSuccessfulPrintAt: number | null
  onCheckPrinterReadiness: () => Promise<unknown>
  showPrintRestaurantSelector?: boolean
  printRestaurants?: Restaurant[]
  activePrintRestaurantId?: string
  onPrintRestaurantChange?: (restaurantId: string) => void
}) {
  const [printerArea, setPrinterArea] = useState<'kitchen' | 'front-counter'>('kitchen')
  const printTasksRef = useRef<HTMLDetailsElement>(null)
  const unknownPrintJobCount = printJobs.unknownNeedsManualCheckCount ?? 0
  const failedPrintJobCount = printJobs.failedCount + printJobs.deadLetterCount + unknownPrintJobCount
  // Open by default when something has failed. A disclosure is right for a list nobody needs; it is
  // the wrong shape for the one thing an alert just sent someone to deal with.
  const [printTasksOpen, setPrintTasksOpen] = useState(failedPrintJobCount > 0)
  const [previewJob, setPreviewJob] = useState<PrintJob | null>(null)
  const [pendingResolution, setPendingResolution] = useState<{
    job: PrintJob
    action: 'Reprint' | 'Cancel'
  } | null>(null)

  // What needs answering first. Unknown delivery sits above failures because someone must check
  // the physical printer before deciding whether to reprint; failures sit above completed tickets.
  const orderedPrintJobs = useMemo(() => {
    const rank = (job: PrintJob) =>
      job.state === 'UnknownNeedsManualCheck'
        ? 0
        : job.state === 'Failed' || job.state === 'DeadLetter'
          ? 1
          : 2

    return [...printJobs.jobs].sort((first, second) => {
      const diff = rank(first) - rank(second)
      if (diff !== 0) return diff
      return second.updatedAt.localeCompare(first.updatedAt)
    })
  }, [printJobs.jobs])

  useEffect(() => {
    if (!showPrintTasks) return

    // Deferred so this is a response to the request rather than a render-time write, and so the
    // section is on screen before it is scrolled to — the dialog scrolls, and the tasks sit below
    // the fold on a laptop.
    const timer = window.setTimeout(() => {
      setPrinterArea('kitchen')
      setPrintTasksOpen(true)
      onPrintTasksShown()
      requestAnimationFrame(() => printTasksRef.current?.scrollIntoView({
        block: 'center',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      }))
    }, 0)

    return () => window.clearTimeout(timer)
  }, [onPrintTasksShown, showPrintTasks])

  const settings = printerArea === 'kitchen' ? kitchenSettings : frontCounterSettings
  const onSettingsChange = printerArea === 'kitchen'
    ? onKitchenSettingsChange
    : onFrontCounterSettingsChange
  const [qzStatus, setQzStatus] = useState<QzTrayConnectionStatus | 'checking' | 'unknown'>('unknown')
  const [qzVersion, setQzVersion] = useState<string | null>(null)
  const [qzPrinters, setQzPrinters] = useState<QzTrayPrinterDescriptor[]>([])
  const [qzSerialPorts, setQzSerialPorts] = useState<string[]>([])
  const [qzPrintersLoading, setQzPrintersLoading] = useState(false)
  const [qzHostSubnet, setQzHostSubnet] = useState<string | null>(null)
  const qzDiscoveryGenerationRef = useRef(0)
  // One transient flag and one record per route. Five pieces of state, reset by hand from a dozen
  // places, is what let a completed check disagree with the panel beside it: the status could be
  // cleared by something that had not changed the printer at all.
  const [testingTransport, setTestingTransport] = useState<PrinterTransport | null>(null)
  const [connectionChecks, setConnectionChecks] = useState(loadPrinterConnectionChecks)

  const connectionTestStatus = useCallback(
    (transport: PrinterTransport): ConnectionTestStatus =>
      testingTransport === transport
        ? 'testing'
        : lastPrinterConnectionCheck(
            connectionChecks,
            printerRouteKey(printerArea, settings, transport),
          )?.outcome ?? 'untested',
    [connectionChecks, printerArea, settings, testingTransport],
  )

  const settleConnectionTest = useCallback(
    (transport: PrinterTransport, outcome: PrinterCheckOutcome) => {
      setTestingTransport((current) => (current === transport ? null : current))
      setConnectionChecks(
        recordPrinterConnectionCheck(printerRouteKey(printerArea, settings, transport), outcome),
      )
    },
    [printerArea, settings],
  )

  const qzPrinterTestStatus = connectionTestStatus('qz-printer')
  const qzNetworkTestStatus = connectionTestStatus('qz-network')
  const qzSerialTestStatus = connectionTestStatus('qz-serial')
  const webSerialTestStatus = connectionTestStatus('web-serial')
  const webUsbTestStatus = connectionTestStatus('web-usb')
  const netTesting = qzNetworkTestStatus === 'testing'
  const qzSerialTesting = qzSerialTestStatus === 'testing'
  const serialTesting = webSerialTestStatus === 'testing'
  const usbTesting = webUsbTestStatus === 'testing'
  const qzPrinterOptions = useMemo(() => {
    const selectedName = settings.qzPrinterName.trim()
    if (!selectedName || qzPrinters.some((printer) => printer.name === selectedName)) {
      return qzPrinters
    }

    return [
      {
        name: selectedName,
        driverName: null,
        portName: null,
        connectionKind: null,
        connectionLabel: null,
        isVirtual: false,
        isDefault: false,
        sharedPortQueueCount: 1,
      } satisfies QzTrayPrinterDescriptor,
      ...qzPrinters,
    ]
  }, [qzPrinters, settings.qzPrinterName])
  const selectedQzPrinter = qzPrinterOptions.find((printer) => printer.name === settings.qzPrinterName) ?? null
  const backgroundBrowser = useMemo(
    () => getBackgroundBrowserGuidance(window.navigator.userAgent),
    [],
  )

  const showBackgroundBrowserGuidance = useCallback(async () => {
    const origin = window.location.origin

    if (!backgroundBrowser.supportsSiteException || !backgroundBrowser.settingsPath) {
      const description = backgroundBrowser.kind === 'firefox'
        ? 'Firefox may unload inactive tabs when memory is low. Use about:unloads to inspect unloaded tabs; for an unattended printing station, Edge or Chrome with a site exception is the safer setup.'
        : 'For unattended printing, use a dedicated Edge or Chrome window and add this site to “Always keep these sites active”.'

      recordPrinterDiagnostic('background_browser_guidance_used', {
        browser: backgroundBrowser.kind,
        action: 'advice',
      })
      toast.info(`${backgroundBrowser.browserLabel} background printing`, { description })
      return
    }

    let copied: boolean
    try {
      await window.navigator.clipboard.writeText(origin)
      copied = true
    } catch {
      const textArea = document.createElement('textarea')
      textArea.value = origin
      textArea.setAttribute('readonly', '')
      textArea.style.position = 'fixed'
      textArea.style.opacity = '0'
      document.body.appendChild(textArea)
      textArea.select()
      copied = document.execCommand('copy')
      textArea.remove()
    }

    recordPrinterDiagnostic('background_browser_guidance_used', {
      browser: backgroundBrowser.kind,
      action: 'copy_site',
      copied,
    })

    if (copied) {
      toast.success('Printing site copied', {
        description: `Open ${backgroundBrowser.settingsPath}, choose Add, then paste ${origin}.`,
      })
    } else {
      toast.error('Could not copy the site address', {
        description: `Copy ${origin}, then add it under ${backgroundBrowser.settingsPath}.`,
      })
    }
  }, [backgroundBrowser])

  // Verify a network printer answers on IP:port before saving — a raw socket
  // probe through QZ, no need to print a real ticket to find out.
  const testNetworkPrinter = useCallback(async () => {
    const host = settings.qzNetworkHost.trim()
    if (!host) {
      toast.error('Enter the printer IP first')
      return
    }
    setTestingTransport('qz-network')
    try {
      const port = settings.qzNetworkPort || defaultThermalPrinterSettings.qzNetworkPort
      const reachable = await probeQzNetworkPrinter(host, port)
      if (reachable) {
        settleConnectionTest('qz-network', 'succeeded')
        toast.success('Printer reachable', { description: `${host}:${port} accepted a connection.` })
      } else {
        settleConnectionTest('qz-network', 'failed')
        toast.error('No response', {
          description: `${host}:${port} did not answer. Check the IP, that the printer is on the network, and that RAW/9100 is enabled.`,
        })
      }
    } catch (error) {
      settleConnectionTest('qz-network', 'failed')
      toast.error('Could not test the printer', {
        description: error instanceof Error ? error.message : 'The connection test failed.',
      })
    }
  }, [settleConnectionTest, settings.qzNetworkHost, settings.qzNetworkPort])

  // Track the latest printer name without making the discovery callback depend on
  // it (which would refetch the printer list on every keystroke).
  const qzPrinterNameRef = useRef(settings.qzPrinterName)
  useEffect(() => {
    qzPrinterNameRef.current = settings.qzPrinterName
  }, [settings.qzPrinterName])

  // Discover the printers QZ Tray can see and preselect the OS default when the
  // user has not chosen one yet. Safe to call only when connected (or from an
  // explicit user action, since connecting may show the QZ allow-prompt).
  const loadQzPrinters = useCallback(async () => {
    const generation = ++qzDiscoveryGenerationRef.current
    setQzPrintersLoading(true)
    setQzStatus('checking')
    try {
      const [printers, serialPorts, hostNetwork] = await withSettingsTimeout(
        Promise.all([
          listQzTrayPrinterDescriptors(),
          listQzSerialPorts().catch(() => [] as string[]),
          getQzHostNetwork().catch(() => null),
        ]),
        'QZ Tray did not respond within 10 seconds.',
      )
      if (generation !== qzDiscoveryGenerationRef.current) return

      setQzPrinters(printers)
      setQzSerialPorts(serialPorts)
      setQzHostSubnet(hostNetwork?.subnetPrefix ?? null)
      setQzStatus('connected')
      void getQzRuntimeInfo().then((runtime) => setQzVersion(runtime.version))

      if (!qzPrinterNameRef.current.trim() && printers.length > 0) {
        const defaultPrinter = await getQzTrayDefaultPrinter()
        onSettingsChange({
          qzPrinterName:
            defaultPrinter && printers.some((printer) => printer.name === defaultPrinter)
              ? defaultPrinter
              : printers[0].name,
        })
      }
    } catch (error) {
      if (generation !== qzDiscoveryGenerationRef.current) return

      setQzStatus(error instanceof QzTrayError && error.reason === 'not-loaded' ? 'unavailable' : 'disconnected')
      setQzPrinters([])
      setQzSerialPorts([])
      setQzHostSubnet(null)
      setQzVersion(null)
      recordPrinterDiagnostic('qz_settings_discovery_failed', {
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      if (generation === qzDiscoveryGenerationRef.current) {
        setQzPrintersLoading(false)
      }
    }
  }, [onSettingsChange])

  // On open, show whether a connection is already active (cheap, no prompt) and
  // refresh the printer list for the dropdown. If this browser has connected
  // before (e.g. the websocket dropped on a page reload), auto-reconnect instead
  // of requiring a manual Test connection — silent when QZ has remembered the site.
  useEffect(() => {
    if (!open) return
    let cancelled = false

    const unsubscribe = subscribeQzTrayConnectionStatus((status) => {
      if (cancelled) return
      setQzStatus(status)
      if (status !== 'connected') {
        setQzVersion(null)
        qzDiscoveryGenerationRef.current += 1
        setQzPrintersLoading(false)
      }
    })

    void Promise.resolve().then(() => {
      if (cancelled) return
      if (isQzTrayConnected() || hasQzTrayConnectedBefore()) {
        void loadQzPrinters()
      } else {
        setQzStatus('unknown')
      }
    })

    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [open, loadQzPrinters])

  // Explicit user-triggered probe: may open a connection (and show the QZ Tray
  // allow-prompt on unsigned setups), so it never runs automatically.
  const testQzConnection = useCallback(async () => {
    setQzStatus('checking')
    let status: QzTrayConnectionStatus
    try {
      status = await withSettingsTimeout(
        probeQzTrayStatus(),
        'QZ Tray did not respond within 10 seconds.',
      )
    } catch (error) {
      status = 'disconnected'
      recordPrinterDiagnostic('qz_settings_probe_timed_out', {
        message: error instanceof Error ? error.message : String(error),
      })
    }
    setQzStatus(status)
    if (status === 'connected') {
      await loadQzPrinters()
    }
  }, [loadQzPrinters])

  const [usbDetecting, setUsbDetecting] = useState(false)
  const [usbDeviceLabel, setUsbDeviceLabel] = useState<string | null>(null)
  const [serialSelecting, setSerialSelecting] = useState(false)
  const [serialPortLabel, setSerialPortLabel] = useState<string | null>(null)
  const [trustBusy, setTrustBusy] = useState(false)
  const [clearingQueue, setClearingQueue] = useState(false)
  const [bleSelecting, setBleSelecting] = useState(false)

  const testSelectedQzPrinter = useCallback(async () => {
    const printerName = settings.qzPrinterName.trim()
    if (!printerName) {
      toast.error('Choose a system printer first')
      return
    }

    setTestingTransport('qz-printer')
    try {
      const printers = await listQzTrayPrinterDescriptors()
      const printer = printers.find((candidate) => candidate.name === printerName)
      if (!printer) {
        throw new QzTrayError('no-printer', `${printerName} is no longer available in Windows.`)
      }

      setQzPrinters(printers)
      const health = await checkQzPrinterHealth(printerName)
      if (!health.ok) {
        throw new QzTrayError(
          'printer-unavailable',
          `${printerName} reported ${health.status.replaceAll('_', ' ').toLowerCase()}.`,
        )
      }

      settleConnectionTest('qz-printer', 'succeeded')
      toast.success('System printer test completed', {
        description: health.status === 'UNKNOWN'
          ? `${printerName} is available to QZ and Windows. Its driver did not expose physical device status, so only a real test ticket can fully verify the USB cable and printer.`
          : `${printerName} is available and reported ${health.status.replaceAll('_', ' ').toLowerCase()}.`,
      })
    } catch (error) {
      settleConnectionTest('qz-printer', 'failed')
      toast.error('System printer test failed', {
        description: error instanceof Error ? error.message : 'The selected Windows printer could not be verified.',
      })
    }
  }, [settleConnectionTest, settings.qzPrinterName])

  // BLE picker (user gesture) → connect + discover the writable characteristic.
  // The GATT connection then stays open between prints.
  const selectBlePrinter = useCallback(async () => {
    setBleSelecting(true)
    try {
      const name = await selectWebBluetoothPrinter()
      onSettingsChange({ bleDeviceName: name })
      toast.success('Bluetooth printer connected', {
        description: `${name} — the connection stays open between prints.`,
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return // User closed the chooser without picking.
      }
      toast.error('Could not connect Bluetooth printer', {
        description: error instanceof Error ? error.message : 'The device request failed.',
      })
    } finally {
      setBleSelecting(false)
    }
  }, [onSettingsChange])

  const testSelectedQzSerialPort = useCallback(async () => {
    const portName = settings.qzSerialPort.trim()
    if (!portName) {
      toast.error('Choose a COM port first')
      return
    }

    setTestingTransport('qz-serial')
    try {
      await testQzSerialConnection(portName, settings.serialBaudRate)
      settleConnectionTest('qz-serial', 'succeeded')
      toast.success('Bluetooth COM connection verified', {
        description: `${portName} opened through QZ and accepted a non-printing status request. The connection will stay open.`,
      })
    } catch (error) {
      settleConnectionTest('qz-serial', 'failed')
      toast.error('Could not open the Bluetooth COM port', {
        description: error instanceof Error ? error.message : 'The QZ serial connection test failed.',
      })
    }
  }, [settleConnectionTest, settings.qzSerialPort, settings.serialBaudRate])

  const testSelectedWebSerialPort = useCallback(async () => {
    setTestingTransport('web-serial')
    try {
      const { label } = await testWebSerialConnection(settings.serialBaudRate)
      setSerialPortLabel(label)
      settleConnectionTest('web-serial', 'succeeded')
      toast.success('Serial connection verified', {
        description: `${label} opened and accepted a non-printing status request. The connection will stay open.`,
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        setTestingTransport(null)
        return
      }
      settleConnectionTest('web-serial', 'failed')
      toast.error('Could not test the serial connection', {
        description: error instanceof Error ? error.message : 'The Web Serial connection test failed.',
      })
    }
  }, [settleConnectionTest, settings.serialBaudRate])

  const testSelectedWebUsbPrinter = useCallback(async () => {
    setTestingTransport('web-usb')
    try {
      const result = await testWebUsbConnection(settings)
      setUsbDeviceLabel(result.label)
      if (
        result.interfaceNumber !== settings.usbInterfaceNumber
        || result.endpointNumber !== settings.usbEndpointNumber
      ) {
        onSettingsChange({
          usbInterfaceNumber: result.interfaceNumber,
          usbEndpointNumber: result.endpointNumber,
        })
      }
      settleConnectionTest('web-usb', 'succeeded')
      toast.success('USB connection verified', {
        description: `${result.label} accepted a non-printing status request on interface ${result.interfaceNumber}, endpoint ${result.endpointNumber}.`,
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        setTestingTransport(null)
        return
      }
      settleConnectionTest('web-usb', 'failed')
      toast.error('Could not test the USB connection', {
        description: error instanceof Error ? error.message : 'The WebUSB connection test failed.',
      })
    }
  }, [onSettingsChange, settleConnectionTest, settings])

  // Recovery tool for the classic spooler pile-up: cancel jobs that queued while
  // the printer was down, so bringing it back does not burst out stale tickets.
  // Omitting the printer clears every OS queue (used from Browser mode, where the page
  // has no idea which printer the OS sent jobs to and cannot touch the spooler
  // itself); otherwise just the selected QZ printer. Both go through QZ Tray, so
  // when QZ is not installed we fall back to Windows manual instructions.
  const clearQueue = useCallback(async (printerName?: string) => {
    setClearingQueue(true)
    try {
      await clearQzPrinterQueue(printerName)
      toast.success('Print queue cleared', {
        description: 'Stale queued tickets were cancelled. Safe to bring the printer back now.',
      })
    } catch (error) {
      const qzMissing = error instanceof QzTrayError && (error.reason === 'not-running' || error.reason === 'not-loaded')
      toast.error('Could not clear the print queue', {
        description: qzMissing
          ? 'No web API can clear browser-print jobs directly. Clear them in Windows: Settings → Bluetooth & devices → Printers → your printer → Open print queue → Cancel all. (Installing QZ Tray adds a one-click Clear queue here.)'
          : error instanceof Error
            ? error.message
            : 'The clear request failed.',
      })
    } finally {
      setClearingQueue(false)
    }
  }, [])

  // One-time serial port grant (browser picker), immediately probed with an
  // ESC/POS status query so the user learns right away whether a printer
  // actually answers on the picked port (Bluetooth pairs create an outgoing
  // AND an incoming COM port — only the outgoing one reaches the printer).
  const selectSerialPort = useCallback(async () => {
    setSerialSelecting(true)
    try {
      // Probe disabled while we isolate a Bluetooth-module wedge: selection only
      // grants + remembers the port, exactly like the pre-probe behaviour.
      const { label, probe } = await selectWebSerialPort(settings.serialBaudRate, { probe: false })

      if (probe === 'skipped') {
        setSerialPortLabel(label)
        setTestingTransport(null)
        toast.success('Serial port selected', { description: `${label} — later prints reuse it without asking.` })
        return
      }

      if (probe === 'open-failed') {
        setSerialPortLabel(null)
        // Chrome's direct-Bluetooth entries (device name, no COM number) are the
        // primary path on macOS/Android/ChromeOS but often lose to the OS-owned
        // COM ports on Windows — so the guidance differs per platform.
        const isWindows = navigator.userAgent.includes('Windows')
        toast.error('Could not open that port', {
          description: isWindows
            ? 'On Windows, prefer the entry with a COM number (the Bluetooth "outgoing" port, usually named like "Serial Port…"). The device-name entry sometimes works — retrying is fine — but the COM port is the reliable one.'
            : 'Make sure the printer is powered on, paired and in range, then try again — direct Bluetooth connections can fail transiently.',
        })
        return
      }

      setSerialPortLabel(label)

      if (probe === 'responded') {
        toast.success('Printer verified on this port', {
          description: `${label} answered the status query — prints will reuse it silently.`,
        })
      } else {
        toast.warning('Port opened, but no printer replied', {
          description: 'This may be the Bluetooth "incoming" port — if printing produces nothing, re-select and pick the other COM. (Some printers simply ignore status queries.)',
        })
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return // User closed the picker without choosing.
      }
      toast.error('Could not select serial port', {
        description: error instanceof Error ? error.message : 'The port request failed.',
      })
    } finally {
      setSerialSelecting(false)
    }
  }, [settings.serialBaudRate])
  const qzTrustSupported = canManageQzTrustCertificate()

  // Quick trust setup: user picks the QZ Tray install folder in the system picker
  // and we write override.crt there — the one file that makes QZ stop prompting.
  const installTrust = useCallback(async () => {
    setTrustBusy(true)
    try {
      const folder = await installQzTrustCertificate()
      toast.success('Trust certificate installed', {
        description: `override.crt written to "${folder}". Restart QZ Tray (tray icon → exit, reopen) to apply.`,
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return // User closed the folder picker.
      }
      toast.error('Could not install trust certificate', {
        description: error instanceof Error ? error.message : 'Writing override.crt failed.',
      })
    } finally {
      setTrustBusy(false)
    }
  }, [])

  const removeTrust = useCallback(async () => {
    setTrustBusy(true)
    try {
      const folder = await removeQzTrustCertificate()
      toast.success('Trust certificate removed', {
        description: `override.crt deleted from "${folder}". Restart QZ Tray to apply.`,
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return
      }
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        toast.info('Nothing to remove', { description: 'No override.crt was found in that folder.' })
        return
      }
      toast.error('Could not remove trust certificate', {
        description: error instanceof Error ? error.message : 'Deleting override.crt failed.',
      })
    } finally {
      setTrustBusy(false)
    }
  }, [])

  const downloadTrustCert = useCallback(async () => {
    try {
      await downloadQzTrustCertificate()
    } catch (error) {
      toast.error('Could not download certificate', {
        description: error instanceof Error ? error.message : 'The certificate request failed.',
      })
    }
  }, [])

  // Browser-native USB picker (user gesture) → auto-fill vendor/product IDs and
  // the detected bulk-OUT interface/endpoint, instead of hand-typed hex values.
  const selectUsbPrinter = useCallback(async () => {
    setUsbDetecting(true)
    try {
      const detected = await detectWebUsbPrinter()
      onSettingsChange({
        usbVendorId: detected.vendorId,
        usbProductId: detected.productId,
        usbInterfaceNumber: detected.interfaceNumber,
        usbEndpointNumber: detected.endpointNumber,
      })
      setUsbDeviceLabel(detected.label)
      setTestingTransport(null)
      toast.success('USB printer selected', { description: detected.label })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return // User closed the picker without choosing — not an error.
      }
      toast.error('Could not select USB printer', {
        description: error instanceof Error ? error.message : 'The device request failed.',
      })
    } finally {
      setUsbDetecting(false)
    }
  }, [onSettingsChange])

  const qzConnected = qzStatus === 'connected'
  const qzStatusLabel =
    qzStatus === 'connected'
      ? 'QZ Tray connected'
      : qzStatus === 'checking'
        ? 'Checking QZ Tray…'
        : qzStatus === 'unavailable'
          ? 'QZ Tray helper unavailable'
          : 'QZ Tray not detected'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="staff-printer-dialog">
        <DialogHeader className="printer-title">
          <span className="printer-mark" aria-hidden="true"><Printer /></span>
          <div>
            <DialogTitle>Printer settings</DialogTitle>
            <DialogDescription>Choose where kitchen tickets and counter receipts print.</DialogDescription>
          </div>
        </DialogHeader>
        <Tabs
          className="printer-stations"
          value={printerArea}
          onValueChange={(value) => setPrinterArea(value as 'kitchen' | 'front-counter')}
        >
          <TabsList aria-label="Print station">
            <TabsTrigger id="print-kitchen" value="kitchen" aria-controls="printer-options">
              <ChefHat aria-hidden="true" /> Kitchen
            </TabsTrigger>
            <TabsTrigger id="print-front-counter" value="front-counter" aria-controls="printer-options">
              <ReceiptText aria-hidden="true" /> Front counter
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div
          key={printerArea}
          className="staff-printer-settings"
          id="printer-options"
          role="tabpanel"
          aria-labelledby={`print-${printerArea}`}
          tabIndex={0}
        >
          <div className="printer-setup">
            <div className="printer-preferences">
              {showPrintRestaurantSelector && printerArea === 'kitchen' && (
                <div className="staff-printer-field printer-restaurant">
                  <span>Print restaurant</span>
                  <Select
                    value={activePrintRestaurantId ?? ''}
                    onValueChange={(restaurantId) => onPrintRestaurantChange?.(restaurantId)}
                  >
                    <SelectTrigger aria-label="Restaurant used for automatic printing" aria-describedby="station-scope">
                      <SelectValue placeholder="Select a restaurant" />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      {printRestaurants.map((restaurant) => (
                        <SelectItem key={restaurant.id} value={restaurant.id}>{restaurant.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p id="station-scope">
                    {activePrintRestaurantId
                      ? 'This station’s automatic printing and Auto accept switch apply to this restaurant.'
                      : 'Choose a restaurant to use automatic printing and Auto accept.'}
                  </p>
                </div>
              )}

              <div className="staff-printer-grid">
                <div className="staff-printer-field">
                  <span>Print method</span>
                  <Select value={settings.mode} onValueChange={(value) => onSettingsChange({ mode: value as ThermalPrinterMode })}>
                    <SelectTrigger aria-label={`${printerArea === 'kitchen' ? 'Kitchen' : 'Front counter'} printer route`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      {printerArea === 'kitchen' ? (
                        <>
                          {isCapacitorAndroid() ? (
                            <SelectItem value="android-direct"><TabletSmartphone /> Android direct (TCP / BT / USB)</SelectItem>
                          ) : null}
                          <SelectItem value="star-cloudprnt"><Cloud /> Star CloudPRNT</SelectItem>
                          <SelectItem value="print-bridge"><Server /> Print Bridge</SelectItem>
                        </>
                      ) : null}
                      <SelectItem value="browser"><Monitor /> Browser print</SelectItem>
                      <SelectItem value="qz-tray"><Printer /> QZ Tray</SelectItem>
                      <SelectItem value="web-serial"><Cable /> Web Serial</SelectItem>
                      <SelectItem value="web-usb"><Usb /> WebUSB</SelectItem>
                      <SelectItem value="web-bluetooth"><Bluetooth /> Web Bluetooth (BLE)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <PaperChoice value={settings.paperWidth} onChange={(paperWidth) => onSettingsChange({ paperWidth })} />
              </div>

              <div className="printer-toggles">
                <label className="staff-printer-switch">
                  <Scissors aria-hidden="true" />
                  <span>Cut paper</span>
                  <Switch checked={settings.cutPaper} onCheckedChange={(cutPaper) => onSettingsChange({ cutPaper })} />
                </label>
                <label className="staff-printer-switch">
                  <Volume2 aria-hidden="true" />
                  <span>Beep on print</span>
                  <Switch checked={settings.beepOnPrint} onCheckedChange={(beepOnPrint) => onSettingsChange({ beepOnPrint })} />
                </label>
              </div>

              {settings.mode === 'android-direct' ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Android Direct runs inside this device’s background service and uses each station’s own paper width,
                  cut, buzzer, and cash drawer settings below.
                </p>
              ) : settings.mode === 'star-cloudprnt' ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Star CloudPRNT uses each station’s own paper width, cut, buzzer, and cash drawer settings below.
                  The options above apply to Browser / QZ modes and serve as defaults when adding a new station.
                </p>
              ) : settings.mode === 'print-bridge' ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Print Bridge uses each LAN station’s own paper width, cut, buzzer, and cash drawer settings below.
                  The options above apply to Browser / QZ modes and serve as defaults when adding a new station.
                </p>
              ) : null}

              {settings.mode === 'browser' && (
                <div className="printer-browser-info">
                  <p>Your system print dialog will open for each {printerArea === 'kitchen' ? 'ticket' : 'receipt'}. For silent printing, choose a direct connection.</p>
                  <details>
                    <summary>Print queue</summary>
                    <p>Use QZ Tray to cancel stuck jobs on all Windows printers on this device.</p>
                    <ClearPrintQueue busy={clearingQueue} onConfirm={() => void clearQueue()} />
                  </details>
                </div>
              )}
            </div>
            <TicketPreview kitchen={printerArea === 'kitchen'} width={settings.paperWidth} cut={settings.cutPaper} />
          </div>

          {isCapacitorAndroid() && settings.mode === 'android-direct' ? (
            <Suspense fallback={<div className="staff-printer-route-card text-xs text-muted-foreground">Loading Android printer settings…</div>}>
              <AndroidDirectPanel
                key={activePrintRestaurantId ?? 'none'}
                restaurantId={activePrintRestaurantId}
                defaultStationKey={settings.androidDirectDefaultStationKey}
                onDefaultStationKeyChange={(stationKey) => onSettingsChange({ androidDirectDefaultStationKey: stationKey })}
                paperWidthMm={settings.paperWidth === '58mm' ? 58 : 80}
                onJobsChanged={onRefreshPrintJobs}
              />
            </Suspense>
          ) : null}

          {settings.mode === 'star-cloudprnt' ? (
            <StarCloudPrntPanel
              key={activePrintRestaurantId ?? 'none'}
              restaurantId={activePrintRestaurantId}
              defaultStationKey={settings.cloudPrntDefaultStationKey}
              onDefaultStationKeyChange={(stationKey) => onSettingsChange({ cloudPrntDefaultStationKey: stationKey })}
              paperWidthMm={settings.paperWidth === '58mm' ? 58 : 80}
              onJobsChanged={onRefreshPrintJobs}
            />
          ) : null}

          {settings.mode === 'print-bridge' ? (
            <PrintBridgePanel
              restaurantId={activePrintRestaurantId}
              defaultStationKey={settings.bridgeDefaultStationKey}
              onDefaultStationKeyChange={(stationKey) => onSettingsChange({ bridgeDefaultStationKey: stationKey })}
              paperWidthMm={settings.paperWidth === '58mm' ? 58 : 80}
              onJobsChanged={onRefreshPrintJobs}
            />
          ) : null}

          {settings.mode === 'qz-tray' ? (
            <section className="staff-printer-route-card">
              <header>
                <div className="flex min-w-0 items-center gap-2.5">
                  <strong>QZ Tray</strong>
                  {printerArea === 'kitchen' ? (
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <span>Auto-print</span>
                      <Switch
                        size="sm"
                        aria-label="Auto-print new orders"
                        checked={settings.autoPrintNewOrders}
                        disabled={showPrintRestaurantSelector && !activePrintRestaurantId}
                        onCheckedChange={(checked) => onSettingsChange({ autoPrintNewOrders: checked })}
                      />
                    </label>
                  ) : null}
                </div>
                <span className="flex items-center gap-2 text-xs">
                  <span
                    className={cn(
                      'inline-block size-2 shrink-0 rounded-full',
                      qzConnected ? 'bg-emerald-500' : qzStatus === 'checking' ? 'bg-amber-500' : 'bg-muted-foreground/40',
                    )}
                  />
                  <span className="text-muted-foreground">
                    {qzStatusLabel}{qzVersion ? ` · v${qzVersion}` : ''}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={qzConnected ? 'Refresh printers' : 'Test connection'}
                    title={qzConnected ? 'Refresh printers' : 'Test connection'}
                    onClick={() => void testQzConnection()}
                    disabled={qzStatus === 'checking' || qzPrintersLoading}
                  >
                    <RefreshCw size={14} className={cn((qzStatus === 'checking' || qzPrintersLoading) && 'animate-spin')} />
                  </Button>
                </span>
              </header>

              {!qzConnected ? (
                <div className="flex flex-col gap-2">
                  <Button asChild type="button" variant="outline" size="sm" className="self-start">
                    <a href={QZ_TRAY_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                      <Download size={14} />
                      Download QZ Tray
                    </a>
                  </Button>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    QZ Tray is a small desktop app for silent printing. Install and launch it, then use the refresh
                    button above to connect. If QZ is running but remains unavailable in Edge/Chrome, open this
                    site's permissions and allow <strong>Local network access</strong>, then reload.
                  </p>
                </div>
              ) : null}

              <div
                className={cn(
                  'grid grid-cols-1 gap-3',
                  settings.qzTargetType === 'printer' && 'lg:grid-cols-2 lg:items-start',
                )}
              >
                <div className="staff-printer-field">
                  <span>Connection</span>
                  <Select
                    value={settings.qzTargetType}
                    onValueChange={(value) => {
                      onSettingsChange({ qzTargetType: value as QzTargetType })
                    }}
                  >
                    <SelectTrigger aria-label="QZ connection type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value="printer">System printer</SelectItem>
                      <SelectItem value="network">Network (IP:9100)</SelectItem>
                      <SelectItem value="serial">Serial / Bluetooth COM</SelectItem>
                    </SelectContent>
                  </Select>
                  {settings.qzTargetType === 'printer' ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void testSelectedQzPrinter()}
                        disabled={qzPrinterTestStatus === 'testing' || !settings.qzPrinterName.trim()}
                      >
                        {qzPrinterTestStatus === 'testing'
                          ? <RefreshCw size={14} className="animate-spin" />
                          : <Cable size={14} />}
                        Test connection
                      </Button>
                      <ConnectionTestBadge status={qzPrinterTestStatus} />
                    </div>
                  ) : null}
                </div>

                {settings.qzTargetType === 'printer' ? (
                  <div className="staff-printer-field">
                    <span>Printer name</span>
                    {qzPrinterOptions.length > 0 ? (
                      <Select
                        value={settings.qzPrinterName || undefined}
                        onValueChange={(value) => {
                          setTestingTransport(null)
                          onSettingsChange({ qzPrinterName: value })
                        }}
                      >
                        <SelectTrigger aria-label="QZ Tray printer">
                          <SelectValue placeholder="Choose a printer">
                            {selectedQzPrinter ? (
                              <span className="flex min-w-0 items-center gap-2">
                                <span className="truncate">{selectedQzPrinter.name}</span>
                                {selectedQzPrinter.connectionLabel ? (
                                  <span className="shrink-0 text-xs text-muted-foreground">
                                    {selectedQzPrinter.connectionLabel}
                                  </span>
                                ) : null}
                              </span>
                            ) : null}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent position="popper">
                          {qzPrinterOptions.map((printer) => {
                            const connectionLabel = formatQzPrinterConnectionLabel(printer)
                            return (
                              <SelectItem
                                key={printer.name}
                                value={printer.name}
                                className="py-2"
                                title={[printer.driverName, printer.portName].filter(Boolean).join(' · ') || undefined}
                              >
                                <span className="flex min-w-0 flex-col pr-2 text-left">
                                  <span className="truncate">{printer.name}</span>
                                  {connectionLabel ? (
                                    <span
                                      className={cn(
                                        'truncate text-xs text-muted-foreground',
                                        printer.isVirtual && 'text-amber-700',
                                      )}
                                    >
                                      {connectionLabel}
                                    </span>
                                  ) : null}
                                </span>
                              </SelectItem>
                            )
                          })}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        aria-label="Printer name"
                        value={settings.qzPrinterName}
                        placeholder={qzPrintersLoading ? 'Detecting printers…' : 'Epson TM-T88VI'}
                        onChange={(event) => {
                          setTestingTransport(null)
                          onSettingsChange({ qzPrinterName: event.target.value })
                        }}
                      />
                    )}
                    <ClearPrintQueue
                      printer={settings.qzPrinterName}
                      busy={clearingQueue}
                      onConfirm={() => void clearQueue(settings.qzPrinterName)}
                    />
                  </div>
                ) : null}
              </div>

              {settings.qzTargetType === 'printer' ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Prints via the OS print queue. If jobs piled up while the printer was down, Clear queue cancels
                  them before you bring it back.
                </p>
              ) : null}

              {settings.qzTargetType === 'network' ? (
                <>
                  <div className="staff-printer-usb-grid">
                    <div className="staff-printer-field">
                      <span>Printer IP</span>
                      <Input
                        aria-label="Printer IP"
                        value={settings.qzNetworkHost}
                        placeholder={qzHostSubnet ? `${qzHostSubnet}50` : '192.168.1.50'}
                        onChange={(event) => {
                          setTestingTransport(null)
                          onSettingsChange({ qzNetworkHost: event.target.value })
                        }}
                      />
                    </div>
                    <div className="staff-printer-field">
                      <span>Port</span>
                      <Input
                        aria-label="Port"
                        type="number"
                        inputMode="numeric"
                        min={1}
                        value={settings.qzNetworkPort}
                        onChange={(event) => {
                          setTestingTransport(null)
                          onSettingsChange({ qzNetworkPort: Number(event.target.value) })
                        }}
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void testNetworkPrinter()}
                      disabled={netTesting || !settings.qzNetworkHost.trim()}
                    >
                      {netTesting ? <RefreshCw size={14} className="animate-spin" /> : <Cable size={14} />}
                      Test connection
                    </Button>
                    <ConnectionTestBadge status={qzNetworkTestStatus} />
                    {qzHostSubnet ? (
                      <button
                        type="button"
                        className="text-[0.7rem] text-muted-foreground underline-offset-2 hover:underline"
                        onClick={() => {
                          if (!settings.qzNetworkHost.trim()) onSettingsChange({ qzNetworkHost: qzHostSubnet })
                        }}
                      >
                        Detected network: {qzHostSubnet}x
                      </button>
                    ) : null}
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    RAW network printing straight to the printer — no Windows driver needed. Give the printer a fixed
                    IP on the router first, then Test connection to confirm it answers on port {settings.qzNetworkPort || 9100}.
                  </p>
                </>
              ) : null}

              {settings.qzTargetType === 'serial' ? (
                <>
                  <div className="staff-printer-field">
                    <span>COM port</span>
                    <div className="flex flex-wrap items-center gap-2">
                      {qzSerialPorts.length > 0 ? (
                        <Select
                          value={settings.qzSerialPort || undefined}
                          onValueChange={(value) => {
                            setTestingTransport(null)
                            onSettingsChange({ qzSerialPort: value })
                          }}
                        >
                          <SelectTrigger aria-label="QZ serial port">
                            <SelectValue placeholder="Choose a COM port" />
                          </SelectTrigger>
                          <SelectContent position="popper">
                            {(settings.qzSerialPort && !qzSerialPorts.includes(settings.qzSerialPort)
                              ? [settings.qzSerialPort, ...qzSerialPorts]
                              : qzSerialPorts
                            ).map((portName) => (
                              <SelectItem key={portName} value={portName}>
                                {portName}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input
                          aria-label="COM port"
                          className="w-32"
                          value={settings.qzSerialPort}
                          placeholder="COM4"
                          onChange={(event) => {
                            setTestingTransport(null)
                            onSettingsChange({ qzSerialPort: event.target.value })
                          }}
                        />
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void testSelectedQzSerialPort()}
                        disabled={qzSerialTesting || !settings.qzSerialPort.trim()}
                      >
                        {qzSerialTesting ? <RefreshCw size={14} className="animate-spin" /> : <Cable size={14} />}
                        Test connection
                      </Button>
                      <ConnectionTestBadge status={qzSerialTestStatus} />
                    </div>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    QZ keeps the connection open between prints (one dial-up, no per-print beep/reconnect) — best
                    route for Bluetooth printers. Baud rate: {settings.serialBaudRate}.
                  </p>
                </>
              ) : null}

              <div className="flex flex-wrap items-end justify-between gap-2 rounded-md border border-border/70 p-2">
                <div className="staff-printer-field min-w-44">
                  <span>Text encoding</span>
                  <Select
                    value={settings.qzEncoding}
                    onValueChange={(value) => onSettingsChange({ qzEncoding: value as QzPrintEncoding })}
                  >
                    <SelectTrigger aria-label="QZ print encoding">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value="UTF-8">UTF-8</SelectItem>
                      <SelectItem value="GBK">GBK (简体中文)</SelectItem>
                      <SelectItem value="GB2312">GB2312</SelectItem>
                      <SelectItem value="CP1252">CP1252 (Western)</SelectItem>
                      <SelectItem value="ISO-8859-1">ISO-8859-1</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onPrintTestTicket(printerArea)}
                >
                  <Printer size={14} />
                  Print test ticket
                </Button>
              </div>

              {/* Sits directly under the connection controls, because "connected" is the status
                  people were reading as "will print" — this is the one that answers that. */}
              {printerArea === 'kitchen' && (
                <PrinterReadinessPanel
                  readiness={printerReadiness}
                  lastSuccessfulPrintAt={lastSuccessfulPrintAt}
                  onRecheck={onCheckPrinterReadiness}
                />
              )}

              {printerArea === 'kitchen' && settings.autoPrintNewOrders ? (
                <div className="flex flex-col items-start gap-2 rounded-md border border-amber-300/70 bg-amber-50/70 p-2">
                  <p className="text-xs leading-relaxed text-amber-800">
                    <strong>{backgroundBrowser.browserLabel}:</strong> {backgroundBrowser.notice}
                    {backgroundBrowser.settingsPath ? (
                      <> Add <strong>{window.location.origin}</strong> under {backgroundBrowser.settingsPath}.</>
                    ) : null}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void showBackgroundBrowserGuidance()}
                  >
                    <Copy size={14} />
                    {backgroundBrowser.actionLabel}
                  </Button>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={downloadPrinterDiagnostics}
                >
                  <Download size={14} />
                  Download diagnostics
                </Button>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Saves the latest connection checks, queue timing, print results, failures and auto-print retries as JSON.
                </p>
              </div>

              <details className="mt-1 border-t border-border pt-2">
                <summary className="cursor-pointer select-none text-xs font-medium text-muted-foreground">
                  One-time setup: silent printing (trust certificate)
                </summary>
                <div className="mt-2 flex flex-col gap-2">
                {qzTrustSupported ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void installTrust()}
                      disabled={trustBusy}
                    >
                      <ShieldCheck size={14} />
                      Install trust cert
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void removeTrust()}
                      disabled={trustBusy}
                    >
                      <ShieldOff size={14} />
                      Remove
                    </Button>
                  </div>
                ) : (
                  <Button type="button" variant="outline" size="sm" onClick={() => void downloadTrustCert()}>
                    <Download size={14} />
                    Download override.crt
                  </Button>
                )}
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {qzTrustSupported
                    ? 'Pick the QZ Tray install folder (e.g. D:\\QZ tray) when asked, then restart QZ Tray. Install stops the security prompt on this machine; Remove undoes it.'
                    : 'Place the downloaded override.crt in the QZ Tray install folder, then restart QZ Tray.'}
                </p>
                </div>
              </details>
            </section>
          ) : null}

          {printerArea === 'kitchen'
          && (settings.mode === 'star-cloudprnt'
            || settings.mode === 'print-bridge'
            || settings.mode === 'qz-tray'
            || printJobs.jobs.length > 0
            || failedPrintJobCount > 0) ? (
            <section className="staff-printer-route-card">
              <div className="relative">
                <details
                  ref={printTasksRef}
                  open={printTasksOpen}
                  onToggle={(event) => setPrintTasksOpen(event.currentTarget.open)}
                  className="group"
                >
                  <summary className="flex cursor-pointer min-h-8 list-none items-center justify-between gap-3 pr-11 text-sm font-semibold">
                    <span className="flex flex-wrap items-center gap-2">
                      <ListChecks size={14} />
                      Print tasks
                      {unknownPrintJobCount > 0 ? (
                        <Badge variant="outline" className="print-job-unknown-badge">
                          <AlertTriangle size={12} />
                          {unknownPrintJobCount} check
                        </Badge>
                      ) : null}
                      {printJobs.pendingCount > 0 ? (
                        <Badge variant="secondary">{printJobs.pendingCount} waiting</Badge>
                      ) : null}
                      {printJobs.failedCount + printJobs.deadLetterCount > 0 ? (
                        <Badge variant="destructive">
                          {printJobs.failedCount + printJobs.deadLetterCount} failed
                        </Badge>
                      ) : null}
                    </span>
                    <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
                  </summary>
                  <div className="mt-2 max-h-72 space-y-2 overflow-y-auto">
                    {printJobs.jobs.length === 0 ? (
                      <p className="text-[0.75rem] text-muted-foreground">No print jobs recorded for this restaurant.</p>
                    ) : orderedPrintJobs.map((job) => {
                      const isUnknown = job.state === 'UnknownNeedsManualCheck'
                      const isFailed = job.state === 'Failed' || job.state === 'DeadLetter'
                      return (
                        <div
                          key={job.id}
                          className={cn(
                            'flex flex-col gap-2 rounded-md border border-border/70 px-2.5 py-2 sm:flex-row sm:items-start sm:justify-between',
                            isUnknown && 'print-job-row-unknown',
                          )}
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <strong>{job.order.orderNumber}</strong>
                              <Badge
                                variant={
                                  job.state === 'Completed'
                                    ? 'secondary'
                                    : isFailed
                                      ? 'destructive'
                                      : 'outline'
                                }
                                className={cn(isUnknown && 'print-job-unknown-badge')}
                              >
                                {isUnknown ? 'Needs manual check' : job.state}
                              </Badge>
                              {job.targetStationRole ? (
                                <Badge variant="outline">{job.targetStationRole}</Badge>
                              ) : null}
                              <span className="text-muted-foreground">attempt {job.attempts}</span>
                            </div>
                            {isUnknown ? (
                              <p className="mt-1 text-xs font-medium text-foreground">
                                Delivery status unknown — check the physical printer before reprinting to avoid duplicate food.
                              </p>
                            ) : null}
                            {job.lastError || job.lastStatusDetail ? (
                              <p className="mt-0.5 wrap-anywhere text-xs text-muted-foreground" title={job.lastError ?? job.lastStatusDetail ?? undefined}>
                                {job.lastError ?? job.lastStatusDetail}
                              </p>
                            ) : null}
                            {/* Which machine, and when. "A ticket failed" is not an errand until
                                somebody knows where to walk and whether it is still relevant. */}
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {job.printerName || job.stationName || 'No printer claimed it'}
                              {' · '}
                              {formatDateTime(job.updatedAt)}
                            </p>
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Preview ticket ${job.order.orderNumber}${job.stationName ? ` for ${job.stationName}` : ''}`}
                              title="Current rendered preview"
                              onClick={() => setPreviewJob(job)}
                            >
                              <Eye size={14} />
                            </Button>
                            {isUnknown && onResolvePrintJob ? (
                              <>
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  aria-label={`Mark ${job.order.orderNumber}${job.stationName ? ` (${job.stationName})` : ''} as already printed`}
                                  onClick={() => onResolvePrintJob(job.id, 'ConfirmPrinted', { note: 'Staff confirmed ticket printed.' })}
                                >
                                  Already printed
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  aria-label={`Reprint ${job.order.orderNumber}${job.stationName ? ` (${job.stationName})` : ''}`}
                                  onClick={() => setPendingResolution({ job, action: 'Reprint' })}
                                >
                                  Reprint now
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`Cancel ${job.order.orderNumber}${job.stationName ? ` (${job.stationName})` : ''}`}
                                  onClick={() => setPendingResolution({ job, action: 'Cancel' })}
                                >
                                  Cancel
                                </Button>
                              </>
                            ) : null}
                            {isFailed ? (
                              <Button type="button" variant="outline" size="sm" onClick={() => onRetryPrintJob(job.id)}>
                                Retry
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </details>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute top-3 right-3"
                  aria-label="Refresh print tasks"
                  onClick={onRefreshPrintJobs}
                  disabled={printJobsLoading}
                >
                  <RefreshCw className={cn(printJobsLoading && 'animate-spin')} />
                </Button>
              </div>
              <PrintJobPreviewDialog
                job={previewJob}
                onOpenChange={(isOpen) => { if (!isOpen) setPreviewJob(null) }}
              />
              <AlertDialog
                open={Boolean(pendingResolution)}
                onOpenChange={(isOpen) => { if (!isOpen) setPendingResolution(null) }}
              >
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {pendingResolution?.action === 'Reprint'
                        ? `Reprint ${pendingResolution.job.order.orderNumber} (Rev ${pendingResolution.job.ticketRevision})${pendingResolution.job.stationName ? ` · ${pendingResolution.job.stationName}` : ''}?`
                        : `Cancel ${pendingResolution?.job.order.orderNumber ?? 'print job'}${pendingResolution?.job.stationName ? ` · ${pendingResolution.job.stationName}` : ''}?`}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {pendingResolution?.action === 'Reprint'
                        ? 'This ticket may already have printed when confirmation was lost. Confirm the kitchen or bar does not already have it before queueing a reprint.'
                        : 'This clears the manual check warning without printing a new ticket.'}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Back</AlertDialogCancel>
                    <AlertDialogAction
                      variant={pendingResolution?.action === 'Cancel' ? 'destructive' : 'default'}
                      onClick={() => {
                        if (!pendingResolution || !onResolvePrintJob) return
                        onResolvePrintJob(pendingResolution.job.id, pendingResolution.action, {
                          note: pendingResolution.action === 'Reprint'
                            ? 'Staff checked the physical printer and requested a reprint.'
                            : 'Staff cancelled the unknown print job.',
                        })
                        setPendingResolution(null)
                      }}
                    >
                      {pendingResolution?.action === 'Reprint' ? 'Queue reprint' : 'Cancel job'}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </section>
          ) : null}

          {settings.mode === 'web-serial' ? (
            <section className="staff-printer-route-card">
              <header>
                <strong>Web Serial</strong>
              </header>
              <div className="mb-2 flex flex-col gap-1">
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void selectSerialPort()}
                    disabled={serialSelecting || serialTesting}
                  >
                    {serialSelecting ? <RefreshCw size={14} className="animate-spin" /> : <Cable size={14} />}
                    Select port
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void testSelectedWebSerialPort()}
                    disabled={serialSelecting || serialTesting}
                  >
                    {serialTesting ? <RefreshCw size={14} className="animate-spin" /> : <Cable size={14} />}
                    Test connection
                  </Button>
                  <ConnectionTestBadge status={webSerialTestStatus} />
                </div>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  {serialPortLabel
                    ? `Selected: ${serialPortLabel}`
                    : 'Grant a port once — the connection then stays open between prints. Bluetooth printers paired with Windows appear as COM ports (pick the outgoing one).'}
                </span>
              </div>
              <div className="staff-printer-field">
                <span>Baud rate</span>
                <Select
                  value={String(settings.serialBaudRate)}
                  onValueChange={(value) => {
                    setTestingTransport(null)
                    onSettingsChange({ serialBaudRate: Number(value) })
                  }}
                >
                  <SelectTrigger aria-label="Serial baud rate">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {(['9600', '19200', '38400', '57600', '115200'].includes(String(settings.serialBaudRate))
                      ? ['9600', '19200', '38400', '57600', '115200']
                      : [String(settings.serialBaudRate), '9600', '19200', '38400', '57600', '115200']
                    ).map((rate) => (
                      <SelectItem key={rate} value={rate}>
                        {rate}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Only matters for real RS-232 serial cables (must match the printer's DIP switches). Bluetooth and USB
                ports ignore it — leave 9600.
              </p>
            </section>
          ) : null}

          {settings.mode === 'web-usb' ? (
            <section className="staff-printer-route-card">
              <header>
                <strong>WebUSB</strong>
              </header>
              <div className="mb-2 flex flex-col gap-1">
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void selectUsbPrinter()}
                    disabled={usbDetecting || usbTesting}
                  >
                    {usbDetecting ? <RefreshCw size={14} className="animate-spin" /> : <Usb size={14} />}
                    Select printer
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void testSelectedWebUsbPrinter()}
                    disabled={usbDetecting || usbTesting}
                  >
                    {usbTesting ? <RefreshCw size={14} className="animate-spin" /> : <Usb size={14} />}
                    Test connection
                  </Button>
                  <ConnectionTestBadge status={webUsbTestStatus} />
                </div>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  {usbDeviceLabel
                    ? `Selected: ${usbDeviceLabel}`
                    : 'Pick your printer from the browser list — IDs below fill in automatically. For driver-free USB devices; if Windows holds the device, use QZ Tray instead.'}
                </span>
              </div>
              <div className="staff-printer-usb-grid">
                <div className="staff-printer-field">
                  <span>Vendor ID</span>
                  <Input
                    aria-label="Vendor ID"
                    value={settings.usbVendorId}
                    placeholder="0x04b8"
                    onChange={(event) => {
                      setTestingTransport(null)
                      onSettingsChange({ usbVendorId: event.target.value })
                    }}
                  />
                </div>
                <div className="staff-printer-field">
                  <span>Product ID</span>
                  <Input
                    aria-label="Product ID"
                    value={settings.usbProductId}
                    placeholder="optional"
                    onChange={(event) => {
                      setTestingTransport(null)
                      onSettingsChange({ usbProductId: event.target.value })
                    }}
                  />
                </div>
                <div className="staff-printer-field">
                  <span>Interface</span>
                  <Input
                    aria-label="Interface"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    value={settings.usbInterfaceNumber}
                    onChange={(event) => {
                      setTestingTransport(null)
                      onSettingsChange({ usbInterfaceNumber: Number(event.target.value) })
                    }}
                  />
                </div>
                <div className="staff-printer-field">
                  <span>Endpoint</span>
                  <Input
                    aria-label="Endpoint"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    value={settings.usbEndpointNumber}
                    onChange={(event) => {
                      setTestingTransport(null)
                      onSettingsChange({ usbEndpointNumber: Number(event.target.value) })
                    }}
                  />
                </div>
              </div>
            </section>
          ) : null}

          {settings.mode === 'web-bluetooth' ? (
            <section className="staff-printer-route-card">
              <header>
                <strong>Web Bluetooth</strong>
              </header>
              <div className="mb-2 flex flex-col gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void selectBlePrinter()}
                  disabled={bleSelecting}
                >
                  {bleSelecting ? <RefreshCw size={14} className="animate-spin" /> : <Bluetooth size={14} />}
                  Select printer
                </Button>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  {settings.bleDeviceName
                    ? `Selected: ${settings.bleDeviceName}`
                    : 'For printers with a BLE mode (dual-mode modules). Connection is discovered automatically and stays open.'}
                </span>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  BLE is slower than serial/USB (a ticket takes a few seconds). Chrome/Edge only; not available on iOS.
                </span>
              </div>
            </section>
          ) : null}
        </div>

        <DialogFooter className="printer-footer">
          <Button type="button" variant="ghost" onClick={() => onSettingsChange(defaultThermalPrinterSettings)}>
            <RotateCcw aria-hidden="true" /> Reset
          </Button>
          <span>Changes apply on this device</span>
          <Button type="button" onClick={() => onOpenChange(false)}>
            <Check aria-hidden="true" /> Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function OrderPrintTicket({ order, printedAt }: { order: AdminOrder; printedAt: Date }) {
  const ticket = createKitchenTicket(order, printedAt)

  return (
    <section className="staff-order-print-ticket" aria-label="Kitchen print ticket">
      <header className="staff-order-print-header">
        <span>Kitchen ticket</span>
        <h1>{ticket.serviceCode}</h1>
        <p>{ticket.restaurantName}</p>
      </header>

      <dl className="staff-order-print-meta">
        {ticket.orderNumber !== ticket.serviceCode && (
          <div><dt>Number</dt><dd>{ticket.orderNumber}</dd></div>
        )}
        <div>
          <dt>Service</dt>
          <dd>{ticket.orderScope}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>{ticket.status}</dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd>{formatDateTime(ticket.createdAt)}</dd>
        </div>
        <div>
          <dt>Printed</dt>
          <dd>{formatDateTime(ticket.printedAt)}</dd>
        </div>
        <div>
          <dt>Items</dt>
          <dd>{ticket.itemCount}</dd>
        </div>
      </dl>

      <div className="staff-order-print-items">
        {ticket.items.map((item, index) => (
          <article key={order.items[index].id} className="staff-order-print-item">
            <div className="staff-order-print-item-main">
              <strong>{item.quantity}x</strong>
              {item.quantity === 0 ? <del>{item.name}</del> : <span>{item.name}</span>}
            </div>

            {item.refundLabel && <strong>{item.refundLabel}</strong>}
            {item.optionGroups.length > 0 ? (
              <div className="staff-order-print-options">
                {item.optionGroups.map((group, groupIndex) => (
                  <div key={groupIndex}>
                    <strong>{group.groupName}</strong>
                    <span>{group.options.join(', ')}</span>
                  </div>
                ))}
              </div>
            ) : null}

            {item.note ? (
              <p className="staff-order-print-note">
                <strong>Item note:</strong> {item.note}
              </p>
            ) : null}
          </article>
        ))}
      </div>

      {ticket.orderNote ? (
        <section className="staff-order-print-order-note">
          <strong>Order note</strong>
          <p>{ticket.orderNote}</p>
        </section>
      ) : null}
    </section>
  )
}

function formatDateTime(value: string | Date) {
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(value instanceof Date ? value : new Date(value))
}
