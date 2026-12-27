import { useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowUpRight, LockKeyhole, History, KeyRound, LockOpen, Pencil, Trash2, UserCheck, UserX } from 'lucide-react'
import { useForm, useWatch } from 'react-hook-form'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { z } from 'zod'
import { deleteUser, sendUserPasswordReset, unlockUser, updateUser, updateUserStatus, type ManagedUserRole, type Restaurant, type UserListItem } from '@/api/auth'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../ui/alert-dialog'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '../ui/form'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { RestaurantCombobox } from './RestaurantCombobox'
import { optionalFullNameSchema } from '@/lib/nameFields'
import { managedRoles, canManageUser, roleRank, userRoleLabels } from './userRoles'
import { AccountState, PersonIdentity } from './directory/PersonIdentity'
import { DirectoryActions } from './directory/DirectoryControls'

const updateUserSchema = z.object({
  fullName: optionalFullNameSchema(),
  email: z.email('Enter a valid email address.'),
  restaurantId: z.string(),
  role: z.enum(managedRoles),
})

type UpdateUserFormValues = z.infer<typeof updateUserSchema>

type UserRowActionsProps = {
  disabled?: boolean
  user: UserListItem
  currentUserId?: string
  currentUserRank: number
  isPlatformOwner: boolean
  availableRoles: ManagedUserRole[]
  restaurants: Restaurant[]
  onUsersChanged: () => Promise<void> | void
}

type Decision = 'delete' | 'reset' | 'unlock' | 'disable' | 'enable'

const decisions = {
  delete: {
    label: 'Delete user', done: 'User deleted', icon: Trash2, perform: deleteUser,
    description: 'This permanently removes the account. Audit entries are kept. You cannot undo this action.',
  },
  reset: {
    label: 'Send reset link', done: 'Reset link sent', icon: KeyRound, perform: sendUserPasswordReset,
    description: 'A password reset link will go to the current email address on this account.',
  },
  unlock: {
    label: 'Unlock account', done: 'Account unlocked', icon: LockOpen, perform: unlockUser,
    description: 'Clear the lockout caused by failed sign-ins and allow another attempt.',
  },
  disable: {
    label: 'Disable account', done: 'Account disabled', icon: UserX, perform: (id: string) => updateUserStatus(id, true),
    description: 'Sign-in will be blocked until an administrator enables this account again.',
  },
  enable: {
    label: 'Enable account', done: 'Account enabled', icon: UserCheck, perform: (id: string) => updateUserStatus(id, false),
    description: 'This user will be able to sign in again with their current role.',
  },
}

