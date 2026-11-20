/** Report while walking (#57): where you are, the nearest help, and matching reported areas. */
import type { Business, LatLng } from '../api/types'
import { haversineM } from './geo'
import { currentPosition } from './geolocation'

/** Added to a route's reason when it passes a recently reported place (same text as the backend's). */
export const REPORTED_LINE = 'People nearby reported feeling uncomfortable on part of this route recently.'

/** A location less precise than this can't tell which street you're on, so you tap it instead. */
export const REPORT_ACCURACY_M = 50
/** Reported areas closer than this are the same place (the backend may shift a centre as reports come in). */
const SAME_AREA_M = 40

export type HereResult = { ok: true; position: LatLng } | { ok: false; reason: 'unavailable' | 'denied' | 'imprecise' }

/** Where you are now, only when it's precise enough to tell which street you're on. */
export async function locateForReport(): Promise<HereResult> {
  const r = await currentPosition(5000)
  if (!r.ok) return r
  return r.accuracy > REPORT_ACCURACY_M ? { ok: false, reason: 'imprecise' } : { ok: true, position: r.position }
}

/** Nearest police station or hospital that isn't known to be closed, with its distance in metres. */
export function nearestHelp(places: readonly Business[], from: LatLng): { place: Business; distance_m: number } | null {
  let best: { place: Business; distance_m: number } | null = null
  for (const place of places) {
    if (place.open === false) continue
    const distance_m = haversineM(from, place)
    if (!best || distance_m < best.distance_m) best = { place, distance_m }
  }
  return best
}

export const sameArea = (a: LatLng, b: LatLng) => haversineM(a, b) <= SAME_AREA_M

/** Reported areas of a route that aren't already being avoided on this trip. */
export function unavoidedAreas(reported: readonly LatLng[] | undefined, avoided: readonly LatLng[]): LatLng[] {
  return (reported ?? []).filter((a) => !avoided.some((b) => sameArea(a, b)))
}
