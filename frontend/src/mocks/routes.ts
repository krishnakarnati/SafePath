/**
 * Mock POST /route. Builds candidate paths (hand-drawn for UW Davis Centre ↔ Uptown Waterloo,
 * synthetic for any other pair), scores them with the cost model from docs/API.md
 * (length × (1 + Σ wᵢ·pᵢ)), and picks fastest / balanced / comfort like the backend would.
 */
import type {
  Business,
  FactorKey,
  LatLng,
  LightingState,
  LngLat,
  WalkingRoute as Route,
  RouteKind,
  RouteLeg,
  RouteRequest,
  RouteResponse,
  Segment,
  Weights,
} from '../api/types'
import { FACTOR_KEYS } from '../api/types'
import { haversineM, pathLengthM, pointAlong, toLatLng } from '../lib/geo'
import { avoidancePolicy } from '../lib/avoidancePolicy'
import { pathAvoidsPlaces } from '../lib/avoidPlaces'
import { REPORTED_LINE } from '../lib/reportHere'
import { uuid } from '../lib/session'
import { toTorontoIso, torontoWeekdayMinutes } from '../lib/time'
import { ApiError } from '../api/errors'
import { AREA_CITIES, inServiceArea } from '../lib/serviceArea'
import { ATTRIBUTION, DISCLAIMER, businessesAt, helpPlacesAt, mockConfig } from './data'
import { DC_TO_UPTOWN, type Leg } from './geodata'
import { sunTimes } from './sun'
import { journeyMetrics } from './metrics'

const AVOIDANCE = avoidancePolicy(mockConfig.avoidance)
const WALK_MPS = 1.3
const NEAR_M = 70
const HELP_NEAR_M = mockConfig.help_near_m ?? 250
const BALANCED_FACTOR = 0.3
const LIT_FRACTION: Record<LightingState, number> = { lit: 0.9, partial: 0.45, none: 0 }

// Recent reports (#57), like the backend's short-term rule. The mock has one seeded area, as if two
// other people had just reported halfway along the hand-drawn fastest walk, so the line and
// "Reroute around it" can be tried without a backend. Your own mock reports are one session, so
// on their own they change nothing, as on the real backend.
export const MOCK_REPORT_LINE = REPORTED_LINE
const AREA_M = AVOIDANCE.area_radius_m ?? 75
// Mirrors of backend/safepath/config.py (AVOID_AREA_FACTOR, REPORT_WEIGHT × RECENT_REPORT_PENALTY,
// RECENT_REPORT_DURATION_H). Like the mock's other weights they're copies, so keep them in step.
const AREA_FACTOR = 5
const REPORT_WEIGHT = 0.5
const RECENT_H = 6
// The seeded reports were sent just before the app opened.
const SEEDED_AT = Date.now() - 10 * 60_000
const [areaLng, areaLat] = pointAlong(
  DC_TO_UPTOWN.fastest.flatMap((leg) => leg.coords),
  0.5,
)
export const MOCK_RECENT_AREAS: LatLng[] = [{ lat: Math.round(areaLat * 1e6) / 1e6, lng: Math.round(areaLng * 1e6) / 1e6 }]
const areaPolicy = { ...AVOIDANCE, radius_m: AREA_M, clearance_m: AREA_M }
const near = (coords: LngLat[], area: LatLng) => !pathAvoidsPlaces(coords, [area], areaPolicy)
/** The seeded area counts from its reports for 6 hours, like the backend (not before anyone reported). */
const recentAreasAt = (at: Date) =>
  at.getTime() >= SEEDED_AT && at.getTime() < SEEDED_AT + RECENT_H * 3600_000 ? MOCK_RECENT_AREAS : []

/** Areas a route passes, leaving out any the walk starts or ends in (there's no way around those). */
function reportedAreas(geometry: LngLat[], ends: LatLng[], at: Date): LatLng[] {
  return recentAreasAt(at).filter((a) => near(geometry, a) && !ends.some((p) => near([[p.lng, p.lat]], a)))
}

function withReportLine(route: Route): Route {
  if (route.reported_areas?.length) route.reason = `${route.reason} ${MOCK_REPORT_LINE}`
  return route
}

interface Candidate {
  legs: Leg[]
}

function reverseLegs(legs: readonly Leg[]): Leg[] {
  return [...legs].reverse().map((l) => ({ ...l, coords: [...l.coords].reverse() }))
}

