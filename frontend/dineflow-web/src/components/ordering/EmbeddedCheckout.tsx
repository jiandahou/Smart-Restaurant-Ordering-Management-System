import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { CreditCard, Loader2, LockKeyhole, RefreshCw } from 'lucide-react'
import type { CreateCheckoutSessionResponse, SquareCheckoutForm, StripeCheckoutForm } from '@/api/auth'
import { Button } from '@/components/ui/button'
import { loadSquare, loadStripe, verificationDetails, type SquareMethod } from '@/lib/paymentSdk'

type Props = {
  session: CreateCheckoutSessionResponse
  onSquareToken: (token: string, form: SquareCheckoutForm) => Promise<void>
  onBusyChange: (busy: boolean) => void
}

export function EmbeddedCheckout({ session, onSquareToken, onBusyChange }: Props) {
  const [attempt, setAttempt] = useState(0)
  const retry = () => setAttempt(value => value + 1)
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <LockKeyhole className="size-4" /> Secure checkout with {session.provider}
      </div>
      {session.mode === 'stripeEmbedded' && session.stripe
        ? <StripeForm key={attempt} form={session.stripe} onRetry={retry} />
        : session.square
          ? <SquareForm key={attempt} form={session.square} onRetry={retry}
              onSquareToken={onSquareToken} onBusyChange={onBusyChange} />
          : <p role="alert">Reopen checkout to refresh the payment details.</p>}
    </div>
  )
}

function Loading({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  return failed ? (
    <div role="alert" className="grid gap-3 rounded-xl border bg-muted/40 p-4 text-sm">
      Secure payment fields could not load. Check your connection and try again.
      <Button variant="outline" onClick={onRetry}><RefreshCw />Reload payment form</Button>
    </div>
  ) : (
    <div role="status" className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />Loading secure payment fields…
    </div>
  )
}

function StripeForm({ form, onRetry }: { form: StripeCheckoutForm; onRetry: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    let active = true
    let dispose: (() => void) | undefined
    void loadStripe(form).then(checkout => {
      if (!active || !host.current) return checkout.destroy()
      dispose = () => checkout.destroy()
      checkout.mount(host.current)
      setState('ready')
    }).catch(() => { if (active) setState('failed') })
    return () => { active = false; dispose?.() }
  }, [form])
  return <>
    {state !== 'ready' && <Loading failed={state === 'failed'} onRetry={onRetry} />}
    <div ref={host} className="min-w-0" />
  </>
}

function SquareForm({ form, onRetry, onSquareToken, onBusyChange }: Omit<Props, 'session'> & {
  form: SquareCheckoutForm
  onRetry: () => void
}) {
  const id = 'square-' + useId().replace(/[^a-z0-9-]/gi, '')
  const googleHost = useRef<HTMLDivElement>(null)
  const locked = useRef(false)
  const [card, setCard] = useState<SquareMethod | null>(null)
  const [apple, setApple] = useState<SquareMethod | null>(null)
  const [google, setGoogle] = useState(false)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const amount = new Intl.NumberFormat('en-AU', { style: 'currency', currency: form.currency }).format(form.amountCents / 100)

  async function pay(method: SquareMethod, wallet: boolean) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    onBusyChange(true)
    setMessage('')
    try {
      // Wallet sheets must open in the click gesture. No API request before tokenize.
      const result = await method.tokenize(wallet ? undefined : verificationDetails(form))
      if (result.status === 'Cancel') return
      if (result.status !== 'OK' || !result.token) {
        setMessage('Check the payment details and try again.')
        return
      }
      await onSquareToken(result.token, form)
    } catch {
      setMessage('Could not verify your payment details. Check the form and try again.')
    } finally {
      locked.current = false
      setBusy(false)
      onBusyChange(false)
    }
  }

  const onGooglePay = useEffectEvent((method: SquareMethod) => { void pay(method, true) })
  useEffect(() => {
    let active = true
    const methods: SquareMethod[] = []
    const host = googleHost.current
    let googleClick: (() => void) | undefined
    function keep(method: SquareMethod) {
      if (!active) {
        void method.destroy?.().catch(() => undefined)
        return false
      }
      methods.push(method)
      return true
    }
    async function mount() {
      const payments = await loadSquare(form)
      if (!active) return
      const method = await payments.card()
      if (!keep(method)) return
      await method.attach('#' + id + '-card')
      if (!active) return
      setCard(method)

      // Wallet support varies by device, domain registration and browser. A wallet
      // declining to initialise must never take away a usable card form.
      const request = () => payments.paymentRequest({
        countryCode: form.countryCode, currencyCode: form.currency,
        total: { amount: (form.amountCents / 100).toFixed(2), label: 'Order total' },
      })
      if ('ApplePaySession' in window) {
        void Promise.resolve().then(() => payments.applePay(request())).then(wallet => {
          if (keep(wallet)) setApple(wallet)
        }).catch(() => undefined)
      }
      if (host) {
        void Promise.resolve().then(() => payments.googlePay(request())).then(async wallet => {
          if (!keep(wallet)) return
          await wallet.attach('#' + id + '-google')
          if (!active) return
          googleClick = () => onGooglePay(wallet)
          host.addEventListener('click', googleClick)
          setGoogle(true)
        }).catch(() => undefined)
      }
    }
    void mount().catch(() => { if (active) setFailed(true) })
    return () => {
      active = false
      if (googleClick) host?.removeEventListener('click', googleClick)
      for (const method of methods) void method.destroy?.().catch(() => undefined)
    }
  }, [form, id])

  return (
    <div className="grid min-w-0 gap-3" aria-busy={busy}>
      {!card && <Loading failed={failed} onRetry={onRetry} />}
      <div className="grid gap-2 empty:hidden" inert={busy}>
        {apple && <Button type="button" className="checkout-apple-pay" aria-label="Pay with Apple Pay"
          onClick={() => void pay(apple, true)} disabled={busy} />}
        <div id={id + '-google'} ref={googleHost} className={google ? 'min-h-10' : 'h-0 overflow-hidden'} />
      </div>
      {(google || apple) && <div className="text-center text-xs text-muted-foreground">or pay by card</div>}
      <div id={id + '-card'} className="min-w-0" />
      {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
      {card && <Button className="min-h-12 w-full rounded-xl text-base" type="button" disabled={busy}
        onClick={() => void pay(card, false)}>
        {busy ? <Loader2 className="animate-spin" /> : <CreditCard />}
        {busy ? 'Confirming payment…' : 'Pay ' + amount}
      </Button>}
    </div>
  )
}
