import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ClearPrintQueue, PaperChoice, TicketPreview } from './PrinterSetup'

describe('Printer settings', () => {
  it('labels both paper sizes and reports the printer format when using the keyboard', async () => {
    const user = userEvent.setup()
    const change = vi.fn()
    render(<PaperChoice value="80mm" onChange={change} />)
    const group = screen.getByRole('group', { name: 'Paper width' })
    const wide = within(group).getByRole('radio', { name: '80 mm' })
    expect(wide).toBeChecked()
    await user.tab()
    expect(wide).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(change).toHaveBeenCalledWith('58mm')
  })

  it('shows the cut and paper width on the right type of sample', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<TicketPreview kitchen width="80mm" cut />)
    const toggle = screen.getByRole('button', { name: /Sample ticket/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const sample = screen.getByRole('figure', { name: /kitchen ticket/ })
    expect(sample).toHaveAttribute('data-cut', 'true')
    expect(sample).toHaveAttribute('data-paper', '80mm')
    rerender(<TicketPreview kitchen={false} width="58mm" cut={false} />)
    expect(screen.getByRole('figure', { name: /receipt/ })).toHaveAttribute('data-cut', 'false')
    expect(sample).toHaveAttribute('data-paper', '58mm')
  })

  it('names the affected printer and only clears once after confirmation', async () => {
    const user = userEvent.setup()
    const clear = vi.fn()
    render(<ClearPrintQueue printer="Kitchen west" busy={false} onConfirm={clear} />)
    await user.click(screen.getByRole('button', { name: 'Clear queue' }))
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(/Kitchen west/)
    expect(clear).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Clear this queue' }))
    expect(clear).toHaveBeenCalledTimes(1)
  })

  it('warns about other apps and printers in browser mode and respects cancellation', async () => {
    const user = userEvent.setup()
    const clear = vi.fn()
    render(<ClearPrintQueue busy={false} onConfirm={clear} />)
    await user.click(screen.getByRole('button', { name: 'Clear print queue' }))
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(/every printer.*other apps/)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(clear).not.toHaveBeenCalled()
  })

  it('never treats a blank printer name as consent to clear all jobs', () => {
    const clear = vi.fn()
    const { rerender } = render(<ClearPrintQueue printer=" " busy={false} onConfirm={clear} />)
    expect(screen.getByRole('button')).toBeDisabled()
    rerender(<ClearPrintQueue printer="Kitchen" busy onConfirm={clear} />)
    expect(screen.getByRole('button')).toBeDisabled()
  })
})
