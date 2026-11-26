import { useSyncExternalStore } from 'react'

/** Bottom-sheet snap points (phone). */
export type Snap = 'peek' | 'half' | 'full'

// Peek fits the selected-route summary (handle + three lines) so the map stays visible.
const FRACTION: Record<Snap, number> = { peek: 0.19, half: 0.55, full: 0.9 }
const MIN_PEEK = 156

/** The part of the window people can see: on phones, the part above the on-screen keyboard. */
export function visibleViewport(): { top: number; height: number } {
  const view = window.visualViewport
  return view ? { top: view.offsetTop, height: view.height } : { top: 0, height: window.innerHeight }
}

/** Calls `onChange` when the visible part resizes or moves (keyboard, rotation, browser bars); returns the unsubscribe. */
export function onViewportChange(onChange: () => void): () => void {
  const view = window.visualViewport
  window.addEventListener('resize', onChange)
  view?.addEventListener('resize', onChange)
  view?.addEventListener('scroll', onChange)
  return () => {
    window.removeEventListener('resize', onChange)
    view?.removeEventListener('resize', onChange)
    view?.removeEventListener('scroll', onChange)
  }
}

/** The window's height above an on-screen keyboard, in page pixels: pinch-zooming doesn't change it. */
export function useViewportHeight(): number {
  return useSyncExternalStore(
    onViewportChange,
    () => {
      const view = window.visualViewport
      // The visible part shrinks as the page is zoomed in, but the sheet is laid out in the page, not in that view.
      return view ? Math.round(view.height * view.scale) : window.innerHeight
    },
    () => 800,
  )
}

/**
 * How much of `element`'s bottom is out of sight under an on-screen keyboard, in page pixels: 0 without one, and while
 * pinch-zoomed. From where the element ends, as browsers differ: Safari on iOS 26 ends a fixed element above the
 * keyboard, older ones run it on under it.
 */
export function useCoveredBottom(element: HTMLElement | null): number {
  return useSyncExternalStore(
    onViewportChange,
    () => {
      const view = window.visualViewport
      if (!element || !view || view.scale > 1.01) return 0
      return Math.max(0, Math.round(element.getBoundingClientRect().bottom - view.offsetTop - view.height))
    },
    () => 0,
  )
}

export function snapHeight(snap: Snap, vh: number): number {
  return snap === 'peek' ? Math.max(MIN_PEEK, Math.round(vh * FRACTION.peek)) : Math.round(vh * FRACTION[snap])
}
