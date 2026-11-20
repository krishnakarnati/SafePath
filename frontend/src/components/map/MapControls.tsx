import { useMap } from '@vis.gl/react-google-maps'
import { useState } from 'react'
import type { LatLng } from '../../api/types'
import { currentPosition } from '../../lib/geolocation'
import { mapButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'

interface MapControlsProps {
  onLocated: (p: LatLng) => void
  /** While a route is open: report what you notice where you are (#57). */
  onReport?: () => void
  reporting?: boolean
}

/** Bottom-right stack: report (on a route), my location, then zoom in/out (replaces Google's default controls). */
export function MapControls({ onLocated, onReport, reporting = false }: MapControlsProps) {
  const map = useMap()
  const [locating, setLocating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const locate = () => {
    setLocating(true)
    setError(null)
    void currentPosition().then((r) => {
      setLocating(false)
      if (!r.ok) {
        setError(r.reason === 'denied' ? 'Location permission denied' : "Couldn't find you")
        return
      }
      onLocated(r.position)
      map?.panTo(r.position)
      if ((map?.getZoom() ?? 0) < 15) map?.setZoom(16)
    })
  }

  const zoom = (d: number) => map?.setZoom((map.getZoom() ?? 14) + d)

  return (
    <div className="flex flex-col items-end gap-3">
      {error && (
        <p role="status" className="pointer-events-auto rounded-full bg-surface px-3 py-1.5 text-[13px] text-fg shadow-float">
          {error}
        </p>
      )}
      {onReport && <ReportButton onClick={onReport} busy={reporting} />}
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

/** "Report" pill for reporting where you are while on a route (#57). */
export function ReportButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <button
      type="button"
      className="pointer-events-auto inline-flex h-11 items-center gap-2 rounded-full bg-surface pr-4 pl-3 text-[15px] font-medium text-fg shadow-float transition-colors duration-150 hover:bg-surface-2 disabled:opacity-70"
      onClick={onClick}
      disabled={busy}
      aria-label="Report what you notice where you are"
    >
      <Icon name="flag" size={18} className={busy ? 'animate-pulse text-accent' : undefined} />
      {busy ? 'Finding you…' : 'Report'}
    </button>
  )
}
