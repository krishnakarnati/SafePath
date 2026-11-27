/**
 * SafePath covers Kitchener, Waterloo and Cambridge only. That's a deliberate limit, so every place it comes up says
 * what SafePath covers instead of sounding like something broke.
 */
import type { AreaFeature, LatLng, LngLat } from '../api/types'
import { ApiError } from '../api/errors'

export const AREA_CITIES = 'Kitchener, Waterloo or Cambridge'

/** How far past the outline a place still counts as inside: the walk network reaches 250 m past it, and a place may be
 * up to 400 m from that network. The server has the final say; this only keeps the app from refusing a place it accepts. */
export const AREA_MARGIN_M = 650

export const AREA_MESSAGES = {
  search: `No matches in ${AREA_CITIES}. SafePath only covers these cities.`,
  location: 'Your location is outside SafePath’s area (Kitchener, Waterloo, Cambridge).',
  // The map's outline is too faint to point at, so this names the cities.
  mapTap: `Outside SafePath’s area. Tap in ${AREA_CITIES}.`,
} as const

function inRing(p: LatLng, ring: LngLat[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > p.lat !== yj > p.lat && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Metres from p to the segment a–b, on a local flat projection (fine at city scale). */
function toSegmentM(p: LatLng, a: LngLat, b: LngLat): number {
  const kx = 111_320 * Math.cos((p.lat * Math.PI) / 180)
  const ky = 110_574
  const ax = (a[0] - p.lng) * kx
  const ay = (a[1] - p.lat) * ky
  const bx = (b[0] - p.lng) * kx
  const by = (b[1] - p.lat) * ky
  const dx = bx - ax
  const dy = by - ay
  const len = dx * dx + dy * dy
  const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0
  return Math.hypot(ax + t * dx, ay + t * dy)
}

/** Inside the service area, or within `margin` metres of its outline. No outline yet (config loading): inside. */
export function inServiceArea(area: AreaFeature | null | undefined, p: LatLng, margin = AREA_MARGIN_M): boolean {
  if (!area) return true
  const polygons = area.geometry.type === 'Polygon' ? [area.geometry.coordinates] : area.geometry.coordinates
  if (polygons.some(([outer, ...holes]) => inRing(p, outer) && !holes.some((h) => inRing(p, h)))) return true
  return polygons.some((rings) => rings.some((ring) => ring.some((a, i) => i > 0 && toSegmentM(p, ring[i - 1], a) <= margin)))
}

/** The routes panel's calm notice for a place SafePath can't route to, or null for any other error. Walking and cycling
 * send the same codes (docs/API.md, Route errors). */
export function routeLimitNotice(error: unknown): { title: string; message: string } | null {
  if (!(error instanceof ApiError) || error.status !== 422) return null
  switch (error.code) {
    case 'outside_area':
      return { title: 'Outside SafePath’s area', message: error.message }
    case 'no_street_nearby':
      return { title: 'No street nearby', message: error.message }
    case 'same_place':
      return { title: 'Same place', message: error.message }
    default:
      return null
  }
}
