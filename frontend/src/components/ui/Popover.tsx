import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

type Placement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end'

interface PopoverProps {
  /** Accessible name of the popover panel. */
  label: string
  trigger: (p: { open: boolean; toggle: () => void; controls: string }) => ReactNode
  children: (close: () => void) => ReactNode
  placement?: Placement
  className?: string
  /** Classes for the wrapper around trigger + panel (e.g. margins, min-w-0 for truncation). */
  wrapperClassName?: string
}

const PLACEMENT: Record<Placement, string> = {
  'bottom-start': 'left-0 top-full mt-2 origin-top-left',
  'bottom-end': 'right-0 top-full mt-2 origin-top-right',
  'top-start': 'left-0 bottom-full mb-2 origin-bottom-left',
  'top-end': 'right-0 bottom-full mb-2 origin-bottom-right',
}

/** Small anchored panel (menus, layer toggles). Closes on outside click and Escape. */
export function Popover({
  label,
  trigger,
  children,
  placement = 'bottom-end',
  className = '',
  wrapperClassName = '',
}: PopoverProps) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={ref} className={`pointer-events-auto relative ${wrapperClassName}`}>
      {trigger({ open, toggle: () => setOpen((o) => !o), controls: id })}
      {open && (
        <div
          id={id}
          role="dialog"
          aria-label={label}
          className={`absolute z-40 min-w-56 rounded-2xl bg-surface p-2 text-fg shadow-float ${PLACEMENT[placement]} ${className}`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  )
}
