import type { AskPlace, AskResponse, Bounds, LatLng, RouteKind } from '../api/types'
import { haversineM } from './geo'
import { PRESETS, SEARCH_BIAS_RADIUS_M, type PlaceValue, type Preset, type TripStop } from './places'

/** How far around the walk's start map search favours what it finds. */
const NEARBY_RADIUS_M = 5000
/** Places that fit a name and are further apart than this are different places, not one place's entrances. */
const SAME_PLACE_M = 1000

/**
 * A place from a request once looked up: found, the device's location, not found, or more than one place with nothing
 * to choose between them by (`unclear`, by what was asked).
 */
export type Resolved = { place: PlaceValue } | { locate: true } | { missing: string } | { unclear: string }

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

/**
 * Where to look for the places a request names (a start it names is looked for here, and the rest around that start):
 * the device, when the walk will start there and its position can be had now, as with “from here”, or a request naming
 * no start when the trip has none and location is already allowed; else the trip's start; else where the device was
 * last found.
 */
export async function searchCentre(
  answer: AskResponse,
  start: LatLng | null,
  last: LatLng | null,
  device: { allowed: () => Promise<boolean>; position: () => Promise<LatLng> },
): Promise<LatLng | null> {
  const fromHere = answer.origin?.kind === 'current_location'
  const here =
    fromHere || (!answer.origin && !start && (await device.allowed())) ? await device.position().catch(() => null) : null
  return here ?? start ?? last
}

/**
 * Looks up every place a request names; `find` searches the map near a point (when there is one) and gives null when
 * nothing matches, or 'several' when what was asked fits places far apart and there was no point to choose by. The
 * start comes first, and the rest is looked for near it, else near `near` (see searchCentre).
 */
export async function findPlaces(
  answer: AskResponse,
  home: LatLng | null,
  find: (query: string, near: LatLng | null) => Promise<PlaceValue | 'several' | null>,
  near: LatLng | null = null,
): Promise<FoundPlaces> {
  const look = async (p: AskPlace, around: LatLng | null): Promise<Resolved> => {
    if (p.kind === 'current_location') return { locate: true }
    if (p.kind === 'home') return home ? { place: homePlace(home) } : { missing: 'home' }
    const place = await find(p.query, around).catch(() => null)
    if (place === 'several') return { unclear: p.query }
    return place ? { place } : { missing: p.query }
  }
  const origin = answer.origin ? await look(answer.origin, near) : undefined
  const from = origin && 'place' in origin ? origin.place.position : near
  const [destination, ...stops] = await Promise.all(
    [answer.destination, ...answer.stops].map((p) => (p ? look(p, from) : undefined)),
  )
  return { origin, destination, stops: stops.filter((s): s is Resolved => s !== undefined) }
}

/**
 * One place a request names: a popular place it names outright, else what map search finds around `near` (so “city
 * hall” is the one there), or anywhere in the region when there's no `near` inside it (no location, or someone trying
 * SafePath from elsewhere). The top result can be a shop that only shares the town's name, so it looks a little further
 * down; a search around a point can also come back with places beyond the region, which are passed over. With no point
 * to go by, a name that fits places far apart (“city hall”, “Tim Hortons”) gives 'several', so the person chooses.
 */
export async function findPlace(
  query: string,
  near: LatLng | null,
  places: google.maps.PlacesLibrary | null,
  region: Bounds | null,
  center: LatLng,
): Promise<PlaceValue | 'several' | null> {
  const preset = namedPreset(query)
  if (preset) return { position: preset.position, label: preset.label, source: 'preset' }
  if (!places) return null
  const inRegion = ({ lat, lng }: LatLng) =>
    !region || (lat >= region.south && lat <= region.north && lng >= region.west && lng <= region.east)
  const around = near && inRegion(near) ? near : null
  const area = around
    ? { locationBias: { center: around, radius: NEARBY_RADIUS_M } }
    : region
      ? { locationRestriction: region }
      : { locationBias: { center, radius: SEARCH_BIAS_RADIUS_M } }
  const { places: found } = await places.Place.searchByText({
    textQuery: query,
    fields: ['location', 'displayName', 'formattedAddress'],
    maxResultCount: 5,
    ...area,
  })
  const plausible = found.flatMap((r) => {
    const position = r.location?.toJSON()
    return position && inRegion(position) && plausibleMatch(query, r.displayName ?? '', r.formattedAddress ?? '')
      ? [{ position, label: r.displayName ?? query }]
      : []
  })
  if (!plausible.length) return null
  if (!around) {
    const fits = plausible.filter((p) => fitsName(query, p.label))
    if (fits.some((p) => haversineM(p.position, fits[0].position) > SAME_PLACE_M)) return 'several'
  }
  return { ...plausible[0], source: 'search' }
}

