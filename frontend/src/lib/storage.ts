/**
 * localStorage wrapper; every access is guarded because storage can be unavailable (private mode, blocked site data).
 * Holds only per-device settings, never Google Places responses.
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

export function removeStorage(key: string): void {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // ignore: storage unavailable
  }
}

/**
 * Asks to keep all of this when SafePath runs as an installed app: WebKit keeps a Home Screen app's data
 * once it is persisted. Called once, at startup.
 */
export function persistInstalledStorage(): void {
  if (!window.matchMedia('(display-mode: standalone)').matches) return
  void navigator.storage?.persist?.().catch(() => {})
}
