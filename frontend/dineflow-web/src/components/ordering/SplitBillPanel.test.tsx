import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SplitBillApiError, type SplitBillResponse } from '@/api/splitBill'
import { getSafeMenuReturnPath } from '@/lib/customerMenuNavigation'
import { getFrontCounterBlockReason } from '@/lib/frontCounterManagement'
import { orderStillMatches } from '@/lib/frontCounterSettlement'
import { PaymentDetail } from '@/components/admin/AdminOrderDetail'
import { AdminOrderRow } from '@/components/admin/AdminOrderRow'
import { CounterOrderBill } from '@/components/service/CounterPickup'
import type { CounterRegister } from '@/components/service/useCounterRegister'
import type { AdminOrder } from '@/api/auth'

const api = vi.hoisted(() => ({
  getSplitBill: vi.fn(),
  configureSplitBill: vi.fn(),
  quoteSplitBill: vi.fn(),
  createSplitPayment: vi.fn(),
  getSplitPaymentStatus: vi.fn(),
  cancelSplitPayment: vi.fn(),
}))

vi.mock('@/api/splitBill', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/splitBill')>()),
  ...api,
}))

vi.mock('@/components/ordering/EmbeddedCheckout', () => ({
  EmbeddedCheckout: ({
    session,
    onSquareToken,
  }: {
    session: { provider: string; square?: { locationId: string; amountCents: number } }
    onSquareToken: (token: string, form: { locationId: string; amountCents: number }) => Promise<void>
  }) => (
    <div data-testid="embedded-checkout">
      <span>Provider: {session.provider}</span>
      {session.square && (
        <button
          type="button"
          onClick={() => void onSquareToken('cnon:test-card', session.square!)}
        >
          Complete Square mock
        </button>
      )}
    </div>
  ),
}))

const { SplitBillPanel } = await import('./SplitBillPanel')

const baseBill = (overrides: Partial<SplitBillResponse> = {}): SplitBillResponse => ({
  orderId: 'order-1',
  orderNumber: 'ORD-SPLIT-01',
  restaurantName: 'The DineFlow Kitchen',
  tableNumber: 'T2',
  currency: 'AUD',
  mode: null,
  splitCount: null,
  revision: 1,
  orderStatus: 'Pending',
  paymentStatus: 'Unpaid',
  totalCents: 10000,
  paidCents: 0,
  reservedCents: 0,
  remainingCents: 10000,
  availableCents: 10000,
  refundedCents: 0,
  isFullyPaid: false,
  canConfigure: true,
  canStartPayment: true,
  provider: 'Square',
  shares: [],
  items: [],
  myActivePaymentId: null,
  ...overrides,
})