/** The note after a request about the places it named that weren't filled in, or null when there are none. */
export function unfilledNotice(missing: string[], unclear: string[]): string | null {
  const notes: string[] = []
  if (missing.length) {
    notes.push(`Couldn’t find ${quotedList(missing)} on the map. Choose ${missing.length > 1 ? 'them' : 'it'} above.`)
  }
  if (unclear.length) {
    notes.push(`There’s more than one ${quotedList(unclear)}. Choose the ${unclear.length > 1 ? 'ones' : 'one'} you mean above.`)
  }
  return notes.length ? notes.join(' ') : null
}

/**
 * The trip after a request. An end the request doesn't name stays as it is. Naming a destination
 * starts a new trip, so the stops in between go unless the request lists its own. Your location can
 * only be the start (`locateOrigin`); anything not found, or that could be several places, is left
 * empty for the person to choose.
 */
export function tripFromAsk(
  current: TripStop[],
  found: FoundPlaces,
  newId: () => string,
): { stops: TripStop[]; locateOrigin: boolean; missing: string[]; unclear: string[] } {
  const missing: string[] = []
  const unclear: string[] = []
  const take = (r: Resolved | undefined, keep: PlaceValue | null, start = false): PlaceValue | null => {
    if (!r) return keep
    if ('place' in r) return r.place
    if ('missing' in r) missing.push(r.missing)
    else if ('unclear' in r) unclear.push(r.unclear)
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
    unclear,
  }
}

/** The route to show: the one asked for, or the most comfortable when only preferences changed (fastest ignores them). */
export function askedRoute(answer: AskResponse): RouteKind | null {
  return (
    answer.route ??
    (answer.intent === 'walk' &&
    (Object.keys(answer.weights ?? {}).length > 0 ||
      Object.keys(answer.weight_adjustments ?? {}).length > 0 ||
      Object.keys(answer.cycling_preferences ?? {}).length > 0 ||
      Object.keys(answer.cycling_adjustments ?? {}).length > 0)
      ? 'comfort'
      : null)
  )
}

/** UI effects for a spoken command, kept pure so trip/panel combinations can be checked without mounting the map. */
export function askUiEffects(
  answer: AskResponse,
  options: {
    hasTripRequest: boolean
    routeAvailable: boolean
    startAvailable: boolean
    destinationAvailable: boolean
  },
) {
  const wantsDirections =
    answer.panel === 'directions' ||
    answer.panel === 'route_details' ||
    (answer.mode !== null && !answer.panel) ||
    answer.trip_action === 'swap'
  const startAfterAction = answer.trip_action === 'swap' ? options.destinationAvailable : options.startAvailable
  const hasCyclingChanges =
    Object.keys(answer.cycling_preferences ?? {}).length > 0 || Object.keys(answer.cycling_adjustments ?? {}).length > 0
  const opensPreferences =
    !options.hasTripRequest &&
    (answer.panel === 'preferences' ||
      (answer.preference_scope === 'saved' &&
        (Object.keys(answer.weights ?? {}).length > 0 || Object.keys(answer.weight_adjustments ?? {}).length > 0)) ||
      hasCyclingChanges)
  return {
    opensPreferences,
    opensRouteDetails: answer.panel === 'route_details' && options.routeAvailable,
    needsOrigin: wantsDirections && !startAfterAction,
    saveCyclingPreferences: answer.preference_scope === 'saved' || !options.hasTripRequest,
  }
}

const tokens = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
// Words that say nothing about which place was meant.
const GENERIC = new Set(['the', 'and', 'near', 'university', 'waterloo', 'kitchener', 'cambridge', 'region', 'ontario', 'canada'])
const words = (s: string) => tokens(s).filter((w) => w.length >= 3 && !GENERIC.has(w))
/** The name has every word of what was asked for, towns too (“city hall” fits Waterloo City Hall), but “the” and such. */
const fitsName = (query: string, name: string) => {
  const have = new Set(tokens(name))
  return tokens(query)
    .filter((w) => w.length >= 3 && !['the', 'and', 'near'].includes(w))
    .every((w) => have.has(w))
}
// What may come with a place's name, besides its own town, and leave it the same place: the region, province or
// country, and small words.
const AROUND_A_NAME = new Set(['the', 'in', 'at', 'of', 'on', 'region', 'ontario', 'canada'])

/**
 * The popular place a query names outright: all of its name or short name (“Uptown”, “UW DC”), with nothing more than
 * its own town, the region or small words. Another town is another place: “Cambridge City Hall” isn't Kitchener's, and
 * “Laurier, Kitchener” is Laurier's Kitchener campus. Map search can rank a shop above the place itself (“Uptown
 * Waterloo”). Part of a name, like “city hall”, “university” or “centre”, says no place in particular: map search
 * finds one near the start.
 */
export function namedPreset(query: string): Preset | null {
  // A lone letter, like the s of “Laurier's”, says nothing.
  const asked = new Set(tokens(query).filter((w) => w.length > 1))
  return (
    PRESETS.find((p) => {
      const names = [tokens(p.label), tokens(p.short)]
      const own = new Set([...names.flat(), ...tokens(p.town)])
      return names.some((name) => name.every((w) => asked.has(w))) && [...asked].every((w) => own.has(w) || AROUND_A_NAME.has(w))
    }) ?? null
  )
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
