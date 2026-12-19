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

  it('separates the price of each dish and its options from the full line total', () => {
    const line = show().getByRole('list', { name: 'Order items' })
    expect(line).toHaveTextContent('2 × A$8.50')
    expect(line).toHaveTextContent('Finish · per item')
    expect(line).toHaveTextContent('Mozzarella × 2')
    expect(line).toHaveTextContent('+A$2.50')
    expect(line).toHaveTextContent('A$22.00')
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
