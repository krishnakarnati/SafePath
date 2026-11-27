import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useBackClose } from '../../hooks/useBackClose'
import { onViewportChange, visibleViewport } from '../../lib/sheet'

type Placement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end'

interface PopoverProps {
  /** Accessible name of the popover panel. */
  label: string
  trigger: (p: { open: boolean; toggle: () => void; controls: string }) => ReactNode
  children: (close: () => void) => ReactNode
  placement?: Placement
  className?: string
  /** Optional controlled state for opening a popover from another app control. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Classes for the wrapper around trigger + panel (e.g. margins, min-w-0 for truncation). */
  wrapperClassName?: string
}

const PLACEMENT: Record<Placement, string> = {
  'bottom-start': 'left-0 top-full mt-2 origin-top-left',
  'bottom-end': 'right-0 top-full mt-2 origin-top-right',
  'top-start': 'left-0 bottom-full mb-2 origin-bottom-left',
  'top-end': 'right-0 bottom-full mb-2 origin-bottom-right',
}
const FLIP: Record<Placement, Placement> = {
  'bottom-start': 'top-start',
  'bottom-end': 'top-end',
  'top-start': 'bottom-start',
  'top-end': 'bottom-end',
}

/** The status bar's and home indicator's height (iPhone), from a probe element: only CSS can read env(). */
function safeArea(): { top: number; bottom: number } {
  const probe = document.createElement('div')
  probe.style.cssText =
    'position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)'
  document.body.append(probe)
  const style = window.getComputedStyle(probe)
  const insets = { top: parseFloat(style.paddingTop) || 0, bottom: parseFloat(style.paddingBottom) || 0 }
  probe.remove()
  return insets
}

/**
 * Room for the panel above and below the trigger, in the visible part of the window (above an on-screen keyboard),
 * clear of the status bar and home indicator, and inside anything that clips it, like the phone sheet's list. Leaves
 * the 8px gap to the trigger and 12px at the edge.
 */
function room(anchor: HTMLElement): { above: number; below: number } {
  const view = visibleViewport()
  const inset = safeArea()
  let top = view.top + inset.top
  let bottom = view.top + view.height - inset.bottom
  for (let el = anchor.parentElement; el; el = el.parentElement) {
    if (window.getComputedStyle(el).overflowY === 'visible') continue
    const r = el.getBoundingClientRect()
    top = Math.max(top, r.top)
    bottom = Math.min(bottom, r.bottom)
  }
  const r = anchor.getBoundingClientRect()
  return { above: Math.round(r.top - top - 20), below: Math.round(bottom - r.bottom - 20) }
}

/** Small anchored panel (menus, layer toggles). Closes on a press outside it, Escape and Back. */
export function Popover({
  label,
  trigger,
  children,
  placement = 'bottom-end',
  className = '',
  open: controlledOpen,
  onOpenChange,
  wrapperClassName = '',
}: PopoverProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const setOpen = useCallback(
    (next: boolean | ((previous: boolean) => boolean)) => {
      const value = typeof next === 'function' ? next(open) : next
      if (controlledOpen === undefined) setInternalOpen(value)
      onOpenChange?.(value)
    },
    [controlledOpen, onOpenChange, open],
  )
  // The press on the cover that closed the popover isn't over yet.
  const [closing, setClosing] = useState(false)
  const covered = open || closing
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const cover = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  // Where the open panel goes, and how tall it can be before it scrolls; measured afresh each time it opens.
  const [fit, setFit] = useState<{ placement: Placement; maxHeight: number } | null>(null)
  if (!open && fit) setFit(null)
  // Whether it's taller than that. Only then does it scroll, and only up and down: a scrolling panel clips sideways too.
  const [scrolls, setScrolls] = useState(false)
  useBackClose(open, () => setOpen(false))

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      // Back to the button that opened it, so the keyboard carries on from there rather than from the top of the page.
      ref.current?.querySelector('button')?.focus()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, setOpen])

  // On a small phone, under a tall From/To card, the panel opens the other way when it doesn't fit and there's more room
  // there (decided as it opens, so it doesn't jump), and scrolls when it's still too tall. It keeps at least 120px.
  useLayoutEffect(() => {
    const el = panel.current
    const anchor = ref.current
    if (!open || !el || !anchor) return
    let side: Placement | undefined
    const place = () => {
      const { above, below } = room(anchor)
      if (!side) {
        const [here, there] = placement.startsWith('bottom') ? [below, above] : [above, below]
        side = el.scrollHeight > here && there > here ? FLIP[placement] : placement
      }
      setFit({ placement: side, maxHeight: Math.max(120, side.startsWith('bottom') ? below : above) })
    }
    place()
    return onViewportChange(place)
  }, [open, placement])

  // When its room changes, and whenever what's in it renders: rows come and go while it's open (a date and time, the
  // heatmap switch).
  useLayoutEffect(() => {
    setScrolls(!!fit && !!panel.current && panel.current.scrollHeight > fit.maxHeight)
  }, [fit, children])

  // A tap's click comes once the cover is gone, and would land on the map: cancelling its touchstart means there's none
  // (and the page doesn't pan or zoom). React listens to touchstart and wheel passively, so these can't be React props.
  useEffect(() => {
    const el = cover.current
    if (!el) return
    const cancel = (e: TouchEvent) => e.preventDefault()
    // A wheel turn, trackpad scroll or pinch closes it too, and that one goes no further (no map zoom, no page zoom).
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      setOpen(false)
    }
    // Chrome on Android moves a tap on something it doesn't treat as tappable onto the nearest thing it does, like an item
    // in the panel. A click listener of its own makes the cover count, so the tap stays here.
    const noop = () => {}
    el.addEventListener('touchstart', cancel, { passive: false })
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('click', noop)
    return () => {
      el.removeEventListener('touchstart', cancel)
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('click', noop)
    }
  }, [covered, setOpen])

  return (
    <div ref={ref} className={`pointer-events-auto relative ${wrapperClassName}`}>
      {trigger({ open, toggle: () => setOpen((o) => !o), controls: id })}
      {/* Takes the whole press that closes the popover, tap or drag, so none of it reaches what's below (the map, the phone
          sheet, a business panel): the popover closes as the press starts, and the cover stays until it ends. */}
      {covered && (
        <div
          ref={cover}
          aria-hidden="true"
          className="fixed inset-0 z-40"
          onPointerDown={(e) => {
            setOpen(false)
            setClosing(true)
            // Its pointerup comes here even when a mouse is let go outside the window.
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerUp={() => setClosing(false)}
          onPointerCancel={() => setClosing(false)}
        />
      )}
      {open && (
        <div
          ref={panel}
          id={id}
          role="dialog"
          aria-label={label}
          className={`absolute z-40 min-w-56 rounded-2xl bg-surface p-2 text-fg shadow-float ${scrolls ? 'overflow-x-hidden overflow-y-auto overscroll-contain' : ''} ${PLACEMENT[fit?.placement ?? placement]} ${className}`}
          style={fit ? { maxHeight: fit.maxHeight } : undefined}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  )
}