/** Deterministic pseudo-random in [0, 1) from a coordinate. */
function hash01(x: number, y: number, salt: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233 + salt * 37.719) * 43758.5453
  return s - Math.floor(s)
}

function syntheticCandidates(o: LatLng, d: LatLng): Candidate[] {
  const dx = d.lng - o.lng
  const dy = d.lat - o.lat
  // Perpendicular unit-ish vector (in degrees, corrected for longitude scale)
  const k = Math.cos((o.lat * Math.PI) / 180)
  const len = Math.hypot(dx * k, dy) || 1e-9
  const px = -dy / len / k
  const py = (dx * k) / len
  const lighting: LightingState[] = ['lit', 'partial', 'none']
  const make = (bow: number, quality: number, salt: number): Candidate => {
    const pts: LngLat[] = []
    const steps = 14
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const off = Math.sin(Math.PI * t) * bow * len
      // A little zig-zag so it reads as a street grid rather than a straight line.
      const jig = i > 0 && i < steps ? (hash01(o.lat + t, o.lng, salt) - 0.5) * 0.0004 : 0
      pts.push([o.lng + dx * t + px * off + jig, o.lat + dy * t + py * off])
    }
    const legs: Leg[] = []
    for (let i = 1; i < pts.length; i += 2) {
      const end = Math.min(i + 1, pts.length - 1)
      const r = hash01(pts[i][0], pts[i][1], salt)
      const li = r < quality ? 0 : r < quality + 0.25 ? 1 : 2
      legs.push({
        name: ['Local street', 'Collector road', 'Main street', 'Multi-use path'][Math.floor(hash01(r, salt, 2) * 4)],
        coords: pts.slice(i - 1, end + 1),
        lighting: lighting[li],
        activity: Math.max(0, Math.min(1, 1 - quality + (hash01(r, 1, salt) - 0.5) * 0.4)),
        police: 1,
        bars: hash01(r, 3, salt) > 0.85 ? 0.5 : 0,
      })
    }
    return { legs }
  }
  return [make(0, 0.35, 1), make(0.12, 0.6, 2), make(-0.2, 0.85, 3)]
}

function candidatesFor(o: LatLng, d: LatLng): { candidates: Candidate[]; snapped: { origin: LatLng; destination: LatLng } } {
  const fx = DC_TO_UPTOWN
  const near = (a: LatLng, b: LatLng) => haversineM(a, b) < 300
  if (near(o, fx.origin) && near(d, fx.destination)) {
    return {
      candidates: [{ legs: [...fx.fastest] }, { legs: [...fx.balanced] }, { legs: [...fx.comfort] }],
      snapped: { origin: fx.origin, destination: fx.destination },
    }
  }
  if (near(o, fx.destination) && near(d, fx.origin)) {
    return {
      candidates: [{ legs: reverseLegs(fx.fastest) }, { legs: reverseLegs(fx.balanced) }, { legs: reverseLegs(fx.comfort) }],
      snapped: { origin: fx.destination, destination: fx.origin },
    }
  }
  return { candidates: syntheticCandidates(o, d), snapped: { origin: o, destination: d } }
}

function distToSegmentM(p: LatLng, a: LngLat, b: LngLat): number {
  return projectOnSegment(p, a, b).dist
}

/** Distance from `p` to segment a–b, and how far along it (0–1) the nearest point is. */
function projectOnSegment(p: LatLng, a: LngLat, b: LngLat): { dist: number; t: number } {
  // Planar approximation is fine at this scale.
  const k = Math.cos((p.lat * Math.PI) / 180) * 111320
  const ax = a[0] * k
  const ay = a[1] * 110540
  const bx = b[0] * k
  const by = b[1] * 110540
  const px = p.lng * k
  const py = p.lat * 110540
  const vx = bx - ax
  const vy = by - ay
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy || 1)))
  return { dist: Math.hypot(px - (ax + vx * t), py - (ay + vy * t)), t }
}

/** Police stations and hospitals within `help_near_m` of the route, in the order you pass them (like the backend). */
function helpNear(geometry: LngLat[], departure: Date): Business[] {
  const found: { along: number; place: Business }[] = []
  for (const p of helpPlacesAt(departure)) {
    let walked = 0
    let best = { dist: Infinity, along: 0 }
    for (let i = 1; i < geometry.length; i++) {
      const a = geometry[i - 1]
      const len = haversineM(toLatLng(a), toLatLng(geometry[i]))
      const { dist, t } = projectOnSegment(p, a, geometry[i])
      if (dist < best.dist) best = { dist, along: walked + t * len }
      walked += len
    }
    if (best.dist <= HELP_NEAR_M) {
      const passes = new Date(departure.getTime() + (best.along / WALK_MPS) * 1000)
      found.push({ along: best.along, place: { ...p, passes_at: toTorontoIso(passes), distance_m: Math.round(best.dist) } })
    }
  }
  return found.sort((x, y) => x.along - y.along).map((f) => f.place)
}

