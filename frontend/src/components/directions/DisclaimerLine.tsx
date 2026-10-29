import { Icon } from '../ui/Icon'

export const DISCLAIMER_LINE = "SafePath estimates comfort, it can't guarantee safety."

/** The one-line disclaimer shown once on every route view. */
export function DisclaimerLine() {
  return (
    <p className="flex items-center gap-1.5 py-3 text-[13px] text-muted" role="note">
      <Icon name="info" size={15} className="shrink-0" />
      {DISCLAIMER_LINE}
    </p>
  )
}
