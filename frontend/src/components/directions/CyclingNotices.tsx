import type { CyclingRoute } from '../../api/types'
import { cyclingNotices } from '../../lib/cyclingPresentation'

/** Only approved, route-specific access notices cross the presentation boundary. */
export function CyclingNotices({ route }: { route: CyclingRoute }) {
  return cyclingNotices(route).map(({ kind, text }) => (
    <span key={kind} role="note" className="mt-1 block text-sm text-muted">
      {text}
    </span>
  ))
}
