import type { ReactNode } from 'react'
import { SCORE_GRADIENT_CSS } from '../../lib/colors'
import type { RouteGroup } from '../../lib/routeGroups'
import { formatDistance, formatDuration } from '../../lib/time'
import { btnText } from '../ui/buttons'
import { Icon } from '../ui/Icon'
import { CyclingNotices } from './CyclingNotices'

interface RouteListProps {
  groups: RouteGroup[]
  selected: RouteGroup | null
  onSelect: (g: RouteGroup) => void
  onDetails: () => void
  updating: boolean
  /** Whether secondary options (Balanced) are listed. */
  showMore: boolean
  onShowMore: (open: boolean) => void
  /** Shown under the selected route's reason (e.g. "Reroute around it"). */
  selectedExtra?: ReactNode
}

/**
 * Route options: one row per distinct path; the selected one expands. Fastest and Most comfortable
 * are always listed; Balanced only after "More options" (issue #31).
 */
export function RouteList({
  groups,
  selected,
  onSelect,
  onDetails,
  updating,
  showMore,
  onShowMore,
  selectedExtra,
}: RouteListProps) {
  const extra = groups.filter((g) => g.secondary)
  // Extras go last, so the two main options always sit together.
  const shown = [...groups.filter((g) => !g.secondary), ...(showMore ? extra : [])]
  // A selected secondary route can't be hidden, so there's nothing to collapse.
  const canCollapse = !selected?.secondary || selected.route.mode === 'cycling'
  return (
    <>
      <div
        role="radiogroup"
        aria-label="Route options"
        aria-busy={updating}
        className={`transition-opacity duration-150 ${updating ? 'opacity-60' : ''}`}
      >
        {shown.map((g) => {
          const isSel = selected?.primary === g.primary
          return (
            <div key={g.primary} className={`border-b border-line last:border-b-0 ${isSel ? '' : ''}`}>
              <button
                type="button"
                role="radio"
                aria-checked={isSel}
                aria-label={`${g.name}, ${formatDuration(g.route.duration_s)}, ${formatDistance(g.route.distance_m)}. ${g.highlight}`}
                onClick={() => onSelect(g)}
                // Its focus outline goes inside, or the list would cut off the first row's at the top. The row reaches 4px past
                // its text at each side, into the list's padding, so the outline stays clear of the text.
                className="relative -mx-1 flex w-[calc(100%+0.5rem)] items-start gap-3 px-1 py-3.5 text-left focus-visible:-outline-offset-2"
              >
                <span
                  aria-hidden="true"
                  className={`absolute top-3 bottom-3 -left-3 w-1 rounded-r-full transition-colors duration-150 ${isSel ? 'bg-accent' : 'bg-transparent'}`}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className={`text-[15px] ${isSel ? 'font-semibold text-fg' : 'font-medium text-fg'}`}>{g.name}</span>
                    {g.kinds.includes('fastest') && (
                      <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[12px] font-medium text-muted">
                        Normal route
                      </span>
                    )}
                  </span>
                  {g.highlight && <span className="mt-0.5 block text-[14px] text-muted">{g.highlight}</span>}
                </span>
                <span className="shrink-0 text-right">
                  <span
                    className={`block text-xl leading-tight font-bold tabular-nums ${isSel ? 'text-accent-strong' : 'text-fg'}`}
                  >
                    {formatDuration(g.route.duration_s)}
                  </span>
                  <span className="block text-[14px] text-muted tabular-nums">{formatDistance(g.route.distance_m)}</span>
                </span>
              </button>
              {isSel && (
                <div className="-mt-1 pb-3.5">
                  {g.route.mode !== 'cycling' && <p className="text-[15px] leading-snug text-fg">{g.route.reason}</p>}
                  {g.route.mode === 'cycling' && <CyclingNotices route={g.route} />}
                  {selectedExtra && <div className="mt-1">{selectedExtra}</div>}
                  <div className="mt-2.5 flex items-center gap-2 text-[13px] text-muted">
                    <span
                      className="h-1.5 w-10 shrink-0 rounded-full"
                      style={{ background: SCORE_GRADIENT_CSS }}
                      aria-hidden="true"
                    />
                    Colours on the map show comfort: red → green
                  </div>
                  <button type="button" className={`${btnText} -ml-3 mt-1`} onClick={onDetails}>
                    Details <Icon name="chevronRight" size={16} />
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>
      {extra.length > 0 && (showMore ? canCollapse : true) && (
        <button type="button" className={`${btnText} -ml-3 mt-1`} aria-expanded={showMore} onClick={() => onShowMore(!showMore)}>
          {showMore ? 'Fewer options' : 'More options'}
          <Icon name={showMore ? 'chevronUp' : 'chevronDown'} size={16} />
        </button>
      )}
    </>
  )
}

/** Compact summary of the selected route for the phone sheet's peek state. */
export function RouteSummary({ group, onExpand }: { group: RouteGroup; onExpand: () => void }) {
  return (
    <button
      type="button"
      onClick={onExpand}
      // As on the route rows: the focus outline inside, in the 4px the button reaches past its text (it's the top of the
      // phone sheet's list).
      className="-mx-1 flex w-[calc(100%+0.5rem)] items-start gap-3 px-1 py-2 text-left focus-visible:-outline-offset-2"
      aria-label={`${group.name}, ${formatDuration(group.route.duration_s)}. Show route options`}
    >
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2">
          <span className="text-[15px] font-semibold text-fg">{group.name}</span>
          {group.kinds.includes('fastest') && (
            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[12px] font-medium text-muted">Normal route</span>
          )}
        </span>
        {group.highlight && <span className="mt-0.5 block text-[14px] text-muted">{group.highlight}</span>}
        {group.route.mode === 'cycling' && <CyclingNotices route={group.route} />}
        <span className="mt-1 block text-[13px] text-accent-strong">Swipe up for route options</span>
      </span>
      <span className="shrink-0 text-right">
        <span className="block text-xl leading-tight font-bold text-fg tabular-nums">
          {formatDuration(group.route.duration_s)}
        </span>
        <span className="block text-[14px] text-muted tabular-nums">{formatDistance(group.route.distance_m)}</span>
      </span>
    </button>
  )
}
