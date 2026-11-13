/**
 * Tiny localStorage wrapper. Storage can be unavailable (private mode, blocked site data), so every
 * access is guarded. Only per-device conveniences live here: the anonymous session id, the theme,
 * the map type, streetlight style, comfort weights, the user's places-to-avoid list and home.
 * Avoidance entries contain only a label and coordinates, never the full Places response.
 */
export function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // ignore: storage unavailable
  }
}
