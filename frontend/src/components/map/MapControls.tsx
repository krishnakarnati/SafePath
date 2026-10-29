import { useMap } from '@vis.gl/react-google-maps'
import { useState } from 'react'
import type { LatLng } from '../../api/types'
import { mapButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'

/** Bottom-right stack: my location, then zoom in/out (replaces Google's default controls). */
export function MapControls({ onLocated }: { onLocated: (p: LatLng) => void }) {
  const map = useMap()
  const [locating, setLocating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const locate = () => {
    if (!('geolocation' in navigator)) {
      setError('Location is not available')
      return
    }
    setLocating(true)
    setError(null)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false)
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude }
        onLocated(p)
        map?.panTo(p)
        if ((map?.getZoom() ?? 0) < 15) map?.setZoom(16)
      },
      (err) => {
        setLocating(false)
        setError(err.code === err.PERMISSION_DENIED ? 'Location permission denied' : "Couldn't find you")
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    )
  }

  const zoom = (d: number) => map?.setZoom((map.getZoom() ?? 14) + d)

  return (
    <div className="flex flex-col items-end gap-3">
      {error && (
        <p role="status" className="pointer-events-auto rounded-full bg-surface px-3 py-1.5 text-[13px] text-fg shadow-float">
          {error}
        </p>
      )}
      <button
        type="button"
        className={mapButton}
        onClick={locate}
        aria-label="Show my location"
        title="My location"
        disabled={locating}
      >
        <Icon name="myLocation" size={20} className={locating ? 'animate-pulse text-accent' : undefined} />
      </button>
      <div className="pointer-events-auto flex flex-col overflow-hidden rounded-full bg-surface shadow-float">
        <button
          type="button"
          className="inline-flex h-11 w-11 items-center justify-center text-fg hover:bg-surface-2"
          onClick={() => zoom(1)}
          aria-label="Zoom in"
        >
          <Icon name="plus" size={20} />
        </button>
        <span className="mx-2.5 h-px bg-line" aria-hidden="true" />
        <button
          type="button"
          className="inline-flex h-11 w-11 items-center justify-center text-fg hover:bg-surface-2"
          onClick={() => zoom(-1)}
          aria-label="Zoom out"
        >
          <Icon name="minus" size={20} />
        </button>
      </div>
    </div>
  )
}
