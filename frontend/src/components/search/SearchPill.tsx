import type { ReactNode } from 'react'
import type { Bounds, LatLng } from '../../api/types'
import { useMapsAvailable } from '../../lib/mapsAvailable'
import type { PlaceValue } from '../../lib/places'
import { Logo } from '../layout/Logo'
import { PlaceSearch, PlaceSearchUnavailable } from './PlaceSearch'

interface SearchPillProps {
  value: PlaceValue | null
  onChange: (v: PlaceValue | null) => void
  biasCenter: LatLng
  bounds: Bounds | null
  menu: ReactNode
}

const PILL_INPUT = 'h-12 w-full bg-transparent text-base text-fg placeholder:text-muted focus:outline-none'

/** Idle state: one search pill ("Where to?") with the SafePath mark and the ⋯ menu. */
export function SearchPill({ value, onChange, biasCenter, bounds, menu }: SearchPillProps) {
  const mapsAvailable = useMapsAvailable()
  return (
    <div className="pointer-events-auto flex h-12 items-center gap-2 rounded-full bg-surface pr-0.5 pl-2.5 shadow-float">
      <Logo size={30} />
      <div className="min-w-0 flex-1">
        {mapsAvailable ? (
          <PlaceSearch
            label="Search for a destination"
            placeholder="Where to?"
            value={value}
            onChange={onChange}
            biasCenter={biasCenter}
            bounds={bounds}
            inputClassName={PILL_INPUT}
          />
        ) : (
          <PlaceSearchUnavailable
            label="Destination"
            value={value}
            className={PILL_INPUT}
            placeholder="Where to? (pick a place below)"
          />
        )}
      </div>
      {menu}
    </div>
  )
}
