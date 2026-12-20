import { useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search, SlidersHorizontal, X } from 'lucide-react'
import type { AdminOrderStatus, AdminOrderType, AdminPaymentStatus, Restaurant } from '@/api/auth'
import {
  adminOrderPageSizes, adminOrderSortKeys, adminOrderSortLabels, adminOrderTypeLabels,
  type AdminOrderSort, type AdminOrderSortKey,
} from '@/lib/adminOrderManagement'
import { getOrderStatusLabel, orderStatusOptions } from '../orders/OrderStatusBadge'
import { getPaymentStatusLabel, paymentStatusOptions } from '../orders/PaymentStatusBadge'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { RestaurantCombobox } from './RestaurantCombobox'

export type OrderFilters = {
  q: string
  status: AdminOrderStatus | 'all'
  payment: AdminPaymentStatus | 'all'
  type: AdminOrderType | 'all'
  restaurant: string
}

type SortProps = {
  sort: AdminOrderSort
  onSort: (key: AdminOrderSortKey) => void
}

export function SortButton({ column, sort, onSort }: SortProps & { column: AdminOrderSortKey }) {
  const active = column === sort.key
  const Icon = !active ? ArrowUpDown : sort.direction === 'asc' ? ArrowUp : ArrowDown
  const label = adminOrderSortLabels[column]
  return (
    <button type="button" onClick={() => onSort(column)} data-active={active}>
      {label} <Icon aria-hidden="true" />
      {active && <span className="sr-only">{sort.direction === 'asc' ? 'ascending' : 'descending'}</span>}
    </button>
  )
}

export function CompactSort({ sort, onSort }: SortProps) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="orders-compact-sort" aria-label="Sort orders">
          <ArrowUpDown /><span>Sort</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="orders-sort-menu" align="end" aria-label="Sort orders by">
        <strong>Sort by</strong>
        {adminOrderSortKeys.map((key) => (
          <SortButton key={key} column={key} sort={sort} onSort={(value) => { onSort(value); setOpen(false) }} />
        ))}
      </PopoverContent>
    </Popover>
  )
}

