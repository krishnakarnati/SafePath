import type { AskPlace, AskResponse, LatLng, RouteKind } from '../api/types'
import { PRESETS, type PlaceValue, type Preset, type TripStop } from './places'

/** A place from a request once looked up: found, the device's location, or not found (by what was asked). */
export type Resolved = { place: PlaceValue } | { locate: true } | { missing: string }

/** The places a request names, looked up. Undefined: not named. */
export interface FoundPlaces {
  origin?: Resolved
  destination?: Resolved
  stops: Resolved[]
}

export const homePlace = (position: LatLng): PlaceValue => ({ position, label: 'Home', source: 'home' })

/** The request names home and none is saved on this device yet. */
export function needsHome(answer: AskResponse, home: LatLng | null): boolean {
  return !home && [answer.origin, answer.destination, ...answer.stops].some((p) => p?.kind === 'home')
}

/** Looks up every place a request names; `find` searches the map and gives null when nothing matches. */
export async function findPlaces(
  answer: AskResponse,
  home: LatLng | null,
  find: (query: string) => Promise<PlaceValue | null>,
): Promise<FoundPlaces> {
  const look = async (p: AskPlace): Promise<Resolved> => {
    if (p.kind === 'current_location') return { locate: true }
    if (p.kind === 'home') return home ? { place: homePlace(home) } : { missing: 'home' }
    const place = await find(p.query).catch(() => null)
    return place ? { place } : { missing: p.query }
  }
  const [origin, destination, ...stops] = await Promise.all(
    [answer.origin, answer.destination, ...answer.stops].map((p) => (p ? look(p) : undefined)),
  )
  return { origin, destination, stops: stops.filter((s): s is Resolved => s !== undefined) }
}

/**
 * The trip after a request. An end the request doesn't name stays as it is. Naming a destination
 * starts a new trip, so the stops in between go unless the request lists its own. Your location can
 * only be the start (`locateOrigin`); anything not found is left empty for the person to choose.
 */
export function tripFromAsk(
  current: TripStop[],
  found: FoundPlaces,
  newId: () => string,
): { stops: TripStop[]; locateOrigin: boolean; missing: string[] } {
  const missing: string[] = []
  const take = (r: Resolved | undefined, keep: PlaceValue | null, start = false): PlaceValue | null => {
    if (!r) return keep
    if ('place' in r) return r.place
    if ('missing' in r) missing.push(r.missing)
    else if (!start) missing.push('your location')
    return null
  }
  const first = current[0]
  const last = current[current.length - 1]
  const middle = found.stops.length
    ? found.stops.map((r) => ({ id: newId(), place: take(r, null) }))
    : found.destination
      ? []
      : current.slice(1, -1)
  return {
    stops: [
      { ...first, place: take(found.origin, first.place, true) },
      ...middle,
      { ...last, place: take(found.destination, last.place) },
    ],
    locateOrigin: Boolean(found.origin && 'locate' in found.origin),
    missing,
  }
}

/** The route to show: the one asked for, or the most comfortable when only preferences changed (fastest ignores them). */
export function askedRoute(answer: AskResponse): RouteKind | null {
  return answer.route ?? (Object.keys(answer.weights).length ? 'comfort' : null)
}

// Words that say nothing about which place was meant.
const GENERIC = new Set(['the', 'and', 'near', 'university', 'waterloo', 'kitchener', 'cambridge', 'region', 'ontario', 'canada'])
const words = (s: string, keepGeneric = false) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && (keepGeneric || !GENERIC.has(w)))

/**
 * The popular place a query names outright, every word of it in the place's name: “Uptown Waterloo” is Uptown
 * Waterloo Public Square, which map search can rank below a shop there. Town names count here, so “Cambridge City
 * Hall” isn't Kitchener's.
 */
export function namedPreset(query: string): Preset | null {
  const asked = words(query, true)
  if (!asked.length) return null
  return PRESETS.find((p) => asked.every((w) => words(p.label, true).includes(w))) ?? null
}

/**
 * Map text search returns its best guess even for nonsense, so a result only counts when its name or
 * address shares a word with what was asked for.
 */
export function plausibleMatch(query: string, name: string, address = ''): boolean {
  const asked = words(query)
  if (!asked.length) return true
  const found = new Set(words(`${name} ${address}`))
  return asked.some((w) => found.has(w))
}

/** "“A”", "“A” or “B”", "“A”, “B” or “C”". */
export function quotedList(items: string[]): string {
  const quoted = items.map((s) => `“${s}”`)
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}` : (quoted[0] ?? '')
}
