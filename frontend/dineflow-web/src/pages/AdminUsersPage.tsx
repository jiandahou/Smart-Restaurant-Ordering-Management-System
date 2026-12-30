import { useMemo } from 'react'
import { Mail, RefreshCw, UserPlus, UsersRound } from 'lucide-react'
import { getRestaurants, getRestaurantUserPage, getRestaurantUsers } from '@/api/auth'
import { useAuth } from '@/auth/AuthContext'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CreateUserCard, CreateUserDialog } from '@/components/admin/CreateUserCard'
import { EmailTestCard } from '@/components/admin/EmailTestCard'
import { RestaurantCombobox } from '@/components/admin/RestaurantCombobox'
import { creatableRoles, managedRoles, roleRank, userRoleLabels } from '@/components/admin/userRoles'
import { PeopleRoster } from '@/components/admin/directory/PeopleRoster'
import { option, useDirectoryParams, useDirectoryRequest, usePageBounds } from '@/components/admin/directory/useDirectory'
import {
  DirectoryChips, DirectoryError, DirectoryFilters, DirectoryPager, DirectorySearch,
  DirectorySort, FilterSelect, RefreshDirectory,
} from '@/components/admin/directory/DirectoryControls'
import teamBadge from '@/assets/team-badge.svg'
import '@/styles/people.css'
import '@/styles/people-forms.css'

const views = ['users', 'create', 'email'] as const
const roles = ['all', 'PlatformOwner', ...managedRoles] as const
const groups = ['staff', 'customers', 'all'] as const
const groupNames = { staff: 'Staff', customers: 'Customers', all: 'All' }
const scopes = ['all', 'restaurant', 'platform'] as const
const scopeNames = { all: 'All scopes', platform: 'Platform scope', restaurant: 'Restaurant scope' }
const statuses = ['all', 'active', 'disabled', 'locked', 'unverified', 'mfa'] as const
const statusNames = { all: 'All statuses', active: 'Active', disabled: 'Disabled', locked: 'Locked', unverified: 'Unverified', mfa: 'MFA enabled' }
const sorts = ['name', 'email', 'restaurant', 'roles', 'created'] as const
const sortNames = { name: 'Name', email: 'Email', restaurant: 'Restaurant', roles: 'Role', created: 'Created' }
const sortFields = { name: 'fullName', email: 'email', restaurant: 'restaurant', roles: 'role', created: 'createdAt' }

