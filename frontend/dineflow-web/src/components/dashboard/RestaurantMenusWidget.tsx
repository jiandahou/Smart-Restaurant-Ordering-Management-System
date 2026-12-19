import { useState, type ReactElement } from 'react'
import { Armchair, ArrowUpRight, Copy, Maximize2, QrCode, Search, Utensils } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { toast } from 'sonner'
import { getRestaurantTables, type Restaurant, type RestaurantTable } from '@/api/auth'
import { buildTablePublicUrl, buildTakeawayPublicUrl } from '@/lib/publicUrls'
import { RestaurantCombobox } from '../admin/RestaurantCombobox'
import { Button } from '../ui/button'
import { Card, CardContent } from '../ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '../ui/dialog'
import { Input } from '../ui/input'
import { WidgetHeading } from './WidgetHeading'

async function copyUrl(url: string, message: string) {
  try {
    await navigator.clipboard.writeText(url)
    toast.success(message)
  } catch {
    toast.error('Could not copy the link. Open its QR code to select the URL.')
  }
}

function QrCodeDialog({ title, description, url, children }: {
  title: string
  description: string
  url: string
  children: ReactElement
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="dashboard-qr-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="dashboard-qr-dialog-body">
          <QRCodeSVG value={url} size={256} title={title} marginSize={4} />
          <code>{url}</code>
          <Button type="button" onClick={() => void copyUrl(url, 'Link copied')}><Copy /> Copy link</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function TableLinks({ restaurant }: { restaurant: Restaurant }) {
  const [tables, setTables] = useState<RestaurantTable[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')

  const loadTables = async () => {
    if (loading) return
    setLoading(true)
    setError(null)
    try {
      const result = await getRestaurantTables(restaurant.id)
      setTables(result.filter((table) => table.isActive && table.qrToken)
        .toSorted((a, b) => a.tableNumber.localeCompare(b.tableNumber, undefined, { numeric: true })))
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Table loading failed.')
    } finally {
      setLoading(false)
    }
  }
  const matchingTables = tables.filter((table) =>
    table.tableNumber.toLowerCase().includes(query.trim().toLowerCase()),
  )

  return (
    <Dialog onOpenChange={(open) => {
      if (open) void loadTables()
      else setQuery('')
    }}>
      <DialogTrigger asChild>
        <Button variant="outline"><Armchair /> Table links</Button>
      </DialogTrigger>
      <DialogContent className="dashboard-tables-dialog">
        <DialogHeader>
          <DialogTitle>Table links</DialogTitle>
          <DialogDescription>{restaurant.name}</DialogDescription>
        </DialogHeader>
        {loading ? <p role="status">Loading tables…</p> : error ? (
          <div>
            <p role="alert" className="form-error">{error}</p>
            <Button variant="outline" onClick={() => void loadTables()}>Try again</Button>
          </div>
        ) : tables.length === 0 ? (
          <p>No active table links are available for this restaurant.</p>
        ) : (
          <>
            <label className="dashboard-table-search">
              <Search aria-hidden="true" />
              <Input type="search" aria-label="Search tables" placeholder="Table number"
                value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            <ul className="dashboard-table-url-panel" aria-label="Table links">
              {matchingTables.length === 0 && <li role="status">No matching tables.</li>}
              {matchingTables.map((table) => {
                const url = buildTablePublicUrl(table.qrToken!)
                const label = `Table ${table.tableNumber}`
                return (
                  <li key={table.id} className="dashboard-table-url-row">
                    <div>
                      <strong>{label}</strong>
                      <small>{table.capacity} {table.capacity === 1 ? 'seat' : 'seats'}</small>
                    </div>
                    <div className="dashboard-card-actions">
                      <Button variant="outline" size="sm" aria-label={`Copy ${label} link`}
                        onClick={() => void copyUrl(url, `${label} URL copied`)}><Copy /> Copy</Button>
                      <QrCodeDialog title={`${label} QR code`} description={restaurant.name} url={url}>
                        <Button variant="outline" size="sm" aria-label={`Show ${label} QR code`}><QrCode /> QR</Button>
                      </QrCodeDialog>
                      <Button variant="secondary" size="sm" asChild>
                        <a href={url} aria-label={`Open ${label} menu`} target="_blank" rel="noreferrer">
                          Open <ArrowUpRight />
                        </a>
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function MenuLink({ restaurant }: { restaurant: Restaurant }) {
  const url = buildTakeawayPublicUrl(restaurant.id)
  const availability = restaurant.availability
  const accepting = availability?.acceptingOrders ?? restaurant.acceptingOrders
  const open = availability?.isOrderingAvailable ?? accepting
  const label = !accepting ? 'Paused' : open ? 'Accepting orders' : 'Closed now'

  return (
    <div className="dashboard-menu-link">
      <QrCodeDialog title={`${restaurant.name} QR code`} description="Scan to open the takeaway menu." url={url}>
        <button type="button" className="dashboard-menu-cover" aria-label={`View ${restaurant.name} QR code`}>
          {/* Version 5 plus four quiet modules per side gives 45 modules, each three CSS pixels wide. */}
          <QRCodeSVG value={url} size={135} minVersion={5} marginSize={4} aria-hidden="true" />
          <span><Maximize2 aria-hidden="true" /> View QR</span>
        </button>
      </QrCodeDialog>
      <div className="dashboard-menu-share">
        <div className="dashboard-menu-label">
          <h3>Takeaway menu</h3>
          <span data-open={open}>{label}</span>
        </div>
        <div className="dashboard-menu-url">
          <code title={url}>{url}</code>
          <Button type="button" variant="ghost" size="sm" aria-label="Copy public menu link"
            onClick={() => void copyUrl(url, 'Public menu URL copied')}><Copy /> Copy</Button>
        </div>
        <div className="dashboard-card-actions">
          <TableLinks restaurant={restaurant} />
          <Button asChild>
            <a href={url} target="_blank" rel="noreferrer">Open menu <ArrowUpRight /></a>
          </Button>
        </div>
      </div>
    </div>
  )
}

export function RestaurantMenusWidget({ isPlatformOwner, activeRestaurants, loading, failed }: {
  isPlatformOwner: boolean
  activeRestaurants: Restaurant[]
  loading: boolean
  failed: boolean
}) {
  // This picker only changes the link being shared. It never redirects the dashboard or the printer.
  const [selectedId, setSelectedId] = useState('')
  const selected = activeRestaurants.find((restaurant) => restaurant.id === selectedId) ?? activeRestaurants[0]
  const canSelect = isPlatformOwner && activeRestaurants.length > 1

  return (
    <Card className="dashboard-panel-card" id="dashboard-access">
      <WidgetHeading icon={Utensils} title={isPlatformOwner ? 'Restaurant menus' : 'Menu & QR code'}
        detail={!canSelect && selected?.name}>
        {canSelect && (
          <RestaurantCombobox compact aria-label="Restaurant for menu links" value={selected.id}
            restaurants={activeRestaurants} onValueChange={setSelectedId} disabled={loading} />
        )}
      </WidgetHeading>
      <CardContent aria-busy={loading}>
        {selected ? (
          <MenuLink key={selected.id} restaurant={selected} />
        ) : (
          <p className="dashboard-empty-state">
            {loading ? 'Loading menus…' : failed ? 'Menu links could not be loaded.'
              : 'No active restaurant is available for this account.'}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
