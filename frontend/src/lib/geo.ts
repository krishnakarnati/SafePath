import type { LatLng, LngLat } from '../api/types'

const R = 6371008.8

export function haversineM(a: LatLng, b: LatLng): number {
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

export const toLatLng = ([lng, lat]: LngLat): LatLng => ({ lat, lng })
export const toLngLat = ({ lat, lng }: LatLng): LngLat => [lng, lat]

export function pathLengthM(coords: LngLat[]): number {
  let total = 0
  for (let i = 1; i < coords.length; i++) total += haversineM(toLatLng(coords[i - 1]), toLatLng(coords[i]))
  return total
}

/** Point at the given fraction (0–1) along a polyline, by length. */
export function pointAlong(coords: LngLat[], fraction: number): LngLat {
  if (coords.length === 0) return [0, 0]
  if (coords.length === 1) return coords[0]
  const target = pathLengthM(coords) * Math.max(0, Math.min(1, fraction))
  let acc = 0
  for (let i = 1; i < coords.length; i++) {
    const seg = haversineM(toLatLng(coords[i - 1]), toLatLng(coords[i]))
    if (acc + seg >= target && seg > 0) {
      const t = (target - acc) / seg
      return [coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t]
    }
    acc += seg
  }
  return coords[coords.length - 1]
}

export interface Bounds {
  north: number
  south: number
  east: number
  west: number
}

export function boundsOf(points: LngLat[]): Bounds | null {
  if (points.length === 0) return null
  let north = -90
  let south = 90
  let east = -180
  let west = 180
  for (const [lng, lat] of points) {
    north = Math.max(north, lat)
    south = Math.min(south, lat)
    east = Math.max(east, lng)
    west = Math.min(west, lng)
  }
  return { north, south, east, west }
}

export function formatLatLng({ lat, lng }: LatLng): string {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`
}
