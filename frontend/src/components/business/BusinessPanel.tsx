import type { Business } from '../../api/types'
import { usePlaceDetails } from '../../hooks/usePlaceDetails'
import { businessName, categoryLabel, googleMapsSearchUrl, openStatus } from '../../lib/business'
import { isHelpPlace } from '../../lib/helpIcons'
import { useMapsAvailable } from '../../lib/mapsAvailable'
import { formatClock } from '../../lib/time'
import { iconButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'

interface BusinessPanelProps {
  business: Business
  onClose: () => void
  /** "at your departure time" vs "now" */
  timeLabel: string
}

export function BusinessPanel({ business, onClose, timeLabel }: BusinessPanelProps) {
  const mapsAvailable = useMapsAvailable()
  // Places on a route are judged at the moment you'd walk past them.
  const help = isHelpPlace(business.category)
  // The police & hospitals layer is fetched once, so its open/closed is for right now.
  const when = business.passes_at ? `when you pass (${formatClock(business.passes_at)})` : help ? 'now' : timeLabel
  const status = openStatus(business, when)
  const hoursUnlisted = help && status.tone === 'unknown'
  return (
    <section
      aria-label={`${businessName(business)} details`}
      className="pointer-events-auto max-h-[60dvh] w-full max-w-sm overflow-y-auto rounded-2xl bg-surface p-4 text-[15px] text-fg shadow-float"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-[17px] font-semibold">{businessName(business)}</h2>
          <p className="text-[14px] text-muted">{categoryLabel(business.category)}</p>
        </div>
        <button type="button" className={iconButton} onClick={onClose} aria-label="Close business details">
          <Icon name="close" />
        </button>
      </div>

      <div className="mt-3 rounded-xl bg-surface-2 p-3">
        <p className="text-[12px] font-medium text-muted">From OpenStreetMap</p>
        {hoursUnlisted ? (
          <p className="mt-1 text-fg">Hours not listed. Check Google below.</p>
        ) : (
          <>
            <p className={`mt-1 font-medium ${status.tone === 'open' ? 'text-accent-strong' : 'text-muted'}`}>{status.text}</p>
            <p className="mt-0.5 text-xs text-muted">Hours: {business.opening_hours ?? 'not listed'}</p>
          </>
        )}
      </div>

      {mapsAvailable ? (
        <GoogleDetails business={business} />
      ) : (
        <a
          className="mt-3 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-accent-strong hover:underline"
          href={googleMapsSearchUrl(business)}
          target="_blank"
          rel="noreferrer"
        >
          Find on Google Maps <Icon name="external" size={14} />
        </a>
      )}
    </section>
  )
}

function GoogleDetails({ business }: { business: Business }) {
  const state = usePlaceDetails(business)
  return (
    <div className="mt-3 rounded-xl border border-line p-3" aria-live="polite">
      <p className="text-[12px] font-medium text-muted">Live from Google</p>
      {state.status === 'loading' && <p className="mt-1 animate-pulse text-muted">Looking up details…</p>}
      {state.status === 'notfound' && <p className="mt-1 text-muted">No matching Google listing nearby.</p>}
      {state.status === 'error' && <p className="mt-1 text-muted">Google details are unavailable right now.</p>}
      {state.status === 'ready' && (
        <div className="mt-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {state.details.openNow !== null && (
              <span className={`font-medium ${state.details.openNow ? 'text-accent-strong' : 'text-danger'}`}>
                {state.details.openNow ? 'Open now' : 'Closed now'}
              </span>
            )}
            {state.details.rating !== null && (
              <span className="inline-flex items-center gap-1">
                <Icon name="star" size={14} className="text-warn" />
                <span className="font-medium">{state.details.rating.toFixed(1)}</span>
                {state.details.ratingCount !== null && <span className="text-muted">({state.details.ratingCount})</span>}
              </span>
            )}
          </div>
          {state.details.address && <p className="text-muted">{state.details.address}</p>}
          {state.details.phone && <p className="text-muted">{state.details.phone}</p>}
          {state.details.hours.length > 0 && (
            <details className="text-xs text-muted">
              <summary className="cursor-pointer select-none py-3.5 focus-visible:rounded-xl">Opening hours</summary>
              <ul className="mt-1 space-y-0.5">
                {state.details.hours.map((h) => (
                  <li key={h}>{h}</li>
                ))}
              </ul>
            </details>
          )}
          <div className="flex flex-wrap gap-3 pt-1">
            <a
              className="inline-flex min-h-11 items-center gap-1 font-medium text-accent-strong hover:underline"
              href={state.details.mapsUri ?? googleMapsSearchUrl(business)}
              target="_blank"
              rel="noreferrer"
            >
              Open in Google Maps <Icon name="external" size={14} />
            </a>
            {state.details.website && (
              <a
                className="inline-flex min-h-11 items-center gap-1 font-medium text-accent-strong hover:underline"
                href={state.details.website}
                target="_blank"
                rel="noreferrer"
              >
                Website <Icon name="external" size={14} />
              </a>
            )}
          </div>
          {state.details.attributions.length > 0 && (
            <p className="text-[10px] text-muted">
              {state.details.attributions.map((a, i) =>
                a.uri ? (
                  <a key={i} href={a.uri} target="_blank" rel="noreferrer" className="mr-2 underline">
                    {a.provider}
                  </a>
                ) : (
                  <span key={i} className="mr-2">
                    {a.provider}
                  </span>
                ),
              )}
            </p>
          )}
        </div>
      )}
      {state.status !== 'ready' && (
        <a
          className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-accent-strong hover:underline"
          href={googleMapsSearchUrl(business)}
          target="_blank"
          rel="noreferrer"
        >
          Search Google Maps <Icon name="external" size={14} />
        </a>
      )}
    </div>
  )
}
