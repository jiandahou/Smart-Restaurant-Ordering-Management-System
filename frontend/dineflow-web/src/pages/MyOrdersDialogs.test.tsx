import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getMyOrders } from '@/api/auth'
import { customerOrder } from '@/test/customerOrder'
import { MyOrdersPage } from './MyOrdersPage'

vi.mock('@/auth/AuthContext', () => ({
  useAuth: () => ({ token: 'customer', loading: false }),
}))

vi.mock('@/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/auth')>()),
  getMyOrders: vi.fn(),
}))

afterEach(() => {
  vi.restoreAllMocks()
  document.body.classList.remove('printing-receipt')
})

function showOrders() {
  vi.mocked(getMyOrders).mockResolvedValue([
    customerOrder,
    {
      ...customerOrder, id: 'order-2', orderNumber: 'ORD-2', status: 0,
      paymentStatus: 'Paid', paymentMethod: 'Online', canCancelForRefund: true,
    },
  ])
  render(<MemoryRouter><MyOrdersPage /></MemoryRouter>)
  return userEvent.setup()
}

describe('My orders dialogs', () => {
  it('prepares only the selected bill before the browser snapshots it, then restores the page', async () => {
    const user = showOrders()
    const card = await screen.findByRole('article', { name: customerOrder.orderNumber })
    const button = within(card).getByRole('button', { name: 'Receipt' })
    await user.click(button)
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText('Generated')).toBeVisible()
    expect(dialog.getByText('At counter')).toBeVisible()
    expect(dialog.queryByText('ORD-2')).not.toBeInTheDocument()

    // Capture at the call, before React has had time for another render.
    let snapshot: { printing: boolean; stamp?: string } | undefined
    const print = vi.spyOn(window, 'print').mockImplementation(() => {
      snapshot = {
        printing: document.body.classList.contains('printing-receipt'),
        stamp: dialog.queryByText('Printed')?.textContent,
      }
      window.dispatchEvent(new Event('afterprint'))
    })
    await user.click(dialog.getByRole('button', { name: 'Print' }))
    expect(print).toHaveBeenCalledOnce()
    expect(snapshot).toEqual({ printing: true, stamp: 'Printed' })
    expect(document.body).not.toHaveClass('printing-receipt')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button).toHaveFocus())
  })

  it('explains that the paid, unaccepted order will be refunded and returns to the same card', async () => {
    const user = showOrders()
    const card = await screen.findByRole('article', { name: 'ORD-2' })
    const button = within(card).getByRole('button', { name: 'Cancel and refund' })
    await user.click(button)
    const prompt = screen.getByRole('alertdialog')
    expect(prompt).toHaveTextContent('ORD-2 has been paid')
    expect(prompt).not.toHaveTextContent('has not been paid')
    await user.click(within(prompt).getByRole('button', { name: 'Keep order' }))
    await waitFor(() => expect(button).toHaveFocus())
  })
})
