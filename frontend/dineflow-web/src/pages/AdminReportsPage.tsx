import { useRef, useState } from 'react'
import { Activity, CreditCard, Download, ReceiptText, RefreshCw, SearchX, ShieldCheck } from 'lucide-react'
import { useAuth } from '@/auth/AuthContext'
import { OrderPagination } from '@/components/admin/AdminOrderToolbar'
import { RestaurantCombobox } from '@/components/admin/RestaurantCombobox'
import { ReportFeed } from '@/components/admin/reports/ReportFeed'
import { ReportPolicyNote, ReportSummary } from '@/components/admin/reports/ReportSummary'
import { ReportToolbar } from '@/components/admin/reports/ReportToolbar'
import { sections, type ReportSection } from '@/components/admin/reports/reportQuery'
import {
  useDailySummary, useReportContext, useReportExport, useReportQuery, useReportRows,
} from '@/components/admin/reports/useReports'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import '@/styles/admin-orders.css'
import '@/styles/admin-records.css'
import '@/styles/admin-reports.css'

const tabs = {
  activity: { title: 'Activity', Icon: Activity },
  audit: { title: 'Audit', Icon: ShieldCheck },
  orders: { title: 'Orders', Icon: ReceiptText },
  payments: { title: 'Payments', Icon: CreditCard },
}

export function AdminReportsPage() {
  const { user } = useAuth()
  const platform = user?.roles.includes('PlatformOwner') ?? false
  const controls = useReportQuery(platform)
  const { query, change, typing } = controls
  const { section, restaurant } = query
  const [revision, setRevision] = useState(0)
  const context = useReportContext(restaurant, platform, user?.restaurantId)
  const { policy, timeZone, venues, missingZone } = context
  const summary = useDailySummary(query, revision)
  const rows = useReportRows(controls, context, revision)
  const { exporting, exportCsv } = useReportExport(rows.input)
  const busy = rows.loading || typing
  const page = rows.data?.page
  const directory = useRef<HTMLDivElement>(null)
  const revealFilters = () => {
    directory.current?.focus({ preventScroll: true })
    directory.current?.scrollIntoView({ block: 'start' })
  }

  return (
    <main className="content-grid admin-reports-page">
      <header className="workspace-heading">
        <div className="report-title">
          <h1>Reports</h1>
          {platform && (
            <RestaurantCombobox
              compact aria-label="Filter reports by restaurant" restaurants={venues.data ?? []}
              value={restaurant || 'all'} loading={venues.loading} allOption="All restaurants"
              onValueChange={(id) => change({ restaurant: id === 'all' ? '' : id })}
            />
          )}
        </div>
        <div className="workspace-heading-actions">
          <Button variant="outline" disabled={busy || !page?.totalItems || exporting} onClick={() => void exportCsv()}>
            <Download />{exporting ? 'Exporting' : 'Export CSV'}
          </Button>
          <Button variant="secondary" disabled={busy || summary.loading} onClick={() => setRevision((value) => value + 1)}>
            <RefreshCw className={rows.loading || summary.loading ? 'animate-spin' : undefined} />Refresh
          </Button>
        </div>
      </header>

      {(venues.error || missingZone) && (
        <div role="alert" className="report-error">
          <span>{venues.error || 'This restaurant is unavailable.'} {missingZone && 'Records use UTC until a restaurant is available.'}</span>
          <Button variant="outline" onClick={venues.retry}>Reload restaurants</Button>
          {restaurant && <Button variant="outline" onClick={() => change({ restaurant: '' })}>All restaurants</Button>}
        </div>
      )}
      <Tabs className="records-tabs" value={section} onValueChange={(next) => change({
        section: next as ReportSection, category: '', actor: '', outcome: '', type: '', q: controls.draft.q.trim(),
      })}>
        <TabsList className="records-views" aria-label="Report views" variant="line">
          {sections.map((key) => {
            const { title, Icon } = tabs[key]
            return <TabsTrigger key={key} value={key}><Icon />{title}</TabsTrigger>
          })}
        </TabsList>
        {sections.map((key) => (
          <TabsContent key={key} value={key} className="records-content">
            {key === 'activity' && <ReportSummary summary={summary} timeZone={timeZone} />}
            <div className="report-directory" ref={directory} tabIndex={-1}>
              <ReportToolbar controls={controls} context={context} count={page?.totalItems} />
              <div className="report-list" aria-busy={busy}>
                {rows.error && (
                  <div role="alert" className="report-error">
                    <p>{rows.error}</p>
                    {rows.invalidRange || (missingZone && (query.from || query.to))
                      ? <Button variant="outline" onClick={() => change({ from: '', to: '' })}>Clear dates</Button>
                      : <Button variant="outline" onClick={rows.retry}>Retry</Button>}
                  </div>
                )}
                {rows.loading && !page && (
                  <div className="report-loading" role="status">
                    <span className="sr-only">Loading reports</span><div /><div /><div />
                  </div>
                )}
                {page && !page.items.length && (
                  <div className="report-empty">
                    <SearchX aria-hidden="true" />
                    <h3>No matching records</h3>
                    <Button variant="secondary" onClick={controls.reset}>Clear filters</Button>
                  </div>
                )}
                {rows.data && (
                  <ReportFeed
                    rows={rows.data} platform={platform} timeZone={timeZone} restaurants={venues.data}
                    filter={(type) => { change({ type }); revealFilters() }}
                  />
                )}
              </div>
              {page && page.totalItems > 0 && (
                <OrderPagination
                  label="Report rows" total={page.totalItems} pages={page.totalPages}
                  page={query.page} pageSize={query.pageSize} loading={busy}
                  onPage={(page) => { change({ page }); revealFilters() }}
                  onSize={(pageSize) => { change({ pageSize }); revealFilters() }}
                />
              )}
            </div>
          </TabsContent>
        ))}
      </Tabs>
      {policy.data && <ReportPolicyNote policy={policy.data} section={section} />}
      {policy.error && (
        <div className="report-error" role="alert">
          <span>Report policy unavailable. {policy.error}</span>
          <Button variant="outline" onClick={policy.retry}>Retry policy</Button>
        </div>
      )}
    </main>
  )
}
