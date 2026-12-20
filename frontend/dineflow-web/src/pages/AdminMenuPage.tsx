import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Layers3, Plus, RefreshCw, SearchX, Store, Utensils } from 'lucide-react'
import { deleteMenuCategory, deleteMenuItem, getRestaurants, type Restaurant } from '@/api/auth'
import { RestaurantCombobox } from '@/components/admin/RestaurantCombobox'
import { MenuCategoryEditor } from '@/components/admin/menu/MenuCategoryEditor'
import { MenuItemEditor } from '@/components/admin/menu/MenuItemEditor'
import { clearFilters, readFilters, type CatalogFilters } from '@/components/admin/menu/catalogFilters'
import { MenuToolbar, MenuStates } from '@/components/admin/menu/MenuToolbar'
import { MenuListing, type MenuDialog } from '@/components/admin/menu/MenuListing'
import { MenuPreview } from '@/components/admin/menu/MenuPreview'
import { getNextDisplayOrder } from '@/components/admin/menu/menuOrder'
import { useMenuCatalog, type MenuSection } from '@/components/admin/menu/useMenuCatalog'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { useWorkspaceAnchor } from '@/layout/useWorkspaceAnchor'
import { menuItemMatchesSearch, menuItemMatchesStatus } from '@/lib/adminMenuManagement'
import '@/styles/admin-menu.css'

export function AdminMenuPage() {
  const [params] = useSearchParams()
  const { hash } = useLocation()
  const navigate = useNavigate()
  const [restaurants, setRestaurants] = useState<Restaurant[]>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [lastVenue, setLastVenue] = useState(params.get('restaurant'))

  useEffect(() => {
    let active = true
    getRestaurants().then((result) => {
      if (active) setRestaurants(result)
    }).catch((err) => {
      if (active) setError(err instanceof Error ? err.message : 'Could not load restaurants.')
    })
    return () => { active = false }
  }, [attempt])

  // Start both menu requests immediately when a deep link already specifies a venue.
  const requestedId = params.get('restaurant') || lastVenue
  const restaurant = restaurants?.find(({ id }) => id === requestedId) ?? restaurants?.[0]
  const restaurantId = restaurant?.id ?? (restaurants ? '' : requestedId ?? '')
  useEffect(() => {
    if (!restaurant || restaurant.id === params.get('restaurant')) return
    const next = new URLSearchParams(params)
    next.set('restaurant', restaurant.id)
    navigate({ hash, search: next.toString() }, { replace: true })
  }, [restaurant, params, hash, navigate])

  const selectRestaurant = (id: string) => {
    setLastVenue(id)
    navigate({ hash, search: new URLSearchParams({ restaurant: id }).toString() }, { replace: true })
  }

  if (error || restaurants?.length === 0) {
    return (
      <main className="content-grid admin-menu-page">
        <MenuHeading />
        <div className="catalog-empty">
          <Store aria-hidden="true" />
          {error ? <>
            <h2>Could not load restaurants</h2><p role="alert">{error}</p>
            <Button variant="outline" onClick={() => { setError(undefined); setAttempt(attempt + 1) }}>Try again</Button>
          </> : <h2>No restaurants available</h2>}
        </div>
      </main>
    )
  }

  return (
    <MenuWorkspace
      key={restaurantId} restaurantId={restaurantId} restaurant={restaurant}
      restaurants={restaurants} onSelect={selectRestaurant}
    />
  )
}

function MenuHeading() {
  return <h1>Menu</h1>
}

