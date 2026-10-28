import { defaultDepartureAt, type Departure } from '../../lib/departure'
import { formatClock } from '../../lib/time'
import { input, label as labelCls } from '../ui/buttons'
import { Icon } from '../ui/Icon'

interface DepartureTimeProps {
  value: Departure
  onChange: (d: Departure) => void
  /** From the latest /route response. */
  night?: { isNight: boolean; sunrise: string; sunset: string } | null
}

export function DepartureTime({ value, onChange, night }: DepartureTimeProps) {
  return (
    <section aria-labelledby="time-heading" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 id="time-heading" className="text-sm font-semibold text-fg">
          When are you leaving?
        </h2>
        {night && <NightBadge {...night} />}
      </div>
      <div className="grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1" role="radiogroup" aria-label="Departure">
        {(['now', 'at'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={value.mode === mode}
            onClick={() => onChange(mode === 'now' ? { mode: 'now' } : value.mode === 'at' ? value : defaultDepartureAt())}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              value.mode === mode ? 'bg-surface text-fg shadow-sm' : 'text-muted hover:text-fg'
            }`}
          >
            {mode === 'now' ? 'Leave now' : 'Choose a time'}
          </button>
        ))}
      </div>
      {value.mode === 'at' && (
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={labelCls}>Date</span>
            <input
              type="date"
              className={input}
              value={value.date}
              onChange={(e) => e.target.value && onChange({ ...value, date: e.target.value })}
            />
          </label>
          <label className="block">
            <span className={labelCls}>Time</span>
            <input
              type="time"
              className={input}
              value={value.time}
              onChange={(e) => e.target.value && onChange({ ...value, time: e.target.value })}
            />
          </label>
          <p className="col-span-2 text-xs text-muted">Times are Waterloo local time (Eastern).</p>
        </div>
      )}
    </section>
  )
}

function NightBadge({ isNight, sunrise, sunset }: { isNight: boolean; sunrise: string; sunset: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${
        isNight ? 'bg-night-soft text-night' : 'bg-warn-soft text-warn'
      }`}
      title={`Sunrise ${formatClock(sunrise)} · Sunset ${formatClock(sunset)}`}
    >
      <Icon name={isNight ? 'moon' : 'sun'} size={14} />
      {isNight ? `After dark · sunrise ${formatClock(sunrise)}` : `Daylight · sunset ${formatClock(sunset)}`}
    </span>
  )
}
