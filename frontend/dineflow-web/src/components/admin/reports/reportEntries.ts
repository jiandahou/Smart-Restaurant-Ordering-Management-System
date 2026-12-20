import type { ActivityLog, AuditLog, OrderEventLog, PaymentEventLog } from '@/api/auth'
import { formatMinorCurrency, humanActorType } from '@/lib/reportActivity'

type Log = ActivityLog | AuditLog | OrderEventLog | PaymentEventLog
export type ReportEntry = ReturnType<typeof describeLog>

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
    title: activity ? log.actionLabel : event,
    date: activity ? log.occurredAt : log.createdAt,
    actorType: humanActorType(log.actorType || 'System'),
    roles: log.actorRoles,
    source: log.source || (payment ? log.provider : 'DineFlow'),
    description: activity ? `${actor} ${log.description}` : audit ? log.summary || 'No summary' : log.message || 'No details',
    orderNumber: audit ? null : log.orderNumber,
    amount: activity && log.amountCents != null ? formatMinorCurrency(log.amountCents, log.currency ?? 'AUD') : null,
    severity: activity ? log.severity : status === 'Failed' ? 'Error' : 'Info',
    entity: audit ? log.entityType : null,
    entityId: audit ? log.entityId : null,
    subject: activity && log.subjectLabel !== log.subjectId ? log.subjectLabel : null,
    identifiers: [
      ['Entity ID', audit ? log.entityId : null],
      ['Order ID', audit ? null : log.orderId],
      ['Payment ID', payment || activity ? log.paymentId : null],
      ['Refund ID', payment ? log.paymentRefundId : null],
      ['Provider event', payment ? log.providerEventId : null],
      ['Correlation ID', platform ? log.correlationId : null],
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
