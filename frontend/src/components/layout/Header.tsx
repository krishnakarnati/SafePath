import type { ReactNode } from 'react'
import type { ThemePreference } from '../../hooks/useTheme'
import { env } from '../../lib/env'
import { iconButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'

interface HeaderProps {
  theme: ThemePreference
  onCycleTheme: () => void
  subtitle?: string
  actions?: ReactNode
}

export function Logo() {
  return (
    <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true" className="shrink-0">
      <rect width="32" height="32" rx="9" className="fill-accent" />
      <path d="M9 23c2-6 5-4 7-8s5-5 7-6" fill="none" stroke="#fde68a" strokeWidth="3" strokeLinecap="round" />
      <circle cx="9" cy="23" r="2.5" fill="#fff" />
      <circle cx="23" cy="9" r="2.5" fill="#fff" />
    </svg>
  )
}

export function Header({
  theme,
  onCycleTheme,
  subtitle = 'Comfort routing · Waterloo Region',
  actions,
}: HeaderProps) {
  const themeLabel = theme === 'system' ? 'Theme: system' : theme === 'light' ? 'Theme: light' : 'Theme: dark'
  return (
    <header className="flex items-center gap-3">
      <Logo />
      <div className="min-w-0 flex-1">
        <h1 className="flex items-center gap-2 text-base leading-tight font-bold text-fg">
          SafePath
          {env.useMock && (
            <span
              className="rounded-full bg-warn-soft px-2 py-0.5 text-[10px] font-semibold tracking-wide text-warn uppercase"
              title="VITE_USE_MOCK=true: data comes from local fixtures"
            >
              Mock data
            </span>
          )}
        </h1>
        <p className="truncate text-xs text-muted">{subtitle}</p>
      </div>
      {actions}
      <button
        type="button"
        className={iconButton}
        onClick={onCycleTheme}
        aria-label={`${themeLabel}. Change theme`}
        title={themeLabel}
      >
        <Icon name={theme === 'system' ? 'system' : theme === 'light' ? 'sun' : 'moon'} />
      </button>
    </header>
  )
}
