import {
  Activity, BellRing, ChevronDown, LogIn, LogOut, Printer, ShoppingBag, SlidersHorizontal,
  SquareTerminal, Store, UserPlus, UserRound, Volume2,
} from 'lucide-react'
import { useState } from 'react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { useAuth } from '../auth/AuthContext'
import { BrandLogo } from '../components/BrandLogo'
import { DemoIdentitySwitcher } from '../components/DemoIdentitySwitcher'
import { OperationalNotificationButton, type OperationalNotice } from '../components/OperationalNotificationCenter'
import { Avatar, AvatarFallback, AvatarImage } from '../components/ui/avatar'
import { Button } from '../components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover'
import { Switch } from '../components/ui/switch'
import { resolveApiUrl } from '../lib/apiOrigin'
import { useRestaurantPrinting } from '../printing/RestaurantPrintingContext'
import { WorkspaceDrawer } from './WorkspaceNavigation'

function ConnectionCheck() {
  const [status, setStatus] = useState<'idle' | 'checking' | 'ok' | 'fail'>('idle')
  const checkBackend = async () => {
    setStatus('checking')
    try {
      const response = await fetch(resolveApiUrl('/health'), { headers: { Accept: 'application/json' } })
      if (!response.ok) throw new Error()
      setStatus('ok')
      toast.success('Backend is healthy')
    } catch {
      setStatus('fail')
      toast.error('Backend health check failed')
    }
  }

  const labels = {
    idle: 'Check connection',
    checking: 'Checking connection…',
    ok: 'Connected · Check again',
    fail: 'Connection failed · Retry',
  }
  return (
    <button type="button" onClick={checkBackend} disabled={status === 'checking'} data-status={status}>
      <Activity /> {labels[status]}
    </button>
  )
}

function AccountMenu({ role }: { role: string }) {
  const { user, token, logout, hasAnyRole } = useAuth()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const name = user?.fullName?.trim() || user?.email || (token ? 'My account' : 'Guest')
  const words = name.split(/\s+/)
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2)).toUpperCase()
  const avatar = (
    <Avatar>
      {user?.avatarUrl && <AvatarImage src={user.avatarUrl} alt="" />}
      <AvatarFallback>{token ? initials : <UserRound size={18} />}</AvatarFallback>
    </Avatar>
  )

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" className="account-trigger" variant="ghost" aria-label="Open user menu">
          {avatar}
          <span className="account-trigger-name">{name}</span>
          <ChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="account-menu" aria-label="Your account">
        <div className="account-summary">
          {avatar}
          <div>
            <strong>{name}</strong>
            {user?.email && <span>{user.email}</span>}
            <span>{role}</span>
          </div>
        </div>
        <div className="account-palette">
          <span>Appearance</span>
          <strong><i aria-hidden="true" />Classic</strong>
        </div>
        <DemoIdentitySwitcher />
        <nav className="account-links" aria-label="Account">
          {hasAnyRole(['PlatformOwner']) && (
            <Link to="/admin#primary-restaurant" onClick={close}><Store /> Primary restaurant</Link>
          )}
          <NavLink to="/my-orders" onClick={close}><ShoppingBag /> My orders</NavLink>
          {token ? (
            <NavLink to="/me" onClick={close}><UserRound /> Profile</NavLink>
          ) : (
            <>
              <Link to="/login" onClick={close}><LogIn /> Sign in</Link>
              <Link to="/register" onClick={close}><UserPlus /> Register</Link>
            </>
          )}
          <ConnectionCheck />
          {import.meta.env.DEV && token && (
            <button type="button" onClick={() => window.location.assign('dineflow-dev://stripe-forward')}>
              <SquareTerminal /> Stripe forwarding (dev)
            </button>
          )}
          {token && (
            <button type="button" onClick={() => {
              close()
              logout()
              navigate('/login')
            }}>
              <LogOut /> Sign out
            </button>
          )}
        </nav>
      </PopoverContent>
    </Popover>
  )
}

