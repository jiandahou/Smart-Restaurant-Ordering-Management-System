import { ShoppingBag } from 'lucide-react'
import type { StockDisplay } from '@/lib/menuStockDisplay'

/** Keep the full quantity description for readers even when the cart has the last portion. */
export function DishStock({ stock, id }: { stock: StockDisplay | null; id?: string }) {
  if (!stock) return null

  return (
    <span className="dish-stock" data-tone={stock.tone} id={id}>
      <span aria-hidden="true">
        {stock.tone === 'held' ? <ShoppingBag /> : stock.tone === 'low' ? (
          <svg viewBox="0 0 20 20" fill="currentColor">
            <path d="M9.8 0 12 6.8l5.9-3.4-3.6 6 5.7 1.4-6.5 1.4 3.4 5.5-5.7-3.3L9.5 20l-1.4-6-6.6 3.8 4.2-6.6L0 10l6.1-1.4-3.6-6L8 6.2z" />
          </svg>
        ) : (
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 13h16a8 8 0 0 0-16 0Zm-1 3h18M10 5V2.5M8.5 2.5h3M6 10l1-1" />
          </svg>
        )}
        {stock.tone === 'held' ? `${stock.inCart} in cart` : stock.label}
      </span>
      <span className="sr-only">{stock.srLabel}</span>
    </span>
  )
}