export function AdminUsersPage() {
  const { user } = useAuth()
  const dir = useDirectoryParams(false)
  const { params, query, page, pageSize, direction, filter } = dir
  const section = option(params.get('section'), views, 'users')
  const directory = section === 'users'
  const sort = option(params.get('sort'), sorts, 'email')
  const role = option(params.get('role'), roles, 'all')
  const restaurant = params.get('restaurant') || 'all'
  const scope = restaurant === 'all' ? option(params.get('scope'), scopes, 'all') : 'restaurant'
  const status = option(params.get('status'), statuses, 'all')
  const audience = option(params.get('audience'), groups, role === 'Customer' ? 'customers' : 'staff')
  const platform = user?.roles.includes('PlatformOwner') ?? false
  const rank = Math.max(0, ...(user?.roles.map((v) => roleRank[v as keyof typeof roleRank] ?? 0) ?? []))
  const availableRoles = useMemo(() => creatableRoles.filter((key) => roleRank[key] < rank), [rank])
  const editableRoles = managedRoles.filter((key) => roleRank[key] < rank)
  const read = useMemo(() => !directory ? null : () => getRestaurantUserPage({
    page, pageSize, search: query || undefined, sortBy: sortFields[sort], sortDirection: direction,
    role: role === 'all' ? undefined : role, restaurantId: restaurant === 'all' ? undefined : restaurant,
    scope, audience, status,
  }), [directory, page, pageSize, query, sort, direction, role, restaurant, scope, audience, status])
  const list = useDirectoryRequest(read)
  const options = useDirectoryRequest(section === 'email' ? null : getRestaurants)
  // Fetching the entire address book is only necessary when composing an email.
  const recipients = useDirectoryRequest(section === 'email' && platform ? getRestaurantUsers : null)
  const { data } = list
  const restaurants = options.data ?? []
  usePageBounds(dir, data?.totalPages)

  function venueLabel(id: string | null) {
    if (!id) return 'Platform scope'
    if (options.loading) return 'Loading restaurant…'
    return restaurants.find((venue) => venue.id === id)?.name ?? 'Unknown restaurant (' + id.slice(0, 8) + '…)'
  }
  const chips = [
    role !== 'all' && { label: userRoleLabels[role], remove: () => filter({ role: null }) },
    restaurant !== 'all' && { label: venueLabel(restaurant), remove: () => filter({ restaurant: null, scope: null }) },
    scope !== 'all' && restaurant === 'all' && { label: scopeNames[scope], remove: () => filter({ scope: null }) },
    status !== 'all' && { label: statusNames[status], remove: () => filter({ status: null }) },
  ]
  const reset = () => filter({ q: null, role: null, restaurant: null, scope: null, status: null })
  function changeGroup(group: typeof groups[number]) {
    const incompatible = role !== 'all' && group !== 'all' && (group === 'customers') !== (role === 'Customer')
    filter({ audience: group === 'staff' ? null : group, ...(incompatible && { role: null }) })
  }
  function changeRole(key: string) {
    const group = key === 'Customer' ? 'customers' : 'staff'
    filter({ role: key === 'all' ? null : key, ...(key !== 'all' && audience !== 'all' && { audience: group }) })
  }

  async function refresh() {
    await list.load()
  }
  const createProps = {
    availableRoles, currentUserRank: rank, needsRestaurantId: platform,
    restaurantId: user?.restaurantId, restaurants, restaurantsLoading: options.loading,
    restaurantLoadError: options.error, onUserCreated: refresh,
  }

  return (
    <main className="content-grid dir-page people-page">
      <header className="workspace-heading">
        <h1><img src={teamBadge} alt="" />Users</h1>
        {directory && <div className="workspace-heading-actions">
          <CreateUserDialog {...createProps} />
          <RefreshDirectory busy={list.busy || options.busy} onClick={() => {
            void list.refresh('User directory')
            void options.load()
          }} />
        </div>}
      </header>
      <Tabs className="dir-tabs" value={section} activationMode="manual"
        onValueChange={(next) => dir.change({ section: next === 'users' ? null : next }, true)}>
        <div className="dir-navigation" data-directory-start tabIndex={-1}>
          <TabsList className="dir-views" variant="line" aria-label="User management sections">
            <TabsTrigger value="users"><UsersRound /><span>Users</span></TabsTrigger>
            <TabsTrigger value="create"><UserPlus /><span>Create</span></TabsTrigger>
            <TabsTrigger value="email"><Mail /><span>Email</span></TabsTrigger>
          </TabsList>
          {directory && <div className="dir-tools">
            <DirectorySearch label="Search users" placeholder="Name, email or role" value={dir.search} onChange={dir.setSearch} />
            <DirectorySort label="Sort users" choices={sortNames} value={sort} direction={direction}
              onChange={(sort, direction) => filter({ sort, direction })} />
            <DirectoryFilters subject="users" chips={chips} onReset={reset}>
              <FilterSelect label="Role" value={role} choices={{ all: 'All roles', ...userRoleLabels }} onChange={changeRole} />
              <FilterSelect label="Status" value={status} choices={statusNames} onChange={(v) => filter({ status: v === 'all' ? null : v })} />
              <FilterSelect label="Scope" value={scope} choices={scopeNames}
                onChange={(v) => filter({ scope: v === 'all' ? null : v, restaurant: v === 'restaurant' ? restaurant : null })} />
              <div className="dir-field">
                <span>Restaurant</span>
                <RestaurantCombobox compact aria-label="Filter by restaurant" value={restaurant} loading={options.loading}
                  restaurants={restaurants} allOption="All restaurants" onValueChange={(v) =>
                    filter({ restaurant: v === 'all' ? null : v, scope: v === 'all' ? null : 'restaurant' })} />
              </div>
            </DirectoryFilters>
          </div>}
        </div>
        <DirectoryError error={options.error} onRetry={() => void options.load()} busy={options.busy}>Restaurant options unavailable.</DirectoryError>
        <TabsContent value="users" className="dir-content">
          <div className="dir-bar">
            <div className="people-groups" role="group" aria-label="Account type">
              {groups.map((group) => <button key={group} aria-pressed={group === audience}
                onClick={() => changeGroup(group)}>{groupNames[group]}</button>)}
            </div>
            <span className="people-count" role="status">{data && !dir.typing && (data.totalItems + (data.totalItems === 1 ? ' account' : ' accounts'))}</span>
          </div>
          <DirectoryChips chips={chips} onReset={reset} />
          <DirectoryError error={list.error} onRetry={() => void list.load()} busy={list.busy}>
            {data && 'Showing the last available results.'}
          </DirectoryError>
          {list.loading && <div className="dir-pending" role="status"><RefreshCw className="spinner" />Loading users…</div>}
          {data && (data.items.length ? (
            <PeopleRoster users={data.items} roles={editableRoles} rank={rank} currentId={user?.id} platform={platform}
              restaurants={restaurants} venueLabel={venueLabel} disabled={list.readOnly || dir.typing} refresh={refresh} />
          ) : (
            <div className="dir-empty">
              <img src={teamBadge} alt="" />
              {chips.some(Boolean) || query
                ? <><h2>No matching users</h2><Button variant="outline" onClick={reset}>Clear filters</Button></>
                : <h2>No {audience === 'all' ? '' : audience === 'staff' ? 'staff ' : 'customer '}accounts yet</h2>}
            </div>
          ))}
          {data && <DirectoryPager params={dir} total={data.totalItems} pages={data.totalPages} subject="Users" disabled={list.busy || dir.typing} />}
        </TabsContent>
        <TabsContent value="create" className="dir-content">
          <CreateUserCard {...createProps} />
        </TabsContent>
        <TabsContent value="email" className="dir-content">
          <DirectoryError error={recipients.error} busy={recipients.busy} onRetry={() => void recipients.load()}>
            You can still enter an email address manually.
          </DirectoryError>
          <EmailTestCard users={recipients.data ?? []} canSendEmail={platform} usersLoading={recipients.busy} />
        </TabsContent>
      </Tabs>
    </main>
  )
}
