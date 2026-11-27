import { cyclingFixture } from './cyclingFixture.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cyclingResponse } from '../src/api/cycling.ts'
import type { RouteRequest } from '../src/api/types.ts'
import { groupOf, groupRoutes } from '../src/lib/routeGroups.ts'
import { routeTripKey } from '../src/lib/tripStops.ts'
import { plannerRouteLayers } from '../src/components/map/layers.ts'

const request: RouteRequest = {
  mode: 'cycling',
  origin: { lat: 43.45, lng: -80.54 },
  destination: { lat: 43.451, lng: -80.539 },
  departure_time: null,
}

test('cycling adapter preserves actual geometry/scores and never invents walking metrics', () => {
  const raw = cyclingFixture()
  const response = cyclingResponse(request, raw)
  assert.equal(response.mode, 'cycling')
  assert.deepEqual(response.routes[0].geometry, raw.routes[0].geometry)
  assert.equal(response.routes[0].comfort_score, 50)
  assert.equal(response.routes[0].segments[0].score, 0.5)
  assert.equal(response.routes[0].lit_share, undefined)
  assert.equal(response.routes[0].open_businesses, undefined)
  const groups = groupRoutes(response.routes)
  assert.deepEqual(
    groups.filter((g) => !g.secondary).map((g) => g.primary),
    ['fastest', 'comfort'],
  )
  assert.equal(groups.find((g) => g.primary === 'balanced')?.secondary, true)
  assert.ok(groups.every((g) => !/comfort [0-9]|Lowest estimated|Reported traffic/i.test(g.highlight)))
})

test('identical cycling alternatives resolve to a selectable shared group', () => {
  const raw = cyclingFixture()
  raw.routes.forEach((r) => {
    r.same_as = ['fastest', 'balanced', 'comfort'].filter((k) => k !== r.kind) as typeof r.same_as
  })
  const groups = groupRoutes(cyclingResponse(request, raw).routes)
  assert.equal(groups.length, 1)
  assert.equal(groupOf(groups, 'balanced'), groups[0])
  assert.equal(groupOf(groups, 'comfort'), groups[0])
})

test('wrong mode, malformed metrics and silently dropped stops fail clearly', () => {
  assert.throws(() => cyclingResponse(request, { ...cyclingFixture(), mode: 'walking' } as never), /valid cycling alternatives/)
  const bad = cyclingFixture()
  bad.routes[0].segments[0].score = NaN
  assert.throws(() => cyclingResponse(request, bad), /valid cycling alternatives/)
  const badTemporal = cyclingFixture()
  badTemporal.routes[0].time_aware!.dark_share = NaN
  assert.throws(() => cyclingResponse(request, badTemporal), /valid cycling alternatives/)
  assert.throws(() => cyclingResponse({ ...request, waypoints: [request.origin] }, cyclingFixture()), /Remove intermediate stops/)
  assert.notEqual(routeTripKey(request), routeTripKey({ ...request, mode: 'walking' }))
})

test('cycling options that can’t keep clear of places to avoid are left out, but only with the reason', () => {
  const reason = 'No cycling route can keep 200 m from all your avoided places.'
  const onlyFastest = () => {
    const raw = cyclingFixture()
    raw.routes = raw.routes.filter((r) => r.kind === 'fastest')
    return raw
  }
  const raw = onlyFastest()
  raw.unavailable_routes = (['balanced', 'comfort'] as const).map((kind) => ({ kind, reason }))
  raw.avoidance = { radius_m: 200, clearance_m: 201, places: [request.origin] }
  const response = cyclingResponse(request, raw)
  assert.deepEqual(
    response.routes.map((r) => r.kind),
    ['fastest'],
  )
  assert.deepEqual(response.unavailable_routes, raw.unavailable_routes)
  assert.deepEqual(response.avoidance, raw.avoidance)
  assert.deepEqual(
    groupRoutes(response.routes).map((g) => g.primary),
    ['fastest'],
  )
  assert.deepEqual(cyclingResponse(request, cyclingFixture()).unavailable_routes, [])
  // Missing without a reason, or Fastest said to be unavailable: not a response to show.
  assert.throws(() => cyclingResponse(request, onlyFastest()), /valid cycling alternatives/)
  const noFastest = cyclingFixture()
  noFastest.routes = noFastest.routes.filter((r) => r.kind !== 'fastest')
  noFastest.unavailable_routes = [{ kind: 'fastest', reason }]
  assert.throws(() => cyclingResponse(request, noFastest), /valid cycling alternatives/)
})

