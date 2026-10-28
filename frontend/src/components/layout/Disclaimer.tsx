import { Icon } from '../ui/Icon'

export const DISCLAIMER_TEXT = 'SafePath estimates comfort and does not guarantee safety.'

export function Disclaimer({ detail, compact = false }: { detail?: string; compact?: boolean }) {
  return (
    <div
      className={`flex items-start gap-2 rounded-xl border border-line bg-surface-2 text-xs text-muted ${compact ? 'px-2.5 py-1.5' : 'p-3'}`}
      role="note"
    >
      <Icon name="shield" size={15} className="mt-px shrink-0" />
      <p>
        <span className="font-semibold text-fg">{DISCLAIMER_TEXT}</span>
        {detail && detail !== DISCLAIMER_TEXT && !compact && <span className="mt-0.5 block">{detail}</span>}
      </p>
    </div>
  )
}
