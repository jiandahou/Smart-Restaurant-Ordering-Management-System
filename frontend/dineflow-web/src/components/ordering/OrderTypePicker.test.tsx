import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrderTypeChoices, OrderTypePicker } from './OrderTypePicker'

afterEach(cleanup)

function renderPicker(hasItems = false) {
  const props = {
    value: 'Takeaway',
    available: ['DineIn', 'Takeaway'],
    hasItems,
    loading: false,
    onChange: vi.fn(),
  }
  const user = userEvent.setup()
  const { rerender } = render(<OrderTypePicker {...props} />)
  const trigger = screen.getByRole('button', { name: 'Order type' })
  const choose = async (name: string) => {
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitemradio', { name }))
  }
  return { props, user, trigger, choose, rerender }
}

describe('changing how to receive an order', () => {
  it('announces the current choice and only switches to a different one', async () => {
    const { trigger, user, props, choose } = renderPicker()
    expect(trigger).toHaveAccessibleDescription('Takeaway')
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitemradio', { name: 'Takeaway', checked: true }))
    expect(props.onChange).not.toHaveBeenCalled()
    await choose('Dine in')
    expect(props.onChange).toHaveBeenCalledExactlyOnceWith('DineIn')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('lets keyboard users explore the choices and dismiss without switching', async () => {
    const { trigger, user, props } = renderPicker()
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    expect(await screen.findByRole('menuitemradio', { name: 'Dine in' })).toHaveFocus()
    await user.keyboard('{End}')
    await waitFor(() => expect(screen.getByRole('menuitemradio', { name: 'Takeaway' })).toHaveFocus())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('requires confirmation before leaving a cart with items and returns focus on cancel', async () => {
    const { trigger, user, props, choose } = renderPicker(true)
    await choose('Dine in')
    expect(screen.getByRole('alertdialog', { name: 'Switch to dine in?' }))
      .toHaveAccessibleDescription(/stay in your takeaway cart/)
    await user.click(screen.getByRole('button', { name: 'Keep current cart' }))
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(props.onChange).not.toHaveBeenCalled()
    await choose('Dine in')
    await user.click(screen.getByRole('button', { name: 'Switch cart' }))
    expect(props.onChange).toHaveBeenCalledExactlyOnceWith('DineIn')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('prevents duplicate requests while switching and hides the switcher for a single mode', () => {
    const { props, trigger, rerender } = renderPicker()
    rerender(<OrderTypePicker {...props} loading />)
    expect(trigger).toBeDisabled()
    rerender(<OrderTypePicker {...props} available={['Takeaway']} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByText('Takeaway')).toBeInTheDocument()
  })

  it('only offers supported order types on the first visit', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<OrderTypeChoices available={['DineIn']} disabled={false} onSelect={onSelect} />)
    expect(screen.queryByText('Takeaway')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Dine in/ }))
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('DineIn')
  })
})
