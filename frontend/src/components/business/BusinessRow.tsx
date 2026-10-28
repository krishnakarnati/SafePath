import type { Business } from '../../api/types'
import { businessName, categoryLabel, openStatus } from '../../lib/business'

const TONE = {
  open: 'text-accent-strong',
  closed: 'text-muted',
  unknown: 'text-muted',
} as const

export function BusinessRow({ business, selected, onClick }: { business: Business; selected: boolean; onClick: () => void }) {
  const status = openStatus(business)
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-surface-2 ${selected ? 'bg-surface-2' : 'bg-surface'}`}
    >
      <span
        aria-hidden="true"
        className={`h-2.5 w-2.5 shrink-0 rounded-full ${business.open === true ? 'bg-[#7c5cff] ring-1 ring-white' : 'bg-slate-400/50'}`}
      />
      <span className="min-w-0 flex-1">
        <span className={`block truncate font-medium ${business.open === true ? 'text-fg' : 'text-muted'}`}>
          {businessName(business)}
        </span>
        <span className="block truncate text-xs text-muted">{categoryLabel(business.category)}</span>
      </span>
      <span className={`shrink-0 text-xs font-medium ${TONE[status.tone]}`}>{status.text}</span>
    </button>
  )
}
