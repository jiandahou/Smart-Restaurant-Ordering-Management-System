import type { AdminOrder } from '@/api/auth'
import { acceptanceClockStartedAt, formatWaitDuration, isAwaitingAcceptance } from './orderAcceptance'

const stages: Partial<Record<AdminOrder['status'], string>> = {
  Pending: 'Waiting',
  Accepted: 'Queued',
  Preparing: 'Cooking',
  Ready: 'Ready',
}

function stageStart(order: AdminOrder): number | null {
  if (isAwaitingAcceptance(order)) return acceptanceClockStartedAt(order)
  const created = Date.parse(order.createdAt)
  const entered = Date.parse(order.statusStartedAt ?? '')
  if (entered >= created) return entered
  // Payment, refunds and edits all change updatedAt. A ticket without transition history
  // can only tell us its total age, except for orders still in their initial state.
  return order.status === 'Pending' ? created : null
}

export function compareKitchenWait(a: AdminOrder, b: AdminOrder) {
  const aStart = stageStart(a) ?? Date.parse(a.createdAt)
  const bStart = stageStart(b) ?? Date.parse(b.createdAt)
  return aStart - bStart || Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id)
}

function duration(elapsed: number) {
  return elapsed < 60_000 ? '<1m' : formatWaitDuration(elapsed)
}

export function kitchenTiming(order: AdminOrder, now: Date) {
  const stage = stages[order.status]
  const started = stage ? stageStart(order) : null
  const elapsed = started === null ? null : Math.max(0, now.getTime() - started)
  const total = Math.max(0, now.getTime() - Date.parse(order.createdAt))
  return {
    stage: elapsed === null ? null : `${stage} ${duration(elapsed)}`,
    total: `Total ${duration(total)}`,
    late: elapsed !== null && elapsed >= 20 * 60_000,
  }
}
