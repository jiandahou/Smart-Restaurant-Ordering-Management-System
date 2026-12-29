import type { SquareCheckoutForm, StripeCheckoutForm } from '@/api/auth'

type TokenResult = { status: string; token?: string }
type CardDetails = {
  amount: string
  currencyCode: string
  intent: 'CHARGE'
  billingContact: { countryCode: string }
  customerInitiated: true
  sellerKeyedIn: false
}
export type SquareMethod = {
  attach: (selector: string) => Promise<void>
  tokenize: (details?: CardDetails) => Promise<TokenResult>
  destroy?: () => Promise<unknown>
}
type SquarePayments = {
  card: () => Promise<SquareMethod>
  paymentRequest: (data: {
    countryCode: string
    currencyCode: string
    total: { amount: string; label: string }
  }) => unknown
  applePay: (request: unknown) => Promise<SquareMethod>
  googlePay: (request: unknown) => Promise<SquareMethod>
}
type StripeCheckout = { mount: (element: HTMLElement) => void; destroy: () => void }
type StripeClient = {
  createEmbeddedCheckoutPage: (options: { fetchClientSecret: () => Promise<string> }) => Promise<StripeCheckout>
}
type PaymentWindow = Window & {
  Square?: { payments: (app: string, location: string) => SquarePayments }
  Stripe?: (key: string, options: { stripeAccount: string }) => StripeClient
}

const scripts = new Map<string, Promise<void>>()

/** Only load the chosen processor's official SDK, directly from its fixed origin. */
function loadScript(url: string) {
  const existing = scripts.get(url)
  if (existing) return existing
  const loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    const fail = () => {
      window.clearTimeout(timeout)
      script.remove()
      scripts.delete(url)
      reject(new Error('Could not load secure checkout.'))
    }
    const timeout = window.setTimeout(fail, 15_000)
    script.async = true
    script.src = url
    script.onload = () => {
      window.clearTimeout(timeout)
      resolve()
    }
    script.onerror = fail
    document.head.appendChild(script)
  })
  scripts.set(url, loading)
  return loading
}

export async function loadSquare(form: SquareCheckoutForm) {
  const browser = window as PaymentWindow
  if (!browser.Square) await loadScript(form.sandbox
    ? 'https://sandbox.web.squarecdn.com/v1/square.js'
    : 'https://web.squarecdn.com/v1/square.js')
  if (!browser.Square) throw new Error('Square is unavailable.')
  return browser.Square.payments(form.applicationId, form.locationId)
}

export async function loadStripe(form: StripeCheckoutForm) {
  const browser = window as PaymentWindow
  if (!browser.Stripe) await loadScript('https://js.stripe.com/endive/stripe.js')
  if (!browser.Stripe) throw new Error('Stripe is unavailable.')
  const stripe = browser.Stripe(form.publishableKey, { stripeAccount: form.accountId })
  return stripe.createEmbeddedCheckoutPage({ fetchClientSecret: async () => form.clientSecret })
}

export function verificationDetails(form: SquareCheckoutForm): CardDetails {
  return {
    amount: (form.amountCents / 100).toFixed(2),
    billingContact: { countryCode: form.countryCode },
    currencyCode: form.currency,
    intent: 'CHARGE',
    customerInitiated: true,
    sellerKeyedIn: false,
  }
}
