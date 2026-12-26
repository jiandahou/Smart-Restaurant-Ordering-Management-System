import { useEffect, useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { MailCheck, ShieldPlus, Plus } from 'lucide-react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { createRestaurantUser, type CreateRestaurantUserRole, type Restaurant } from '@/api/auth'
import { RestaurantCombobox } from './RestaurantCombobox'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '../ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '../ui/form'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Switch } from '../ui/switch'
import { creatableRoles, roleRank, userRoleLabels } from './userRoles'
import { PasswordRequirements } from '../auth/PasswordRequirements'
import { fullNameSchema } from '@/lib/nameFields'
import { passwordSchema } from '@/lib/passwordPolicy'
import { PersonIdentity, RoleTag } from './directory/PersonIdentity'

const createUserSchema = z.object({
  fullName: fullNameSchema(),
  email: z.email('Enter a valid email address.'),
  password: z.string(),
  sendPasswordSetupEmail: z.boolean(),
  restaurantId: z.string(),
  role: z.enum(creatableRoles),
}).superRefine((values, context) => {
  if (values.sendPasswordSetupEmail) {
    return
  }

  const passwordResult = passwordSchema.safeParse(values.password)
  if (!passwordResult.success) {
    context.addIssue({
      code: 'custom',
      path: ['password'],
      message: passwordResult.error.issues[0]?.message ?? 'Enter a valid temporary password.',
    })
  }
})

type CreateUserFormValues = z.infer<typeof createUserSchema>

type CreateUserCardProps = {
  availableRoles: CreateRestaurantUserRole[]
  currentUserRank: number
  needsRestaurantId: boolean
  restaurantId?: string | null
  restaurants: Restaurant[]
  restaurantsLoading?: boolean
  restaurantLoadError?: string | null
  onUserCreated: () => Promise<void> | void
}

function CreateUserForm({
  availableRoles, currentUserRank, needsRestaurantId, restaurantId, restaurants,
  restaurantsLoading = false, restaurantLoadError, onUserCreated, quick = false, onCancel, onBusy,
}: CreateUserCardProps & { quick?: boolean; onCancel?: () => void; onBusy?: (busy: boolean) => void }) {
  const form = useForm<CreateUserFormValues>({
    resolver: zodResolver(createUserSchema),
    defaultValues: {
      fullName: '',
      email: '',
      password: '',
      sendPasswordSetupEmail: true,
      restaurantId: restaurantId ?? '',
      role: 'Staff',
    },
  })
  const sendPasswordSetupEmail = useWatch({
    control: form.control,
    name: 'sendPasswordSetupEmail',
  })

  useEffect(() => {
    const currentRole = form.getValues('role')

    if (availableRoles.length > 0 && !availableRoles.includes(currentRole)) {
      form.setValue('role', availableRoles[availableRoles.length - 1], {
        shouldDirty: true,
        shouldValidate: true,
      })
    }
  }, [availableRoles, form])
  const [name, email, role, venueId] = useWatch({ control: form.control, name: ['fullName', 'email', 'role', 'restaurantId'] })
  const restaurant = restaurants.find((item) => item.id === venueId)

  const handleSubmit = async (values: CreateUserFormValues) => {
    if (roleRank[values.role] >= currentUserRank) {
      form.setError('role', {
        message: 'Choose a role lower than your own.',
      })
      toast.error('Could not create user', {
        description: 'You can only create users with lower permissions than your own.',
      })
      return
    }

    if (needsRestaurantId && !values.restaurantId.trim()) {
      form.setError('restaurantId', {
        message: 'Select a restaurant.',
      })
      toast.error('Could not create user', {
        description: 'Choose a restaurant for this user.',
      })
      return
    }

    onBusy?.(true)
    try {
      const response = await createRestaurantUser({
        email: values.email.trim(),
        password: values.sendPasswordSetupEmail ? '' : values.password,
        sendPasswordSetupEmail: values.sendPasswordSetupEmail,
        fullName: values.fullName,
        restaurantId: needsRestaurantId ? values.restaurantId.trim() : undefined,
        role: values.role,
      })

      toast.success(response.passwordSetupEmailSent ? 'Invitation sent' : 'User created', {
        description: response.message,
      })
      form.reset({
        fullName: '',
        email: '',
        password: '',
        sendPasswordSetupEmail: true,
        restaurantId: restaurantId ?? values.restaurantId,
        role: form.getValues('role'),
      })
      await onUserCreated()
    } catch (createUserError) {
      toast.error('Could not create user', {
        description: createUserError instanceof Error ? createUserError.message : 'Failed to create user',
      })
    } finally {
      onBusy?.(false)
    }
  }

  const formFields = (
    <Form {...form}>
      <form className="person-form person-create" noValidate onSubmit={form.handleSubmit(handleSubmit)}>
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
              <Select value={field.value} onValueChange={field.onChange} disabled={availableRoles.length === 0}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue placeholder="Select role" />
                  </SelectTrigger>
                </FormControl>
                <SelectContent position="popper">
                  {availableRoles.map((role) => (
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
        {needsRestaurantId ? (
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
                    loading={restaurantsLoading}
                    onValueChange={field.onChange}
                  />
                </FormControl>
                <FormMessage />
                {quick && restaurantLoadError && <p className="form-error" role="alert">{restaurantLoadError}</p>}
              </FormItem>
            )}
          />
        ) : (
          <div className="people-assigned"><span>Restaurant</span><strong>{restaurant?.name || 'Your restaurant'}</strong></div>
        )}
        <FormField
          control={form.control}
          name="sendPasswordSetupEmail"
          render={({ field }) => (
            <FormItem className="person-delivery">
              <div>
                <FormLabel>Send password setup email</FormLabel>
                <p>The user receives a secure one-hour link and chooses their own password.</p>
              </div>
              <FormControl>
                <Switch
                  checked={field.value}
                  onCheckedChange={(checked) => {
                    field.onChange(checked)
                    if (checked) {
                      form.clearErrors('password')
                      form.setValue('password', '', { shouldDirty: true })
                    }
                  }}
                  aria-label="Send password setup email"
                />
              </FormControl>
            </FormItem>
          )}
        />
        {!sendPasswordSetupEmail ? (
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem className="person-temp-password">
                <FormLabel>Temporary password</FormLabel>
                <FormControl>
                  <Input type="password" autoComplete="new-password" placeholder="At least 8 characters" {...field} />
                </FormControl>
                <PasswordRequirements password={field.value} />
                <p className="person-pass-help">Share this password securely and ask the user to change it after signing in.</p>
                <FormMessage />
              </FormItem>
            )}
          />
        ) : null}
        <div className="person-buttons">
          {onCancel && <Button type="button" variant="outline" disabled={form.formState.isSubmitting} onClick={onCancel}>Cancel</Button>}
          <Button
            type="submit"
            disabled={
              form.formState.isSubmitting ||
              availableRoles.length === 0 ||
              (needsRestaurantId && (restaurantsLoading || restaurants.length === 0))
            }
          >
            {sendPasswordSetupEmail ? <MailCheck size={18} /> : <ShieldPlus size={18} />}
            {form.formState.isSubmitting
              ? sendPasswordSetupEmail ? 'Sending invitation' : 'Creating user'
              : sendPasswordSetupEmail ? 'Create and send invitation' : 'Create user'}
          </Button>
        </div>
      </form>
    </Form>
  )

  if (quick) return formFields
  return (
    <div className="people-compose">
      <section>
        <h2>Create user</h2>
        {formFields}
      </section>
      <aside className="people-pass" aria-label="Account preview">
        <header><ShieldPlus />Staff access</header>
        <PersonIdentity person={{ fullName: name || 'New team member', email: email || 'Email not entered', avatarUrl: null }} />
        <dl>
          <div><dt>Role</dt><dd><RoleTag role={role} /></dd></div>
          <div><dt>Restaurant</dt><dd>{restaurant?.name || (needsRestaurantId ? 'Choose a restaurant' : 'Your restaurant')}</dd></div>
          <div><dt>Password setup</dt><dd>{sendPasswordSetupEmail ? 'Email invitation' : 'Temporary password'}</dd></div>
        </dl>
      </aside>
    </div>
  )
}

export function CreateUserCard(props: CreateUserCardProps) {
  return <CreateUserForm {...props} />
}

export function CreateUserDialog(props: CreateUserCardProps) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next) }}>
      <DialogTrigger asChild>
        <Button className="dir-new" aria-label="Create user" title="Create user"><Plus /><span>Create user</span></Button>
      </DialogTrigger>
      <DialogContent className="person-dialog" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>Create user</DialogTitle>
          <DialogDescription>Choose a role, restaurant and password setup method.</DialogDescription>
        </DialogHeader>
        <CreateUserForm {...props} quick onBusy={setBusy} onCancel={() => setOpen(false)}
          onUserCreated={() => { setOpen(false); return props.onUserCreated() }} />
      </DialogContent>
    </Dialog>
  )
}
