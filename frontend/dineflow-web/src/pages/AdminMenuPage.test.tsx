import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MenuItem } from '../api/auth'
import { AdminMenuPage } from './AdminMenuPage'

const updateMenuItemsState = vi.hoisted(() => vi.fn())
const updateMenuItem = vi.hoisted(() => vi.fn())
const updateMenuItemStock = vi.hoisted(() => vi.fn())
const reorderMenuItems = vi.hoisted(() => vi.fn())
const getRestaurants = vi.hoisted(() => vi.fn())
const getAdminMenuCategories = vi.hoisted(() => vi.fn())
const getAdminMenuItems = vi.hoisted(() => vi.fn())

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', roles: ['PlatformOwner'] } }) }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))
vi.mock('../api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/auth')>()),
  getRestaurants,
  updateMenuItem,
  updateMenuItemsState,
  updateMenuItemStock,
  reorderMenuItems,
  getAdminMenuCategories,
  getAdminMenuItems,
}))

const restaurantId = '11111111-1111-1111-1111-111111111111'
const restaurant = { id: restaurantId, name: 'The DineFlow Kitchen', currency: 'AUD', isActive: true }

/** Resolves when the test says so, so the order of the two requests can be controlled. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

function renderPage(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <AdminMenuPage />
    </MemoryRouter>,
  )
}

const refreshButton = () => screen.getByRole('button', { name: /refresh/i })

beforeEach(() => {
  getAdminMenuCategories.mockResolvedValue([])
  getAdminMenuItems.mockResolvedValue([])
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

/**
 * A deep link already names the restaurant, so the id the restaurant list resolves to is the id the
 * page started with — the effect keyed on it never re-runs. The loading flag was switched on by the
 * restaurant request and off by that effect, so whichever finished last won: when the restaurants
 * came back second, the items had already arrived and nothing was left to clear the flag. The list
 * kept saying "Loading menu items" and Refresh stayed disabled with no way out.
 */
describe('opening the menu page from a deep link', () => {
  it('follows the items shortcut after loading and leaves the scroll position alone on refresh', async () => {
    const items = deferred<never[]>()
    getRestaurants.mockResolvedValue([restaurant])
    getAdminMenuItems.mockReturnValueOnce(items.promise)
    const scrollIntoView = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoView
    vi.stubGlobal('matchMedia', () => ({ matches: true }))

    try {
      renderPage('/admin/menu#menu-items')
      await waitFor(() => expect(getAdminMenuItems).toHaveBeenCalled())
      expect(scrollIntoView).not.toHaveBeenCalled()
      items.resolve([])

      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce())
      expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById('menu-items'))
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'instant', block: 'start' })

      await userEvent.click(refreshButton())
      await waitFor(() => expect(refreshButton()).toBeEnabled())
      await new Promise(requestAnimationFrame)
      expect(scrollIntoView).toHaveBeenCalledOnce()
    } finally {
      Element.prototype.scrollIntoView = original
      vi.unstubAllGlobals()
    }
  })

  it('stops loading even when the restaurant list resolves after the menu', async () => {
    const restaurants = deferred<typeof restaurant[]>()
    getRestaurants.mockReturnValue(restaurants.promise)

    renderPage(`/admin/menu?restaurant=${restaurantId}`)

    // The menu arrives first; the restaurant list only afterwards.
    await waitFor(() => expect(getAdminMenuItems).toHaveBeenCalled())
    restaurants.resolve([restaurant])

    // Wait for the list to actually reach the page before judging the button. Asserting straight
    // after resolve() passes while React has not yet processed it, which makes the test vacuous —
    // the broken implementation passed it too.
    await waitFor(() => expect(screen.getAllByText(restaurant.name).length).toBeGreaterThan(0))
    expect(refreshButton()).toBeEnabled()
  })

  it('stops loading when the restaurant list resolves first', async () => {
    getRestaurants.mockResolvedValue([restaurant])

    renderPage(`/admin/menu?restaurant=${restaurantId}`)

    await waitFor(() => expect(refreshButton()).toBeEnabled())
  })

  it('stops loading when the menu request fails', async () => {
    // A spinner that outlives a failed request hides the error and disables the retry.
    getRestaurants.mockResolvedValue([restaurant])
    getAdminMenuItems.mockRejectedValue(new Error('Menu items unavailable.'))

    renderPage(`/admin/menu?restaurant=${restaurantId}`)

    await waitFor(() => expect(refreshButton()).toBeEnabled())
  })

  it('stops loading without a deep link, where the id does change', async () => {
    getRestaurants.mockResolvedValue([restaurant])

    renderPage('/admin/menu')

    await waitFor(() => expect(refreshButton()).toBeEnabled())
  })

  it('does not claim to be loading when there is no restaurant at all', async () => {
    getRestaurants.mockResolvedValue([])

    renderPage('/admin/menu')

    await waitFor(() => expect(getRestaurants).toHaveBeenCalled())
    expect(getAdminMenuItems).not.toHaveBeenCalled()
  })

  it('requests the menu once for the restaurant in the URL', async () => {
    getRestaurants.mockResolvedValue([restaurant])

    renderPage(`/admin/menu?restaurant=${restaurantId}`)

    await waitFor(() => expect(refreshButton()).toBeEnabled())
    expect(getAdminMenuItems).toHaveBeenCalledTimes(1)
    expect(getAdminMenuItems).toHaveBeenCalledWith(restaurantId)
  })
})

