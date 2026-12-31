import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { WorkspaceSidebar } from './WorkspaceNavigation'
import { WorkspaceHeader } from './WorkspaceHeader'
import '../styles/workspace.css'
import { useAuth } from '../auth/AuthContext'
import { adminRoles } from '../auth/postLoginDestination'
import { buildBillingNotice } from '@/lib/billingNotice'
import { buildRefundOwedNotice } from '@/lib/refundOwedNotice'
import { buildRefundQueueNotice } from '@/lib/refundQueueNotice'
import {
  OperationalNotificationBanner,
  sortOperationalNotices,
  type OperationalNotice,
} from '../components/OperationalNotificationCenter'
/**
 * Lazily, because it lives in the staff orders page and a static import pulled that whole page —
 * the thermal-printer driver, the QZ transport, every settings panel — into the entry chunk, for
 * every visitor including a customer opening a menu. The dialog is behind a button only staff can
 * see, so the wait is theirs and it is a click long.
 */
const PrinterSettingsDialog = lazy(() =>
  import('../pages/StaffOrdersPage').then((module) => ({ default: module.PrinterSettingsDialog })))
import { useRestaurantPrinting } from '../printing/RestaurantPrintingContext'
import {
  subscribeOperationalSuccess,
  type OperationalSuccessEvent,
} from '../lib/operationalNotifications'

const consoleRoles = ['PlatformOwner', 'RestaurantOwner', 'Admin', 'Staff']

