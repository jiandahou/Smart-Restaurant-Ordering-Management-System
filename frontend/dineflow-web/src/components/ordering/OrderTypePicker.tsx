import { useId, useState } from 'react'
import { ArrowRight, Check, ChevronDown, Loader2, ShoppingBag, Utensils } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import dineInArt from '@/assets/order-dine-in.svg'
import takeawayArt from '@/assets/order-takeaway.svg'

const orderTypes = [
  {
    value: 'DineIn',
    label: 'Dine in',
    description: 'Eat at the restaurant',
    introduction: 'Eat here, with or without a table QR code.',
    artwork: dineInArt,
    Icon: Utensils,
  },
  {
    value: 'Takeaway',
    label: 'Takeaway',
    description: 'Pick up your order to go',
    introduction: 'Order ahead and pick up at the restaurant.',
    artwork: takeawayArt,
    Icon: ShoppingBag,
  },
] as const

type OrderOption = typeof orderTypes[number]
type OrderType = OrderOption['value']

export function OrderTypeChoices({ available, disabled, onSelect }: {
  available: string[]
  disabled: boolean
  onSelect: (type: OrderType) => void
}) {
  return (
    <div className="order-choices">
      {orderTypes.filter((type) => available.includes(type.value)).map((type) => (
        <button
          key={type.value}
          type="button"
          disabled={disabled}
          onClick={() => onSelect(type.value)}
        >
          <img src={type.artwork} alt="" width="76" height="68" />
          <span>
            <strong>{type.label}</strong>
            {type.introduction}
          </span>
          <ArrowRight />
        </button>
      ))}
    </div>
  )
}

export function OrderTypePicker({ value, available, loading, hasItems, onChange }: {
  value: string
  available: string[]
  loading: boolean
  hasItems: boolean
  onChange: (value: OrderType) => void
}) {
  const id = useId()
  const [pending, setPending] = useState<OrderOption | null>(null)
  // Render outside the clipped banner, within the menu's main landmark.
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null)
  const options = orderTypes.filter((option) => available.includes(option.value))
  const current = orderTypes.find((option) => option.value === value)
  const Icon = loading ? Loader2 : current?.Icon
  const label = (
    <>
      {Icon && <Icon className={loading ? 'animate-spin' : undefined} aria-hidden="true" />}
      {current?.label ?? 'Order type'}
    </>
  )

  if (options.every((option) => option.value === value)) {
    return <span className="venue-order-type">{label}</span>
  }

  return (
    <>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger
          ref={setTrigger}
          className="venue-order-type"
          disabled={loading}
          aria-label="Order type"
          aria-describedby={id}
          aria-busy={loading}
        >
          <span id={id}>{label}</span>
          <ChevronDown aria-hidden="true" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal container={trigger?.closest('main')}>
          <DropdownMenu.Content
            align="start"
            sideOffset={9}
            collisionPadding={12}
            onCloseAutoFocus={(event) => {
              // A previous close can finish after the menu has already reopened.
              if (trigger?.getAttribute('aria-expanded') === 'true') event.preventDefault()
            }}
            className="order-type-menu"
            aria-label="Order type"
          >
            <DropdownMenu.RadioGroup
              value={value}
              onValueChange={(next) => {
                const choice = options.find((option) => option.value === next)
                if (!choice || choice.value === value || loading) return
                if (hasItems) setPending(choice)
                else onChange(choice.value)
              }}
            >
              {options.map((option) => (
                <DropdownMenu.RadioItem
                  className="order-type-choice"
                  key={option.value}
                  value={option.value}
                  textValue={option.label}
                  aria-label={option.label}
                  aria-describedby={id + option.value}
                >
                  <img src={option.artwork} alt="" width="56" height="50" />
                  <span>
                    {option.label}
                    <small id={id + option.value}>{option.description}</small>
                  </span>
                  <span className="order-type-check" aria-hidden="true">
                    <DropdownMenu.ItemIndicator><Check /></DropdownMenu.ItemIndicator>
                  </span>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {pending && (
        <AlertDialog open onOpenChange={() => setPending(null)}>
          <AlertDialogContent
            size="sm"
            className="order-type-confirm"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              trigger?.focus()
            }}
          >
            <AlertDialogHeader>
              <img src={pending.artwork} alt="" width="80" height="72" />
              <AlertDialogTitle>Switch to {pending.label.toLowerCase()}?</AlertDialogTitle>
              <AlertDialogDescription>
                Your items will stay in your {value === 'DineIn' ? 'dine-in' : 'takeaway'} cart.
                Switch back to see them again.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep current cart</AlertDialogCancel>
              <AlertDialogAction onClick={() => onChange(pending.value)}>Switch cart</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  )
}
