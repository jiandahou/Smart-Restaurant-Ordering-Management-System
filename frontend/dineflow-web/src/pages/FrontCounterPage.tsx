import { useLayoutEffect, useRef } from 'react'
import {
  AlertCircle, ArrowLeft, History, Printer, ReceiptText, RefreshCw, Search, ShoppingBag, Store, Table2, X,
} from 'lucide-react'
import { useAuth } from '@/auth/AuthContext'
import register from '@/assets/service-register.svg'
import { ReceiptDocumentView } from '@/components/orders/ReceiptDocumentView'
import { CounterDialogs } from '@/components/service/CounterDialogs'
import { CounterOrderBill, PickupFilters, PickupList } from '@/components/service/CounterPickup'
import { CounterFloor, CounterTableBill } from '@/components/service/CounterTables'
import { ServicePaper } from '@/components/service/ServicePaper'
import { useCounterData, useCounterRestaurant, type CounterRestaurant } from '@/components/service/useCounterData'
import { useCounterRegister } from '@/components/service/useCounterRegister'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { buildReceipt } from '@/lib/frontCounterReceipt'
import { useRestaurantPrinting } from '@/printing/RestaurantPrintingContext'
import '@/styles/front-counter.css'

export function FrontCounterPage() {
  const { user } = useAuth()
  const venues = useCounterRestaurant(user?.roles.includes('PlatformOwner') ?? false)
  // A new restaurant gets a new till, including the last receipt, tender and pending confirmations.
  return <Counter key={venues.restaurantId || user?.restaurantId || user?.id} venues={venues} />
}

