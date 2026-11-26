import type { TransportMode } from '../../api/types'
import { defaultDepartureAt, departureIso, type Departure } from '../../lib/departure'
import { formatClock, formatMonthDay, formatWeekday, torontoInputValues } from '../../lib/time'
import { input, label as labelCls, menuItem } from '../ui/buttons'
import { Icon } from '../ui/Icon'
import { Popover } from '../ui/Popover'

interface DepartureOptionsProps {
  departure: Departure
  onDeparture: (d: Departure) => void
  night: { isNight: boolean; sunrise: string; sunset: string } | null
}
interface TripOptionsProps {
  mode: TransportMode
  onMode: (mode: TransportMode) => void
  onPreferences: () => void
  preferencesChanged: boolean
}

/** "Leave now", "Leave 8:30 p.m." (today), "Sat 11:00 p.m." (this week) or "Nov 14, 11:00 p.m.". */
function departureLabel(d: Departure): string {
  if (d.mode === 'now') return 'Leave now'
  const iso = departureIso(d)
  if (!iso) return 'Leave at…'
  const today = torontoInputValues(new Date()).date
  const days = Math.round((Date.parse(`${d.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000)
  if (days === 0) return `Leave ${formatClock(iso)}`
  if (days > 0 && days < 7) return `${formatWeekday(iso)} ${formatClock(iso)}`
  return `${formatMonthDay(iso)}, ${formatClock(iso)}`
}

// The focus outline goes inside: in the phone sheet this row is the top of a scrolling list, which would cut it off.
const pillButton =
  'inline-flex min-h-11 items-center gap-1.5 rounded-full px-2.5 text-[14px] whitespace-nowrap font-medium text-fg transition-colors duration-150 hover:bg-surface-2 focus-visible:-outline-offset-2'

/** One compact row: transport mode and Preferences. Departure controls live inside Preferences. */
export function TripOptions({ mode, onMode, onPreferences, preferencesChanged }: TripOptionsProps) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="inline-flex rounded-full bg-surface-2 p-1" role="radiogroup" aria-label="Transport mode">
        {(['walking', 'cycling'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={mode === value}
            className={`min-h-11 rounded-full px-3 text-sm font-medium ${mode === value ? 'bg-surface text-fg shadow-panel' : 'text-muted'}`}
            onClick={() => onMode(value)}
          >
            {value === 'walking' ? 'Walking' : 'Cycling'}
          </button>
        ))}
      </div>
      <button
        type="button"
        className={`${pillButton} -mr-2.5 shrink-0`}
        onClick={onPreferences}
        aria-label={preferencesChanged ? 'Preferences (customised)' : 'Preferences'}
      >
        <span className="relative">
          <Icon name="tune" size={18} />
          {preferencesChanged && (
            <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent ring-2 ring-surface" />
          )}
        </span>
        Preferences
      </button>
    </div>
  )
}

/** Phone, over the map with the routes: Walk / Cycle and Preferences as floating pills. */
export function FloatingTripOptions({ mode, onMode, onPreferences, preferencesChanged }: TripOptionsProps) {
  return (
    <div className="pointer-events-auto flex min-w-0 items-center gap-2">
      <div
        className="inline-flex shrink-0 rounded-full bg-surface p-1 shadow-float"
        role="radiogroup"
        aria-label="Transport mode"
      >
        {(['walking', 'cycling'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={mode === value}
            // 36px tall in the 44px pill; the tap area reaches its edges.
            className={`relative min-h-9 rounded-full px-3.5 text-sm font-medium transition-colors duration-150 before:absolute before:inset-x-0 before:-inset-y-1 ${
              mode === value ? 'bg-accent-soft font-semibold text-accent-strong' : 'text-muted hover:text-fg'
            }`}
            onClick={() => onMode(value)}
          >
            {value === 'walking' ? 'Walk' : 'Cycle'}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-full bg-surface px-3.5 text-sm font-medium text-fg shadow-float transition-colors duration-150 hover:bg-surface-2"
        onClick={onPreferences}
        aria-label={preferencesChanged ? 'Preferences (customised)' : 'Preferences'}
      >
        <span className="relative shrink-0">
          <Icon name="tune" size={17} />
          {preferencesChanged && (
            <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent ring-2 ring-surface" />
          )}
        </span>
        {/* Under 360px wide only the icon has room, next to Walk / Cycle and the account button. */}
        <span className="truncate max-[359px]:sr-only">Preferences</span>
      </button>
    </div>
  )
}

function Radio({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex h-5 w-5 items-center justify-center rounded-full border-2 ${on ? 'border-accent' : 'border-line'}`}
    >
      {on && <span className="h-2.5 w-2.5 rounded-full bg-accent" />}
    </span>
  )
}

export function DepartureOptions({ departure, onDeparture, night }: DepartureOptionsProps) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Popover
        label="Departure time"
        placement="bottom-start"
        // On a phone it starts 6px in, under the pill, so on a 320px screen it narrows to end 12px from the other edge.
        className="w-80 max-w-[calc(100vw-18px)]"
        wrapperClassName="-ml-2.5 min-w-0"
        trigger={({ open, toggle, controls }) => (
          <button
            type="button"
            className={`${pillButton} max-w-full`}
            onClick={toggle}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={controls}
          >
            <span className="truncate">{departureLabel(departure)}</span>
            <Icon name="chevronDown" size={16} className="shrink-0 text-muted" />
          </button>
        )}
      >
        {(close) => (
          <div className="space-y-1" role="radiogroup" aria-label="Departure">
            <button
              type="button"
              role="radio"
              aria-checked={departure.mode === 'now'}
              className={menuItem}
              onClick={() => {
                onDeparture({ mode: 'now' })
                close()
              }}
            >
              <Radio on={departure.mode === 'now'} /> Leave now
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={departure.mode === 'at'}
              className={menuItem}
              onClick={() => departure.mode !== 'at' && onDeparture(defaultDepartureAt())}
            >
              <Radio on={departure.mode === 'at'} /> Leave at…
            </button>
            {/* Date and time side by side when each gets 9rem, room for any date and its icon in Chrome, else one under the
                  other (a 320px screen). Flush with the menu items: a 320px panel has just enough room for both. */}
            {departure.mode === 'at' && (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-2 pt-1 pb-2">
                <label className="block">
                  <span className={labelCls}>Date</span>
                  <input
                    type="date"
                    className={input}
                    value={departure.date}
                    onChange={(e) => e.target.value && onDeparture({ ...departure, date: e.target.value })}
                  />
                </label>
                <label className="block">
                  <span className={labelCls}>Time</span>
                  <input
                    type="time"
                    className={input}
                    value={departure.time}
                    onChange={(e) => e.target.value && onDeparture({ ...departure, time: e.target.value })}
                  />
                </label>
                {/* In line with the text in the fields and the Sunrise line. */}
                <p className="col-span-full px-3 text-[13px] text-muted">Waterloo Region time (Eastern)</p>
              </div>
            )}
            {night && (
              <p className="border-t border-line px-3 pt-2 pb-1 text-[13px] text-muted">
                Sunrise {formatClock(night.sunrise)} · Sunset {formatClock(night.sunset)}
              </p>
            )}
          </div>
        )}
      </Popover>
      {night?.isNight && (
        <span
          className="inline-flex shrink-0 items-center gap-1 text-[13px] whitespace-nowrap text-muted"
          title={`After dark · sunrise ${formatClock(night.sunrise)}`}
        >
          <Icon name="moon" size={14} className="text-night" />
          After dark
        </span>
      )}
    </div>
  )
}
