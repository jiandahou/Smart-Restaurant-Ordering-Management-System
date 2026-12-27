import { useMemo, useRef, useState, type ReactNode } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { Armchair, Pencil, Plus, QrCode, RefreshCw, UsersRound } from 'lucide-react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { createRestaurantTable, getRestaurantTables, updateRestaurantTable, type Restaurant, type RestaurantTable } from '@/api/auth'
import { buildTablePublicUrl } from '@/lib/publicUrls'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '../ui/form'
import { Input } from '../ui/input'
import { Switch } from '../ui/switch'
import { RestaurantCombobox } from './RestaurantCombobox'
import { PublicOrderingLink } from './directory/PublicOrderingLink'
import { VenueMark } from './directory/VenueCard'
import { formatDate } from './directory/directoryDate'
import { DirectoryChips, DirectoryError, DirectoryFilters, DirectorySearch, DirectorySort, FilterSelect, RefreshDirectory } from './directory/DirectoryControls'
import { useDirectoryRequest } from './directory/useDirectory'
import '@/styles/seating.css'

const tableSchema = z.object({
  tableNumber: z.string().trim().min(1, 'Table number is required.').max(40),
  capacity: z.number().int('Capacity must be a whole number.').min(1).max(100),
  isActive: z.boolean(),
})

type TableFormValues = z.infer<typeof tableSchema>
type TableSortKey = 'tableNumber' | 'capacity' | 'status' | 'updated'
type SortDirection = 'asc' | 'desc'
type TableStatusFilter = 'all' | 'active' | 'inactive'
type CapacityFilter = 'all' | 'small' | 'medium' | 'large' | 'extra-large'
type QrFilter = 'all' | 'available' | 'missing'

const emptyTable: TableFormValues = {
  tableNumber: '',
  capacity: 2,
  isActive: true,
}

const statuses = { all: 'All statuses', active: 'Active', inactive: 'Inactive' }
const capacities = { all: 'Any capacity', small: '1–2 seats', medium: '3–4 seats', large: '5–6 seats', 'extra-large': '7+ seats' }
const codes = { all: 'All QR codes', available: 'QR available', missing: 'QR missing' }
const sorts = { tableNumber: 'Table number', capacity: 'Capacity', status: 'Status', updated: 'Last updated' }
const noTables: RestaurantTable[] = []

function TableAccess({ table, name, onClose }: { table: RestaurantTable; name: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="venue-dialog">
        <DialogHeader>
          <DialogTitle>Table {table.tableNumber} public access</DialogTitle>
          <DialogDescription>{name} · {table.isActive ? 'Dine-in ordering' : 'This table is inactive.'}</DialogDescription>
        </DialogHeader>
        {table.qrToken && <>
          <PublicOrderingLink title={name + ' · Table ' + table.tableNumber} url={buildTablePublicUrl(table.qrToken)} />
          <div className="restaurant-table-qr">
            <QrCode aria-hidden="true" />
            <div><span>QR token</span><code>{table.qrToken}</code></div>
          </div>
        </>}
      </DialogContent>
    </Dialog>
  )
}

type TableFormDialogProps = {
  restaurant: Restaurant
  table?: RestaurantTable
  onClose: () => void
  onSaved: () => void
}

