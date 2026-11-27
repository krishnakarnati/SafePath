import type { CyclingPreferenceKey } from '../../lib/cyclingPreferences'
import { CYCLING_FACTORS, cyclingValueLevel } from '../../lib/cyclingPreferences'
import { LEVELS } from '../../lib/factors'
import { Icon } from '../ui/Icon'

/** Temporary cycling settings for this route. Tap one to restore that setting to its saved value. */
export function TripCyclingChanges({
  changes,
  onRemove,
}: {
  changes: Partial<Record<CyclingPreferenceKey, number>>
  onRemove: (key: CyclingPreferenceKey) => void
}) {
  const changed = CYCLING_FACTORS.filter(({ key }) => changes[key] !== undefined)
  if (!changed.length) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-1" role="group" aria-label="Changed for this trip">
      <span className="text-[13px] text-muted">This trip:</span>
      {changed.map(({ key, label }) => (
        <button
          key={key}
          type="button"
          className="inline-flex min-h-9 items-center gap-1 rounded-full bg-accent-soft pr-2 pl-3 text-[13px] font-medium text-fg transition-colors duration-150 hover:bg-surface-2"
          aria-label={`Undo for this trip: ${label}, ${LEVELS[cyclingValueLevel(changes[key]!)]}`}
          onClick={() => onRemove(key)}
        >
          {label}: {LEVELS[cyclingValueLevel(changes[key]!)]}
          <Icon name="close" size={14} className="text-muted" />
        </button>
      ))}
    </div>
  )
}
