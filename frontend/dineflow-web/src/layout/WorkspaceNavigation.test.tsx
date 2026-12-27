import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceSidebar } from './WorkspaceNavigation'

const auth = vi.hoisted(() => ({ hasAnyRole: vi.fn<(roles: string[]) => boolean>() }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => auth }))

afterEach(cleanup)

function sidebar(role: string, collapsed = false) {
  auth.hasAnyRole.mockImplementation((roles) => roles.includes(role))
  const onToggle = vi.fn()
  render(
    <MemoryRouter initialEntries={['/admin/orders']}>
      <WorkspaceSidebar collapsed={collapsed} onToggle={onToggle} />
    </MemoryRouter>,
  )
  return { onToggle, nav: within(screen.getByRole('navigation', { name: 'Workspace' })) }
}

describe('Workspace navigation', () => {
  it('shows staff only their dashboard, order queue and service tools', () => {
    const { nav } = sidebar('Staff')
    expect(nav.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/admin', '/admin/orders', '/staff/orders', '/staff/front-counter',
    ])
    expect(nav.getByRole('link', { name: 'Orders' })).toHaveAttribute('aria-current', 'page')
    expect(nav.getByRole('link', { name: 'Dashboard' })).not.toHaveAttribute('aria-current')
  })

  it.each(['RestaurantOwner', 'Admin'])('keeps platform privacy requests out of the %s menu', (role) => {
    const { nav } = sidebar(role)
    expect(nav.getByRole('link', { name: 'Menu' })).toHaveAttribute('href', '/admin/menu')
    expect(nav.getByRole('link', { name: 'Users' })).toHaveAttribute('href', '/admin/users')
    expect(nav.queryByRole('link', { name: 'Privacy requests' })).not.toBeInTheDocument()
  })

  it('retains accessible names for platform controls in the collapsed sidebar', () => {
    const { nav, onToggle } = sidebar('PlatformOwner', true)
    expect(nav.getByRole('link', { name: 'Privacy requests' })).toHaveAttribute('href', '/admin/privacy-requests')
    fireEvent.click(screen.getByRole('button', { name: 'Expand navigation' }))
    expect(onToggle).toHaveBeenCalledOnce()
  })
})
