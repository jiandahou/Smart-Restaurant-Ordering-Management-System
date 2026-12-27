import { useId, useState } from 'react'
import { Activity, Banknote, CheckCircle2, ChevronDown, CircleAlert, Clock3, ShieldCheck, Undo2 } from 'lucide-react'
import type { ActivityMoneyTotal, ReportPolicy } from '@/api/auth'
import { Button } from '@/components/ui/button'
import { formatMinorCurrency } from '@/lib/reportActivity'
import type { ReportSection } from './reportQuery'
import type { useDailySummary } from './useReports'

function Money({ values, label }: { values?: ActivityMoneyTotal[]; label: string }) {
  if (!values) return '—'
  if (!values.length) return 'None'
  return values.map(({ currency, amountCents, count }) => (
    <span key={currency}>
      {formatMinorCurrency(amountCents, currency)} <small>{count} {label}{count !== 1 && 's'}</small>
    </span>
  ))
}

export function ReportSummary({ summary, timeZone }: {
  summary: ReturnType<typeof useDailySummary>
  timeZone: string
}) {
  const [expanded, setExpanded] = useState(true)
  const id = useId()
  const { data, error, retry, loading } = summary
  if (error) {
    return (
      <div className="report-error" role="alert">
        <span>Today’s summary is unavailable. {error}</span>
        <Button variant="outline" onClick={retry}>Retry summary</Button>
      </div>
    )
  }
  const late = data?.ordersOverdueForAcceptance ?? 0
  const wait = data?.longestAcceptanceWaitMinutes

  return (
    <section className="report-summary" aria-label="Report summary" aria-busy={loading}>
      <button
        className="report-summary-toggle" type="button" aria-expanded={expanded} aria-controls={id}
        onClick={() => setExpanded(!expanded)}
      >
        <span>Today <small>{data?.timeZone ?? timeZone}</small></span>
        <span className="report-queue" data-late={late > 0}>
          <Clock3 aria-hidden="true" />
          <b>{data?.ordersAwaitingAcceptance ?? '—'} paid {data?.ordersAwaitingAcceptance === 1 ? 'order' : 'orders'} waiting</b>
          {late > 0 && <strong>{late} overdue</strong>}
          {wait != null && <small>Longest wait {wait} min</small>}
        </span>
        <ChevronDown aria-hidden="true" />
      </button>
      <dl hidden={!expanded} id={id}>
        <div>
          <dt><Activity />Activity</dt>
          <dd>{data?.activityCountToday ?? '—'}</dd>
        </div>
        <div>
          <dt><CheckCircle2 />Completed orders</dt>
          <dd>{data?.completedOrdersToday ?? '—'}</dd>
        </div>
        <div data-alert={!!data?.failedPaymentsToday}>
          <dt><CircleAlert />Failed payments</dt>
          <dd>{data?.failedPaymentsToday ?? '—'}</dd>
        </div>
        <div>
          <dt><Banknote />Payments received</dt>
          <dd><Money label="payment" values={data?.paymentsReceivedToday} /></dd>
        </div>
        <div>
          <dt><Undo2 />Refunded</dt>
          <dd><Money label="refund" values={data?.refundsSucceededToday} /></dd>
        </div>
      </dl>
    </section>
  )
}

export function ReportPolicyNote({ policy, section }: { policy: ReportPolicy; section: ReportSection }) {
  const days = {
    activity: null, audit: policy.auditRetentionDays, orders: policy.orderEventRetentionDays,
    payments: policy.paymentEventRetentionDays,
  }[section]
  return (
    <div className="report-policy">
      <ShieldCheck aria-hidden="true" />
      <div>
        <p>
          {policy.logsAreImmutable && <span>Append-only logs</span>}
          {days !== null && <span title={policy.retentionStatus}>{days} days retention · {policy.retentionEnforcementConfigured ? 'Declared' : 'Policy only'}</span>}
          <span>CSV limit {policy.maxExportRows.toLocaleString('en-AU')} rows</span>
        </p>
        {policy.sensitiveTechnicalDetailsRequirePlatformOwner && (
          <p>Only platform owners can see raw technical details and network identifiers.</p>
        )}
        {policy.retentionEnforcementConfigured ? (
          policy.restoreDrillAgeDays !== null && (
            <p>Last declared restore drill {policy.restoreDrillAgeDays} days ago. See the release record for retention checks.</p>
          )
        ) : <strong>Retention maintenance is not configured for production.</strong>}
      </div>
    </div>
  )
}
