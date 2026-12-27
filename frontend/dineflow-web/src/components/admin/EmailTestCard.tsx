import { useMemo, useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { Check, ChevronsUpDown, LockKeyhole, Mail, Send } from 'lucide-react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { sendTestEmail, type UserListItem } from '@/api/auth'
import { Button } from '../ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '../ui/command'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '../ui/form'
import { Input } from '../ui/input'
import { Textarea } from '../ui/textarea'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'

const emailTestSchema = z.object({
  to: z.email('Enter a valid recipient email.'),
  subject: z.string().trim().min(1, 'Subject is required.'),
  message: z.string().trim().min(1, 'Message is required.'),
})

type EmailTestFormValues = z.infer<typeof emailTestSchema>

type EmailTestCardProps = {
  users: UserListItem[]
  canSendEmail: boolean
  usersLoading?: boolean
}

export function EmailTestCard({
  users,
  canSendEmail,
  usersLoading = false,
}: EmailTestCardProps) {
  const [recipientOpen, setRecipientOpen] = useState(false)
  const recipientOptions = useMemo(() => {
    return users
      .filter((user): user is UserListItem & { email: string } => Boolean(user.email))
      .toSorted((first, second) => first.email.localeCompare(second.email))
  }, [users])

  const form = useForm<EmailTestFormValues>({
    resolver: zodResolver(emailTestSchema),
    defaultValues: {
      to: '',
      subject: 'DineFlow email test',
      message: 'Your DineFlow email configuration is working.',
    },
  })

  const [selectedEmail, subject, message] = useWatch({ control: form.control, name: ['to', 'subject', 'message'] })

  const handleSubmit = async (values: EmailTestFormValues) => {
    if (!canSendEmail) {
      toast.error('Could not send email', {
        description: 'Only platform owners can send test emails.',
      })
      return
    }

    try {
      const response = await sendTestEmail({
        to: values.to.trim(),
        subject: values.subject.trim(),
        message: values.message.trim(),
      })

      toast.success('Test email sent', {
        description: response.message,
      })
    } catch (sendError) {
      toast.error('Could not send test email', {
        description: sendError instanceof Error ? sendError.message : 'Failed to send email',
      })
    }
  }

  if (!canSendEmail) {
    return <div className="dir-empty"><LockKeyhole /><h2>Test email</h2><p>Only platform owners can send test emails.</p></div>
  }

  return (
    <div className="people-compose">
      <section>
        <h2>Send a test email</h2>
        <Form {...form}>
          <form className="person-form person-email" noValidate onSubmit={form.handleSubmit(handleSubmit)}>
            <FormField
              control={form.control}
              name="to"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Recipient</FormLabel>
                  <div className="recipient-row">
                    <FormControl>
                      <Input type="email" autoComplete="off" placeholder="name@example.com" {...field} />
                    </FormControl>
                    <Popover open={recipientOpen} onOpenChange={setRecipientOpen}>
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          className="recipient-picker-trigger"
                          disabled={usersLoading || recipientOptions.length === 0}
                          aria-label="Choose a user recipient"
                        >
                          <Mail size={16} />
                          {usersLoading ? 'Loading users' : 'Choose user'}
                          <ChevronsUpDown size={14} />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent aria-label="Choose email recipients" align="end" className="recipient-picker-content">
                        <Command label="Find a user">
                          <CommandInput placeholder="Search users..." />
                          <CommandList>
                            <CommandEmpty>No matching users.</CommandEmpty>
                            <CommandGroup>
                              {recipientOptions.map((user) => (
                                <CommandItem
                                  key={user.id}
                                  value={`${user.email} ${user.fullName ?? ''} ${user.roles.join(' ')}`}
                                  data-checked={selectedEmail === user.email}
                                  onSelect={() => {
                                    form.setValue('to', user.email, {
                                      shouldDirty: true,
                                      shouldValidate: true,
                                    })
                                    setRecipientOpen(false)
                                  }}
                                >
                                  <div className="recipient-option">
                                    <strong>{user.fullName || 'Not set'}</strong>
                                    <span>{user.email}</span>
                                  </div>
                                  {selectedEmail === user.email && <Check size={16} />}
                                </CommandItem>
                              ))}
                            </CommandGroup>
                          </CommandList>
                        </Command>
                      </PopoverContent>
                    </Popover>
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="subject"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Subject</FormLabel>
                  <FormControl>
                    <Input placeholder="DineFlow email test" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="message"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Message</FormLabel>
                  <FormControl>
                    <Textarea rows={3} placeholder="Your DineFlow email configuration is working." {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="person-buttons">
              <Button type="submit" disabled={form.formState.isSubmitting || !canSendEmail}>
                <Send size={18} />
                {form.formState.isSubmitting ? 'Sending email' : 'Send test email'}
              </Button>
            </div>
          </form>
        </Form>
      </section>
      <aside className="people-letter" aria-label="Email preview">
        <header><Mail />Email preview</header>
        <div>
          <span>To</span>
          <strong>{selectedEmail || 'Choose a recipient'}</strong>
        </div>
        <h3>{subject || 'No subject'}</h3>
        <p>{message}</p>
      </aside>
    </div>
  )
}
