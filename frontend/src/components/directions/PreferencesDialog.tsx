import type { CyclingPreferences, TransportMode } from '../../api/types'
import {
  CYCLING_DEFAULTS,
  CYCLING_FACTORS,
  cyclingLevelValue,
  cyclingValueLevel,
  type CyclingPreferenceKey,
} from '../../lib/cyclingPreferences'
import type { Factor, FactorKey, Weights } from '../../api/types'
import { FACTOR_TEXT, LEVELS } from '../../lib/factors'
import { btnPrimary, btnText } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'

interface PreferencesDialogProps {
  mode?: TransportMode
  cyclingPreferences?: CyclingPreferences
  savedCyclingPreferences?: CyclingPreferences
  onCyclingChange?: (preferences: CyclingPreferences, chosen?: (keyof CyclingPreferences)[]) => void
  cyclingTripChanges?: Partial<Record<CyclingPreferenceKey, number>>
  onRemoveCyclingTripChange?: (key: CyclingPreferenceKey) => void
  onReset?: () => void
  open: boolean
  onClose: () => void
  factors: Factor[]
  weights: Weights
  /** `chosen`: the factors the person set, even to the value they already had (all of them on Reset). */
  onChange: (w: Weights, chosen: FactorKey[]) => void
  /** A spoken request changed these walking factors for this trip only. Shown under each setting; Reset clears them too. */
  tripChanges?: Partial<Weights>
  onRemoveTripChange?: (key: FactorKey) => void
  onAvoidPlaces?: () => void
  avoidCount?: number
  isNight?: boolean
}

/** How much each comfort factor matters: four steps (0–3) per factor. */
export function PreferencesDialog({
  mode = 'walking',
  cyclingPreferences = CYCLING_DEFAULTS,
  savedCyclingPreferences = cyclingPreferences,
  onCyclingChange,
  cyclingTripChanges = {},
  onRemoveCyclingTripChange,
  onReset,
  open,
  onClose,
  factors,
  weights,
  onChange,
  tripChanges = {},
  onRemoveTripChange,
  isNight,
  onAvoidPlaces,
  avoidCount = 0,
}: PreferencesDialogProps) {
  const cycling = mode === 'cycling'
  // Reset is for the saved settings and for anything a spoken request changed for this trip.
  const canReset = cycling
    ? Object.keys(cyclingTripChanges).length > 0 ||
      Object.keys(CYCLING_DEFAULTS).some(
        (k) => savedCyclingPreferences[k as keyof CyclingPreferences] !== CYCLING_DEFAULTS[k as keyof CyclingPreferences],
      )
    : Object.keys(tripChanges).length > 0 || factors.some((f) => weights[f.key] !== f.default_weight)
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Preferences"
      description="The most comfortable route follows these (Balanced too, more gently). The fastest route stays the same."
    >
      <div className="space-y-5">
        {cycling
          ? CYCLING_FACTORS.map(({ key, label, hint }) => (
              <fieldset key={key}>
                <legend className="text-[15px] font-medium text-fg">{label}</legend>
                <p className="mb-2 text-[13px] text-muted">{hint}</p>
                <PreferenceLevels
                  label={label}
                  steps={[0, 1, 2, 3]}
                  value={cyclingValueLevel(cyclingPreferences[key])}
                  onChange={(level) =>
                    onCyclingChange?.({ ...savedCyclingPreferences, route_directness: 50, [key]: cyclingLevelValue(level) }, [
                      key,
                    ])
                  }
                />
                {cyclingTripChanges[key] !== undefined && (
                  <TripChangeChip
                    label={label}
                    level={LEVELS[cyclingValueLevel(cyclingTripChanges[key]!)]}
                    onUndo={() => onRemoveCyclingTripChange?.(key)}
                  />
                )}
              </fieldset>
            ))
          : factors.map((f) => {
              const friendly = FACTOR_TEXT[f.key] ?? { label: f.label, hint: f.description }
              const steps = Array.from({ length: f.max - f.min + 1 }, (_, i) => f.min + i)
              return (
                <fieldset key={f.key}>
                  <legend className="text-[15px] font-medium text-fg">
                    {friendly.label}
                    {f.default_weight === 0 && <span className="font-normal text-muted"> (optional)</span>}
                  </legend>
                  <p className="mb-2 text-[13px] text-muted">
                    {friendly.hint}
                    {f.key === 'lighting' && isNight === false && ' It’s daylight at your time, so this has no effect.'}
                  </p>
                  {/* Shows what this trip uses; choosing a level saves it and replaces the trip's change. */}
                  <PreferenceLevels
                    label={friendly.label}
                    steps={steps}
                    value={tripChanges[f.key] ?? weights[f.key]}
                    onChange={(v) => onChange({ ...weights, [f.key]: v }, [f.key])}
                  />
                  {tripChanges[f.key] !== undefined && (
                    <TripChangeChip
                      label={friendly.label}
                      level={LEVELS[tripChanges[f.key]!] ?? String(tripChanges[f.key])}
                      onUndo={() => onRemoveTripChange?.(f.key)}
                    />
                  )}
                </fieldset>
              )
            })}
        {onAvoidPlaces && (
          <button type="button" className={btnText} onClick={onAvoidPlaces}>
            Places to avoid ({avoidCount})
          </button>
        )}
        <p className="text-[13px] text-muted">Your choices stay on this device.</p>
        <div className="flex items-center justify-between">
          <button
            type="button"
            className={`${btnText} -ml-3`}
            disabled={!canReset}
            onClick={() => {
              if (onReset) {
                onReset()
              } else if (cycling) {
                onCyclingChange?.({ ...CYCLING_DEFAULTS }, Object.keys(CYCLING_DEFAULTS) as (keyof CyclingPreferences)[])
              } else {
                onChange(
                  Object.fromEntries(factors.map((f) => [f.key, f.default_weight])) as Weights,
                  factors.map((f) => f.key),
                )
              }
            }}
          >
            Reset
          </button>
          <button type="button" className={btnPrimary} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Dialog>
  )
}

/** A setting a spoken request changed for this trip only; tapping it goes back to the saved value. */
function TripChangeChip({ label, level, onUndo }: { label: string; level: string; onUndo: () => void }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={`${label} changed for this trip`}>
      <span className="text-[13px] text-muted">This trip:</span>
      <button
        type="button"
        className="inline-flex min-h-9 items-center gap-1 rounded-full bg-accent-soft pr-2 pl-3 text-[13px] font-medium text-fg transition-colors duration-150 hover:bg-surface-2"
        aria-label={`Undo for this trip: ${label}`}
        onClick={onUndo}
      >
        {level}
        <span className="text-muted" aria-hidden="true">
          ×
        </span>
      </button>
    </div>
  )
}

/** Shared walking/cycling controls retain the original walking styling and button behavior. */
function PreferenceLevels({
  label,
  steps,
  value,
  onChange,
}: {
  label: string
  steps: number[]
  value: number
  onChange: (value: number) => void
}) {
  return (
    <div className="grid grid-flow-col auto-cols-fr gap-1 rounded-full bg-surface-2 p-1" role="radiogroup" aria-label={label}>
      {steps.map((v) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={`min-h-11 rounded-full px-1 text-[14px] font-medium transition-colors duration-150 ${
            value === v ? 'bg-surface text-fg shadow-panel' : 'text-muted hover:text-fg'
          }`}
        >
          {LEVELS[v] ?? String(v)}
        </button>
      ))}
    </div>
  )
}
