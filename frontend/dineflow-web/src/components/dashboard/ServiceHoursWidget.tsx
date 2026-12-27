import { CalendarClock } from 'lucide-react'
import type { RestaurantTradingStatus } from '@/api/auth'
import {
  fromDateKey,
  getRestaurantTodayKey,
  isFullDayOpeningSchedule,
  parseSpecialOpeningDaysJson,
  readOpeningHours,
  resolveCalendarDateStatus,
  shiftDateKey,
  spillsOvernight,
} from '../restaurant/openingHours'
import { Card, CardContent } from '../ui/card'
import { WidgetHeading } from './WidgetHeading'

const serviceDate = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', weekday: 'short' })

/** Staff have the current venue's trading status, without access to the admin directory or table links. */
export function ServiceHoursWidget({ restaurant, loading }: {
  restaurant: RestaurantTradingStatus | null
  loading: boolean
}) {
  const today = getRestaurantTodayKey(restaurant?.availability)
  const week = readOpeningHours(restaurant?.openingHoursJson)
  const overrides = parseSpecialOpeningDaysJson(restaurant?.specialOpeningDaysJson)
  const dates = Array.from({ length: 7 }, (_, index) => shiftDateKey(today, index))

  return (
    <Card className="dashboard-panel-card" id="dashboard-access">
      <WidgetHeading icon={CalendarClock} title="Service hours" detail={restaurant?.timezone} />
      <CardContent aria-busy={loading}>
        {!restaurant?.availability || week.isFallback ? (
          <p className="dashboard-empty-state">
            {loading ? 'Loading service hours…' : 'Service hours unavailable. Refresh to try again.'}
          </p>
        ) : (
          <ul className="service-week">
            {dates.map((date) => {
              const day = resolveCalendarDateStatus(date, week.value, overrides)
              return (
                <li key={date} aria-current={date === today ? 'date' : undefined} data-closed={!day.isOpen}>
                  <time dateTime={date}>{serviceDate.format(fromDateKey(date))}</time>
                  {date === today && <span>Today</span>}
                  {day.isOverride && <span className="service-override">Special</span>}
                  <strong>
                    {!day.isOpen ? 'Closed' : isFullDayOpeningSchedule(day.windows) ? '24 hours'
                      : day.windows.map((window) => (
                        <span key={window.opensAt}>
                          {window.opensAt}–{window.closesAt}
                          {spillsOvernight([window]) && <small> next day</small>}
                        </span>
                      ))}
                  </strong>
                  {day.note && <p>{day.note}</p>}
                </li>
              )
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
