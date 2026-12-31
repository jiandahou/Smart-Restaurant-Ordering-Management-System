import { useState } from 'react'
import { BookOpen, Check, ChevronDown, Copy, Download, ExternalLink, Laptop, Power, Terminal } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

type BridgePlatform = 'windows' | 'linux-arm64' | 'macos'

const releaseBaseUrl = (
  import.meta.env.VITE_PRINT_BRIDGE_RELEASE_URL || ''
).trim().replace(/\/$/, '')

const platformMeta: Record<BridgePlatform, {
  label: string
  shortLabel: string
  binaryName: string
  runPrefix: string
  downloadUrl: string
  hardwareHint: string
  autostartNote: string
}> = {
  windows: {
    label: 'Windows (x64)',
    shortLabel: 'Windows',
    binaryName: 'DineFlow.PrintBridgeAgent.exe',
    runPrefix: '.\\DineFlow.PrintBridgeAgent.exe',
    downloadUrl: (import.meta.env.VITE_PRINT_BRIDGE_WINDOWS_URL || (releaseBaseUrl ? `${releaseBaseUrl}/DineFlow.PrintBridgeAgent-win-x64.exe` : '')).trim(),
    hardwareHint: 'Runs quietly on any shop Windows PC or mini PC — even while locked or logged out of the browser.',
    autostartNote: 'Registers a Windows Task Scheduler job (DineFlowPrintBridge) so it starts automatically after every reboot or power outage.',
  },
  'linux-arm64': {
    label: 'Raspberry Pi / Linux (ARM64)',
    shortLabel: 'Raspberry Pi',
    binaryName: 'DineFlow.PrintBridgeAgent',
    runPrefix: './DineFlow.PrintBridgeAgent',
    downloadUrl: (import.meta.env.VITE_PRINT_BRIDGE_LINUX_URL || (releaseBaseUrl ? `${releaseBaseUrl}/DineFlow.PrintBridgeAgent-linux-arm64` : '')).trim(),
    hardwareHint: 'Recommended for phone/iPad-only venues: plug a ~AU$60 Raspberry Pi into the router and forget it.',
    autostartNote: 'Installs a systemd service (Restart=always) so the Pi recovers automatically after any power flicker.',
  },
  macos: {
    label: 'macOS (Apple Silicon)',
    shortLabel: 'macOS',
    binaryName: 'DineFlow.PrintBridgeAgent',
    runPrefix: './DineFlow.PrintBridgeAgent',
    downloadUrl: (import.meta.env.VITE_PRINT_BRIDGE_MAC_URL || (releaseBaseUrl ? `${releaseBaseUrl}/DineFlow.PrintBridgeAgent-osx-arm64` : '')).trim(),
    hardwareHint: 'Great for a counter Mac mini or local development testing on MacBook.',
    autostartNote: 'Installs a LaunchAgent (RunAtLoad + KeepAlive) under ~/Library/LaunchAgents so it restarts automatically.',
  },
}

function detectInitialPlatform(): BridgePlatform {
  if (typeof navigator === 'undefined') return 'windows'
  const ua = navigator.userAgent.toLowerCase()
  if (ua.includes('mac')) return 'macos'
  if (ua.includes('linux') && !ua.includes('android')) return 'linux-arm64'
  return 'windows'
}

