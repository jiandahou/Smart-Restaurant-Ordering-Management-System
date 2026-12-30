import { getAdminOrders, getAdminRefundRequests, getAdminRefunds } from '@/api/auth'
import { fetchAllExportRows, serializeCsv, type CsvCell } from '@/lib/paymentCsvExport'
import { paymentParameters, type PaymentQuery } from './paymentQuery'

function downloadCsv(filename: string, headers: string[], rows: CsvCell[][]) {
  const csv = serializeCsv(headers, rows)
  const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

export async function exportPayments(query: PaymentQuery) {
  const input = paymentParameters(query)
  const exportDate = new Date().toISOString().slice(0, 10)
  if (input.view === 'orders') {
    const rows = await fetchAllExportRows((exportPage) => getAdminOrders({ ...input.params, page: exportPage, pageSize: 100 }))
    downloadCsv(
      `dineflow-payment-orders-${exportDate}.csv`,
      ['Order', 'Restaurant', 'Customer', 'Order status', 'Payment status', 'Method', 'Amount', 'Platform fee', 'Provider fee', 'Net before refunds', 'Currency', 'Created', 'Payment reference', 'Checkout session', 'Provider'],
      rows.map((order) => {
        const payment = order.latestPayment
        const providerFeeCents = payment?.provider === 'Square'
          ? payment.squareFeeAmountCents
          : payment?.stripeFeeAmountCents
        return [
          order.orderNumber,
          order.restaurantName,
          order.customerName || order.customerEmail,
          order.status,
          order.paymentStatus,
          order.paymentMethod,
          order.totalAmount,
          payment?.platformFeeAmountCents != null ? payment.platformFeeAmountCents / 100 : null,
          providerFeeCents != null ? providerFeeCents / 100 : null,
          payment?.netAmountCents != null ? payment.netAmountCents / 100 : null,
          order.currency,
          order.createdAt,
          payment?.providerPaymentIntentId,
          payment?.providerCheckoutSessionId,
          payment?.provider,
        ]
      }),
    )
  } else if (input.view === 'requests') {
    const rows = await fetchAllExportRows((exportPage) => getAdminRefundRequests({ ...input.params, page: exportPage, pageSize: 100 }))
    downloadCsv(
      `dineflow-refund-requests-${exportDate}.csv`,
      ['Request', 'Order', 'Restaurant', 'Customer', 'Status', 'Requested amount', 'Original payment', 'Already refunded', 'Refundable balance', 'Currency', 'Reason', 'Admin note', 'Created', 'Reviewed', 'Payment reference', 'Provider'],
      rows.map((request) => [
        request.id,
        request.orderNumber,
        request.restaurantName,
        request.customerName || request.customerEmail,
        request.status,
        request.requestedAmountCents / 100,
        request.originalPaymentAmountCents / 100,
        request.alreadyRefundedAmountCents / 100,
        request.refundableAmountCents / 100,
        request.currency,
        request.reason,
        request.adminNote,
        request.createdAt,
        request.reviewedAt,
        request.providerPaymentIntentId,
        request.provider,
      ]),
    )
  } else {
    const rows = await fetchAllExportRows((exportPage) => getAdminRefunds({ ...input.params, page: exportPage, pageSize: 100 }))
    downloadCsv(
      `dineflow-refund-history-${exportDate}.csv`,
      ['Refund', 'Payment reference', 'Order', 'Restaurant', 'Customer', 'Status', 'Amount', 'Platform fee returned', 'Provider fee adjustment', 'Currency', 'Reason', 'Failure reason', 'Created', 'Updated', 'Provider'],
      rows.map((refund) => [
        refund.providerRefundId || refund.id,
        refund.providerPaymentIntentId,
        refund.orderNumber,
        refund.restaurantName,
        refund.customerName || refund.customerEmail,
        refund.status,
        refund.amountCents / 100,
        refund.platformFeeRefundedCents != null ? refund.platformFeeRefundedCents / 100 : null,
        refund.processingFeeAdjustmentCents != null ? refund.processingFeeAdjustmentCents / 100 : null,
        refund.currency,
        refund.reason,
        refund.failureReason,
        refund.createdAt,
        refund.refundedAt || refund.failedAt || refund.updatedAt,
        refund.provider,
      ]),
    )
  }
}
