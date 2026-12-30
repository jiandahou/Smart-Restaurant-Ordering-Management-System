import { useCallback, useEffect, useState } from 'react'
import { CircleCheck, ExternalLink, Info, RefreshCw, TestTube2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { createRestaurantPlatformFeeCheckout, createRestaurantStripeConnectLink, getPaymentEnvironment, getRestaurantPaymentSettings, refreshRestaurantStripeStatus, runRestaurantStripeDiagnostics, updateRestaurantPlatformFees, type OnlinePaymentProvider, type Restaurant, type StripeConnectDiagnostic, type RestaurantPaymentSettings } from '@/api/auth'
import { buildFeePreview } from '@/lib/platformFee'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { DirectoryError } from './DirectoryControls'
import { formatDate } from './directoryDate'
import { PaymentProviderSettings } from './PaymentProviderSettings'

export function RestaurantPaymentsDialog({
  restaurant,
  setupProvider,
  onSetupChange,
  canChooseProvider,
  isPlatformOwner,
  onUpdated,
  open,
  onOpenChange,
}: {
  restaurant: Restaurant
  setupProvider?: OnlinePaymentProvider
  onSetupChange: (provider: OnlinePaymentProvider) => void
  canChooseProvider?: boolean
  isPlatformOwner: boolean
  onUpdated: () => Promise<void> | void
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [settings, setSettings] = useState<RestaurantPaymentSettings | null>(null)
  const [orderFeePercent, setOrderFeePercent] = useState('0')
  const [setupFeeAmount, setSetupFeeAmount] = useState('0')
  const [loading, setLoading] = useState(true)
  const [workingAction, setWorkingAction] = useState<string | null>(null)
  const [stripeMode, setStripeMode] = useState<'Live' | 'Test' | 'Unconfigured'>('Unconfigured')
  const [diagnostic, setDiagnostic] = useState<StripeConnectDiagnostic | null>(null)

  const applySettings = useCallback((nextSettings: RestaurantPaymentSettings) => {
    setSettings(nextSettings)
    setOrderFeePercent(String(nextSettings.orderPlatformFeePercent))
    setSetupFeeAmount((nextSettings.oneTimePlatformFeeCents / 100).toFixed(2))
  }, [])

  const loadSettings = useCallback(async (showSuccess = false) => {
    setLoading(true)
    try {
      const [nextSettings, environment] = await Promise.all([
        getRestaurantPaymentSettings(restaurant.id),
        getPaymentEnvironment().catch(() => null),
      ])
      applySettings(nextSettings)
      if (environment) setStripeMode(environment.mode)
      if (showSuccess) toast.success('Payment settings refreshed')
    } catch (loadError) {
      toast.error('Could not load payment settings', {
        description: loadError instanceof Error ? loadError.message : 'The request failed.',
      })
    } finally {
      setLoading(false)
    }
  }, [applySettings, restaurant.id])

  useEffect(() => {
    if (!open) return
    const loadTimer = window.setTimeout(() => void loadSettings(), 0)
    return () => window.clearTimeout(loadTimer)
  }, [loadSettings, open])

  const runAction = async (action: string, callback: () => Promise<void>) => {
    if (workingAction || loading) return
    setWorkingAction(action)
    try {
      await callback()
    } finally {
      setWorkingAction(null)
    }
  }

  const handleConnect = () => runAction('connect', async () => {
    try {
      const response = await createRestaurantStripeConnectLink(restaurant.id)
      if (!response.url) throw new Error('Stripe did not return an onboarding link.')
      window.location.assign(response.url)
    } catch (connectError) {
      toast.error('Could not open Stripe onboarding', {
        description: connectError instanceof Error ? connectError.message : 'The request failed.',
      })
    }
  })

  const handleRefresh = () => runAction('refresh', async () => {
    try {
      applySettings(await refreshRestaurantStripeStatus(restaurant.id))
      await onUpdated()
      toast.success('Stripe status refreshed')
    } catch (refreshError) {
      toast.error('Could not refresh Stripe status', {
        description: refreshError instanceof Error ? refreshError.message : 'The request failed.',
      })
    }
  })

  const handleDiagnostics = () => runAction('diagnostics', async () => {
    try {
      const result = await runRestaurantStripeDiagnostics(restaurant.id)
      setDiagnostic(result)
      applySettings(result.settings)
      await onUpdated()
      const failedChecks = result.checks.filter((check) => check.status === 'Failed').length
      const warningChecks = result.checks.filter((check) => check.status === 'Warning').length
      if (failedChecks > 0) {
        toast.error('Stripe diagnostics found a blocking issue')
      } else if (warningChecks > 0) {
        toast.warning('Stripe diagnostics completed with warnings')
      } else {
        toast.success('Stripe diagnostics passed')
      }
    } catch (diagnosticError) {
      toast.error('Could not run Stripe diagnostics', {
        description: diagnosticError instanceof Error ? diagnosticError.message : 'The request failed.',
      })
    }
  })

  const orderFeePreview = buildFeePreview(Number(orderFeePercent), settings?.currency ?? 'AUD')

  const handleSaveFees = () => runAction('fees', async () => {
    const percentage = Number(orderFeePercent)
    const dollars = Number(setupFeeAmount)
    if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
      toast.error('Per-order fee must be between 0% and 100%.')
      return
    }
    if (!Number.isFinite(dollars) || dollars < 0) {
      toast.error('One-time fee cannot be negative.')
      return
    }
    if (dollars > 0 && dollars < 0.5) {
      toast.error('A non-zero one-time fee must be at least 0.50.')
      return
    }

    try {
      applySettings(await updateRestaurantPlatformFees(restaurant.id, {
        orderPlatformFeePercent: Math.round(percentage * 100) / 100,
        oneTimePlatformFeeCents: Math.round(dollars * 100),
      }))
      await onUpdated()
      toast.success('Platform fees saved')
    } catch (saveError) {
      toast.error('Could not save platform fees', {
        description: saveError instanceof Error ? saveError.message : 'The request failed.',
      })
    }
  })

  const handleSetupFeeCheckout = () => runAction('setup-fee', async () => {
    try {
      const response = await createRestaurantPlatformFeeCheckout(restaurant.id)
      if (!response.required || response.paid) {
        toast.success(response.message)
        await loadSettings()
        return
      }
      if (!response.checkoutUrl) throw new Error('Stripe did not return a checkout link.')
      window.location.assign(response.checkoutUrl)
    } catch (checkoutError) {
      toast.error('Could not open platform fee checkout', {
        description: checkoutError instanceof Error ? checkoutError.message : 'The request failed.',
      })
    }
  })

  const statusLabel = settings?.stripeConnectStatus ?? restaurant.stripeConnectStatus ?? 'NotConnected'
  const statusVariant = statusLabel === 'Ready'
    ? 'secondary' as const
    : statusLabel === 'Restricted'
      ? 'destructive' as const
      : 'outline' as const

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!workingAction) onOpenChange(next) }}>
      <DialogContent className="restaurant-payments-dialog venue-billing" showCloseButton={!workingAction}>
        <DialogHeader>
          <DialogTitle>{restaurant.name} payments</DialogTitle>
          <DialogDescription>
            Choose how this restaurant accepts online payments and review platform fees.
          </DialogDescription>
        </DialogHeader>

        {loading && !settings ? (
          <div className="restaurant-payment-loading" role="status">
            <RefreshCw className="spinner" size={18} />
            Loading payment settings...
          </div>
        ) : settings ? (
          <div className="restaurant-payment-stack">
            <PaymentProviderSettings settings={settings} setupProvider={setupProvider} onSetupChange={onSetupChange}
              canChoose={canChooseProvider ?? isPlatformOwner}
              disabled={loading || workingAction !== null} runAction={runAction} onUpdate={async next => {
                setSettings(next)
                await onUpdated()
              }}>
            <section className="restaurant-payment-section">
              <div className="restaurant-payment-section-heading">
                <div>
                  <strong>Stripe Connect</strong>
                  <span>Stripe payments settle in this restaurant’s connected account.</span>
                </div>
                <Badge variant={statusVariant}>{statusLabel.replace(/([a-z])([A-Z])/g, '$1 $2')}</Badge>
              </div>
              <div className="restaurant-payment-capabilities">
                <span data-ready={settings.stripeChargesEnabled}>Charges {settings.stripeChargesEnabled ? 'enabled' : 'pending'}</span>
                <span data-ready={settings.stripePayoutsEnabled}>Payouts {settings.stripePayoutsEnabled ? 'enabled' : 'pending'}</span>
                <span data-ready={settings.stripeDetailsSubmitted}>Details {settings.stripeDetailsSubmitted ? 'submitted' : 'incomplete'}</span>
              </div>
              {settings.stripeRestrictions.length > 0 ? (
                <div className="restaurant-stripe-restrictions" aria-live="polite">
                  <div className="restaurant-stripe-restrictions-heading">
                    <div>
                      <strong>
                        {settings.stripeRestrictions.some((restriction) => restriction.actionRequired)
                          ? 'Stripe needs attention'
                          : 'Stripe review in progress'}
                      </strong>
                      <span>
                        {settings.stripeCurrentDeadline
                          ? `Resolve required items by ${formatDate(settings.stripeCurrentDeadline)}.`
                          : 'These details come directly from the connected Stripe account.'}
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void handleConnect()}
                      disabled={loading || workingAction !== null}
                    >
                      <ExternalLink size={15} />
                      {settings.stripeRestrictions.some((restriction) => restriction.actionRequired)
                        ? 'Resolve in Stripe'
                        : 'View in Stripe'}
                    </Button>
                  </div>
                  <div className="restaurant-stripe-restriction-list">
                    {settings.stripeRestrictions.map((restriction, index) => (
                      <article
                        key={`${restriction.code}-${restriction.requirement ?? index}`}
                        data-severity={restriction.severity.toLowerCase()}
                      >
                        {restriction.severity === 'Error' ? (
                          <TriangleAlert size={17} />
                        ) : restriction.severity === 'Warning' ? (
                          <TriangleAlert size={17} />
                        ) : (
                          <Info size={17} />
                        )}
                        <div>
                          <strong>{restriction.title}</strong>
                          <span>{restriction.message}</span>
                        </div>
                        <Badge variant="outline">
                          {restriction.actionRequired ? 'Action required' : 'No action'}
                        </Badge>
                      </article>
                    ))}
                  </div>
                </div>
              ) : null}
              {diagnostic ? (
                <div className="restaurant-stripe-diagnostics" role="status">
                  <div className="restaurant-stripe-diagnostics-heading">
                    <div>
                      <TestTube2 size={17} />
                      <strong>Sandbox diagnostics</strong>
                    </div>
                    <span>{formatDate(diagnostic.checkedAt)}</span>
                  </div>
                  <div className="restaurant-stripe-diagnostic-list">
                    {diagnostic.checks.map((check) => (
                      <div key={check.code} data-status={check.status.toLowerCase()}>
                        {check.status === 'Passed' ? <CircleCheck size={17} /> : <TriangleAlert size={17} />}
                        <div>
                          <strong>{check.label}</strong>
                          <span>{check.message}</span>
                        </div>
                        <Badge variant="outline">{check.status}</Badge>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
              <div className="restaurant-payment-actions">
                <Button type="button" onClick={() => void handleConnect()} disabled={loading || workingAction !== null}>
                  <ExternalLink size={16} />
                  {settings.stripeAccountId
                    ? settings.stripeConnectStatus === 'Ready'
                      ? 'Manage in Stripe'
                      : 'Continue Stripe setup'
                    : 'Connect Stripe'}
                </Button>
                <Button type="button" variant="outline" onClick={() => void handleRefresh()} disabled={loading || workingAction !== null}>
                  <RefreshCw size={16} className={workingAction === 'refresh' ? 'spinner' : undefined} />
                  Refresh status
                </Button>
                {stripeMode === 'Test' && settings.stripeAccountId ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void handleDiagnostics()}
                    disabled={loading || workingAction !== null}
                  >
                    <TestTube2 size={16} className={workingAction === 'diagnostics' ? 'spinner' : undefined} />
                    Run diagnostics
                  </Button>
                ) : null}
              </div>
            </section>
            </PaymentProviderSettings>
            <section className="restaurant-payment-section">
              <div className="restaurant-payment-section-heading">
                <div>
                  <strong>Platform pricing</strong>
                  <span>Per-order fees apply to both providers. Setup fees are billed through Stripe.</span>
                </div>
                <Badge variant="outline">{settings.currency}</Badge>
              </div>
              <div className="restaurant-payment-fee-grid">
                <label>
                  <span>Per-order fee</span>
                  <div className="restaurant-payment-input">
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      inputMode="decimal"
                      value={orderFeePercent}
                      onChange={(event) => setOrderFeePercent(event.target.value)}
                      disabled={!isPlatformOwner || workingAction !== null}
                    />
                    <span>%</span>
                  </div>
                  <small>Default 0%. Collected automatically from each successful online order.</small>
                  {settings.squareSupported && (settings.onlinePaymentProvider === 'Square' || setupProvider === 'Square') && (
                    <small>Square AU caps per-order fees at 60% under A$8 and 90% at A$8 or more.</small>
                  )}
                  {/* A bare "0.1" reads as ten cents; showing the worked amounts removes the doubt. */}
                  {orderFeePreview && (
                    <small className="restaurant-fee-preview">{orderFeePreview}</small>
                  )}
                </label>
                <label>
                  <span>One-time activation fee</span>
                  <div className="restaurant-payment-input">
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      inputMode="decimal"
                      value={setupFeeAmount}
                      onChange={(event) => setSetupFeeAmount(event.target.value)}
                      disabled={!isPlatformOwner || settings.oneTimePlatformFeeStatus === 'Paid' || workingAction !== null}
                    />
                    <span>{settings.currency}</span>
                  </div>
                  <small>
                    Default {settings.currency} 0.00. Status: {settings.oneTimePlatformFeeStatus}.
                  </small>
                </label>
              </div>
              <div className="restaurant-payment-actions">
                {isPlatformOwner ? (
                  <Button type="button" onClick={() => void handleSaveFees()} disabled={loading || workingAction !== null}>
                    Save platform fees
                  </Button>
                ) : null}
                {settings.oneTimePlatformFeeCents > 0 && settings.oneTimePlatformFeeStatus !== 'Paid' ? (
                  <Button type="button" variant="outline" onClick={() => void handleSetupFeeCheckout()} disabled={loading || workingAction !== null}>
                    Pay one-time fee
                  </Button>
                ) : null}
              </div>
            </section>
          </div>
        ) : (
          <DirectoryError error="Payment settings could not be loaded." busy={loading} onRetry={() => void loadSettings()} />
        )}
      </DialogContent>
    </Dialog>
  )
}