interface Scored {
  segments: Segment[]
  businesses: Business[]
  length: number
  geometry: LngLat[]
  key: string
  litLength: number
  barLength: number
  comfortLength: number
}

function scoreCandidate(c: Candidate, weights: Weights, departure: Date): Scored {
  const segments: Segment[] = []
  const nearby = new Map<string, Business>()
  const geometry: LngLat[] = []
  const wSum = FACTOR_KEYS.reduce((s, k) => s + weights[k], 0)
  let elapsed = 0
  let litLength = 0
  let barLength = 0
  let comfortLength = 0
  c.legs.forEach((leg, li) => {
    for (let i = 1; i < leg.coords.length; i++) {
      const a = leg.coords[i - 1]
      const b = leg.coords[i]
      if (geometry.length === 0) geometry.push(a)
      geometry.push(b)
      const length_m = haversineM(toLatLng(a), toLatLng(b))
      const passes = new Date(departure.getTime() + (elapsed + length_m / 2 / WALK_MPS) * 1000)
      elapsed += length_m / WALK_MPS
      const near = businessesAt(passes).filter((p) => distToSegmentM(p, a, b) <= NEAR_M)
      near.forEach((p) => {
        if (p.open === true && !nearby.has(p.id)) nearby.set(p.id, { ...p, passes_at: toTorontoIso(passes) })
      })
      const openNear = near.filter((p) => p.open === true).length
      const sun = sunTimes(passes, a[1], a[0])
      const night = passes < sun.sunrise || passes > sun.sunset
      const { weekday, minutes } = torontoWeekdayMinutes(passes)
      const nightOf = minutes >= 21 * 60 ? weekday : (weekday + 6) % 7
      const weekendNight = [3, 4, 5].includes(nightOf)
      const barsActive = minutes >= 21 * 60 || minutes < 3 * 60
      const per100 = (openNear / Math.max(length_m, 1)) * 100
      // Share of the segment within the lit radius of a mapped pole; penalty = share outside it.
      const litFraction = LIT_FRACTION[leg.lighting]
      const penalties: Record<FactorKey, number> = {
        lighting: night ? 1 - litFraction : 0,
        businesses:
          per100 >= 2
            ? 0
            : openNear > 0
              ? Math.min(leg.activity, 1 - per100 / 2)
              : night
                ? Math.max(leg.activity, 0.6)
                : leg.activity * 0.6,
        police: leg.police,
        bars: barsActive ? Math.min(1, leg.bars * (weekendNight ? 1.4 : 1)) : 0,
      }
      const weighted = FACTOR_KEYS.reduce((s, k) => s + weights[k] * penalties[k], 0)
      const scoreSum = night ? wSum : wSum - weights.lighting
      const score = scoreSum === 0 ? 1 : 1 - weighted / scoreSum
      litLength += litFraction * length_m
      barLength += penalties.bars > 0 ? length_m : 0
      comfortLength += score * length_m
      const wayId = 1000000 + Math.floor(hash01(a[0], a[1], li) * 8999999)
      const nodeId = 100000 + Math.floor(hash01(b[0], b[1], i) * 899999)
      segments.push({
        id: `${wayId}-${nodeId}`,
        coords: [a, b],
        length_m: Math.round(length_m * 10) / 10,
        name: leg.name,
        score: Math.round(score * 100) / 100,
        lighting: leg.lighting,
        lit_fraction: litFraction,
        open_businesses: openNear,
        penalties: Object.fromEntries(FACTOR_KEYS.map((k) => [k, Math.round(penalties[k] * 100) / 100])) as Record<
          FactorKey,
          number
        >,
      })
    }
  })
  return {
    segments,
    businesses: [...nearby.values()],
    length: pathLengthM(geometry),
    geometry,
    key: geometry.map(([x, y]) => `${x.toFixed(5)},${y.toFixed(5)}`).join(';'),
    litLength,
    barLength,
    comfortLength,
  }
}

