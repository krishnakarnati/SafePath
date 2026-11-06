import type { ThemePreference } from '../../hooks/useTheme'
import { env } from '../../lib/env'
import { iconButton, menuItem } from '../ui/buttons'
import { Icon } from '../ui/Icon'
import { Popover } from '../ui/Popover'

interface AppMenuProps {
  theme: ThemePreference
  onTheme: (t: ThemePreference) => void
  onAbout: () => void
  onAvoidPlaces?: () => void
  /** Hide the link to the mode we're already in. */
  showStudyLink?: boolean
  showPlannerLink?: boolean
}

const THEMES: { key: ThemePreference; label: string }[] = [
  { key: 'system', label: 'System' },
  { key: 'light', label: 'Light' },
  { key: 'dark', label: 'Dark' },
]

/** The ⋯ menu: theme, user-study mode, About & data sources, privacy and terms. */
export function AppMenu({ theme, onTheme, onAbout, onAvoidPlaces, showStudyLink = true, showPlannerLink = false }: AppMenuProps) {
  return (
    <Popover
      label="Menu"
      placement="bottom-end"
      className="w-64"
      trigger={({ open, toggle, controls }) => (
        <button
          type="button"
          className={iconButton}
          aria-label="Menu"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={controls}
          onClick={toggle}
        >
          <Icon name="more" size={22} strokeWidth={3} />
        </button>
      )}
    >
      {(close) => (
        <div className="space-y-1">
          <p className="px-3 pt-2 pb-1 text-[13px] font-medium text-muted">Theme</p>
          <div className="mx-2 mb-2 grid grid-cols-3 gap-1 rounded-full bg-surface-2 p-1" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button
                key={t.key}
                type="button"
                role="radio"
                aria-checked={theme === t.key}
                onClick={() => onTheme(t.key)}
                className={`min-h-9 rounded-full text-sm font-medium transition-colors duration-150 ${
                  theme === t.key ? 'bg-surface text-fg shadow-panel' : 'text-muted hover:text-fg'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="border-t border-line pt-1">
            {onAvoidPlaces && (
              <button
                type="button"
                className={menuItem}
                onClick={() => {
                  close()
                  onAvoidPlaces()
                }}
              >
                Places to avoid
              </button>
            )}
            {showStudyLink && (
              <a href="#/study" className={menuItem} onClick={close}>
                User study mode
              </a>
            )}
            {showPlannerLink && (
              <a href="#/" className={menuItem} onClick={close}>
                Back to the route planner
              </a>
            )}
            <button
              type="button"
              className={menuItem}
              onClick={() => {
                close()
                onAbout()
              }}
            >
              About &amp; data sources
            </button>
            <div className="flex gap-1 px-1">
              <a href="/privacy.html" target="_blank" rel="noopener" className={`${menuItem} w-auto text-[13px] text-muted`}>
                Privacy
              </a>
              <a href="/terms.html" target="_blank" rel="noopener" className={`${menuItem} w-auto text-[13px] text-muted`}>
                Terms
              </a>
            </div>
          </div>
          {env.useMock && <p className="px-3 pb-1 text-[12px] text-warn">Using mock data (VITE_USE_MOCK)</p>}
        </div>
      )}
    </Popover>
  )
}
