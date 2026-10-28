import type { CSSProperties } from 'react'
import type { Factor, FactorKey, Weights } from '../../api/types'
import { btnGhost } from '../ui/buttons'

interface WeightSlidersProps {
  factors: Factor[]
  weights: Weights
  onChange: (w: Weights) => void
  isNight?: boolean
}

const LEVELS = ['Off', 'Low', 'Medium', 'High']

export function WeightSliders({ factors, weights, onChange, isNight }: WeightSlidersProps) {
  const isDefault = factors.every((f) => weights[f.key] === f.default_weight)
  const set = (key: FactorKey, v: number) => onChange({ ...weights, [key]: v })
  return (
    <section aria-labelledby="weights-heading" className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 id="weights-heading" className="text-sm font-semibold text-fg">
          What matters to you?
        </h2>
        <button
          type="button"
          className={btnGhost}
          disabled={isDefault}
          onClick={() => onChange(Object.fromEntries(factors.map((f) => [f.key, f.default_weight])) as Weights)}
        >
          Reset
        </button>
      </div>
      {factors.map((f) => {
        const v = weights[f.key]
        const id = `w-${f.key}`
        const pct = ((v - f.min) / Math.max(1, f.max - f.min)) * 100
        const level = LEVELS[Math.round(v)] ?? String(v)
        return (
          <div key={f.key}>
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={id} className="text-sm font-medium text-fg">
                {f.label}
                {f.default_weight === 0 && <span className="ml-1.5 text-xs font-normal text-muted">(optional)</span>}
              </label>
              <span className="text-xs font-semibold text-muted tabular-nums" aria-hidden="true">
                {level}
              </span>
            </div>
            <input
              id={id}
              type="range"
              className="sp-range"
              min={f.min}
              max={f.max}
              step={1}
              value={v}
              aria-valuetext={level}
              aria-describedby={`${id}-desc`}
              style={{ '--fill': `${pct}%` } as CSSProperties}
              onChange={(e) => set(f.key, Number(e.target.value))}
            />
            <p id={`${id}-desc`} className="-mt-0.5 text-xs text-muted">
              {f.description}
              {f.key === 'lighting' && isNight === false && ' (It is daylight at this time, so lighting has no effect.)'}
            </p>
          </div>
        )
      })}
    </section>
  )
}
