import { useCallback, useEffect, useRef, useState } from 'react'
import { Banknote, ClipboardList, ListChecks, RefreshCw, SearchX, Wifi, WifiOff } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { processorMode } from '@/lib/paymentRefunds'
import {
  ApiError, getPaymentEnvironment, getRestaurants, recordCounterPayment, refundAdminOrder, refundAdminPayment,
  refundCounterPayment, transitionAdminOrder,
  type AdminOrder, type AdminOrderPaymentContribution, type OrderTransitionAction, type PaymentEnvironment,
  type RefundOrderRequest, type Restaurant,
} from '@/api/auth'
import { useAuth } from '@/auth/AuthContext'
import { AdminOrderOverview } from '@/components/admin/AdminOrderOverview'
import { AdminOrderRow } from '@/components/admin/AdminOrderRow'
import { AdminOrderToolbar, OrderPagination, SortButton, type OrderFilters } from '@/components/admin/AdminOrderToolbar'
import { useAdminOrders } from '@/components/admin/useAdminOrders'
import { clearContributionRefundKey } from '@/components/orders/contributionRefundHelpers'
import {
  ContributionRefundDialog,
  type ContributionRefundSubmission,
} from '@/components/orders/ContributionRefundDialog'
import { OrderRefundDialog, type RefundMode } from '@/components/orders/OrderRefundDialog'
import { orderStatusOptions } from '@/components/orders/OrderStatusBadge'
import { OrderTransitionReasonField } from '@/components/orders/OrderTransitionReasonField'
import { paymentStatusOptions } from '@/components/orders/PaymentStatusBadge'
import { RefundRequestReviewDialog } from '@/components/orders/RefundRequestReviewDialog'
import { useRefundRequestReview } from '@/components/orders/useRefundRequestReview'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import {
  adminOrderSortKeys, adminOrderSortLabels, adminOrderTransitionNeedsConfirmation, getAdminOrderArrayValue, getAdminOrderPage,
  getAdminOrderPageSize, transitionLabels, type AdminOrderSort, type AdminOrderSortKey,
} from '@/lib/adminOrderManagement'
import { formatMoney } from '@/lib/formatMoney'
import { canSettleAtCounter } from '@/lib/orderStats'
import { useRestaurantPrinting } from '@/printing/RestaurantPrintingContext'
import '@/styles/admin-orders.css'

const orderFilterOptions = ['all', ...orderStatusOptions] as const
const paymentFilterOptions = ['all', ...paymentStatusOptions] as const
const orderTypeFilterOptions = ['all', 'DineIn', 'Takeaway', 'Scheduled'] as const
const columns = ['orderNumber', 'restaurantName', 'status', 'paymentStatus', 'createdAt', 'totalAmount'] as const
const reasonRequiredActions = new Set<OrderTransitionAction>(['Reject', 'Cancel', 'Reopen'])

const connectionLabels = {
  connected: 'Live',
  connecting: 'Connecting',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
}

export function AdminOrdersPage() {
  const { user } = useAuth()
  const platform = user?.roles.includes('PlatformOwner') ?? false
  const managePayments = platform || Boolean(user?.roles.some((role) => role === 'RestaurantOwner' || role === 'Admin'))
  const manageOrders = managePayments || Boolean(user?.roles.includes('Staff'))

  return (
    <OrderDirectory
      key={JSON.stringify([user?.id, user?.restaurantId, user?.roles])}
      platform={platform} managePayments={managePayments} manageOrders={manageOrders}
    />
  )
}

