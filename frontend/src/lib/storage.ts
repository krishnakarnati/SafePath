/**
 * Tiny localStorage wrapper. Storage can be unavailable (private mode, blocked site data), so every
 * access is guarded. Only per-device conveniences live here: the anonymous session id, the theme,
 * the map type and the streetlight style. Never store Google Places content.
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
