import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Armchair, Building2, CalendarDays, CalendarClock, Pencil, Plus, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { completeSquareConnection, deleteRestaurant, getRestaurantPage, getRestaurants, refreshRestaurantStripeStatus, type Restaurant } from '@/api/auth'
import { useAuth } from '@/auth/AuthContext'
import { RestaurantTablesPanel } from '@/components/admin/RestaurantTablesPanel'
import { buildTakeawayPublicUrl } from '@/lib/publicUrls'
import { publishOperationalStatusInvalidated } from '@/lib/operationalNotifications'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { RestaurantOpeningHoursPanel, RestaurantSpecialCalendarPanel } from '@/components/restaurant/openingHours'
import { usePrimaryRestaurant } from '@/components/admin/usePrimaryRestaurant'
import { DirectoryChips, DirectoryError, DirectoryFilters, DirectoryPager, DirectorySearch, DirectorySort, FilterSelect, RefreshDirectory } from '@/components/admin/directory/DirectoryControls'
import { option, useDirectoryParams, useDirectoryRequest, usePageBounds } from '@/components/admin/directory/useDirectory'
import { PublicOrderingLink } from '@/components/admin/directory/PublicOrderingLink'
import { VenueWeek } from '@/components/admin/directory/VenueWeek'
import { RestaurantEditor } from '@/components/admin/directory/RestaurantEditor'
import { VenueCard, type VenueAction } from '@/components/admin/directory/VenueCard'
import { RestaurantDeleteAction, VenueDetails } from '@/components/admin/directory/VenueDetails'
import { RestaurantPaymentsDialog } from '@/components/admin/directory/VenuePayments'
import venueSign from '@/assets/venue-sign.svg'
import 'flag-icons/css/flag-icons.min.css'
import '@/styles/venues.css'

type RestaurantAdminTab = 'restaurants' | 'tables' | 'hours' | 'calendar'

const views = [
  { value: 'restaurants', label: 'Restaurants', icon: Building2 },
  { value: 'hours', label: 'Hours', icon: CalendarClock },
  { value: 'calendar', label: 'Calendar', icon: CalendarDays },
  { value: 'tables', label: 'Tables', icon: Armchair },
] as const
const localViews = [views[3], views[1], views[2], views[0]]
const sortKeys = ['name', 'status', 'currency', 'created'] as const
const statusLabels = { all: 'All statuses', active: 'Active', inactive: 'Inactive' }
type Modal = { action: 'create' } | { action: Exclude<VenueAction, 'payments'>; restaurant: Restaurant }

