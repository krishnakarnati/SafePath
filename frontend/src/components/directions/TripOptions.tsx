import type { ReactNode } from 'react'
import type { TransportMode } from '../../api/types'
import { defaultDepartureAt, departureIso, type Departure } from '../../lib/departure'
import { formatClock, formatMonthDay, formatWeekday, torontoInputValues } from '../../lib/time'
import { input, menuItem } from '../ui/buttons'
import { Icon } from '../ui/Icon'
import { Popover } from '../ui/Popover'

interface DepartureOptionsProps {
  departure: Departure
  onDeparture: (d: Departure) => void
  night: { isNight: boolean; sunrise: string; sunset: string } | null
  /**
   * "tile", an outlined pill that fills what room the phone's search screen row has left; "bar", the clock, the time
   * and a chevron in the row with Walk / Cycle (a phone's route card, a computer's panel). Either way the panel hangs
   * from the row (positioned, with its own children static), as wide as the row.
   */
  look: 'tile' | 'bar'
}
interface TripOptionsProps {
  mode: TransportMode
  onMode: (mode: TransportMode) => void
  onPreferences: () => void
  onAsk?: () => void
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

// The focus outline goes inside, where a scrolling list's edge would cut it off.
const pillButton =
  'inline-flex min-h-11 items-center gap-1.5 rounded-full px-2.5 text-[14px] whitespace-nowrap font-medium text-fg transition-colors duration-150 hover:bg-surface-2 focus-visible:-outline-offset-2'

/**
 * Computer, under the trip's places: Walking / Cycling, when to leave (`departure`, a DepartureOptions with look="bar")
 * and Preferences at the end. The departure panel hangs from the whole row.
 */
export function TripOptions({
  mode,
  onMode,
  onPreferences,
  onAsk,
  preferencesChanged,
  departure,
}: TripOptionsProps & { departure: ReactNode }) {
  return (
    <div className="relative flex items-center gap-2 [&>div]:static">
      <div className="inline-flex shrink-0 rounded-full bg-surface-2 p-1" role="radiogroup" aria-label="Transport mode">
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
      {departure}
      <PreferencesButton onClick={onPreferences} changed={preferencesChanged} />
      {onAsk && <VoiceButton onClick={onAsk} />}
    </div>
  )
}

/**
 * Phone, in the trip's card over the map with the routes: Walk / Cycle, when to leave (`departure`, a DepartureOptions
 * with look="bar") and Preferences at the end. The departure panel hangs from the whole row.
 */
export function RouteTripOptions({
  mode,
  onMode,
  onPreferences,
  onAsk,
  preferencesChanged,
  departure,
}: TripOptionsProps & { departure: ReactNode }) {
  return (
    <div className="relative flex items-center gap-2 [&>div]:static">
      <div className="inline-flex shrink-0 rounded-xl bg-surface-2 p-1" role="radiogroup" aria-label="Transport mode">
        {(['walking', 'cycling'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={mode === value}
            className={`min-h-9 rounded-lg px-3 text-sm transition-colors duration-150 max-[359px]:px-2 ${
              mode === value ? 'bg-surface font-semibold text-fg shadow-panel' : 'font-medium text-muted hover:text-fg'
            }`}
            onClick={() => onMode(value)}
          >
            {value === 'walking' ? 'Walk' : 'Cycle'}
          </button>
        ))}
      </div>
      {departure}
      <PreferencesButton onClick={onPreferences} changed={preferencesChanged} />
      {onAsk && <VoiceButton onClick={onAsk} />}
    </div>
  )
}

function VoiceButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-accent-strong transition-colors duration-150 hover:bg-surface-2"
      onClick={onClick}
      aria-label="Control SafePath by voice"
      title="Control SafePath by voice"
    >
      <Icon name="mic" size={20} />
    </button>
  )
}

/** Preferences as a round icon at the end of the row, with a dot while they're changed from the defaults. */
function PreferencesButton({ onClick, changed }: { onClick: () => void; changed: boolean }) {
  return (
    <button
      type="button"
      className="relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-2 text-fg transition-colors duration-150 hover:bg-line"
      onClick={onClick}
      aria-label={changed ? 'Preferences (customised)' : 'Preferences'}
      title="Preferences"
    >
      <Icon name="tune" size={20} className="shrink-0" />
      {changed && <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-accent ring-2 ring-surface-2" />}
    </button>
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

export function DepartureOptions({ departure, onDeparture, night, look }: DepartureOptionsProps) {
  const tile = look === 'tile'
  const now = departure.mode === 'now'
  const full = departureLabel(departure)
  // In the row, a time set for today goes without "Leave" ("8:30 p.m.", like "Sat 11:00 p.m."), so it fits.
  const short = full.replace(/^Leave (?=\d)/, '')
  return (
    <Popover
      label="Departure time"
      placement="bottom-start"
      className="w-full"
      // As a tile it grows from its own width into what's left of the row; in a bar it takes that room outright.
      wrapperClassName={tile ? 'min-w-0 flex-auto' : 'min-w-0 flex-1'}
      trigger={({ open, toggle, controls }) => (
        <button
          type="button"
          className={
            tile
              ? 'inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-full border border-line px-2.5 max-[339px]:px-2 text-sm font-medium whitespace-nowrap text-fg transition-colors duration-150 hover:bg-surface-2'
              : `${pillButton} max-w-full`
          }
          onClick={toggle}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={controls}
          aria-label={full}
        >
          {/* The clock only while leaving now: a set time ("Thu 8:30 p.m.") needs the room, and reads as a time anyway.
              As a tile, from 400px wide, and "Now" alone under 340px; in a bar, from 360px wide, and the chevron from
              375px. */}
          {now && (
            <Icon
              name="clock"
              size={16}
              className={`shrink-0 ${tile ? 'max-[399px]:hidden' : 'text-muted max-[359px]:hidden'}`}
            />
          )}
          <span className={`truncate ${tile && now ? 'max-[339px]:hidden' : ''}`}>{short}</span>
          {tile && now && <span className="hidden max-[339px]:inline">Now</span>}
          {!tile && <Icon name="chevronDown" size={16} className="shrink-0 text-muted max-[374px]:hidden" />}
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
          {/* Date and time one under the other, each named before its field and lined up with the radios, as are the
              lines under them: side by side, a phone's panel is too narrow for an iPhone's date field. */}
          {departure.mode === 'at' && (
            <div className="space-y-2 pt-1 pb-2">
              <label className="flex items-center gap-3 pl-3">
                <span className="w-9 shrink-0 text-sm text-muted">Date</span>
                <input
                  type="date"
                  className={`${input} min-w-0 flex-1`}
                  value={departure.date}
                  onChange={(e) => e.target.value && onDeparture({ ...departure, date: e.target.value })}
                />
              </label>
              <label className="flex items-center gap-3 pl-3">
                <span className="w-9 shrink-0 text-sm text-muted">Time</span>
                <input
                  type="time"
                  className={`${input} min-w-0 flex-1`}
                  value={departure.time}
                  onChange={(e) => e.target.value && onDeparture({ ...departure, time: e.target.value })}
                />
              </label>
              <p className="px-3 text-[13px] text-muted">Waterloo Region time (Eastern)</p>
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
  )
}
