import type { AdminOrder } from '@/api/auth'
import { isFrontCounterCarriedOver, type FrontCounterQueue } from './frontCounterManagement'

export type FrontCounterTypeFilter = 'all' | 'takeaway' | 'dineIn'
type PickupDayKind = 'today' | 'carried-over' | 'upcoming' | 'unassigned'
type PickupDateGroup = {
  key: string
  heading: string
  dayLabel: string | null
  kind: PickupDayKind
  orders: AdminOrder[]
}
const unassignedPickupKey = 'unassigned'
export const typeFilterOptions: { value: FrontCounterTypeFilter; label: string }[] = [
  { value: 'all', label: 'All types' },
  { value: 'takeaway', label: 'Takeaway' },
  { value: 'dineIn', label: 'Dine in' },
]
export const queueLabels: Record<FrontCounterQueue, string> = {
  ready: 'Ready pickup',
  paymentDue: 'Payment due',
  paymentIssue: 'Payment issues',
  carried: 'Carried over',
  all: 'All active',
}

function shiftIsoDate(isoDate: string, days: number) {
  const [year, month, day] = isoDate.split('-').map(Number)
  const shifted = new Date(Date.UTC(year, month - 1, day + days))
  return shifted.toISOString().slice(0, 10)
}

function formatBusinessDay(isoDate: string) {
  const [year, month, day] = isoDate.split('-').map(Number)
  return new Intl.DateTimeFormat('en-AU', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(year, month - 1, day))
}

/**
 * Groups the list by pickup date so a carried-over #003 can never be mistaken for today's #003.
 * Dates are compared against the restaurant's business date, not the browser's.
 */
export function buildPickupDateGroups(orders: AdminOrder[], businessDate: string | null): PickupDateGroup[] {
  const groups = new Map<string, PickupDateGroup>()
  const now = new Date()

  for (const order of orders) {
    const carriedOver = isFrontCounterCarriedOver(order, businessDate, now)
    const key = order.pickupDate ?? (carriedOver ? 'carried-unassigned' : unassignedPickupKey)
    let group = groups.get(key)

    if (!group) {
      group = carriedOver && !order.pickupDate
        ? {
            key,
            heading: 'Carried over · no pickup number',
            dayLabel: null,
            kind: 'carried-over',
            orders: [],
          }
        : { key, ...describePickupDay(order.pickupDate, businessDate), orders: [] }
      groups.set(key, group)
    }

    group.orders.push(order)
  }

  const priority: Record<PickupDayKind, number> = {
    today: 0,
    upcoming: 1,
    unassigned: 2,
    'carried-over': 3,
  }

  return Array.from(groups.values())
    .map((group) => ({
      ...group,
      orders: [...group.orders].sort((first, second) => {
        if (first.status === 'Ready' && second.status !== 'Ready') return -1
        if (first.status !== 'Ready' && second.status === 'Ready') return 1
        return (first.pickupNumber ?? Number.MAX_SAFE_INTEGER)
          - (second.pickupNumber ?? Number.MAX_SAFE_INTEGER)
      }),
    }))
    .sort((first, second) =>
      priority[first.kind] - priority[second.kind]
      || second.key.localeCompare(first.key),
    )
}

function describePickupDay(
  pickupDate: string | null,
  businessDate: string | null,
): Omit<PickupDateGroup, 'key' | 'orders'> {
  if (!pickupDate) {
    return { heading: 'Awaiting number', dayLabel: null, kind: 'unassigned' }
  }

  const dayLabel = formatBusinessDay(pickupDate)

  if (!businessDate || pickupDate === businessDate) {
    return { heading: 'Today', dayLabel, kind: 'today' }
  }

  if (pickupDate < businessDate) {
    const heading = pickupDate === shiftIsoDate(businessDate, -1) ? 'Yesterday' : dayLabel
    return { heading, dayLabel, kind: 'carried-over' }
  }

  const heading = pickupDate === shiftIsoDate(businessDate, 1) ? 'Tomorrow' : dayLabel
  return { heading, dayLabel, kind: 'upcoming' }
}
