import type { ActivityLog, AuditLog, OrderEventLog, PaymentEventLog } from '@/api/auth'
import { formatMinorCurrency, humanActorType } from '@/lib/reportActivity'

type Log = ActivityLog | AuditLog | OrderEventLog | PaymentEventLog
export type ReportEntry = ReturnType<typeof describeLog>

// Only the list label is humanised. Details and exact filters use the original event key.
function eventLabel(key: string) {
  if (key === 'payment_intent.payment_failed') return 'Payment failed'
  const words = key.replace(/^Auth\./, '').replace(/^counter\./, 'counter.payment.')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[._\s-]+/)
    .map((word) => {
      if (/^(mfa|totp|qr)$/i.test(word)) return word.toUpperCase()
      if (word === 'Stripe' || word === 'OAuth' || /^[A-Z]+$/.test(word)) return word
      return word.toLowerCase()
    })
    .join(' ').trim()
  return words ? words[0].toUpperCase() + words.slice(1) : key
}

function recordReference(log: Log) {
  if ('action' in log) return { label: eventLabel(log.entityType), id: log.entityId }
  if (log.orderNumber) return
  if ('provider' in log) {
    if (log.paymentRefundId) return { label: 'Refund', id: log.paymentRefundId }
    if (log.paymentId) return { label: 'Payment', id: log.paymentId }
    if (log.providerEventId) return { label: log.provider, id: log.providerEventId }
  }
  if ('subjectType' in log && log.subjectId && (!log.subjectLabel || log.subjectLabel === log.subjectId)) {
    // Activity can carry the parent payment ID as the subject of a refund.
    if (log.subjectId === log.paymentId) return { label: 'Payment', id: log.paymentId }
    if (log.subjectId === log.orderId) return { label: 'Order', id: log.orderId }
    return { label: eventLabel(log.subjectType || log.category), id: log.subjectId }
  }
}

function describeLog(log: Log, platform: boolean, venues: Map<string, string>) {
  const activity = 'occurredAt' in log
  const audit = 'action' in log
  const payment = 'provider' in log
  const event = audit ? log.action : log.eventType
  const status = activity || payment ? log.status : null
  const category = activity ? log.category : audit ? log.entityType
    : event.toLowerCase().startsWith('refund') ? 'Refund' : payment ? 'Payment' : 'Order'
  const actor = activity ? log.actorName
    : audit ? log.actorEmail || (log.actorType === 'System' ? 'DineFlow' : 'Unknown actor')
    : log.actorDisplayName || (payment && log.actorType === 'Provider' ? log.provider : log.actorType === 'Automation' ? 'DineFlow automation' : 'System')
  const restaurant = (activity && log.restaurantName) || (log.restaurantId ? venues.get(log.restaurantId) : null)
  const subjectId = activity && log.subjectId !== log.orderId && log.subjectId !== log.paymentId ? log.subjectId : null
  // The activity service may fall back to a subject, payment or order ID for correlation.
  const correlationId = platform && !(activity && [log.orderId, log.paymentId, log.subjectId].includes(log.correlationId))
    ? log.correlationId : null
  const technical: { label: string; value: string }[] = []
  if (platform) {
    if (audit) {
      if (log.beforeJson) technical.push({ label: 'Before', value: log.beforeJson })
      if (log.afterJson) technical.push({ label: 'After', value: log.afterJson })
    } else {
      const data = activity ? log.technicalJson : log.dataJson
      if (data) technical.push({ label: 'Event data', value: data })
    }
  }
  return {
    id: log.id, event, category, actor, status, restaurant, technical,
    title: activity ? log.actionLabel : eventLabel(event),
    date: activity ? log.occurredAt : log.createdAt,
    actorType: humanActorType(log.actorType || 'System'),
    roles: log.actorRoles,
    source: log.source || (payment ? log.provider : 'DineFlow'),
    description: activity ? `${actor} ${log.description}` : audit ? log.summary || 'No summary' : log.message || 'No details',
    orderNumber: audit ? null : log.orderNumber,
    amount: activity && log.amountCents != null ? formatMinorCurrency(log.amountCents, log.currency ?? 'AUD') : null,
    severity: activity ? log.severity : status === 'Failed' ? 'Error' : 'Info',
    reference: recordReference(log),
    subject: activity && log.subjectLabel !== log.subjectId ? log.subjectLabel : null,
    identifiers: [
      ['Entity ID', audit ? log.entityId : null],
      ['Subject ID', subjectId],
      ['Order ID', audit ? null : log.orderId],
      ['Payment ID', payment || activity ? log.paymentId : null],
      ['Refund ID', payment ? log.paymentRefundId : null],
      ['Provider event', payment ? log.providerEventId : null],
      ['Correlation ID', correlationId],
    ].filter((pair): pair is [string, string] => !!pair[1]),
  }
}

export function groupReportEntries(rows: Log[], platform: boolean, venues: Map<string, string>, timeZone: string) {
  const day = new Intl.DateTimeFormat('en-AU', { dateStyle: 'full', timeZone })
  const time = new Intl.DateTimeFormat('en-AU', { timeStyle: 'medium', timeZone })
  const groups = new Map<string, (ReportEntry & { time: string })[]>()
  for (const row of rows) {
    const entry = describeLog(row, platform, venues)
    const date = new Date(entry.date)
    const key = day.format(date)
    const entries = groups.get(key) ?? []
    entries.push({ ...entry, time: time.format(date) })
    groups.set(key, entries)
  }
  return [...groups]
}
