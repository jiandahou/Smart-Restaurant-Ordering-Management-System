import { useId, useState } from 'react'
import { CalendarDays, Clock3, Search, SlidersHorizontal, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { actors, categories, outcomes, reportDateRange, searchLimit, type ReportQuery } from './reportQuery'
import type { useReportContext, useReportQuery } from './useReports'

function Filter<T extends string>({ label, value, options, all, onChange }: {
  label: string
  value: T | ''
  options: Record<T, string>
  all: string
  onChange: (value: T | '') => void
}) {
  return (
    <Select value={value || 'all'} onValueChange={(option) => onChange(option === 'all' ? '' : option as T)}>
      <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent position="popper">
        <SelectItem value="all">{all}</SelectItem>
        {(Object.keys(options) as T[]).map((key) => <SelectItem key={key} value={key}>{options[key]}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

const categoryOptions = Object.fromEntries(categories.map((name) => [name, name])) as Record<typeof categories[number], string>
const viewNames = { activity: 'Business activity', audit: 'Technical audit', orders: 'Order events', payments: 'Payment events' }

export function ReportToolbar({ controls, context, count }: {
  controls: ReturnType<typeof useReportQuery>
  context: ReturnType<typeof useReportContext>
  count?: number
}) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const { query, change, reset, draft, edit } = controls
  const { section, actor, category, outcome, from, to, q, type, restaurant } = query
  const { selected, timeZone, waitingForZone, missingZone } = context
  const activity = section === 'activity'
  const filters: { key: keyof ReportQuery; label: string }[] = []
  if (actor) filters.push({ key: 'actor', label: actors[actor] })
  if (outcome) filters.push({ key: 'outcome', label: outcomes[outcome] })
  if (from) filters.push({ key: 'from', label: `From ${from}` })
  if (to) filters.push({ key: 'to', label: `Through ${to}` })
  const extra = filters.length
  if (restaurant) filters.push({ key: 'restaurant', label: selected?.name ?? 'Selected restaurant' })
  if (category) filters.push({ key: 'category', label: category })
  if (q) filters.push({ key: 'q', label: `Search · ${q}` })
  if (type) filters.push({ key: 'type', label: `Exact · ${type}` })

  return (
    <div className="records-toolbar">
      <div className="report-heading">
        <h2>{viewNames[section]} <span aria-live="polite">{count?.toLocaleString('en-AU') ?? '—'}</span></h2>
        <span><Clock3 aria-hidden="true" />{waitingForZone ? 'Loading time zone' : timeZone}</span>
      </div>
      <div className="records-filters">
        <div className="records-search">
          <Search aria-hidden="true" />
          <Input
            type="text" aria-label="Search reports" maxLength={searchLimit}
            placeholder={activity ? 'Search activity' : 'Search events'}
            title={activity ? 'Search people, orders, payments or actions' : 'Search event, order, actor, provider or message'}
            value={draft.q} onChange={(event) => edit({ q: event.target.value })}
          />
          {draft.q && <Button variant="ghost" size="icon-sm" aria-label="Clear search" onClick={() => edit({ q: '' })}><X /></Button>}
        </div>
        {activity ? (
          <Filter
            value={category} label="Filter activity by category" options={categoryOptions} all="All categories"
            onChange={(category) => change({ category })}
          />
        ) : (
          <Input
            aria-label={section === 'audit' ? 'Exact action' : 'Exact event type'}
            placeholder={section === 'audit' ? 'Exact action' : 'Exact event type'}
            value={draft.type} onChange={(event) => edit({ type: event.target.value })}
          />
        )}
        <Button className="records-more" variant="outline" aria-label="Filter reports"
          aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
          <SlidersHorizontal /><span>Filters</span>{extra > 0 && <strong>{extra}</strong>}
        </Button>
      </div>
      <div className="records-extra" hidden={!expanded} id={id} role="group" aria-label="Report filters">
        {activity && <>
          <Filter
            value={actor} label="Filter activity by actor type" options={actors} all="All actors"
            onChange={(actor) => change({ actor })}
          />
          <Filter
            value={outcome} label="Filter activity by outcome" options={outcomes} all="All outcomes"
            onChange={(outcome) => change({ outcome })}
          />
        </>}
        <label>
          <span><CalendarDays />From</span>
          <Input type="date" aria-label="Created from" value={from} onChange={(event) => change({ from: event.target.value })} />
        </label>
        <label>
          <span><CalendarDays />Through</span>
          <Input type="date" aria-label="Created through" value={to} onChange={(event) => change({ to: event.target.value })} />
        </label>
        <div className="report-presets">
          {[1, 7].map((days) => {
            const range = reportDateRange(days, timeZone)
            return (
              <Button
                key={days} variant="outline" disabled={waitingForZone || missingZone}
                aria-pressed={from === range.from && to === range.to} onClick={() => change(reportDateRange(days, timeZone))}
              >
                {days === 1 ? 'Today' : 'Last 7 days'}
              </Button>
            )
          })}
        </div>
      </div>
      {filters.length > 0 && (
        <div className="records-chips" role="group" aria-label="Active report filters">
          {filters.map(({ key, label }) => (
            <Button key={key} variant="secondary" size="sm" aria-label={`Remove ${label}`} onClick={() => change({ [key]: '' })}>
              <span>{label}</span><X />
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={reset}>Reset</Button>
        </div>
      )}
    </div>
  )
}
