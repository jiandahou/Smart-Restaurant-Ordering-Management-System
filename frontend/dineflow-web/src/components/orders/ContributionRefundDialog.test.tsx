import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { AdminOrder, AdminOrderPaymentContribution } from '@/api/auth'
import { PaymentDetail } from '@/components/admin/AdminOrderDetail'
import { clearContributionRefundKey } from './contributionRefundHelpers'
import { ContributionRefundDialog } from './ContributionRefundDialog'

const baseOrder = {
  id: 'ord-mixed-1',
  orderNumber: 'ORD-20261231-321049',
  restaurantId: 'rest-1',
  restaurantName: 'The DineFlow Kitchen',
  currency: 'AUD',
  tableId: 't-1',
  tableNumber: 'T1',
  orderType: 'DineIn',
  status: 'Pending',
  paymentStatus: 'Paid',
  paymentMethod: 'Online',
  paymentAttempts: 4,
  totalAmount: 35.41,
  canProcess: true,
  availableActions: ['Accept'],
  createdAt: '2026-12-31T02:04:26Z',
  updatedAt: '2026-12-31T02:07:10Z',
  items: [],
  latestPayment: {
    id: 'p-counter-111',
    provider: 'CounterCard',
    status: 'Paid',
    amountCents: 850,
    currency: 'aud',
    refundCount: 0,
    refundedAmountCents: 0,
    refundableAmountCents: 850,
    hasPendingRefund: false,
    refunds: [],
    createdAt: '2026-12-31T02:07:10Z',
    updatedAt: '2026-12-31T02:07:10Z',
    paidAt: '2026-12-31T02:07:10Z',
    failedAt: null,
  },
  paymentSummary: {
    totalCents: 3541,
    paidCents: 3541,
    reservedCents: 0,
    remainingCents: 0,
    refundedCents: 950,
    netCollectedCents: 2591,
    paymentCount: 4,
    isSplit: true,
    isMixedTender: true,
  },
  payments: [
    {
      id: 'p-counter-111',
      provider: 'CounterCard',
      tenderType: 'Card',
      status: 'Paid',
      amountCents: 850,
      refundedAmountCents: 0,
      refundableAmountCents: 850,
      platformFeeAmountCents: 0,
      paidAt: '2026-12-31T02:07:10Z',
      splitMode: null,
    },
    {
      id: 'sq-aaa111',
      provider: 'Square',
      tenderType: null,
      status: 'Paid',
      amountCents: 741,
      refundedAmountCents: 0,
      refundableAmountCents: 741,
      platformFeeAmountCents: 0,
      paidAt: '2026-12-31T02:04:45Z',
      splitMode: 'Items',
    },
    {
      id: 'sq-pend22',
      provider: 'Square',
      tenderType: null,
      status: 'Paid',
      amountCents: 1000,
      refundedAmountCents: 0,
      refundableAmountCents: 700, // 300c pending refund in flight
      platformFeeAmountCents: 0,
      paidAt: '2026-12-31T02:05:00Z',
      splitMode: 'Items',
    },
    {
      id: 'sq-done33',
      provider: 'Square',
      tenderType: null,
      status: 'Refunded',
      amountCents: 950,
      refundedAmountCents: 950,
      refundableAmountCents: 0,
      platformFeeAmountCents: 0,
      paidAt: '2026-12-31T02:04:36Z',
      splitMode: 'Items',
    },
  ],
} as unknown as AdminOrder