/** Balanced/comfort cost: the factors, plus recent reports (× `reportWeight`) and the trip's avoided areas. */
function cost(s: Scored, weights: Weights, reportWeight = 0, recent: LatLng[] = [], avoidAreas: LatLng[] = []): number {
  return s.segments.reduce((sum, seg) => {
    const reported = recent.some((a) => near(seg.coords, a)) ? reportWeight : 0
    const avoided = avoidAreas.some((a) => near(seg.coords, a)) ? AREA_FACTOR : 1
    return sum + seg.length_m * (1 + reported + FACTOR_KEYS.reduce((a, k) => a + weights[k] * seg.penalties[k], 0)) * avoided
  }, 0)
}

function mainStreets(s: Scored): string[] {
  const byName = new Map<string, number>()
  for (const g of s.segments) if (g.name) byName.set(g.name, (byName.get(g.name) ?? 0) + g.length_m)
  return [...byName.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([n]) => n)
}

function reasonFor(kind: RouteKind, route: Route, fastest: Route, sameAs: RouteKind[], night: boolean): string {
  if (kind === 'fastest') {
    const away = 1 - route.lit_share
    if (night && away > 0.2) return `Shortest walk; about ${Math.round(away * 100)}% of it has no mapped streetlights nearby.`
    return `Shortest walk, mostly along ${route.main_streets[0] ?? 'local streets'}.`
  }
  if (sameAs.includes('fastest')) return 'Same path as the fastest route — it already suits your preferences.'
  const extraMin = Math.max(0, Math.round((route.duration_s - fastest.duration_s) / 60))
  const moreOpen = route.open_businesses - fastest.open_businesses
  const litLen = (name: string) => {
    const segs = route.segments.filter((g) => g.name === name)
    const total = segs.reduce((a, g) => a + g.length_m, 0) || 1
    return segs.reduce((a, g) => a + g.lit_fraction * g.length_m, 0) / total
  }
  const fresh = route.main_streets.filter((s) => !fastest.main_streets.includes(s))
  const litStreet = fresh.find((s) => litLen(s) > 0.7)
  const parts: string[] = []
  if (night && litStreet && route.lit_share > fastest.lit_share + 0.1) parts.push(`stay near the streetlights on ${litStreet}`)
  else parts.push(`use ${fresh[0] ?? route.main_streets[0] ?? 'busier streets'}`)
  if (moreOpen > 0) parts.push(`pass ${moreOpen} more open business${moreOpen === 1 ? '' : 'es'}`)
  if (route.bar_area_share + 0.05 < fastest.bar_area_share) parts.push('skip the busiest bar blocks')
  return `Adds ${extraMin} min to ${parts.join(' and ')}.`
}

/** The server's route errors for places it can't use (docs/API.md, Route errors). The mock has no street data, so it
 * never says no_street_nearby. */
function checkPlaces(points: LatLng[]) {
  points.forEach((p, i) => {
    if (inServiceArea(mockConfig.study_area, p)) return
    const point = i === 0 ? 'origin' : i === points.length - 1 ? 'destination' : 'stop'
    const name = point === 'origin' ? 'Your start' : point === 'destination' ? 'Your destination' : `Stop ${i}`
    throw new ApiError(422, `${name} isn't in ${AREA_CITIES}.`, {
      code: 'outside_area',
      point,
      stop: point === 'stop' ? i : undefined,
    })
  })
  if (points.every((p) => haversineM(points[0], p) < 0.01))
    throw new ApiError(422, 'Your start and destination are the same place.', { code: 'same_place' })
}

