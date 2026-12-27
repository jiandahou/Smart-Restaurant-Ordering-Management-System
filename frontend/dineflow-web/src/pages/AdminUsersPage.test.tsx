import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminUsersPage } from './AdminUsersPage'

const api = vi.hoisted(() => ({
  getRestaurants: vi.fn(), getRestaurantUserPage: vi.fn(), getRestaurantUsers: vi.fn(),
  updateUserStatus: vi.fn(), updateUser: vi.fn(), unlockUser: vi.fn(), deleteUser: vi.fn(),
  sendUserPasswordReset: vi.fn(), sendTestEmail: vi.fn(), createRestaurantUser: vi.fn(),
}))
const viewer = vi.hoisted(() => ({ id: 'me', roles: ['PlatformOwner'] }))
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ user: viewer }) }))
vi.mock('@/api/auth', async (original) => ({ ...await original<typeof import('@/api/auth')>(), ...api }))

const person = (id: string, role = 'Staff', restaurantId: string | null = 'cafe') => ({
  id, email: id + '@example.test', fullName: id, roles: [role], restaurantId, avatarUrl: null,
  isDisabled: false, isLockedOut: false, emailConfirmed: true, twoFactorEnabled: false,
  createdAt: '2026-10-01T12:00:00Z', lastLoginAt: null, accessFailedCount: 0,
})
const rows = [
  person('me', 'PlatformOwner', null),
  person('Bailey', 'Admin'),
  { ...person('Cal'), isLockedOut: true, accessFailedCount: 5 },
  { ...person('Dale'), isLockedOut: true, isDisabled: true },
]
const page = (items = rows) => ({ items, totalItems: items.length, totalPages: 1 })
const selected = (id: string) => screen.getByRole('checkbox', { name: 'Select ' + id + '@example.test' })
const button = (name: string) => screen.getByRole('button', { name })
const dialog = () => within(screen.getByRole('alertdialog'))
const show = (query = '') => {
  render(<MemoryRouter initialEntries={['/admin/users' + query]}><AdminUsersPage /></MemoryRouter>)
  return userEvent.setup()
}

