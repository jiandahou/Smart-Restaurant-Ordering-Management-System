import { useId, useState } from 'react'
import { ChevronDown, Loader2, ReceiptText, Trash2 } from 'lucide-react'
import type { ThermalPaperWidth } from '@/lib/thermalPrinter'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'

export function PaperChoice({ value, onChange }: {
  value: ThermalPaperWidth
  onChange: (width: ThermalPaperWidth) => void
}) {
  const name = useId()
  return (
    <fieldset className="printer-paper-choice">
      <legend>Paper width</legend>
      <div>
        {(['58mm', '80mm'] as const).map((width) => (
          <label key={width}>
            <input
              type="radio"
              className="sr-only"
              name={name}
              checked={value === width}
              onChange={() => onChange(width)}
            />
            {width.replace('mm', ' mm')}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/** Illustrative only. Never submit a print request when changing the preview. */
export function TicketPreview({ kitchen, width, cut }: {
  kitchen: boolean
  width: ThermalPaperWidth
  cut: boolean
}) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  return (
    <>
      <button
        type="button"
        className="printer-example-toggle"
        aria-controls={id}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <ReceiptText /> {kitchen ? 'Sample ticket' : 'Sample receipt'} · {width.replace('mm', ' mm')}
        <ChevronDown />
      </button>
      <figure
        id={id}
        className="printer-example"
        data-paper={width}
        data-cut={cut}
        aria-label={`Sample ${kitchen ? 'kitchen ticket' : 'receipt'} on ${width} paper`}
      >
        <figcaption>
          {kitchen ? 'Sample ticket' : 'Sample receipt'}
          <span>{width.replace('mm', ' mm')}</span>
        </figcaption>
        <div className="sample-machine" aria-hidden="true">
          <div className="sample-printer"><i /><i /></div>
          <div className="sample-slip">
            <b>{kitchen ? 'KITCHEN' : 'DineFlow'}</b>
            <strong>{kitchen ? 'A024' : 'RECEIPT'}</strong>
            <div>Table 08 · Dine in</div>
            <div className="sample-lines">
              <span>2× Spring rolls {kitchen ? null : <b>19.00</b>}</span>
              <span>1× House soup {kitchen ? null : <b>8.00</b>}</span>
            </div>
            {kitchen ? <b>3 items</b> : <span><b>Total</b><b>27.00</b></span>}
          </div>
        </div>
      </figure>
    </>
  )
}

/** Browser printing cannot identify a destination. Cancelling the entire spooler needs an explicit choice. */
export function ClearPrintQueue({ printer, busy, onConfirm }: {
  printer?: string
  busy: boolean
  onConfirm: () => void
}) {
  const all = printer === undefined
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="printer-clear-queue"
          disabled={busy || (!all && !printer.trim())}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Trash2 />}
          {all ? 'Clear print queue' : 'Clear queue'}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{all ? 'Clear all printer queues?' : 'Clear this printer queue?'}</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            {all
              ? 'This cancels pending Windows print jobs on every printer on this device, including jobs from other apps.'
              : `This cancels pending Windows print jobs on ${printer}, including jobs from other apps.`}
            {' '}This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {all ? 'Clear all queues' : 'Clear this queue'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
