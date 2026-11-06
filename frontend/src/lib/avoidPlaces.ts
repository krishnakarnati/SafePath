import type { LatLng, LngLat } from '../api/types'
import { readStorage, writeStorage } from './storage'

export const MAX_AVOID_PLACES = 20
export const AVOID_RADIUS_M = 200
const KEY = 'safepath.avoidPlaces'
export interface AvoidPlace {
  id: string
  label: string
  position: LatLng
}

export function storedAvoidPlaces(): AvoidPlace[] {
  try {
    const raw: unknown = JSON.parse(readStorage(KEY) ?? '[]')
    if (!Array.isArray(raw)) return []
    return raw
      .filter(
        (p): p is AvoidPlace =>
          p &&
          typeof p.id === 'string' &&
          typeof p.label === 'string' &&
          p.label.trim().length > 0 &&
          p.label.length <= 150 &&
          Number.isFinite(p.position?.lat) &&
          Number.isFinite(p.position?.lng) &&
          Math.abs(p.position.lat) <= 90 &&
          Math.abs(p.position.lng) <= 180,
      )
      .slice(0, MAX_AVOID_PLACES)
  } catch {
    return []
  }
}

export function storeAvoidPlaces(places: AvoidPlace[]): void {
  writeStorage(KEY, JSON.stringify(places))
}

/** Minimum distance to every line segment, including bends; never just the vertices. */
export function pathAvoidsPlaces(coords: LngLat[], places: LatLng[]): boolean {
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
      if (Math.hypot(a[0] + t * dx, a[1] + t * dy) <= AVOID_RADIUS_M + 1) return false
    }
    return true
  })
}