describe('Per-contribution split refund UI', () => {
  it('renders Refund/Offline refund with short refs, disables pending-refund contributions, and respects Staff offline-only permissions', async () => {
    const user = userEvent.setup()
    const onRefundContribution = vi.fn()
    const { rerender } = render(
      <PaymentDetail
        order={baseOrder}
        onRefundContribution={onRefundContribution}
        canRefundOnline
        canRefundOffline
      />,
    )

    const onlineBtn = screen.getByRole('button', { name: /Refund Square payment #sq-aaa/i })
    const offlineBtn = screen.getByRole('button', { name: /Record offline refund for Card payment #p-coun/i })
    expect(onlineBtn).toBeEnabled()
    expect(offlineBtn).toBeEnabled()

    // Pending partial refund contribution (1000 - 0 - 700 = 300 pending) must NOT expose a Refund button
    expect(screen.queryByRole('button', { name: /#sq-pen/i })).not.toBeInTheDocument()
    expect(screen.getByText(/Refund awaiting confirmation/i)).toBeInTheDocument()

    // Already fully refunded contribution hides button
    expect(screen.queryByRole('button', { name: /#sq-don/i })).not.toBeInTheDocument()

    await user.click(onlineBtn)
    expect(onRefundContribution).toHaveBeenCalledWith(baseOrder.payments![1], onlineBtn)

    await user.click(offlineBtn)
    expect(onRefundContribution).toHaveBeenCalledWith(baseOrder.payments![0], offlineBtn)

    // Staff permission: offline allowed, online hidden
    rerender(
      <PaymentDetail
        order={baseOrder}
        onRefundContribution={onRefundContribution}
        canRefundOnline={false}
        canRefundOffline
      />,
    )
    expect(screen.queryByRole('button', { name: /Refund Square payment #sq-aaa/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Record offline refund for Card payment #p-coun/i })).toBeEnabled()
  })

  it('enforces Live order-number confirmation, blocks unknown/unconfigured mode, and preserves idempotency key across close/reopen', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const contribution = baseOrder.payments![1] as AdminOrderPaymentContribution
    clearContributionRefundKey(contribution.id, 500, '')

    // Unknown environment mode blocks online submit
    const { rerender } = render(
      <ContributionRefundDialog
        target={{ order: baseOrder, contribution }}
        environmentMode={null}
        submitting={false}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )
    expect(screen.getByRole('button', { name: /Refund/i })).toBeDisabled()

    // Live mode requires typing exact order number
    rerender(
      <ContributionRefundDialog
        target={{ order: baseOrder, contribution }}
        environmentMode="Live"
        submitting={false}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )
    const amountInput = screen.getByLabelText(/Refund amount/i)
    await user.clear(amountInput)
    await user.type(amountInput, '5.00')

    const liveSubmit = screen.getByRole('button', { name: /Refund .*5\.00/i })
    expect(liveSubmit).toBeDisabled()

    await user.type(screen.getByLabelText(/Type ORD-20261231-321049 to confirm/i), 'ORD-20261231-321049')
    expect(liveSubmit).toBeEnabled()
    await user.click(liveSubmit)

    // Simulate closing and reopening after ambiguous failure: same key must be reused!
    rerender(
      <ContributionRefundDialog
        target={null}
        environmentMode="Live"
        submitting={false}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )
    rerender(
      <ContributionRefundDialog
        target={{ order: baseOrder, contribution }}
        environmentMode="Live"
        submitting={false}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )
    const reopenedAmount = screen.getByLabelText(/Refund amount/i)
    await user.clear(reopenedAmount)
    await user.type(reopenedAmount, '5.00')
    await user.type(screen.getByLabelText(/Type ORD-20261231-321049 to confirm/i), 'ORD-20261231-321049')
    await user.click(screen.getByRole('button', { name: /Refund .*5\.00/i }))

    expect(onConfirm).toHaveBeenCalledTimes(2)
    expect(onConfirm.mock.calls[0][0].idempotencyKey).toBe(onConfirm.mock.calls[1][0].idempotencyKey)
  })

  it('allows offline counter refunds even when online processor is Unconfigured and requires reason with aria-describedby', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const contribution = baseOrder.payments![0] as AdminOrderPaymentContribution

    render(
      <ContributionRefundDialog
        target={{ order: baseOrder, contribution }}
        environmentMode="Unconfigured"
        submitting={false}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    const submitBtn = screen.getByRole('button', { name: /Record offline refund .*8\.50/i })
    const reasonBox = screen.getByLabelText(/Reason \(required\)/i)
    expect(submitBtn).toBeDisabled()
    expect(reasonBox).toBeRequired()
    // Deferred empty error before interaction
    expect(screen.queryByText(/A reason is required/i)).not.toBeInTheDocument()

    await user.click(reasonBox)
    await user.tab()
    expect(screen.getByText(/A reason is required/i)).toBeInTheDocument()
    expect(reasonBox).toHaveAttribute('aria-describedby', 'contribution-refund-reason-error')

    await user.type(reasonBox, 'Garlic bread sold out, refunded at till')
    expect(submitBtn).toBeEnabled()

    await user.click(submitBtn)
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({
      paymentId: 'p-counter-111',
      isOnline: false,
      amountCents: 850,
      reason: 'Garlic bread sold out, refunded at till',
    }))
  })
})
