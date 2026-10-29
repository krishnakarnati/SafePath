import type { ReactNode } from 'react'

/** Small banner floating over the top of the map (pick mode, errors, ...). */
export function MapNotice({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' }) {
  return (
    <div
      role="status"
      className={`pointer-events-auto flex min-h-11 items-center gap-2 rounded-full px-4 text-[14px] font-medium shadow-float ${
        tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-surface text-fg'
      }`}
    >
      {children}
    </div>
  )
}
