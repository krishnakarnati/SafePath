import { useEffect, useId, useRef, type ReactNode } from 'react'
import { useBackClose } from '../../hooks/useBackClose'
import { iconButton } from './buttons'
import { Icon } from './Icon'

interface DialogProps {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  description?: string
  /** False while something must finish first: Esc, Back, the backdrop and × don't close it. */
  dismissible?: boolean
}

/** Modal built on the native <dialog> element (focus trapping, Esc or Back to close, backdrop). */
export function Dialog({ open, title, description, onClose, children, dismissible = true }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useBackClose(open, () => {
    if (dismissible) onClose()
  })

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (open && !el.open) el.showModal()
    if (!open && el.open) el.close()
  }, [open])

  return (
    // Clicking the backdrop (the <dialog> itself) closes it; Esc is handled natively.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={ref}
      className="sp-dialog"
      aria-labelledby={titleId}
      onCancel={(e) => {
        if (!dismissible) e.preventDefault()
      }}
      onClose={() => {
        if (dismissible) onClose()
        // Browsers may close anyway on a repeated Esc; keep it in step with `open`.
        else if (open) ref.current?.showModal()
      }}
      onClick={(e) => {
        if (dismissible && e.target === ref.current) onClose()
      }}
    >
      {open && (
        <div className="p-5 md:p-6">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 id={titleId} className="text-[19px] font-semibold">
                {title}
              </h2>
              {description && <p className="mt-1 text-[14px] text-muted">{description}</p>}
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={!dismissible}
              className={`${iconButton} -mt-2 -mr-2 disabled:opacity-45`}
              aria-label="Close"
            >
              <Icon name="close" />
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  )
}
