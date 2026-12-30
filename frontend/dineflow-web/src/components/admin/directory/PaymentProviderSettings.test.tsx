import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OnlinePaymentProvider, RestaurantPaymentSettings } from '@/api/auth'
import { PaymentProviderSettings } from './PaymentProviderSettings'

const api = vi.hoisted(() => ({
  createSquareConnectLink: vi.fn(), getSquareLocations: vi.fn(),
  disconnectSquare: vi.fn(), selectPaymentProvider: vi.fn(),
}))

vi.mock('@/api/auth', () => api)
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

const stripe: RestaurantPaymentSettings = {
  restaurantId: 'venue', restaurantName: 'The Kitchen', currency: 'AUD',
  onlinePaymentProvider: 'Stripe', onlinePaymentsEnabled: true,
  stripeAccountId: 'acct_kitchen', stripeConnectStatus: 'Ready', stripeRequirementsDue: [], stripeRestrictions: [],
  stripeChargesEnabled: true, stripePayoutsEnabled: true, stripeDetailsSubmitted: true,
  stripeAccountUpdatedAt: null, stripeConnectedAt: null, stripeCurrentDeadline: null,
  squareConnected: true, squareConfigured: true, squareSupported: true, squareChargesEnabled: false,
  squareEnvironment: 'Sandbox', squareLocationId: null, squareLocationName: null,
  orderPlatformFeePercent: 2, oneTimePlatformFeeCents: 0, oneTimePlatformFeeStatus: 'NotRequired',
  oneTimePlatformFeePaidAt: null,
}
const square: RestaurantPaymentSettings = {
  ...stripe, onlinePaymentProvider: 'Square', squareLocationId: 'syd', squareLocationName: 'Sydney',
  squareChargesEnabled: true,
}

function show(settings: RestaurantPaymentSettings, squareTab = false, canChoose = true) {
  const onUpdate = vi.fn().mockResolvedValue(undefined)
  function Settings() {
    const [provider, setProvider] = useState<OnlinePaymentProvider | undefined>(squareTab ? 'Square' : undefined)
    return <PaymentProviderSettings settings={settings} setupProvider={provider} onSetupChange={setProvider} canChoose={canChoose}
      onUpdate={onUpdate} disabled={false} runAction={(_name, work) => work()}>
      <span>Stripe Connect</span>
    </PaymentProviderSettings>
  }
  render(<Settings />)
  return onUpdate
}

