import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { describeStock } from '@/lib/menuStockDisplay'
import { DishStock } from './DishStock'

afterEach(cleanup)

describe('menu stock labels', () => {
  it.each([
    [60, 0, '60 left', '60 portions left'],
    [5, 0, 'Only 5 left', 'Only 5 portions left'],
    [1, 0, 'Last one', 'Last portion available'],
    [3, 1, '2 left · 1 in cart', '2 left, 1 already in your cart'],
    [1, 1, '1 in cart', '0 left, 1 already in your cart'],
  ] as const)('shows %s portions with %s held, with a full spoken description', (stock, held, label, spoken) => {
    render(
      <>
        <button aria-describedby="stock">Details</button>
        <DishStock id="stock" stock={describeStock(stock, false, held)} />
      </>,
    )
    expect(screen.getByText(label)).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByRole('button')).toHaveAccessibleDescription(spoken)
  })

  it('omits the count when the dish is unlimited or already marked sold out', () => {
    const { container, rerender } = render(<DishStock stock={describeStock(null, false)} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<DishStock stock={describeStock(7, true)} />)
    expect(container).toBeEmptyDOMElement()
  })
})
