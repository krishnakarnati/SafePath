import { useSyncExternalStore } from 'react'

/** Bottom-sheet snap points (phone). */
export type Snap = 'peek' | 'half' | 'full'

// Peek fits the selected-route summary (handle + three lines) so the map stays visible.
const FRACTION: Record<Snap, number> = { peek: 0.19, half: 0.55, full: 0.9 }
const MIN_PEEK = 156

export function useViewportHeight(): number {
  return useSyncExternalStore(
    (cb) => {
      window.addEventListener('resize', cb)
      return () => window.removeEventListener('resize', cb)
    },
    () => window.innerHeight,
    () => 800,
  )
}

export function snapHeight(snap: Snap, vh: number): number {
  return snap === 'peek' ? Math.max(MIN_PEEK, Math.round(vh * FRACTION.peek)) : Math.round(vh * FRACTION[snap])
}
