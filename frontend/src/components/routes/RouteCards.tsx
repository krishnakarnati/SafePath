import type { Route, RouteKind } from '../../api/types'
import { ROUTE_KIND_LABEL } from '../../lib/colors'
import { formatDistance, formatDuration, formatPercent } from '../../lib/time'

interface RouteCardsProps {
  routes: Route[]
  selected: RouteKind
  onSelect: (kind: RouteKind) => void
  loading: boolean
}

function sameAsText(route: Route): string | null {
  // Only mention kinds that come earlier in the list (fastest → balanced → comfort), so the
  // first card of a group stays unlabelled and the later ones say "Same as …".
  const order: RouteKind[] = ['fastest', 'balanced', 'comfort']
  const earlier = route.same_as.filter((k) => order.indexOf(k) < order.indexOf(route.kind))
  if (!earlier.length) return null
  return `Same as ${earlier.map((k) => ROUTE_KIND_LABEL[k].toLowerCase()).join(' & ')}`
}

export function RouteCards({ routes, selected, onSelect, loading }: RouteCardsProps) {
  return (
    <div
      role="radiogroup"
      aria-label="Route options"
      aria-busy={loading}
      className={`grid grid-cols-3 gap-2 ${loading ? 'opacity-60' : ''} transition-opacity`}
    >
      {routes.map((r) => {
        const isSel = r.kind === selected
        const same = sameAsText(r)
        return (
          <button
            key={r.kind}
            type="button"
            role="radio"
            aria-checked={isSel}
            onClick={() => onSelect(r.kind)}
            className={`flex min-w-0 flex-col rounded-2xl border p-2.5 text-left transition-colors ${
              isSel ? 'border-accent bg-accent-soft ring-1 ring-accent' : 'border-line bg-surface hover:border-muted'
            }`}
          >
            <span className={`text-[11px] font-bold uppercase tracking-wide ${isSel ? 'text-accent-strong' : 'text-muted'}`}>
              {r.kind === 'comfort' ? 'Comfort' : ROUTE_KIND_LABEL[r.kind]}
            </span>
            {r.kind === 'fastest' && <span className="text-[11px] leading-tight text-muted">Normal route</span>}
            <span className="mt-0.5 text-lg leading-tight font-semibold text-fg tabular-nums">
              {formatDuration(r.duration_s)}
            </span>
            <span className="text-xs text-muted tabular-nums">{formatDistance(r.distance_m)}</span>
            {same && <span className="mt-1 text-[11px] font-medium text-muted italic">{same}</span>}
            <dl className="mt-2 space-y-0.5 text-[11px] leading-4 text-fg">
              <div className="flex justify-between gap-1">
                <dt className="text-muted">Comfort</dt>
                <dd className="font-semibold tabular-nums">{Math.round(r.comfort_score)}</dd>
              </div>
              <div className="flex justify-between gap-1">
                <dt className="text-muted">Open</dt>
                <dd className="tabular-nums">{r.open_businesses}</dd>
              </div>
              <div className="flex justify-between gap-1">
                <dt className="text-muted">Near streetlights</dt>
                <dd className="tabular-nums">{formatPercent(r.lit_share)}</dd>
              </div>
            </dl>
          </button>
        )
      })}
    </div>
  )
}
