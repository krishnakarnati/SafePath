import type { ReactNode } from 'react'

/** Small banner floating over the top of the map (pick mode, errors, ...). */
export function MapNotice({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' }) {
  return (
    <div
      role="status"
      className={`pointer-events-auto flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium shadow-panel ${
        tone === 'warn' ? 'border-warn/40 bg-warn-soft text-warn' : 'border-line bg-surface text-fg'
      }`}
    >
      {children}
    </div>
  )
}
