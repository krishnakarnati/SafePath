import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { pathAvoidsPlaces, storedAvoidPlaces, storeAvoidPlaces } from '../src/lib/avoidPlaces.ts'
import { validateRouteResponse } from '../src/api/routeValidation.ts'
import { routeTripKey } from '../src/lib/tripStops.ts'
import { DEFAULT_AVOIDANCE } from '../src/lib/avoidancePolicy.ts'
import { mockRoute } from '../src/mocks/routes.ts'
import { cyclingFixture } from './cyclingFixture.ts'

const a = { lat: 43.4728, lng: -80.5421 }
const b = { lat: 43.4643, lng: -80.5204 }
const request = { origin: a, destination: b, departure_time: '2026-11-13T22:55:00-05:00' }

test('avoidance checks full lines and the 200 m buffer, not only vertices', () => {
  const center = { lat: 43.46, lng: -80.52 }
  assert.equal(
    pathAvoidsPlaces(
      [
        [-80.53, 43.46],
        [-80.51, 43.46],
      ],
      [center],
    ),
    false,
  )
  assert.equal(
    pathAvoidsPlaces(
      [
        [-80.53, 43.463],
        [-80.51, 43.463],
      ],
      [center],
    ),
    true,
  )
  assert.equal(pathAvoidsPlaces([[-80.52, 43.46]], [center]), false)
  assert.equal(
    pathAvoidsPlaces(
      [
        [-80.53, 43.46],
        [-80.51, 43.46],
      ],
      [],
    ),
    true,
  )
})

test('saved avoidance entries survive reload; malformed data and oversized lists are handled', () => {
  const dom = new JSDOM('', { url: 'http://localhost' })
  Object.assign(globalThis, { window: dom.window })
  try {
    const place = { id: 'one', label: 'Avoided place', labelSource: 'generic' as const, position: a }
    storeAvoidPlaces([place])
    assert.deepEqual(storedAvoidPlaces(), [place])
    dom.window.localStorage.setItem(
      'safepath.avoidPlaces',
      JSON.stringify([place, { ...place, position: { lat: 95, lng: 1 } }, null]),
    )
    assert.deepEqual(storedAvoidPlaces(), [place])
    dom.window.localStorage.setItem('safepath.avoidPlaces', '{broken')
    assert.deepEqual(storedAvoidPlaces(), [])
    dom.window.localStorage.setItem('safepath.avoidPlaces', JSON.stringify(Array.from({ length: 25 }, () => place)))
    assert.equal(storedAvoidPlaces().length, 25, 'startup must preserve entries until the server policy is known')
    assert.equal(storedAvoidPlaces(DEFAULT_AVOIDANCE).length, DEFAULT_AVOIDANCE.max_places)
    storeAvoidPlaces([])
    assert.deepEqual(storedAvoidPlaces(), [])
  } finally {
    dom.window.close()
    Reflect.deleteProperty(globalThis, 'window')
  }
})

test('mock fastest ignores the list and unavailable comfort routes are explicit', () => {
  const baseline = mockRoute(request)
  const withAvoidance = mockRoute({ ...request, avoid_places: [a] })
  assert.deepEqual(
    withAvoidance.routes.map((r) => r.kind),
    ['fastest'],
  )
  assert.deepEqual(withAvoidance.routes[0].geometry, baseline.routes[0].geometry)
  assert.equal(withAvoidance.routes[0].distance_m, baseline.routes[0].distance_m)
  assert.equal(withAvoidance.unavailable_routes?.length, 2)
  assert.deepEqual(withAvoidance.avoidance, {
    radius_m: DEFAULT_AVOIDANCE.radius_m,
    clearance_m: DEFAULT_AVOIDANCE.clearance_m,
    places: [a],
  })
  assert.equal(validateRouteResponse({ ...request, avoid_places: [a] }, withAvoidance), withAvoidance)
  for (const bad of [
    { ...withAvoidance, avoidance: undefined },
    { ...withAvoidance, avoidance: { radius_m: 100, places: [a] } },
  ]) {
    assert.throws(() => validateRouteResponse({ ...request, avoid_places: [a] }, bad), /places to avoid/)
  }
})

test('multi-stop mocks preserve fastest and never stitch a missing constrained leg into a route', () => {
  const req = { ...request, destination: a, waypoints: [b], avoid_places: [b] }
  const result = mockRoute(req)
  assert.deepEqual(
    result.routes.map((r) => r.kind),
    ['fastest'],
  )
  assert.equal(result.routes[0].legs?.length, 2)
  assert.equal(result.unavailable_routes?.length, 2)
  assert.notEqual(routeTripKey(req), routeTripKey({ ...req, avoid_places: [] }))
})

test('legacy search labels are removed from storage without losing their coordinates', () => {
  const dom = new JSDOM('', { url: 'http://localhost' })
  Object.assign(globalThis, { window: dom.window })
  try {
    dom.window.localStorage.setItem(
      'safepath.avoidPlaces',
      JSON.stringify([
        { id: 'old', label: 'Google search content', position: a },
        { id: 'long', label: 'G'.repeat(200), position: b },
        { id: 'user', label: 'My own label', labelSource: 'user', position: b },
      ]),
    )
    const saved = storedAvoidPlaces()
    assert.equal(saved.length, 3)
    assert.equal(saved[0].label, 'Avoided place')
    assert.equal(saved[1].label, 'Avoided place')
    assert.equal(saved[2].label, 'My own label')
    assert.ok(!dom.window.localStorage.getItem('safepath.avoidPlaces')!.includes('Google search content'))
    assert.deepEqual(storedAvoidPlaces(), saved)
  } finally {
    dom.window.close()
    Reflect.deleteProperty(globalThis, 'window')
  }
})

