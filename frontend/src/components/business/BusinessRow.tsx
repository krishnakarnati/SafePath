import type { Business } from '../../api/types'
import { businessName, categoryLabel, openStatus } from '../../lib/business'
import { OPEN_BUSINESS_CSS } from '../../lib/businessMarkers'
import { helpIconUrl, isHelpPlace } from '../../lib/helpIcons'
import { formatClock } from '../../lib/time'

const TONE = {
  open: 'text-accent-strong',
  closed: 'text-muted',
  unknown: 'text-muted',
} as const

export function BusinessRow({ business, selected, onClick }: { business: Business; selected: boolean; onClick: () => void }) {
  const status = openStatus(business)
  // Police and hospitals rarely list hours in OSM; that doesn't make them unavailable, so never mute them.
  const help = isHelpPlace(business.category)
  const right =
    help && status.tone === 'unknown' ? (business.distance_m != null ? `${business.distance_m} m from route` : '') : status.text
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`flex min-h-12 w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors duration-150 hover:bg-surface-2 ${selected ? 'bg-surface-2' : ''}`}
    >
      {isHelpPlace(business.category) ? (
        <img alt="" src={helpIconUrl(business.category)} className="h-5 w-5 shrink-0" />
      ) : (
        <span
          aria-hidden="true"
          className={`h-2.5 w-2.5 shrink-0 rounded-full ${business.open === true ? 'ring-1 ring-white' : 'bg-slate-400/50'}`}
          style={business.open === true ? { background: OPEN_BUSINESS_CSS } : undefined}
        />
      )}
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-[15px] ${business.open === true || help ? 'text-fg' : 'text-muted'}`}>
          {businessName(business)}
        </span>
        <span className="block truncate text-[13px] text-muted">
          {categoryLabel(business.category)}
          {business.passes_at && ` · you pass ${formatClock(business.passes_at)}`}
        </span>
      </span>
      {right && <span className={`shrink-0 text-[13px] ${TONE[status.tone]}`}>{right}</span>}
    </button>
  )
}
