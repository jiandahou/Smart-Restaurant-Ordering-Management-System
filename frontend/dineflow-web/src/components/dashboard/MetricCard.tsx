import { ChefHat, CircleDollarSign, ClipboardList, Clock3 } from 'lucide-react'
import '../../styles/metrics.css'

const metricIcons = {
  orders: ClipboardList,
  kitchen: ChefHat,
  paid: CircleDollarSign,
  payment: Clock3,
}

export function MetricCard({
  label,
  value,
  detail,
  tone,
  loading,
  unavailable = false,
}: {
  label: string
  value: string | number
  detail?: string
  tone: keyof typeof metricIcons
  /** The load failed, so there is no figure — as opposed to a figure that happens to be zero. */
  unavailable?: boolean
  loading?: boolean
}) {
  const Icon = metricIcons[tone]
  return (
    <div className={`dashboard-metric dashboard-metric-${tone}`}>
      <span className="dashboard-metric-label"><Icon aria-hidden="true" /> {label}</span>
      <strong>{loading ? '…' : unavailable ? '—' : value}</strong>
      {detail && <small>{loading ? 'Loading…' : unavailable ? 'Could not be loaded' : detail}</small>}
    </div>
  )
}
