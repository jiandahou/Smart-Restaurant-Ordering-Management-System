import { useRef } from 'react'
import { Copy, Download, ExternalLink } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'

export function PublicOrderingLink({ title, url }: { title: string; url: string }) {
  const qr = useRef<SVGSVGElement>(null)
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      toast.success(title + ' copied')
    } catch {
      toast.error('Select the link to copy it manually.')
    }
  }
  function download() {
    if (!qr.current) return
    const svg = new XMLSerializer().serializeToString(qr.current)
    const file = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
    const link = document.createElement('a')
    link.href = file
    link.download = title.replace(/[/\\:*?"<>|]/g, '-') + ' QR.svg'
    link.click()
    setTimeout(() => URL.revokeObjectURL(file), 1000)
  }
  return (
    <section className="venue-qr" aria-label={title}>
      <QRCodeSVG ref={qr} value={url} title={title + ' QR code'} marginSize={4} size={256} level="M" />
      <div>
        <h3>{title}</h3>
        <code>{url}</code>
        <div>
          <Button variant="secondary" size="sm" onClick={copy}><Copy />Copy</Button>
          <Button variant="outline" size="sm" asChild>
            <a href={url} target="_blank" rel="noreferrer"><ExternalLink />Open</a>
          </Button>
          <Button variant="outline" size="sm" onClick={download}><Download />Save QR</Button>
        </div>
      </div>
    </section>
  )
}
