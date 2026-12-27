import { useState, type ComponentProps } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicMenuItem, PublicMenuOption } from '@/api/publicMenu'
import { getOptionQuantity, setOptionQuantity } from '@/lib/menuOptionSelection'
import { ItemDetailOverlay } from './CustomerMenuPage'

const cream: PublicMenuOption = {
  id: 'cream', name: 'Vanilla ice cream', groupId: 'sides', priceAdjustment: 3.33,
  adjustmentType: 0, maxQuantity: 1, remainingStock: null, allergens: 'Milk',
  mayContainAllergens: null, crossContactStatement: null, isAvailable: true, displayOrder: 1,
}
const dish: PublicMenuItem = {
  id: 'dessert', name: 'Gulab Jamun', categoryId: 'desserts', description: 'Rose syrup',
  imageUrl: null, price: 8, isAvailable: true, isSoldOut: false, remainingStock: null,
  isVegetarian: false, isVegan: false, isGlutenFree: false, isHalal: false,
  allergens: 'Wheat', mayContainAllergens: null, crossContactStatement: null, allergenInfoLastVerifiedAt: null,
  spiceLevel: 0, servingSize: null, calories: null, isPopular: false, isRecommended: false, displayOrder: 1,
  optionGroups: [{
    id: 'sides', menuItemId: 'dessert', name: 'Serve with', isRequired: false,
    minSelections: 0, maxSelections: 2, isActive: true, displayOrder: 1,
    options: [cream, { ...cream, id: 'syrup', name: 'Extra syrup', priceAdjustment: 1.11, displayOrder: 2, allergens: null }],
  }],
}
const currencyFormatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'AUD' })

function Sheet(props: Partial<ComponentProps<typeof ItemDetailOverlay>>) {
  const [quantity, setQuantity] = useState(1)
  const [note, setNote] = useState('')
  const [ids, setIds] = useState<string[]>([])
  return (
    <MemoryRouter>
      <ItemDetailOverlay
        item={dish}
        categoryName="Desserts"
        quantity={quantity}
        alreadyInCart={0}
        editingLineQuantity={null}
        optionUnitsInCart={new Map()}
        note={note}
        selectedOptionIds={ids}
        currencyFormatter={currencyFormatter}
        isAdding={false}
        isEditing={false}
        onClose={vi.fn()}
        onQuantityChange={setQuantity}
        onNoteChange={setNote}
        onToggleOption={(group, option) =>
          setIds(setOptionQuantity(ids, group, option, getOptionQuantity(ids, option.id) ? 0 : 1))}
        onOptionQuantityChange={(group, option, count) => setIds(setOptionQuantity(ids, group, option, count))}
        onAddToCart={vi.fn()}
        {...props}
      />
    </MemoryRouter>
  )
}

describe('dish details', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('updates the line total and allergen summary even when tapping the surcharge', async () => {
    const user = userEvent.setup()
    render(<Sheet />)
    expect(screen.getByRole('dialog', { name: dish.name })).toBeVisible()
    const add = screen.getByRole('button', { name: /Add to cart/ })
    expect(add).toHaveTextContent('A$8.00')
    await user.click(screen.getByText('+A$3.33'))
    await user.click(screen.getByRole('button', { name: 'Increase quantity' }))
    expect(add).toHaveTextContent('A$22.66')
    expect(screen.getByText(/Contains Wheat.*Milk/i)).toBeVisible()
    await user.click(screen.getByRole('button', { name: /Extra syrup/ }))
    expect(add).toHaveTextContent('A$24.88')
    await user.click(screen.getByRole('button', { name: /Vanilla ice cream/ }))
    expect(screen.getByText('Contains Wheat')).toBeVisible()
    expect(add).toHaveTextContent('A$18.22')
  })

  it('keeps repeat additions disabled but lets a customer edit their own last portion', () => {
    const item = { ...dish, remainingStock: 1 }
    const { rerender } = render(<Sheet item={item} alreadyInCart={1} />)
    expect(screen.getByRole('button', { name: /Add to cart/ })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent(/already in your cart/)
    rerender(<Sheet item={item} alreadyInCart={1} isEditing editingLineQuantity={1} />)
    expect(screen.getByRole('button', { name: /Save changes/ })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Increase quantity' })).toBeDisabled()
  })

  it('distinguishes too few portions for this quantity from a sold-out modifier', async () => {
    const user = userEvent.setup()
    const group = { ...dish.optionGroups[0], options: [{ ...cream, remainingStock: 1 }] }
    render(<Sheet item={{ ...dish, optionGroups: [group] }} />)
    await user.click(screen.getByRole('button', { name: /Vanilla ice cream/ }))
    await user.click(screen.getByRole('button', { name: 'Increase quantity' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/only 1 left.*Reduce the dish quantity/)
    expect(screen.queryByText(/sold out/i)).toBeNull()
    expect(screen.getByRole('button', { name: /Add to cart/ })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Decrease quantity' }))
    expect(screen.getByRole('button', { name: /Add to cart/ })).toBeEnabled()
  })

  it('shows an existing note and its privacy notice when editing', () => {
    render(<Sheet isEditing editingLineQuantity={1} note="Cut in half" />)
    expect(screen.getByRole('textbox', { name: 'Item note' })).toHaveValue('Cut in half')
    expect(screen.getByTestId('note-privacy-notice-item')).toBeVisible()
  })

  it('keeps sold-out choices out of keyboard selection and enforces the required group', async () => {
    const user = userEvent.setup()
    const group = { ...dish.optionGroups[0], minSelections: 1, maxSelections: 1, isRequired: true }
    group.options = [cream, { ...cream, id: 'sold', name: 'Custard', displayOrder: 2, remainingStock: 0 },
      { ...group.options[1], displayOrder: 3 }]
    render(<Sheet item={{ ...dish, optionGroups: [group] }} />)
    const add = screen.getByRole('button', { name: /Add to cart/ })
    expect(add).toBeDisabled()
    const options = within(screen.getByRole('radiogroup', { name: group.name }))
    expect(options.getByRole('radio', { name: /Custard/ })).toBeDisabled()
    await user.click(options.getByRole('radio', { name: /Vanilla/ }))
    await user.keyboard('{ArrowDown}')
    expect(options.getByRole('radio', { name: /syrup/ })).toBeChecked()
    expect(add).toBeEnabled()
    expect(add).toHaveTextContent('A$9.11')
  })
})
