import type { ReactNode } from 'react'
import type { Business } from '../../api/types'
import { comfortWords, type RouteGroup } from '../../lib/routeGroups'
import { formatDistance, formatDuration, formatPercent, formatClock } from '../../lib/time'
import { BusinessRow } from '../business/BusinessRow'
import { btnSecondary, iconButton } from '../ui/buttons'
import { Icon, type IconName } from '../ui/Icon'
import { DisclaimerLine } from './DisclaimerLine'
import { CyclingNotices } from './CyclingNotices'
import { cyclingExtraTime } from '../../lib/cyclingPresentation'

interface RouteDetailsViewProps {
  group: RouteGroup
  onBack: () => void
  rated: boolean
  onRate: () => void
  onBusinessClick: (b: Business) => void
  selectedBusinessId: string | null
  /** The "Near police or hospital" preference is on. */
  showHelpPlaces: boolean
  /** Distance (metres) within which a police station or hospital counts as near (config `help_near_m`). */
  helpNearM: number
  mapsAvailable: boolean
  stopLabels?: string[]
}

const MAX_PLACES = 12

/** Everything about one route: why, streets, lighting, places along the way, rating. */
export function RouteDetailsView({
  group,
  onBack,
  rated,
  onRate,
  onBusinessClick,
  selectedBusinessId,
  showHelpPlaces,
  helpNearM,
  mapsAvailable,
  stopLabels,
}: RouteDetailsViewProps) {
  const r = group.route
  if (r.mode === 'cycling')
    return (
      <section aria-labelledby="details-heading">
        <div className="flex items-center gap-1">
          <button type="button" className={`${iconButton} -ml-2`} onClick={onBack} aria-label="Back to route options">
            <Icon name="back" size={20} />
          </button>
          <h2 id="details-heading" className="text-[17px] font-semibold">
            {group.name}
          </h2>
        </div>
        <p className="mt-2 text-lg font-semibold">
          {formatDuration(r.duration_s)} · {formatDistance(r.distance_m)}
        </p>
        <ul className="mt-3 space-y-0.5">
          <Row icon="info" title="Why this route">
            {r.kind === 'fastest' ? group.highlight : r.reason}
          </Row>
          <Row icon="route" title="Cycling infrastructure">
            {formatPercent(r.cycling.infrastructure_share)} of the mapped route
          </Row>
          <Row icon="shield" title="Protected lanes and cycling paths">
            {formatDistance(r.cycling.protected_dedicated_distance_m)}
          </Row>
          <Row icon="route" title="Major roads">
            {formatDistance(r.cycling.major_road_distance_m)}
          </Row>
          <Row icon="shield" title="Comfort">
            {Math.round(r.comfort_score)}/100
          </Row>
          <Row icon="info" title="Extra time versus Fastest">
            {cyclingExtraTime(r.cycling.extra_duration_s)}
          </Row>
          <Row icon="info" title="Extra distance versus Fastest">
            {formatDistance(r.cycling.extra_distance_m ?? 0)}
          </Row>
          {r.cycling.time_aware ? (
            <>
              <Row icon="bulb" title="Mapped lighting">
                {formatPercent(r.cycling.time_aware.streetlight_proximity_share)} of the mapped route
              </Row>
              <Row icon="info" title="Lighting not mapped">
                {formatPercent(r.cycling.time_aware.unknown_lighting_share)} of the mapped route
              </Row>
              <Row icon="info" title="During your ride">
                {formatPercent(r.cycling.time_aware.dark_share)} of the route after dark. Depart{' '}
                {formatClock(r.cycling.time_aware.departure_time)} · arrive {formatClock(r.cycling.time_aware.arrival_time)}
              </Row>
              <Row icon="info" title="Businesses expected open nearby">
                {r.cycling.time_aware.expected_open_businesses} nearby
                {r.cycling.time_aware.unknown_hours_businesses > 0 &&
                  `; ${r.cycling.time_aware.unknown_hours_businesses} have no listed hours`}
              </Row>
            </>
          ) : (
            <Row icon="info" title="Lighting and business data">
              Not available for this route.
            </Row>
          )}
        </ul>
        <CyclingNotices route={r} />
        <DisclaimerLine />
      </section>
    )
  const places = [...r.businesses].sort((a, b) => Number(b.open === true) - Number(a.open === true))
  return (
    <section aria-labelledby="details-heading">
      <div className="flex items-center gap-1">
        <button type="button" className={`${iconButton} -ml-2`} onClick={onBack} aria-label="Back to route options">
          <Icon name="back" size={20} />
        </button>
        <div className="min-w-0">
          <h2 id="details-heading" className="truncate text-[17px] font-semibold text-fg">
            {group.name}
          </h2>
          <p className="text-[14px] text-muted tabular-nums">
            {formatDuration(r.duration_s)} · {formatDistance(r.distance_m)}
          </p>
        </div>
      </div>

      <ul className="mt-3 space-y-0.5">
        <Row icon="info" title="Why this route">
          {r.reason}
        </Row>
        {r.main_streets.length > 0 && (
          <Row icon="route" title="Main streets">
            {r.main_streets.join(', ')}
          </Row>
        )}
        <Row icon="bulb" title="Near streetlights">
          {formatPercent(r.lit_share)} of the way
        </Row>
        <Row icon="store" title="Open businesses">
          {r.open_businesses === 0 ? 'None along the way' : `${r.open_businesses} along the way`}
        </Row>
        <Row icon="shield" title="Comfort">
          {comfortWords(r.comfort_score)} ({Math.round(r.comfort_score)}/100)
        </Row>
      </ul>

      {r.legs && r.legs.length > 1 && (
        <div className="mt-4">
          <h3 className="mb-2 text-[13px] font-semibold tracking-wide text-muted uppercase">Stops in order</h3>
          <ol className="space-y-2 text-[14px]">
            {r.legs.map((leg) => (
              <li key={leg.to_index} className="flex items-start gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft font-semibold text-accent-strong">
                  {leg.to_index}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-fg">{stopLabels?.[leg.to_index] ?? `Stop ${leg.to_index}`}</span>
                  <span className="text-muted">
                    {leg.duration_s === 0
                      ? 'Same walking location'
                      : `${formatDuration(leg.duration_s)} · ${formatDistance(leg.distance_m)} from ${leg.from_index === 0 ? 'start' : `stop ${leg.from_index}`}`}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {showHelpPlaces && r.help_places && (
        <div className="mt-4">
          <h3 className="mb-1 text-[13px] font-semibold tracking-wide text-muted uppercase">Police & hospitals nearby</h3>
          {r.help_places.length === 0 ? (
            <p className="text-[14px] text-muted">None within {helpNearM} m of this route</p>
          ) : (
            <ul className="-mx-2">
              {r.help_places.map((b) => (
                <li key={b.id}>
                  <BusinessRow business={b} selected={b.id === selectedBusinessId} onClick={() => onBusinessClick(b)} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {places.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-1 text-[13px] font-semibold tracking-wide text-muted uppercase">Along the way</h3>
          <ul className="-mx-2">
            {places.slice(0, MAX_PLACES).map((b) => (
              <li key={b.id}>
                <BusinessRow business={b} selected={b.id === selectedBusinessId} onClick={() => onBusinessClick(b)} />
              </li>
            ))}
          </ul>
          {places.length > MAX_PLACES && (
            <p className="mt-1 text-[13px] text-muted">+{places.length - MAX_PLACES} more on the map</p>
          )}
        </div>
      )}

      <div className="mt-4 space-y-3">
        {rated ? (
          <p className="flex min-h-11 items-center justify-center gap-2 rounded-full bg-accent-soft text-[15px] font-medium text-accent-strong">
            <Icon name="check" size={18} /> Thanks for rating this route
          </p>
        ) : (
          <button type="button" className={`${btnSecondary} w-full`} onClick={onRate}>
            <Icon name="star" size={18} /> Rate this route
          </button>
        )}
        {mapsAvailable && <p className="text-[13px] text-muted">Tap a coloured part of the route to report a problem there.</p>}
      </div>
      <DisclaimerLine />
    </section>
  )
}

function Row({ icon, title, children }: { icon: IconName; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3 py-2">
      <Icon name={icon} size={20} className="mt-0.5 shrink-0 text-muted" />
      <div className="min-w-0">
        <p className="text-[13px] text-muted">{title}</p>
        <p className="text-[15px] text-fg">{children}</p>
      </div>
    </li>
  )
}
