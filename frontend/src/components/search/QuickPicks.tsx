import { PRESETS, type Preset } from '../../lib/places'
import { chip } from '../ui/buttons'

/** Horizontally scrollable row of popular places. */
export function QuickPicks({
  onPick,
  label = 'Popular places',
  onFocus,
  onBlur,
}: {
  onPick: (p: Preset) => void
  label?: string
  onFocus?: () => void
  onBlur?: () => void
}) {
  return (
    <div
      data-quick-picks
      role="group"
      aria-label={label}
      // Room at either end for a chip's focus ring, which the row clips, also when focus scrolls a chip into view.
      className="no-scrollbar pointer-events-auto -mx-1 flex scroll-px-1 gap-2 overflow-x-auto px-1 py-1"
    >
      {PRESETS.map((p) => (
        <button
          key={p.id}
          type="button"
          className={chip}
          title={p.label}
          onFocus={(e) => {
            // The browser leaves a chip that's partly past the row's edge where it is. Nearest scrolls nothing that already
            // shows all of it, so the page doesn't move sideways.
            e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            onFocus?.()
          }}
          onBlur={(e) => {
            if (!e.currentTarget.parentElement?.contains(e.relatedTarget)) onBlur?.()
          }}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onPick(p)}
        >
          {p.short}
        </button>
      ))}
    </div>
  )
}
