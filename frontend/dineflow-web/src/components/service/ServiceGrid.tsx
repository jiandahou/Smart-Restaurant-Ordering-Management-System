import { type ReactNode, useLayoutEffect, useRef } from 'react'

/**
 * Fit short tickets into gaps left by longer orders. Grid's normal row placement
 * keeps keyboard and reading order intact as the number of columns changes.
 */
export function ServiceGrid({ children }: { children: ReactNode }) {
  const grid = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = grid.current
    if (!root || typeof ResizeObserver === 'undefined') return

    const gap = parseFloat(getComputedStyle(root).columnGap)
    const step = 4
    function fit(tickets: Element[]) {
      const heights = tickets.map((ticket) => ticket.getBoundingClientRect().height)
      tickets.forEach((ticket, index) => {
        if (ticket instanceof HTMLElement) {
          ticket.style.gridRowEnd = 'span ' + Math.ceil((heights[index] + gap) / step)
        }
      })
    }
    const tickets = Array.from(root.children)
    fit(tickets)
    root.style.gridAutoRows = step + 'px'
    root.style.rowGap = '0'
    const observer = new ResizeObserver((entries) => fit(entries.map((entry) => entry.target)))
    tickets.forEach((ticket) => observer.observe(ticket))
    return () => observer.disconnect()
  }, [children])
  return <div ref={grid} className="service-grid">{children}</div>
}
