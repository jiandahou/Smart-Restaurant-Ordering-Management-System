import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { OrderProgressStepper } from './OrderProgressStepper'

describe('OrderProgressStepper', () => {
  it('marks the current step for an in-progress order', () => {
    render(<OrderProgressStepper status={2} />)

    const preparingStep = screen.getByText('Preparing').closest('li')
    expect(preparingStep).toHaveAttribute('aria-current', 'step')
  })

  it.each([
    ['Unpaid', 'Awaiting payment'],
    ['NotRequired', 'Awaiting acceptance'],
    ['Paid', 'Awaiting acceptance'],
    ['PartiallyRefunded', 'Awaiting acceptance'],
  ] as const)('explains a pending order with payment status %s', (paymentStatus, label) => {
    render(<OrderProgressStepper status={0} paymentStatus={paymentStatus} />)
    expect(screen.getByText(label).closest('li')).toHaveAttribute('aria-current', 'step')
  })

  it('does not ask a diner paying at the counter to pay online before acceptance', () => {
    render(<OrderProgressStepper status={0} paymentStatus="Unpaid" paymentMethod="PayAtCounter" />)
    expect(screen.getByText('Awaiting acceptance').closest('li')).toHaveAttribute('aria-current', 'step')
  })

  it('moves the only current step when the order updates', () => {
    const { rerender } = render(<OrderProgressStepper status={1} />)
    expect(screen.getByText('Accepted').closest('li')).toHaveAttribute('aria-current', 'step')
    rerender(<OrderProgressStepper status={4} />)
    expect(screen.getAllByRole('listitem', { current: 'step' })).toHaveLength(1)
    expect(screen.getByText('Completed').closest('li')).toHaveAttribute('aria-current', 'step')
  })

  it.each([
    [5, 'Order cancelled'],
    [6, 'Order rejected'],
    [99, 'Unknown'],
  ] as const)('omits progress when the order state is %s', (status, label) => {
    render(<OrderProgressStepper status={status} />)
    expect(screen.getByRole('status')).toHaveTextContent(label)
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })
})
