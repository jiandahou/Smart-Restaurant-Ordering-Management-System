import { useMemo, useState } from 'react'
import {
  Activity, ArrowUpRight, Bot, ChevronDown, Code2, CreditCard, ReceiptText, ShieldCheck,
  Store, Undo2, UserRound, Utensils, type LucideIcon,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import type { Restaurant } from '@/api/auth'
import { ProviderIdentifier } from '@/components/orders/ProviderIdentifier'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'
import { formatReportDate, shortReportId } from '@/lib/reportActivity'
import { groupReportEntries, type ReportEntry } from './reportEntries'
import type { ReportRows } from './useReports'

const icons: Record<string, LucideIcon> = {
  Payment: CreditCard, Order: ReceiptText, Refund: Undo2, Restaurant: Store,
  User: UserRound, Account: ShieldCheck, Menu: Utensils, MenuItem: Utensils, System: Bot,
}

function readable(value: string) {
  try {
    return JSON.stringify(JSON.parse(value), null, 2)
  } catch {
    return value
  }
}

function TechnicalDetails({ entry }: { entry: ReportEntry }) {
  if (!entry.technical.length) return null
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm"><Code2 />Technical details</Button>
      </DialogTrigger>
      <DialogContent className="report-technical">
        <DialogHeader>
          <DialogTitle>Technical details</DialogTitle>
          <DialogDescription>{entry.event} · This record may contain sensitive data.</DialogDescription>
        </DialogHeader>
        <div className="report-payloads">
          {entry.technical.map(({ label, value }) => (
            <section key={label}>
              <h3>{label}</h3>
              <pre><code>{readable(value)}</code></pre>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Breakdown({ entry, timeZone, filter }: {
  entry: ReportEntry
  timeZone: string
  filter?: (type: string) => void
}) {
  return (
    <div className="report-breakdown" id={`report-${entry.id}`}>
      <section>
        <h4>Event details</h4>
        <dl>
          <div><dt>Event</dt><dd>{entry.event}</dd></div>
          {entry.status && <div><dt>Status</dt><dd>{entry.status}</dd></div>}
          <div><dt>Source</dt><dd>{entry.source}</dd></div>
          <div><dt>Actor</dt><dd>{entry.actor}</dd></div>
          <div><dt>Role</dt><dd>{[entry.actorType, entry.roles].filter(Boolean).join(' · ')}</dd></div>
          <div><dt>Recorded</dt><dd>{formatReportDate(entry.date, timeZone)} · {timeZone}</dd></div>
        </dl>
        {!entry.identifiers.length && <TechnicalDetails entry={entry} />}
        {filter && entry.event && <Button variant="secondary" size="sm" onClick={() => filter(entry.event)}>Filter by this event</Button>}
      </section>
      {entry.identifiers.length > 0 && (
        <section>
          <h4>References</h4>
          <dl>
            {entry.identifiers.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd><ProviderIdentifier value={value} label={label.toLowerCase()} fallback="Unavailable" /></dd>
              </div>
            ))}
          </dl>
          <TechnicalDetails entry={entry} />
        </section>
      )}
    </div>
  )
}

export function ReportFeed({ rows, restaurants, timeZone, platform, filter }: {
  rows: ReportRows
  restaurants?: Restaurant[]
  timeZone: string
  platform: boolean
  filter: (type: string) => void
}) {
  const [openId, setOpenId] = useState<string>()
  const groups = useMemo(() => {
    const names = new Map(restaurants?.map((venue) => [venue.id, venue.name]))
    return groupReportEntries(rows.page.items, platform, names, timeZone)
  }, [rows, platform, restaurants, timeZone])
  const activity = rows.section === 'activity'
  return (
    <>
      {groups.map(([day, entries]) => (
        <section className="report-day" key={day}>
          <h3>{day}</h3>
          <ol>
            {entries.map((entry) => {
              const expanded = openId === entry.id
              const Icon = icons[entry.category] ?? Activity
              const showStatus = entry.status && !entry.title.toLowerCase().endsWith(' ' + entry.status.toLowerCase())
              return (
                <li className="report-entry" key={entry.id} data-expanded={expanded} data-severity={entry.severity}>
                  <div className="report-line">
                    <time dateTime={entry.date}>{entry.time}</time>
                    <span className="report-symbol" data-category={entry.category}><Icon aria-hidden="true" /></span>
                    <div className="report-description">
                      <div>
                        <button
                          type="button" className="report-entry-toggle" title={entry.event}
                          aria-expanded={expanded} aria-controls={expanded ? `report-${entry.id}` : undefined}
                          onClick={() => setOpenId(expanded ? undefined : entry.id)}
                        >
                          <span>{entry.title}</span><ChevronDown aria-hidden="true" />
                        </button>
                        {showStatus && <span className="report-status" data-status={entry.status}>{entry.status}</span>}
                      </div>
                      <p>{entry.description}</p>
                    </div>
                    <div className="report-origin">
                      <strong>{activity ? entry.restaurant || entry.source : entry.actor}</strong>
                      <span>{activity ? (entry.restaurant ? `${entry.category} · ${entry.source}` : entry.category) : entry.restaurant || entry.source}</span>
                    </div>
                    <div className="report-subject">
                      {entry.amount && <strong>{entry.amount}</strong>}
                      {entry.orderNumber ? (
                        <Link to={`/admin/orders?q=${encodeURIComponent(entry.orderNumber)}`}>
                          <span title={entry.orderNumber}>{entry.orderNumber}</span><ArrowUpRight aria-hidden="true" />
                        </Link>
                      ) : entry.reference ? (
                        <><strong>{entry.reference.label}</strong>{entry.reference.id && <span>{shortReportId(entry.reference.id)}</span>}</>
                      ) : <span>{entry.subject || (!entry.amount && entry.actorType)}</span>}
                    </div>
                  </div>
                  {expanded && <Breakdown entry={entry} timeZone={timeZone} filter={activity ? undefined : filter} />}
                </li>
              )
            })}
          </ol>
        </section>
      ))}
    </>
  )
}
