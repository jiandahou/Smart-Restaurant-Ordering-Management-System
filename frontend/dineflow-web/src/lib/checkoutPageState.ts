/** Fields shared by a newly submitted order and its current state in My orders. */
export type CheckoutOrderState = {
  paymentMethod?: string | null
  paymentStatus?: string | null
  status?: number
}

export type CheckoutResumeState = 'ready' | 'pay_offline' | 'settled' | 'closed'

export function resolveCheckoutResumeState(order: CheckoutOrderState | null | undefined): CheckoutResumeState {
  // Cancelled and rejected orders may have been paid before the kitchen turned them away.
  if (order?.status === 5 || order?.status === 6 || order?.paymentStatus === 'Refunded') return 'closed'
  if (['Paid', 'PartiallyRefunded', 'NotRequired'].includes(order?.paymentStatus ?? '')) return 'settled'
  // A completed dine-in order can still be due at the till. Online checkout is closed once served.
  if (order?.paymentMethod === 'PayAtCounter') return 'pay_offline'
  return order?.status === 4 ? 'closed' : 'ready'
}
