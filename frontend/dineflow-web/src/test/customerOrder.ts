import type { CustomerOrder, CustomerOrderItem, CustomerOrderItemOption } from '@/api/auth'

const createdAt = '2026-12-19T06:18:00Z'
const extra: CustomerOrderItemOption = {
  id: 'mozz', menuItemOptionId: null, groupNameSnapshot: 'Finish', optionNameSnapshot: 'Mozzarella',
  quantity: 2, priceAdjustmentSnapshot: 1.25, contributionCents: 500, allergensSnapshot: 'Milk',
  refundedAmountCents: 0, refundableAmountCents: 500, refundIneligibilityReason: null,
}
const item: CustomerOrderItem = {
  id: 'bread', orderId: 'order-1', menuItemId: null, itemNameSnapshot: 'Garlic Bread', imageUrl: null,
  quantity: 2, basePriceSnapshot: 8.5, unitPrice: 11, totalPrice: 22, selectedOptions: [extra],
  note: 'No onion', allergensSnapshot: 'Wheat', mayContainAllergensSnapshot: 'Soy',
  crossContactStatementSnapshot: 'Shared trays with sesame breads.',
  refundedQuantity: 0, refundedAmountCents: 0, refundableAmountCents: 2200, refundGranularity: 'Untouched',
  createdAt, updatedAt: null,
}
export const customerOrder: CustomerOrder = {
  id: item.orderId, orderNumber: 'ORD-20261219-551721', status: 1, orderType: 0,
  restaurantId: 'venue-1', restaurantName: 'The DineFlow Kitchen', restaurantLegalBusinessName: null,
  restaurantAbn: null, restaurantGstRegistered: false, restaurantPricesIncludeGst: false,
  restaurantPaymentPolicy: 'PayAtCounterAllowed', restaurantOnlinePaymentsEnabled: true,
  restaurantAddress: null, restaurantPhone: null, restaurantRefundContactEmail: null,
  restaurantCustomerSurchargeNotice: null, tableId: null, tableNumber: null, customerId: null,
  pickupCode: '#039', pickupNumber: 39, pickupDate: '2026-12-19', scheduledTime: null,
  totalAmount: 22, currency: 'AUD', paymentMethod: 'PayAtCounter', paymentStatus: 'Unpaid',
  orderItems: [item], customerNote: 'Leave at reception', createdAt, updatedAt: null,
  paidAt: null, unpaidExpiresAt: null, canCancelForRefund: false, cancellableForRefundAt: null,
  closureReason: null, refundRequests: [],
  refundBalance: { alreadyRefundedAmountCents: 0, refundableAmountCents: 0, unattributedRefundedAmountCents: 0 },
}
