import { resolveApiUrl } from '@/lib/apiOrigin'
import type { SquareCheckoutForm, StripeCheckoutForm } from './auth'
import { cartParticipantTokenHeader, idempotencyKeyHeader } from './carts'
import { createUuid } from '../lib/uuid'

export type SplitBillMode = 'Equal' | 'Items' | 'Custom'
export type SplitAllocationStatus = 'Available' | 'Reserved' | 'Paid'

export type SplitBillShare = {
  index: number
  amountCents: number
  status: SplitAllocationStatus
  isMine: boolean
}

export type SplitBillItemUnit = {
  index: number
  status: SplitAllocationStatus
  isMine: boolean
}

export type SplitBillItem = {
  orderItemId: string
  name: string
  quantity: number
  unitAmountCents: number
  options: string[]
  units: SplitBillItemUnit[]
}

export type SplitBillResponse = {
  orderId: string
  orderNumber: string
  restaurantName?: string | null
  tableNumber?: string | null
  currency: string
  mode: SplitBillMode | null
  splitCount: number | null
  revision: number
  orderStatus: string
  paymentStatus: string
  totalCents: number
  paidCents: number
  reservedCents: number
  remainingCents: number
  availableCents: number
  refundedCents: number
  isFullyPaid: boolean
  canConfigure: boolean
  canStartPayment: boolean
  provider: 'Stripe' | 'Square' | null
  shares: SplitBillShare[]
  items: SplitBillItem[]
  myActivePaymentId: string | null
}

export type ConfigureSplitBillRequest = {
  mode: SplitBillMode
  splitCount?: number
  expectedRevision: number
}

export type SplitItemSelection = {
  orderItemId: string
  unitIndices: number[]
}

export type SplitBillQuoteRequest = {
  expectedRevision: number
  shareIndices?: number[]
  items?: SplitItemSelection[]
  amountCents?: number
}

export type SplitBillQuoteResponse = {
  revision: number
  amountCents: number
  currency: string
  remainingAfterPaymentCents: number
  provider: 'Stripe' | 'Square'
  square?: SquareCheckoutForm | null
}

export type CreateSplitPaymentRequest = SplitBillQuoteRequest & {
  checkout?: {
    embedded?: boolean
    squareToken?: string
    locationId?: string
    amountCents?: number
  }
}

export type CreateSplitPaymentResponse = {
  paymentId: string
  orderId: string
  provider: 'Stripe' | 'Square'
  mode: 'embedded' | 'hosted' | 'complete' | 'pending'
  amountCents: number
  currency: string
  paymentStatus: string
  orderPaymentStatus: string
  remainingCents?: number
  isFullyPaid?: boolean
  revision: number
  checkoutUrl?: string | null
  stripe?: StripeCheckoutForm | null
}

export type PollSplitPaymentResponse = {
  paymentId: string
  paymentStatus: string
  orderPaymentStatus: string
  amountCents: number
  remainingCents: number
  isFullyPaid: boolean
  canRetry: boolean
  revision: number
}

export type SplitBillErrorCode =
  | 'INVALID_SELECTION'
  | 'INVALID_IDEMPOTENCY_KEY'
  | 'AMOUNT_BELOW_MINIMUM'
  | 'PAYMENT_DECLINED'
  | 'PAYMENT_FAILED'
  | 'PAYMENT_CAPTURED'
  | 'NOT_AUTHORIZED'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'STALE_BILL'
  | 'ALLOCATION_UNAVAILABLE'
  | 'PAYMENT_IN_PROGRESS'
  | 'AMOUNT_EXCEEDS_BALANCE'
  | 'BILL_ALREADY_PAID'
  | 'BILL_UNAVAILABLE'
  | 'SPLIT_MODE_LOCKED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'ORDER_CLOSED'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_PENDING'
  | string

export class SplitBillApiError extends Error {
  status: number
  code: SplitBillErrorCode
  currentRevision?: number
  retryable: boolean

  constructor(
    message: string,
    status: number,
    code: SplitBillErrorCode,
    currentRevision?: number,
    retryable = false,
  ) {
    super(message)
    this.name = 'SplitBillApiError'
    this.status = status
    this.code = code
    this.currentRevision = currentRevision
    this.retryable = retryable
  }
}

const splitSessionStoragePrefix = 'dineflow.splitCart.'

export function saveSplitCartSession(cartId: string, participantToken: string) {
  try {
    sessionStorage.setItem(`${splitSessionStoragePrefix}${cartId}`, participantToken)
  } catch {
    // Private browsing or quota errors must not block checkout.
  }
}

export function getSplitCartSession(cartId: string): string | null {
  try {
    return sessionStorage.getItem(`${splitSessionStoragePrefix}${cartId}`)
  } catch {
    return null
  }
}

async function splitRequest<T>(
  path: string,
  participantToken: string,
  options: RequestInit = {},
  idempotencyKey?: string,
): Promise<T> {
  const headers = new Headers(options.headers)
  headers.set('Accept', 'application/json')
  headers.set(cartParticipantTokenHeader, participantToken)
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  if (idempotencyKey) {
    headers.set(idempotencyKeyHeader, idempotencyKey)
  }

  const response = await fetch(resolveApiUrl(path), {
    ...options,
    headers,
    credentials: 'include',
  })

  const text = await response.text()
  let parsed: Record<string, unknown> | null = null
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = null
    }
  }

  if (!response.ok) {
    const code = typeof parsed?.code === 'string' ? parsed.code : `HTTP_${response.status}`
    const message = typeof parsed?.message === 'string' && parsed.message.trim()
      ? parsed.message
      : `Request failed (${response.status}).`
    const currentRevision = typeof parsed?.currentRevision === 'number' ? parsed.currentRevision : undefined
    const retryable = typeof parsed?.retryable === 'boolean' ? parsed.retryable : response.status >= 500
    throw new SplitBillApiError(message, response.status, code, currentRevision, retryable)
  }

  return (parsed ?? {}) as T
}

