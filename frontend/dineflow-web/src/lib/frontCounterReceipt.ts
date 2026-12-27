import type { AdminOrder, FrontCounterTableDetail, FrontCounterTender } from '@/api/auth'
import { formatServiceCode } from './serviceCode'
import {
  buildReceiptLinePricing, buildReceiptPaymentSummary, formatReceiptDateTime, formatReceiptMoney, gstIncludedInTotal,
  resolveReceiptTitle, type ReceiptDocument,
} from './receipt'

export type CounterTenderDetails = {
  tender?: FrontCounterTender
  amountReceived?: number
  changeDue?: number
}

export type ReceiptPrintTarget = CounterTenderDetails & {
  requestedAt: number
  paid?: boolean
  completed?: boolean
} & (
  | { kind: 'order'; order: AdminOrder }
  | { kind: 'table'; table: FrontCounterTableDetail }
)

export function buildReceipt(target: ReceiptPrintTarget, printedAt: Date): ReceiptDocument {
  if (target.kind === 'order') {
    const order = target.order
    const payment = buildReceiptPaymentSummary({
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      totalAmount: order.totalAmount,
      refundedAmountCents: order.latestPayment?.refundedAmountCents ?? 0,
    })
    const currency = order.currency
    // Dine-in used to print just "Table P2", which left the receipt with no called number at all.
    const code = formatServiceCode(order)

    return {
      documentTitle: resolveReceiptTitle(order.restaurantGstRegistered ?? false, payment.isPaid),
      scopeLabel: order.orderType === 'Takeaway' ? 'Pickup receipt' : 'Counter receipt',
      code,
      supplier: {
        restaurantName: order.restaurantName ?? 'Assigned restaurant',
        legalBusinessName: order.restaurantLegalBusinessName ?? null,
        abn: order.restaurantAbn ?? null,
        address: order.restaurantAddress ?? null,
        phone: order.restaurantPhone ?? null,
      },
      issuedAt: new Date(order.createdAt),
      currency,
      gstAmount: gstIncludedInTotal(order.totalAmount, order.restaurantGstRegistered ?? false),
      items: order.items.map((item) => ({
        id: item.id,
        quantity: item.quantity,
        name: item.itemNameSnapshot?.trim() || 'Unnamed item',
        totalPrice: item.totalPrice,
        note: item.note,
        ...buildReceiptLinePricing({
          quantity: item.quantity,
          basePrice: item.basePriceSnapshot,
          unitPrice: item.unitPrice,
          options: item.selectedOptions,
          currency,
        }),
      })),
      totalAmount: order.totalAmount,
      amountDue: payment.amountDue,
      surchargeNotice: order.restaurantCustomerSurchargeNotice ?? null,
      refundContactEmail: order.restaurantRefundContactEmail ?? null,
      meta: [
        { label: 'Order', value: order.orderNumber },
        { label: 'Type', value: getOrderTypeLabel(order.orderType) },
        { label: 'Status', value: target.completed ? 'Completed' : order.status },
        { label: 'Payment', value: payment.statusLabel },
        { label: 'Method', value: payment.methodLabel },
        ...(payment.hasRefund ? [
          { label: 'Refunded', value: formatReceiptMoney(payment.refundedAmount, currency) },
          { label: 'Net paid', value: formatReceiptMoney(payment.netPaidAmount, currency) },
        ] : []),
        ...(target.tender ? [{ label: 'Tender', value: target.tender }] : []),
        ...(target.amountReceived !== undefined
          ? [{ label: 'Received', value: formatReceiptMoney(target.amountReceived, currency) }]
          : []),
        ...(target.changeDue !== undefined
          ? [{ label: 'Change', value: formatReceiptMoney(target.changeDue, currency) }]
          : []),
        { label: 'Date', value: formatReceiptDateTime(order.createdAt) },
        { label: 'Printed', value: formatReceiptDateTime(printedAt) },
      ],
    }
  }

  const table = target.table
  const currency = table.currency
  const refunds = table.activeOrders.reduce((total, order) => total + (order.latestPayment?.refundedAmountCents ?? 0), 0)

  return {
    documentTitle: resolveReceiptTitle(table.restaurantGstRegistered, target.paid ?? false),
    scopeLabel: target.completed ? 'Table receipt' : 'Table bill',
    code: `Table ${table.tableNumber}`,
    supplier: {
      restaurantName: table.restaurantName,
      legalBusinessName: table.restaurantLegalBusinessName,
      abn: table.restaurantAbn,
      address: table.restaurantAddress,
      phone: table.restaurantPhone,
    },
    issuedAt: table.openedAt ? new Date(table.openedAt) : printedAt,
    currency,
    gstAmount: gstIncludedInTotal(table.totalAmount, table.restaurantGstRegistered),
    items: table.mergedItems.map((item) => ({
      id: item.orderItemIds.join('-'),
      quantity: item.quantity,
      name: item.itemName,
      totalPrice: item.totalPrice,
      note: item.note,
      ...buildReceiptLinePricing({
        quantity: item.quantity,
        basePrice: item.basePriceSnapshot,
        unitPrice: item.unitPrice,
        options: item.selectedOptions,
        currency,
      }),
    })),
    totalAmount: table.totalAmount,
    amountDue: target.paid ? 0 : table.amountDue,
    surchargeNotice: table.restaurantCustomerSurchargeNotice,
    refundContactEmail: table.restaurantRefundContactEmail,
    meta: [
      { label: 'Orders', value: String(table.activeOrderCount) },
      { label: 'Items', value: String(table.itemCount) },
      { label: 'Status', value: target.completed ? 'Completed' : (table.activeOrderCount > 0 ? 'Open' : 'Idle') },
      { label: 'Payment', value: target.paid ? 'Settled' : formatReceiptMoney(table.amountDue, currency) },
      ...(refunds > 0 ? [{ label: 'Refunded', value: formatReceiptMoney(refunds / 100, currency) }] : []),
      ...(target.tender ? [{ label: 'Tender', value: target.tender }] : []),
      ...(target.amountReceived !== undefined
        ? [{ label: 'Received', value: formatReceiptMoney(target.amountReceived, currency) }]
        : []),
      ...(target.changeDue !== undefined
        ? [{ label: 'Change', value: formatReceiptMoney(target.changeDue, currency) }]
        : []),
      { label: 'Opened', value: table.openedAt ? formatReceiptDateTime(table.openedAt) : '-' },
      { label: 'Printed', value: formatReceiptDateTime(printedAt) },
    ],
  }
}

function getOrderTypeLabel(orderType: AdminOrder['orderType']) {
  if (orderType === 'DineIn') return 'Dine in'
  if (orderType === 'Takeaway') return 'Takeaway'
  return 'Scheduled'
}
