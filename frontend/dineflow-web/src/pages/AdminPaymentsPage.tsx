import { useRef } from 'react'
import { CreditCard, Download, History, Inbox, RefreshCw, SearchX } from 'lucide-react'
import { useAuth } from '@/auth/AuthContext'
import { OrderPagination } from '@/components/admin/AdminOrderToolbar'
import { PaymentOrders } from '@/components/admin/payments/PaymentOrders'
import { PaymentSummary } from '@/components/admin/payments/PaymentSummary'
import { PaymentToolbar } from '@/components/admin/payments/PaymentToolbar'
import { RefundList } from '@/components/admin/payments/RefundList'
import { defaults, views, type PaymentView } from '@/components/admin/payments/paymentQuery'
import { usePaymentActions } from '@/components/admin/payments/usePaymentActions'
import { usePaymentContext, usePaymentExport, usePaymentQuery, usePaymentResults, usePaymentUpdates } from '@/components/admin/payments/usePayments'
import { useRestaurantPrinting } from '@/printing/RestaurantPrintingContext'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { AdminOrderSortKey } from '@/lib/adminOrderManagement'
import '@/styles/admin-orders.css'
import '@/styles/admin-records.css'
import '@/styles/admin-payments.css'

const tabs = {
  orders: { label: 'Payment orders', Icon: CreditCard },
  requests: { label: 'Refund requests', Icon: Inbox },
  history: { label: 'Refund history', Icon: History },
}

export function AdminPaymentsPage() {
  const { user } = useAuth()
  const platform = user?.roles.includes('PlatformOwner') ?? false
  const controls = usePaymentQuery(platform)
  const { query, change, pendingSearch } = controls
  const { view } = query
  const { environment, restaurants, restaurantError, retryRestaurants } = usePaymentContext(platform)
  const { result, error, refresh, loading, invalidRange } = usePaymentResults(query, change)
  const { exporting, exportCsv } = usePaymentExport(query)
  const disabled = loading || !!error || pendingSearch
  const directory = useRef<HTMLDivElement>(null)
  const actions = usePaymentActions(environment, refresh, disabled, directory)
  const { orderEventRevision } = useRestaurantPrinting()
  usePaymentUpdates(result, orderEventRevision, disabled || actions.transactionBusy || actions.dialogOpen, refresh)
  const paginate = (next: { page: number } | { pageSize: number }) => {
    change(next)
    directory.current?.focus({ preventScroll: true })
    directory.current?.scrollIntoView({ block: 'start' })
  }
  const sort = { key: query.sortBy, direction: query.direction }
  const onSort = (key: AdminOrderSortKey) => change({
    sortBy: key, direction: sort.key === key && sort.direction === 'asc' ? 'desc' : 'asc',
  })
  const mode = environment?.mode ?? 'Checking'
  const page = result?.page

  return (
    <main className="content-grid admin-payments-page" id="payment-orders">
      <header className="workspace-heading">
        <div className="ledger-title">
          <h1>Payments</h1>
          <span data-mode={mode}>Stripe {mode}</span>
          {environment?.squareMode && environment.squareMode !== 'Unconfigured' &&
            <span data-mode={environment.squareMode}>Square {environment.squareMode}</span>}
        </div>
        <div className="workspace-heading-actions">
          <Button variant="outline" disabled={exporting || disabled || actions.transactionBusy} onClick={() => void exportCsv()}>
            <Download />{exporting ? 'Exporting' : 'Export CSV'}
          </Button>
          <Button variant="secondary" disabled={loading || invalidRange || pendingSearch || actions.transactionBusy} onClick={refresh}>
            <RefreshCw className={loading ? 'animate-spin' : undefined} />Refresh
          </Button>
        </div>
      </header>
      <Tabs className="records-tabs" value={view} onValueChange={(view) => change({ view: view as PaymentView })}>
        <TabsList className="records-views" aria-label="Payment views" variant="line">
          {views.map((key) => {
            const { label, Icon } = tabs[key]
            return <TabsTrigger key={key} value={key}><Icon />{label}</TabsTrigger>
          })}
        </TabsList>
        {views.map((key) => (
          <TabsContent key={key} value={key} className="records-content">
            <PaymentSummary result={result} view={key} />
            <div className="ledger-directory" ref={directory} tabIndex={-1}>
              <PaymentToolbar
                {...controls} platform={platform} restaurants={restaurants} onSort={onSort}
                loadingRestaurants={platform && !restaurants && !restaurantError}
              />
              {restaurantError && (
                <div className="ledger-error" role="alert">
                  <p>Could not load restaurants. {restaurantError}</p>
                  <Button variant="outline" onClick={retryRestaurants}>Retry restaurants</Button>
                </div>
              )}
              {error && (
                <div className="ledger-error" role="alert">
                  <div>{error}{result && <p>Last loaded records are read-only until the next successful refresh.</p>}</div>
                  {invalidRange
                    ? <Button variant="outline" onClick={() => change({ from: '', to: '' })}>Clear dates</Button>
                    : <Button variant="outline" onClick={refresh}>Retry</Button>}
                </div>
              )}
              <div className="ledger-list" aria-busy={loading || pendingSearch}>
                {!result && loading && (
                  <div className="ledger-skeleton" role="status">
                    <span className="sr-only">Loading {tabs[view].label.toLowerCase()}</span>
                    <div /><div /><div />
                  </div>
                )}
                {result && !result.page.items.length && (
                  <div className="ledger-empty">
                    <SearchX aria-hidden="true" />
                    <h2>{view === 'requests' && query.requestStatus === 'Pending'
                      ? 'No pending refund requests'
                      : `No matching ${tabs[view].label.toLowerCase()}`}</h2>
                    <Button variant="secondary" onClick={() => {
                      controls.setSearch('')
                      change({ ...defaults, view, pageSize: query.pageSize, requestStatus: view === 'requests' ? 'all' : defaults.requestStatus })
                    }}>Show all {view === 'orders' ? 'orders' : view === 'requests' ? 'requests' : 'refunds'}</Button>
                  </div>
                )}
                {result && result.page.items.length > 0 && (
                  result.view === 'orders' ? (
                    <PaymentOrders
                      orders={result.page.items} sort={sort} onSort={onSort}
                      environment={environment} actions={actions} disabled={disabled}
                    />
                  ) : <RefundList entries={result.page.items} actions={actions} />
                )}
              </div>
              {page && page.totalItems > 0 && (
                <OrderPagination
                  label={tabs[view].label} total={page.totalItems} pages={page.totalPages}
                  page={query.page} pageSize={query.pageSize} loading={disabled}
                  onPage={(page) => paginate({ page })} onSize={(pageSize) => paginate({ pageSize })}
                />
              )}
            </div>
          </TabsContent>
        ))}
      </Tabs>
      {actions.dialogs}
    </main>
  )
}
