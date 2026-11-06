import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { pathAvoidsPlaces, storedAvoidPlaces, storeAvoidPlaces } from '../src/lib/avoidPlaces.ts'
import { validateRouteResponse } from '../src/api/routeValidation.ts'
import { routeTripKey } from '../src/lib/tripStops.ts'
import { DEFAULT_AVOIDANCE } from '../src/lib/avoidancePolicy.ts'
import { mockRoute } from '../src/mocks/routes.ts'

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
    assert.equal(storedAvoidPlaces().length, 20)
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
