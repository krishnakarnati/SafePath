import { useState, type ReactNode } from 'react'
import type { Bounds, LatLng, TransportMode } from '../../api/types'
import type { Departure } from '../../lib/departure'
import { useMapsAvailable } from '../../lib/mapsAvailable'
import { MAX_TRIP_STOPS, PRESETS, type PlaceValue, type Preset, type TripStop } from '../../lib/places'
import { useCoveredBottom } from '../../lib/sheet'
import { DepartureOptions } from '../directions/TripOptions'
import { iconButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'
import { PlaceSearch, PlaceSearchUnavailable } from './PlaceSearch'
import { AREA_MESSAGES } from '../../lib/serviceArea'

interface SearchScreenProps {
  stops: TripStop[]
  /** The field a pick from the list fills: the one last focused, else the next one to fill. */
  active: string
  onActive: (id: string) => void
  onChange: (id: string, place: PlaceValue | null) => void
  onPreset: (preset: Preset) => void
  /** "Your location" for the active field. */
  onLocate: () => void
  locating: boolean
  locateError: string | null
  /** "Choose on map" for the active field. */
  onPickOnMap: () => void
  onAdd: () => void
  onRemove: (id: string) => void
  onReorder: (from: string, to: string) => void
  onSwap: () => void
  onBack: () => void
  onPreferences: () => void
  preferencesChanged: boolean
  /** Walk or Cycle, chosen ahead: the trip opens on these routes. */
  mode: TransportMode
  onMode: (mode: TransportMode) => void
  departure: Departure
  onDeparture: (d: Departure) => void
  night: { isNight: boolean; sunrise: string; sunset: string } | null
  biasCenter: LatLng
  bounds: Bounds | null
  /** Shown above the list, like what a spoken request couldn't fill in. */
  notice?: ReactNode
}

// 16px text, as in every field: iPhones zoom into smaller ones.
const FIELD_INPUT = 'h-11 w-full bg-transparent pr-3 text-base text-ellipsis placeholder:text-muted focus:outline-hidden'
const ROW =
  'flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left transition-colors duration-150 hover:bg-surface-2 disabled:opacity-60'
const ROW_ICON = 'flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-2 text-muted'
const ACTION =
  'inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line px-3 text-sm font-medium text-fg transition-colors duration-150 hover:bg-surface-2 disabled:opacity-45'
// The arrows and remove button of a stop between start and destination: 44px each, side by side.
const STOP_BUTTON =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted transition-colors duration-150 hover:bg-surface-2 hover:text-fg disabled:opacity-30'

/**
 * Phone: choosing the trip's places takes the whole screen, as in map apps. The fields are at the top, and below them
 * your location, the map and popular places, or Google's suggestions while typing. Picking fills the active field.
 */
export function SearchScreen(props: SearchScreenProps) {
  const { stops, active } = props
  const mapsAvailable = useMapsAvailable()
  // Under an on-screen keyboard, the list ends with room for the part of the screen it covers, so the last places can
  // still be scrolled into view. (What shows through Safari's see-through bars there is the page's, see PlannerPage.)
  const [screen, setScreen] = useState<HTMLElement | null>(null)
  const keyboard = useCoveredBottom(screen)
  const last = stops.length - 1
  const twoPlaces = stops.length === 2
  const activeIndex = Math.max(
    0,
    stops.findIndex((s) => s.id === active),
  )
  const activeName = activeIndex === 0 ? 'the start' : activeIndex === last ? 'the destination' : `stop ${activeIndex}`

  const swap = (
    <button type="button" className={iconButton} onClick={props.onSwap} aria-label="Reverse trip" title="Reverse trip">
      <Icon name="swap" size={20} />
    </button>
  )

  return (
    <section ref={setScreen} aria-label="Choose places" className="fixed inset-0 z-20 flex flex-col bg-surface text-fg">
      <div className="flex gap-1 px-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button type="button" className={`${iconButton} mt-0.5`} onClick={props.onBack} aria-label="Back">
          <Icon name="back" size={20} />
        </button>
        {/* Room on every side for the active field's ring. */}
        <ol className="min-w-0 flex-1 space-y-2 p-0.5">
          {stops.map((stop, index) => {
            const start = index === 0
            const end = index === last
            const name = start ? 'Start' : `Stop ${index}`
            const isActive = stop.id === active
            return (
              // Suggestions drop down under this row, across the whole screen (data-place-field).
              <li key={stop.id} data-place-field className="flex items-center gap-1">
                <div
                  className={`flex min-w-0 flex-1 items-center rounded-xl pl-3 transition-colors duration-150 ${
                    isActive ? 'bg-surface ring-2 ring-accent' : 'bg-surface-2'
                  }`}
                >
                  <span aria-hidden="true" className="w-12 shrink-0 text-[13px] text-muted">
                    {start ? 'From' : end ? 'To' : `Stop ${index}`}
                  </span>
                  <div className="min-w-0 flex-1">
                    {mapsAvailable ? (
                      <PlaceSearch
                        label={name}
                        placeholder={start ? 'Choose start' : 'Where to?'}
                        value={stop.place}
                        onChange={(v) => props.onChange(stop.id, v)}
                        biasCenter={props.biasCenter}
                        bounds={props.bounds}
                        inputClassName={`${FIELD_INPUT} ${stop.place?.source === 'gps' ? 'text-accent-strong' : 'text-fg'}`}
                        focusRequested={isActive}
                        onFocus={() => props.onActive(stop.id)}
                      />
                    ) : (
                      <button
                        type="button"
                        className="w-full text-left focus:outline-hidden"
                        onClick={() => props.onActive(stop.id)}
                        aria-label={`Select ${name.toLowerCase()} for the places below`}
                      >
                        <PlaceSearchUnavailable
                          label={name}
                          value={stop.place}
                          className={FIELD_INPUT}
                          placeholder={start ? 'Choose start' : 'Where to?'}
                        />
                      </button>
                    )}
                  </div>
                </div>
                {twoPlaces ? null : start ? (
                  swap
                ) : end ? (
                  // Lines the destination up with the start, which has Reverse beside it.
                  <span className="w-11 shrink-0" />
                ) : (
                  <span className="flex shrink-0">
                    <button
                      type="button"
                      className={STOP_BUTTON}
                      disabled={index === 1}
                      onClick={() => props.onReorder(stop.id, stops[index - 1].id)}
                      aria-label={`Move stop ${index} up`}
                    >
                      <Icon name="chevronUp" size={16} />
                    </button>
                    <button
                      type="button"
                      className={STOP_BUTTON}
                      disabled={index === last - 1}
                      onClick={() => props.onReorder(stop.id, stops[index + 1].id)}
                      aria-label={`Move stop ${index} down`}
                    >
                      <Icon name="chevronDown" size={16} />
                    </button>
                    <button
                      type="button"
                      className={STOP_BUTTON}
                      onClick={() => props.onRemove(stop.id)}
                      aria-label={`Remove stop ${index}`}
                      title="Remove stop"
                    >
                      <Icon name="close" size={16} />
                    </button>
                  </span>
                )}
              </li>
            )
          })}
        </ol>
        {twoPlaces && <div className="self-center">{swap}</div>}
      </div>
      {/* One row across the screen: Walk or Cycle (the routes the trip opens on), when to leave, another stop, and
          preferences at its end. The departure panel hangs from the whole row. */}
      <div className="px-4 py-3">
        <div className="relative flex items-center gap-1.5 [&>div]:static">
          <div role="radiogroup" aria-label="Transport mode" className="flex shrink-0 rounded-full border border-line p-0.5">
            {(['walking', 'cycling'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={props.mode === value}
                className={`min-h-[30px] rounded-full px-2 text-sm transition-colors duration-150 ${
                  props.mode === value
                    ? 'bg-accent-soft font-semibold text-accent-strong'
                    : 'font-medium text-muted hover:text-fg'
                }`}
                onClick={() => props.onMode(value)}
              >
                {value === 'walking' ? 'Walk' : 'Cycle'}
              </button>
            ))}
          </div>
          {/* Leave time and the new stop share what room is left, so the row has no gap. */}
          <DepartureOptions departure={props.departure} onDeparture={props.onDeparture} night={props.night} look="tile" />
          <button
            type="button"
            // Below 370px wide, a circle with the plus alone, leaving the room to the time to leave.
            className={`${ACTION} flex-auto justify-center max-[369px]:w-9 max-[369px]:flex-none max-[369px]:px-0`}
            onClick={props.onAdd}
            disabled={stops.length >= MAX_TRIP_STOPS}
            aria-label="Add stop"
            title={stops.length >= MAX_TRIP_STOPS ? `Maximum ${MAX_TRIP_STOPS} locations` : 'Add stop'}
          >
            <Icon name="plus" size={16} className="shrink-0" />
            <span className="max-[369px]:sr-only">Stop</span>
          </button>
          {/* A circle of its own: the pill's side padding would squeeze the icon. */}
          <button
            type="button"
            className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line text-fg transition-colors duration-150 hover:bg-surface-2"
            onClick={props.onPreferences}
            aria-label={props.preferencesChanged ? 'Preferences (customised)' : 'Preferences'}
            title="Preferences"
          >
            <Icon name="tune" size={20} className="shrink-0" />
            {props.preferencesChanged && (
              <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-accent ring-2 ring-surface" />
            )}
          </button>
        </div>
      </div>
      {props.locateError && (
        <p className={`px-4 pb-3 text-[13px] ${props.locateError === AREA_MESSAGES.location ? 'text-muted' : 'text-danger'}`}>
          {props.locateError}
        </p>
      )}
      {/* While typing, Google's suggestions drop down under the field being typed in, over this list. */}
      <div
        className={`no-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-line ${
          keyboard ? '' : 'pb-[env(safe-area-inset-bottom)]'
        }`}
        style={keyboard ? { paddingBottom: keyboard } : undefined}
      >
        {props.notice}
        <>
          <ul>
            <li>
              <button type="button" className={ROW} onClick={props.onLocate} disabled={props.locating}>
                <span className={`${ROW_ICON} bg-accent-soft text-accent-strong`}>
                  <Icon name="myLocation" size={18} className={props.locating ? 'animate-pulse' : undefined} />
                </span>
                <span className="text-[15px] font-medium text-accent-strong">
                  {props.locating ? 'Finding your location…' : 'Your location'}
                  <span className="sr-only"> as {activeName}</span>
                </span>
              </button>
            </li>
            {mapsAvailable && (
              <li>
                <button type="button" className={ROW} onClick={props.onPickOnMap}>
                  <span className={ROW_ICON}>
                    <Icon name="pin" size={18} />
                  </span>
                  <span className="text-[15px] text-fg">
                    Choose on map<span className="sr-only"> for {activeName}</span>
                  </span>
                </button>
              </li>
            )}
          </ul>
          <h2 className="px-4 pt-4 pb-1 text-[13px] font-medium text-muted">Popular places</h2>
          <ul>
            {PRESETS.map((p) => (
              <li key={p.id}>
                <button type="button" className={ROW} onClick={() => props.onPreset(p)}>
                  <span className={ROW_ICON}>
                    <Icon name="pin" size={18} />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-[15px] text-fg">{p.label}</span>
                    <span className="block text-[13px] text-muted">{p.town}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      </div>
    </section>
  )
}
