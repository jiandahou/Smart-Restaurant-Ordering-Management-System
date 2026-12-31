import { useState } from 'react'
import { BookOpen, ChevronDown, Globe, ShieldCheck, Wifi } from 'lucide-react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

type StarModelGuide = 'mc-print3' | 'tsp143iii' | 'tsp650ii'

const modelGuides: Array<{
  id: StarModelGuide
  label: string
  shortLabel: string
  selfTestHint: string
  webMenuPath: string
  notes: string
}> = [
  {
    id: 'mc-print3',
    label: 'Star mC-Print3 / mC-Print2',
    shortLabel: 'mC-Print3',
    selfTestHint: 'Hold the FEED button while switching power on (or press the rear RESET button briefly with a paperclip on some firmware versions) until the network status slip prints.',
    webMenuPath: 'CloudPRNT → CloudPRNT Service: Enable → Server URL',
    notes: 'Supports native 1-bit PNG raster with auto-cut, external buzzer, and cash drawer headers. Ensure firmware v3.x+ for full TLS 1.2 / HTTPS support.',
  },
  {
    id: 'tsp143iii',
    label: 'Star TSP143III / TSP100IV',
    shortLabel: 'TSP143III / 100IV',
    selfTestHint: 'Power off, hold FEED, and power on. Release after the first line prints to receive the printer IP address (e.g. 192.168.1.120).',
    webMenuPath: 'CloudPRNT → CloudPRNT Service: Enable → Server URL',
    notes: 'On TSP143III (LAN/WLAN) and TSP100IV, set Polling Time to 3 seconds for snappy kitchen tickets. Remember to click Save → Save → Configuration printing → Restart device.',
  },
  {
    id: 'tsp650ii',
    label: 'Star TSP650II / Other CloudPRNT',
    shortLabel: 'TSP650II / Other',
    selfTestHint: 'Requires a Star CloudPRNT-enabled interface card (IFBD-HI01X / HI02X). Print a self-test slip (hold FEED on power-up) to read the interface card IP.',
    webMenuPath: 'CloudPRNT → CloudPRNT Service: Enable → Server URL',
    notes: 'DineFlow negotiates image/png first and falls back to StarPRNT raster automatically. Plain text ESC/POS is refused so Chinese and English items stay crisp.',
  },
]

export function StarCloudPrntSetupGuide({
  defaultOpen = false,
}: {
  defaultOpen?: boolean
}) {
  const [model, setModel] = useState<StarModelGuide>('mc-print3')

  return (
    <details className="print-bridge-guide group" open={defaultOpen}>
      <summary className="print-bridge-guide-summary">
        <span className="flex items-center gap-2">
          <BookOpen size={15} aria-hidden="true" />
          Star printer Web Config setup guide (no PC or bridge box)
        </span>
        <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>

      <div className="print-bridge-guide-body">
        <p className="text-xs leading-relaxed text-muted-foreground">
          Connect your Star thermal printer directly to your shop router with Ethernet (recommended) or Wi-Fi, paste
          the station’s private HTTPS Server URL into the printer’s built-in web page, and tickets pull automatically —
          even when every staff phone or tablet is locked.
        </p>

        <Tabs value={model} onValueChange={(value) => setModel(value as StarModelGuide)}>
          <TabsList aria-label="Star printer model" className="w-full">
            {modelGuides.map((guide) => (
              <TabsTrigger key={guide.id} value={guide.id} className="flex-1 text-xs">
                {guide.shortLabel}
              </TabsTrigger>
            ))}
          </TabsList>

          {modelGuides.map((guide) => (
            <TabsContent key={guide.id} value={guide.id} className="mt-3 grid gap-3">
              <div className="cloudprnt-guide-callout">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Wifi size={14} aria-hidden="true" />
                  <span>{guide.label}</span>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">{guide.notes}</p>
              </div>

              <ol className="print-bridge-steps">
                <li>
                  <strong>1. Find the printer’s local IP address</strong>
                  <p>{guide.selfTestHint}</p>
                </li>

                <li>
                  <strong><Globe size={13} aria-hidden="true" className="mr-1 inline-block" />2. Open the printer’s built-in Web Config</strong>
                  <p>
                    From a phone or laptop on the same Wi-Fi, open <code>http://&lt;printer-ip&gt;</code> in your browser and
                    sign in (Star factory default is usually <code>root</code> / <code>public</code> — change it after setup).
                  </p>
                </li>

                <li>
                  <strong><ShieldCheck size={13} aria-hidden="true" className="mr-1 inline-block" />3. Enable CloudPRNT &amp; paste the private Server URL</strong>
                  <p>
                    Navigate to <code>{guide.webMenuPath}</code>, enable the service, paste the one-time URL generated when
                    you add a station below, set <strong>Polling Time</strong> to <code>3</code> seconds, click{' '}
                    <strong>Submit</strong>, then choose <strong>Save → Save → Configuration printing → Restart device</strong>.
                  </p>
                </li>

                <li>
                  <strong>4. Confirm online &amp; print a test slip</strong>
                  <p>
                    Within ~10 seconds after reboot, the station badge below switches to <strong>Online</strong> with the
                    detected MAC address and model. Click <strong>Test</strong> to confirm crisp Chinese + English PNG
                    rendering and auto-cut.
                  </p>
                </li>
              </ol>
            </TabsContent>
          ))}
        </Tabs>

        <p className="text-[0.72rem] leading-relaxed text-muted-foreground">
          Production tip: Star CloudPRNT printers require a reachable <strong>HTTPS</strong> URL with a valid TLS
          certificate. For local development against a simulator, <code>http://</code> works on your LAN.
        </p>
      </div>
    </details>
  )
}