export function getSplitBill(cartId: string, participantToken: string): Promise<SplitBillResponse> {
  return splitRequest<SplitBillResponse>(
    `/api/public/carts/${encodeURIComponent(cartId)}/split-bill`,
    participantToken,
    { method: 'GET' },
  )
}

export function configureSplitBill(
  cartId: string,
  participantToken: string,
  body: ConfigureSplitBillRequest,
  idempotencyKey: string = createUuid(),
): Promise<SplitBillResponse> {
  return splitRequest<SplitBillResponse>(
    `/api/public/carts/${encodeURIComponent(cartId)}/split-bill`,
    participantToken,
    { method: 'PUT', body: JSON.stringify(body) },
    idempotencyKey,
  )
}

export function quoteSplitBill(
  cartId: string,
  participantToken: string,
  body: SplitBillQuoteRequest,
): Promise<SplitBillQuoteResponse> {
  return splitRequest<SplitBillQuoteResponse>(
    `/api/public/carts/${encodeURIComponent(cartId)}/split-bill/quote`,
    participantToken,
    { method: 'POST', body: JSON.stringify(body) },
  )
}

export function createSplitPayment(
  cartId: string,
  participantToken: string,
  body: CreateSplitPaymentRequest,
  idempotencyKey: string,
): Promise<CreateSplitPaymentResponse> {
  return splitRequest<CreateSplitPaymentResponse>(
    `/api/public/carts/${encodeURIComponent(cartId)}/split-bill/payments`,
    participantToken,
    { method: 'POST', body: JSON.stringify(body) },
    idempotencyKey,
  )
}

export function getSplitPaymentStatus(
  cartId: string,
  participantToken: string,
  paymentId: string,
): Promise<PollSplitPaymentResponse> {
  return splitRequest<PollSplitPaymentResponse>(
    `/api/public/carts/${encodeURIComponent(cartId)}/split-bill/payments/${encodeURIComponent(paymentId)}`,
    participantToken,
    { method: 'GET' },
  )
}

export type CancelSplitPaymentResult = {
  status: number
  bill: SplitBillResponse
}

export type JoinSplitBillResponse = {
  cartId: string
  participantId: string
  participantToken: string
  orderId: string
  orderNumber: string
}

export async function joinTableSplitBill(
  cartId: string,
  qrToken: string,
  existingParticipantToken?: string | null,
): Promise<JoinSplitBillResponse> {
  const headers = new Headers()
  headers.set('Accept', 'application/json')
  headers.set('Content-Type', 'application/json')
  if (existingParticipantToken) {
    headers.set(cartParticipantTokenHeader, existingParticipantToken)
  }

  const response = await fetch(
    resolveApiUrl(`/api/public/carts/${encodeURIComponent(cartId)}/split-bill/join`),
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ qrToken }),
      credentials: 'include',
    },
  )
  const text = await response.text()
  let parsed: Record<string, unknown> | null = null
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = null
    }
  }
  if (!response.ok) {
    const code = typeof parsed?.code === 'string' ? parsed.code : `HTTP_${response.status}`
    const message = typeof parsed?.message === 'string' && parsed.message.trim()
      ? parsed.message
      : `Request failed (${response.status}).`
    const currentRevision = typeof parsed?.currentRevision === 'number' ? parsed.currentRevision : undefined
    const retryable = typeof parsed?.retryable === 'boolean' ? parsed.retryable : response.status >= 500
    throw new SplitBillApiError(message, response.status, code, currentRevision, retryable)
  }
  const result = (parsed ?? {}) as unknown as JoinSplitBillResponse
  if (result.participantToken) {
    saveSplitCartSession(cartId, result.participantToken)
  }
  return result
}

export async function cancelSplitPayment(
  cartId: string,
  participantToken: string,
  paymentId: string,
  idempotencyKey: string = createUuid(),
): Promise<CancelSplitPaymentResult> {
  const headers = new Headers()
  headers.set('Accept', 'application/json')
  headers.set('Content-Type', 'application/json')
  headers.set(cartParticipantTokenHeader, participantToken)
  headers.set(idempotencyKeyHeader, idempotencyKey)

  const response = await fetch(
    resolveApiUrl(`/api/public/carts/${encodeURIComponent(cartId)}/split-bill/payments/${encodeURIComponent(paymentId)}/cancel`),
    { method: 'POST', headers, body: '{}', credentials: 'include' },
  )
  const text = await response.text()
  let parsed: Record<string, unknown> | null = null
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = null
    }
  }
  if (!response.ok) {
    const code = typeof parsed?.code === 'string' ? parsed.code : `HTTP_${response.status}`
    const message = typeof parsed?.message === 'string' && parsed.message.trim()
      ? parsed.message
      : `Request failed (${response.status}).`
    const currentRevision = typeof parsed?.currentRevision === 'number' ? parsed.currentRevision : undefined
    const retryable = typeof parsed?.retryable === 'boolean' ? parsed.retryable : response.status >= 500
    throw new SplitBillApiError(message, response.status, code, currentRevision, retryable)
  }
  return { status: response.status, bill: (parsed ?? {}) as unknown as SplitBillResponse }
}