function mockSingleRoute(
  req: RouteRequest,
  exactEndpoints = false,
  rawParts?: Map<RouteKind, Scored>,
): Omit<RouteResponse, 'routes'> & { routes: Route[] } {
  const defaults = Object.fromEntries(mockConfig.factors.map((f) => [f.key, f.default_weight])) as Weights
  const weights: Weights = { ...defaults, ...req.weights }
  const at = req.departure_time ? new Date(req.departure_time) : new Date()
  const sun = sunTimes(at, req.origin.lat, req.origin.lng)
  const night = at < sun.sunrise || at > sun.sunset

  const { candidates, snapped } = exactEndpoints
    ? {
        candidates:
          haversineM(req.origin, req.destination) < 0.01 ? [{ legs: [] }] : syntheticCandidates(req.origin, req.destination),
        snapped: { origin: req.origin, destination: req.destination },
      }
    : candidatesFor(req.origin, req.destination)
  const scoreWeights = Object.values(weights).some(Boolean) ? weights : defaults
  const scored = candidates.map((c) => scoreCandidate(c, scoreWeights, at))
  // "Balanced" trades off comfort more lightly than "comfort" does.
  const halfWeights = Object.fromEntries(FACTOR_KEYS.map((k) => [k, weights[k] * BALANCED_FACTOR])) as Weights
  const endpointsAllowed = [req.origin, req.destination].every((p) =>
    pathAvoidsPlaces([[p.lng, p.lat]], req.avoid_places ?? [], AVOIDANCE),
  )
  const eligible = scored.filter(
    (s) =>
      endpointsAllowed &&
      pathAvoidsPlaces(s.geometry.length ? s.geometry : [[req.origin.lng, req.origin.lat]], req.avoid_places ?? [], AVOIDANCE),
  )
  const argmin = (list: Scored[], f: (s: Scored) => number) =>
    list.length ? list.reduce((best, s) => (f(s) < f(best) ? s : best), list[0]) : undefined
  const recent = recentAreasAt(at)
  const avoidAreas = req.avoid_areas ?? []
  const pick: Partial<Record<RouteKind, Scored>> = {
    fastest: argmin(scored, (s) => s.length),
    balanced: argmin(eligible, (s) => cost(s, halfWeights, REPORT_WEIGHT * BALANCED_FACTOR, recent, avoidAreas)),
    comfort: argmin(eligible, (s) => cost(s, weights, REPORT_WEIGHT, recent, avoidAreas)),
  }
  const kinds: RouteKind[] = ['fastest', 'balanced', 'comfort']

  const routes: Route[] = kinds
    .filter((kind) => pick[kind])
    .map((kind) => {
      const s = pick[kind]!
      rawParts?.set(kind, s)
      return {
        kind,
        same_as: kinds.filter((k) => k !== kind && pick[k]?.key === s.key),
        geometry: s.geometry.length ? s.geometry : [[req.origin.lng, req.origin.lat]],
        ...journeyMetrics([s]),
        open_businesses: s.businesses.filter((b) => b.open === true).length,
        reason: '',
        main_streets: mainStreets(s),
        segments: s.segments,
        businesses: s.businesses.filter((b) => b.open === true),
        reported_areas: reportedAreas(s.geometry, [req.origin, req.destination], at),
        legs: [
          {
            from_index: 0,
            to_index: 1,
            segment_start: 0,
            segment_end: s.segments.length,
            distance_m: Math.round(s.length * 10) / 10,
            duration_s: Math.round(s.length / WALK_MPS),
            departure_time: toTorontoIso(at),
            arrival_time: toTorontoIso(new Date(at.getTime() + (s.length / WALK_MPS) * 1000)),
          },
        ],
      }
    })
  const fastest = routes[0]
  const darkDuringWalk = night || routes.some((r) => r.segments.some((s) => s.penalties.lighting > 0))
  for (const r of routes) {
    r.reason = reasonFor(r.kind, r, fastest, r.same_as, darkDuringWalk)
    withReportLine(r)
    if (!rawParts) r.help_places = helpNear(r.geometry, at)
  }

  return {
    request_id: uuid(),
    departure_time: toTorontoIso(at),
    is_night: darkDuringWalk,
    sun: { sunrise: toTorontoIso(sun.sunrise), sunset: toTorontoIso(sun.sunset) },
    snapped: { ...snapped, waypoints: [] },
    routes,
    ...avoidanceResponse(req, routes),
    compute_ms: 40 + Math.round(Math.random() * 120),
    disclaimer: DISCLAIMER,
    attribution: ATTRIBUTION,
  }
}

