import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { CardHeader, CardTitle } from '../ui/card'

export function WidgetHeading({ icon: Icon, title, detail, children }: {
  icon: LucideIcon
  title: string
  detail?: ReactNode
  children?: ReactNode
}) {
  return (
    <CardHeader className="widget-heading">
      <div className="widget-heading-title">
        <Icon aria-hidden="true" />
        <div>
          <CardTitle asChild><h2>{title}</h2></CardTitle>
          {detail && <p>{detail}</p>}
        </div>
      </div>
      {children}
    </CardHeader>
  )
}
