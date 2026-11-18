import type { AvoidancePolicy, LatLng, LngLat } from '../api/types'
import { DEFAULT_AVOIDANCE } from './avoidancePolicy'
import { readStorage, writeStorage } from './storage'

const KEY = 'safepath.avoidPlaces'
export const MAX_AVOID_NAME_LENGTH = 150
export interface AvoidPlace {
  id: string
  label: string
  labelSource: 'user' | 'generic'
  position: LatLng
}

function safePlaces(raw: unknown, policy?: AvoidancePolicy): AvoidPlace[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      (p) =>
        p &&
        typeof p.id === 'string' &&
        Number.isFinite(p.position?.lat) &&
        Number.isFinite(p.position?.lng) &&
        Math.abs(p.position.lat) <= 90 &&
        Math.abs(p.position.lng) <= 180,
    )
    .slice(0, policy?.max_places ?? raw.length)
    .map((p) => {
      const userLabel =
        p.labelSource === 'user' &&
        typeof p.label === 'string' &&
        p.label.trim().length > 0 &&
        p.label.trim().length <= MAX_AVOID_NAME_LENGTH
      return {
        id: p.id,
        label: userLabel ? p.label.trim() : 'Avoided place',
        labelSource: userLabel ? ('user' as const) : ('generic' as const),
        position: { lat: p.position.lat, lng: p.position.lng },
      }
    })
}

export function storedAvoidPlaces(policy?: AvoidancePolicy): AvoidPlace[] {
  try {
    const raw = readStorage(KEY)
    const places = safePlaces(JSON.parse(raw ?? '[]'))
    // Old versions copied search labels. Remove those unmarked labels without losing coordinates.
    if (raw !== null && raw !== JSON.stringify(places)) storeAvoidPlaces(places)
    // Don't erase entries while /config is loading or when a temporary policy has a lower limit.
    return policy ? safePlaces(places, policy) : places
  } catch {
    return []
  }
}

export function storeAvoidPlaces(places: AvoidPlace[], policy?: AvoidancePolicy): void {
  writeStorage(KEY, JSON.stringify(safePlaces(places, policy)))
}

/** Minimum distance to every line segment, including bends; never just the vertices. */
export function pathAvoidsPlaces(coords: LngLat[], places: LatLng[], policy: AvoidancePolicy = DEFAULT_AVOIDANCE): boolean {
  return places.every((p) => {
    const cos = Math.cos((p.lat * Math.PI) / 180)
    const project = ([lng, lat]: LngLat) => [
      (((lng - p.lng) * Math.PI) / 180) * 6371008.8 * cos,
      (((lat - p.lat) * Math.PI) / 180) * 6371008.8,
    ]
    const points = coords.map(project)
    if (!points.length) return false
    for (let i = 0; i < points.length; i++) {
      const a = points[Math.max(0, i - 1)],
        b = points[i]
      const dx = b[0] - a[0],
        dy = b[1] - a[1]
      const length2 = dx * dx + dy * dy
      const t = length2 ? Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / length2)) : 0
      if (Math.hypot(a[0] + t * dx, a[1] + t * dy) <= policy.clearance_m) return false
    }
    return true
  })
}
