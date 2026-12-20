import { Banknote, CircleCheck, CircleX, Clock3, CreditCard, ReceiptText, Undo2 } from 'lucide-react'
import type { AdminRefundCurrencySummary } from '@/api/auth'
import { formatMoney } from '@/lib/formatMoney'
import type { PaymentView } from './paymentQuery'
import type { PaymentResults } from './usePayments'

export function PaymentSummary({ result, view }: { result?: PaymentResults; view: PaymentView }) {
  if (view === 'requests') return null
  const refunds = view === 'history'
  const history = result?.view === 'history' ? result.summary : undefined
  const orders = result?.view === 'orders' ? result.summary : undefined
  const breakdown = (key: keyof Omit<AdminRefundCurrencySummary, 'currency'>) => {
    return history?.amountsByCurrency
      .filter((item) => item[key] > 0)
      .map((item) => formatMoney(item[key] / 100, item.currency))
      .join(' · ')
  }

  const metrics = refunds ? [
    { label: 'Total refunds', value: history?.total, Icon: Undo2, tone: 'all' },
    { label: 'Pending', value: history?.pending, Icon: Clock3, tone: 'pending', amount: breakdown('pendingAmountCents') },
    { label: 'Succeeded', value: history?.succeeded, Icon: CircleCheck, tone: 'success', amount: breakdown('succeededAmountCents') },
    { label: 'Failed', value: history?.failed, Icon: CircleX, tone: 'failed', amount: breakdown('failedAmountCents') },
  ] : [
    { label: 'Total orders', value: orders?.total, Icon: ReceiptText, tone: 'all' },
    { label: 'Ready to pay', value: orders?.payable, Icon: CreditCard, tone: 'pending' },
    { label: 'Paid', value: orders?.paid, Icon: Banknote, tone: 'success' },
    { label: 'Failed', value: orders?.failedPayment, Icon: CircleX, tone: 'failed' },
  ]

  return (
    <dl className="ledger-summary" aria-label={refunds ? 'Refund summary' : 'Payment order summary'}>
      {metrics.map(({ label, value, Icon, tone, amount }) => (
        <div key={tone} data-tone={tone}>
          <dt><Icon aria-hidden="true" /><span>{label}</span></dt>
          <dd>{value ?? '—'}{amount && <small>{amount}</small>}</dd>
        </div>
      ))}
    </dl>
  )
}
