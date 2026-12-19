import { useEffect, useState } from 'react'
import { ArrowUpRight, Infinity as InfinityIcon, Minus, Plus, Star } from 'lucide-react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import {
  getWatchedMenuItems,
  updateMenuItemAvailability,
  adjustMenuItemStock,
  updateMenuItemStock,
  updateMenuItemWatch,
  type WatchedMenuItem,
} from '../../api/auth'
import { formatMoney } from '../../lib/formatMoney'
import { lowStockAtOrBelow } from '../../lib/menuStockDisplay'
import { Button } from '../ui/button'
import { Card, CardContent } from '../ui/card'
import { Switch } from '../ui/switch'
import { WidgetHeading } from './WidgetHeading'

function stockLabel(item: WatchedMenuItem) {
  if (item.isSoldOut || item.stockQuantity === 0) return 'Sold out'
  if (!item.isAvailable) return 'Hidden'
  if (item.stockQuantity !== null && item.stockQuantity <= lowStockAtOrBelow) return 'Low stock'
  return 'Available'
}

function WatchedItem({ item, currency, onChange, onRemove, onBusyChange }: {
  onBusyChange: (busy: boolean) => void
  item: WatchedMenuItem
  currency: string
  onChange: (patch: Partial<WatchedMenuItem>) => void
  onRemove: () => void
}) {
  // Each row owns its pending state. Adjusting a second item must not unlock the first.
  const [busy, setBusy] = useState(false)
  const status = stockLabel(item)

  const save = async (operation: () => Promise<void>, message: string) => {
    setBusy(true)
    onBusyChange(true)
    try {
      await operation()
    } catch (error) {
      toast.error(message, { description: error instanceof Error ? error.message : 'The request failed.' })
    } finally {
      setBusy(false)
      onBusyChange(false)
    }
  }

  const toggleAvailability = () => save(async () => {
    const { isAvailable } = await updateMenuItemAvailability(item.id, !item.isAvailable)
    onChange({ isAvailable })
  }, 'Could not change availability')

  const changeStock = (operation: 'track' | 'unlimited' | 1 | -1) => save(async () => {
    // The server applies the delta to the latest quantity, including any concurrent sales.
    const { stockQuantity, isSoldOut } = typeof operation === 'number'
      ? await adjustMenuItemStock(item.id, operation)
      : await updateMenuItemStock(item.id, operation === 'track' ? 10 : null)
    onChange({ stockQuantity, isSoldOut })
  }, 'Could not change stock')

  const unwatch = () => save(async () => {
    await updateMenuItemWatch(item.id, false)
    onRemove()
  }, 'Could not unwatch the item')

  return (
    <li className="watched-item" data-status={status} aria-busy={busy}>
      <div className="watched-item-copy">
        <strong>{item.name}</strong>
        <p>{item.categoryName || 'Uncategorised'} · {formatMoney(item.price, currency)}</p>
        <span>{status}</span>
      </div>
      <div className="watched-item-stock">
        {item.stockQuantity !== null ? (
          <>
            <div className="watched-stepper">
              <Button variant="ghost" size="icon-sm" aria-label={`Decrease ${item.name} stock`}
                disabled={busy || item.stockQuantity === 0} onClick={() => void changeStock(-1)}>
                <Minus />
              </Button>
              <output aria-label={`${item.name} stock`}>{item.stockQuantity}</output>
              <Button variant="ghost" size="icon-sm" aria-label={`Increase ${item.name} stock`}
                disabled={busy} onClick={() => void changeStock(1)}>
                <Plus />
              </Button>
            </div>
            <Button variant="ghost" size="icon-sm" disabled={busy} title="Stop tracking stock for this item"
              aria-label={`Make ${item.name} stock unlimited`} onClick={() => void changeStock('unlimited')}>
              <InfinityIcon />
            </Button>
          </>
        ) : (
          <Button variant="outline" size="sm" disabled={busy} title="Start tracking stock at 10 portions"
            aria-label={`Unlimited. Start tracking ${item.name} at 10 portions`} onClick={() => void changeStock('track')}>
            <InfinityIcon /> Unlimited
          </Button>
        )}
      </div>
      <div className="watched-item-state">
        <Switch checked={item.isAvailable} disabled={busy} aria-label={`${item.name} available`}
          onCheckedChange={() => void toggleAvailability()} />
        <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`Stop watching ${item.name}`}
          title="Stop watching" onClick={() => void unwatch()}>
          <Star fill="currentColor" />
        </Button>
      </div>
    </li>
  )
}

export function WatchedMenuItemsWidget({ restaurantId, restaurantName, currency, refreshVersion = 0 }: {
  refreshVersion?: number
  restaurantId: string
  restaurantName: string
  currency: string
}) {
  const [items, setItems] = useState<WatchedMenuItem[]>([])
  const [pendingUpdates, setPendingUpdates] = useState(0)
  const [loaded, setLoaded] = useState<{ id: string; version: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Queue a dashboard refresh until the server has applied any in-flight stock changes.
  const loading = loaded?.id !== restaurantId || (loaded.version !== refreshVersion && !pendingUpdates)

  useEffect(() => {
    if (!loading) return
    let active = true
    void getWatchedMenuItems(restaurantId).then((result) => {
      if (!active) return
      setItems(result)
      setError(null)
    }).catch((error) => {
      if (active) setError(error instanceof Error ? error.message : 'Could not load watched menu items.')
    }).finally(() => {
      if (active) setLoaded({ id: restaurantId, version: refreshVersion })
    })
    return () => { active = false }
  }, [restaurantId, refreshVersion, loading])

  return (
    <Card className="dashboard-panel-card dashboard-watch">
      <WidgetHeading icon={Star} title="Watched menu items" detail={restaurantName}>
        <Button asChild variant="ghost" size="sm">
          <Link to={`/admin/menu?restaurant=${encodeURIComponent(restaurantId)}`}>Manage menu <ArrowUpRight /></Link>
        </Button>
      </WidgetHeading>
      <CardContent aria-busy={loading}>
        {loading ? (
          <p className="dashboard-empty-state">Loading watched items…</p>
        ) : error ? (
          <div className="dashboard-empty-state">
            <p role="alert">{error}</p>
            <Button variant="outline" size="sm" onClick={() => setLoaded(null)}>Try again</Button>
          </div>
        ) : items.length === 0 ? (
          <p className="dashboard-empty-state">Star a dish on the Menu page to manage its availability and stock here.</p>
        ) : (
          <ul className="watched-item-list">
            {items.map((item) => (
              <WatchedItem key={item.id} item={item} currency={currency}
                onBusyChange={(busy) => setPendingUpdates((count) => count + (busy ? 1 : -1))}
                onChange={(patch) => setItems((current) => current.map((entry) =>
                  entry.id === item.id ? { ...entry, ...patch } : entry,
                ))}
                onRemove={() => setItems((current) => current.filter((entry) => entry.id !== item.id))}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
