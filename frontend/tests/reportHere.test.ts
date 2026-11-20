import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Business, RouteRequest } from '../src/api/types.ts'
import { validateRouteResponse } from '../src/api/routeValidation.ts'
import { nearestHelp, unavoidedAreas } from '../src/lib/reportHere.ts'
import { DC_TO_UPTOWN } from '../src/mocks/geodata.ts'
import { MOCK_RECENT_AREAS, MOCK_REPORT_LINE, mockRoute } from '../src/mocks/routes.ts'

const help = (id: string, lat: number, open: boolean | null): Business => ({
  id,
  name: id,
  category: 'police',
  lat,
  lng: -80.52,
  opening_hours: null,
  open,
  closes_at: null,
})

test('nearest help skips places known to be closed but keeps unknown hours', () => {
  const from = { lat: 43.46, lng: -80.52 }
  const places = [help('closed', 43.4601, false), help('unknown', 43.462, null), help('far', 43.47, true)]
  assert.equal(nearestHelp(places, from)?.place.id, 'unknown')
  assert.equal(nearestHelp([help('closed', 43.4601, false)], from), null)
})

test('an area already avoided on this trip is not offered again, even if its centre moved a little', () => {
  const area = { lat: 43.46, lng: -80.52 }
  const moved = { lat: 43.4601, lng: -80.52 } // ~11 m
  assert.deepEqual(unavoidedAreas([moved], [area]), [])
  assert.deepEqual(unavoidedAreas([moved], []), [moved])
  assert.deepEqual(unavoidedAreas(undefined, [area]), [])
})

const now = (): RouteRequest => ({
  origin: DC_TO_UPTOWN.origin,
  destination: DC_TO_UPTOWN.destination,
  departure_time: null,
})

test('mock: the demo walk passes the seeded reported area and says so', () => {
  const fastest = mockRoute(now()).routes[0]
  assert.deepEqual(fastest.reported_areas, MOCK_RECENT_AREAS)
  assert.ok(fastest.reason.endsWith(MOCK_REPORT_LINE))
  // Planned for tomorrow the area has faded; planned for before the reports it wasn't there yet.
  for (const hours of [24, -2]) {
    const at = new Date(Date.now() + hours * 3600_000).toISOString()
    assert.deepEqual(mockRoute({ ...now(), departure_time: at }).routes[0].reported_areas, [], `${hours} h`)
  }
})

test('mock: rerouting around the area changes balanced and comfort, never fastest', () => {
  const before = mockRoute(now())
  const after = mockRoute({ ...now(), avoid_areas: MOCK_RECENT_AREAS })
  assert.deepEqual(after.routes[0].geometry, before.routes[0].geometry)
  for (const r of after.routes.slice(1)) assert.deepEqual(r.reported_areas, [], `${r.kind} still passes the area`)
})

test('an older backend that ignores avoid_areas is caught instead of showing the same route', () => {
  const req = { ...now(), avoid_areas: MOCK_RECENT_AREAS }
  const res = mockRoute(req)
  assert.doesNotThrow(() => validateRouteResponse(req, res))
  const old = {
    ...res,
    routes: res.routes.map((r) => {
      const copy = { ...r }
      delete copy.reported_areas
      return copy
    }),
  }
  assert.throws(() => validateRouteResponse(req, old), /needs an update/)
})
