import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

export const paymentStatusOptions = [
  'Unpaid',
  'Pending',
  'PartiallyPaid',
  'Paid',
  'Failed',
  'Refunded',
  'Cancelled',
  'Expired',
  'PartiallyRefunded',
  'NotRequired',
] as const

const paymentStatusLabels: Record<string, string> = {
  Unpaid: 'Unpaid',
  Pending: 'Pending',
  PartiallyPaid: 'Partially paid',
  Paid: 'Paid',
  Failed: 'Failed',
  Refunded: 'Refunded',
  Cancelled: 'Cancelled',
  Expired: 'Expired',
  PartiallyRefunded: 'Partially refunded',
  NotRequired: 'Not required',
}

const paymentStatusTones: Record<string, string> = {
  Pending: 'warning',
  PartiallyPaid: 'warning',
  Paid: 'success',
  Failed: 'danger',
  Refunded: 'info',
  PartiallyRefunded: 'info',
}

export function getPaymentStatusLabel(status: string) {
  return paymentStatusLabels[status] ?? status
}

export function PaymentStatusBadge({
  status,
  className,
}: {
  status: string
  className?: string
}) {
  return (
    <Badge
      variant="outline"
      className={cn('status-badge', className)}
      data-tone={paymentStatusTones[status] ?? 'neutral'}
      aria-label={`Payment status: ${getPaymentStatusLabel(status)}`}
    >
      {getPaymentStatusLabel(status)}
    </Badge>
  )
}