function AccountDecision({ user, action, onClose, onUsersChanged }: Pick<UserRowActionsProps, 'user' | 'onUsersChanged'> & {
  action: Decision; onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const { label, description, icon: Icon, perform, done } = decisions[action]
  const required = user.email || user.id
  const destructive = action === 'disable' || action === 'delete'
  const blocked = busy || (action === 'delete' && confirmation.trim() !== required)
  async function confirm() {
    if (blocked) return
    setBusy(true)
    setError('')
    try {
      const result = await perform(user.id)
      toast.success(done, { description: result.message })
      if (action !== 'reset') await onUsersChanged()
      onClose()
    } catch (error) {
      setError(error instanceof Error ? error.message : 'This action could not be completed.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <AlertDialogContent className="person-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle>{label}?</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <PersonIdentity person={user} />
        {action === 'delete' && (
          <label>Type <strong>{required}</strong> to confirm
            <Input autoComplete="off" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
          </label>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant={destructive ? 'destructive' : 'default'} disabled={blocked}
            onClick={(event) => { event.preventDefault(); void confirm() }}><Icon />{busy ? 'Working…' : label}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function UserEditor({ user, availableRoles: roleOptions, restaurants, currentUserRank, isPlatformOwner, onUsersChanged, onClose }:
  UserRowActionsProps & { onClose: () => void }) {
  const [reset, setReset] = useState(false)
  const currentRole = (user.roles.find((role): role is ManagedUserRole =>
    managedRoles.includes(role as ManagedUserRole),
  ) ?? 'Customer')

  const form = useForm<UpdateUserFormValues>({
    resolver: zodResolver(updateUserSchema),
    defaultValues: {
      fullName: user.fullName ?? '',
      email: user.email ?? '',
      restaurantId: user.restaurantId ?? '',
      role: currentRole,
    },
  })
  const selectedRole = useWatch({ control: form.control, name: 'role' })
  const needsRestaurantId = isPlatformOwner && selectedRole !== 'Customer'

  const handleUpdate = async (values: UpdateUserFormValues) => {
    if (roleRank[values.role] >= currentUserRank) {
      form.setError('role', {
        message: 'Choose a role lower than your own.',
      })
      return
    }

    if (needsRestaurantId && !values.restaurantId.trim()) {
      form.setError('restaurantId', {
        message: 'Restaurant is required for restaurant users.',
      })
      return
    }

    try {
      const response = await updateUser(user.id, {
        email: values.email.trim(),
        fullName: values.fullName.trim(),
        restaurantId: needsRestaurantId ? values.restaurantId.trim() : undefined,
        role: values.role,
      })

      toast.success('User updated', {
        description: response.message,
      })
      onClose()
      await onUsersChanged()
    } catch (updateError) {
      toast.error('Could not update user', {
        description: updateError instanceof Error ? updateError.message : 'Failed to update user',
      })
    }
  }
  const submitting = form.formState.isSubmitting
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !submitting) onClose() }}>
      <DialogContent className="person-dialog" showCloseButton={!submitting}>
        <DialogHeader>
          <DialogTitle>Update user</DialogTitle>
          <DialogDescription>Change the account details or access level.</DialogDescription>
        </DialogHeader>
        <div className="person-overview">
          <PersonIdentity person={user} />
          <AccountState person={user} />
        </div>
        <Form {...form}>
          <form className="person-form" onSubmit={form.handleSubmit(handleUpdate)} noValidate>
            <FormField
              control={form.control}
              name="fullName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Full name</FormLabel>
                  <FormControl>
                    <Input autoComplete="off" placeholder="Jane Smith" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Email</FormLabel>
                  <FormControl>
                    <Input type="email" autoComplete="off" placeholder="jane@restaurant.com" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Role</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Select role" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent position="popper">
                      {roleOptions.map((role) => (
                        <SelectItem key={role} value={role}>
                          {userRoleLabels[role]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            {needsRestaurantId && (
              <FormField
                control={form.control}
                name="restaurantId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Restaurant</FormLabel>
                    <FormControl>
                      <RestaurantCombobox compact
                        value={field.value}
                        restaurants={restaurants}
                        onValueChange={field.onChange}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
            {selectedRole === 'Customer' && user.restaurantId && (
              <p className="person-caution">Changing to Customer removes restaurant access.</p>
            )}
            <div className="person-reset">
              <div><strong>Password</strong><p>Reset links go to {user.email || 'the saved email address'}.</p></div>
              <Button type="button" size="sm" variant="outline" disabled={submitting || !user.email}
                onClick={() => setReset(true)}><KeyRound />Send reset link</Button>
            </div>
            <div className="person-buttons">
              <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={submitting || !roleOptions.length}><Pencil />{submitting ? 'Updating…' : 'Update user'}</Button>
            </div>
          </form>
        </Form>
        {reset && <AccountDecision user={user} action="reset" onClose={() => setReset(false)} onUsersChanged={onUsersChanged} />}
      </DialogContent>
    </Dialog>
  )
}

export function UserRowActions(props: UserRowActionsProps) {
  const { user, currentUserId, currentUserRank, disabled, onUsersChanged } = props
  const [dialog, setDialog] = useState<{ action: Decision | 'edit'; trigger: HTMLButtonElement }>()
  const action = dialog?.action
  if (user.id === currentUserId) return <Link className="person-profile" to="/me">My profile<ArrowUpRight /></Link>
  if (!canManageUser(user, currentUserId, currentUserRank)) return <span className="person-readonly"><LockKeyhole />View only</span>
  const identity = user.email || user.fullName || user.id

  function open(action: Decision | 'edit', trigger: HTMLButtonElement) {
    setDialog({ action, trigger })
  }

  function close() {
    const trigger = dialog?.trigger
    setDialog(undefined)
    requestAnimationFrame(() => trigger?.focus({ preventScroll: true }))
  }

  function option(action: Decision) {
    const { label, icon } = decisions[action]
    return { label, icon, danger: action === 'delete', caution: action === 'disable', opensDialog: true,
      disabled: action === 'reset' && !user.email, onSelect: (trigger: HTMLButtonElement) => open(action, trigger) }
  }

  return (
    <>
      <Button className="person-edit" size="sm" variant="outline" disabled={disabled}
        aria-label={'Update ' + identity} onClick={(e) => open('edit', e.currentTarget)}><Pencil /><span>Edit</span></Button>
      <DirectoryActions label={'Actions for ' + identity} disabled={disabled} items={[
        ...(user.isLockedOut && !user.isDisabled ? [option('unlock')] : []),
        option('reset'),
        { label: 'View activity', icon: History, href: '/admin/reports?q=' + encodeURIComponent(user.id) },
        option(user.isDisabled ? 'enable' : 'disable'),
        option('delete'),
      ]} />
      {action === 'edit'
        ? <UserEditor {...props} onClose={close} />
        : action && <AccountDecision user={user} action={action} onClose={close} onUsersChanged={onUsersChanged} />}
    </>
  )
}