export function PrintBridgeSetupGuide({
  serverOrigin,
  activePairingCode,
  defaultOpen = false,
}: {
  serverOrigin: string
  activePairingCode?: string | null
  defaultOpen?: boolean
}) {
  const [platform, setPlatform] = useState<BridgePlatform>(detectInitialPlatform)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const meta = platformMeta[platform]
  const codePlaceholder = activePairingCode || 'DF-XXXX-XXXX'
  const pairCommand = `${meta.runPrefix} pair --server ${serverOrigin} --code ${codePlaceholder}`
  const autostartCommand = `${meta.runPrefix} install-autostart`
  const manualRunCommand = `${meta.runPrefix} run`
  const chmodPrefix = platform !== 'windows' ? `chmod +x ${meta.binaryName}\n` : ''

  const copyCommand = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1800)
      toast.success(`${label} copied`)
    } catch {
      toast.error('Clipboard is unavailable. Select and copy the command manually.')
    }
  }

  return (
    <details className="print-bridge-guide group" open={defaultOpen}>
      <summary className="print-bridge-guide-summary">
        <span className="flex items-center gap-2">
          <BookOpen size={15} aria-hidden="true" />
          Download Print Bridge &amp; auto-start setup guide
        </span>
        <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>

      <div className="print-bridge-guide-body">
        <p className="text-xs leading-relaxed text-muted-foreground">
          Print Bridge is a single self-contained app (~65 MB) — no .NET runtime, no QZ Tray, and no browser tab
          required. Install it once on one always-on shop device (Raspberry Pi, Windows mini PC, or Mac) on the same
          router as your LAN / Wi-Fi thermal printers.
        </p>

        <Tabs value={platform} onValueChange={(value) => setPlatform(value as BridgePlatform)}>
          <TabsList aria-label="Print Bridge operating system" className="w-full">
            <TabsTrigger value="windows" className="flex-1 text-xs">Windows</TabsTrigger>
            <TabsTrigger value="linux-arm64" className="flex-1 text-xs">Raspberry Pi</TabsTrigger>
            <TabsTrigger value="macos" className="flex-1 text-xs">macOS</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="print-bridge-download-box">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <Laptop size={14} aria-hidden="true" />
              <span>{meta.label}</span>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{meta.hardwareHint}</p>
          </div>
          {meta.downloadUrl ? (
            <Button asChild type="button" size="sm">
              <a href={meta.downloadUrl} target="_blank" rel="noopener noreferrer" download={meta.binaryName}>
                <Download size={14} />
                Download {meta.shortLabel}
                <ExternalLink size={12} aria-hidden="true" />
              </a>
            </Button>
          ) : (
            <span className="print-bridge-download-hint">
              Self-hosted binary: <code>{meta.binaryName}</code>
              <small>Set <code>VITE_PRINT_BRIDGE_RELEASE_URL</code> to enable direct downloads.</small>
            </span>
          )}
        </div>

        <ol className="print-bridge-steps">
          <li>
            <strong>1. Pair the box once</strong>
            <p>Generate a pairing code above, then run this command in the folder containing <code>{meta.binaryName}</code>:</p>
            <div className="print-bridge-command">
              <code>{`${chmodPrefix}${pairCommand}`}</code>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Copy pairing setup command"
                onClick={() => void copyCommand('pair', `${chmodPrefix}${pairCommand}`, 'Pairing command')}
              >
                {copiedKey === 'pair' ? <Check size={14} /> : <Copy size={14} />}
              </Button>
            </div>
          </li>

          <li>
            <strong><Power size={13} aria-hidden="true" className="inline-block mr-1" />2. Enable auto-start on boot (recommended)</strong>
            <p>{meta.autostartNote}</p>
            <div className="print-bridge-command">
              <code>{autostartCommand}</code>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Copy auto-start command"
                onClick={() => void copyCommand('autostart', autostartCommand, 'Auto-start command')}
              >
                {copiedKey === 'autostart' ? <Check size={14} /> : <Copy size={14} />}
              </Button>
            </div>
            <p className="text-[0.7rem] text-muted-foreground">
              Prefer running manually in a terminal for quick testing? Run <code>{manualRunCommand}</code> instead.
              To remove auto-start later, run <code>{meta.runPrefix} uninstall-autostart</code>.
            </p>
          </li>

          <li>
            <strong><Terminal size={13} aria-hidden="true" className="inline-block mr-1" />3. Connect your printer (LAN/Wi-Fi, USB, or Bluetooth)</strong>
            <p>
              <strong>LAN / Wi-Fi (recommended):</strong> hold <strong>FEED</strong> while powering on the printer to read its
              IP (e.g. <code>192.168.1.50</code>, port <code>9100</code>) and reserve a static IP on your router.
              <br />
              <strong>USB or Bluetooth / Serial:</strong> run <code>{meta.runPrefix} list-devices</code> on the bridge box to
              list detected USB queues, <code>/dev/usb/lp*</code>, or Bluetooth COM ports, then add the station below and press <strong>Test</strong>.
            </p>
          </li>
        </ol>
      </div>
    </details>
  )
}
