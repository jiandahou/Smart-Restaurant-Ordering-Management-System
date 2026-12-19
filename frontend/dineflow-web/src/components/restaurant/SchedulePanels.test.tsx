import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Restaurant, updateRestaurantOpeningHours, updateRestaurantSpecialDays } from '@/api/auth'
import {
  createDefaultOpeningHours,
  getMonthCalendarDates,
  getStatusHeadline,
  OpeningHoursEditor,
  RestaurantOpeningHoursPanel,
  RestaurantSpecialCalendarPanel,
  type OpeningHoursDay,
} from './openingHours'

vi.mock('@/api/auth', async (original) => ({
  ...await original<typeof import('@/api/auth')>(),
  updateRestaurantOpeningHours: vi.fn(),
  updateRestaurantSpecialDays: vi.fn(),
}))

const restaurant = {
  id: 'central', name: 'Central Market Table', isActive: true, timezone: 'Australia/Adelaide',
  openingHoursJson: JSON.stringify(createDefaultOpeningHours()), specialOpeningDaysJson: '[]',
  updatedAt: '2026-12-19T12:00:00Z',
  availability: {
    reason: 'Closed', localNow: '2026-12-19T22:44:00', pausedUntilUtc: null,
    isOrderingAvailable: false, isWithinOpeningHours: false, acceptingOrders: true,
    nextTransitionLocal: '2026-12-20T09:00:00', nextOpeningLocal: '2026-12-20T09:00:00',
  },
} as Restaurant
const props = {
  restaurants: [restaurant], restaurantsLoading: false, canSelectRestaurant: false,
  onSaved: vi.fn(), onRestaurantUpdated: vi.fn(), onDirtyChange: vi.fn(),
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('Opening hours', () => {
  it('opens on the restaurant’s current day and saves all seven days, including edits on other tabs', async () => {
    vi.mocked(updateRestaurantOpeningHours).mockResolvedValue({ restaurant, message: 'Saved' })
    const user = userEvent.setup()
    render(<RestaurantOpeningHoursPanel {...props} />)
    expect(screen.getAllByRole('switch')).toHaveLength(1)
    expect(button(/^Sat Today/)).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/Opens tomorrow 09:00/)).toBeVisible()
    await user.click(button(/^Mon /))
    await user.click(screen.getByRole('switch', { name: 'Mon open' }))
    await user.click(button(/^Tue /))
    await user.click(button('24 hours'))
    await user.click(button(/^Fri /))
    fireEvent.change(screen.getByLabelText('Fri segment 1 closing time'), { target: { value: '01:00' } })
    expect(button(/^Fri /)).toHaveTextContent('+1')
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(true)
    expect(updateRestaurantOpeningHours).not.toHaveBeenCalled()
    await user.click(button('Save hours'))
    const expected = createDefaultOpeningHours()
    expected[1].isOpen = false
    expected[2].windows = [{ opensAt: '00:00', closesAt: '00:00' }]
    expected[5].windows[0].closesAt = '01:00'
    expect(updateRestaurantOpeningHours).toHaveBeenCalledWith('central', JSON.stringify(expected), restaurant.updatedAt)
    expect(updateRestaurantSpecialDays).not.toHaveBeenCalled()
    expect(props.onRestaurantUpdated).toHaveBeenCalledWith(restaurant)
  })

  it('indicates which day needs attention and rejects overlaps even after switching days', async () => {
    const user = userEvent.setup()
    render(<RestaurantOpeningHoursPanel {...props} />)
    await user.click(button('Add segment'))
    await user.click(button(/^Tue /))
    expect(button(/^Sat Today/)).toHaveTextContent('Check times')
    await user.click(button('Save hours'))
    expect(updateRestaurantOpeningHours).not.toHaveBeenCalled()
    await user.click(button('Reset'))
    expect(screen.queryByText('Check times')).toBeNull()
    expect(button('Save hours')).toBeDisabled()
  })

  it('keeps newer edits made while a save is in flight', async () => {
    type SaveResult = Awaited<ReturnType<typeof updateRestaurantOpeningHours>>
    let finish!: (result: SaveResult) => void
    vi.mocked(updateRestaurantOpeningHours).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const user = userEvent.setup()
    render(<RestaurantOpeningHoursPanel {...props} />)
    const input = screen.getByLabelText('Sat segment 1 opening time')
    fireEvent.change(input, { target: { value: '10:00' } })
    await user.click(button('Save hours'))
    fireEvent.change(input, { target: { value: '11:00' } })
    await act(async () => finish({ restaurant, message: 'Saved' }))
    expect(input).toHaveValue('11:00')
    expect(button('Save hours')).toBeEnabled()
  })

  it('retains the seven-day editor in the restaurant form', () => {
    render(<OpeningHoursEditor value={createDefaultOpeningHours()} onChange={vi.fn()} />)
    expect(screen.getAllByRole('switch')).toHaveLength(7)
  })

  it('warns when the stored week has duplicate weekdays and would omit a day from the picker', () => {
    const days: OpeningHoursDay[] = createDefaultOpeningHours()
    days[6] = days[0]
    const malformed = { ...restaurant, openingHoursJson: JSON.stringify(days) }
    render(<RestaurantOpeningHoursPanel {...props} restaurants={[malformed]} />)
    expect(screen.getByRole('alert')).toHaveTextContent('saved opening hours could not be read')
    expect(screen.getByRole('switch', { name: 'Sat open' })).toBeVisible()
    expect(button('Save hours')).toBeDisabled()
  })

  it('displays the end of a manual pause in the venue timezone', () => {
    const pause = { ...restaurant.availability!, reason: 'Paused' as const, pausedUntilUtc: '2026-12-19T07:00:00Z' }
    expect(getStatusHeadline(pause, restaurant.timezone)).toContain('17:30')
    expect(getStatusHeadline(pause, 'Unknown/Venue')).toBe('Orders paused')
  })
})

