import { FACTOR_KEYS, type FactorKey, type Weights } from '../../api/types'
import { FACTOR_TEXT, LEVELS } from '../../lib/factors'
import { Icon } from '../ui/Icon'

/** Preferences a spoken request changed for this trip only (saved Preferences stay as they are). Tap one to undo it. */
export function TripChanges({ changes, onRemove }: { changes: Partial<Weights>; onRemove: (key: FactorKey) => void }) {
  const keys = FACTOR_KEYS.filter((k) => changes[k] !== undefined)
  if (!keys.length) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-1" role="group" aria-label="Changed for this trip">
      <span className="text-[13px] text-muted">This trip:</span>
      {keys.map((k) => (
        <button
          key={k}
          type="button"
          className="inline-flex min-h-9 items-center gap-1 rounded-full bg-accent-soft pr-2 pl-3 text-[13px] font-medium text-fg transition-colors duration-150 hover:bg-surface-2"
          aria-label={`Undo for this trip: ${FACTOR_TEXT[k].label}, ${LEVELS[changes[k]!]}`}
          onClick={() => onRemove(k)}
        >
          {FACTOR_TEXT[k].label}: {LEVELS[changes[k]!]}
          <Icon name="close" size={14} className="text-muted" />
        </button>
      ))}
    </div>
  )
}
