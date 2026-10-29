import { PRESETS, type Preset } from '../../lib/places'
import { chip } from '../ui/buttons'

/** Horizontally scrollable row of popular places. */
export function QuickPicks({ onPick, label = 'Popular places' }: { onPick: (p: Preset) => void; label?: string }) {
  return (
    <div role="group" aria-label={label} className="no-scrollbar pointer-events-auto -mx-1 flex gap-2 overflow-x-auto px-1 py-1">
      {PRESETS.map((p) => (
        <button key={p.id} type="button" className={chip} title={p.label} onClick={() => onPick(p)}>
          {p.short}
        </button>
      ))}
    </div>
  )
}
