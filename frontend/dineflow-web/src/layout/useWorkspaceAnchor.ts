import { useEffect, useRef } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'

/** A shortcut can point below content that isn't rendered until the first request finishes. */
export function useWorkspaceAnchor(loading: boolean) {
  const { hash, key } = useLocation()
  const navigation = useNavigationType()
  const last = useRef<{ hash: string; key: string } | null>(null)

  useEffect(() => {
    if (!hash) {
      last.current = null
      return
    }

    // A refresh or a filter change may resize the page. Only follow explicit navigation.
    if (loading || last.current?.key === key || (navigation === 'REPLACE' && last.current?.hash === hash)) {
      return
    }

    const frame = requestAnimationFrame(() => {
      last.current = { hash, key }
      const target = document.getElementById(hash.slice(1))
      target?.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        block: 'start',
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [hash, key, loading, navigation])
}
