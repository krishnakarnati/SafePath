import type { ReactNode } from 'react'

/** Floating rounded surface used for the desktop panel and phone top cards. */
export function PanelCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`pointer-events-auto rounded-2xl bg-surface text-fg shadow-float ${className}`}>{children}</div>
}
