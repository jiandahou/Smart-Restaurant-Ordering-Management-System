import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { CustomerOrder } from '@/api/auth'
import { customerOrder as order } from '@/test/customerOrder'
import { CustomerOrderCard } from './CustomerOrderCard'

const [item] = order.orderItems

function show(overrides: Partial<CustomerOrder> = {}) {
  render(
    <CustomerOrderCard order={{ ...order, ...overrides }} scope="Dine in">
      <button>Receipt</button>
    </CustomerOrderCard>,
  )
  return within(screen.getByRole('article', { name: order.orderNumber }))
}

describe('CustomerOrderCard', () => {
  it('keeps the full order reference, current pickup code and actions together', () => {
    const card = show()
    expect(card.getByRole('heading', { level: 2 })).toHaveTextContent('The DineFlow Kitchen')
    expect(card.getByText('#039')).toBeVisible()
    expect(card.getByText(/2 items/)).toBeInTheDocument()
    expect(card.getByText('Pay at counter')).toBeInTheDocument()
    expect(card.getByLabelText('Payment status: Unpaid')).toBeVisible()
    expect(card.getByRole('button', { name: 'Receipt' })).toBeEnabled()
  })

  it('falls back to the order number once and never derives a code from the pickup number', () => {
    const card = show({ restaurantName: null, pickupCode: '' })
    expect(card.getByRole('heading', { level: 2 })).toHaveTextContent(order.orderNumber)
    expect(card.getAllByText(order.orderNumber)).toHaveLength(1)
    expect(card.queryByText('Pickup')).not.toBeInTheDocument()
  })

  it('gives a seated diner their table and service instructions when ready', () => {
    const card = show({ status: 3, tableNumber: 'B12', tableId: 'table-12' })
    expect(card.getByText('Table').parentElement).toHaveTextContent('B12')
    expect(card.queryByText('#039')).not.toBeInTheDocument()
    expect(card.getByRole('status')).toHaveTextContent(/stay at your table/i)
  })

  it.each([
    ['Paid', 'Show #039 at the counter to collect your order.'],
    ['Unpaid', 'Show #039 and pay at the counter to collect your order.'],
  ] as const)('guides a %s takeaway order to the counter', (paymentStatus, message) => {
    const card = show({ status: 3, orderType: 1, paymentStatus })
    expect(card.getByText('Pickup').parentElement).toHaveTextContent('#039')
    expect(card.getByRole('status')).toHaveTextContent(message)
  })

  it('gives a collection fallback for an order without a table or pickup code', () => {
    const card = show({ status: 3, pickupCode: '', paymentStatus: 'Paid' })
    expect(card.getByRole('status')).toHaveTextContent(/show your order number/i)
  })

  it('never sends a fully refunded order to the counter', () => {
    const card = show({ status: 3, orderType: 1, paymentStatus: 'Refunded' })
    expect(card.queryByText(/collect your order/)).not.toBeInTheDocument()
    expect(card.queryByText('Pickup')).not.toBeInTheDocument()
  })

  it('explains the cancellation option after payment when the restaurant is late', () => {
    const card = show({ status: 0, paymentMethod: 'Online', paymentStatus: 'Paid', canCancelForRefund: true })
    expect(card.getByRole('status')).toHaveTextContent(/cancel now for a full refund/i)
  })

  it('warns about a pending payment before suggesting another attempt', () => {
    const card = show({ status: 0, paymentMethod: 'Online', paymentStatus: 'Pending' })
    expect(card.getByRole('status')).toHaveTextContent(/wait for confirmation/i)
  })

  it('separates the price of each dish and its options from the full line total', () => {
    const line = show().getByRole('list', { name: 'Order items' })
    expect(line).toHaveTextContent('2 × A$8.50')
    expect(line).toHaveTextContent('Finish · per item')
    expect(line).toHaveTextContent('Mozzarella × 2')
    expect(line).toHaveTextContent('+A$2.50')
    expect(line).toHaveTextContent('A$22.00')
  })

  it('distinguishes explicit Add and Extra names without changing quantities, prices or disclosures', () => {
    const [option] = item.selectedOptions
    const options = [
      { ...option, optionNameSnapshot: 'Add mozzarella', priceAdjustmentSnapshot: 1 },
      { ...option, id: 'butter', optionNameSnapshot: 'EXTRA garlic butter', quantity: 1, priceAdjustmentSnapshot: 0.5 },
    ]
    const line = show({ orderItems: [{ ...item, selectedOptions: options }] }).getByRole('list', { name: 'Order items' })
    expect(within(line).getByText('Add')).toHaveAttribute('data-kind', 'add')
    expect(within(line).getByText('EXTRA')).toHaveAttribute('data-kind', 'extra')
    expect(line).toHaveTextContent('Add mozzarella × 2+A$2.00')
    expect(line).toHaveTextContent('EXTRA garlic butter+A$0.50')
    expect(line).toHaveTextContent('Milk (Add mozzarella)')
    expect(line).toHaveTextContent('A$22.00')
  })

  it('leaves other option names intact regardless of price', () => {
    const options = ['Additional sauce', 'Extraordinary', 'Extra', 'No extra salt'].map((name) => ({
      ...item.selectedOptions[0], id: name, optionNameSnapshot: name, quantity: 1,
    }))
    const line = show({ orderItems: [{ ...item, selectedOptions: options }] }).getByRole('list', { name: 'Order items' })
    for (const option of options) {
      expect(within(line).getByText(option.optionNameSnapshot)).not.toHaveAttribute('data-kind')
    }
  })

  it('keeps options with replacement pricing without showing a misleading surcharge', () => {
    const card = show({ orderItems: [{ ...item, basePriceSnapshot: 6 }] })
    expect(card.getByText('2 × A$11.00')).toBeInTheDocument()
    expect(card.getByText('Mozzarella × 2')).toBeInTheDocument()
    expect(card.queryByText('+A$2.50')).not.toBeInTheDocument()
  })

  it('keeps dish and modifier disclosures with the item and distinguishes the two notes', () => {
    const card = show()
    const line = card.getByRole('list', { name: 'Order items' })
    expect(line).toHaveTextContent('Contains Wheat; Milk (Mozzarella)')
    expect(line).toHaveTextContent('May contain Soy')
    expect(line).toHaveTextContent('Shared trays with sesame breads.')
    expect(line).toHaveTextContent(/Item note\s*No onion/)
    expect(line).not.toHaveTextContent('Leave at reception')
    expect(card.getByText('Order note').parentElement).toHaveTextContent('Leave at reception')
  })

  const awaitingPayment = { status: 0, paymentMethod: 'Online', unpaidExpiresAt: '2027-03-01T09:48:00Z' } as const

  it('shows the server payment deadline for an unpaid online order', () => {
    const deadline = show(awaitingPayment).getByText(/Payment deadline/)
    expect(deadline.querySelector('time')).toHaveAttribute('datetime', '2027-03-01T09:48:00.000Z')
  })

  it.each([
    { unpaidExpiresAt: null }, { unpaidExpiresAt: 'invalid' }, { paymentMethod: 'PayAtCounter' },
    { paymentStatus: 'Pending' }, { paymentStatus: 'Paid' }, { status: 5 },
  ] as const)('omits inapplicable payment deadlines for %o', (overrides) => {
    expect(show({ ...awaitingPayment, ...overrides }).queryByText(/Payment deadline/)).not.toBeInTheDocument()
  })

  it.each([4, 5, 6])('retires the pickup code when the order reaches status %i', (status) => {
    expect(show({ status }).queryByText('#039')).not.toBeInTheDocument()
  })

  it('retains the reason for a rejection and the money already returned', () => {
    const card = show({
      status: 6, paymentStatus: 'Refunded',
      closureReason: { action: 'Reject', reason: 'Kitchen closed', endedByCustomer: false, at: order.createdAt },
      refundBalance: { ...order.refundBalance, alreadyRefundedAmountCents: 2200 },
    })
    expect(card.getByRole('status')).toHaveTextContent('Order rejected')
    expect(card.getByText('Kitchen closed')).toBeVisible()
    expect(card.getByText('Refunded to you').parentElement).toHaveTextContent('A$22.00')
  })
})
