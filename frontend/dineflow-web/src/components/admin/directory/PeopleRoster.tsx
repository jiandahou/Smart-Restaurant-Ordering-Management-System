import { useState } from 'react'
import type { ManagedUserRole, Restaurant, UserListItem } from '@/api/auth'
import { UserRowActions } from '../UserRowActions'
import { canManageUser } from '../userRoles'
import { AccountState, PersonIdentity, RoleTag } from './PersonIdentity'
import { BulkAccounts } from './BulkAccounts'

function getUserLocale() {
  return document.documentElement.lang || 'en'
}

function formatUserDate(value: string | null | undefined, includeTime = false) {
  if (!value) {
    return 'Never'
  }

  return new Intl.DateTimeFormat(getUserLocale(), {
    dateStyle: 'medium',
    ...(includeTime ? { timeStyle: 'short' as const } : {}),
  }).format(new Date(value))
}

type Props = {
  users: UserListItem[]
  platform: boolean
  currentId?: string
  rank: number
  disabled: boolean
  restaurants: Restaurant[]
  venueLabel: (id: string | null) => string
  roles: ManagedUserRole[]
  refresh: () => Promise<void>
}

export function PeopleRoster({ users, currentId, rank, platform, restaurants, venueLabel, roles, disabled, refresh }: Props) {
  const [ids, setIds] = useState<string[]>([])
  const manageable = users.filter((user) => canManageUser(user, currentId, rank))
  const selected = manageable.filter((user) => ids.includes(user.id))
  const all = selected.length > 0 && selected.length === manageable.length
  const some = selected.length > 0 && !all

  return (
    <section className="people-roster" aria-label="User directory">
      <div className="people-head" data-selecting={!!selected.length}>
        <label className="person-check">
          <input type="checkbox" aria-label="Select all manageable users on this page" checked={all}
            ref={(input) => { if (input) input.indeterminate = some }}
            disabled={disabled || !manageable.length}
            onChange={() => setIds(all ? [] : manageable.map((user) => user.id))} />
        </label>
        {selected.length ? (
          <BulkAccounts platform={platform} selected={selected} roles={roles} restaurants={restaurants} disabled={disabled}
            onSelection={setIds} onRefresh={refresh} />
        ) : <>
          <span className="people-select-label">Select page</span>
          <span>Account</span><span>Role &amp; restaurant</span><span>Sign-in</span><span>Last login</span><span>Actions</span>
        </>}
      </div>
      {users.map((user) => {
        const self = user.id === currentId
        const allowed = canManageUser(user, currentId, rank)
        const checked = allowed && ids.includes(user.id)
        return (
          <article key={user.id} className="people-row" aria-label={user.fullName || user.email || user.id} data-selected={checked}>
            <label className="person-check" title={allowed ? undefined : 'You cannot manage this account'}>
              <input type="checkbox" aria-label={'Select ' + (user.email || user.id)} disabled={disabled || !allowed} checked={checked}
                onChange={(event) => setIds(event.target.checked ? [...ids, user.id] : ids.filter((id) => id !== user.id))} />
            </label>
            <PersonIdentity person={user} self={self} />
            <div className="person-access">
              <div>{user.roles.map((role) => <RoleTag key={role} role={role} />)}</div>
              <span>{venueLabel(user.restaurantId)}</span>
            </div>
            <AccountState person={user} />
            <div className="person-dates">
              <span><span>Last login </span>{formatUserDate(user.lastLoginAt, true)}</span>
              <small>Created {formatUserDate(user.createdAt)}</small>
            </div>
            <div className="person-actions">
              <UserRowActions user={user} currentUserId={currentId} currentUserRank={rank} disabled={disabled}
                isPlatformOwner={platform} availableRoles={roles} restaurants={restaurants} onUsersChanged={refresh} />
            </div>
          </article>
        )
      })}
    </section>
  )
}
