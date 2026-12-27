import { BellRing, Check, CheckCheck, CircleX, ClipboardCheck, Clock3, CookingPot } from 'lucide-react'
import type { CustomerOrder } from '@/api/auth'
import { pendingStatusLabel } from '@/lib/orderAcceptance'
import { cn } from '@/lib/utils'
import { getOrderStatusLabel } from './OrderStatusBadge'

// Indices follow the server's Pending → Completed sequence.
const steps = [Clock3, ClipboardCheck, CookingPot, BellRing, CheckCheck]

export function OrderProgressStepper({
  status,
  paymentStatus,
  paymentMethod,
  className,
}: {
  status: number
  paymentStatus?: CustomerOrder['paymentStatus']
  paymentMethod?: CustomerOrder['paymentMethod']
  className?: string
}) {
  if (status === 5 || status === 6) {
    return (
      <div role="status" className={cn('order-progress-ended', className)}>
        <CircleX aria-hidden="true" />
        {status === 5 ? 'Order cancelled' : 'Order rejected'}
      </div>
    )
  }

  if (!steps[status]) return <p role="status">{getOrderStatusLabel(status)}</p>

  return (
    <ol className={cn('order-progress-steps', className)} aria-label="Order progress">
      {steps.map((StepIcon, index) => {
        const complete = index < status
        const Icon = complete ? Check : StepIcon
        let label = getOrderStatusLabel(index)
        if (index === 0 && status === 0 && paymentStatus) {
          label = paymentMethod === 'PayAtCounter' || paymentStatus === 'NotRequired'
            ? 'Awaiting acceptance'
            : pendingStatusLabel({ status: 'Pending', paymentStatus }) ?? label
        }
        return (
          <li
            key={getOrderStatusLabel(index)}
            aria-current={index === status ? 'step' : undefined}
            data-complete={complete}
          >
            <span className="order-progress-icon" aria-hidden="true"><Icon /></span>
            <span className="order-progress-label">{label}</span>
          </li>
        )
      })}
    </ol>
  )
}
