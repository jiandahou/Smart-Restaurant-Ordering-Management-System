import { useRef, useState } from 'react'
import { UserCheck, UserX, X } from 'lucide-react'
import { toast } from 'sonner'
import { updateUser, updateUserStatus, type ManagedUserRole, type Restaurant, type UserListItem } from '@/api/auth'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { RestaurantCombobox } from '../RestaurantCombobox'
import { userRoleLabels } from '../userRoles'

type Change = 'disable' | 'enable' | ManagedUserRole
type Props = {
  selected: UserListItem[]
  roles: ManagedUserRole[]
  restaurants: Restaurant[]
  platform: boolean
  disabled: boolean
  onSelection: (ids: string[]) => void
  onRefresh: () => Promise<void>
}

export function BulkAccounts({ selected, roles, restaurants, platform, disabled, onSelection, onRefresh }: Props) {
  const [change, setChange] = useState<Change>()
  const [busy, setBusy] = useState(false)
  const [assign, setAssign] = useState('')
  const roleTrigger = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const role = change === 'enable' || change === 'disable' ? undefined : change
  // Enabling an account is a separate action from clearing a temporary sign-in lock.
  const targets = selected.filter((user) => role ? !user.roles.includes(role) :
    change === 'enable' ? user.isDisabled : !user.isDisabled)
  const unassigned = platform && role && role !== 'Customer' ? targets.filter((user) => !user.restaurantId).length : 0
  const blocked = disabled || busy || !targets.length || (unassigned > 0 && !assign)
  const count = targets.length + (targets.length === 1 ? ' account' : ' accounts')
  const label = role ? 'Change role' : change === 'enable' ? 'Enable accounts' : 'Disable accounts'
  const confirmTitle = role ? 'Change ' + count + ' to ' + userRoleLabels[role] + '?' :
    (change === 'enable' ? 'Enable ' : 'Disable ') + count + '?'
  const description = role ? role === 'Customer'
    ? 'These accounts will lose restaurant access.'
    : 'Existing restaurant assignments will stay the same.'
    : change === 'enable' ? 'Disabled accounts can sign in again. Temporary lockouts are handled separately.'
      : 'These users cannot sign in until an administrator enables them again. Audit history is preserved.'

  function open(action: Change, source: HTMLButtonElement | null) {
    trigger.current = source
    setAssign('')
    setChange(action)
  }

  function close() {
    setChange(undefined)
    const target = trigger.current
    requestAnimationFrame(() => {
      if (target?.isConnected && !target.disabled) target.focus({ preventScroll: true })
    })
  }

  async function apply() {
    if (!change || blocked) return
    setBusy(true)
    try {
      // Send only the change. Do not overwrite profile fields with a snapshot from this page.
      const results = await Promise.allSettled(targets.map((user) => role
        ? updateUser(user.id, { role, ...(unassigned && !user.restaurantId ? { restaurantId: assign } : {}) })
        : updateUserStatus(user.id, change === 'disable')))
      const failed = targets.filter((_, index) => results[index].status === 'rejected')
      if (failed.length) {
        toast.warning((targets.length - failed.length) + ' of ' + count + ' updated', {
          description: 'Could not update ' + failed.slice(0, 3).map((user) => user.email || user.id).join(', ') +
            (failed.length > 3 ? ' and ' + (failed.length - 3) + ' more.' : '.'),
        })
      } else {
        toast.success(count + ' updated')
      }
      await onRefresh()
      close()
      onSelection(failed.map((user) => user.id))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="people-bulk" role="group" aria-label="Selected accounts">
      <strong aria-live="polite">{selected.length} selected</strong>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => onSelection([])}><X />Clear</Button>
      <Select value="" disabled={disabled || busy} onValueChange={(value) => open(value as ManagedUserRole, roleTrigger.current)}>
        <SelectTrigger ref={roleTrigger} aria-label="Change role for selected users"><SelectValue placeholder="Change role" /></SelectTrigger>
        <SelectContent position="popper">
          {roles.map((role) => (
            <SelectItem key={role} value={role} disabled={selected.every((user) => user.roles.includes(role))}>{userRoleLabels[role]}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button variant="outline" size="sm" disabled={disabled || busy || selected.every((user) => !user.isDisabled)}
        onClick={(event) => open('enable', event.currentTarget)}><UserCheck />Enable</Button>
      <Button variant="outline" size="sm" disabled={disabled || busy || selected.every((user) => user.isDisabled)}
        onClick={(event) => open('disable', event.currentTarget)}><UserX />Disable</Button>
      {change && (
        <AlertDialog open onOpenChange={(next) => { if (!next && !busy) close() }}>
          <AlertDialogContent className="person-confirm">
            <AlertDialogHeader>
              <AlertDialogTitle>{confirmTitle}</AlertDialogTitle>
              <AlertDialogDescription>{description}</AlertDialogDescription>
            </AlertDialogHeader>
            <ul className="person-targets" aria-label="Accounts to change" tabIndex={0}>
              {targets.map((user) => <li key={user.id}>{user.email || user.fullName || user.id}
                {!!unassigned && !user.restaurantId && <small>Needs a restaurant</small>}
              </li>)}
            </ul>
            {!!unassigned && <div className="dir-field">
              <span>Assign unassigned accounts to</span>
              <RestaurantCombobox compact aria-label="Restaurant for unassigned accounts" value={assign} onValueChange={setAssign}
                disabled={busy || !restaurants.length} restaurants={restaurants} />
              {!restaurants.length && <p role="alert">No restaurants are available for this assignment.</p>}
            </div>}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
              <AlertDialogAction disabled={blocked} variant={change === 'disable' ? 'destructive' : 'default'}
                onClick={(event) => { event.preventDefault(); void apply() }}>{busy ? 'Updating…' : label}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  )
}
