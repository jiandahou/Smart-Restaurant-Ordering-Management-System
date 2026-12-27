import { UsersRound } from 'lucide-react'
import type { TableCheckout } from '@/api/carts'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

type Props = {
  checkout: TableCheckout
  participantId: string
  guest: boolean
  submitted: boolean
  disabled: boolean
  onSelect: (participantId: string | null) => void
}

export function TableCheckoutPicker({ checkout, participantId, guest, submitted, disabled, onSelect }: Props) {
  const me = checkout.diners.find(diner => diner.participantId === participantId)
  const selected = checkout.diners.find(diner => diner.participantId === checkout.participantId)
  const mine = checkout.participantId === participantId
  const name = selected ? `Diner ${selected.number}` : 'Another diner'

  if (submitted) {
    return (
      <p role="status" className="table-checkout-summary">
        {mine
          ? 'Your order was submitted. Resume checkout to choose how to pay.'
          : `${name} submitted this order. They can finish payment and track it in My orders.`}
      </p>
    )
  }

  let hint = 'The chosen diner confirms on their phone and keeps the order in My orders.'
  if (mine) {
    hint = guest
      ? 'You’ll check out for the table. This guest order is saved in this browser.'
      : 'You’ll check out for the table. Find this order in My orders on your account.'
  } else if (checkout.participantId) {
    hint = selected?.isActive
      ? `Ask ${name} to open the cart on their phone to confirm and choose payment.`
      : `${name} appears offline. You can choose another diner.`
  }

  return (
    <div className="table-checkout">
      <div className="table-checkout-label">
        <UsersRound aria-hidden="true" />
        <div>
          <strong>Who checks out?</strong>
          {me && <span>You’re Diner {me.number}</span>}
        </div>
      </div>
      <Select
        value={checkout.participantId ?? ''}
        disabled={disabled}
        onValueChange={value => onSelect(value === 'clear' ? null : value)}
      >
        <SelectTrigger aria-label="Who checks out?" aria-describedby="table-checkout-hint">
          <SelectValue placeholder="Choose diner" />
        </SelectTrigger>
        <SelectContent position="popper" side="top" align="end" className="min-w-44 p-1">
          {checkout.diners.map(diner => (
            <SelectItem className="min-h-11" key={diner.participantId} value={diner.participantId} disabled={!diner.isActive}>
              Diner {diner.number}{diner.participantId === participantId && ' (you)'}
            </SelectItem>
          ))}
          {checkout.participantId && <SelectItem className="min-h-11" value="clear">Clear choice</SelectItem>}
        </SelectContent>
      </Select>
      <p role="status" id="table-checkout-hint">{hint}</p>
    </div>
  )
}