describe('the refresh button', () => {
  it('disables itself while refreshing and comes back', async () => {
    getRestaurants.mockResolvedValue([restaurant])
    const user = userEvent.setup()
    renderPage(`/admin/menu?restaurant=${restaurantId}`)
    await waitFor(() => expect(refreshButton()).toBeEnabled())

    const second = deferred<never[]>()
    getAdminMenuItems.mockReturnValue(second.promise)
    await user.click(refreshButton())

    expect(refreshButton()).toBeDisabled()
    second.resolve([])
    await waitFor(() => expect(refreshButton()).toBeEnabled())
  })
})

describe('managing dishes and categories', () => {
  const starters = { id: 'group', name: 'Starters', isActive: true, displayOrder: 10, restaurantId }
  const drinks = { ...starters, id: 'drinks', name: 'Drinks', isActive: false, displayOrder: 20 }
  const base = {
    restaurantId, categoryId: starters.id, categoryName: starters.name, displayOrder: 10, optionGroups: [],
    isAvailable: true, isSoldOut: false, price: 10, description: null, imageUrl: null,
    allergens: null, stockQuantity: null, isWatched: false,
    isVegetarian: false, isVegan: false, isGlutenFree: false, isHalal: false,
    spiceLevel: 0, calories: null, isPopular: false, isRecommended: false,
  }
  const dishes = [
    { ...base, id: 'soup', name: 'Daily soup', stockQuantity: 3, isWatched: true },
    { ...base, id: 'bread', name: 'Bread', displayOrder: 20, crossContactStatement: 'Shared with sesame' },
    { ...base, id: 'tea', name: 'Tea', categoryId: drinks.id, categoryName: drinks.name },
  ] satisfies Partial<MenuItem>[]
  const scroll = HTMLElement.prototype.scrollIntoView

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    HTMLElement.prototype.scrollIntoView = vi.fn()
    getRestaurants.mockResolvedValue([restaurant])
    getAdminMenuCategories.mockResolvedValue([drinks, starters])
    getAdminMenuItems.mockResolvedValue(dishes)
    updateMenuItemsState.mockResolvedValue({ message: 'Updated' })
    updateMenuItemStock.mockResolvedValue({ message: 'Updated' })
    reorderMenuItems.mockResolvedValue({ message: 'Reordered' })
  })

  afterEach(() => {
    HTMLElement.prototype.scrollIntoView = scroll
    vi.unstubAllGlobals()
  })

  it('opens the dishes directly, searches disclosures, and limits bulk changes to current matches', async () => {
    const user = userEvent.setup()
    renderPage('/admin/menu#menu-items')
    await user.click(await screen.findByRole('checkbox', { name: 'Select Daily soup' }))
    await user.type(screen.getByRole('textbox', { name: 'Search the full menu' }), 'sesame')
    expect(screen.queryByRole('button', { name: 'Hide' })).not.toBeInTheDocument()
    expect(screen.queryByText('Daily soup')).not.toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Select all visible items' }))
    await user.click(screen.getByRole('button', { name: 'Mark sold out' }))
    expect(updateMenuItemsState).toHaveBeenCalledWith({
      restaurantId, itemIds: ['bread'], isAvailable: true, isSoldOut: true,
    })
  })

  it('changes visibility in one request and preserves an expanded editor on refresh', async () => {
    const user = userEvent.setup()
    renderPage('/admin/menu?itemStatus=watched')
    await user.click(await screen.findByRole('button', { name: 'Manage options for Daily soup' }))
    expect(screen.queryByText('Bread')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Status for Daily soup, Live' }))
    await user.click(screen.getByRole('button', { name: /Hidden.*Off the menu/ }))
    expect(updateMenuItemsState).toHaveBeenCalledWith({
      restaurantId, itemIds: ['soup'], isAvailable: false, isSoldOut: false,
    })
    await waitFor(() => expect(getAdminMenuItems).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('group', { name: 'Daily soup option groups' })).toBeVisible()
  })

  it('distinguishes zero portions from unlimited stock', async () => {
    const user = userEvent.setup()
    renderPage('/admin/menu?itemStatus=low-stock')
    const stock = await screen.findByRole('button', { name: 'Stock for Daily soup, 3 left' })
    await user.click(stock)
    const count = screen.getByRole('spinbutton', { name: 'Remaining portions' })
    await user.clear(count)
    await user.type(count, '0')
    await user.click(screen.getByRole('button', { name: 'Save stock' }))
    expect(updateMenuItemStock).toHaveBeenCalledWith('soup', 0)
    await waitFor(() => expect(stock).toHaveAttribute('aria-expanded', 'false'))
    await user.click(stock)
    await user.click(screen.getByRole('button', { name: 'Stop tracking' }))
    expect(updateMenuItemStock).toHaveBeenLastCalledWith('soup', null)
  })

  it('keeps the draft until the last public warning is explicitly removed', async () => {
    const user = userEvent.setup()
    updateMenuItem.mockResolvedValue({ message: 'Saved' })
    renderPage('/admin/menu')
    await user.click(await screen.findByRole('button', { name: 'Edit Bread' }))
    const field = await screen.findByLabelText('Preparation and cross-contact statement')
    await user.clear(field)
    const save = screen.getByRole('button', { name: 'Save changes' })
    await user.click(save)
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Shared with sesame')
    expect(updateMenuItem).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(field).toHaveValue('')
    expect(updateMenuItem).not.toHaveBeenCalled()
    await user.click(save)
    await user.click(await screen.findByRole('button', { name: 'Remove warnings and save' }))
    expect(updateMenuItem).toHaveBeenCalledTimes(1)
    expect(updateMenuItem).toHaveBeenCalledWith('bread', expect.objectContaining({ crossContactStatement: null }))
  })

  it('keeps empty-category restrictions and only reorders the full list within the chosen category', async () => {
    const user = userEvent.setup()
    renderPage('/admin/menu#menu-categories')
    expect(await screen.findByRole('button', { name: 'Delete Starters' })).toBeDisabled()
    await user.click(screen.getByRole('link', { name: 'View items in Starters' }))
    expect(screen.queryByText('Tea')).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Reorder' }))
    await user.click(screen.getByRole('button', { name: 'Move Bread up' }))
    expect(reorderMenuItems).toHaveBeenCalledWith({ categoryId: starters.id, itemIds: ['bread', 'soup'] })
  })

  it('keeps the last complete snapshot read-only if one half of a refresh fails, then retries', async () => {
    const user = userEvent.setup()
    renderPage('/admin/menu')
    const edit = await screen.findByRole('button', { name: 'Edit Bread' })
    getAdminMenuCategories.mockResolvedValueOnce([])
    getAdminMenuItems.mockRejectedValueOnce(new Error('Menu unavailable'))
    await user.click(refreshButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('Menu unavailable')
    expect(edit).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(edit).toBeEnabled())
  })
})
