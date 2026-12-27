import type { CustomerOrder } from '@/api/auth'
import { payablePaymentStatuses } from './orderStats'

const payable: ReadonlySet<string> = new Set(payablePaymentStatuses)

export function isCurrentOrder(order: CustomerOrder) {
  return order.status >= 0 && order.status < 4 && order.paymentStatus !== 'Refunded'
}

export function hasOpenPayment(order: CustomerOrder) {
  return isCurrentOrder(order) && order.paymentMethod === 'Online' && payable.has(order.paymentStatus)
}

export function paymentActionLabel(order: CustomerOrder) {
  if (!hasOpenPayment(order)) return null
  if (order.restaurantOnlinePaymentsEnabled === false) {
    return order.restaurantPaymentPolicy === 'PayAtCounterAllowed' && order.paymentStatus !== 'Pending'
      ? 'Continue checkout'
      : null
  }
  if (order.paymentStatus === 'Failed' || order.paymentStatus === 'Expired') return 'Retry payment'
  return order.paymentStatus === 'Unpaid' ? 'Pay now' : 'Continue payment'
}

export function nextOrderStep(order: CustomerOrder): string | null {
  const counterDue = order.paymentMethod === 'PayAtCounter' && payable.has(order.paymentStatus)
  if (order.status === 4 && counterDue) return 'Please settle your bill at the counter.'
  if (!isCurrentOrder(order)) return null

  if (hasOpenPayment(order)) {
    if (order.paymentStatus === 'Pending') return 'If you’ve already paid, wait for confirmation before trying again.'
    if (order.restaurantOnlinePaymentsEnabled === false) {
      return order.restaurantPaymentPolicy === 'PayAtCounterAllowed'
        ? 'Choose “Pay at counter” at checkout to confirm your order.'
        : 'Online payment is unavailable. Please contact the restaurant about this order.'
    }
    if (order.paymentStatus === 'Failed') return 'Payment failed. Return to checkout to try again.'
    return 'Finish checkout so the restaurant can start your order.'
  }

  const seated = order.orderType === 0 && (order.tableId || order.tableNumber?.trim())
  if (order.status === 0) {
    if (order.canCancelForRefund) return 'The restaurant hasn’t accepted your order yet. You can cancel now for a full refund.'
    if (order.cancellableForRefundAt) return 'Payment received. If the restaurant doesn’t accept your order soon, you’ll be able to cancel for a full refund.'
    return 'Waiting for the restaurant to accept your order.'
  }
  if (seated) {
    if (order.status === 3) return 'Your order is ready. Please stay at your table for service.'
    return order.status === 1
      ? 'Order accepted. Please wait at your table.'
      : 'The kitchen is preparing your order. Please stay at your table.'
  }
  if (order.status === 3) {
    const code = order.pickupCode?.trim() || 'your order number'
    return counterDue
      ? `Show ${code} and pay at the counter to collect your order.`
      : `Show ${code} at the counter to collect your order.`
  }
  return order.status === 1
    ? 'Order accepted. Check back here to see when it’s ready.'
    : 'The kitchen is preparing your order. Wait for Ready before collecting it.'
}
