import type { Business, Route } from '../../api/types'
import { ROUTE_KIND_LABEL, SCORE_GRADIENT_CSS } from '../../lib/colors'
import { formatPercent } from '../../lib/time'
import { btnSecondary } from '../ui/buttons'
import { Icon } from '../ui/Icon'
import { BusinessRow } from '../business/BusinessRow'

interface RouteDetailsProps {
  route: Route
  rated: boolean
  onRate: () => void
  onBusinessClick: (b: Business) => void
  selectedBusinessId: string | null
  mapsAvailable: boolean
}

export function RouteDetails({ route, rated, onRate, onBusinessClick, selectedBusinessId, mapsAvailable }: RouteDetailsProps) {
  const sorted = [...route.businesses].sort((a, b) => Number(b.open === true) - Number(a.open === true))
  return (
    <section aria-labelledby="route-detail-heading" className="space-y-3">
      <div>
        <h2 id="route-detail-heading" className="text-sm font-semibold text-fg">
          Why this route
        </h2>
        <p className="mt-1 text-sm text-fg">{route.reason}</p>
        {route.main_streets.length > 0 && <p className="mt-1 text-xs text-muted">Via {route.main_streets.join(', ')}</p>}
      </div>

      <div className="flex flex-wrap gap-1.5 text-xs">
        <Stat label="Near streetlights" value={formatPercent(route.lit_share)} />
        <Stat label="Open businesses" value={String(route.open_businesses)} />
        {route.bar_area_share > 0 && <Stat label="Late-night bar areas" value={formatPercent(route.bar_area_share)} />}
      </div>

      <div className="rounded-xl bg-surface-2 p-3 text-xs text-muted">
        <div className="mb-1.5 flex items-center gap-2">
          <span
            className="h-2 flex-1 rounded-full ring-1 ring-black/15"
            style={{ background: SCORE_GRADIENT_CSS }}
            aria-hidden="true"
          />
        </div>
        <div className="flex justify-between">
          <span>Less comfortable</span>
          <span>More comfortable</span>
        </div>
        {mapsAvailable && (
          <p className="mt-2 flex items-start gap-1.5 text-fg">
            <Icon name="info" size={14} className="mt-0.5 shrink-0 text-muted" />
            Tap a coloured stretch of the route for details or to report a problem there.
          </p>
        )}
      </div>

      {sorted.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Along the way</h3>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
            {sorted.slice(0, 12).map((b) => (
              <li key={b.id}>
                <BusinessRow business={b} selected={b.id === selectedBusinessId} onClick={() => onBusinessClick(b)} />
              </li>
            ))}
          </ul>
          {sorted.length > 12 && <p className="mt-1 text-xs text-muted">+{sorted.length - 12} more on the map</p>}
        </div>
      )}

      {rated ? (
        <p className="flex items-center gap-2 rounded-xl bg-accent-soft px-3 py-2.5 text-sm font-medium text-accent-strong">
          <Icon name="check" size={16} /> Thanks for rating this route.
        </p>
      ) : (
        <button type="button" className={`${btnSecondary} w-full`} onClick={onRate}>
          <Icon name="star" size={16} /> Rate the {ROUTE_KIND_LABEL[route.kind].toLowerCase()} route
        </button>
      )}
    </section>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1">
      <span className="text-muted">{label}</span>
      <span className="font-semibold text-fg tabular-nums">{value}</span>
    </span>
  )
}
