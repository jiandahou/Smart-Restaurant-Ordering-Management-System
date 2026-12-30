import type { Restaurant } from '@/api/auth'

export function paymentOptionsLabel({ paymentPolicy, onlinePaymentsEnabled }: Pick<Restaurant, 'paymentPolicy' | 'onlinePaymentsEnabled'>) {
  if (paymentPolicy === 'PayAtCounterAllowed') {
    return onlinePaymentsEnabled ? 'Online or counter' : 'Pay at counter only'
  }
  return onlinePaymentsEnabled ? 'Online payment required' : 'Online payment unavailable'
}