function OrderDirectory({ platform, managePayments, manageOrders }: {
  platform: boolean
  managePayments: boolean
  manageOrders: boolean
}) {
  const { orderEventRevision, orderRealtimeState } = useRestaurantPrinting()
  const [searchParams, setSearchParams] = useSearchParams()
  const filters: OrderFilters = {
    q: searchParams.get('q')?.trim() ?? '',
    status: getAdminOrderArrayValue(searchParams.get('status'), orderFilterOptions, 'all'),
    payment: getAdminOrderArrayValue(searchParams.get('payment'), paymentFilterOptions, 'all'),
    type: getAdminOrderArrayValue(searchParams.get('type'), orderTypeFilterOptions, 'all'),
    restaurant: platform ? searchParams.get('restaurant') || 'all' : 'all',
  }
  const hasFilters = Boolean(filters.q || filters.status !== 'all' || filters.payment !== 'all'
    || filters.type !== 'all' || filters.restaurant !== 'all')
  const page = getAdminOrderPage(searchParams.get('page'))
  const pageSize = getAdminOrderPageSize(searchParams.get('pageSize'))
  const sort: AdminOrderSort = {
    key: getAdminOrderArrayValue(searchParams.get('sort'), adminOrderSortKeys, 'createdAt'),
    direction: searchParams.get('direction') === 'asc' ? 'asc' : 'desc',
  }

  const [restaurants, setRestaurants] = useState<Restaurant[]>([])
  const [optionsLoading, setOptionsLoading] = useState(platform)
  const [optionsError, setOptionsError] = useState(false)
  const [search, setSearch] = useState(filters.q)
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null)
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set())
  const directory = useRef<HTMLDivElement>(null)
  const actionOrigin = useRef<{ trigger: HTMLButtonElement; toggle: HTMLButtonElement | null } | null>(null)
  const committedSearchRef = useRef<string | null>(null)
  const [pendingConfirmation, setPendingConfirmation] = useState<
    | { kind: 'counter-payment'; order: AdminOrder }
    | { kind: 'transition'; order: AdminOrder; action: OrderTransitionAction }
    | null
  >(null)
  const [pendingTransition, setPendingTransition] = useState<{
    order: AdminOrder
    action: OrderTransitionAction
  } | null>(null)
  const [transitionReason, setTransitionReason] = useState('')
  const [pendingRefundOrder, setPendingRefundOrder] = useState<AdminOrder | null>(null)
  const [pendingContributionTarget, setPendingContributionTarget] = useState<{
    orderId: string
    paymentId: string
    fallbackOrder: AdminOrder
    fallbackContribution: AdminOrderPaymentContribution
  } | null>(null)
  const contributionRefundInFlightRef = useRef(false)
  const [refundReason, setRefundReason] = useState('')
  const [refundMode, setRefundMode] = useState<RefundMode>('full')
  const [refundAmount, setRefundAmount] = useState('')
  const [paymentEnvironment, setPaymentEnvironment] = useState<PaymentEnvironment | null>(null)

  const updateOrderParams = useCallback((
    updates: Record<string, string | null>, replace = false,
  ) => {
    setExpandedOrderId(null)
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.delete('page')
      for (const [key, value] of Object.entries(updates)) {
        if (!value) next.delete(key)
        else next.set(key, value)
      }
      return next
    }, { replace })
  }, [setSearchParams])

  const fixPage = useCallback((last: number) => {
    updateOrderParams({ page: last > 1 ? String(last) : null }, true)
  }, [updateOrderParams])

  const { orders, summary, updatedAt, loading, fetching, error, refresh, replaceOrder } =
    useAdminOrders(filters, sort, page, pageSize, orderEventRevision, fixPage)
  const refundReview = useRefundRequestReview(refresh)

  useEffect(() => {
    if (!managePayments) return
    void getPaymentEnvironment()
      .then(setPaymentEnvironment)
      .catch(() => setPaymentEnvironment({
        provider: 'Stripe', mode: 'Unconfigured', destructiveActionsRequireConfirmation: true,
      }))
  }, [managePayments])

  const loadRestaurantOptions = useCallback(async () => {
    setOptionsLoading(true)
    try {
      setRestaurants(await getRestaurants())
      setOptionsError(false)
    } catch {
      setOptionsError(true)
      toast.error('Could not load restaurant options')
    } finally {
      setOptionsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (platform) void Promise.resolve().then(loadRestaurantOptions)
  }, [platform, loadRestaurantOptions])

  useEffect(() => {
    if (committedSearchRef.current !== filters.q) setSearch(filters.q)
    committedSearchRef.current = null
  }, [filters.q])

  useEffect(() => {
    const next = search.trim()
    if (next === filters.q) return
    const timer = window.setTimeout(() => {
      committedSearchRef.current = next
      updateOrderParams({ q: next }, true)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [search, updateOrderParams, filters.q])

  const updateSort = (key: AdminOrderSortKey) => {
    const descending = sort.key === key && sort.direction === 'asc'
    updateOrderParams({
      sort: key === 'createdAt' ? null : key,
      direction: descending ? null : 'asc',
    })
  }

  const resetFilters = () => {
    setSearch('')
    updateOrderParams({ q: null, status: null, payment: null, type: null, restaurant: null, sort: null, direction: null })
  }

  const changePage = (values: Record<string, string | null>) => {
    updateOrderParams(values)
    directory.current?.focus({ preventScroll: true })
    directory.current?.scrollIntoView({ block: 'start' })
  }

  const setBusy = (order: AdminOrder, busy: boolean) => {
    setBusyIds((current) => {
      const next = new Set(current)
      if (busy) next.add(order.id)
      else next.delete(order.id)
      return next
    })
  }

  const handleCounterPayment = async (order: AdminOrder) => {
    setBusy(order, true)
    try {
      replaceOrder(await recordCounterPayment(order.id))
      toast.success('Counter payment recorded', { description: order.orderNumber })
      await refresh()
    } catch (error) {
      toast.error('Could not record payment', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    } finally {
      setBusy(order, false)
    }
  }

  const openRefund = (order: AdminOrder) => {
    setRefundReason('')
    setRefundMode('full')
    // The amount input is an optional adjustment *in addition* to selected items.
    setRefundAmount('')
    setPendingRefundOrder(order)
  }

  const submitRefund = async (payload: RefundOrderRequest) => {
    if (!pendingRefundOrder) return
    setBusy(pendingRefundOrder, true)
    try {
      const updated = await refundAdminOrder(pendingRefundOrder.id, payload)
      replaceOrder(updated)
      if (updated.latestPayment?.hasPendingRefund) toast.info('Refund awaiting confirmation')
      else toast.success('Refund created', { description: updated.orderNumber })
      setPendingRefundOrder(null)
      await refresh()
    } catch (error) {
      toast.error('Could not refund order', {
        description: error instanceof Error ? error.message : 'Refund failed.',
      })
    } finally {
      setBusy(pendingRefundOrder, false)
    }
  }

  const activeContributionRefund = pendingContributionTarget
    ? (() => {
        const freshOrder = orders?.items.find((item) => item.id === pendingContributionTarget.orderId)
          ?? pendingContributionTarget.fallbackOrder
        const freshContribution = freshOrder.payments?.find((entry) => entry.id === pendingContributionTarget.paymentId)
          ?? pendingContributionTarget.fallbackContribution
        return { order: freshOrder, contribution: freshContribution }
      })()
    : null

  const submitContributionRefund = async (payload: ContributionRefundSubmission) => {
    if (!activeContributionRefund || contributionRefundInFlightRef.current) return
    contributionRefundInFlightRef.current = true
    const { order } = activeContributionRefund
    setBusy(order, true)
    try {
      if (payload.isOnline) {
        const result = await refundAdminPayment(
          payload.paymentId,
          { amountCents: payload.amountCents, reason: payload.reason || undefined },
          payload.idempotencyKey,
        )
        clearContributionRefundKey(payload.paymentId, payload.amountCents, payload.reason)
        if (result.status === 'Pending') {
          toast.info('Refund awaiting confirmation', {
            description: `${order.orderNumber} · ${formatMoney(result.amountCents / 100, order.currency)}`,
          })
        } else {
          toast.success('Refund created', {
            description: `${order.orderNumber} · ${formatMoney(result.amountCents / 100, order.currency)}`,
          })
        }
      } else {
        if (platform && !order.restaurantId) {
          throw new Error('Order restaurant scope is missing for offline refund.')
        }
        const updated = await refundCounterPayment(
          payload.paymentId,
          { reason: payload.reason, amountCents: payload.amountCents },
          { restaurantId: order.restaurantId ?? undefined },
        )
        replaceOrder(updated.order)
        toast.success('Offline refund recorded', {
          description: `${order.orderNumber} · ${formatMoney(payload.amountCents / 100, order.currency)}`,
        })
      }
      setPendingContributionTarget(null)
      await refresh()
    } catch (error) {
      if (payload.isOnline && error instanceof ApiError && error.status >= 400 && error.status < 500) {
        clearContributionRefundKey(payload.paymentId, payload.amountCents, payload.reason)
      }
      if (!payload.isOnline && !(error instanceof ApiError && error.status >= 400 && error.status < 500)) {
        // Ambiguous offline failure: refresh so staff inspect whether the refund already landed before retrying.
        setPendingContributionTarget(null)
        toast.error('Offline refund outcome could not be confirmed', {
          description: 'Orders refreshed — check this contribution balance before retrying.',
        })
        await refresh()
      } else {
        toast.error(payload.isOnline ? 'Could not refund payment' : 'Could not record offline refund', {
          description: error instanceof Error ? error.message : 'Refund failed.',
        })
      }
    } finally {
      contributionRefundInFlightRef.current = false
      setBusy(order, false)
    }
  }

  const submitTransition = async (order: AdminOrder, action: OrderTransitionAction, reason?: string) => {
    setBusy(order, true)
    try {
      const updated = await transitionAdminOrder(order.id, action, reason, order.status)
      replaceOrder(updated)
      if (updated.refundOutcome) {
        const notify = updated.refundOutcome.failed ? toast.error : toast.info
        notify(`${order.orderNumber} is now ${updated.status}`, { description: updated.refundOutcome.message })
      } else {
        toast.success('Order updated', { description: `${order.orderNumber} is now ${updated.status}.` })
      }
      setPendingTransition(null)
      setTransitionReason('')
      await refresh()
    } catch (error) {
      const conflict = error instanceof ApiError && error.status === 409
      if (conflict) {
        setPendingTransition(null)
        await refresh()
      }
      toast.error('Could not update order status', {
        description: conflict ? `${error.message} Check the latest order status.`
          : error instanceof Error ? error.message : 'The request failed.',
      })
    } finally {
      setBusy(order, false)
    }
  }

  const handleTransition = (order: AdminOrder, action: OrderTransitionAction) => {
    if (reasonRequiredActions.has(action)) {
      setTransitionReason('')
      setPendingTransition({ order, action })
    } else if (adminOrderTransitionNeedsConfirmation(order, action)) {
      setPendingConfirmation({ kind: 'transition', order, action })
    } else {
      void submitTransition(order, action)
    }
  }

  // The dialogs are shared by all rows. A menu item disappears when it opens a dialog,
  // so return to its trigger, or to the row if the action is no longer available.
  const restoreOrderFocus = (event: Event) => {
    event.preventDefault()
    const { trigger, toggle } = actionOrigin.current ?? {}
    const target = trigger?.isConnected && !trigger.disabled
      ? trigger
      : toggle?.isConnected ? toggle : directory.current
    target?.focus()
    actionOrigin.current = null
  }

  const refunding = Boolean(pendingRefundOrder && busyIds.has(pendingRefundOrder.id))
  const transitioning = Boolean(pendingTransition && busyIds.has(pendingTransition.order.id))

  return (
    <main className="content-grid admin-orders-page">
      <header className="workspace-heading">
        <div>
          <h1>Orders</h1>
          <p role="status">
            <span className="orders-connection" data-state={orderRealtimeState}>
              {orderRealtimeState === 'connected' ? <Wifi /> : <WifiOff />}
              {connectionLabels[orderRealtimeState]}
            </span>
            {fetching ? 'Updating…' : updatedAt && (
              <time dateTime={updatedAt.toISOString()} title={updatedAt.toLocaleString()}>
                Updated {updatedAt.toLocaleTimeString(undefined, { timeStyle: 'short' })}
              </time>
            )}
          </p>
        </div>
        <Button type="button" className="orders-refresh" variant="outline" onClick={() => void refresh(true)} disabled={fetching} aria-label="Refresh orders">
          <RefreshCw /><span>Refresh</span>
        </Button>
      </header>
      <AdminOrderOverview loading={loading} filtered={hasFilters} page={orders} summary={summary} />
      <Card ref={directory} className="orders-directory" tabIndex={-1}>
        <AdminOrderToolbar
          filters={filters}
          search={search}
          setSearch={setSearch}
          onFilter={(key, value) => {
            if (key === 'q') setSearch('')
            updateOrderParams({ [key]: value === 'all' ? null : value })
          }}
          onReset={resetFilters}
          sort={sort}
          onSort={updateSort}
          restaurants={platform ? restaurants : undefined}
          loadingRestaurants={optionsLoading}
        />
        {optionsError && (
          <div className="orders-error" role="alert">
            Restaurant list unavailable
            <Button type="button" variant="outline" size="sm" onClick={loadRestaurantOptions} disabled={optionsLoading}>Retry</Button>
          </div>
        )}
        {(error || summary === null) && (
          <div className="orders-error" role="alert">
            <div>
              <strong>{error ? orders ? 'Orders may be out of date.' : 'Could not load orders.' : 'Order summary unavailable.'}</strong>
              {error && <p>{error}</p>}
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={fetching}>Retry</Button>
          </div>
        )}
        <p className="sr-only" role="status">
          {loading ? 'Loading orders…' : orders && `${orders.totalItems} orders. Page ${page}.`}
        </p>
        {orders && orders.items.length > 0 ? (
          <>
            <table
              className="orders-table"
              aria-busy={fetching}
              role="table"
              onClickCapture={(event) => {
                const trigger = event.target instanceof Element ? event.target.closest('button') : null
                // Ignore portalled popover buttons, keeping the original row button.
                if (trigger && event.currentTarget.contains(trigger)) {
                  const toggle = trigger.closest('tbody')?.querySelector<HTMLButtonElement>('.orders-toggle') ?? null
                  actionOrigin.current = { trigger, toggle }
                }
              }}
            >
              <caption className="sr-only">Orders matching the current search and filters</caption>
              <thead role="rowgroup">
                <tr role="row">
                  {columns.map((column) => (
                    <th
                      key={column}
                      scope="col"
                      role="columnheader"
                      aria-sort={sort.key === column ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}
                    >
                      <span className="orders-column-label">{adminOrderSortLabels[column]}</span>
                      <SortButton column={column} sort={sort} onSort={updateSort} />
                    </th>
                  ))}
                  <th role="columnheader" scope="col">Actions</th>
                </tr>
              </thead>
              {orders.items.map((order) => (
                <AdminOrderRow
                  key={order.id}
                  order={order}
                  expanded={expandedOrderId === order.id}
                  busy={busyIds.has(order.id) || Boolean(error) || (refundReview.submitting && refundReview.order?.id === order.id)}
                  onToggle={() => setExpandedOrderId((id) => id === order.id ? null : order.id)}
                  onSettle={manageOrders && canSettleAtCounter(order)
                    ? () => setPendingConfirmation({ kind: 'counter-payment', order }) : undefined}
                  onRefund={managePayments ? () => openRefund(order) : undefined}
                  onRefundContribution={manageOrders ? (contribution) => setPendingContributionTarget({
                    orderId: order.id,
                    paymentId: contribution.id,
                    fallbackOrder: order,
                    fallbackContribution: contribution,
                  }) : undefined}
                  canRefundOnline={managePayments}
                  canRefundOffline={manageOrders}
                  onReview={managePayments ? () => refundReview.open(order) : undefined}
                  onTransition={manageOrders ? (action) => handleTransition(order, action) : undefined}
                />
              ))}
            </table>
            <OrderPagination
              page={page} pageSize={pageSize} total={orders.totalItems} pages={orders.totalPages} loading={fetching}
              onPage={(value) => changePage({ page: value === 1 ? null : String(value) })}
              onSize={(value) => changePage({ pageSize: value === 20 ? null : String(value) })}
            />
          </>
        ) : loading ? (
          <div className="orders-placeholders" aria-hidden="true"><span /><span /><span /></div>
        ) : !error && (
          <section className="orders-empty">
            {hasFilters ? <SearchX /> : <ClipboardList />}
            <h2>{hasFilters ? 'No orders match the current filters.' : 'No orders yet'}</h2>
            {hasFilters ? (
              <Button type="button" variant="outline" onClick={resetFilters}>Clear filters</Button>
            ) : <p>New orders will appear here.</p>}
          </section>
        )}
      </Card>

      <AlertDialog
        open={pendingConfirmation !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingConfirmation(null)
          }
        }}
      >
        <AlertDialogContent className="order-decision orders-prompt" onCloseAutoFocus={restoreOrderFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingConfirmation?.kind === 'counter-payment' ? <Banknote aria-hidden="true" /> : <ListChecks aria-hidden="true" />}
              {pendingConfirmation?.kind === 'counter-payment'
                ? 'Record counter payment?'
                : pendingConfirmation
                  ? `${transitionLabels[pendingConfirmation.action]} this order?`
                  : 'Confirm order action'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingConfirmation?.kind === 'counter-payment'
                ? `${pendingConfirmation.order.orderNumber} will be marked paid for ${formatMoney(
                    pendingConfirmation.order.totalAmount,
                    pendingConfirmation.order.currency,
                  )}. Confirm that payment was received at the counter.`
                : pendingConfirmation
                  ? pendingConfirmation.order.status === 'Pending' && pendingConfirmation.action === 'MarkReady'
                    ? `${pendingConfirmation.order.orderNumber} will move directly from Pending to Ready, skipping acceptance and preparation.`
                    : `${pendingConfirmation.order.orderNumber} will be marked Completed. This remains visible in the status history.`
                  : 'Review this order action before continuing.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep current state</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const confirmation = pendingConfirmation
                setPendingConfirmation(null)
                if (confirmation?.kind === 'counter-payment') {
                  void handleCounterPayment(confirmation.order)
                } else if (confirmation) {
                  void submitTransition(confirmation.order, confirmation.action)
                }
              }}
            >
              {pendingConfirmation?.kind === 'counter-payment' ? 'Confirm payment' : 'Confirm change'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <RefundRequestReviewDialog
        onCloseAutoFocus={restoreOrderFocus}
        order={refundReview.order}
        environmentMode={processorMode(paymentEnvironment, refundReview.order?.latestPayment?.provider)}
        submitting={refundReview.submitting}
        note={refundReview.note}
        onNoteChange={refundReview.setNote}
        amount={refundReview.amount}
        onAmountChange={refundReview.setAmount}
        onClose={refundReview.close}
        onDecide={(decision, note, approvedCents) => void refundReview.decide(decision, note, approvedCents)}
      />

      <OrderRefundDialog
        onCloseAutoFocus={restoreOrderFocus}
        order={pendingRefundOrder}
        environmentMode={processorMode(paymentEnvironment, pendingRefundOrder?.latestPayment?.provider)}
        reason={refundReason}
        mode={refundMode}
        amount={refundAmount}
        submitting={refunding}
        onReasonChange={setRefundReason}
        onModeChange={setRefundMode}
        onAmountChange={setRefundAmount}
        onOpenChange={(open) => {
          if (!open && !refunding) {
            setPendingRefundOrder(null)
            setRefundReason('')
            setRefundMode('full')
            setRefundAmount('')
          }
        }}
        onConfirm={(payload) => void submitRefund(payload)}
      />

      <ContributionRefundDialog
        onCloseAutoFocus={restoreOrderFocus}
        target={activeContributionRefund}
        environmentMode={processorMode(paymentEnvironment, activeContributionRefund?.contribution.provider)}
        submitting={Boolean(activeContributionRefund && busyIds.has(activeContributionRefund.order.id))}
        onClose={() => setPendingContributionTarget(null)}
        onConfirm={(payload) => void submitContributionRefund(payload)}
      />

      <Dialog
        open={pendingTransition !== null}
        onOpenChange={(open) => {
          if (!open && !transitioning) {
            setPendingTransition(null)
            setTransitionReason('')
          }
        }}
      >
        <DialogContent className="order-decision orders-dialog" onCloseAutoFocus={restoreOrderFocus}>
          <DialogHeader>
            <DialogTitle>
              <ListChecks aria-hidden="true" />{pendingTransition ? transitionLabels[pendingTransition.action] : 'Update order'}
            </DialogTitle>
            <DialogDescription>
              {pendingTransition
                ? `${pendingTransition.order.orderNumber} · Add a reason for this status change.`
                : 'Add a reason for this status change.'}
            </DialogDescription>
          </DialogHeader>
          {pendingTransition ? (
            <OrderTransitionReasonField
              key={`${pendingTransition.order.id}-${pendingTransition.action}`}
              action={pendingTransition.action}
              value={transitionReason}
              onChange={setTransitionReason}
            />
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={transitioning}
              onClick={() => {
                setPendingTransition(null)
                setTransitionReason('')
              }}
            >
              Keep current status
            </Button>
            <Button
              type="button"
              variant={pendingTransition?.action === 'Reject' || pendingTransition?.action === 'Cancel' ? 'destructive' : 'default'}
              disabled={!transitionReason.trim() || transitioning || pendingTransition === null}
              onClick={() => {
                if (pendingTransition) {
                  void submitTransition(
                    pendingTransition.order,
                    pendingTransition.action,
                    transitionReason.trim(),
                  )
                }
              }}
            >
              {transitioning ? 'Updating' : 'Confirm change'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  )
}
