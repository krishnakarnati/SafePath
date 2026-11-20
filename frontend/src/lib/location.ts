/**
 * The device's location. Screens get it only through these functions, so a native shell can answer them
 * with its own plugin (Capacitor's Geolocation, say) without touching the screens.
 */
import type { LatLng } from '../api/types'

// A start or the "my location" dot can use a fix up to 30 s old; after 10 s without one, give up.
const ONCE: PositionOptions = { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
// Following the device has no timeout: it waits for each new fix, however long that takes.
const FOLLOW: PositionOptions = { enableHighAccuracy: true, maximumAge: 30000 }

/** No position: `denied` when location is off for SafePath, otherwise the device couldn't find one. */
export class LocationError extends Error {
  readonly denied: boolean

  constructor(denied: boolean) {
    super(denied ? 'Location is off for SafePath.' : "Couldn't get your location.")
    this.name = 'LocationError'
    this.denied = denied
  }
}

const toLatLng = (pos: GeolocationPosition): LatLng => ({ lat: pos.coords.latitude, lng: pos.coords.longitude })
const toError = (err: GeolocationPositionError) => new LocationError(err.code === err.PERMISSION_DENIED)

/** Where the device is now. Rejects with a LocationError. */
export function getPosition(): Promise<LatLng> {
  return getFix().then((fix) => fix.position)
}

/**
 * Where the device is now and how precise that is (`accuracy`, in metres). `maximumAge` is how old a cached fix
 * may be: a start can reuse one from the last 30 s, a report needs where you are now. Rejects with a LocationError.
 */
export function getFix(maximumAge = ONCE.maximumAge): Promise<{ position: LatLng; accuracy: number }> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new LocationError(false))
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ position: toLatLng(pos), accuracy: pos.coords.accuracy }),
      (err) => reject(toError(err)),
      { ...ONCE, maximumAge },
    )
  })
}

/** Follows the device as it moves, until the returned `stop` is called. */
export function watch(onFix: (p: LatLng) => void, onError: (err: LocationError) => void): () => void {
  if (!('geolocation' in navigator)) {
    onError(new LocationError(false))
    return () => {}
  }
  const id = navigator.geolocation.watchPosition(
    (pos) => onFix(toLatLng(pos)),
    (err) => onError(toError(err)),
    FOLLOW,
  )
  return () => navigator.geolocation.clearWatch(id)
}

/**
 * Whether location is already allowed, without asking. A Home Screen app on iPhone or iPad can't trust the
 * answer, so there it's 'unknown' and tapping "Your location" stays the way to get it.
 */
export async function permissionState(): Promise<PermissionState | 'unknown'> {
  const homeScreen = (navigator as Navigator & { standalone?: boolean }).standalone === true
  if (homeScreen && window.matchMedia('(display-mode: standalone)').matches) return 'unknown'
  try {
    return (await navigator.permissions.query({ name: 'geolocation' })).state
  } catch {
    return 'unknown'
  }
}
