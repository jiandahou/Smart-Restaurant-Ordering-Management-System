import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { MetricCard } from './MetricCard'

afterEach(cleanup)

it('distinguishes loading, a missing summary and a confirmed zero', () => {
  const props = { label: 'Paid orders', value: 0, detail: '$0.00', tone: 'paid' } as const
  const { rerender } = render(<MetricCard {...props} loading />)
  expect(screen.getByText('Loading…')).toBeVisible()
  expect(screen.queryByText('0')).not.toBeInTheDocument()
  expect(screen.queryByText('$0.00')).not.toBeInTheDocument()

  rerender(<MetricCard {...props} unavailable />)
  expect(screen.getByText('Could not be loaded')).toBeVisible()
  expect(screen.getByText('—')).toBeVisible()
  expect(screen.queryByText('$0.00')).not.toBeInTheDocument()

  rerender(<MetricCard {...props} />)
  expect(screen.getByText('0')).toBeVisible()
  expect(screen.getByText('$0.00')).toBeVisible()
})
