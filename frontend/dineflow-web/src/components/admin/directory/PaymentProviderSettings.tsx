import { useEffect, useState, type ReactNode } from 'react'
import { CheckCircle2, ExternalLink, Loader2, RefreshCw, Store } from 'lucide-react'
import { toast } from 'sonner'
import {
  createSquareConnectLink, disconnectSquare, getSquareLocations, selectPaymentProvider,
  type OnlinePaymentProvider, type RestaurantPaymentSettings, type SquareLocation,
} from '@/api/auth'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

type Props = {
  settings: RestaurantPaymentSettings
  setupProvider?: OnlinePaymentProvider
  onSetupChange: (provider: OnlinePaymentProvider) => void
  disabled: boolean
  canChoose: boolean
  runAction: (name: string, work: () => Promise<void>) => Promise<void>
  onUpdate: (settings: RestaurantPaymentSettings) => Promise<void>
  children: ReactNode
}

export function PaymentProviderSettings({ settings, setupProvider, onSetupChange, disabled, canChoose, runAction, onUpdate, children }: Props) {
  const current = settings.onlinePaymentProvider ?? 'Stripe'
  const view = setupProvider ?? current
  const [locations, setLocations] = useState<SquareLocation[] | null>(null)
  const [selection, setSelection] = useState(settings.squareLocationId ?? '')
  const [lookupError, setLookupError] = useState('')
  const [retry, setRetry] = useState(0)
  const restaurantId = settings.restaurantId
  const connected = settings.squareConnected

  useEffect(() => {
    if (!canChoose || view !== 'Square' || !connected) return
    let active = true
    void getSquareLocations(restaurantId).then((items) => {
      if (!active) return
      setLocations(items)
      setLookupError('')
      setSelection(previous => items.some(item => item.id === previous)
        ? previous : items.length === 1 ? items[0].id : '')
    }).catch((error: unknown) => {
      if (active) setLookupError(error instanceof Error ? error.message : 'Could not load Square locations.')
    })
    return () => { active = false }
  }, [restaurantId, connected, view, retry, canChoose])

  function act(name: string, work: () => Promise<void>) {
    void runAction(name, async () => {
      try {
        await work()
      } catch (error) {
        toast.error('Could not update payments', {
          description: error instanceof Error ? error.message : 'Please try again.',
        })
      }
    })
  }

  function switchProvider(provider: OnlinePaymentProvider) {
    act('provider', async () => {
      const next = await selectPaymentProvider(restaurantId, provider, provider === 'Square' ? selection : undefined)
      await onUpdate(next)
      toast.success(`New online payments will use ${provider}`)
    })
  }

  const sameLocation = current === 'Square' && settings.squareChargesEnabled && settings.squareLocationId === selection
  return (
    <Tabs className="gap-3" value={view} onValueChange={value => onSetupChange(value as OnlinePaymentProvider)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-sm font-semibold">Online payments</strong>
        <Badge variant={settings.onlinePaymentsEnabled ? 'secondary' : 'outline'}>
          {settings.onlinePaymentsEnabled && <CheckCircle2 />}
          {current} {settings.onlinePaymentsEnabled ? 'active' : 'setup required'}
        </Badge>
      </div>
      <TabsList className="grid h-11 w-full grid-cols-2" aria-label="Online payment provider">
        <TabsTrigger value="Stripe" disabled={disabled}>Stripe</TabsTrigger>
        <TabsTrigger value="Square" disabled={disabled}>Square</TabsTrigger>
      </TabsList>
      <TabsContent value="Stripe" className="grid gap-3">
        {children}
        {canChoose && current !== 'Stripe' && (
          <Button disabled={disabled || !settings.stripeChargesEnabled || !settings.stripeAccountId}
            onClick={() => switchProvider('Stripe')}>Use Stripe for new payments</Button>
        )}
      </TabsContent>
      <TabsContent value="Square">
        <section className="restaurant-payment-section">
          <div className="restaurant-payment-section-heading">
            <div>
              <strong>Square</strong>
              <span>{!settings.squareSupported
                ? 'Square is available for Australian restaurants charging AUD.'
                : !settings.squareConfigured
                  ? 'The platform needs to enable Square before you can connect your account.'
                  : connected
                    ? 'Choose the location that should receive your online payments.'
                    : 'Connect your Square account, then select a location to start accepting payments.'}</span>
            </div>
            {settings.squareConfigured && <Badge variant="outline">
              {settings.squareEnvironment === 'Sandbox' ? 'Sandbox · ' : ''}{connected ? 'Connected' : 'Not connected'}
            </Badge>}
          </div>
          {canChoose && settings.squareConfigured && settings.squareSupported && settings.squareEnvironment === 'Sandbox' && (
            <p className="text-sm leading-relaxed text-muted-foreground">
              In the{' '}
              <a className="font-medium text-primary underline underline-offset-4" href="https://developer.squareup.com/apps"
                target="_blank" rel="noopener noreferrer">Square Developer Console<ExternalLink className="ml-1 inline size-3" aria-hidden /></a>,
              choose <strong>Sandbox test accounts</strong> and open <strong>Square Dashboard</strong> for your test seller.
              Keep it open in another tab of this browser while you connect.
              If Square shows a blank page, come back here and start again with the dashboard open.
            </p>
          )}
          {connected && canChoose && <>
            <div className="grid min-w-0 gap-2">
              <label htmlFor="square-location" className="text-sm font-medium">Square location</label>
              <div className="flex min-w-0 gap-2">
                <Select value={selection} onValueChange={setSelection} disabled={disabled || !locations?.length || !!lookupError}>
                  <SelectTrigger id="square-location" className="w-full bg-background">
                    <SelectValue placeholder={locations ? 'Choose a location' : 'Loading locations…'} />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {locations?.map(location =>
                      <SelectItem key={location.id} value={location.id}><Store />{location.name} · {location.id}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Button variant="outline" size="icon" aria-label="Refresh Square locations" disabled={disabled}
                  onClick={() => { setLocations(null); setLookupError(''); setRetry(value => value + 1) }}>
                  {!locations && !lookupError ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                </Button>
              </div>
              {lookupError && <p role="alert" className="text-sm text-destructive">{lookupError}</p>}
              {locations?.length === 0 && <p className="text-sm text-muted-foreground">
                No active AUD locations can take card payments. Review your Square locations and refresh.
              </p>}
              {current === 'Square' && settings.squareLocationName &&
                <span className="text-xs text-muted-foreground">Current location · {settings.squareLocationName}</span>}
            </div>
            <Button disabled={disabled || !settings.squareSupported || !!lookupError || !selection || !locations?.some(item => item.id === selection) || sameLocation}
              onClick={() => switchProvider('Square')}>
              {sameLocation ? 'Using this location' : current === 'Square' ? 'Update Square location' : 'Use Square for new payments'}
            </Button>
          </>}
          {canChoose && settings.squareConfigured && (settings.squareSupported || connected) && (
            <div className="restaurant-payment-actions">
              <Button variant={connected ? 'outline' : 'default'} disabled={disabled || !settings.squareSupported} onClick={() => act('square-connect', async () => {
                const { url } = await createSquareConnectLink(restaurantId)
                if (!url) throw new Error('Square did not return a connection link. Please try again.')
                window.location.assign(url)
              })}>
                <ExternalLink />{connected ? 'Reconnect Square' : 'Connect Square'}
              </Button>
              {connected && (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="ghost" className="ml-auto text-muted-foreground hover:bg-destructive/10 hover:text-destructive" disabled={disabled}>Disconnect</Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Disconnect Square?</AlertDialogTitle>
                      <AlertDialogDescription>
                        To sync or refund earlier Square payments you will need to reconnect the same seller.
                        {current === 'Square'
                          ? ' This pauses online payments until you connect and select an available provider.'
                          : ' Your Stripe settings will stay the same.'}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Keep connected</AlertDialogCancel>
                      <AlertDialogAction variant="destructive" onClick={() => act('square-disconnect', async () => {
                        await onUpdate(await disconnectSquare(restaurantId))
                        toast.success('Square disconnected')
                      })}>Disconnect Square</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
            </div>
          )}
        </section>
      </TabsContent>
      <p className="text-xs leading-5 text-muted-foreground">
        {canChoose
          ? 'Switching affects new payments only. Open checkouts and refunds stay with the original provider.'
          : 'Only a restaurant or platform owner can change the payment provider.'}
      </p>
    </Tabs>
  )
}