function TableFormDialog({ restaurant, table, onSaved, onClose }: TableFormDialogProps) {
  const form = useForm<TableFormValues>({
    resolver: zodResolver(tableSchema),
    defaultValues: table ? { tableNumber: table.tableNumber, capacity: table.capacity, isActive: table.isActive } : emptyTable,
  })
  const saving = form.formState.isSubmitting

  const handleSubmit = async (values: TableFormValues) => {
    try {
      const payload = {
        tableNumber: values.tableNumber.trim(),
        capacity: values.capacity,
        isActive: values.isActive,
      }
      const response = table
        ? await updateRestaurantTable(table.id, payload)
        : await createRestaurantTable(restaurant.id, payload)
      toast.success(table ? 'Table updated' : 'Table created', { description: response.message })
      onSaved()
    } catch (error) {
      toast.error(table ? 'Could not update table' : 'Could not create table', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent className="venue-table-editor" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{table ? 'Edit table ' + table.tableNumber : 'Create table'}</DialogTitle>
          <DialogDescription>{restaurant.name}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="venue-table-form" onSubmit={form.handleSubmit(handleSubmit)}>
            <div className="restaurant-form-grid">
              <FormField
                control={form.control}
                name="tableNumber"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Table number</FormLabel>
                    <FormControl><Input placeholder="T1" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="capacity"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Capacity</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min={1}
                        max={100}
                        step={1}
                        {...field}
                        onChange={(event) => field.onChange(event.target.valueAsNumber)}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="isActive"
                render={({ field }) => (
                  <FormItem className="restaurant-status-field restaurant-form-wide">
                    <div>
                      <FormLabel>Table available</FormLabel>
                      <p>Enable dine-in ordering at this table.</p>
                    </div>
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} aria-label="Table active status" />
                    </FormControl>
                  </FormItem>
                )}
              />
            </div>
            {table?.qrToken && (
              <div className="restaurant-table-qr">
                <QrCode size={18} />
                <div><span>QR token</span><code>{table.qrToken}</code></div>
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={saving}>
                {saving ? 'Saving table' : table ? 'Save changes' : 'Create table'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

type RestaurantTablesPanelProps = {
  restaurants: Restaurant[]
  restaurantsLoading: boolean
  canSelectRestaurant: boolean
  selectedRestaurantId?: string
  onSelectedRestaurantIdChange?: (restaurantId: string) => void
}

export function RestaurantTablesPanel({
  restaurants,
  restaurantsLoading,
  canSelectRestaurant,
  selectedRestaurantId: selectedRestaurantIdProp,
  onSelectedRestaurantIdChange,
}: RestaurantTablesPanelProps) {
  const [restaurantIdState, setRestaurantIdState] = useState('')
  const requestedRestaurantId = selectedRestaurantIdProp ?? restaurantIdState
  const selectedRestaurantId = requestedRestaurantId && restaurants.some((restaurant) => restaurant.id === requestedRestaurantId)
    ? requestedRestaurantId
    : restaurants[0]?.id || ''
  const selectedRestaurant = restaurants.find((restaurant) => restaurant.id === selectedRestaurantId)

  if (restaurantsLoading) return <div className="dir-pending" role="status">Loading restaurants…</div>
  if (!selectedRestaurant) return <div className="dir-empty"><Armchair /><h2>No restaurants available</h2></div>

  return (
    <Seating key={selectedRestaurant.id} restaurant={selectedRestaurant} selector={canSelectRestaurant && (
      <RestaurantCombobox compact restaurants={restaurants} value={selectedRestaurant.id} aria-label="Select restaurant for table management"
        onValueChange={(value) => {
          setRestaurantIdState(value)
          onSelectedRestaurantIdChange?.(value)
        }} />
    )} />
  )
}

type TableAction = { kind: 'create' } | { kind: 'edit' | 'qr'; table: RestaurantTable }

function Seating({ restaurant, selector }: { restaurant: Restaurant; selector: ReactNode }) {
  const read = useMemo(() => () => getRestaurantTables(restaurant.id), [restaurant.id])
  const request = useDirectoryRequest(read)
  const tables = request.data ?? noTables
  const [action, setAction] = useState<TableAction>()
  const origin = useRef<HTMLButtonElement | null>(null)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<TableStatusFilter>('all')
  const [capacityFilter, setCapacityFilter] = useState<CapacityFilter>('all')
  const [qrFilter, setQrFilter] = useState<QrFilter>('all')
  const [sort, setSort] = useState<{ key: TableSortKey; direction: SortDirection }>({ key: 'tableNumber', direction: 'asc' })

  const filteredTables = useMemo(() => {
    const term = search.trim().toLowerCase()
    const direction = sort.direction === 'asc' ? 1 : -1

    return tables
      .filter((table) => !term || table.tableNumber.toLowerCase().includes(term))
      .filter((table) => statusFilter === 'all' || (statusFilter === 'active' ? table.isActive : !table.isActive))
      .filter((table) => {
        if (capacityFilter === 'small') return table.capacity <= 2
        if (capacityFilter === 'medium') return table.capacity >= 3 && table.capacity <= 4
        if (capacityFilter === 'large') return table.capacity >= 5 && table.capacity <= 6
        if (capacityFilter === 'extra-large') return table.capacity >= 7
        return true
      })
      .filter((table) => qrFilter === 'all' || (qrFilter === 'available' ? Boolean(table.qrToken) : !table.qrToken))
      .toSorted((first, second) => {
        if (sort.key === 'capacity') return (first.capacity - second.capacity) * direction
        if (sort.key === 'status') return (Number(first.isActive) - Number(second.isActive)) * direction
        if (sort.key === 'updated') return ((first.updatedAt ?? first.createdAt).localeCompare(second.updatedAt ?? second.createdAt)) * direction
        return first.tableNumber.localeCompare(second.tableNumber, undefined, { numeric: true }) * direction
      })
  }, [capacityFilter, qrFilter, search, sort, statusFilter, tables])

  const available = tables.filter((table) => table.isActive)
  const missing = tables.filter((table) => !table.qrToken).length
  const chips = [
    statusFilter !== 'all' && { label: statuses[statusFilter], remove: () => setStatusFilter('all') },
    capacityFilter !== 'all' && { label: capacities[capacityFilter], remove: () => setCapacityFilter('all') },
    qrFilter !== 'all' && { label: codes[qrFilter], remove: () => setQrFilter('all') },
  ]

  const resetFilters = () => {
    setSearch('')
    setStatusFilter('all')
    setCapacityFilter('all')
    setQrFilter('all')
  }

  function open(next: TableAction, trigger: HTMLButtonElement) {
    origin.current = trigger
    setAction(next)
  }

  function close() {
    setAction(undefined)
    const trigger = origin.current
    requestAnimationFrame(() => trigger?.focus({ preventScroll: true }))
  }

  return (
    <section className="seating" aria-label="Restaurant tables">
      <div className="dir-bar">
        {selector && <h2 className="sr-only">Tables at {restaurant.name}</h2>}
        <div className="seating-venue">
          <VenueMark restaurant={restaurant} />
          {selector || <h2>{restaurant.name}</h2>}
        </div>
        <div className="seating-actions">
          <Button disabled={request.readOnly} onClick={(e) => open({ kind: 'create' }, e.currentTarget)}><Plus />Create table</Button>
          <RefreshDirectory busy={request.busy} onClick={() => void request.refresh('Restaurant tables')} />
        </div>
      </div>
      <div className="dir-bar">
        <div className="seating-stats">
          {request.data && <>
            <span><Armchair />{available.length} of {tables.length} active</span>
            <span><UsersRound />{available.reduce((count, table) => count + table.capacity, 0)} active seats</span>
            {missing > 0 && <button aria-pressed={qrFilter === 'missing'} onClick={() => setQrFilter(qrFilter === 'missing' ? 'all' : 'missing')}>
              <QrCode />{missing} missing QR
            </button>}
          </>}
        </div>
        <div className="dir-tools">
          <DirectorySearch label="Search tables" placeholder="Find a table" value={search} onChange={setSearch} />
          <DirectorySort label="Sort tables" choices={sorts} value={sort.key} direction={sort.direction} onChange={(key, direction) => setSort({ key, direction })} />
          <DirectoryFilters subject="tables" chips={chips} onReset={resetFilters}>
            <FilterSelect label="Status" value={statusFilter} choices={statuses} onChange={(v) => setStatusFilter(v as TableStatusFilter)} />
            <FilterSelect label="Capacity" value={capacityFilter} choices={capacities} onChange={(v) => setCapacityFilter(v as CapacityFilter)} />
            <FilterSelect label="QR code" value={qrFilter} choices={codes} onChange={(v) => setQrFilter(v as QrFilter)} />
          </DirectoryFilters>
        </div>
      </div>
      <DirectoryChips chips={chips} onReset={resetFilters} />
      <DirectoryError error={request.error} onRetry={() => void request.load()} busy={request.busy} />
      {request.loading && <div className="dir-pending" role="status"><RefreshCw className="spinner" />Loading tables…</div>}
      {request.data && (filteredTables.length ? (
        <div className="seating-grid">
          {filteredTables.map((table) => (
            <article className="seat-card" key={table.id} data-active={table.isActive} aria-label={'Table ' + table.tableNumber}>
              <header>
                <TableMark capacity={table.capacity} />
                <div>
                  <h3>Table {table.tableNumber}</h3>
                  <span>{table.capacity} {table.capacity === 1 ? 'seat' : 'seats'}<b>{table.isActive ? 'Active' : 'Inactive'}</b></span>
                </div>
              </header>
              <span>{table.updatedAt ? 'Updated ' + formatDate(table.updatedAt) : 'Not updated'}</span>
              <footer>
                {table.qrToken ?
                  <Button variant="secondary" size="sm" disabled={request.readOnly} aria-label={'Open QR access for ' + table.tableNumber}
                    onClick={(e) => open({ kind: 'qr', table }, e.currentTarget)}><QrCode />QR code</Button> :
                  <span><QrCode />No QR</span>}
                <Button variant="outline" size="sm" disabled={request.readOnly} aria-label={'Edit table ' + table.tableNumber}
                  onClick={(e) => open({ kind: 'edit', table }, e.currentTarget)}><Pencil />Edit</Button>
              </footer>
            </article>
          ))}
        </div>
      ) : (
        <div className="dir-empty">
          <Armchair />
          {tables.length ? <><h2>No matching tables</h2><Button variant="outline" onClick={resetFilters}>Clear filters</Button></>
            : <h2>No tables at {restaurant.name} yet</h2>}
        </div>
      ))}
      {action && (action.kind === 'qr'
        ? <TableAccess table={action.table} name={restaurant.name} onClose={close} />
        : <TableFormDialog restaurant={restaurant} table={action.kind === 'edit' ? action.table : undefined}
            onClose={close} onSaved={() => { close(); void request.load() }} />)}
    </section>
  )
}

// A plan view, with a count for large shared tables instead of crowding the outline.
function TableMark({ capacity }: { capacity: number }) {
  return (
    <svg className="seat-mark" viewBox="0 0 64 64" aria-hidden="true">
      {Array.from({ length: Math.min(capacity, 8) }, (_, i) => (
        <rect key={i} x="26" y="3" width="12" height="6" rx="3" fill="currentColor"
          transform={'rotate(' + i * 360 / Math.min(capacity, 8) + ' 32 32)'} />
      ))}
      <circle cx="32" cy="32" r="18.5" fill="var(--seat-surface)" stroke="currentColor" strokeWidth="2" />
      <text x="32" y="37" textAnchor="middle" fill="currentColor" fontSize="15" fontWeight="700">{capacity}</text>
    </svg>
  )
}
