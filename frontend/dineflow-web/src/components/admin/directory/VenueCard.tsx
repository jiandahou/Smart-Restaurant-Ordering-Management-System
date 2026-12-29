import { useState } from 'react'
import { CalendarDays, ChevronRight, Clock3, CreditCard, Eye, MapPin, Pencil, Phone, QrCode, Star, Table2, Trash2 } from 'lucide-react'
import type { Restaurant } from '@/api/auth'
import { resolvePublicAssetUrl } from '@/api/publicMenu'
import { formatLocalTimeOfDay, formatRelativeLocalTime, getRestaurantTodayKey, getStatusHeadline } from '@/components/restaurant/openingHours'
import { Button } from '@/components/ui/button'
import { DirectoryActions } from './DirectoryControls'

export type VenueAction = 'view' | 'access' | 'payments' | 'edit' | 'delete'
export type VenueSection = 'hours' | 'calendar' | 'tables'

/** Use the venue's image when it has one. The shop sign works without network access. */
export function VenueMark({ restaurant }: { restaurant: Restaurant }) {
  const url = resolvePublicAssetUrl(restaurant.imageUrl)
  const [failed, setFailed] = useState('')
  const color = Array.from(restaurant.name).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 5
  return (
    <span className="venue-mark" data-color={color} aria-hidden="true">
      {url && failed !== url ? <img src={url} alt="" loading="lazy" onError={() => setFailed(url)} /> : (
        <svg viewBox="0 0 60 56" fill="none" stroke="var(--shop-ink)" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 19h40v29H10Z" fill="#fffdf6" />
          <path d="M11 21h38v10H11Z" fill="var(--shop-tint)" stroke="none" />
          <path d="M33 30h11v18H33Z" fill="var(--awning)" />
          <path d="M16 30h11v10H16Z" fill="var(--shop-tint)" />
          <path d="M36 40h1m-23 1h15M7 48h46" />
          <path d="M13 8h34l7 10H6Z" fill="#fffdf6" />
          <path d="m6 18 7-10h6l-3 10Zm19 0 1-10h8l1 10Zm19 0L41 8h6l7 10Z" fill="var(--awning)" />
          <path d="M6 18h48v3c0 6-10 6-10 0 0 6-9 6-9 0 0 6-10 6-10 0 0 6-9 6-9 0 0 6-10 6-10 0Z" fill="#fffdf6" />
          <path d="M6 18h10v3c0 6-10 6-10 0Zm19 0h10v3c0 6-10 6-10 0Zm19 0h10v3c0 6-10 6-10 0Z" fill="var(--awning)" />
        </svg>
      )}
    </span>
  )
}

export function VenueHours({ restaurant }: { restaurant: Restaurant }) {
  const { availability, timezone, isActive, acceptingOrders } = restaurant
  const reason = !isActive ? 'Inactive' : availability?.reason ?? (acceptingOrders ? 'Unknown' : 'Paused')
  const label = !isActive ? 'Inactive' : availability ? getStatusHeadline(availability, timezone)
    : acceptingOrders ? 'Hours unavailable' : 'Orders paused'
  const transition = availability?.nextTransitionLocal
  const time = transition && availability && (reason === 'Open' || reason === 'Closed')
    ? (reason === 'Open' ? 'Closes ' : 'Opens ') + formatRelativeLocalTime(transition, getRestaurantTodayKey(availability))
    : undefined
  return <span className="venue-hours" data-reason={reason}><strong>{label}</strong>{time && <span>{time}</span>}</span>
}

type Props = {
  restaurant: Restaurant
  primary: boolean
  platform: boolean
  disabled: boolean
  onPrimary: () => void
  onSection: (section: VenueSection) => void
  onAction: (action: VenueAction, trigger: HTMLButtonElement) => void
}

export function VenueCard({ restaurant, primary, platform, disabled, onPrimary, onSection, onAction }: Props) {
  const { name, address, countryCode, phone, currency, timezone, availability } = restaurant
  const time = availability?.localNow && formatLocalTimeOfDay(availability.localNow)
  const stripe = restaurant.stripeConnectStatus
  const attention = restaurant.onlinePaymentProvider === 'Square'
    ? !restaurant.onlinePaymentsEnabled
    : stripe === 'Restricted' || stripe === 'OnboardingIncomplete'
  return (
    <article className="venue-card" aria-label={name}>
      <header>
        <button className="venue-profile" disabled={disabled} aria-label={'View ' + name} onClick={(e) => onAction('view', e.currentTarget)}>
          <VenueMark restaurant={restaurant} />
          <span>
            {primary && <small><Star aria-hidden="true" />Dashboard primary</small>}
            <strong>{name}</strong>
          </span>
        </button>
        <DirectoryActions label={'Actions for ' + name} disabled={disabled} items={[
          { label: 'View profile', icon: Eye, opensDialog: true, onSelect: (trigger) => onAction('view', trigger) },
          { label: 'Edit restaurant', icon: Pencil, opensDialog: true, onSelect: (trigger) => onAction('edit', trigger) },
          { label: 'Special calendar', icon: CalendarDays, onSelect: () => onSection('calendar') },
          ...(platform && !primary && restaurant.isActive ? [{ label: 'Make dashboard primary', icon: Star, onSelect: onPrimary }] : []),
          ...(platform ? [{ label: 'Delete restaurant', icon: Trash2, danger: true, opensDialog: true,
            onSelect: (trigger: HTMLButtonElement) => onAction('delete', trigger) }] : []),
        ]} />
      </header>
      <button className="venue-service" disabled={disabled} onClick={() => onSection('hours')} title={'Hours for ' + name}>
        <VenueHours restaurant={restaurant} />
        <span>Hours<ChevronRight aria-hidden="true" /></span>
      </button>
      <div className="venue-meta">
        <span><MapPin aria-hidden="true" />{address || 'No address'}</span>
        <span><Clock3 aria-hidden="true" />{timezone.replaceAll('_', ' ')}{time && ' · ' + time}</span>
        <div>
          <span><Phone aria-hidden="true" />{phone || 'No phone'}</span>
          <span><i aria-hidden="true" className={'fi fi-' + countryCode.toLowerCase()} />{countryCode} · {currency}</span>
        </div>
      </div>
      <footer>
        <Button variant="ghost" disabled={disabled} aria-label={'Tables for ' + name} onClick={() => onSection('tables')}><Table2 />Tables</Button>
        <Button variant="ghost" disabled={disabled} aria-label={'Public ordering access for ' + name} onClick={(e) => onAction('access', e.currentTarget)}><QrCode />Menu QR</Button>
        <Button variant="ghost" disabled={disabled} aria-label={'Payments for ' + name + (attention ? ', needs attention' : '')}
          title={attention ? 'Payment setup needs attention' : 'Payment settings'} onClick={(e) => onAction('payments', e.currentTarget)}>
          <CreditCard />Payments{attention && <i className="venue-attention" aria-hidden="true" />}
        </Button>
      </footer>
    </article>
  )
}