function ServiceControls() {
  const printing = useRestaurantPrinting()
  const failedJobs =
    printing.printJobs.failedCount
    + printing.printJobs.deadLetterCount
    + (printing.printJobs.unknownNeedsManualCheckCount ?? 0)
  const stationName = printing.printRestaurants.find(({ id }) => id === printing.activeRestaurantId)?.name
  const autoAccept = (
    <label title={printing.activeRestaurantId
      ? `${stationName ? stationName + ' · ' : ''}Pay-at-counter orders are accepted immediately. Online orders are accepted after payment.`
      : 'Select a restaurant in printer settings to control automatic acceptance'}
    >
      <span>
        Auto accept
        {printing.isPlatformOwner && <small>{stationName || 'Set print restaurant'}</small>}
      </span>
      <Switch
        checked={printing.autoAcceptOrders}
        disabled={!printing.activeRestaurantId || printing.autoAcceptUpdating}
        aria-label={stationName ? `Automatically accept eligible new orders at ${stationName}` : 'Automatically accept eligible new orders'}
        onCheckedChange={(checked) => void printing.setAutoAcceptOrders(checked)}
      />
    </label>
  )

  return (
    <>
      <div className="service-accept">{autoAccept}</div>
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="icon" aria-label="Service settings" title="Service settings">
            <SlidersHorizontal />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="service-settings" aria-label="Service settings">
          <strong>Service settings</strong>
          <div className="service-accept-compact">{autoAccept}</div>
          <label>
            <Volume2 /> New order sound
            <Switch checked={printing.audioEnabled} onCheckedChange={() => void printing.toggleAudio()} />
          </label>
          <label>
            <BellRing /> Unaccepted order alert
            <Switch checked={printing.overdueAlertEnabled} onCheckedChange={() => void printing.toggleOverdueAlert()} />
          </label>
          {printing.isPlatformOwner && (
            <small>
              {stationName ? `Auto accept applies to ${stationName}. ` : ''}
              Choose the restaurant in Printer settings under Kitchen.
            </small>
          )}
        </PopoverContent>
      </Popover>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="relative"
        aria-label="Kitchen printer settings"
        title={`Kitchen printer · ${printing.settings.mode === 'qz-tray' ? 'QZ Tray' : printing.settings.mode === 'android-direct' ? 'Android Direct' : printing.settings.mode === 'star-cloudprnt' ? 'Star CloudPRNT' : printing.settings.mode === 'print-bridge' ? 'Print Bridge' : printing.settings.mode}`}
        onClick={() => printing.setSettingsOpen(true)}
      >
        <Printer />
        {failedJobs > 0 && <span className="operational-notification-dot" data-severity="error" />}
      </Button>
    </>
  )
}

export function WorkspaceHeader({ consoleAccess, notices }: { consoleAccess: boolean; notices: OperationalNotice[] }) {
  const { token, hasAnyRole } = useAuth()
  const { activeRestaurantOperations } = useRestaurantPrinting()
  const isPlatformOwner = hasAnyRole(['PlatformOwner'])
  const role = isPlatformOwner ? 'Platform owner'
    : hasAnyRole(['RestaurantOwner']) ? 'Restaurant owner'
    : hasAnyRole(['Admin']) ? 'Administrator'
    : hasAnyRole(['Staff']) ? 'Staff'
    : token ? 'Customer' : 'Orders on this device'

  return (
    <header className="workspace-header">
      <div className="workspace-topbar">
        {consoleAccess ? (
          <>
            <WorkspaceDrawer />
            <BrandLogo className="workspace-mobile-brand" />
            <div className="workspace-location">
              <Store size={18} />
              <span>{isPlatformOwner ? 'All restaurants' : activeRestaurantOperations?.name || 'Restaurant'}</span>
              <small>{role}</small>
            </div>
          </>
        ) : (
          <>
            <BrandLogo />
            <nav className="customer-nav" aria-label="Primary">
              <NavLink to="/my-orders"><ShoppingBag /> My orders</NavLink>
              {token && <NavLink to="/me"><UserRound /> Profile</NavLink>}
            </nav>
          </>
        )}
        <div className="workspace-actions">
          {consoleAccess && (
            <>
              <ServiceControls />
              <OperationalNotificationButton notices={notices} />
            </>
          )}
          <AccountMenu role={role} />
        </div>
      </div>
    </header>
  )
}
