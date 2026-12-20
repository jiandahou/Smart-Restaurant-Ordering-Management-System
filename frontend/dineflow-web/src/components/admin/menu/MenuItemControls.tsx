import { useState } from 'react'
import { Check, ChevronDown, Infinity as InfinityIcon, PackageOpen } from 'lucide-react'
import { updateMenuItemStock, type MenuItem } from '@/api/auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { lowStockThreshold } from '@/lib/adminMenuManagement'
import { menuVisibility, visibilityOf, type MenuVisibility } from './menuVisibility'
import type { SaveMenuChange } from './useMenuCatalog'

export function ItemStatus({ item, disabled, onChange }: {
  item: MenuItem
  disabled: boolean
  onChange: (value: MenuVisibility) => void
}) {
  const [open, setOpen] = useState(false)
  const current = visibilityOf(item)
  const { label, Icon } = menuVisibility.find(({ value }) => value === current)!
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button" className="catalog-status" disabled={disabled} data-tone={current}
          aria-label={`Status for ${item.name}, ${label}`}
        >
          <Icon aria-hidden="true" />{label}<ChevronDown aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="catalog-status-list" aria-label={`Change status for ${item.name}`} sideOffset={6}>
        {menuVisibility.map(({ value, label, help, Icon }) => (
          <button
            type="button" key={value} data-tone={value} aria-pressed={current === value}
            disabled={disabled} onClick={() => {
              setOpen(false)
              if (current !== value) onChange(value)
            }}
          >
            <Icon aria-hidden="true" />
            <span>{label}<small>{value === 'live' && item.stockQuantity === 0 ? 'No portions left. Restock first.' : help}</small></span>
            {current === value && <Check aria-hidden="true" />}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}

export function ItemStock({ item, disabled, save }: {
  item: MenuItem
  disabled: boolean
  save: SaveMenuChange
}) {
  const [open, setOpen] = useState(false)
  const quantity = item.stockQuantity
  const low = quantity !== null && quantity <= lowStockThreshold
  const label = quantity === null ? 'Unlimited' : `${quantity} left`
  const submit = async (value: number | null) => {
    if (await save('Could not update stock', () => updateMenuItemStock(item.id, value))) setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button" className="catalog-stock" title="Set remaining portions"
          aria-label={`Stock for ${item.name}, ${label}`} disabled={disabled}
          data-tone={quantity === 0 ? 'sold-out' : low ? 'low-stock' : undefined}
        >
          {quantity === null ? <InfinityIcon aria-hidden="true" /> : <PackageOpen aria-hidden="true" />}
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent className="catalog-stock-editor" sideOffset={6} aria-label={`Stock for ${item.name}`}>
        <form onSubmit={(event) => {
          event.preventDefault()
          void submit(Number(new FormData(event.currentTarget).get('portions')))
        }}>
          <strong>{item.name}</strong>
          <label>
            Remaining portions
            <Input
              key={quantity} type="number" name="portions" inputMode="numeric" step={1} min={0}
              max={1_000_000} required defaultValue={quantity ?? ''} placeholder="Enter a whole number"
            />
          </label>
          <p>Zero marks this dish sold out. A positive count clears sold out.</p>
          <div>
            {quantity !== null && <Button type="button" variant="outline" disabled={disabled} onClick={() => void submit(null)}>Stop tracking</Button>}
            <Button type="submit" disabled={disabled}>Save stock</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
