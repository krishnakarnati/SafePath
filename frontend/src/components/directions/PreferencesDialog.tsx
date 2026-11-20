import type { Factor, FactorKey, Weights } from '../../api/types'
import { FACTOR_TEXT, LEVELS } from '../../lib/factors'
import { btnPrimary, btnText } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'

interface PreferencesDialogProps {
  open: boolean
  onClose: () => void
  factors: Factor[]
  weights: Weights
  /** `chosen`: the factors the person set, even to the value they already had (all of them on Reset). */
  onChange: (w: Weights, chosen: FactorKey[]) => void
  /** A spoken request changed some factors for this trip only; Reset clears those too. */
  tripChanged?: boolean
  onAvoidPlaces?: () => void
  avoidCount?: number
  isNight?: boolean
}

/** How much each comfort factor matters: four steps (0–3) per factor. */
export function PreferencesDialog({
  open,
  onClose,
  factors,
  weights,
  onChange,
  tripChanged = false,
  isNight,
  onAvoidPlaces,
  avoidCount = 0,
}: PreferencesDialogProps) {
  const canReset = tripChanged || factors.some((f) => weights[f.key] !== f.default_weight)
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Preferences"
      description="The most comfortable route follows these (Balanced too, more gently). The fastest route stays the same."
    >
      <div className="space-y-5">
        {factors.map((f) => {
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
              <div
                className="grid grid-flow-col auto-cols-fr gap-1 rounded-full bg-surface-2 p-1"
                role="radiogroup"
                aria-label={friendly.label}
              >
                {steps.map((v) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={weights[f.key] === v}
                    onClick={() => onChange({ ...weights, [f.key]: v }, [f.key])}
                    className={`min-h-10 rounded-full px-1 text-[14px] font-medium transition-colors duration-150 ${
                      weights[f.key] === v ? 'bg-surface text-fg shadow-panel' : 'text-muted hover:text-fg'
                    }`}
                  >
                    {LEVELS[v] ?? String(v)}
                  </button>
                ))}
              </div>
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
            onClick={() =>
              onChange(
                Object.fromEntries(factors.map((f) => [f.key, f.default_weight])) as Weights,
                factors.map((f) => f.key),
              )
            }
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
