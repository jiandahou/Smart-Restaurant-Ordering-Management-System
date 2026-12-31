import { useState } from 'react'
import { Check, Globe } from 'lucide-react'
import { toast } from 'sonner'
import { getStoredToken } from '@/api/auth'
import {
  getConfiguredApiOrigin,
  isCapacitorAndroid,
  normalizeApiOrigin,
  setConfiguredApiOrigin,
} from '@/lib/apiOrigin'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export function AndroidServerUrlControl({
  compact = false,
  pairedServerUrl,
  onSaved,
}: {
  compact?: boolean
  pairedServerUrl?: string | null
  onSaved?: (origin: string) => void
}) {
  const [value, setValue] = useState(() => getConfiguredApiOrigin() || 'https://dineflow.theunknownfish.com')
  const [error, setError] = useState<string | null>(null)
  const [savedOrigin, setSavedOrigin] = useState(() => getConfiguredApiOrigin())

  if (!isCapacitorAndroid()) return null

  const save = () => {
    const normalized = normalizeApiOrigin(value)
    if (!normalized) {
      setError('Enter a valid origin such as https://dineflow.theunknownfish.com')
      return
    }
    const current = getConfiguredApiOrigin()
    if (current && current !== normalized && getStoredToken()) {
      setError('Sign out before switching backend servers so session tokens are never sent to another host.')
      return
    }
    const pairedNormalized = pairedServerUrl ? normalizeApiOrigin(pairedServerUrl) : null
    if (pairedNormalized && pairedNormalized !== normalized) {
      setError('Unpair the background print station before switching backend servers.')
      return
    }
    try {
      const stored = setConfiguredApiOrigin(normalized)
      setError(null)
      setValue(stored)
      setSavedOrigin(stored)
      onSaved?.(stored)
      toast.success('Server URL saved', { description: stored })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save server URL.')
    }
  }

  if (compact) {
    return (
      <details className="android-server-details">
        <summary>
          <Globe size={14} aria-hidden="true" />
          <span>Server: {savedOrigin || 'Not configured'}</span>
        </summary>
        <div className="android-server-body">
          <Input
            aria-label="DineFlow server URL"
            placeholder="https://dineflow.theunknownfish.com"
            value={value}
            onChange={(event) => {
              setValue(event.target.value)
              if (error) setError(null)
            }}
          />
          <Button type="button" variant="outline" size="sm" onClick={save}>
            <Check size={14} />
            Save
          </Button>
          {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
        </div>
      </details>
    )
  }

  return (
    <div className="print-bridge-section">
      <div className="print-bridge-section-head">
        <div>
          <h3><Globe size={15} aria-hidden="true" /> Backend server URL</h3>
          <p>DineFlow API origin used by both this screen and the background print service.</p>
        </div>
      </div>
      <div className="print-bridge-pair-bar">
        <Input
          aria-label="DineFlow server URL"
          placeholder="https://dineflow.theunknownfish.com"
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            if (error) setError(null)
          }}
        />
        <Button type="button" variant="outline" size="sm" onClick={save}>
          <Check size={14} />
          Save URL
        </Button>
      </div>
      {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
    </div>
  )
}
