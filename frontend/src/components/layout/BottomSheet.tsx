import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { snapHeight, useViewportHeight, type Snap } from '../../lib/sheet'

interface BottomSheetProps {
  snap: Snap
  onSnapChange: (s: Snap) => void
  /** Shown at the peek snap point (summary of the selected route). */
  peek: ReactNode
  children: ReactNode
  /** Current visible height in px (for positioning map controls above the sheet). */
  onHeightChange?: (px: number) => void
  label: string
}

/** Phone bottom sheet with three snap points; drag or tap the handle. */
export function BottomSheet({ snap, onSnapChange, peek, children, onHeightChange, label }: BottomSheetProps) {
  const vh = useViewportHeight()
  const [dragH, setDragH] = useState<number | null>(null)
  const drag = useRef<{ y: number; h: number; moved: boolean } | null>(null)
  const height = dragH ?? snapHeight(snap, vh)

  useEffect(() => {
    onHeightChange?.(height)
  }, [height, onHeightChange])

  const onPointerDown = (e: PointerEvent) => {
    drag.current = { y: e.clientY, h: height, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dy = e.clientY - d.y
    if (Math.abs(dy) > 6) d.moved = true
    if (d.moved) setDragH(Math.min(snapHeight('full', vh), Math.max(snapHeight('peek', vh) - 40, d.h - dy)))
  }
  const onPointerUp = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    if (!d.moved) {
      onSnapChange(snap === 'peek' ? 'half' : snap === 'half' ? 'full' : 'half')
    } else {
      const h = dragH ?? height
      const nearest = (['peek', 'half', 'full'] as Snap[]).reduce((best, s) =>
        Math.abs(snapHeight(s, vh) - h) < Math.abs(snapHeight(best, vh) - h) ? s : best,
      )
      onSnapChange(nearest)
    }
    setDragH(null)
  }

  return (
    <section
      aria-label={label}
      className={`absolute inset-x-0 bottom-0 z-20 flex flex-col rounded-t-[1.25rem] bg-surface shadow-float ${
        dragH === null ? 'transition-[height] duration-200 ease-out' : ''
      }`}
      style={{ height }}
    >
      <div
        role="button"
        tabIndex={0}
        aria-label={snap === 'full' ? 'Make panel smaller' : 'Make panel bigger'}
        aria-expanded={snap !== 'peek'}
        className="flex h-6 shrink-0 cursor-grab touch-none items-center justify-center"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onSnapChange(snap === 'peek' ? 'half' : snap === 'half' ? 'full' : 'peek')
          }
        }}
      >
        <span className="h-1 w-9 rounded-full bg-line" />
      </div>
      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {snap === 'peek' && dragH === null ? peek : children}
      </div>
    </section>
  )
}
