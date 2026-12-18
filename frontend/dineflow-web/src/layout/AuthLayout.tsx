import { ArrowLeft } from 'lucide-react'
import type { ReactNode } from 'react'
import { BrandLogo } from '../components/BrandLogo'
import { ThemePicker } from '../components/ThemePicker'
import { Button } from '../components/ui/button'
import '../styles/auth.css'

type AuthLayoutProps = {
  children: ReactNode
  onBack?: () => void
  compact?: boolean
}

export function AuthLayout({ children, onBack, compact }: AuthLayoutProps) {
  return (
    <main className={compact ? 'login-screen auth-compact' : 'login-screen auth-split'}>
      {!compact && (
        <aside aria-hidden="true" className="auth-illustration">
          <p>From kitchen<br /><em>to table.</em></p>
        </aside>
      )}
      <div className="auth-pane">
        <div className="auth-bar">
          <BrandLogo />
          {onBack && (
            <Button type="button" variant="ghost" onClick={onBack}>
              <ArrowLeft /> Back
            </Button>
          )}
          {!compact && <ThemePicker />}
        </div>
        {children}
      </div>
    </main>
  )
}