export function AppLayout() {
  const { hasAnyRole } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean | null>(null)
  const [recentSuccesses, setRecentSuccesses] = useState<OperationalSuccessEvent[]>([])
  const [visibleSuccessIds, setVisibleSuccessIds] = useState<Set<string>>(() => new Set())
  const [dismissedBannerIds, setDismissedBannerIds] = useState<Set<string>>(() => new Set())
  const successTimersRef = useRef<number[]>([])
  const printing = useRestaurantPrinting()
  const canUseAdminTools = hasAnyRole(adminRoles)
  const canUseStaffOrders = hasAnyRole(consoleRoles)
  const isStaffOrdersArea = location.pathname.startsWith('/staff/')
  const collapsed = sidebarCollapsed ?? isStaffOrdersArea
  const selectedPrintRestaurant = printing.printRestaurants.find(
    (restaurant) => restaurant.id === printing.activeRestaurantId,
  )

  const operationalNotices = useMemo<OperationalNotice[]>(() => {
    if (!canUseStaffOrders) return []

    const notices: OperationalNotice[] = []
    const paymentRestaurants = printing.isPlatformOwner && !printing.activeRestaurantId
      ? printing.printRestaurants
          .filter((restaurant) => restaurant.isActive && restaurant.onlinePaymentsEnabled !== true)
          .map((restaurant) => ({
            id: restaurant.id,
            name: restaurant.name,
            provider: restaurant.onlinePaymentProvider ?? 'Stripe',
            stripeConnectStatus: restaurant.stripeConnectStatus ?? 'NotConnected',
            onlinePaymentsEnabled: restaurant.onlinePaymentsEnabled === true,
          }))
      : printing.activeRestaurantOperations
        ? [{
            id: printing.activeRestaurantOperations.id,
            name: printing.activeRestaurantOperations.name,
            provider: printing.activeRestaurantOperations.onlinePaymentProvider ?? 'Stripe',
            stripeConnectStatus: printing.activeRestaurantOperations.stripeConnectStatus,
            onlinePaymentsEnabled: printing.activeRestaurantOperations.onlinePaymentsEnabled,
          }]
        : []

    paymentRestaurants.forEach((restaurant) => {
      if (restaurant.onlinePaymentsEnabled) return
      const statusMessage = restaurant.provider === 'Square'
        ? 'Square cannot accept online payments. Check the connected seller and location in payment settings.'
        : restaurant.stripeConnectStatus === 'Restricted'
        ? 'Stripe has restricted this account, so Online payment is disabled until the required details are resolved.'
        : restaurant.stripeConnectStatus === 'OnboardingIncomplete'
          ? 'Stripe setup is incomplete, so Online payment is disabled until onboarding is finished.'
          : 'Connect Stripe or Square to enable online payments.'
      const canOpenPaymentSettings = canUseAdminTools

      notices.push({
        id: `payment-setup-${restaurant.id}`,
        severity: 'error',
        title: `${restaurant.name}: Online payment unavailable`,
        message: statusMessage,
        actionLabel: canOpenPaymentSettings ? 'Open payment settings' : undefined,
        onAction: canOpenPaymentSettings
          ? () => navigate(`/admin/restaurants?section=restaurants&q=${encodeURIComponent(restaurant.name)}&payments=${restaurant.id}`)
          : undefined,
      })
    })

    if (
      printing.settings.mode === 'qz-tray'
      && printing.settings.autoPrintNewOrders
      && printing.qzConnectionStatus !== 'connected'
      && printing.qzConnectionStatus !== 'checking'
    ) {
      notices.push({
        id: 'printer-qz-disconnected',
        severity: 'warning',
        title: 'Kitchen printer is not connected',
        message: 'Automatic printing is paused until QZ Tray reconnects. Orders can still be accepted manually.',
        actionLabel: 'Open printer settings',
        onAction: () => printing.setSettingsOpen(true),
      })
    }

    // FS-021. QZ can be connected while the printer is not: the websocket only reaches the desktop
    // app on this same machine. Without this, a shop whose printer has gone sees nothing wrong
    // until a paid order fails to produce a docket.
    if (
      printing.settings.mode !== 'print-bridge'
      && printing.settings.mode !== 'android-direct'
      && printing.settings.mode !== 'star-cloudprnt'
      && printing.settings.autoPrintNewOrders
      && printing.printerReadiness?.state === 'unreachable'
      && (printing.settings.mode !== 'qz-tray' || printing.qzConnectionStatus === 'connected')
    ) {
      notices.push({
        id: 'printer-unreachable',
        severity: 'error',
        title: 'Printer is not responding',
        message: `${printing.printerReadiness.detail}. Tickets will not print until this is fixed, `
          + 'even though the printing service is still connected.',
        actionLabel: 'Open printer settings',
        onAction: () => printing.setSettingsOpen(true),
      })
    }

    const unknownPrintJobs = printing.printJobs.unknownNeedsManualCheckCount ?? 0
    const failedPrintJobs = printing.printJobs.failedCount + printing.printJobs.deadLetterCount
    const attentionPrintJobs = unknownPrintJobs + failedPrintJobs
    if (attentionPrintJobs > 0) {
      notices.push({
        id: 'printer-failed-jobs',
        severity: 'warning',
        title: unknownPrintJobs > 0
          ? `${attentionPrintJobs} print ${attentionPrintJobs === 1 ? 'task needs' : 'tasks need'} attention (${unknownPrintJobs} to check)`
          : `${failedPrintJobs} print ${failedPrintJobs === 1 ? 'task needs' : 'tasks need'} attention`,
        message: unknownPrintJobs > 0
          ? 'Check the physical printer before reprinting tickets with unknown delivery status.'
          : 'One or more kitchen tickets were not printed successfully.',
        actionLabel: 'Review print tasks',
        // Lands on the task list itself. Opening the settings dialog alone put people in front of a
        // collapsed section and no sign the thing they came for was inside it.
        onAction: () => printing.openPrintTasks(),
      })
    }

    // Only the roles that can answer one. Approving is AdminApi — PlatformOwner, RestaurantOwner
    // and Admin — so telling a Staff member that three refunds are waiting hands them an alarm and
    // no way to silence it, and teaches everyone that the bell holds things you cannot act on.
    if (canUseAdminTools) {
      // Read from the same two places the payment warnings are: the platform owner is assigned to
      // no restaurant, so their single-restaurant record is always empty and the list is the only
      // thing that knows. Named per restaurant so an owner watching several is told which one.
      const refundQueues = printing.isPlatformOwner && !printing.activeRestaurantId
        ? printing.printRestaurants
            .filter((restaurant) => restaurant.isActive)
            .map((restaurant) => ({
              id: restaurant.id,
              name: restaurant.name,
              count: restaurant.pendingRefundRequestCount ?? 0,
              oldest: restaurant.oldestPendingRefundRequestAt ?? null,
              owedCount: restaurant.refundOwedCount ?? 0,
              owedAmountCents: restaurant.refundOwedAmountCents ?? 0,
              owedOldest: restaurant.oldestRefundOwedAt ?? null,
              currency: restaurant.currency,
            }))
        : printing.activeRestaurantOperations
          ? [{
              id: printing.activeRestaurantOperations.id,
              name: printing.activeRestaurantOperations.name,
              count: printing.activeRestaurantOperations.pendingRefundRequestCount,
              oldest: printing.activeRestaurantOperations.oldestPendingRefundRequestAt,
              owedCount: printing.activeRestaurantOperations.refundOwedCount ?? 0,
              owedAmountCents: printing.activeRestaurantOperations.refundOwedAmountCents ?? 0,
              owedOldest: printing.activeRestaurantOperations.oldestRefundOwedAt ?? null,
              currency: printing.activeRestaurantOperations.billing?.currency ?? null,
            }]
          : []

      refundQueues.forEach((queue) => {
        const pendingRefunds = buildRefundQueueNotice(queue.count, queue.oldest)
        if (pendingRefunds) notices.push({
          id: `refund-requests-pending-${queue.id}`,
          severity: pendingRefunds.severity,
          title: refundQueues.length > 1
            ? `${queue.name}: ${pendingRefunds.title}`
            : pendingRefunds.title,
          message: pendingRefunds.message,
          actionLabel: 'Review refund requests',
          onAction: () => navigate(
            `/admin/payments?view=requests&requestStatus=Pending&restaurant=${queue.id}`,
          ),
        })

        // Separate from the queue above on purpose. That one is customers who asked; this one is
        // customers who were never told, and folding them into a single number would let the
        // quieter, worse case hide inside the busier one.
        const owed = buildRefundOwedNotice(
          queue.owedCount,
          queue.owedAmountCents,
          queue.owedOldest,
          queue.currency,
        )
        if (owed) notices.push({
          id: `refund-owed-${queue.id}`,
          severity: owed.severity,
          title: refundQueues.length > 1
            ? `${queue.name}: ${owed.title}`
            : owed.title,
          message: owed.message,
          // Lands on the orders these are, not on the refund request list — there are no requests
          // to review here, which is the whole difficulty.
          actionLabel: 'Review these orders',
          onAction: () => navigate(
            `/staff/orders?queue=closed&restaurant=${queue.id}`,
          ),
        })
      })
    }

    // Read from the same two places the payment warnings are, for the same reason: the platform
    // owner is assigned to no restaurant, so their own operations record is always empty and the
    // restaurants list is the only thing that knows.
    if (canUseAdminTools) {
      const billingSources = printing.isPlatformOwner && !printing.activeRestaurantId
        ? printing.printRestaurants
            .filter((restaurant) => restaurant.isActive)
            .map((restaurant) => ({
              id: restaurant.id,
              name: restaurant.name,
              billing: restaurant.billing ?? null,
            }))
        : printing.activeRestaurantOperations
          ? [{
              id: printing.activeRestaurantOperations.id,
              name: printing.activeRestaurantOperations.name,
              billing: printing.activeRestaurantOperations.billing,
            }]
          : []

      billingSources.forEach((source) => {
        const notice = buildBillingNotice(
          source.billing,
          billingSources.length > 1 ? source.name : null,
        )
        if (!notice) return

        notices.push({
          id: `platform-billing-${source.id}`,
          severity: notice.severity,
          title: notice.title,
          message: notice.message,
          actionLabel: 'Open billing',
          // Carries which restaurant. The platform owner is assigned to none, so a bare link would
          // send them from a warning naming one shop to a page that says it knows of no shop.
          onAction: () => navigate(`/admin/billing?restaurantId=${source.id}`),
        })
      })
    }

    if (printing.printStationLeaseHeld) {
      notices.push({
        id: 'printer-station-standby',
        severity: 'warning',
        title: 'This print station is standing by',
        message: 'Another browser tab or computer owns automatic printing for this restaurant.',
        actionLabel: 'Open printer settings',
        onAction: () => printing.setSettingsOpen(true),
      })
    }

    return notices
  }, [
    canUseAdminTools,
    canUseStaffOrders,
    navigate,
    printing,
  ])

  const successNotices = useMemo<OperationalNotice[]>(() => recentSuccesses.map((event) => ({
    id: event.id,
    severity: 'success',
    title: event.title,
    message: event.message,
    createdAt: event.createdAt,
  })), [recentSuccesses])
  const allOperationalNotices = useMemo(
    () => sortOperationalNotices([...operationalNotices, ...successNotices]),
    [operationalNotices, successNotices],
  )
  const bannerNotice = useMemo(() => sortOperationalNotices([
    ...operationalNotices,
    ...successNotices.filter((notice) => visibleSuccessIds.has(notice.id)),
  ]).find((notice) => !dismissedBannerIds.has(notice.id)), [
    dismissedBannerIds,
    operationalNotices,
    successNotices,
    visibleSuccessIds,
  ])

  useEffect(() => {
    const unsubscribe = subscribeOperationalSuccess((event) => {
      setRecentSuccesses((current) => [event, ...current].slice(0, 8))
      setVisibleSuccessIds((current) => new Set(current).add(event.id))
      const timer = window.setTimeout(() => {
        setVisibleSuccessIds((current) => {
          const next = new Set(current)
          next.delete(event.id)
          return next
        })
      }, 6_000)
      successTimersRef.current.push(timer)
    })

    return () => {
      unsubscribe()
      successTimersRef.current.forEach((timer) => window.clearTimeout(timer))
      successTimersRef.current = []
    }
  }, [])

  useEffect(() => {
    // Drops dismissals for notices that are no longer active. One extra render on mount, not a stale value.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDismissedBannerIds((current) => {
      const activeIds = new Set(operationalNotices.map((notice) => notice.id))
      const next = new Set([...current].filter((id) => activeIds.has(id)))
      return next.size === current.size ? current : next
    })
  }, [operationalNotices])

  return (
    <div
      className={canUseStaffOrders ? 'app-shell console-shell' : 'app-shell account-shell'}
      data-collapsed={canUseStaffOrders && collapsed}
      data-service={isStaffOrdersArea}
    >
      <a href="#workspace-content" className="workspace-skip">Skip to content</a>
      {canUseStaffOrders && (
        <WorkspaceSidebar collapsed={collapsed} onToggle={() => setSidebarCollapsed(!collapsed)} />
      )}
      <WorkspaceHeader consoleAccess={canUseStaffOrders} notices={allOperationalNotices} />
      <div id="workspace-content" className="workspace-body" tabIndex={-1}>
        {bannerNotice && (
          <OperationalNotificationBanner
            notice={bannerNotice}
            onDismiss={() => setDismissedBannerIds((current) => new Set(current).add(bannerNotice.id))}
          />
        )}
        <Outlet />
      </div>

      {canUseStaffOrders && (
        <Suspense fallback={null}>
          <PrinterSettingsDialog
            open={printing.settingsOpen}
            kitchenSettings={printing.settings}
            frontCounterSettings={printing.frontCounterSettings}
            printJobs={printing.printJobs}
            printJobsLoading={printing.printJobsLoading}
            onOpenChange={printing.setSettingsOpen}
            onKitchenSettingsChange={printing.updateSettings}
            onFrontCounterSettingsChange={printing.updateFrontCounterSettings}
            onRefreshPrintJobs={() => void printing.refreshPrintJobs(true)}
            onRetryPrintJob={(jobId) => void printing.retryQueuedPrint(jobId)}
            onResolvePrintJob={(jobId, action, options) => void printing.resolveQueuedPrint(jobId, action, options)}
            onPrintTestTicket={(target) => void printing.printTestTicket(
              target,
              selectedPrintRestaurant?.name ?? 'DineFlow',
            )}
            showPrintTasks={printing.printTasksRequested}
            onPrintTasksShown={printing.acknowledgePrintTasksRequest}
            printerReadiness={printing.printerReadiness}
            lastSuccessfulPrintAt={printing.lastSuccessfulPrintAt}
            onCheckPrinterReadiness={printing.checkPrinterReadiness}
            showPrintRestaurantSelector={printing.isPlatformOwner}
            printRestaurants={printing.printRestaurants}
            activePrintRestaurantId={printing.activeRestaurantId}
            onPrintRestaurantChange={printing.setPlatformRestaurantId}
          />
        </Suspense>
      )}
    </div>
  )
}
