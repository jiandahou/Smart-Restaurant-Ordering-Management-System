import { Ban, BriefcaseBusiness, ChefHat, CircleCheck, Crown, LockKeyhole, MailQuestion, ShieldCheck, Store, UserRound } from 'lucide-react'
import type { UserListItem } from '@/api/auth'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { userRoleLabels } from '../userRoles'

const roleIcons = { PlatformOwner: Crown, RestaurantOwner: Store, Admin: BriefcaseBusiness, Staff: ChefHat, Customer: UserRound }

type Identity = Pick<UserListItem, 'fullName' | 'email' | 'avatarUrl'>

export function PersonIdentity({ person, self }: { person: Identity; self?: boolean }) {
  const name = person.fullName?.trim() || person.email?.split('@')[0] || 'No name'
  const parts = name.split(/\s+/)
  const initials = (parts.length > 1
    ? Array.from(parts[0])[0] + Array.from(parts[parts.length - 1])[0]
    : Array.from(name).slice(0, 2).join('')).toUpperCase()
  return (
    <div className="person-id">
      <Avatar aria-hidden="true" data-hue={name.charCodeAt(0) % 6}>
        {person.avatarUrl && <AvatarImage src={person.avatarUrl} alt="" />}
        <AvatarFallback>{initials}</AvatarFallback>
      </Avatar>
      <div>
        <strong>{name}{self && <small>You</small>}</strong>
        <span>{person.email || 'No email address'}</span>
      </div>
    </div>
  )
}

export function RoleTag({ role }: { role: string }) {
  const key = role as keyof typeof roleIcons
  const Icon = Object.hasOwn(roleIcons, key) ? roleIcons[key] : UserRound
  return <span className="person-role" data-role={role}><Icon aria-hidden="true" />{Object.hasOwn(userRoleLabels, key) ? userRoleLabels[key] : role}</span>
}

export function AccountState({ person }: { person: UserListItem }) {
  const { isDisabled, isLockedOut, accessFailedCount, emailConfirmed, twoFactorEnabled } = person
  return (
    <div className="person-state">
      {isDisabled
        ? <strong data-state="disabled" title="Sign-in disabled by an administrator"><Ban />Disabled</strong>
        : isLockedOut
          ? <strong data-state="locked" title={'Locked after ' + accessFailedCount + ' failed sign-ins'}><LockKeyhole />Locked</strong>
          : <strong data-state="active"><CircleCheck />Active</strong>}
      {(!emailConfirmed || twoFactorEnabled) && (
        <div>
          {!emailConfirmed && <span title="Email address not confirmed"><MailQuestion />Unverified</span>}
          {twoFactorEnabled && <span title="Two-factor authentication enabled"><ShieldCheck />MFA</span>}
        </div>
      )}
    </div>
  )
}
