import type { AdminOrder, PaymentEnvironment } from '../api/auth'

export function processorMode(environment: PaymentEnvironment | undefined | null, provider: string | null | undefined) {
  if (!environment) return null
  return provider === 'Square' ? environment.squareMode ?? 'Unconfigured' : environment.mode
}

export function getRefundableAmountCents(order: AdminOrder) {
  return order.latestPayment?.refundableAmountCents ?? 0
}

export function canRefundOrder(order: AdminOrder) {
  const latestPayment = order.latestPayment
  const paymentIntentId = latestPayment?.providerPaymentIntentId

  return order.paymentMethod === 'Online'
    && (order.paymentStatus === 'Paid' || order.paymentStatus === 'PartiallyRefunded')
    && (latestPayment?.provider === 'Stripe' || latestPayment?.provider === 'Square')
    && Boolean(paymentIntentId)
    && !paymentIntentId!.startsWith('pi_demo_')
    && !latestPayment.hasPendingRefund
    && getRefundableAmountCents(order) > 0
}