describe('SplitBillPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('configures Equal AA split, quotes server share, and pays via Square without claiming full settlement', async () => {
    const user = userEvent.setup()
    api.getSplitBill.mockResolvedValueOnce(baseBill())
    const equalBill = baseBill({
      mode: 'Equal',
      splitCount: 3,
      revision: 2,
      shares: [
        { index: 0, amountCents: 3334, status: 'Available', isMine: false },
        { index: 1, amountCents: 3333, status: 'Available', isMine: false },
        { index: 2, amountCents: 3333, status: 'Available', isMine: false },
      ],
    })
    api.configureSplitBill.mockResolvedValueOnce(equalBill)
    api.quoteSplitBill.mockResolvedValueOnce({
      revision: 2,
      amountCents: 3334,
      currency: 'AUD',
      remainingAfterPaymentCents: 6666,
      provider: 'Square',
      square: {
        applicationId: 'sandbox-sq0idb-demo',
        locationId: 'LOC1',
        sandbox: true,
        amountCents: 3334,
        currency: 'AUD',
        countryCode: 'AU',
      },
    })
    api.createSplitPayment.mockResolvedValueOnce({
      paymentId: 'pay-1',
      orderId: 'order-1',
      provider: 'Square',
      mode: 'complete',
      amountCents: 3334,
      currency: 'AUD',
      paymentStatus: 'Paid',
      orderPaymentStatus: 'PartiallyPaid',
      remainingCents: 6666,
      isFullyPaid: false,
      revision: 3,
    })
    api.getSplitBill.mockResolvedValueOnce({
      ...equalBill,
      paidCents: 3334,
      remainingCents: 6666,
      availableCents: 6666,
      paymentStatus: 'PartiallyPaid',
      canConfigure: false,
      revision: 3,
      shares: [
        { index: 0, amountCents: 3334, status: 'Paid', isMine: true },
        { index: 1, amountCents: 3333, status: 'Available', isMine: false },
        { index: 2, amountCents: 3333, status: 'Available', isMine: false },
      ],
    })

    render(
      <SplitBillPanel
        cartId="cart-1"
        participantToken="tok-1"
        onViewOrders={vi.fn()}
        onReturnToMenu={vi.fn()}
      />,
    )

    await screen.findByRole('button', { name: /Equal \(AA\)/i })
    await user.click(screen.getByRole('button', { name: /Equal \(AA\)/i }))
    await screen.findByRole('button', { name: /Share 1/i })

    await user.click(screen.getByRole('button', { name: /Share 1/i }))
    await user.click(screen.getByRole('button', { name: /Pay .*33\.34/i }))

    await screen.findByTestId('embedded-checkout')
    await user.click(screen.getByRole('button', { name: 'Complete Square mock' }))

    expect(await screen.findByText('Your share is paid')).toBeInTheDocument()
    expect(screen.getByText(/still remaining for the table/i)).toBeInTheDocument()
    expect(screen.queryByText('Bill fully paid!')).not.toBeInTheDocument()
    expect(api.createSplitPayment).toHaveBeenCalledWith(
      'cart-1',
      'tok-1',
      expect.objectContaining({
        expectedRevision: 2,
        shareIndices: [0],
        checkout: {
          squareToken: 'cnon:test-card',
          locationId: 'LOC1',
          amountCents: 3334,
        },
      }),
      expect.any(String),
    )
  })

  it('disables paid and reserved units in Items mode and clears stale selection on conflict', async () => {
    const user = userEvent.setup()
    api.getSplitBill.mockResolvedValueOnce(
      baseBill({
        mode: 'Items',
        revision: 4,
        canConfigure: false,
        totalCents: 4500,
        paidCents: 1500,
        remainingCents: 3000,
        availableCents: 3000,
        paymentStatus: 'PartiallyPaid',
        items: [
          {
            orderItemId: 'item-1',
            name: 'Classic Burger',
            quantity: 3,
            unitAmountCents: 1500,
            options: ['Extra cheese'],
            units: [
              { index: 0, status: 'Paid', isMine: false },
              { index: 1, status: 'Available', isMine: false },
              { index: 2, status: 'Reserved', isMine: false },
            ],
          },
        ],
      }),
    )

    api.quoteSplitBill.mockRejectedValueOnce(
      new SplitBillApiError('Another diner has already paid for this item.', 409, 'ALLOCATION_UNAVAILABLE', 5, false),
    )
    api.getSplitBill.mockResolvedValueOnce(
      baseBill({
        mode: 'Items',
        revision: 5,
        canConfigure: false,
        totalCents: 4500,
        paidCents: 3000,
        remainingCents: 1500,
        availableCents: 1500,
        paymentStatus: 'PartiallyPaid',
        items: [
          {
            orderItemId: 'item-1',
            name: 'Classic Burger',
            quantity: 3,
            unitAmountCents: 1500,
            options: ['Extra cheese'],
            units: [
              { index: 0, status: 'Paid', isMine: false },
              { index: 1, status: 'Paid', isMine: false },
              { index: 2, status: 'Available', isMine: false },
            ],
          },
        ],
      }),
    )

    render(
      <SplitBillPanel
        cartId="cart-1"
        participantToken="tok-2"
        onViewOrders={vi.fn()}
        onReturnToMenu={vi.fn()}
      />,
    )

    const unit1 = await screen.findByRole('button', { name: /Classic Burger, portion 1, .*paid/i })
    const unit2 = screen.getByRole('button', { name: /Classic Burger, portion 2/i })
    const unit3 = screen.getByRole('button', { name: /Classic Burger, portion 3, .*reserved/i })

    expect(unit1).toBeDisabled()
    expect(unit2).toBeEnabled()
    expect(unit3).toBeDisabled()

    await user.click(unit2)
    await user.click(screen.getByRole('button', { name: /Pay .*15\.00/i }))

    await waitFor(() => {
      expect(screen.getByText('Another diner has already paid for this item.')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: /Classic Burger, portion 2, .*paid/i })).toBeDisabled()
  })

  it('shows waiting message for non-submitter when split mode is not yet configured', async () => {
    api.getSplitBill.mockResolvedValueOnce(baseBill({ canConfigure: false, mode: null }))
    render(
      <SplitBillPanel
        cartId="cart-1"
        participantToken="tok-guest"
        onViewOrders={vi.fn()}
        onReturnToMenu={vi.fn()}
      />,
    )

    expect(
      await screen.findByText(/Waiting for the diner who submitted this order to choose how to split/i),
    ).toBeInTheDocument()
  })

  it('replays exact immutable Stripe request and UUID key after PROVIDER_PENDING without re-quoting', async () => {
    const user = userEvent.setup()
    const stripeBill = baseBill({
      provider: 'Stripe',
      mode: 'Equal',
      splitCount: 2,
      revision: 3,
      canConfigure: false,
      shares: [
        { index: 0, amountCents: 5000, status: 'Available', isMine: false },
        { index: 1, amountCents: 5000, status: 'Available', isMine: false },
      ],
    })
    api.getSplitBill.mockResolvedValue(stripeBill)
    api.quoteSplitBill.mockResolvedValueOnce({
      revision: 3,
      amountCents: 5000,
      currency: 'AUD',
      remainingAfterPaymentCents: 5000,
      provider: 'Stripe',
      square: null,
    })
    api.createSplitPayment
      .mockRejectedValueOnce(new SplitBillApiError('Retry this payment with the same key.', 503, 'PROVIDER_PENDING', 3, true))
      .mockResolvedValueOnce({
        paymentId: 'pay-stripe-1',
        orderId: 'order-1',
        provider: 'Stripe',
        mode: 'embedded',
        amountCents: 5000,
        currency: 'AUD',
        paymentStatus: 'Pending',
        orderPaymentStatus: 'Pending',
        revision: 4,
        stripe: { publishableKey: 'pk_test', accountId: 'acct_1', clientSecret: 'cs_sec' },
      })

    render(
      <SplitBillPanel
        cartId="cart-1"
        participantToken="tok-1"
        onViewOrders={vi.fn()}
        onReturnToMenu={vi.fn()}
      />,
    )

    await user.click(await screen.findByRole('button', { name: /Share 1/i }))
    await user.click(screen.getByRole('button', { name: /Pay .*50\.00/i }))

    const retryBtn = await screen.findByRole('button', { name: /Retry pending payment safely/i })
    await user.click(retryBtn)

    await screen.findByTestId('embedded-checkout')
    expect(api.quoteSplitBill).toHaveBeenCalledTimes(1)
    expect(api.createSplitPayment).toHaveBeenCalledTimes(2)
    expect(api.createSplitPayment.mock.calls[0][3]).toBe(api.createSplitPayment.mock.calls[1][3])
    expect(api.createSplitPayment.mock.calls[0][2]).toEqual(api.createSplitPayment.mock.calls[1][2])
  })

  it('keeps polling state when cancel returns HTTP 202', async () => {
    const user = userEvent.setup()
    const heldBill = baseBill({
      provider: 'Stripe',
      mode: 'Equal',
      splitCount: 2,
      revision: 4,
      reservedCents: 5000,
      availableCents: 5000,
      canConfigure: false,
      canStartPayment: false,
      myActivePaymentId: 'pay-held-1',
      shares: [
        { index: 0, amountCents: 5000, status: 'Reserved', isMine: true },
        { index: 1, amountCents: 5000, status: 'Available', isMine: false },
      ],
    })
    api.getSplitBill.mockResolvedValue(heldBill)
    api.cancelSplitPayment.mockResolvedValueOnce({ status: 202, bill: heldBill })

    render(
      <SplitBillPanel
        cartId="cart-1"
        participantToken="tok-1"
        onViewOrders={vi.fn()}
        onReturnToMenu={vi.fn()}
      />,
    )

    await user.click(await screen.findByRole('button', { name: /Cancel my pending payment/i }))
    expect(await screen.findByText(/Waiting for provider confirmation before releasing/i)).toBeInTheDocument()
  })

  it('validates Stripe split checkout return path and invalidates stale front counter settlement', () => {
    const validCartId = '11111111-1111-4111-8111-111111111111'
    expect(getSafeMenuReturnPath(`/checkout?cart=${validCartId}&split=1`)).toBe(`/checkout?cart=${validCartId}&split=1`)
    expect(getSafeMenuReturnPath('/checkout?cart=not-a-uuid&split=1')).toBeNull()
    expect(getSafeMenuReturnPath('//evil.test/checkout?cart=' + validCartId + '&split=1')).toBeNull()

    const baseOrder = {
      id: 'ord-1', restaurantId: 'r-1', tableSessionId: null, currency: 'AUD', totalAmount: 100,
      status: 'Pending', paymentStatus: 'PartiallyPaid', paymentMethod: 'Online',
      paymentRevision: 2,
      paymentSummary: {
        totalCents: 10000, paidCents: 3334, reservedCents: 0, remainingCents: 6666,
        refundedCents: 0, netCollectedCents: 3334, paymentCount: 1, isSplit: true, isMixedTender: false,
      },
    } as unknown as AdminOrder

    expect(orderStillMatches({ kind: 'order', order: baseOrder, action: 'recordPayment' }, baseOrder)).toBe(true)
    expect(orderStillMatches(
      { kind: 'order', order: baseOrder, action: 'recordPayment' },
      { ...baseOrder, paymentRevision: 3, paymentSummary: { ...baseOrder.paymentSummary!, paidCents: 6667, remainingCents: 3333 } },
    )).toBe(false)
  })

  it('shows remaining amount due on Front Counter and aggregated refunds + Mixed label in Admin (DF-02, DF-03, P2)', () => {
    const partialOrder = {
      id: 'ord-partial',
      orderNumber: 'ORD-20261231-321049',
      restaurantId: 'r-1',
      restaurantName: 'The DineFlow Kitchen',
      tableId: 't-1',
      tableNumber: 'T1',
      pickupCode: 'T1-004',
      orderType: 'DineIn',
      currency: 'AUD',
      totalAmount: 25.41,
      status: 'Pending',
      paymentStatus: 'PartiallyPaid',
      paymentMethod: 'Online',
      paymentAttempts: 2,
      canProcess: false,
      availableActions: [],
      createdAt: '2026-12-31T02:04:26Z',
      updatedAt: '2026-12-31T02:04:45Z',
      items: [],
      paymentSummary: {
        totalCents: 2541, paidCents: 1691, reservedCents: 0, remainingCents: 850,
        refundedCents: 0, netCollectedCents: 1691, paymentCount: 2, isSplit: true, isMixedTender: false,
      },
      payments: [
        { id: 'p1', provider: 'Square', tenderType: null, status: 'Paid', amountCents: 950, refundedAmountCents: 0, refundableAmountCents: 950, platformFeeAmountCents: 0, paidAt: null, splitMode: 'Items' },
        { id: 'p2', provider: 'Square', tenderType: null, status: 'Paid', amountCents: 741, refundedAmountCents: 0, refundableAmountCents: 741, platformFeeAmountCents: 0, paidAt: null, splitMode: 'Items' },
      ],
    } as unknown as AdminOrder

    expect(getFrontCounterBlockReason(partialOrder)).toMatch(/Partially paid online/i)

    const stubTill = { openOrder: vi.fn(), openReversal: vi.fn(), printReceipt: vi.fn() } as unknown as CounterRegister
    const { unmount } = render(<CounterOrderBill order={partialOrder} till={stubTill} disabled={false} openTable={vi.fn()} />)
    expect(screen.getByText(/A\$8\.50/)).toBeInTheDocument()
    expect(screen.getByText(/A\$16\.91 paid of A\$25\.41/i)).toBeInTheDocument()
    unmount()

    const mixedOrder = {
      ...partialOrder,
      paymentStatus: 'Paid',
      paymentAttempts: 3,
      latestPayment: {
        id: 'p3', provider: 'CounterCard', status: 'Paid', amountCents: 850, currency: 'aud',
        refundCount: 0, refundedAmountCents: 0, refundableAmountCents: 850, hasPendingRefund: false,
        refunds: [], createdAt: '2026-12-31T02:07:10Z', updatedAt: '2026-12-31T02:07:10Z', paidAt: '2026-12-31T02:07:10Z', failedAt: null,
      },
      paymentSummary: {
        totalCents: 2541, paidCents: 2541, reservedCents: 0, remainingCents: 0,
        refundedCents: 0, netCollectedCents: 2541, paymentCount: 3, isSplit: true, isMixedTender: true,
      },
      payments: [
        { id: 'p3', provider: 'CounterCard', tenderType: 'Card', status: 'Paid', amountCents: 850, refundedAmountCents: 0, refundableAmountCents: 850, platformFeeAmountCents: 0, paidAt: null, splitMode: null },
        { id: 'p2', provider: 'Square', tenderType: null, status: 'Paid', amountCents: 741, refundedAmountCents: 0, refundableAmountCents: 741, platformFeeAmountCents: 0, paidAt: null, splitMode: 'Items' },
        { id: 'p1', provider: 'Square', tenderType: null, status: 'Paid', amountCents: 950, refundedAmountCents: 0, refundableAmountCents: 950, platformFeeAmountCents: 0, paidAt: null, splitMode: 'Items' },
      ],
    } as unknown as AdminOrder

    const { container, unmount: unmountDetail } = render(<PaymentDetail order={mixedOrder} />)
    expect(container.querySelector('.order-refund-summary')?.textContent).toMatch(/A\$25\.41\s*still refundable/i)
    expect(screen.getByText(/Online refundable A\$16\.91/i)).toBeInTheDocument()
    expect(screen.getByText(/Offline refundable A\$8\.50/i)).toBeInTheDocument()
    unmountDetail()

    render(
      <table>
        <AdminOrderRow order={mixedOrder} expanded={false} busy={false} onToggle={vi.fn()} />
      </table>,
    )
    expect(screen.getByText('Mixed')).toBeInTheDocument()
  })
})