/** Mock journeys retain the requested order and advance each route kind's clock. */
export function mockRoute(req: RouteRequest): RouteResponse {
  if ((req.avoid_places?.length ?? 0) > AVOIDANCE.max_places)
    throw new ApiError(422, `A maximum of ${AVOIDANCE.max_places} places can be avoided.`)
  if ((req.avoid_areas?.length ?? 0) > (AVOIDANCE.max_areas ?? 5))
    throw new ApiError(422, `A maximum of ${AVOIDANCE.max_areas ?? 5} areas can be avoided on one trip.`)
  const waypoints = req.waypoints ?? []
  if (waypoints.length > 5) throw new ApiError(422, 'A trip supports at most 5 intermediate stops.')
  const points = [req.origin, ...waypoints, req.destination]
  checkPlaces(points)
  if (!waypoints.length) return mockSingleRoute(req)
  const start = req.departure_time ? new Date(req.departure_time) : new Date()
  const kinds: RouteKind[] = ['fastest', 'balanced', 'comfort']
  let night = false
  const routes = kinds
    .map((kind): Route | null => {
      const parts: Route[] = []
      const raw: Scored[] = []
      const legs: RouteLeg[] = []
      let elapsed = 0
      let segmentEnd = 0
      for (let i = 1; i < points.length; i++) {
        const departure = new Date(start.getTime() + elapsed * 1000)
        const rawParts = new Map<RouteKind, Scored>()
        const result = mockSingleRoute(
          {
            ...req,
            waypoints: undefined,
            origin: points[i - 1],
            destination: points[i],
            departure_time: toTorontoIso(departure),
          },
          true,
          rawParts,
        )
        night ||= result.is_night
        const part = result.routes.find((r) => r.kind === kind)
        if (!part) return null
        const scored = rawParts.get(kind)!
        raw.push(scored)
        parts.push(part)
        legs.push({
          from_index: i - 1,
          to_index: i,
          segment_start: segmentEnd,
          segment_end: segmentEnd + part.segments.length,
          distance_m: part.distance_m,
          duration_s: part.duration_s,
          departure_time: toTorontoIso(departure),
          arrival_time: toTorontoIso(new Date(start.getTime() + (elapsed + scored.length / WALK_MPS) * 1000)),
        })
        segmentEnd += part.segments.length
        elapsed += scored.length / WALK_MPS
      }
      const businesses = new Map<string, Business>()
      parts.forEach((p, i) =>
        p.businesses
          .filter((b) => b.open === true)
          .forEach((b) => {
            if (!businesses.has(b.id)) businesses.set(b.id, { ...b, passes_at: b.passes_at ?? legs[i].departure_time })
          }),
      )
      const streets = new Map<string, number>()
      parts
        .flatMap((p) => p.segments)
        .forEach((s) => {
          if (s.name) streets.set(s.name, (streets.get(s.name) ?? 0) + s.length_m)
        })
      return {
        ...parts[0],
        kind,
        same_as: [],
        geometry: parts.flatMap((p, i) => (i === 0 ? p.geometry : p.geometry.slice(1))),
        ...journeyMetrics(raw),
        businesses: [...businesses.values()],
        open_businesses: businesses.size,
        segments: parts.flatMap((p) => p.segments),
        legs,
        main_streets: [...streets]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2)
          .map(([name]) => name),
        reason: '',
        reported_areas: MOCK_RECENT_AREAS.filter((a) => parts.some((p) => p.reported_areas?.includes(a))).filter(
          (a) => !points.some((p) => near([[p.lng, p.lat]], a)),
        ),
      }
    })
    .filter((route): route is Route => route !== null)
  for (const route of routes) {
    route.same_as = routes
      .filter((r) => r !== route && JSON.stringify(r.geometry) === JSON.stringify(route.geometry))
      .map((r) => r.kind)
    route.reason = reasonFor(route.kind, route, routes[0], route.same_as, night)
    withReportLine(route)
    route.help_places = helpNear(route.geometry, start)
  }
  const sun = sunTimes(start, req.origin.lat, req.origin.lng)
  return {
    request_id: uuid(),
    departure_time: toTorontoIso(start),
    is_night: night,
    sun: { sunrise: toTorontoIso(sun.sunrise), sunset: toTorontoIso(sun.sunset) },
    snapped: { origin: req.origin, destination: req.destination, waypoints },
    routes,
    ...avoidanceResponse(req, routes),
    compute_ms: 100,
    disclaimer: DISCLAIMER,
    attribution: ATTRIBUTION,
  }
}

function avoidanceResponse(req: RouteRequest, routes: Route[]) {
  return {
    avoidance: { radius_m: AVOIDANCE.radius_m, clearance_m: AVOIDANCE.clearance_m, places: req.avoid_places ?? [] },
    unavailable_routes: (['balanced', 'comfort'] as const)
      .filter((kind) => !routes.some((r) => r.kind === kind))
      .map((kind) => ({
        kind,
        reason: `No mock walking route can keep ${AVOIDANCE.radius_m} m from all your avoided places. Edit your places to avoid or choose different stops.`,
      })),
  }
}
