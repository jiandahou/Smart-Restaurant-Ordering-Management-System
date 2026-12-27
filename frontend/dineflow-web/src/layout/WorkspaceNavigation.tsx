import {
  BarChart3, ChefHat, ChevronDown, ClipboardList, CreditCard, LayoutDashboard, Menu,
  MonitorSmartphone, PanelLeftClose, PanelLeftOpen, ShieldCheck, Store, UsersRound,
  Utensils, Wallet, X, type LucideIcon,
} from 'lucide-react'
import { useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { adminRoles } from '../auth/postLoginDestination'
import { BrandLogo } from '../components/BrandLogo'
import { Button } from '../components/ui/button'
import {
  Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerHeader,
  DrawerTitle, DrawerTrigger,
} from '../components/ui/drawer'

type Destination = {
  to: string
  label: string
  icon: LucideIcon
  access?: 'manage' | 'platform'
  shortcuts?: [name: string, suffix: string, staffName?: string][]
}

const groups: { label: string; links: Destination[] }[] = [
  {
    label: 'Workspace',
    links: [
      { to: '/admin', label: 'Dashboard', icon: LayoutDashboard, shortcuts: [
        ['Overview', '#dashboard-summary'], ['Menu links', '#dashboard-access', 'Service hours'], ['Recent orders', '#dashboard-orders'],
      ] },
      { to: '/admin/orders', label: 'Orders', icon: ClipboardList },
      { to: '/admin/menu', label: 'Menu', icon: Utensils, access: 'manage', shortcuts: [
        ['Categories', '#menu-categories'], ['Items & options', '#menu-items'],
      ] },
      { to: '/admin/payments', label: 'Payments', icon: CreditCard, access: 'manage', shortcuts: [
        ['Orders', '?view=orders'], ['Refund requests', '?view=requests'], ['Refund history', '?view=history'],
      ] },
      { to: '/admin/reports', label: 'Reports', icon: BarChart3, access: 'manage', shortcuts: [
        ['Activity', ''], ['Audit', '?section=audit'], ['Orders', '?section=orders'], ['Payments', '?section=payments'],
      ] },
    ],
  },
  {
    label: 'Service',
    links: [
      { to: '/staff/orders', label: 'Staff orders', icon: ChefHat },
      { to: '/staff/front-counter', label: 'Front counter', icon: MonitorSmartphone },
    ],
  },
  {
    label: 'Management',
    links: [
      { to: '/admin/restaurants', label: 'Restaurants', icon: Store, access: 'manage', shortcuts: [
        ['Directory', '?section=restaurants'], ['Tables', '?section=tables'], ['Hours', '?section=hours'], ['Calendar', '?section=calendar'],
      ] },
      { to: '/admin/users', label: 'Users', icon: UsersRound, access: 'manage', shortcuts: [
        ['User directory', ''], ['Create user', '?section=create'], ['Email', '?section=email'],
      ] },
      { to: '/admin/billing', label: 'Billing', icon: Wallet, access: 'manage' },
      { to: '/admin/privacy-requests', label: 'Privacy requests', icon: ShieldCheck, access: 'platform' },
    ],
  },
]

function NavigationLinks({ onFollow }: { onFollow?: () => void }) {
  const { hasAnyRole } = useAuth()
  const { pathname } = useLocation()
  const [expanded, setExpanded] = useState<string | null>(null)
  const canManage = hasAnyRole(adminRoles)
  const platformOwner = hasAnyRole(['PlatformOwner'])

  return (
    <nav className="workspace-nav" aria-label="Workspace">
      {groups.map(({ label, links }) => {
        const visibleLinks = links.filter(({ access }) =>
          !access || (access === 'platform' ? platformOwner : canManage),
        )
        if (visibleLinks.length === 0) return null

        return (
          <div className="workspace-group" key={label}>
            <p>{label}</p>
            {visibleLinks.map(({ to, label, icon: Icon, shortcuts }) => {
              // These two screens initialise filters from the URL. Once mounted their own
              // tab bar controls the filters, so don't link to a second initial state.
              const showShortcuts = onFollow && shortcuts && (
                pathname !== to || (to !== '/admin/payments' && to !== '/admin/reports')
              )
              return (
                <div className="workspace-row" key={to}>
                  <NavLink to={to} end title={label} aria-label={label} onClick={onFollow}>
                    <Icon size={19} />
                    <span>{label}</span>
                  </NavLink>
                  {showShortcuts && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-expanded={expanded === to}
                      aria-label={`${expanded === to ? 'Collapse' : 'Expand'} ${label} navigation`}
                      onClick={() => setExpanded(expanded === to ? null : to)}
                    >
                      <ChevronDown />
                    </Button>
                  )}
                  {showShortcuts && expanded === to && (
                    <div className="workspace-shortcuts">
                      {shortcuts.map(([name, suffix, staffName]) => (
                        <Link to={to + suffix} key={suffix} onClick={onFollow}>{!canManage && staffName ? staffName : name}</Link>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )
      })}
    </nav>
  )
}

export function WorkspaceSidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const label = collapsed ? 'Expand navigation' : 'Collapse navigation'
  return (
    <aside className="workspace-sidebar" aria-label="Restaurant workspace">
      <Link to="/admin" className="workspace-logo" aria-label="DineFlow dashboard">
        <BrandLogo markOnly={collapsed} />
      </Link>
      <NavigationLinks />
      <Button className="workspace-collapse" variant="ghost" aria-label={label} title={label} onClick={onToggle}>
        {collapsed ? <PanelLeftOpen /> : <><PanelLeftClose /> Collapse sidebar</>}
      </Button>
    </aside>
  )
}

export function WorkspaceDrawer() {
  const [open, setOpen] = useState(false)
  return (
    <Drawer direction="left" open={open} onOpenChange={setOpen}>
      <DrawerTrigger asChild>
        <Button type="button" className="workspace-trigger" variant="ghost" size="icon" aria-label="Open admin navigation">
          <Menu />
        </Button>
      </DrawerTrigger>
      <DrawerContent className="workspace-drawer">
        <DrawerHeader className="flex-row items-center justify-between">
          <BrandLogo />
          <DrawerTitle className="sr-only">Workspace</DrawerTitle>
          <DrawerDescription className="sr-only">Restaurant and service navigation</DrawerDescription>
          <DrawerClose asChild>
            <Button type="button" variant="ghost" size="icon" aria-label="Close admin navigation"><X /></Button>
          </DrawerClose>
        </DrawerHeader>
        <NavigationLinks onFollow={() => setOpen(false)} />
      </DrawerContent>
    </Drawer>
  )
}
