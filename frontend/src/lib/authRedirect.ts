const ERROR_KEYS = ['error', 'error_code', 'error_description']

/**
 * A failed or cancelled sign-in comes back with error=… in the query or the fragment. Returns what to tell
 * the person, the details for the console and the same address without those parameters, or null when
 * there is none. Any link can carry such an error, so the message is always SafePath's own wording.
 */
export function authErrorInUrl(href: string): { message: string; details: string; cleanUrl: string } | null {
  const url = new URL(href)
  const fragment = new URLSearchParams(url.hash.slice(1))
  const from = [url.searchParams, fragment].find((p) => ERROR_KEYS.some((k) => p.has(k)))
  if (!from) return null
  const message = from.get('error') === 'access_denied' ? 'Sign-in was cancelled.' : "Sign-in didn't finish. Please try again."
  const details = from.get('error_description') || from.get('error') || from.get('error_code') || 'unknown error'
  for (const k of ERROR_KEYS) url.searchParams.delete(k)
  // A fragment holding an error is the sign-in's own; any other (such as #/study) stays.
  if (ERROR_KEYS.some((k) => fragment.has(k))) url.hash = ''
  return { message, details, cleanUrl: url.pathname + url.search + url.hash }
}