export function AdminRestaurantsPage() {
  const { user } = useAuth()
  const isPlatformOwner = user?.roles.includes('PlatformOwner') ?? false
  const dir = useDirectoryParams(true)
  const { params: searchParams, page, pageSize, direction, query, change: updateUrlState, filter } = dir
  const restaurantTabOrder = isPlatformOwner ? views : localViews
  const defaultRestaurantTab = restaurantTabOrder[0].value
  const activeRestaurantTabValue = option(searchParams.get('section'), views.map((view) => view.value), defaultRestaurantTab)
  const directory = activeRestaurantTabValue === 'restaurants'
  const selectedRestaurantId = searchParams.get('restaurant') ?? ''
  const selectedCalendarDate = searchParams.get('date') ?? ''
  const selectedCalendarMonth = searchParams.get('month') ?? ''
  const paymentsId = searchParams.get('payments')
  const setup = searchParams.get('setup')
  const [modal, setModal] = useState<Modal | null>(null)
  const previousTrigger = useRef<HTMLButtonElement | null>(null)
  const [hoursDirty, setHoursDirty] = useState(false)
  const [calendarDirty, setCalendarDirty] = useState(false)
  const [pendingRestaurantSection, setPendingRestaurantSection] = useState<RestaurantAdminTab | null>(null)
  const paymentReturnHandledRef = useRef('')
  const sort = option(searchParams.get('sort'), sortKeys, 'name')
  const status = option(searchParams.get('status'), ['all', 'active', 'inactive'] as const, 'all')
  const currency = searchParams.get('currency') || 'all'
  const read = useMemo(() => !directory ? null : () => getRestaurantPage({
    page, pageSize, search: query || undefined, sortDirection: direction, sortBy: sort === 'created' ? 'createdAt' : sort,
    isActive: status === 'all' ? undefined : status === 'active',
    currency: currency === 'all' ? undefined : currency,
  }), [currency, direction, directory, page, pageSize, query, sort, status])
  const list = useDirectoryRequest(read)
  const options = useDirectoryRequest(getRestaurants)
  const { load: loadRestaurants, data } = list
  const { load: loadRestaurantOptions, loading: optionsLoading } = options
  const allRestaurants = options.data ?? []
  const { primaryRestaurant, choose } = usePrimaryRestaurant(isPlatformOwner ? user?.id : undefined, allRestaurants)
  usePageBounds(dir, data?.totalPages)
  const payments = data?.items.find((r) => r.id === paymentsId) ?? allRestaurants.find((r) => r.id === paymentsId)
  const currencies = [...new Set([...allRestaurants.map((r) => r.currency), ...(currency !== 'all' ? [currency] : [])])].sort()
  const chips = [
    status !== 'all' && { label: statusLabels[status], remove: () => filter({ status: null }) },
    currency !== 'all' && { label: currency, remove: () => filter({ currency: null }) },
  ]
  const reset = () => filter({ status: null, currency: null, q: null })
  const solo = allRestaurants.length === 1 && data?.totalItems === 1 && data.items[0]?.id === allRestaurants[0].id
    && !dir.search && !query && !chips.some(Boolean) && !list.error && !options.error ? data.items[0] : null

  const commitRestaurantSection = (nextSection: RestaurantAdminTab) => {
    updateUrlState({
      section: nextSection === defaultRestaurantTab ? null : nextSection,
    }, false)
  }

  const changeRestaurantSection = (nextSection: RestaurantAdminTab) => {
    const leavingUnsavedHours = activeRestaurantTabValue === 'hours' && hoursDirty
    const leavingUnsavedCalendar = activeRestaurantTabValue === 'calendar' && calendarDirty

    if (leavingUnsavedHours || leavingUnsavedCalendar) {
      setPendingRestaurantSection(nextSection)
      return
    }

    commitRestaurantSection(nextSection)
  }

  const refreshRestaurantData = useCallback(async () => {
    await Promise.all([loadRestaurants(), loadRestaurantOptions()])
  }, [loadRestaurantOptions, loadRestaurants])

  useEffect(() => {
    const squareState = searchParams.get('state')
    if (squareState?.startsWith('df_sq_')) {
      if (paymentReturnHandledRef.current === squareState) return
      paymentReturnHandledRef.current = squareState
      const code = searchParams.get('code')
      const clear = { state: null, code: null, error: null, error_description: null, response_type: null }
      updateUrlState(clear, true)
      if (!code || searchParams.has('error')) {
        toast.info('Square connection cancelled. Your payment settings are unchanged.')
        return
      }
      void completeSquareConnection(squareState, code).then(async settings => {
        updateUrlState({ ...clear, payments: settings.restaurantId, setup: 'Square' }, true)
        publishOperationalStatusInvalidated(settings.restaurantId)
        toast.success('Square connected', { description: 'Review the location for online payments.' })
        await refreshRestaurantData()
      }).catch((error: unknown) => {
        toast.error('Could not connect Square', {
          description: error instanceof Error ? error.message : 'Open Payments to start again.',
        })
      })
      return
    }
    const stripeConnectResult = searchParams.get('stripeConnect')
    const platformFeeResult = searchParams.get('platformFee')
    const restaurantId = searchParams.get('restaurantId')
    const returnKey = [stripeConnectResult, platformFeeResult, restaurantId].join(':')

    if ((!stripeConnectResult && !platformFeeResult) ||
        paymentReturnHandledRef.current === returnKey) {
      return
    }

    paymentReturnHandledRef.current = returnKey
    updateUrlState({ stripeConnect: null, platformFee: null, restaurantId: null })
    void (async () => {
      if (stripeConnectResult === 'return' && restaurantId) {
        try {
          await refreshRestaurantStripeStatus(restaurantId)
          await refreshRestaurantData()
          publishOperationalStatusInvalidated(restaurantId)
          toast.success('Stripe account status updated')
        } catch (returnError) {
          toast.error('Stripe setup returned, but status refresh failed', {
            description: returnError instanceof Error ? returnError.message : 'Open Payments and refresh again.',
          })
        }
      } else if (stripeConnectResult === 'refresh') {
        toast.info('The Stripe setup link expired. Open Payments and continue setup with a new link.')
      } else if (platformFeeResult === 'success') {
        toast.success('Platform fee payment submitted. Stripe confirmation may take a moment.')
        await refreshRestaurantData()
      } else if (platformFeeResult === 'cancelled') {
        toast.info('Platform fee checkout was cancelled. No charge was made.')
      }
    })()
  }, [refreshRestaurantData, searchParams, updateUrlState])

  function updateRestaurantInState(updated: Restaurant) {
    options.update((restaurants) => restaurants.map((r) => r.id === updated.id ? updated : r))
  }

  function open(action: VenueAction, restaurant: Restaurant, trigger: HTMLButtonElement) {
    previousTrigger.current = trigger
    if (action === 'payments') updateUrlState({ payments: restaurant.id }, false)
    else setModal({ action, restaurant })
  }

  function close() {
    if (paymentsId) updateUrlState({ payments: null, setup: null })
    setModal(null)
    const trigger = previousTrigger.current
    previousTrigger.current = null
    requestAnimationFrame(() => trigger?.focus({ preventScroll: true }))
  }

  const handleDelete = async (restaurant: Restaurant) => {
    try {
      const response = await deleteRestaurant(restaurant.id)
      toast.success('Restaurant deleted', { description: response.message })
      close()
      await refreshRestaurantData()
    } catch (deleteError) {
      toast.error('Could not delete restaurant', {
        description: deleteError instanceof Error ? deleteError.message : 'The request failed.',
      })
    }
  }

  return (
    <main className="content-grid dir-page venues-page">
      <header className="workspace-heading">
        <h1><img src={venueSign} alt="" />Restaurants</h1>
        {directory && <div className="workspace-heading-actions">
          {isPlatformOwner && (
            <Button className="dir-new" aria-label="Create restaurant" title="Create restaurant" onClick={(event) => {
              previousTrigger.current = event.currentTarget
              setModal({ action: 'create' })
            }}><Plus /><span>Create restaurant</span></Button>
          )}
          {solo && !isPlatformOwner && (
            <Button className="dir-new" aria-label="Edit restaurant" title="Edit restaurant"
              onClick={(event) => open('edit', solo, event.currentTarget)}><Pencil /><span>Edit restaurant</span></Button>
          )}
          <RefreshDirectory busy={list.busy || options.busy} onClick={() => {
            void list.refresh('Restaurant directory')
            void options.load()
          }} />
        </div>}
      </header>
      <Tabs value={activeRestaurantTabValue} onValueChange={(value) => changeRestaurantSection(value as RestaurantAdminTab)}
        className="dir-tabs" activationMode="manual">
        <div className="dir-navigation" tabIndex={-1} data-directory-start>
          <TabsList className="dir-views" variant="line" aria-label="Restaurant management sections">
            {restaurantTabOrder.map(({ value, label, icon: Icon }) => (
              <TabsTrigger key={value} value={value}><Icon /><span>{label}</span></TabsTrigger>
            ))}
          </TabsList>
          {directory && !solo && <div className="dir-tools">
            <DirectorySearch label="Search restaurants" placeholder="Find a restaurant" value={dir.search} onChange={dir.setSearch} />
            <DirectorySort label="Sort restaurants" choices={{ name: 'Name', status: 'Status', currency: 'Currency', created: 'Created' }}
              value={sort} direction={direction} onChange={(sort, direction) => filter({ sort, direction })} />
            <DirectoryFilters subject="restaurants" chips={chips} onReset={reset}>
              <FilterSelect label="Status" value={status} choices={statusLabels} onChange={(v) => filter({ status: v === 'all' ? null : v })} />
              <FilterSelect label="Currency" value={currency} choices={{ all: 'All currencies', ...Object.fromEntries(currencies.map((c) => [c, c])) }}
                onChange={(v) => filter({ currency: v === 'all' ? null : v })} />
            </DirectoryFilters>
          </div>}
        </div>
        <DirectoryError error={options.error} onRetry={() => void options.load()} busy={options.busy}>Restaurant options unavailable.</DirectoryError>
        {paymentsId && !payments && !list.busy && !options.busy && !options.error && (
          <div className="dir-error" role="alert">This restaurant is unavailable.
            <Button variant="outline" onClick={close}>Dismiss</Button>
          </div>
        )}
        <TabsContent value="restaurants" className="dir-content">
          <DirectoryChips chips={chips} onReset={reset} />
          <DirectoryError error={list.error} onRetry={() => void list.load()} busy={list.busy}>
            {data && 'Showing the last available results.'}
          </DirectoryError>
          {list.loading && <div role="status" className="dir-pending"><RefreshCw className="spinner" />Loading restaurants…</div>}
          {data && (data.items.length ? (
            <div className={solo ? 'venue-grid venue-overview' : 'venue-grid'} aria-busy={list.busy || dir.typing}>
              {data.items.map((restaurant) => (
                <VenueCard key={restaurant.id} restaurant={restaurant} primary={isPlatformOwner && primaryRestaurant?.id === restaurant.id}
                  platform={isPlatformOwner} disabled={list.readOnly || dir.typing}
                  onPrimary={() => {
                    if (choose(restaurant.id)) toast.success(restaurant.name + ' is now your dashboard primary')
                  }}
                  onSection={(section) => updateUrlState({ section, restaurant: restaurant.id }, false)}
                  onAction={(action, trigger) => open(action, restaurant, trigger)} />
              ))}
              {solo && <>
                <VenueWeek restaurant={solo}
                  onReview={() => updateUrlState({ section: 'hours', restaurant: solo.id }, false)}
                  onSelectDate={(date) => updateUrlState({ section: 'calendar', restaurant: solo.id, date, month: date.slice(0, 7) }, false)} />
                <PublicOrderingLink title={solo.name + ' takeaway menu'} url={buildTakeawayPublicUrl(solo.id)} />
              </>}
            </div>
          ) : (
            <div className="dir-empty">
              <img src={venueSign} alt="" />
              {query || chips.some(Boolean)
                ? <><h2>No matching restaurants</h2><Button variant="outline" onClick={reset}>Clear filters</Button></>
                : <h2>No restaurants yet</h2>}
            </div>
          ))}
          {data && !solo && <DirectoryPager params={dir} total={data.totalItems} pages={data.totalPages} subject="Restaurants" disabled={list.busy || dir.typing} />}
        </TabsContent>
        <TabsContent value="tables" className="dir-content">
          <RestaurantTablesPanel
            restaurants={allRestaurants}
            restaurantsLoading={optionsLoading}
            canSelectRestaurant={isPlatformOwner}
            selectedRestaurantId={selectedRestaurantId}
            onSelectedRestaurantIdChange={(restaurantId) => updateUrlState({ restaurant: restaurantId }, false)}
          />
        </TabsContent>

        <TabsContent value="hours" className="dir-content">
          <RestaurantOpeningHoursPanel
            restaurants={allRestaurants}
            restaurantsLoading={optionsLoading}
            canSelectRestaurant={isPlatformOwner}
            onSaved={refreshRestaurantData}
            onRestaurantUpdated={updateRestaurantInState}
            selectedRestaurantId={selectedRestaurantId}
            onSelectedRestaurantIdChange={(restaurantId) => updateUrlState({ restaurant: restaurantId }, false)}
            onDirtyChange={setHoursDirty}
          />
        </TabsContent>

        <TabsContent value="calendar" className="dir-content">
          <RestaurantSpecialCalendarPanel
            restaurants={allRestaurants}
            restaurantsLoading={optionsLoading}
            canSelectRestaurant={isPlatformOwner}
            onSaved={refreshRestaurantData}
            onRestaurantUpdated={updateRestaurantInState}
            selectedRestaurantId={selectedRestaurantId}
            onSelectedRestaurantIdChange={(restaurantId) => updateUrlState({ restaurant: restaurantId }, false)}
            selectedDateKey={selectedCalendarDate}
            onSelectedDateKeyChange={(date) => updateUrlState({ date, month: date.slice(0, 7) }, false)}
            monthKey={selectedCalendarMonth}
            onMonthKeyChange={(month) => updateUrlState({ month }, false)}
            onDirtyChange={setCalendarDirty}
          />
        </TabsContent>
      </Tabs>
      {payments && <RestaurantPaymentsDialog key={payments.id} restaurant={payments} isPlatformOwner={isPlatformOwner}
        canChooseProvider={isPlatformOwner || !!user?.roles.includes('RestaurantOwner')}
        setupProvider={setup === 'Square' || setup === 'Stripe' ? setup : undefined}
        onSetupChange={provider => updateUrlState({ setup: provider }, true)}
        open onOpenChange={(next) => { if (!next) close() }} onUpdated={async () => {
          await refreshRestaurantData()
          publishOperationalStatusInvalidated(payments.id)
        }} />}
      {modal && !paymentsId && (
        modal.action === 'edit' || modal.action === 'create'
          ? <RestaurantEditor restaurant={modal.action === 'edit' ? modal.restaurant : undefined} onSaved={refreshRestaurantData} onClose={close} />
          : modal.action === 'delete'
            ? isPlatformOwner && <RestaurantDeleteAction restaurant={modal.restaurant} onDelete={handleDelete} onClose={close} />
            : <VenueDetails restaurant={modal.restaurant} access={modal.action === 'access'} onClose={close}
                onEdit={() => setModal({ action: 'edit', restaurant: modal.restaurant })} />
      )}
      <AlertDialog
        open={pendingRestaurantSection !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPendingRestaurantSection(null)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unsaved schedule changes</AlertDialogTitle>
            <AlertDialogDescription>
              You have unsaved changes in this restaurant schedule. Keep editing to save them, or discard them and continue to the selected section.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const nextSection = pendingRestaurantSection
                setPendingRestaurantSection(null)
                setHoursDirty(false)
                setCalendarDirty(false)
                if (nextSection) {
                  commitRestaurantSection(nextSection)
                }
              }}
            >
              Discard and continue
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  )
}
