import { cn } from '../lib/utils'

type BrandLogoProps = {
  className?: string
  imageClassName?: string
  markOnly?: boolean
}

export function BrandLogo({ className, imageClassName, markOnly = false }: BrandLogoProps) {
  return (
    <span className={cn('brand-logo', className)} role="img" aria-label="DineFlow">
      <img src="/favicon.svg" alt="" width={38} height={38} className={cn('brand-logo-image', imageClassName)} />
      {!markOnly && <span aria-hidden="true">DineFlow</span>}
    </span>
  )
}
