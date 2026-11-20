import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { snapHeight, useViewportHeight, type Snap } from '../../lib/sheet'

const SNAPS: Snap[] = ['peek', 'half', 'full']
/** px per ms: let go faster than this and the sheet goes on to the next snap point that way. */
const FLICK = 0.3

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

/** Phone bottom sheet with three snap points: drag it anywhere, or tap or drag its handle. */
export function BottomSheet({ snap, onSnapChange, peek, children, onHeightChange, label }: BottomSheetProps) {
  const vh = useViewportHeight()
  const [dragH, setDragH] = useState<number | null>(null)
  const drag = useRef<{ y: number; h: number; moved: boolean; trail: { y: number; t: number }[] } | null>(null)
  const sheet = useRef<HTMLElement>(null)
  const handle = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const height = dragH ?? snapHeight(snap, vh)
  // The route summary shows at peek, but while dragging the sheet shows everything.
  const summary = snap === 'peek' && dragH === null

  useEffect(() => {
    onHeightChange?.(height)
  }, [height, onHeightChange])

  const begin = (y: number) => {
    drag.current = { y, h: height, moved: false, trail: [{ y, t: performance.now() }] }
  }
  const move = (y: number) => {
    const d = drag.current
    if (!d) return
    const t = performance.now()
    d.trail = [...d.trail.filter((p) => t - p.t < 100), { y, t }]
    const dy = y - d.y
    if (Math.abs(dy) > 6) d.moved = true
    if (d.moved) setDragH(Math.min(snapHeight('full', vh), Math.max(snapHeight('peek', vh) - 40, d.h - dy)))
  }
  /** Settles a drag: a flick goes on to the next snap point its way, a slower one to the nearest. False for a tap. */
  const end = () => {
    const d = drag.current
    drag.current = null
    if (!d?.moved) return false
    const h = dragH ?? height
    // How fast the finger was going over its last tenth of a second; less than a frame of that is no speed to go by.
    const now = performance.now()
    const recent = d.trail.filter((p) => now - p.t < 100)
    const first = recent[0]
    const last = recent[recent.length - 1]
    const speed = recent.length > 1 && last.t - first.t >= 8 ? (last.y - first.y) / (last.t - first.t) : 0
    const nearest = SNAPS.reduce((best, s) => (Math.abs(snapHeight(s, vh) - h) < Math.abs(snapHeight(best, vh) - h) ? s : best))
    const up = SNAPS.find((s) => snapHeight(s, vh) > h + 1) ?? 'full'
    const down = SNAPS.findLast((s) => snapHeight(s, vh) < h - 1) ?? 'peek'
    onSnapChange(speed < -FLICK ? up : speed > FLICK ? down : nearest)
    setDragH(null)
    return true
  }

  const onPointerDown = (e: PointerEvent) => {
    begin(e.clientY)
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerUp = () => {
    if (drag.current && !end()) onSnapChange(snap === 'peek' ? 'half' : snap === 'half' ? 'full' : 'half')
  }

  // For the touch listeners below, which are added once.
  const latest = useRef({ snap, begin, move, end })
  useLayoutEffect(() => {
    latest.current = { snap, begin, move, end }
  })

  // A touch anywhere on the sheet drags it too, as in map apps: up or down below full height, and down from full height
  // once the list is back at its top. Otherwise the list scrolls, and a sideways move stays with what's under the finger.
  useEffect(() => {
    const el = sheet.current
    if (!el) return
    let clicksOffUntil = 0
    const onStart = (e: TouchEvent) => {
      const target = e.target as HTMLElement
      // The handle drags with its own pointer events. A menu's cover has taken this press (it cancels it), and fields and
      // menus in the sheet keep theirs.
      if (
        e.touches.length !== 1 ||
        e.defaultPrevented ||
        handle.current?.contains(target) ||
        target.closest('input, select, textarea, [contenteditable="true"], [role="dialog"], dialog')
      )
        return
      const start = e.touches[0]
      let mode: 'undecided' | 'sheet' | 'content' = 'undecided'
      const onMove = (m: TouchEvent) => {
        const at = [...m.touches].find((t) => t.identifier === start.identifier)
        if (!at || mode === 'content') return
        if (mode === 'undecided') {
          const dx = at.clientX - start.clientX
          const dy = at.clientY - start.clientY
          if (!dx && !dy) return
          const listAtTop = (content.current?.scrollTop ?? 0) <= 0
          if (Math.abs(dy) < Math.abs(dx) || (latest.current.snap === 'full' && !(dy > 0 && listAtTop))) {
            mode = 'content'
            return
          }
          mode = 'sheet'
          latest.current.begin(start.clientY)
        }
        m.preventDefault()
        latest.current.move(at.clientY)
      }
      const onEnd = () => {
        target.removeEventListener('touchmove', onMove)
        target.removeEventListener('touchend', onEnd)
        target.removeEventListener('touchcancel', onEnd)
        if (mode === 'sheet' && latest.current.end()) clicksOffUntil = performance.now() + 400
      }
      // On the touched element, not the sheet: as the sheet starts to move from peek, the summary makes way for the full
      // list, and once out of the page an element's touches no longer pass through the sheet.
      target.addEventListener('touchmove', onMove, { passive: false })
      target.addEventListener('touchend', onEnd)
      target.addEventListener('touchcancel', onEnd)
    }
    // Safari decides as a touch starts whether the page may stop it scrolling; a listener that could is how it knows.
    const mayCancel = () => {}
    // A drag that ends on a button doesn't press it.
    const onClick = (e: MouseEvent) => {
      if (performance.now() < clicksOffUntil) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', mayCancel, { passive: false })
    el.addEventListener('click', onClick, true)
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', mayCancel)
      el.removeEventListener('click', onClick, true)
    }
  }, [])

  return (
    <section
      ref={sheet}
      aria-label={label}
      // No z-index: coming after the map's top bar in the page is enough to cover it, and with no stacking context of its
      // own, a menu opened in the sheet (z-40) can show above the business panel.
      className={`absolute inset-x-0 bottom-0 flex flex-col rounded-t-[1.25rem] bg-surface shadow-float ${
        dragH === null ? 'transition-[height] duration-200 ease-out' : ''
      }`}
      style={{ height }}
    >
      <div
        ref={handle}
        role="button"
        tabIndex={0}
        aria-label={snap === 'full' ? 'Make panel smaller' : 'Make panel bigger'}
        aria-expanded={snap !== 'peek'}
        // 44px tall, except with the summary: 24px, so the summary fits (tapping the summary expands the sheet too, and on
        // a touch screen the whole sheet drags). It resizes as the content swaps, so nothing jumps; the bar stays put.
        // Its sides are the screen's edges, so its focus outline goes inside, along the sheet's rounded top. Rounded only
        // then, so the corners outside the curve still take a drag.
        className={`flex shrink-0 cursor-grab touch-none items-start justify-center pt-2.5 focus-visible:rounded-t-[1.25rem] focus-visible:-outline-offset-2 ${
          summary ? 'h-6' : 'h-11'
        }`}
        onPointerDown={onPointerDown}
        onPointerMove={(e) => move(e.clientY)}
        onPointerUp={onPointerUp}
        onPointerCancel={() => end()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onSnapChange(snap === 'peek' ? 'half' : snap === 'half' ? 'full' : 'peek')
          }
        }}
      >
        <span className="h-1 w-9 rounded-full bg-line" />
      </div>
      <div
        ref={content}
        className="no-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        {summary ? peek : children}
      </div>
    </section>
  )
}
