import { useId, useState } from 'react'
import type { AvoidancePolicy, Bounds, LatLng } from '../../api/types'
import { MAX_AVOID_NAME_LENGTH, type AvoidPlace } from '../../lib/avoidPlaces'
import { DEFAULT_AVOIDANCE } from '../../lib/avoidancePolicy'
import { useMapsAvailable } from '../../lib/mapsAvailable'
import type { PlaceValue } from '../../lib/places'
import { uuid } from '../../lib/session'
import { PlaceSearch } from '../search/PlaceSearch'
import { btnPrimary, btnSecondary, input } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'

export function AvoidPlacesDialog({
  open,
  onClose,
  places,
  onChange,
  center,
  bounds,
  policy = DEFAULT_AVOIDANCE,
}: {
  open: boolean
  onClose: () => void
  places: AvoidPlace[]
  onChange: (places: AvoidPlace[]) => void
  center: LatLng
  bounds: Bounds | null
  policy?: AvoidancePolicy
}) {
  const maps = useMapsAvailable()
  const id = useId()
  const [draft, setDraft] = useState<PlaceValue | null>(null)
  const [label, setLabel] = useState('')
  const [lat, setLat] = useState('')
  const [lng, setLng] = useState('')
  const [error, setError] = useState<string | null>(null)
  const reset = () => {
    setDraft(null)
    setLabel('')
    setLat('')
    setLng('')
    setError(null)
  }
  const close = () => {
    reset()
    onClose()
  }
  const pick = (place: PlaceValue | null) => {
    setDraft(place)
    setLat(place ? String(place.position.lat) : '')
    setLng(place ? String(place.position.lng) : '')
    setError(null)
  }
  const add = () => {
    const position = { lat: Number(lat), lng: Number(lng) }
    if (
      !lat.trim() ||
      !lng.trim() ||
      !Number.isFinite(position.lat) ||
      !Number.isFinite(position.lng) ||
      Math.abs(position.lat) > 90 ||
      Math.abs(position.lng) > 180
    ) {
      setError('Choose a place or enter valid coordinates.')
      return
    }
    if (label.trim().length > MAX_AVOID_NAME_LENGTH) {
      setError(`Keep the place name to ${MAX_AVOID_NAME_LENGTH} characters or fewer.`)
      return
    }
    if (
      places.some((p) => Math.abs(p.position.lat - position.lat) < 0.00001 && Math.abs(p.position.lng - position.lng) < 0.00001)
    ) {
      setError('That place is already in your list.')
      return
    }
    if (places.length >= policy.max_places) return
    onChange([
      ...places,
      { id: uuid(), label: label.trim() || 'Avoided place', labelSource: label.trim() ? 'user' : 'generic', position },
    ])
    reset()
  }
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Places to avoid"
      description={`The most comfortable route (and Balanced, under More options) stays at least ${policy.radius_m} m from these places. The fastest route ignores this list.`}
    >
      <div className="space-y-4">
        <p className="text-sm text-muted">
          If a start, destination or stop is too close, or no detour is possible, only the fastest route will be offered. Your
          list stays on this device.
        </p>
        {places.length ? (
          <ul className="space-y-2" aria-label="Avoided places">
            {places.map((p) => (
              <li key={p.id} className="flex items-center gap-3 rounded-xl bg-surface-2 p-3">
                <span className="min-w-0 flex-1 break-words text-sm">{p.label}</span>
                <button
                  type="button"
                  className={btnSecondary}
                  aria-label={`Remove ${p.label} from places to avoid`}
                  onClick={() => onChange(places.filter((item) => item.id !== p.id))}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No places added yet.</p>
        )}
        {places.length < policy.max_places ? (
          <div className="space-y-3 border-t border-line pt-4">
            {maps && (
              <PlaceSearch
                label="Search for a place to avoid"
                placeholder="Search for a place to avoid"
                value={draft}
                onChange={pick}
                biasCenter={center}
                bounds={bounds}
              />
            )}
            <label className="block text-sm" htmlFor={`${id}-name`}>
              Place name (optional)
              <input
                id={`${id}-name`}
                className={`${input} mt-1 w-full`}
                maxLength={MAX_AVOID_NAME_LENGTH}
                value={label}
                placeholder="A name for this place"
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <details open={maps ? undefined : true}>
              <summary className="cursor-pointer py-3 text-sm text-accent-strong focus-visible:rounded-xl">
                Enter coordinates
              </summary>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="text-sm">
                  Latitude
                  <input
                    type="number"
                    step="any"
                    min={-90}
                    max={90}
                    className={`${input} mt-1 w-full`}
                    value={lat}
                    onChange={(e) => {
                      setDraft(null)
                      setLat(e.target.value)
                    }}
                  />
                </label>
                <label className="text-sm">
                  Longitude
                  <input
                    type="number"
                    step="any"
                    min={-180}
                    max={180}
                    className={`${input} mt-1 w-full`}
                    value={lng}
                    onChange={(e) => {
                      setDraft(null)
                      setLng(e.target.value)
                    }}
                  />
                </label>
              </div>
            </details>
            {error && (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            )}
            <button type="button" className={btnSecondary} onClick={add}>
              Add place to avoid
            </button>
          </div>
        ) : (
          <p className="text-sm text-muted">Maximum {policy.max_places} places. Remove one to add another.</p>
        )}
        <div className="flex justify-end">
          <button type="button" className={btnPrimary} onClick={close}>
            Done
          </button>
        </div>
      </div>
    </Dialog>
  )
}
