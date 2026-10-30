import { useState, type ReactNode } from 'react'
import type { Bounds, LatLng } from '../../api/types'
import { useMapsAvailable } from '../../lib/mapsAvailable'
import { MAX_TRIP_STOPS, type PlaceValue, type TripStop } from '../../lib/places'
import { PlaceSearch, PlaceSearchUnavailable } from '../search/PlaceSearch'
import { btnText, iconButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'

/** Stable stop ID, shared by autocomplete, map picking and reorder controls. */
export type Field = string

interface DirectionsFieldsProps {
  stops: TripStop[]
  onChange: (field: Field, v: PlaceValue | null) => void
  onAdd: () => void
  onRemove: (id: string) => void
  onReorder: (from: string, to: string) => void
  onSwap: () => void
  onBack: () => void
  pickMode: Field | null
  onPickMode: (f: Field | null) => void
  onLocate: () => void
  locating: boolean
  locateError: string | null
  focusStart: boolean
  focusStop: string | null
  onFocusStop: (id: string) => void
  onBlurStop?: (id: string) => void
  biasCenter: LatLng
  bounds: Bounds | null
  menu?: ReactNode
}

const FIELD_INPUT = 'h-11 w-full bg-transparent px-2 text-[15px] text-fg placeholder:text-muted focus:outline-none'
const fieldIcon = `${iconButton} h-11 w-9 rounded-xl`

export function DirectionsFields(props: DirectionsFieldsProps) {
  const { stops, onChange, pickMode, onPickMode } = props
  const mapsAvailable = useMapsAvailable()
  const [announcement, setAnnouncement] = useState('')
  const reorder = (from: string, to: string) => {
    props.onReorder(from, to)
    setAnnouncement(`Stop moved to position ${stops.findIndex((s) => s.id === to)}.`)
  }

  return (
    <div>
      <div className="flex items-center gap-1">
        <button type="button" className={iconButton} onClick={props.onBack} aria-label="Back to search">
          <Icon name="back" size={20} />
        </button>
        <span className="flex-1 text-[15px] font-semibold">Walking directions</span>
        <button type="button" className={iconButton} onClick={props.onSwap} aria-label="Reverse trip" title="Reverse trip">
          <Icon name="swap" size={20} />
        </button>
        {props.menu}
      </div>
      <ol className="no-scrollbar max-h-[40dvh] space-y-2 overflow-y-auto px-1 pb-1">
        {stops.map((stop, index) => {
          const start = index === 0
          const name = start ? 'Start' : `Stop ${index}`
          return (
            <li key={stop.id} className="flex items-center gap-1">
              <span className="w-6 shrink-0 text-center text-[13px] font-semibold text-muted" aria-hidden="true">
                {start ? '○' : index}
              </span>
              <div className="flex min-w-0 flex-1 items-center rounded-xl bg-surface-2 focus-within:ring-2 focus-within:ring-accent/30">
                <div className="min-w-0 flex-1">
                  {mapsAvailable ? (
                    <PlaceSearch
                      label={name}
                      placeholder={start ? 'Choose start' : 'Choose a stop'}
                      value={stop.place}
                      onChange={(v) => onChange(stop.id, v)}
                      biasCenter={props.biasCenter}
                      bounds={props.bounds}
                      inputClassName={FIELD_INPUT}
                      focusRequested={props.focusStop === stop.id || (start && props.focusStart && !stop.place)}
                      onFocus={() => props.onFocusStop(stop.id)}
                      onBlur={() => props.onBlurStop?.(stop.id)}
                    />
                  ) : (
                    <button
                      type="button"
                      className="w-full text-left"
                      onClick={() => props.onFocusStop(stop.id)}
                      onBlur={(e) => {
                        if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest('[data-quick-picks]')))
                          props.onBlurStop?.(stop.id)
                      }}
                      aria-label={`Select ${name.toLowerCase()} for quick picks`}
                    >
                      <PlaceSearchUnavailable
                        label={name}
                        value={stop.place}
                        className={FIELD_INPUT}
                        placeholder={props.focusStop === stop.id ? 'Pick a place below' : 'Choose a stop'}
                      />
                    </button>
                  )}
                </div>
                {start && (
                  <button
                    type="button"
                    className={fieldIcon}
                    onClick={props.onLocate}
                    disabled={props.locating}
                    aria-label="Use my location as the start"
                    title="Use my location"
                  >
                    <Icon name="myLocation" size={18} className={props.locating ? 'animate-pulse' : undefined} />
                  </button>
                )}
                {mapsAvailable && (
                  <button
                    type="button"
                    className={`${fieldIcon} ${pickMode === stop.id ? 'text-accent-strong' : ''}`}
                    onClick={() => onPickMode(pickMode === stop.id ? null : stop.id)}
                    aria-pressed={pickMode === stop.id}
                    aria-label={`Choose ${name.toLowerCase()} on the map`}
                    title="Choose on map"
                  >
                    <Icon name="pin" size={16} />
                  </button>
                )}
              </div>
              {!start && stops.length > 2 && (
                <div className="ml-1 flex h-11 shrink-0 items-center gap-1">
                  <div className="flex h-11 w-8 flex-col">
                    <button
                      type="button"
                      className="flex min-h-0 flex-1 items-center justify-center rounded text-muted hover:bg-surface-2 disabled:opacity-30"
                      disabled={index === 1}
                      onClick={() => reorder(stop.id, stops[index - 1].id)}
                      aria-label={`Move stop ${index} up`}
                    >
                      <Icon name="chevronUp" size={15} />
                    </button>
                    <button
                      type="button"
                      className="flex min-h-0 flex-1 items-center justify-center rounded text-muted hover:bg-surface-2 disabled:opacity-30"
                      disabled={index === stops.length - 1}
                      onClick={() => reorder(stop.id, stops[index + 1].id)}
                      aria-label={`Move stop ${index} down`}
                    >
                      <Icon name="chevronDown" size={15} />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="inline-flex h-11 w-9 shrink-0 items-center justify-center rounded-xl text-muted transition-colors hover:bg-surface-2 hover:text-fg"
                    onClick={() => props.onRemove(stop.id)}
                    aria-label={`Remove stop ${index}`}
                    title="Remove stop"
                  >
                    <Icon name="close" size={16} />
                  </button>
                </div>
              )}
            </li>
          )
        })}
      </ol>
      <div className="flex items-center justify-between pl-7">
        <button type="button" className={btnText} onClick={props.onAdd} disabled={stops.length >= MAX_TRIP_STOPS}>
          <Icon name="plus" size={17} /> Add stop
        </button>
        {stops.length >= MAX_TRIP_STOPS && <span className="text-xs text-muted">Maximum 7 locations</span>}
      </div>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
      {props.locateError && <p className="mt-1 pl-7 text-[13px] text-danger">{props.locateError}</p>}
    </div>
  )
}
