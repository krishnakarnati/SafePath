import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApiError } from '../src/api/errors.ts'
import { mockConfig } from '../src/mocks/data.ts'
import { mockRoute } from '../src/mocks/routes.ts'
import { AREA_MESSAGES, inServiceArea, routeLimitNotice } from '../src/lib/serviceArea.ts'

const area = mockConfig.study_area
const uptown = { lat: 43.4643, lng: -80.5204 }
const toronto = { lat: 43.6532, lng: -79.3832 }
const departure_time = '2026-11-13T22:55:00-05:00'

test('the service area is the outline plus a small margin, so the app never refuses a place the server accepts', () => {
  assert.equal(inServiceArea(area, uptown), true)
  assert.equal(inServiceArea(area, toronto), false)
  // The outline's north-west corner is [-80.62, 43.52]: 300 m north of it still routes, 3 km doesn't.
  assert.equal(inServiceArea(area, { lat: 43.52 + 300 / 111_000, lng: -80.62 }), true)
  assert.equal(inServiceArea(area, { lat: 43.52 + 3000 / 111_000, lng: -80.62 }), false)
  // Before the config (and its outline) loads, nothing is refused.
  assert.equal(inServiceArea(null, toronto), true)
})

test('a place outside the area is a calm notice naming that place, not "Couldn’t get routes"', () => {
  const routeError = (req: Parameters<typeof mockRoute>[0]) => {
    try {
      mockRoute(req)
    } catch (err) {
      return err as ApiError
    }
    assert.fail('expected a 422')
  }
  const end = routeError({ origin: uptown, destination: toronto, departure_time })
  assert.equal(end.code, 'outside_area')
  assert.equal(end.point, 'destination')
  assert.deepEqual(routeLimitNotice(end), {
    title: 'Outside SafePath’s area',
    message: "Your destination isn't in Kitchener, Waterloo or Cambridge.",
  })
  const stop = routeError({ origin: uptown, destination: uptown, waypoints: [toronto], departure_time })
  assert.equal(stop.message, "Stop 1 isn't in Kitchener, Waterloo or Cambridge.")
  assert.equal(stop.stop, 1)
  const same = routeError({ origin: uptown, destination: uptown, departure_time })
  assert.equal(routeLimitNotice(same)?.title, 'Same place')

  // Inside the area but far from a street (the server tells the two apart).
  const field = new ApiError(422, 'Your start is too far from a mapped street or path. Pick a spot closer to a street.', {
    code: 'no_street_nearby',
    point: 'origin',
  })
  assert.equal(routeLimitNotice(field)?.title, 'No street nearby')
  // Anything else is still a real failure, with Try again.
  assert.equal(routeLimitNotice(new ApiError(422, 'No walking route connects these two places.')), null)
  assert.equal(routeLimitNotice(new ApiError(503, 'Unavailable', { code: 'outside_area' })), null)
})

test('the messages say what SafePath covers, and none of them mention walking only', () => {
  for (const message of Object.values(AREA_MESSAGES)) {
    assert.match(message, /SafePath/)
    assert.doesNotMatch(message, /walk/i)
  }
})

test('the client keeps the code, place and stop number from a route 422', async () => {
  const { createServer } = await import('vite')
  const server = await createServer({
    cacheDir: 'node_modules/.vite-test/service-area',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    plugins: [
      {
        name: 'service-area-client-test-env',
        enforce: 'pre',
        resolveId(id) {
          if (id === '../lib/env') return '\0service-area-client-env'
        },
        load(id) {
          if (id === '\0service-area-client-env') return `export const env = {apiUrl:'http://test.invalid',useMock:false};`
        },
      },
    ],
  })
  const originalFetch = globalThis.fetch
  try {
    const body = { detail: "Stop 2 isn't in Kitchener, Waterloo or Cambridge.", code: 'outside_area', point: 'stop', stop: 2 }
    globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 422 })
    const { api } = await server.ssrLoadModule('/src/api/client.ts')
    await assert.rejects(
      api.postRoute({ origin: uptown, destination: uptown }, { radius_m: 200, clearance_m: 201, max_places: 20 }),
      {
        status: 422,
        message: body.detail,
        code: 'outside_area',
        point: 'stop',
        stop: 2,
      },
    )
  } finally {
    globalThis.fetch = originalFetch
    await server.close()
  }
})
