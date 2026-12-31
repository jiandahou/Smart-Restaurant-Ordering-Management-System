import type { AdminOrderPaymentContribution } from '@/api/auth'

const unresolvedOnlineRefundKeys = new Map<string, string>()

export function clearContributionRefundKey(paymentId: string, amountCents: number, reason: string) {
  unresolvedOnlineRefundKeys.delete(`${paymentId}:${amountCents}:${reason.trim()}`)
}

export function getContributionRefundKey(paymentId: string, amountCents: number, reason: string) {
  const mapKey = `${paymentId}:${amountCents}:${reason.trim()}`
  let existing = unresolvedOnlineRefundKeys.get(mapKey)
  if (!existing) {
    existing = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `refund-${Date.now()}-${Math.random().toString(16).slice(2)}`
    unresolvedOnlineRefundKeys.set(mapKey, existing)
  }
  return existing
}

export function getContributionPendingRefundCents(entry: AdminOrderPaymentContribution) {
  return Math.max(0, entry.amountCents - entry.refundedAmountCents - entry.refundableAmountCents)
}

export function isOnlineContributionProvider(provider: string) {
  return provider === 'Square' || provider === 'Stripe'
}

export function contributionLabel(entry: AdminOrderPaymentContribution) {
  if (entry.tenderType) return entry.tenderType
  if (entry.provider === 'CounterCash') return 'Cash'
  if (entry.provider === 'CounterCard') return 'Card'
  return entry.provider
}