export function AdminOrderToolbar({
  filters, search, setSearch, onFilter, onReset, sort, onSort, restaurants, loadingRestaurants,
}: SortProps & {
  filters: OrderFilters
  search: string
  setSearch: (value: string) => void
  onFilter: (key: keyof OrderFilters, value: string | null) => void
  onReset: () => void
  restaurants?: Restaurant[]
  loadingRestaurants: boolean
}) {
  const [showFilters, setShowFilters] = useState(false)
  const filterToggle = useRef<HTMLButtonElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const { q, status, payment, type, restaurant } = filters
  const selected = restaurants?.find((venue) => venue.id === restaurant)
  const chips: [keyof OrderFilters, string, string][] = []
  if (q) chips.push(['q', 'Search', q])
  if (restaurants && restaurant !== 'all') chips.push(['restaurant', 'Restaurant', selected?.name || restaurant])
  if (status !== 'all') chips.push(['status', 'Status', getOrderStatusLabel(status)])
  if (payment !== 'all') chips.push(['payment', 'Payment', getPaymentStatusLabel(payment)])
  if (type !== 'all') chips.push(['type', 'Order type', adminOrderTypeLabels[type]])
  const filterCount = chips.length - Number(Boolean(q))
  const customSort = sort.key !== 'createdAt' || sort.direction !== 'desc'
  const canReset = chips.length > 0 || customSort

  return (
    <div className="orders-toolbar" data-show-filters={showFilters}>
      <div className="orders-controls">
        <div className="orders-search">
          <Search aria-hidden="true" />
          <Input
            ref={searchInput}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search orders"
            title="Search by order, pickup number, customer, restaurant, table or item"
            aria-label="Search orders"
          />
          {search && (
            <Button type="button" size="icon-sm" variant="ghost" aria-label="Clear search" onClick={() => {
              onFilter('q', null)
              searchInput.current?.focus()
            }}>
              <X />
            </Button>
          )}
        </div>
        <Button
          type="button"
          variant={filterCount || showFilters ? 'secondary' : 'outline'}
          className="orders-filter-toggle"
          ref={filterToggle}
          aria-label="Filter orders"
          aria-expanded={showFilters}
          aria-controls="orders-filters"
          onClick={() => setShowFilters(!showFilters)}
        >
          <SlidersHorizontal /><span>Filters</span>{filterCount > 0 && <strong>{filterCount}</strong>}
        </Button>
        <CompactSort sort={sort} onSort={onSort} />
        <div className="orders-filters" id="orders-filters" role="group" aria-label="Order filters" data-open={showFilters}>
          {restaurants && (
            <RestaurantCombobox
              compact
              aria-label="Filter by restaurant"
              value={restaurant}
              loading={loadingRestaurants}
              restaurants={restaurants}
              placeholder="Unknown restaurant"
              allOption="All restaurants"
              onValueChange={(value) => onFilter('restaurant', value)}
            />
          )}
          <Select value={status} onValueChange={(value) => onFilter('status', value)}>
            <SelectTrigger aria-label="Filter by order status"><span className="orders-filter-caption">Order status</span><SelectValue /></SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="all">All statuses</SelectItem>
              {orderStatusOptions.map((value) => <SelectItem key={value} value={value}>{getOrderStatusLabel(value)}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={payment} onValueChange={(value) => onFilter('payment', value)}>
            <SelectTrigger aria-label="Filter by payment status"><span className="orders-filter-caption">Payment</span><SelectValue /></SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="all">All payments</SelectItem>
              {paymentStatusOptions.map((value) => <SelectItem key={value} value={value}>{getPaymentStatusLabel(value)}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={type} onValueChange={(value) => onFilter('type', value)}>
            <SelectTrigger aria-label="Filter by order type"><span className="orders-filter-caption">Order type</span><SelectValue /></SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="all">All order types</SelectItem>
              {Object.entries(adminOrderTypeLabels).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      {(canReset || showFilters) && (
        <div className="orders-chips" role="group" aria-label="Active order filters">
          {chips.map(([key, label, value]) => (
            <Button
              key={key} size="sm" variant="secondary" type="button" className="orders-chip"
              aria-label={`Remove ${label.toLowerCase()} filter ${value}`}
              onClick={() => onFilter(key, null)}
            >
              <span>{label} · {value}</span><X />
            </Button>
          ))}
          {customSort && (
            <span className="orders-sorted">
              {sort.direction === 'asc' ? <ArrowUp /> : <ArrowDown />}
              {adminOrderSortLabels[sort.key]} {sort.direction === 'asc' ? 'ascending' : 'descending'}
              {sort.key === 'totalAmount' && restaurants && restaurant === 'all' && ' · No currency conversion'}
            </span>
          )}
          {canReset && (
            <Button type="button" size="sm" variant="ghost" aria-label="Clear order filters" onClick={() => {
              onReset()
              if (filterToggle.current?.offsetWidth) filterToggle.current.focus()
              else searchInput.current?.focus()
            }}>
              {chips.length ? 'Clear all' : 'Reset sort'}
            </Button>
          )}
          {showFilters && (
            <Button type="button" size="sm" variant="secondary" className="orders-hide-filters" onClick={() => {
              setShowFilters(false)
              filterToggle.current?.focus()
            }}>
              Show orders
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

export function OrderPagination({ label = 'Orders', total, pages, page, pageSize, loading, onPage, onSize }: {
  label?: string
  total: number
  pages: number
  page: number
  pageSize: number
  loading: boolean
  onPage: (page: number) => void
  onSize: (size: number) => void
}) {
  const start = (page - 1) * pageSize + 1
  const end = Math.min(page * pageSize, total)
  return (
    <nav className="orders-pagination" aria-label={label === 'Orders' ? 'Order pages' : `${label} pages`}>
      <span>{start}–{end} of {total}</span>
      <Select value={String(pageSize)} onValueChange={(value) => onSize(Number(value))}>
        <SelectTrigger aria-label={`${label} per page`}><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          {adminOrderPageSizes.map((size) => <SelectItem key={size} value={String(size)}>{size} / page</SelectItem>)}
        </SelectContent>
      </Select>
      <div>
        <Button type="button" variant="outline" size="icon" onClick={() => onPage(page - 1)} disabled={loading || page <= 1} aria-label="Previous page">
          <ChevronLeft />
        </Button>
        <span>Page {page} of {pages}</span>
        <Button type="button" variant="outline" size="icon" onClick={() => onPage(page + 1)} disabled={loading || page >= pages} aria-label="Next page">
          <ChevronRight />
        </Button>
      </div>
    </nav>
  )
}