describe('Special calendar', () => {
  it('uses only complete weeks that intersect the selected month', () => {
    expect(getMonthCalendarDates(new Date(2026, 1, 1))).toHaveLength(28)
    expect(getMonthCalendarDates(new Date(2026, 11, 1))).toHaveLength(35)
    expect(getMonthCalendarDates(new Date(2026, 7, 1))).toHaveLength(42)
  })

  it('returns to the venue date and saves just the changed holiday, remembering special hours across modes', async () => {
    vi.mocked(updateRestaurantSpecialDays).mockResolvedValue({ restaurant, message: 'Saved' })
    const user = userEvent.setup()
    render(<RestaurantSpecialCalendarPanel {...props} />)
    await user.click(button('Next month'))
    expect(screen.getByText('January 2027')).toBeVisible()
    await user.click(button('Today'))
    expect(button(/^Saturday 19 December 2026/)).toHaveAttribute('aria-current', 'date')
    await user.click(button(/^Friday 25 December 2026/))
    const detail = within(screen.getByLabelText('Selected date'))
    await user.click(button('Special'))
    fireEvent.change(detail.getByLabelText('Special opening segment 1 opening time'), { target: { value: '11:00' } })
    await user.type(detail.getByLabelText('Note'), 'Holiday')
    await user.click(button('Closed'))
    expect(detail.getByText('Closed all day')).toBeVisible()
    await user.click(button('Special'))
    expect(detail.getByLabelText('Special opening segment 1 opening time')).toHaveValue('11:00')
    await user.click(button('Save calendar'))
    expect(updateRestaurantSpecialDays).toHaveBeenCalledWith('central', JSON.stringify([{
      date: '2026-12-25', isClosed: false, note: 'Holiday', windows: [{ opensAt: '11:00', closesAt: '21:00' }],
    }]), restaurant.updatedAt)
    expect(updateRestaurantOpeningHours).not.toHaveBeenCalled()
  })
})
