import type { ReactNode } from 'react'
import type { Bounds, LatLng } from '../../api/types'
import { useMapsAvailable } from '../../lib/mapsAvailable'
import type { PlaceValue } from '../../lib/places'
import { PlaceSearch, PlaceSearchUnavailable } from '../search/PlaceSearch'
import { iconButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'

export type Field = 'origin' | 'destination'

interface DirectionsFieldsProps {
  origin: PlaceValue | null
  destination: PlaceValue | null
  onChange: (field: Field, v: PlaceValue | null) => void
  onSwap: () => void
  onBack: () => void
  pickMode: Field | null
  onPickMode: (f: Field | null) => void
  onLocate: () => void
  locating: boolean
  locateError: string | null
  /** Focus the start field ("Choose start") when the start is still empty. */
  focusStart: boolean
  biasCenter: LatLng
  bounds: Bounds | null
  /** The ⋯ menu, top-right of the card. */
  menu?: ReactNode
}

const FIELD_INPUT = 'h-11 w-full bg-transparent pl-3 text-[15px] text-fg placeholder:text-muted focus:outline-none'
const fieldIcon = `${iconButton} h-11 w-10 rounded-xl`

/** Back arrow, stacked From/To fields with small actions, and a swap button. */
export function DirectionsFields(props: DirectionsFieldsProps) {
  const { origin, destination, onChange, onSwap, onBack, pickMode, onPickMode, onLocate, locating, locateError } = props
  const mapsAvailable = useMapsAvailable()

  const field = (f: Field, value: PlaceValue | null) => {
    const isOrigin = f === 'origin'
    const name = isOrigin ? 'Start' : 'Destination'
    return (
      <div className="flex items-center rounded-xl bg-surface-2 focus-within:ring-2 focus-within:ring-accent/30">
        <div className="min-w-0 flex-1">
          {mapsAvailable ? (
            <PlaceSearch
              label={name}
              placeholder={isOrigin ? 'Choose start' : 'Choose destination'}
              value={value}
              onChange={(v) => onChange(f, v)}
              biasCenter={props.biasCenter}
              bounds={props.bounds}
              inputClassName={FIELD_INPUT}
              focusRequested={isOrigin && props.focusStart && !value}
            />
          ) : (
            <PlaceSearchUnavailable
              label={name}
              value={value}
              className={FIELD_INPUT}
              placeholder={isOrigin ? 'Choose start (quick picks)' : 'Choose destination'}
            />
          )}
        </div>
        {isOrigin && (
          <button
            type="button"
            className={fieldIcon}
            onClick={onLocate}
            disabled={locating}
            aria-label="Use my location as the start"
            title="Use my location"
          >
            <Icon name="myLocation" size={18} className={locating ? 'animate-pulse' : undefined} />
          </button>
        )}
        {mapsAvailable && (
          <button
            type="button"
            className={`${fieldIcon} ${pickMode === f ? 'bg-accent-soft text-accent-strong' : ''}`}
            onClick={() => onPickMode(pickMode === f ? null : f)}
            aria-pressed={pickMode === f}
            aria-label={`Choose ${name.toLowerCase()} on the map`}
            title="Choose on map"
          >
            <Icon name="pin" size={18} />
          </button>
        )}
      </div>
    )
  }

  return (
    <div>
      <div className="flex items-start gap-1">
        <button type="button" className={iconButton} onClick={onBack} aria-label="Back to search">
          <Icon name="back" size={20} />
        </button>
        <div className="flex min-w-0 flex-1 gap-2">
          <div aria-hidden="true" className="flex w-3 flex-col items-center pt-[18px]">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-muted" />
            <span className="my-1 h-9 border-l-2 border-dotted border-line" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#c2410c]" />
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            {field('origin', origin)}
            {field('destination', destination)}
          </div>
        </div>
        <div className="flex flex-col items-center">
          {props.menu ?? <span className="h-11 w-11" aria-hidden="true" />}
          <button
            type="button"
            className={`${iconButton} mt-1`}
            onClick={onSwap}
            disabled={!origin && !destination}
            aria-label="Swap start and destination"
            title="Swap"
          >
            <Icon name="swap" size={20} />
          </button>
        </div>
      </div>
      {locateError && <p className="mt-1 pl-14 text-[13px] text-danger">{locateError}</p>}
    </div>
  )
}
