import type { ReactNode } from 'react'
import {
  ArrowDownUp, BellRing, ChefHat, Clock3, CreditCard, History, Inbox, ListChecks,
  ReceiptText, Search, Soup, X,
} from 'lucide-react'
import type { StaffOrderPage } from '@/api/auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { queueLabels, queues, sortOptions, sorts, stageLabels, stages, type KitchenStage, type StaffFilters, type StaffSort } from './useStaffOrders'

const queueIcons = {
  active: ListChecks, new: Inbox, kitchen: Soup, ready: BellRing,
  late: Clock3, payment: CreditCard, carried: History, closed: ReceiptText,
}
const stageIcons = { new: Inbox, preparing: ChefHat, ready: BellRing }
const compactLabels = {
  ...queueLabels, late: '20m+ total', payment: 'On hold', carried: 'Carried',
}

type Props = {
  filters: StaffFilters
  counts?: StaffOrderPage['queueCounts']
  stage: KitchenStage
  lanes: Record<KitchenStage, { length: number }>
}

export function StaffControls({ filters, counts, stage, lanes }: Props) {
  const { change, queue, kitchen, search, setSearch, sort } = filters
  const count = stages.reduce((total, key) => total + lanes[key].length, 0)
  return (
    <div className="staff-controls">
      <div className="service-toolbar">
        <Tabs value={kitchen ? 'kitchen' : 'orders'} onValueChange={(view) => change({ view })}>
          <TabsList aria-label="Staff order display mode" className="service-modes">
            <TabsTrigger value="orders" id="staff-view-orders" aria-controls="staff-results">
              <ListChecks />Orders
            </TabsTrigger>
            <TabsTrigger value="kitchen" id="staff-view-kitchen" aria-controls="staff-results">
              <ChefHat />Kitchen <span>{counts ? count : '–'}</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="service-search">
          <Search aria-hidden="true" />
          <Input
            placeholder="Order, pickup, customer" aria-label="Search staff orders"
            value={search} onChange={(event) => setSearch(event.target.value)}
          />
          {search && <Button variant="ghost" size="icon-sm" aria-label="Clear order search" onClick={() => setSearch('')}><X /></Button>}
        </div>
        {kitchen ? (
          <div className="kitchen-shortcuts">
            {(['late', 'payment'] as const).map((key) => (
              <Button key={key} variant="outline" data-queue={key} data-alert={!!counts?.[key]}
                onClick={() => change({ queue: key, view: 'orders' })}>
                {queueLabels[key]} <strong>{counts?.[key] ?? '–'}</strong>
              </Button>
            ))}
          </div>
        ) : (
          <Select value={sort} onValueChange={(next) => change({ sort: next as StaffSort })}>
            <SelectTrigger className="service-sort" aria-label="Sort staff orders" title={sortOptions[sort][0]}>
              <ArrowDownUp aria-hidden="true" /><SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {sorts.map((key) => <SelectItem key={key} value={key}>{sortOptions[key][0]}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>
      {kitchen ? (
        <Tabs className="kitchen-stage-picker" value={stage} onValueChange={(lane) => change({ lane: lane as KitchenStage })}>
          <TabsList className="service-queues" aria-label="Kitchen stage">
            {stages.map((lane) => (
              <TabsTrigger key={lane} value={lane} aria-controls="staff-results" data-queue={lane}>
                {stageLabels[lane]}<strong>{lanes[lane].length}</strong>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      ) : (
        <Tabs value={queue} onValueChange={(value) => change({ queue: value as typeof queue })}>
          <TabsList className="service-queues" aria-label="Order queue">
            {queues.map((key) => {
              const Icon = queueIcons[key]
              const value = counts?.[key]
              return (
                <TabsTrigger
                  key={key} value={key} id={`staff-queue-${key}`} data-queue={key} data-alert={!!value}
                  aria-controls="staff-results" aria-label={`${queueLabels[key]} ${value ?? ''}`}
                >
                  <Icon aria-hidden="true" />
                  <span>{queueLabels[key]}</span><span className="queue-short">{compactLabels[key]}</span>
                  <strong>{value ?? '–'}</strong>
                </TabsTrigger>
              )
            })}
          </TabsList>
        </Tabs>
      )}
    </div>
  )
}

export function KitchenColumn({ stage, count, active, children }: {
  stage: KitchenStage; count: number; active: boolean; children: ReactNode
}) {
  const Icon = stageIcons[stage]
  return (
    <section className="kitchen-column" data-stage={stage} data-active={active} aria-label={stageLabels[stage]}>
      <header><Icon aria-hidden="true" /><h2>{stageLabels[stage]}</h2><strong>{count}</strong></header>
      {count ? <div>{children}</div> : <p>No orders in this stage.</p>}
    </section>
  )
}