function Counter({ venues }: { venues: CounterRestaurant }) {
  const { orderEventRevision } = useRestaurantPrinting()
  const { restaurantId, platform } = venues
  const enabled = !platform || !!restaurantId
  const data = useCounterData(restaurantId, enabled, orderEventRevision)
  const { list, orders, tables, totalOrders, search, tablesView, bill, selectedOrder, change } = data
  const till = useCounterRegister(data)
  const results = useRef<HTMLDivElement>(null)
  const detail = useRef<HTMLElement>(null)
  const open = tablesView ? !!data.requestedTable : !!data.requestedOrder
  const locked = till.busy || data.readOnly
  const returnTo = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!open && returnTo.current) {
      const target = returnTo.current
      returnTo.current = null
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'nearest' })
    }
  }, [open])
  const onSelect = (id: string, table = tablesView) => {
    if (table) data.openTable(id)
    else change({ order: id, view: '', table: '' })
    requestAnimationFrame(() => {
      const panel = detail.current
      if (!panel) return
      panel.scrollTop = 0
      panel.focus({ preventScroll: true })
      if (panel.querySelector<HTMLElement>('.counter-return')?.offsetWidth) {
        window.scrollTo({ top: 0 })
      }
    })
  }
  const back = () => {
    // Remember the exact row before clearing the selection, even for duplicate pickup codes.
    returnTo.current = results.current?.querySelector<HTMLElement>(
      '.counter-selection [aria-pressed="true"]:is(.pickup-row, .floor-tile)',
    ) ?? null
    clearSelected()
  }
  const clearSelected = () => change(tablesView ? { table: '' } : { order: '' })
  const origin = tablesView && data.requestedOrder && selectedOrder?.tableId === data.requestedTable ? selectedOrder : null
  const last = till.last

  return (
    <main className="content-grid front-counter-page service-page" data-open={open}>
      <header className="workspace-heading service-heading">
        <h1><img src={register} alt="" />Front counter</h1>
        {platform && (
          <Select value={restaurantId} onValueChange={venues.select} disabled={till.busy || !venues.data?.length}>
            <SelectTrigger aria-label="Restaurant"><SelectValue placeholder="Select restaurant" /></SelectTrigger>
            <SelectContent position="popper">
              {venues.data?.map((venue) => <SelectItem key={venue.id} value={venue.id}>{venue.name}</SelectItem>)}
              {restaurantId && !venues.data?.some((venue) => venue.id === restaurantId) &&
                <SelectItem value={restaurantId}>Selected restaurant</SelectItem>}
            </SelectContent>
          </Select>
        )}
        <div className="service-heading-tools">
          {list.updated && <time dateTime={list.updated.toISOString()}>
            Updated {list.updated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </time>}
          {last && <Button variant="outline" aria-label="Reprint last receipt" title="Reprint last receipt"
            onClick={() => void till.printReceipt(last)}><Printer /><span>Reprint last</span></Button>}
          <Button variant="outline" disabled={!enabled || till.busy} aria-label="Recent payments" title="Recent payments"
            onClick={(event) => till.showRecent(event.currentTarget)}>
            <History /><span>Recent payments</span>
          </Button>
          <Button variant="secondary" disabled={data.busy || !enabled || till.busy} aria-label="Refresh"
            onClick={() => void data.refresh(true)}><RefreshCw className={data.busy ? 'animate-spin' : undefined} /><span>Refresh</span></Button>
        </div>
      </header>
      {venues.error && (
        <div className="service-notice" role="alert">
          <AlertCircle /><span>Could not load restaurants. {venues.error}</span>
          <Button variant="outline" disabled={venues.refreshing} onClick={() => void venues.load()}>Retry restaurants</Button>
        </div>
      )}
      {!enabled && !venues.loading && !venues.error && !venues.data?.length && (
        <div className="service-empty"><Store aria-hidden="true" /><h2>No restaurants available</h2>
          <Button variant="secondary" onClick={() => void venues.load()}>Refresh restaurants</Button>
        </div>
      )}
      {enabled && (
        <>
          <div className="service-toolbar counter-toolbar">
            <Tabs value={tablesView ? 'tables' : 'takeaway'} onValueChange={(view) => change({ view, table: '', order: '' })}>
              <TabsList className="service-modes" aria-label="Front counter view">
                <TabsTrigger value="takeaway" id="counter-pickup" aria-controls="counter-results">
                  <ShoppingBag />Pickup queue<span>{list.data ? totalOrders : '–'}</span>
                </TabsTrigger>
                <TabsTrigger value="tables" id="counter-tables" aria-controls="counter-results">
                  <Table2 />Tables<span>{list.data ? tables.filter((table) => table.activeSessionId).length : '–'}</span>
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <div className="service-search">
              <Search aria-hidden="true" />
              <Input placeholder={tablesView ? 'Table, pickup or item' : 'Pickup, table or customer'}
                aria-label="Search front counter" value={search.search}
                onChange={(event) => { if (open) clearSelected(); search.setSearch(event.target.value) }} />
              {search.search && <Button size="icon-sm" variant="ghost" aria-label="Clear counter search"
                onClick={() => { clearSelected(); search.setSearch('') }}><X /></Button>}
            </div>
          </div>
          {list.error && <div role="alert" className="service-notice">
            <AlertCircle /><span>{list.error} {list.data && 'Showing the last update. Refresh to resume actions.'}</span>
            <Button variant="outline" disabled={data.busy} onClick={() => void data.refresh()}>Retry</Button>
          </div>}
          <div role="tabpanel" id="counter-results" ref={results} tabIndex={0}
            aria-labelledby={tablesView ? 'counter-tables' : 'counter-pickup'} aria-busy={list.loading || search.typing}>
            <div className="counter-workspace">
              <div className="counter-selection">
                {!tablesView && totalOrders > orders.length && (
                  <div className="service-notice">
                    <AlertCircle /><span>Counts and amounts cover {orders.length} of {totalOrders} matching orders.
                      {search.limit >= 500 && ' Search to narrow the list.'}</span>
                    {search.limit < 500 && <Button variant="outline" disabled={data.busy} onClick={search.more}>Load 100 more</Button>}
                  </div>
                )}
                {!tablesView && <PickupFilters data={data} />}
                {list.loading ? <div className="service-loading" role="status"><span className="sr-only">Loading counter</span><div /></div>
                  : list.data && (tablesView
                    ? <CounterFloor data={data} onSelect={onSelect} />
                    : <PickupList data={data} onSelect={onSelect} />)}
              </div>
              <aside ref={detail} className="counter-inspector" id="counter-detail" tabIndex={-1} aria-label="Selected bill">
                <div className="counter-return-bar">
                  <Button variant="outline" className="counter-return" onClick={back}>
                    <ArrowLeft />{tablesView ? 'Back to tables' : 'Back to pickups'}
                  </Button>
                  {origin && <Button variant="secondary" onClick={() => onSelect(origin.id, false)}>
                    <ShoppingBag />Pickup details
                  </Button>}
                </div>
                {tablesView && bill.error && <div role="alert" className="service-notice">
                  <AlertCircle /><span>Could not refresh the bill. {bill.error}</span>
                  <Button variant="outline" disabled={bill.refreshing} onClick={() => void bill.load()}>Retry bill</Button>
                </div>}
                {bill.outOfSync && !bill.error && !data.busy && (
                  <div role="alert" className="service-notice">
                    <AlertCircle /><span>The table has changed. Refresh to check the current bill.</span>
                    <Button variant="outline" onClick={() => void data.refresh()}>Refresh bill</Button>
                  </div>
                )}
                {list.loading || (tablesView && bill.loading) ? (
                  <div className="service-loading" role="status"><span className="sr-only">Loading bill</span><div /></div>
                ) : tablesView && bill.data ? (
                  <CounterTableBill key={bill.data.tableId} table={bill.data} till={till} disabled={locked || bill.readOnly} />
                ) : !tablesView && selectedOrder ? (
                  <CounterOrderBill key={selectedOrder.id} order={selectedOrder} till={till} disabled={locked}
                    openTable={(id) => onSelect(id, true)} />
                ) : !list.error && !bill.error && (
                  <div className="counter-standby"><ReceiptText aria-hidden="true" />{tablesView ? 'No table selected' : 'No order selected'}</div>
                )}
              </aside>
            </div>
          </div>
        </>
      )}
      <CounterDialogs till={till} fallback={results} />
      {till.print && (
        <ServicePaper key={till.print.requestedAt} paperWidth={till.paperWidth} onFinish={till.finishPrint}>
          <ReceiptDocumentView receipt={buildReceipt(till.print, new Date(till.print.requestedAt))} />
        </ServicePaper>
      )}
    </main>
  )
}
