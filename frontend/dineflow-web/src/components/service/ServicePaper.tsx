import { useEffect, useEffectEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { ThermalPaperWidth } from '@/lib/thermalPrinter'

/** Keep the rest of a long order board out of the printed page flow. */
export function ServicePaper({ children, paperWidth, onFinish }: {
  children: ReactNode
  paperWidth: ThermalPaperWidth
  onFinish: () => void
}) {
  const finish = useEffectEvent(onFinish)
  useEffect(() => {
    const after = () => finish()
    window.addEventListener('afterprint', after, { once: true })
    const timer = window.setTimeout(() => window.print(), 80)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('afterprint', after)
    }
  }, [])
  return createPortal(
    <div className="service-paper" data-width={paperWidth}>{children}</div>,
    document.body,
  )
}
