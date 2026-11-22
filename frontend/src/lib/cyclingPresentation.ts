import type { CyclingRoute, RouteKind } from '../api/types'
import { formatDuration } from './time'

/** Presentation-only view of structured evidence already retained by the adapter.
 * Diagnostics remain untouched on the route; arbitrary warning text is never displayed.
 */
interface AccessEvidence {
  snapped_origin?: { distance_m?: number; fallback_used?: boolean }
  snapped_destination?: { distance_m?: number; fallback_used?: boolean }
  endpoint_access_used?: boolean
}
const NOTICE_TEXT = {
  check_start: 'Check the start of your cycling route.',
  check_end: 'Check the end of your cycling route.',
  check_connections: 'Check the connections at each end of your cycling route.',
  check_access: 'Check that you’re allowed to enter the access road at your start or destination.',
} as const
export type CyclingNoticeKind = keyof typeof NOTICE_TEXT

export function cyclingNotices(route: CyclingRoute): { kind: CyclingNoticeKind; text: string }[] {
  const evidence = route.cycling as typeof route.cycling & AccessEvidence
  const kinds: CyclingNoticeKind[] = []
  // Small routine location offsets are not material access alerts. A larger gap
  // (>50 m) or a reachability fallback warrants checking that endpoint on the map.
  if ((evidence.snapped_origin?.distance_m ?? 0) > 50 || evidence.snapped_origin?.fallback_used === true)
    kinds.push('check_start')
  if ((evidence.snapped_destination?.distance_m ?? 0) > 50 || evidence.snapped_destination?.fallback_used === true)
    kinds.push('check_end')
  if (!evidence.snapped_origin && !evidence.snapped_destination && evidence.connector_distance_m > 100)
    kinds.push('check_connections')
  if (evidence.endpoint_access_used === true) kinds.push('check_access')
  return kinds.map((kind) => ({ kind, text: NOTICE_TEXT[kind] }))
}

/** Cards and Details share the same elapsed-time threshold and formatting. */
export function cyclingExtraTime(seconds: number, comparison = false): string {
  return seconds < 30 ? 'Similar time' : `${comparison ? '+' : ''}${formatDuration(seconds)}`
}

/** Only calculated improvements become user-facing comparisons. */
export function cyclingSummary(route: CyclingRoute, fastest: CyclingRoute | null, kinds: RouteKind[]): string {
  if (kinds.includes('fastest')) return kinds.includes('comfort') ? 'Same route for your settings' : 'Fastest cycling route'
  if (!fastest) return 'Cycling comfort alternative'
  if (route.same_as.includes('fastest') || JSON.stringify(route.geometry) === JSON.stringify(fastest.geometry))
    return 'Same route as Fastest'
  const time = cyclingExtraTime(route.cycling.extra_duration_s, true)
  const current = route.cycling.time_aware
  const baseline = fastest.cycling.time_aware
  if (current && baseline) {
    if (current.dark_streetlight_proximity_share > baseline.dark_streetlight_proximity_share + 0.03)
      return `More lighting evidence after dark · ${time}`
    if (current.expected_open_businesses > baseline.expected_open_businesses)
      return `More businesses expected open nearby · ${time}`
  }
  if (route.cycling.protected_dedicated_distance_m > fastest.cycling.protected_dedicated_distance_m + 50)
    return `More dedicated cycling paths · ${time}`
  if (route.cycling.major_road_distance_m + 50 < fastest.cycling.major_road_distance_m)
    return `Less major-road exposure · ${time}`
  return `Comfort alternative · ${time}`
}

/** Keep server exceptions/cache instructions in diagnostics, never in route results. */
export function cyclingErrorMessage(error: { status?: number; message?: string }, hasStops = false): string {
  if (hasStops && error.status === 422) return 'Cycling supports one destination. Remove intermediate stops or choose Walking.'
  if (error.status === 0) return 'Can’t reach SafePath. Check your connection and try again.'
  if (error.status === 422 || error.status === 400)
    return 'Check your locations and departure time. Try a nearby start or destination if no route is available.'
  return 'Cycling routes are unavailable right now. Try again shortly or choose Walking.'
}