test('cycling map layers use actual segment geometry, with the other routes muted', () => {
  const routes = cyclingResponse(request, cyclingFixture()).routes
  const layers = plannerRouteLayers({
    routes,
    selected: 'comfort',
    theme: 'dark',
    satellite: false,
    onSelectRoute() {},
    onSegmentClick() {},
  })
  const selected = layers.find((layer) => layer.id === 'route-segments')!
  assert.equal((selected.props.data as unknown[])[0], routes[2].segments[0])
  const muted = layers.find((layer) => layer.id === 'routes-muted')!
  assert.deepEqual(
    (muted.props.data as typeof routes).map((route) => route.kind),
    routes.filter((route) => route.kind !== 'comfort').map((route) => route.kind),
  )
})

test('cycling levels migrate numeric settings and keep detour internal at 50', async () => {
  const {
    CYCLING_DEFAULTS,
    CYCLING_FACTORS,
    cyclingLevelValue,
    cyclingValueLevel,
    normalizeCyclingPreferences,
    storedCyclingPreferences,
    storeCyclingPreferences,
  } = await import('../src/lib/cyclingPreferences.ts')
  assert.deepEqual([0, 1, 2, 3].map(cyclingLevelValue), [0, 25, 60, 100])
  assert.deepEqual([0, 25, 60, 100].map(cyclingValueLevel), [0, 1, 2, 3])
  assert.equal(CYCLING_FACTORS.length, 6)
  assert.deepEqual(CYCLING_DEFAULTS, {
    traffic_avoidance: 60,
    infrastructure_preference: 100,
    high_speed_avoidance: 60,
    residential_preference: 60,
    lighting: 60,
    businesses: 25,
    route_directness: 50,
  })
  const legacy = {
    traffic_avoidance: 60,
    infrastructure_preference: 75,
    high_speed_avoidance: 60,
    residential_preference: 50,
    route_directness: 100,
  }
  const normalized = normalizeCyclingPreferences(legacy)
  assert.equal(normalized.infrastructure_preference, 60)
  assert.equal(normalized.residential_preference, 60)
  assert.equal(normalized.route_directness, 50)
  assert.equal(cyclingValueLevel(80), 2)
  assert.deepEqual(normalizeCyclingPreferences(null), CYCLING_DEFAULTS)
  assert.deepEqual(normalizeCyclingPreferences({ traffic_avoidance: NaN, infrastructure_preference: 101 }), CYCLING_DEFAULTS)
  let saved = JSON.stringify(legacy)
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: () => saved,
        setItem: (_key: string, value: string) => {
          saved = value
        },
      },
    },
  })
  try {
    assert.deepEqual(storedCyclingPreferences(), normalized)
    assert.equal('route_directness' in JSON.parse(saved), false)
    storeCyclingPreferences({ ...CYCLING_DEFAULTS, traffic_avoidance: 25 })
    assert.equal(storedCyclingPreferences().traffic_avoidance, 25)
    saved = '{bad json'
    assert.deepEqual(storedCyclingPreferences(), CYCLING_DEFAULTS)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('cycling summaries are concise while full explanations and temporal metrics survive in Details data', () => {
  const raw = cyclingFixture()
  raw.routes[2].protected_dedicated_distance_m = 200
  raw.departure_time = '2026-11-22T19:00:00-05:00'
  raw.is_night = true
  raw.sun = { sunrise: '2026-11-22T07:00:00-05:00', sunset: '2026-11-22T17:00:00-05:00' }
  const response = cyclingResponse(request, raw)
  assert.equal(response.is_night, true)
  assert.deepEqual(response.sun, raw.sun)
  assert.equal(response.departure_time, raw.departure_time)
  const groups = groupRoutes(response.routes)
  assert.equal(groups.find((g) => g.primary === 'comfort')?.highlight, 'More dedicated cycling paths · Similar time')
  assert.ok(groups.every((g) => !/comfort [0-9]|Lowest estimated|Cycling comparison/.test(g.highlight)))
  const comfortable = response.routes.find((r) => r.kind === 'comfort')!
  assert.equal(comfortable.reason, 'Cycling comparison comfort')
  assert.ok(comfortable.mode === 'cycling')
  assert.equal(comfortable.cycling.time_aware?.expected_open_businesses, 2)
})

test('cycling notices whitelist material structured access issues, never raw warning strings', async () => {
  const { cyclingNotices, cyclingErrorMessage } = await import('../src/lib/cyclingPresentation.ts')
  const raw = cyclingFixture()
  const source = raw.routes[0]
  source.warnings = ['Dijkstra diagnostics', 'OSM access assumptions apply', 'locked: arbitrary exception']
  source.connector_distance_m = 30
  let route = cyclingResponse(request, raw).routes[0]
  assert.ok(route.mode === 'cycling')
  assert.deepEqual(cyclingNotices(route), [])
  Object.assign(source, {
    snapped_origin: { distance_m: 80, fallback_used: false },
    snapped_destination: { distance_m: 2, fallback_used: true },
    endpoint_access_used: true,
  })
  route = cyclingResponse(request, raw).routes[0]
  assert.ok(route.mode === 'cycling')
  assert.deepEqual(
    cyclingNotices(route).map((n) => n.kind),
    ['check_start', 'check_end', 'check_access'],
  )
  assert.ok(cyclingNotices(route).every((n) => !/80|Dijkstra|OSM|exception|locked/.test(n.text)))
  assert.deepEqual(route.cycling.warnings.slice(1), source.warnings, 'diagnostics are preserved')
  assert.doesNotMatch(cyclingErrorMessage({ status: 503 }), /traceback|cache|SQL|Dijkstra/i)
  assert.match(cyclingErrorMessage({ status: 422 }, true), /one destination/)
})

test('cycling comparisons require actual improvement, and identical paths stay neutral', async () => {
  const { cyclingSummary } = await import('../src/lib/cyclingPresentation.ts')
  const raw = cyclingFixture()
  const response = cyclingResponse(request, raw)
  const fastest = response.routes[0],
    comfort = response.routes[2]
  assert.ok(fastest.mode === 'cycling' && comfort.mode === 'cycling')
  assert.equal(cyclingSummary(comfort, fastest, ['comfort']), 'Comfort alternative · Similar time')
  comfort.cycling.time_aware!.expected_open_businesses = 5
  assert.equal(cyclingSummary(comfort, fastest, ['comfort']), 'More businesses expected open nearby · Similar time')
  comfort.geometry = fastest.geometry
  assert.equal(cyclingSummary(comfort, fastest, ['comfort']), 'Same route as Fastest')
})

test('cycling cards and Details format the actual extra duration consistently across minute boundaries', async () => {
  const { cyclingSummary, cyclingExtraTime } = await import('../src/lib/cyclingPresentation.ts')
  for (const [fastestSeconds, extra, expected] of [
    [89, 2, 'Similar time'],
    [91, 58, '1 min'],
    [89, 29, 'Similar time'],
    [89, 30, '1 min'],
    [91, 90, '2 min'],
    [1, 3600, '1 h'],
  ] as const) {
    const raw = cyclingFixture()
    raw.routes[0].duration_s = fastestSeconds
    raw.routes[2].duration_s = fastestSeconds + extra
    raw.routes[2].extra_duration_s = extra
    const response = cyclingResponse(request, raw)
    const fastest = response.routes[0],
      comfortable = response.routes[2]
    assert.ok(fastest.mode === 'cycling' && comfortable.mode === 'cycling')
    assert.equal(cyclingExtraTime(extra), expected)
    assert.ok(cyclingSummary(comfortable, fastest, ['comfort']).endsWith(expected === 'Similar time' ? expected : `+${expected}`))
  }
})
