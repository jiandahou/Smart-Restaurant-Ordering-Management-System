import { useId, useState } from 'react'
import { CalendarDays, Check, Search, SlidersHorizontal, X } from 'lucide-react'
import type { Restaurant } from '@/api/auth'
import { CompactSort } from '@/components/admin/AdminOrderToolbar'
import { RestaurantCombobox } from '@/components/admin/RestaurantCombobox'
import { getOrderStatusLabel, orderStatusOptions } from '@/components/orders/OrderStatusBadge'
import { getPaymentStatusLabel, paymentStatusOptions } from '@/components/orders/PaymentStatusBadge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { adminOrderTypeLabels, type AdminOrderSortKey } from '@/lib/adminOrderManagement'
import { normalizePaymentSearch, paymentSearchMaxLength } from '@/lib/paymentSearch'
import { defaults, orderTypes, payableStatuses, refundStatuses, requestStatuses } from './paymentQuery'
import type { usePaymentQuery } from './usePayments'

type ToolbarProps = ReturnType<typeof usePaymentQuery> & {
  platform: boolean
  restaurants?: Restaurant[]
  onSort: (key: AdminOrderSortKey) => void
  loadingRestaurants: boolean
}

function Filter<T extends string>({ label, value, options, all, display, onChange }: {
  label: string
  value: T | 'all'
  options: readonly T[]
  all: string
  display?: (value: T) => string
  onChange: (value: T | 'all') => void
}) {
  return (
    <Select value={value} onValueChange={(value) => onChange(value as T | 'all')}>
      <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent position="popper">
        <SelectItem value="all">{all}</SelectItem>
        {options.map((option) => <SelectItem key={option} value={option}>{display ? display(option) : option}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

export function PaymentToolbar({ query, search, setSearch, change, restaurants, platform, onSort, loadingRestaurants }: ToolbarProps) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const { view, payment, orderType, orderStatus, payable, requestStatus, refundStatus, q, restaurant, from, to } = query
  const orders = view === 'orders'
  const chips: { text: string; clear: () => void }[] = []
  const sort = { key: query.sortBy, direction: query.direction }
  const customSort = orders && (sort.key !== defaults.sortBy || sort.direction !== defaults.direction)
  if (from) chips.push({ text: `From ${from}`, clear: () => change({ from: '' }) })
  if (to) chips.push({ text: `Through ${to}`, clear: () => change({ to: '' }) })
  if (orders) {
    if (orderType !== 'all') chips.push({ text: adminOrderTypeLabels[orderType], clear: () => change({ orderType: 'all' }) })
    if (orderStatus !== 'all') chips.push({ text: `Order · ${getOrderStatusLabel(orderStatus)}`, clear: () => change({ orderStatus: 'all' }) })
    if (payable === 'yes') chips.push({ text: 'Payable only', clear: () => change({ payable: 'no' }) })
  }
  const extraFilters = chips.length
  if (q) chips.push({ text: `Search · ${q}`, clear: () => { setSearch(''); change({ q: '' }) } })
  if (restaurant !== 'all') {
    const name = restaurants?.find(({ id }) => id === restaurant)?.name
    chips.push({ text: name || restaurant, clear: () => change({ restaurant: 'all' }) })
  }
  if (orders && payment !== 'all') chips.push({ text: `Payment · ${getPaymentStatusLabel(payment)}`, clear: () => change({ payment: 'all' }) })
  if (view === 'requests' && requestStatus !== 'Pending') {
    chips.push({ text: requestStatus === 'all' ? 'All requests' : requestStatus, clear: () => change({ requestStatus: 'Pending' }) })
  }
  if (view === 'history' && refundStatus !== 'all') chips.push({ text: refundStatus, clear: () => change({ refundStatus: 'all' }) })

  return (
    <div className="records-toolbar">
      <div className="records-filters" data-platform={platform} data-view={view}>
        <div className="records-search">
          <Search aria-hidden="true" />
          <Input
            aria-label="Search payments" maxLength={paymentSearchMaxLength}
            placeholder={orders ? 'Search payments' : view === 'requests' ? 'Search requests' : 'Search refunds'}
            value={search} onChange={(event) => setSearch(normalizePaymentSearch(event.target.value))}
          />
          {search && <Button variant="ghost" size="icon-sm" aria-label="Clear search" onClick={() => setSearch('')}><X /></Button>}
        </div>
        {platform && (
          <RestaurantCombobox
            compact aria-label="Restaurant" restaurants={restaurants ?? []} value={restaurant}
            loading={loadingRestaurants} allOption="All restaurants"
            onValueChange={(restaurant) => change({ restaurant })}
          />
        )}
        <div className="ledger-status-filter">
          {orders && (
            <Filter
              label="Payment status" all="All payments" value={payment} display={getPaymentStatusLabel}
              options={payable === 'yes' ? paymentStatusOptions.filter((value) => payableStatuses.includes(value)) : paymentStatusOptions}
              onChange={(payment) => change({ payment })}
            />
          )}
          {view === 'requests' && (
            <Filter
              label="Request status" all="All requests" options={requestStatuses} value={requestStatus}
              onChange={(requestStatus) => change({ requestStatus })}
            />
          )}
          {view === 'history' && (
            <Filter
              label="Refund status" all="All refunds" options={refundStatuses} value={refundStatus}
              onChange={(refundStatus) => change({ refundStatus })}
            />
          )}
        </div>
        <Button
          variant="outline" className="records-more" aria-label="Payment filters" aria-expanded={expanded}
          aria-controls={id} onClick={() => setExpanded(!expanded)}
        >
          <SlidersHorizontal /><span>Filters</span>{extraFilters > 0 && <strong>{extraFilters}</strong>}
        </Button>
        {orders && <CompactSort sort={sort} onSort={onSort} />}
      </div>
      <div className="records-extra" hidden={!expanded} id={id}>
        {orders && <>
          <Filter
            label="Order status" all="All order statuses" value={orderStatus}
            options={orderStatusOptions} display={getOrderStatusLabel} onChange={(orderStatus) => change({ orderStatus })}
          />
          <Filter
            label="Order type" all="All service types" value={orderType} options={orderTypes}
            display={(value) => adminOrderTypeLabels[value]} onChange={(orderType) => change({ orderType })}
          />
        </>}
        <label>
          <span><CalendarDays aria-hidden="true" />From</span>
          <Input type="date" aria-label="Created from" value={from} onChange={(event) => change({ from: event.target.value })} />
        </label>
        <label>
          <span><CalendarDays aria-hidden="true" />Through</span>
          <Input type="date" aria-label="Created through" value={to} onChange={(event) => change({ to: event.target.value })} />
        </label>
        {orders && (
          <Button
            variant="outline" aria-pressed={payable === 'yes'}
            onClick={() => change({ payable: payable === 'yes' ? 'no' : 'yes' })}
          >
            {payable === 'yes' && <Check />}Payable only
          </Button>
        )}
      </div>
      {(chips.length > 0 || customSort) && (
        <div className="records-chips" role="group" aria-label="Active payment filters">
          {chips.map(({ text, clear }) => (
            <Button key={text} variant="secondary" size="sm" onClick={clear} aria-label={`Remove ${text}`}>
              <span>{text}</span><X />
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => {
            setSearch('')
            change({ ...defaults, view, pageSize: query.pageSize })
          }}>Reset</Button>
        </div>
      )}
    </div>
  )
}
