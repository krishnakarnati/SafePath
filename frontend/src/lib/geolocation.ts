import type { LatLng } from '../api/types'

export type PositionResult = { ok: true; position: LatLng; accuracy: number } | { ok: false; reason: 'unavailable' | 'denied' }

/**
 * The phone's location (high accuracy, 10 s timeout). `maximumAge` is how old a cached fix may be:
 * showing the map near you can reuse a recent one, a report needs where you are now.
 */
export function currentPosition(maximumAge = 30000): Promise<PositionResult> {
  if (!('geolocation' in navigator)) return Promise.resolve({ ok: false, reason: 'unavailable' })
  return new Promise((resolve) =>
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          ok: true,
          position: { lat: pos.coords.latitude, lng: pos.coords.longitude },
          accuracy: pos.coords.accuracy,
        }),
      (err) => resolve({ ok: false, reason: err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable' }),
      { enableHighAccuracy: true, timeout: 10000, maximumAge },
    ),
  )
}
