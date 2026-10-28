import { useState } from 'react'
import type { Bounds, LatLng } from '../../api/types'
import { useMapsAvailable } from '../../lib/mapsAvailable'
import { PRESETS, type PlaceValue } from '../../lib/places'
import { chip, iconButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'
import { PlaceSearch, PlaceSearchUnavailable } from './PlaceSearch'

export type Field = 'origin' | 'destination'

interface TripPlannerProps {
  origin: PlaceValue | null
  destination: PlaceValue | null
  onChange: (field: Field, value: PlaceValue | null) => void
  onSwap: () => void
  pickMode: Field | null
  onPickModeChange: (mode: Field | null) => void
  biasCenter: LatLng
  /** Service-area bounds from /config; restricts place search to Waterloo Region. */
  bounds: Bounds | null
}

export function TripPlanner({
  origin,
  destination,
  onChange,
  onSwap,
  pickMode,
  onPickModeChange,
  biasCenter,
  bounds,
}: TripPlannerProps) {
  const mapsAvailable = useMapsAvailable()
  const [focused, setFocused] = useState<Field | null>(null)
  const [geoState, setGeoState] = useState<'idle' | 'locating' | 'error'>('idle')
  const [geoError, setGeoError] = useState<string | null>(null)

  const target: Field = focused ?? (!origin ? 'origin' : 'destination')

  function locateMe() {
    if (!('geolocation' in navigator)) {
      setGeoState('error')
      setGeoError('Location is not available in this browser.')
      return
    }
    setGeoState('locating')
    setGeoError(null)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeoState('idle')
        onChange('origin', {
          position: { lat: pos.coords.latitude, lng: pos.coords.longitude },
          label: 'My location',
          source: 'gps',
        })
      },
      (err) => {
        setGeoState('error')
        setGeoError(err.code === err.PERMISSION_DENIED ? 'Location permission was denied.' : "Couldn't get your location.")
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    )
  }

  const row = (field: Field, value: PlaceValue | null) => {
    const isOrigin = field === 'origin'
    const label = isOrigin ? 'Start' : 'Destination'
    return (
      <div
        className={`flex items-center gap-2 rounded-2xl p-1 ${target === field ? 'bg-surface-2' : ''}`}
        onFocusCapture={() => setFocused(field)}
      >
        <span
          aria-hidden="true"
          className={
            isOrigin
              ? 'ml-2 h-3 w-3 shrink-0 rounded-full border-2 border-white bg-accent ring-1 ring-black/30'
              : 'ml-2 h-3 w-3 shrink-0 rounded-sm bg-[#c2410c] ring-1 ring-black/30'
          }
        />
        <div className="min-w-0 flex-1">
          {mapsAvailable ? (
            <PlaceSearch
              label={label}
              placeholder={isOrigin ? 'Start: search a place or address' : 'Destination: search a place'}
              value={value}
              onChange={(v) => {
                onChange(field, v)
                // Once a field is filled, quick picks move on to the other (empty) one.
                if (v) setFocused(null)
              }}
              biasCenter={biasCenter}
              bounds={bounds}
            />
          ) : (
            <PlaceSearchUnavailable label={label} value={value} />
          )}
        </div>
        {mapsAvailable && (
          <button
            type="button"
            className={`${iconButton} ${pickMode === field ? 'bg-accent text-accent-fg hover:bg-accent hover:text-accent-fg' : ''}`}
            aria-pressed={pickMode === field}
            aria-label={`Choose ${label.toLowerCase()} on the map`}
            title="Choose on map"
            onClick={() => onPickModeChange(pickMode === field ? null : field)}
          >
            <Icon name="pin" />
          </button>
        )}
      </div>
    )
  }

  return (
    <section aria-labelledby="trip-heading" className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 id="trip-heading" className="text-sm font-semibold text-fg">
          Where are you walking?
        </h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className={iconButton}
            onClick={locateMe}
            aria-label="Use my location as the start"
            title="Use my location"
            disabled={geoState === 'locating'}
          >
            <Icon name="locate" className={geoState === 'locating' ? 'animate-pulse' : undefined} />
          </button>
          <button
            type="button"
            className={iconButton}
            onClick={onSwap}
            aria-label="Swap start and destination"
            title="Swap"
            disabled={!origin && !destination}
          >
            <Icon name="swap" />
          </button>
        </div>
      </div>

      {row('origin', origin)}
      {row('destination', destination)}
      {geoError && <p className="px-2 text-xs text-danger">{geoError}</p>}

      <div className="pt-1">
        <p className="mb-1.5 px-1 text-xs text-muted">
          Quick picks set the <span className="font-semibold text-fg">{target === 'origin' ? 'start' : 'destination'}</span>
          {mapsAvailable ? ' · or tap the map' : ''}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={chip}
              title={p.label}
              onClick={() => {
                onChange(target, { position: p.position, label: p.label, source: 'preset' })
                setFocused(target === 'origin' ? 'destination' : null)
              }}
            >
              {p.short}
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}