describe('venue payment provider settings', () => {
  afterEach(() => vi.resetAllMocks())

  it('explains the sandbox seller session before starting a connection and offers a separate console tab', async () => {
    show({ ...stripe, squareConnected: false })
    expect(screen.queryByRole('link', { name: 'Square Developer Console' })).toBeNull()
    await userEvent.click(screen.getByRole('tab', { name: 'Square' }))
    const link = screen.getByRole('link', { name: 'Square Developer Console' })
    expect(link).toHaveAttribute('href', 'https://developer.squareup.com/apps')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByText('Sandbox test accounts')).toBeVisible()
    expect(screen.getByText('Square Dashboard')).toBeVisible()
    expect(screen.getByText(/blank page/)).toBeVisible()
    expect(api.createSquareConnectLink).not.toHaveBeenCalled()
    expect(api.selectPaymentProvider).not.toHaveBeenCalled()
    api.createSquareConnectLink.mockResolvedValue({ url: '' })
    await userEvent.click(screen.getByRole('button', { name: 'Connect Square' }))
    expect(api.createSquareConnectLink).toHaveBeenCalledWith('venue')
    expect(toast.error).toHaveBeenCalledWith('Could not update payments', {
      description: expect.stringContaining('connection link'),
    })
  })

  it('keeps sandbox instructions out of production setup', () => {
    show({ ...stripe, squareEnvironment: 'Production', squareConnected: false }, true)
    expect(screen.queryByRole('link', { name: 'Square Developer Console' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Connect Square' })).toBeEnabled()
  })

  it('does not switch the active processor on tab navigation or after OAuth', async () => {
    api.getSquareLocations.mockResolvedValue([{ id: 'syd', name: 'Sydney' }])
    api.selectPaymentProvider.mockResolvedValue(square)
    const onUpdate = show(stripe, true)
    expect(screen.getByRole('tab', { name: 'Square' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Stripe active')).toBeInTheDocument()
    const confirm = screen.getByRole('button', { name: 'Use Square for new payments' })
    await waitFor(() => expect(confirm).toBeEnabled())
    expect(api.getSquareLocations).toHaveBeenCalledWith('venue')
    expect(api.selectPaymentProvider).not.toHaveBeenCalled()
    await userEvent.click(confirm)
    expect(api.selectPaymentProvider).toHaveBeenCalledWith('venue', 'Square', 'syd')
    expect(onUpdate).toHaveBeenCalledWith(square)
  })

  it('requires a decision between multiple locations and handles no eligible locations', async () => {
    api.getSquareLocations.mockResolvedValueOnce([{ id: 'syd', name: 'Sydney' }, { id: 'mel', name: 'Melbourne' }])
      .mockResolvedValueOnce([])
    show(stripe)
    await userEvent.click(screen.getByRole('tab', { name: 'Square' }))
    expect(await screen.findByText('Choose a location')).toBeInTheDocument()
    const confirm = screen.getByRole('button', { name: 'Use Square for new payments' })
    expect(confirm).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Refresh Square locations' }))
    expect(await screen.findByText(/No active AUD locations/)).toBeInTheDocument()
    expect(confirm).toBeDisabled()
    expect(api.selectPaymentProvider).not.toHaveBeenCalled()
  })

  it('leaves Stripe available when Square configuration or currency is unsupported', async () => {
    show({ ...stripe, squareConnected: false, squareConfigured: false })
    await userEvent.click(screen.getByRole('tab', { name: 'Square' }))
    expect(screen.getByText(/platform needs to enable Square/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Square Developer Console' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Connect Square' })).not.toBeInTheDocument()
    expect(screen.getByText('Stripe active')).toBeInTheDocument()
    expect(api.getSquareLocations).not.toHaveBeenCalled()
  })

  it('prevents selecting a US dollar venue', async () => {
    show({ ...stripe, squareConnected: false, currency: 'USD', squareSupported: false }, true)
    expect(screen.getByText(/Australian restaurants charging AUD/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Square Developer Console' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Connect Square' })).not.toBeInTheDocument()
  })

  it('can return to Stripe explicitly while preserving the Square connection', async () => {
    api.getSquareLocations.mockResolvedValue([{ id: 'syd', name: 'Sydney' }])
    api.selectPaymentProvider.mockResolvedValue(stripe)
    const onUpdate = show(square)
    await userEvent.click(screen.getByRole('tab', { name: 'Stripe' }))
    expect(api.selectPaymentProvider).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Use Stripe for new payments' }))
    expect(api.selectPaymentProvider).toHaveBeenCalledWith('venue', 'Stripe', undefined)
    expect(onUpdate).toHaveBeenCalledWith(stripe)
    expect(api.disconnectSquare).not.toHaveBeenCalled()
  })

  it('warns about pausing payments and never silently selects Stripe on disconnect', async () => {
    api.getSquareLocations.mockResolvedValue([{ id: 'syd', name: 'Sydney' }])
    api.disconnectSquare.mockResolvedValue({ ...square, squareConnected: false, onlinePaymentsEnabled: false })
    show({ ...square, stripeAccountId: null, stripeChargesEnabled: false })
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(screen.getByText(/pauses online payments/)).toBeInTheDocument()
    expect(api.disconnectSquare).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect Square' }))
    expect(api.disconnectSquare).toHaveBeenCalledWith('venue')
    expect(api.selectPaymentProvider).not.toHaveBeenCalled()
  })

  it('lets a non-owner see the active processor without access to seller credentials or switching', async () => {
    show(square, false, false)
    expect(screen.getByText('Square active')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Square Developer Console' })).toBeNull()
    expect(screen.queryByRole('button', { name: /connect|location/i })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Stripe' }))
    expect(screen.queryByRole('button', { name: /Use Stripe/ })).not.toBeInTheDocument()
    expect(api.getSquareLocations).not.toHaveBeenCalled()
  })
})
