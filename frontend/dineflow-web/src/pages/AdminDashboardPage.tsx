import { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import { ArrowUpRight, ChefHat, MonitorSmartphone, RefreshCw, Store } from 'lucide-react'
import { RestaurantCombobox } from '../components/admin/RestaurantCombobox'
import { MetricCard } from '../components/dashboard/MetricCard'
import '../styles/dashboard.css'
import { Link } from 'react-router-dom'
import { useWorkspaceAnchor } from '@/layout/useWorkspaceAnchor'
import { toast } from 'sonner'
import {
  getAdminOrders,
  getAdminOrderSummary,
  getCurrentRestaurantTradingStatus,
  getRestaurants,
  type AdminOrder,
  type AdminOrderSummary,
  type AuthUser,
  type Restaurant,
  type RestaurantTradingStatus,
} from '../api/auth'
import { useAuth } from '../auth/AuthContext'
import { describeRevenue } from '../lib/revenueByCurrency'
import { Button } from '../components/ui/button'
import { RecentOrdersWidget } from '../components/dashboard/RecentOrdersWidget'
import { ServiceHoursWidget } from '../components/dashboard/ServiceHoursWidget'
import { RestaurantMenusWidget } from '../components/dashboard/RestaurantMenusWidget'
import {
  OrderingPauseControl,
  RestaurantOpeningHoursPanel,
  RestaurantSpecialCalendarPanel,
  RestaurantStatusBanner,
} from '../components/restaurant/openingHours'
import { DashboardCanvas } from '../components/dashboard/DashboardCanvas'
import { WatchedMenuItemsWidget } from '../components/dashboard/WatchedMenuItemsWidget'
import type { DashboardWidget } from '../components/dashboard/dashboardLayout'

const dashboardErrorToastId = 'dashboard-load-error'

function hasRole(user: AuthUser | null, role: string) {
  return Boolean(user?.roles.includes(role))
}

export function AdminDashboardPage() {
  const { user } = useAuth()
  // Drop the previous venue's data immediately if the account or its access changes.
  const scope = user && [user.id, user.restaurantId, ...user.roles.toSorted()].join(':')
  return <RestaurantDashboard key={scope} user={user} />
}

function RestaurantDashboard({ user }: { user: AuthUser | null }) {
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [orders, setOrders] = useState<AdminOrder[]>([])
  const [stats, setStats] = useState<AdminOrderSummary>({
    total: 0,
    activeKitchen: 0,
    paid: 0,
    pendingPayment: 0,
    failedPayment: 0,
    payable: 0,
    revenue: [],
  })
  const [restaurants, setRestaurants] = useState<Restaurant[]>([])
  const [tradingStatus, setTradingStatus] = useState<RestaurantTradingStatus | null>(null)
  const [loading, setLoading] = useState(true)
  useWorkspaceAnchor(loading)
  const [error, setError] = useState<string | null>(null)
  const loadInFlightRef = useRef(false)

  const isPlatformOwner = hasRole(user, 'PlatformOwner')
  const isStaff = hasRole(user, 'Staff') && !hasRole(user, 'Admin') && !hasRole(user, 'RestaurantOwner') && !isPlatformOwner
  const canLoadRestaurantDirectory = !isStaff
  // This preference belongs to the dashboard, independently of the physical print station.
  const preferenceKey = isPlatformOwner && user ? `dineflow.dashboard.primaryRestaurant.${user.id}` : null
  const [preferredId, setPreferredId] = useState(() => {
    try {
      return preferenceKey ? localStorage.getItem(preferenceKey) : null
    } catch {
      return null
    }
  })
  const [hoursDirty, setHoursDirty] = useState(false)
  const [calendarDirty, setCalendarDirty] = useState(false)

  const loadDashboard = useCallback(async (showToast = false) => {
    // Set synchronously in the handler: the disabled attribute only lands on the render that
    // follows the click, which left an ~86ms window for a second click to start a second load.
    if (loadInFlightRef.current) {
      return
    }

    loadInFlightRef.current = true
    setLoading(true)
    setError(null)

    try {
      const [loadedOrders, loadedStats] = await Promise.all([
        getAdminOrders({ pageSize: 5, sortBy: 'createdAt', sortDirection: 'desc' }),
        getAdminOrderSummary(),
      ])
      setOrders(loadedOrders.items)
      setStats(loadedStats)

      if (canLoadRestaurantDirectory) {
        const loadedRestaurants = await getRestaurants()
        setRestaurants(loadedRestaurants)
        setTradingStatus(null)
      } else {
        // Staff can't reach the admin restaurant API, so they get the read-only trading status.
        setRestaurants([])
        setTradingStatus(await getCurrentRestaurantTradingStatus().catch(() => null))
      }

      if (showToast) {
        setRefreshVersion((current) => current + 1)
        toast.success('Dashboard refreshed')
      }
    } catch (loadError) {
      const message = loadError instanceof Error ? loadError.message : 'Dashboard loading failed.'
      setError(message)
      // A fixed id: React mounts effects twice in development, and two identical toasts stacked up.
      toast.error('Could not load dashboard', { id: dashboardErrorToastId, description: message })
    } finally {
      loadInFlightRef.current = false
      setLoading(false)
    }
  }, [canLoadRestaurantDirectory])

  useEffect(() => {
    void Promise.resolve().then(() => loadDashboard())
  }, [loadDashboard])

  const availableRestaurants = useMemo(
    () => restaurants.filter((restaurant) => restaurant.isActive)
      .toSorted((first, second) => first.name.localeCompare(second.name)),
    [restaurants],
  )
  const primaryRestaurant = availableRestaurants.find((restaurant) => restaurant.id === preferredId)
    ?? availableRestaurants[0] ?? null
  const activeRestaurants = useMemo(() => {
    if (!primaryRestaurant) return []
    const others = availableRestaurants.filter((restaurant) => restaurant.id !== primaryRestaurant.id)
    return [primaryRestaurant, ...(isPlatformOwner ? others : [])]
  }, [availableRestaurants, isPlatformOwner, primaryRestaurant])
  // Schedule widgets can still open an inactive venue explicitly, e.g. before reopening it.
  const scheduleRestaurants = useMemo(() => isPlatformOwner && primaryRestaurant
    ? [primaryRestaurant, ...restaurants.filter((restaurant) => restaurant.id !== primaryRestaurant.id)]
    : restaurants, [isPlatformOwner, primaryRestaurant, restaurants])

  const choosePrimary = (restaurantId: string) => {
    if (!preferenceKey || restaurantId === preferredId) return
    if (restaurantId !== primaryRestaurant?.id && (hoursDirty || calendarDirty)
      && !window.confirm('Switch restaurants and discard unsaved opening hours or calendar changes?')) return

    setPreferredId(restaurantId)
    try {
      localStorage.setItem(preferenceKey, restaurantId)
    } catch {
      toast.warning('This browser could not save your restaurant choice. It only applies to this visit.')
    }
  }

  const scopedCurrency = activeRestaurants[0]?.currency || orders[0]?.currency || 'AUD'
  // Zeros after a failed load read as "a quiet day", which is the one thing they do not mean.
  const loadFailed = Boolean(error) && !loading
  const netRevenue = stats.revenue?.length ? `Net ${describeRevenue(stats.revenue)}`
    : stats.paid ? 'Revenue unavailable' : 'No paid orders'
  const metricsScopeLabel = isPlatformOwner ? 'Across all restaurants' : 'At this restaurant'
  // Admin roles get availability off the full entity; staff get it from the read-only endpoint.
  const dashboardAvailability = primaryRestaurant?.availability ?? tradingStatus?.availability ?? null
  const dashboardRestaurantName = primaryRestaurant?.name ?? tradingStatus?.name
  const recentOrders = useMemo(() => orders.slice(0, 5), [orders])
  const updateRestaurantInState = useCallback((restaurant: Restaurant) => {
    setRestaurants((current) =>
      current.map((item) => (item.id === restaurant.id ? restaurant : item)),
    )
  }, [])

  const canEditSchedule = canLoadRestaurantDirectory && restaurants.length > 0
  const dashboardWidgets = useMemo<DashboardWidget[]>(() => {
    // Registry order and the first allowed size define each widget's default placement.
    const registry: DashboardWidget[] = [
      {
        id: 'recent-orders',
        title: 'Recent orders',
        allowedSizes: [{ w: 1, h: 1 }, { w: 1, h: 2 }, { w: 2, h: 1 }],
        render: () => (
          <RecentOrdersWidget failed={loadFailed} isStaff={isStaff} recentOrders={recentOrders} loading={loading} />
        ),
      },
      isStaff ? {
        id: 'service-hours',
        title: 'Service hours',
        allowedSizes: [{ w: 1, h: 1 }, { w: 1, h: 2 }, { w: 2, h: 1 }],
        render: () => <ServiceHoursWidget restaurant={tradingStatus} loading={loading} />,
      } : {
        id: 'public-urls',
        title: isPlatformOwner ? 'Restaurant menus' : 'Menu & QR code',
        allowedSizes: [{ w: 1, h: 1 }, { w: 1, h: 2 }, { w: 2, h: 1 }],
        render: () => (
          <RestaurantMenusWidget
            key={primaryRestaurant?.id}
            failed={loadFailed}
            isPlatformOwner={isPlatformOwner}
            activeRestaurants={activeRestaurants}
            loading={loading}
          />
        ),
      },
    ]

    // The schedule editors and the menu watch list write through admin-only endpoints, so staff
    // never see them.
    if (canEditSchedule) {
      if (primaryRestaurant) {
        registry.push({
          id: 'watched-menu-items',
          title: 'Watched menu items',
          allowedSizes: [{ w: 2, h: 1 }, { w: 1, h: 1 }, { w: 1, h: 2 }],
          render: () => (
            <WatchedMenuItemsWidget
              key={primaryRestaurant.id}
              restaurantId={primaryRestaurant.id}
              restaurantName={primaryRestaurant.name}
              refreshVersion={refreshVersion}
              currency={primaryRestaurant.currency ?? scopedCurrency}
            />
          ),
        })
      }
      registry.push(
        {
          id: 'opening-hours',
          title: 'Opening hours',
          hasUnsavedChanges: hoursDirty,
          allowedSizes: [{ w: 2, h: 1 }, { w: 2, h: 2 }, { w: 1, h: 2 }],
          render: () => (
            <RestaurantOpeningHoursPanel
              key={primaryRestaurant?.id}
              restaurants={scheduleRestaurants}
              onDirtyChange={setHoursDirty}
              restaurantsLoading={loading}
              canSelectRestaurant={isPlatformOwner}
              onSaved={() => loadDashboard()}
              onRestaurantUpdated={updateRestaurantInState}
            />
          ),
        },
        {
          id: 'special-calendar',
          title: 'Special calendar',
          hasUnsavedChanges: calendarDirty,
          allowedSizes: [{ w: 2, h: 1 }, { w: 2, h: 2 }, { w: 1, h: 2 }],
          render: () => (
            <RestaurantSpecialCalendarPanel
              key={primaryRestaurant?.id}
              restaurants={scheduleRestaurants}
              onDirtyChange={setCalendarDirty}
              restaurantsLoading={loading}
              canSelectRestaurant={isPlatformOwner}
              onSaved={() => loadDashboard()}
              onRestaurantUpdated={updateRestaurantInState}
            />
          ),
        },
      )
    }

    return registry
  }, [
    activeRestaurants,
    hoursDirty,
    calendarDirty,
    canEditSchedule,
    isPlatformOwner,
    isStaff,
    loadDashboard,
    loadFailed,
    loading,
    primaryRestaurant,
    recentOrders,
    refreshVersion,
    scheduleRestaurants,
    scopedCurrency,
    tradingStatus,
    updateRestaurantInState,
  ])

  return (
    <main className="content-grid dashboard-page">
      <header className="workspace-heading" id="dashboard-summary">
        <div>
          <h1>Dashboard</h1>
          <p>{isPlatformOwner ? 'Order activity across all restaurants' : dashboardRestaurantName || 'Restaurant overview'}</p>
        </div>
        <div className="workspace-heading-actions">
          <Button type="button" variant="outline" onClick={() => void loadDashboard(true)} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : undefined} />
            {loading ? 'Refreshing' : 'Refresh'}
          </Button>
          <Button asChild>
            <Link to="/staff/orders"><ChefHat /> Staff orders <ArrowUpRight /></Link>
          </Button>
        </div>
      </header>
      {error && <p className="form-error">{error}</p>}

      <div className="dashboard-metrics-grid" aria-busy={loading}>
        <MetricCard loading={loading} unavailable={loadFailed} label="Total orders" value={stats.total} detail={metricsScopeLabel} tone="orders" />
        <MetricCard loading={loading} unavailable={loadFailed} label="In progress" value={stats.activeKitchen} detail="Pending to ready" tone="kitchen" />
        <MetricCard loading={loading} unavailable={loadFailed} label="Paid orders" value={stats.paid} detail={netRevenue} tone="paid" />
        <MetricCard loading={loading} unavailable={loadFailed} label="Pending payments" value={stats.pendingPayment}
          detail={`${stats.payable} payable · ${stats.failedPayment} failed`} tone="payment" />
      </div>

      {(isPlatformOwner || dashboardAvailability || (primaryRestaurant && canLoadRestaurantDirectory)) && (
        <div className="dashboard-service-status">
          {isPlatformOwner && (
            <div className="dashboard-primary" id="primary-restaurant">
              <div className="dashboard-primary-label">
                <span><Store size={19} aria-hidden="true" /></span>
                <div>
                  <h2>Primary restaurant</h2>
                  <p id="dashboard-primary-hint">
                    {error && !restaurants.length ? 'Refresh to load your restaurants.'
                      : !loading && !primaryRestaurant ? 'No active restaurants available.'
                      : preferredId && primaryRestaurant && preferredId !== primaryRestaurant.id
                        ? 'Your previous restaurant is unavailable. Choose an active restaurant.'
                        : 'Saved here. Printing is separate.'}
                  </p>
                </div>
              </div>
              <RestaurantCombobox
                compact
                aria-label="Primary restaurant"
                aria-describedby="dashboard-primary-hint"
                value={primaryRestaurant?.id ?? ''}
                restaurants={availableRestaurants}
                loading={loading && !restaurants.length}
                disabled={loading || !primaryRestaurant}
                onValueChange={choosePrimary}
              />
            </div>
          )}
          <RestaurantStatusBanner
            availability={dashboardAvailability}
            timezone={primaryRestaurant?.timezone ?? tradingStatus?.timezone}
          />
          {isStaff && (
            <Button variant="secondary" asChild>
              <Link to="/staff/front-counter"><MonitorSmartphone /> Front counter <ArrowUpRight /></Link>
            </Button>
          )}
          {primaryRestaurant && canLoadRestaurantDirectory && (
            <OrderingPauseControl
              key={primaryRestaurant.id}
              restaurant={primaryRestaurant}
              onRestaurantUpdated={updateRestaurantInState}
            />
          )}
        </div>
      )}

      <DashboardCanvas
        key={user?.id ?? 'anonymous'}
        widgets={dashboardWidgets}
        storageScope={user?.id ?? 'anonymous'}
      />
    </main>
  )
}
