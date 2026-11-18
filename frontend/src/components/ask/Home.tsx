import { useEffect, useRef, useState } from 'react'
import type { Bounds, LatLng } from '../../api/types'
import { formatLatLng } from '../../lib/geo'
import { useMapsAvailable } from '../../lib/mapsAvailable'
import { PlaceSearch } from '../search/PlaceSearch'
import { btnPrimary, btnSecondary } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'
import { Icon } from '../ui/Icon'

/** Choose home: search for it, or use where you are now. Only the coordinates are kept, on this device. */
export function HomeForm({ onSave, center, bounds }: { onSave: (home: LatLng) => void; center: LatLng; bounds: Bounds | null }) {
  const maps = useMapsAvailable()
  const [locating, setLocating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Closing the dialog cancels: a location or search result that arrives afterwards is ignored.
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const save = (home: LatLng) => {
    if (live.current) onSave(home)
  }
  const locate = () => {
    if (!('geolocation' in navigator)) {
      setError('Location is not available in this browser.')
      return
    }
    setLocating(true)
    setError(null)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!live.current) return
        setLocating(false)
        save({ lat: pos.coords.latitude, lng: pos.coords.longitude })
      },
      (err) => {
        if (!live.current) return
        setLocating(false)
        setError(err.code === err.PERMISSION_DENIED ? 'Location permission was denied.' : "Couldn't get your location.")
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    )
  }
  return (
    <div className="space-y-3">
      {maps && (
        <PlaceSearch
          label="Search for your home"
          placeholder="Search for your home"
          value={null}
          onChange={(p) => p && save(p.position)}
          biasCenter={center}
          bounds={bounds}
        />
      )}
      <button type="button" className={btnSecondary} disabled={locating} onClick={locate}>
        <Icon name="locate" size={18} />
        {locating ? 'Finding you…' : "I'm at home now"}
      </button>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <p className="text-[13px] text-muted">
        Home stays on this device. When you ask for a walk, only the word “home” is sent, never where it is.
      </p>
    </div>
  )
}

/** Set, change or remove home (from the account menu). */
export function HomeDialog({
  open,
  onClose,
  home,
  onChange,
  center,
  bounds,
}: {
  open: boolean
  onClose: () => void
  home: LatLng | null
  onChange: (home: LatLng | null) => void
  center: LatLng
  bounds: Bounds | null
}) {
  const [editing, setEditing] = useState(false)
  const close = () => {
    setEditing(false)
    onClose()
  }
  return (
    <Dialog open={open} onClose={close} title="Home" description="Kept on this device. Then just say “Get me home”.">
      <div className="space-y-4">
        {home && !editing ? (
          <div className="space-y-3 rounded-xl bg-surface-2 p-3">
            <p className="flex items-center gap-2 text-sm">
              <Icon name="home" size={20} className="shrink-0 text-muted" />
              <span>
                Saved on this device <span className="text-muted">({formatLatLng(home)})</span>
              </span>
            </p>
            <div className="flex gap-2">
              <button type="button" className={btnSecondary} onClick={() => setEditing(true)}>
                Change
              </button>
              <button type="button" className={btnSecondary} onClick={() => onChange(null)}>
                Remove
              </button>
            </div>
          </div>
        ) : (
          <HomeForm
            onSave={(h) => {
              onChange(h)
              setEditing(false)
            }}
            center={center}
            bounds={bounds}
          />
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
