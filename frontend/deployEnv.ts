/**
 * Settings a production build can't do without. vite.config.ts runs this only on Render, which sets
 * RENDER=true while it builds, so local and CI builds are unaffected.
 */
export function checkDeployEnv(env: Record<string, string | undefined>): void {
  const value = (key: string) => (env[key] ?? '').trim()
  const problems: string[] = []
  if (!value('VITE_GOOGLE_MAPS_API_KEY')) problems.push("VITE_GOOGLE_MAPS_API_KEY is empty, so the map can't load.")
  if (!isHttps(value('VITE_API_URL'))) problems.push("VITE_API_URL must be the API's https:// address.")
  if (['', 'DEMO_MAP_ID'].includes(value('VITE_GOOGLE_MAP_ID'))) {
    problems.push('VITE_GOOGLE_MAP_ID must be a real Map ID, not DEMO_MAP_ID (that one is only for development).')
  }
  const canonical = value('VITE_CANONICAL_ORIGIN')
  if (canonical && !isOrigin(canonical)) {
    problems.push('VITE_CANONICAL_ORIGIN must be just the https:// address, like https://safepathmaps.ca (no path).')
  }
  if (value('VITE_USE_MOCK').toLowerCase() === 'true') {
    problems.push('VITE_USE_MOCK is true, so the app would answer with made-up data instead of asking the API.')
  }
  if (problems.length > 0) {
    throw new Error(
      `SafePath can't be deployed with these settings. Fix them on the static site's Environment page in Render, then deploy again:\n- ${problems.join('\n- ')}`,
    )
  }
}

/** An https address with nothing after the host, e.g. https://safepathmaps.ca. */
function isOrigin(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && url.replace(/\/$/, '') === parsed.origin
  } catch {
    return false
  }
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}
