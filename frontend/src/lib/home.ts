import type { LatLng } from '../api/types'
import { readStorage, writeStorage } from './storage'

const KEY = 'safepath.home'

/**
 * Home, kept only on this device and only as coordinates (never a search result's name or address).
 * Spoken requests send the word "home", never where it is.
 */
export function storedHome(): LatLng | null {
  try {
    const p = JSON.parse(readStorage(KEY) ?? 'null')
    const valid = p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180
    return valid ? { lat: p.lat, lng: p.lng } : null
  } catch {
    return null
  }
}

export function storeHome(home: LatLng | null): void {
  writeStorage(KEY, JSON.stringify(home))
}
