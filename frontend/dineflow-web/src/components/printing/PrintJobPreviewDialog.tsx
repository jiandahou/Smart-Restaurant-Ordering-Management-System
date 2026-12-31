import { useEffect, useState } from 'react'
import { AlertCircle, Download, Loader2, Maximize2, Minimize2 } from 'lucide-react'
import { fetchPrintJobRasterPreviewBlob, type PrintJob } from '@/api/printing'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

export function PrintJobPreviewDialog({
  job,
  onOpenChange,
}: {
  job: PrintJob | null
  onOpenChange: (open: boolean) => void
}) {
  const [nativeSize, setNativeSize] = useState(false)
  const [state, setState] = useState<{
    jobId: string | null
    imageUrl: string | null
    loading: boolean
    error: string | null
  }>({ jobId: null, imageUrl: null, loading: false, error: null })

  useEffect(() => {
    if (!job) return

    let cancelled = false
    let objectUrl: string | null = null
    const targetId = job.id
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        setNativeSize(false)
        setState({ jobId: targetId, imageUrl: null, loading: true, error: null })
      }
    }, 0)

    void fetchPrintJobRasterPreviewBlob(targetId)
      .then((blob) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setState({ jobId: targetId, imageUrl: objectUrl, loading: false, error: null })
      })
      .catch((err) => {
        if (cancelled) return
        setState({
          jobId: targetId,
          imageUrl: null,
          loading: false,
          error: err instanceof Error ? err.message : 'Preview unavailable.',
        })
      })

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [job])

  const imageUrl = job && state.jobId === job.id ? state.imageUrl : null
  const loading = Boolean(job) && (state.jobId !== job?.id || state.loading)
  const error = job && state.jobId === job.id ? state.error : null
  const fileName = job ? `ticket-${job.order.orderNumber}-rev${job.ticketRevision}.png` : 'ticket.png'

  return (
    <Dialog open={Boolean(job)} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {job ? `Ticket preview · ${job.order.orderNumber} (Rev ${job.ticketRevision})` : 'Ticket preview'}
          </DialogTitle>
          <DialogDescription>
            {job
              ? `Current rendered preview for ${job.stationName ?? job.targetStationKey ?? 'this station'} — regenerated from the latest order and station settings.`
              : 'Current server-rendered thermal ticket preview.'}
          </DialogDescription>
        </DialogHeader>

        <div className="print-preview-stage">
          {loading ? (
            <div role="status" className="flex flex-col items-center gap-2 py-10 text-xs text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
              <span>Rendering ticket bitmap…</span>
            </div>
          ) : error ? (
            <div role="alert" className="flex flex-col items-center gap-2 py-8 text-center text-xs text-destructive">
              <AlertCircle className="size-5" />
              <span>{error}</span>
            </div>
          ) : imageUrl ? (
            <div className={nativeSize ? 'print-preview-paper is-native' : 'print-preview-paper'}>
              <img
                src={imageUrl}
                alt={`Current rendered ticket for order ${job?.order.orderNumber ?? ''}${job?.stationName ? ` at ${job.stationName}` : ''}`}
              />
            </div>
          ) : null}
        </div>

        <DialogFooter>
          {imageUrl ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setNativeSize((value) => !value)}
              >
                {nativeSize ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                {nativeSize ? 'Fit width' : '100% size'}
              </Button>
              <Button asChild variant="outline" size="sm">
                <a href={imageUrl} download={fileName}>
                  <Download size={14} />
                  Save PNG
                </a>
              </Button>
            </>
          ) : null}
          <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
