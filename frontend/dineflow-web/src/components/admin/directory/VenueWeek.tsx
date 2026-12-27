import { CalendarDays, ChevronRight } from 'lucide-react'
import type { Restaurant } from '@/api/auth'
import {
  formatOpeningWindows, fromDateKey, getRestaurantTodayKey, parseSpecialOpeningDaysJson,
  readOpeningHours, resolveCalendarDateStatus, shiftDateKey,
} from '@/components/restaurant/openingHours'
import { Button } from '@/components/ui/button'

const dayName = new Intl.DateTimeFormat('en-AU', { weekday: 'short' })
const shortDate = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short' })

export function VenueWeek({ restaurant, onSelectDate, onReview }: {
  restaurant: Restaurant
  onSelectDate: (date: string) => void
  onReview: () => void
}) {
  const hours = readOpeningHours(restaurant.openingHoursJson)
  const special = parseSpecialOpeningDaysJson(restaurant.specialOpeningDaysJson)
  const today = getRestaurantTodayKey(restaurant.availability)

  return (
    <section className="venue-week" aria-label="Upcoming hours">
      <h2><CalendarDays aria-hidden="true" />Next 7 days</h2>
      {hours.isFallback || !restaurant.openingHoursJson ? (
        <div className="venue-week-error">
          <p>Saved hours are unavailable.</p>
          <Button variant="outline" onClick={onReview}>Review hours</Button>
        </div>
      ) : Array.from({ length: 7 }, (_, index) => {
        const date = shiftDateKey(today, index)
        const day = fromDateKey(date)
        const status = resolveCalendarDateStatus(date, hours.value, special)
        return (
          <button type="button" key={date} aria-current={index === 0 ? 'date' : undefined}
            onClick={() => onSelectDate(date)}>
            <time dateTime={date}>
              <strong>{index === 0 ? 'Today' : dayName.format(day)}</strong>
              {shortDate.format(day)}
            </time>
            <span>
              <strong data-open={status.isOpen}>{formatOpeningWindows(status.windows)}</strong>
              {status.spillsOvernight && <small>Closes next day</small>}
              {status.isOverride && <small className="venue-week-special">{status.note || 'Special hours'}</small>}
            </span>
            <ChevronRight aria-hidden="true" />
          </button>
        )
      })}
    </section>
  )
}
