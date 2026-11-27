import type { ReactNode } from 'react'
import type { Bounds, LatLng } from '../../api/types'
import { useMapsAvailable } from '../../lib/mapsAvailable'
import type { PlaceValue } from '../../lib/places'
import { Logo } from '../layout/Logo'
import { iconButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'
import { PlaceSearch, PlaceSearchUnavailable } from './PlaceSearch'

interface SearchPillProps {
  value: PlaceValue | null
  onChange: (v: PlaceValue | null) => void
  biasCenter: LatLng
  bounds: Bounds | null
  menu: ReactNode
  /** Starts a spoken request; absent when the server can't read them or there's no microphone. */
  onAsk?: () => void
  /** Phone: the pill is a button that opens the search screen, instead of a search box of its own. */
  onOpen?: () => void
  /** Phone: the account button, beside the microphone. */
  account?: ReactNode
}

// The search box shows focus as a ring around the whole pill, like the stop fields. Only the box does: the mic and ⋯
// have outlines of their own, and on Android a tap focuses them.
const PILL_INPUT = 'h-12 w-full bg-transparent text-base text-fg placeholder:text-muted focus:outline-hidden'

/** Idle state: one search pill ("Where to?") with the SafePath mark, the microphone, the account (phone) and the ⋯ menu. */
export function SearchPill({ value, onChange, biasCenter, bounds, menu, onAsk, onOpen, account }: SearchPillProps) {
  const mapsAvailable = useMapsAvailable()
  return (
    <div className="pointer-events-auto flex h-12 items-center gap-2 rounded-full bg-surface pr-0.5 pl-2.5 shadow-float has-[input:focus]:ring-2 has-[input:focus]:ring-accent/30">
      <Logo size={30} />
      <div className="min-w-0 flex-1">
        {onOpen ? (
          <button
            type="button"
            className="flex h-12 w-full items-center text-left text-base text-muted"
            onClick={onOpen}
            aria-label="Search for a destination"
          >
            Where to?
          </button>
        ) : mapsAvailable ? (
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
      {onAsk && (
        <button
          type="button"
          className={`${iconButton} text-accent-strong`}
          aria-label="Control SafePath by voice"
          title="Control SafePath by voice"
          onClick={onAsk}
        >
          <Icon name="mic" size={20} />
        </button>
      )}
      {account}
      {menu}
    </div>
  )
}