function MenuWorkspace({ restaurantId, restaurants, restaurant, onSelect }: {
  restaurantId: string
  restaurant?: Restaurant
  restaurants?: Restaurant[]
  onSelect: (id: string) => void
}) {
  const { hash } = useLocation()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const categoryMode = hash === '#menu-categories'
  const { sections, error, busy, loading, load, save } = useMenuCatalog(restaurantId)
  const [sortView, setSortView] = useState<string>()
  const [dialog, setDialog] = useState<MenuDialog>()
  const opener = useRef<HTMLElement | null>(null)
  useWorkspaceAnchor(!restaurants || loading)

  const filters = readFilters(params, categoryMode)
  const view = JSON.stringify([categoryMode, filters])
  const sorting = view === sortView
  const hasFilters = !!(filters.q || filters.category || filters.categoryStatus !== 'all' || filters.itemStatus !== 'all')
  const visible = filterMenu(sections ?? [], filters, categoryMode)
  const categories = sections?.map((entry) => entry.category) ?? []
  const total = sections?.reduce((sum, group) => sum + group.items.length, 0) ?? 0
  const currency = restaurant?.currency ?? 'AUD'
  const money = new Intl.NumberFormat(undefined, { style: 'currency', currency })
  const unavailable = !restaurant || busy || !!error
  const showCategoryAction = categoryMode || !categories.length
  const currentCategory = categories.find(({ id }) => id === filters.category) ?? visible[0]?.category ?? categories[0]
  const venueSearch = new URLSearchParams({ restaurant: restaurantId }).toString()
  const change = (updates: Partial<CatalogFilters>) => {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries({ ...filters, ...updates })) {
      if (value === clearFilters[key as keyof CatalogFilters]) next.delete(key)
      else next.set(key, value)
    }
    setSortView(undefined)
    navigate({ hash, search: next.toString() }, { replace: true })
  }

  function open(next: MenuDialog) {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setDialog(next)
  }
  function close() {
    setDialog(undefined)
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }))
  }
  function create() {
    open(showCategoryAction ? { type: 'category' } : { type: 'item', category: currentCategory })
  }

  return (
    <main className="content-grid admin-menu-page">
      <header className="workspace-heading" id={categoryMode ? 'menu-categories' : 'menu-items'}>
        <div className="catalog-title">
          <MenuHeading />
          {restaurants && restaurants.length > 1 ? (
            <RestaurantCombobox
              compact value={restaurantId} restaurants={restaurants}
              onValueChange={onSelect} aria-label="Restaurant"
            />
          ) : restaurant && <span><Store aria-hidden="true" />{restaurant.name}</span>}
        </div>
        <div className="workspace-heading-actions">
          <Button
            variant="outline" size="icon" aria-label="Refresh menu" title="Refresh menu"
            className="catalog-refresh" onClick={() => void load(true)} disabled={!restaurant || busy}
          ><RefreshCw className={loading ? 'animate-spin' : undefined} /></Button>
          <MenuPreview name={restaurant?.name ?? ''} sections={sections ?? []} money={money} disabled={unavailable} />
          <Button onClick={create} disabled={unavailable || sorting}>
            <Plus />{showCategoryAction ? 'Create category' : 'Create item'}
          </Button>
        </div>
      </header>
      {error && (
        <div className="catalog-error" role="alert">
          <div>{error}{sections && <p>Showing the last saved menu. Refresh to resume editing.</p>}</div>
          <Button variant="outline" disabled={busy} onClick={() => void load()}>Try again</Button>
        </div>
      )}
      {(!restaurant || !sections) && !error && (
        <div className="catalog-skeleton" role="status">
          <span className="sr-only">Loading menu items</span>
          <div /><div /><div />
        </div>
      )}
      {restaurant && sections && <>
        <nav className="catalog-tabs" aria-label="Menu management">
          <Link aria-current={!categoryMode ? 'page' : undefined} to={{ hash: '#menu-items', search: venueSearch }}>
            <Utensils aria-hidden="true" />Items &amp; options<span>{total}</span>
          </Link>
          <Link aria-current={categoryMode ? 'page' : undefined} to={{ hash: '#menu-categories', search: venueSearch }}>
            <Layers3 aria-hidden="true" />Categories<span>{categories.length}</span>
          </Link>
        </nav>
        {!categoryMode && !!total && <MenuStates sections={sections} filters={filters} change={change} sorting={sorting} />}
        <div className="catalog-directory" aria-busy={busy}>
          {!!categories.length && <MenuToolbar key={hash}
            filters={filters} sections={sections} change={change} categoryMode={categoryMode} hasFilters={hasFilters}
            sorting={sorting} onSort={() => setSortView(sorting ? undefined : view)}
            canSort={!error && !filters.q && filters.categoryStatus === 'all' && filters.itemStatus === 'all'
              && (categoryMode ? categories.length > 1 : visible.some(({ items }) => items.length > 1))}
          />}
          {sorting && <p className="catalog-hint">Drag or use the arrows to move {categoryMode ? 'categories' : 'items within a category'}. Each move saves automatically.</p>}
          {visible.length ? (
            <MenuListing
              key={view} restaurantId={restaurantId} sections={visible} categoryMode={categoryMode}
              money={money} busy={unavailable} sorting={sorting} open={open} save={save} load={load}
            />
          ) : <div className="catalog-empty">
            {hasFilters ? <>
              <SearchX aria-hidden="true" />
              <h2>No matching {categoryMode ? 'categories' : 'items'}</h2>
              <p>Try a different search or remove a filter.</p>
              <Button variant="secondary" onClick={() => change(clearFilters)}>Show all</Button>
            </> : <>
              <Layers3 aria-hidden="true" />
              <h2>Create your first category</h2>
              <p>Group dishes into sections like starters, mains and drinks.</p>
              <Button variant="secondary" onClick={create} disabled={unavailable}><Plus />Add category</Button>
            </>}
          </div>}
        </div>
      </>}
      {dialog?.type === 'item' && (
        <MenuItemEditor
          restaurantId={restaurantId} categories={categories} category={dialog.category} item={dialog.item}
          currency={currency} nextOrder={getNextDisplayOrder(sections?.find((s) => s.category.id === dialog.category.id)?.items ?? [])}
          onClose={close} onSaved={load}
        />
      )}
      {dialog?.type === 'category' && (
        <MenuCategoryEditor
          restaurantId={restaurantId} category={dialog.category} nextOrder={getNextDisplayOrder(categories)}
          onClose={close} onSaved={load}
        />
      )}
      {dialog?.type === 'delete' && (
        <AlertDialog open onOpenChange={(value) => { if (!value) close() }}>
          <AlertDialogContent className="catalog-confirm">
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {dialog.target.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                {'categoryId' in dialog.target
                  ? 'This permanently removes the menu item. Existing order records remain unchanged.'
                  : 'This permanently removes this empty category from the menu.'}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" disabled={unavailable} onClick={() => {
                if ('categoryId' in dialog.target) void save('Could not delete item', () => deleteMenuItem(dialog.target.id))
                else void save('Could not delete category', () => deleteMenuCategory(dialog.target.id))
              }}>Delete {'categoryId' in dialog.target ? 'item' : 'category'}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </main>
  )
}

function filterMenu(sections: MenuSection[], filters: CatalogFilters, categoryMode: boolean): MenuSection[] {
  const term = filters.q.trim().toLowerCase()
  return sections.flatMap(({ category, items }) => {
    if (filters.category && category.id !== filters.category) return []
    if (filters.categoryStatus !== 'all' && (filters.categoryStatus === 'active') !== category.isActive) return []
    const match = !term || [category.name, category.description].some((text) => text?.toLowerCase().includes(term))
    if (categoryMode) {
      return match || items.some((item) => menuItemMatchesSearch(item, term)) ? [{ category, items }] : []
    }
    const results = items.filter((item) => menuItemMatchesStatus(item, filters.itemStatus)
      && (match || menuItemMatchesSearch(item, term)))
    if (!results.length && (!match || filters.itemStatus !== 'all')) return []
    return [{ category, items: results }]
  })
}
