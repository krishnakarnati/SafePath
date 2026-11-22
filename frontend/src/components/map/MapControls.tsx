import { useMap } from '@vis.gl/react-google-maps'
import { useEffect, useState } from 'react'
import type { LatLng } from '../../api/types'
import { getPosition, type LocationError } from '../../lib/location'
import { mapButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'

/** Bottom-right stack: report (on a route), my location, then zoom in/out (replaces Google's default controls). */
export function MapControls({
  onLocated,
  onError,
  showZoom = true,
  onReport,
  reporting = false,
}: {
  onLocated: (p: LatLng) => void
  /** Shows what went wrong somewhere else (the planner's notices); without it, a bubble above the button does. */
  onError?: (message: string | null) => void
  /** False leaves out zoom in and out where there's no room for them (pinch and double-tap still zoom). */
  showZoom?: boolean
  /** While a route is open: report what you notice where you are (#57). */
  onReport?: () => void
  reporting?: boolean
}) {
  const map = useMap()
  const [locating, setLocating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const report = onError ?? setError
  // The bubble has no close button, so it goes after a few seconds.
  useEffect(() => {
    if (!error) return
    const timer = window.setTimeout(() => setError(null), 6000)
    return () => window.clearTimeout(timer)
  }, [error])

  const locate = () => {
    setLocating(true)
    report(null)
    void getPosition().then(
      (p) => {
        setLocating(false)
        onLocated(p)
        map?.panTo(p)
        if ((map?.getZoom() ?? 0) < 15) map?.setZoom(16)
      },
      (err: LocationError) => {
        setLocating(false)
        report(err.denied ? 'Location is off for SafePath. Turn it on in your settings.' : "Couldn't find you.")
      },
    )
  }

  const zoom = (d: number) => map?.setZoom((map.getZoom() ?? 14) + d)

  return (
    <div className="flex flex-col items-end gap-3">
      {error && (
        <p
          role="status"
          className="pointer-events-auto max-w-64 rounded-2xl bg-surface px-3 py-1.5 text-[13px] text-fg shadow-float"
        >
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
      {showZoom && (
        // The pill clips the buttons, so their focus outline goes inside them, rounded like the pill's ends.
        <div className="pointer-events-auto flex flex-col overflow-hidden rounded-full bg-surface shadow-float">
          <button
            type="button"
            className="inline-flex h-11 w-11 items-center justify-center rounded-t-full text-fg hover:bg-surface-2 focus-visible:-outline-offset-2"
            onClick={() => zoom(1)}
            aria-label="Zoom in"
          >
            <Icon name="plus" size={20} />
          </button>
          <span className="mx-2.5 h-px bg-line" aria-hidden="true" />
          <button
            type="button"
            className="inline-flex h-11 w-11 items-center justify-center rounded-b-full text-fg hover:bg-surface-2 focus-visible:-outline-offset-2"
            onClick={() => zoom(-1)}
            aria-label="Zoom out"
          >
            <Icon name="minus" size={20} />
          </button>
        </div>
      )}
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
