import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

export const orderStatusOptions = [
  'Pending',
  'Accepted',
  'Preparing',
  'Ready',
  'Completed',
  'Cancelled',
  'Rejected',
] as const

const orderStatusTones: Record<string, string> = {
  Pending: 'neutral',
  Accepted: 'info',
  Preparing: 'warning',
  Ready: 'success',
  Completed: 'success',
  Cancelled: 'danger',
  Rejected: 'danger',
}

function normalizeOrderStatus(status: string | number) {
  return typeof status === 'number' ? orderStatusOptions[status] ?? 'Unknown' : status
}

export function getOrderStatusLabel(status: string | number) {
  return normalizeOrderStatus(status)
}

export function OrderStatusBadge({
  status,
  paymentStatus,
  className,
}: {
  status: string | number
  /**
   * Optional, and worth passing wherever it is known: `Pending` means "waiting for the customer to
   * pay" before settlement and "waiting for the restaurant to accept" after it, and the two need
   * opposite responses from whoever is reading the screen.
   */
  paymentStatus?: string
  className?: string
}) {
  const normalizedStatus = normalizeOrderStatus(status)
  const awaitingAcceptance = normalizedStatus === 'Pending'
    && (paymentStatus === 'Paid' || paymentStatus === 'PartiallyRefunded')
  const label = normalizedStatus !== 'Pending' || paymentStatus === undefined
    ? normalizedStatus
    : awaitingAcceptance
      ? 'Awaiting acceptance'
      : 'Awaiting payment'

  return (
    <Badge
      variant="outline"
      className={cn('status-badge', className)}
      data-tone={awaitingAcceptance ? 'warning' : orderStatusTones[normalizedStatus]}
      aria-label={`Order status: ${label}`}
    >
      {label}
    </Badge>
  )
}