test('clearance and response validation use the supplied server policy', () => {
  const policy = { radius_m: 350, clearance_m: 351, max_places: 10 }
  const center = { lat: 43.46, lng: -80.52 }
  const path: [number, number][] = [
    [-80.53, 43.463],
    [-80.51, 43.463],
  ]
  assert.equal(pathAvoidsPlaces(path, [center]), true)
  assert.equal(pathAvoidsPlaces(path, [center], policy), false)
  const req = { ...request, avoid_places: [a] }
  const res = mockRoute(req)
  assert.throws(() => validateRouteResponse(req, res, policy), /places to avoid/)
  const applied = { ...res, avoidance: { ...policy, places: [a] } }
  assert.equal(validateRouteResponse(req, applied, policy), applied)
})

test('storage follows server limits above and below 20 without erasing entries on read', () => {
  const dom = new JSDOM('', { url: 'http://localhost' })
  Object.assign(globalThis, { window: dom.window })
  try {
    const entries = Array.from({ length: 28 }, (_, i) => ({
      id: String(i),
      label: `My place ${i}`,
      labelSource: 'user' as const,
      position: a,
    }))
    const larger = { ...DEFAULT_AVOIDANCE, max_places: 30 }
    const smaller = { ...DEFAULT_AVOIDANCE, max_places: 5 }
    storeAvoidPlaces(entries, larger)
    assert.equal(storedAvoidPlaces().length, 28)
    assert.equal(storedAvoidPlaces(larger).length, 28)
    assert.equal(storedAvoidPlaces(smaller).length, 5)
    assert.equal(JSON.parse(dom.window.localStorage.getItem('safepath.avoidPlaces')!).length, 28)
    storeAvoidPlaces(entries, smaller)
    assert.equal(storedAvoidPlaces().length, 5)
  } finally {
    dom.window.close()
    Reflect.deleteProperty(globalThis, 'window')
  }
})

/** The API client against a test origin, with fetch left to each test. */
async function clientServer() {
  const { createServer } = await import('vite')
  return createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/avoidance',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    plugins: [
      {
        name: 'avoidance-client-test-env',
        enforce: 'pre',
        resolveId(id) {
          if (id === '../lib/env') return '\0avoidance-client-env'
        },
        load(id) {
          if (id === '\0avoidance-client-env') return `export const env = {apiUrl:'http://test.invalid',useMock:false};`
        },
      },
    ],
  })
}

test('concurrent route calls validate their caller policy independently of configuration fetches', async () => {
  const server = await clientServer()
  const originalFetch = globalThis.fetch
  const pending: ((response: Response) => void)[] = []
  const req = { ...request, avoid_places: [a] }
  const policy1 = { ...DEFAULT_AVOIDANCE }
  const policy2 = { radius_m: 350, clearance_m: 351, max_places: 30 }
  const response = mockRoute(req)
  try {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/config'))
        return new Response(JSON.stringify({ avoidance: { radius_m: 900, clearance_m: 901, max_places: 40 } }))
      return new Promise<Response>((resolve) => pending.push(resolve))
    }
    const { api } = await server.ssrLoadModule('/src/api/client.ts')
    const first = api.postRoute(req, policy1)
    const second = api.postRoute(req, policy2)
    await api.getConfig()
    assert.equal(pending.length, 2)
    pending[1](new Response(JSON.stringify({ ...response, avoidance: { ...policy2, places: [a] } })))
    pending[0](new Response(JSON.stringify(response)))
    const result = await Promise.all([first, second])
    assert.equal(result[0].avoidance.radius_m, policy1.radius_m)
    assert.equal(result[1].avoidance.radius_m, policy2.radius_m)
  } finally {
    globalThis.fetch = originalFetch
    await server.close()
  }
})

test('cycling sends places to avoid only when there are some, and checks the backend applied them', async () => {
  const server = await clientServer()
  const originalFetch = globalThis.fetch
  const sent: Record<string, unknown>[] = []
  let reply = (): Response => new Response(JSON.stringify(cyclingFixture()))
  const cycling = { ...request, mode: 'cycling' as const }
  try {
    globalThis.fetch = async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)))
      return reply()
    }
    const { api } = await server.ssrLoadModule('/src/api/client.ts')
    await api.postCyclingRoute({ ...cycling, avoid_places: [] }, DEFAULT_AVOIDANCE)
    assert.equal('avoid_places' in sent[0], false, 'nothing new for a backend from before cycling took them')

    const req = { ...cycling, avoid_places: [a] }
    await assert.rejects(api.postCyclingRoute(req, DEFAULT_AVOIDANCE), /needs an update to support places to avoid/)
    assert.deepEqual(sent[1].avoid_places, [a])
    reply = () =>
      new Response(JSON.stringify({ ...cyclingFixture(), avoidance: { radius_m: 200, clearance_m: 201, places: [a] } }))
    assert.deepEqual((await api.postCyclingRoute(req, DEFAULT_AVOIDANCE)).avoidance.places, [a])
    // A backend from before refuses the field: say what's wrong rather than pass on the validation message.
    reply = () => new Response(JSON.stringify({ detail: [{ msg: 'Extra inputs are not permitted' }] }), { status: 422 })
    await assert.rejects(api.postCyclingRoute(req, DEFAULT_AVOIDANCE), /needs an update to support places to avoid/)
    await assert.rejects(api.postCyclingRoute(cycling, DEFAULT_AVOIDANCE), /Extra inputs are not permitted/)
  } finally {
    globalThis.fetch = originalFetch
    await server.close()
  }
})
