import { useState, type ReactNode } from 'react'
import { useIsDesktop } from '../../hooks/useMediaQuery'
import { Icon } from '../ui/Icon'

type SheetState = 'peek' | 'half' | 'full'

interface ResponsiveShellProps {
  header: ReactNode
  panel: ReactNode
  map: ReactNode
  /** One-line summary shown in the collapsed phone sheet. */
  peek?: ReactNode
}

const SHEET_HEIGHT: Record<SheetState, string> = {
  peek: 'h-[11.5rem]',
  half: 'h-[52dvh]',
  full: 'h-[88dvh]',
}

/** Desktop: sidebar + map. Phone: map with a bottom sheet (tap the handle to resize). */
export function ResponsiveShell({ header, panel, map, peek }: ResponsiveShellProps) {
  const desktop = useIsDesktop()
  const [sheet, setSheet] = useState<SheetState>('half')

  if (desktop) {
    return (
      <div className="grid h-dvh grid-cols-[minmax(340px,410px)_1fr] bg-bg">
        <aside className="flex min-h-0 flex-col border-r border-line bg-surface">
          <div className="border-b border-line px-5 py-4">{header}</div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{panel}</div>
        </aside>
        <main className="relative min-h-0">{map}</main>
      </div>
    )
  }

  const next: SheetState = sheet === 'peek' ? 'half' : sheet === 'half' ? 'full' : 'peek'
  return (
    <div className="flex h-dvh flex-col bg-bg">
      <main className="relative min-h-0 flex-1">{map}</main>
      <section
        aria-label="Route planner"
        className={`relative z-10 flex shrink-0 flex-col rounded-t-3xl border-t border-line bg-surface shadow-[0_-8px_24px_rgb(0_0_0/0.18)] transition-[height] duration-200 ${SHEET_HEIGHT[sheet]}`}
      >
        <button
          type="button"
          onClick={() => setSheet(next)}
          className="flex w-full flex-col items-center gap-1 pt-2 pb-1"
          aria-label={sheet === 'full' ? 'Collapse panel' : 'Expand panel'}
          aria-expanded={sheet !== 'peek'}
        >
          <span className="h-1.5 w-10 rounded-full bg-line" />
          <Icon name={sheet === 'full' ? 'chevronDown' : 'chevronUp'} size={14} className="text-muted" />
        </button>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {sheet === 'peek' && peek ? (
            <div className="space-y-3">
              {header}
              {peek}
            </div>
          ) : (
            <div className="space-y-4">
              {header}
              {panel}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