describe('User management', () => {
  const { hasPointerCapture, releasePointerCapture, scrollIntoView } = Element.prototype
  beforeEach(() => {
    viewer.roles = ['PlatformOwner']
    api.getRestaurants.mockResolvedValue([{ id: 'cafe', name: 'City Cafe', address: 'City' }])
    api.getRestaurantUserPage.mockResolvedValue(page())
    api.getRestaurantUsers.mockResolvedValue(rows)
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    Element.prototype.hasPointerCapture = () => false
    Element.prototype.releasePointerCapture = vi.fn()
    Element.prototype.scrollIntoView = vi.fn()
  })
  afterEach(() => {
    Object.assign(Element.prototype, { hasPointerCapture, releasePointerCapture, scrollIntoView })
    vi.unstubAllGlobals()
    vi.resetAllMocks()
  })

  it('requests the full recipient list only when a platform owner opens Email', async () => {
    const user = show()
    await screen.findByRole('article', { name: 'Bailey' })
    expect(api.getRestaurantUserPage).toHaveBeenCalledWith(expect.objectContaining({ audience: 'staff', page: 1, pageSize: 10 }))
    expect(api.getRestaurantUsers).not.toHaveBeenCalled()
    await user.click(screen.getByRole('tab', { name: 'Create' }))
    expect(api.getRestaurantUsers).not.toHaveBeenCalled()
    await user.click(screen.getByRole('tab', { name: 'Email' }))
    await waitFor(() => expect(button('Choose a user recipient')).toBeEnabled())
    expect(api.getRestaurantUsers).toHaveBeenCalledTimes(1)
    expect(api.sendTestEmail).not.toHaveBeenCalled()
  })

  it('excludes the current account and peers from both editing and selection', async () => {
    viewer.roles = ['Admin']
    const user = show()
    await screen.findByRole('article', { name: 'Cal' })
    await user.click(screen.getByRole('checkbox', { name: 'Select all manageable users on this page' }))
    expect(selected('me')).toBeDisabled()
    expect(selected('Bailey')).toBeDisabled()
    expect(screen.getByRole('link', { name: 'My profile' })).toHaveAttribute('href', '/me')
    expect(screen.queryByRole('button', { name: /Update Bailey/ })).toBeNull()
    expect(selected('Cal')).toBeChecked()
    expect(selected('Dale')).toBeChecked()
    await user.click(screen.getByRole('tab', { name: 'Email' }))
    expect(screen.queryByRole('button', { name: 'Send test email' })).toBeNull()
    expect(api.getRestaurantUsers).not.toHaveBeenCalled()
  })

  it('distinguishes a temporary lockout from a disabled account and guards destructive actions', async () => {
    const user = show()
    await user.click(await screen.findByRole('button', { name: 'Actions for Cal@example.test' }))
    expect(screen.getByRole('menuitem', { name: 'Unlock account' })).toBeVisible()
    await user.keyboard('{Escape}')
    await user.click(button('Actions for Dale@example.test'))
    expect(screen.queryByRole('menuitem', { name: 'Unlock account' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Enable account' })).toBeVisible()
    await user.click(screen.getByRole('menuitem', { name: 'Delete user' }))
    const confirm = dialog().getByRole('button', { name: 'Delete user' })
    await user.type(dialog().getByRole('textbox'), 'Dale')
    expect(confirm).toBeDisabled()
    await user.type(dialog().getByRole('textbox'), '@example.test')
    expect(confirm).toBeEnabled()
    await user.click(button('Cancel'))
    expect(api.deleteUser).not.toHaveBeenCalled()
    expect(api.unlockUser).not.toHaveBeenCalled()
  })

  it('confirms only accounts whose status will change and keeps failed accounts selected', async () => {
    api.updateUserStatus.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Try again'))
    const user = show()
    await user.click(await screen.findByRole('checkbox', { name: 'Select all manageable users on this page' }))
    await user.click(button('Disable'))
    expect(dialog().getAllByRole('listitem')).toHaveLength(2)
    expect(dialog().queryByText('Dale@example.test')).toBeNull()
    expect(api.updateUserStatus).not.toHaveBeenCalled()
    await user.click(button('Disable accounts'))
    await waitFor(() => expect(selected('Bailey')).not.toBeChecked())
    expect(api.updateUserStatus.mock.calls).toEqual([['Bailey', true], ['Cal', true]])
    expect(selected('Cal')).toBeChecked()
    expect(selected('Dale')).not.toBeChecked()
  })

  it('requires a restaurant for new staff and sends only changed fields for existing assignments', async () => {
    api.getRestaurantUserPage.mockResolvedValue(page([person('Alex', 'Customer', null), person('Blair', 'Admin')]))
    api.updateUser.mockResolvedValue({})
    const user = show('?audience=all')
    await user.click(await screen.findByRole('checkbox', { name: 'Select all manageable users on this page' }))
    await user.click(screen.getByRole('combobox', { name: 'Change role for selected users' }))
    await user.click(screen.getByRole('option', { name: 'Staff' }))
    expect(button('Change role')).toBeDisabled()
    await user.click(dialog().getByRole('combobox', { name: 'Restaurant for unassigned accounts' }))
    await user.click(screen.getByRole('option', { name: /City Cafe/ }))
    expect(api.updateUser).not.toHaveBeenCalled()
    await user.click(button('Change role'))
    await waitFor(() => expect(api.updateUser.mock.calls).toEqual([
      ['Alex', { role: 'Staff', restaurantId: 'cafe' }], ['Blair', { role: 'Staff' }],
    ]))
  })

  it('keeps stale accounts read-only after a failed refresh and recovers on retry', async () => {
    const user = show()
    await screen.findByRole('article', { name: 'Cal' })
    api.getRestaurantUserPage.mockRejectedValueOnce(new Error('Offline'))
    await user.click(button('Refresh'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Showing the last available results.')
    expect(selected('Cal')).toBeDisabled()
    expect(button('Update Cal@example.test')).toBeDisabled()
    await user.click(button('Retry'))
    await waitFor(() => expect(selected('Cal')).toBeEnabled())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('clears selection across filters and ignores responses from the previous audience', async () => {
    const user = show()
    await screen.findByRole('article', { name: 'Cal' })
    await user.click(selected('Cal'))
    let finish!: (value: ReturnType<typeof page>) => void
    api.getRestaurantUserPage.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await user.click(button('Customers'))
    await waitFor(() => expect(api.getRestaurantUserPage).toHaveBeenLastCalledWith(expect.objectContaining({ audience: 'customers' })))
    expect(screen.queryByRole('button', { name: 'Disable' })).toBeNull()
    await user.click(button('All'))
    await screen.findByRole('article', { name: 'Cal' })
    await act(async () => finish(page([person('Old', 'Customer', null)])))
    expect(screen.queryByRole('article', { name: 'Old' })).toBeNull()
    expect(selected('Cal')).not.toBeChecked()
  })
})
