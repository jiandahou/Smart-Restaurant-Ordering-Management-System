import type { AdminOrderSummary, StaffOrderPage } from '@/api/auth'
import { describeRevenue } from '@/lib/revenueByCurrency'
import { MetricCard } from '../dashboard/MetricCard'

export function AdminOrderOverview({ loading, summary, page, filtered }: {
  loading: boolean
  summary: AdminOrderSummary | null | undefined
  page: StaffOrderPage | null
  filtered: boolean
}) {
  const status = { loading: loading || summary === undefined, unavailable: !summary }
  const revenue = summary?.revenue
  const queues = page?.queueCounts

  return (
    <div className="dashboard-metrics-grid" aria-busy={status.loading}>
      <MetricCard
        label={filtered ? 'Matching orders' : 'All orders'} tone="orders" value={page?.totalItems ?? 0}
        unavailable={!page} loading={loading} detail={page ? `${page.items.length} on this page` : undefined}
      />
      <MetricCard
        {...status} label="In progress" tone="kitchen" value={summary?.activeKitchen ?? 0}
        detail={queues ? `${queues.new} new · ${queues.ready} ready` : undefined}
      />
      <MetricCard
        {...status} label="Paid orders" tone="paid" value={summary?.paid ?? 0}
        detail={summary ? (revenue?.length ? `Net ${describeRevenue(revenue)}` : 'No paid orders') : undefined}
      />
      <MetricCard
        {...status} label="Pending payments" tone="payment" value={summary?.pendingPayment ?? 0}
        detail={summary ? `${summary.payable} payable · ${summary.failedPayment} failed` : undefined}
      />
    </div>
  )
}
