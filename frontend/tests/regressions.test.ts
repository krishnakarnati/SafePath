import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createServer } from 'vite'
import { mockRoute } from '../src/mocks/routes.ts'
import { mockConfig } from '../src/mocks/data.ts'
import { MOCK_HEARD, mockAsk } from '../src/mocks/ask.ts'
import { validateRouteResponse } from '../src/api/routeValidation.ts'
import { cyclingResponse } from '../src/api/cycling.ts'
import { quickPickTarget, routeTripKey } from '../src/lib/tripStops.ts'
import type { Business, RouteRequest, RouteResponse } from '../src/api/types.ts'
import { journeyMetrics } from '../src/mocks/metrics.ts'
import { BUSINESS_SEEDS } from '../src/mocks/geodata.ts'
import { mercatorPx, splitBadges } from '../src/lib/businessMarkers.ts'
import { groupOf, groupRoutes, tradeOff } from '../src/lib/routeGroups.ts'
import { cyclingFixture } from './cyclingFixture.ts'

const a = { lat: 43.4728, lng: -80.5421 }
const b = { lat: 43.4643, lng: -80.5204 }
const c = { lat: 43.451, lng: -80.4925 }
const request = { origin: a, destination: c, waypoints: [b], departure_time: '2026-11-13T22:55:00-05:00' }

test('old APIs cannot silently drop waypoints', () => {
  const good = mockRoute(request)
  assert.equal(validateRouteResponse(request, good), good)
  for (const bad of [
    { ...good, snapped: { origin: a, destination: c } },
    { ...good, routes: good.routes.map((r) => ({ ...r, legs: undefined })) },
    { ...good, snapped: { ...good.snapped, waypoints: [] } },
    { ...good, routes: good.routes.map((r) => ({ ...r, legs: r.legs!.slice(0, 1) })) },
  ])
    assert.throws(() => validateRouteResponse(request, bad), /server needs an update/)
  const direct = { ...request, waypoints: [] }
  const old = mockRoute(direct)
  assert.equal(validateRouteResponse(direct, { ...old, snapped: { origin: a, destination: c } }).request_id, old.request_id)
})

test('setting changes preserve itinerary identity; quick picks have no stale filled-row fallback', () => {
  assert.equal(routeTripKey(request), routeTripKey({ ...request, weights: { lighting: 0 }, departure_time: null }))
  assert.notEqual(routeTripKey(request), routeTripKey({ ...request, waypoints: [c] }))
  const stops = [
    { id: 'start', place: { position: a, label: 'Start', source: 'preset' as const } },
    { id: 'middle', place: null },
    { id: 'end', place: null },
  ]
  assert.equal(quickPickTarget(stops, 'end')?.id, 'end')
  assert.equal(quickPickTarget(stops, null)?.id, 'middle')
  assert.equal(quickPickTarget([stops[0]], null), undefined)
})

test('mock metrics aggregate raw numerators before rounding', () => {
  const parts = [
    { length: 1, litLength: 0.12345, barLength: 0.11111, comfortLength: 0.004 },
    { length: 1, litLength: 0.23456, barLength: 0.22222, comfortLength: 0.0051 },
  ]
  const metrics = journeyMetrics(parts)
  assert.equal(metrics.comfort_score, 0) // Averaging the rounded leg scores would yield 1.
  assert.equal(metrics.lit_share, 0.179)
  assert.equal(metrics.bar_area_share, 0.167)
  assert.equal(metrics.duration_s, 2)
  assert.equal(journeyMetrics([parts[0]]).duration_s + journeyMetrics([parts[1]]).duration_s, 2)
})

test('mock businesses closed on the outward leg count once when open on return', () => {
  const seed = { id: 'regression-return', name: 'Return shop', category: 'cafe', ...a, opening_hours: 'Mo-Su 23:00-24:00' }
  BUSINESS_SEEDS.push(seed)
  try {
    const response = mockRoute({
      origin: a,
      destination: a,
      waypoints: [b],
      departure_time: '2026-11-13T22:55:00-05:00',
      weights: { lighting: 0, businesses: 0, police: 0, bars: 0 },
    })
    for (const route of response.routes) {
      const shops = route.businesses.filter((p) => p.id === seed.id)
      assert.equal(shops.length, 1)
      assert.ok(Date.parse(shops[0].passes_at!) >= Date.parse('2026-11-13T23:00:00-05:00'))
    }
  } finally {
    BUSINESS_SEEDS.pop()
  }
})

test('search drafts, pending routes, camera intent and measured phone padding', async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div><button id="outside">Outside</button></body></html>', {
    url: 'http://localhost',
  })
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    Event: dom.window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  dom.window.HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  let desktop = true
  let cardBottom = 200
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 800 })
  dom.window.matchMedia = (() => ({
    matches: desktop,
    addEventListener() {},
    removeEventListener() {},
  })) as typeof dom.window.matchMedia
  const observers = new Set<() => void>()
  Object.assign(globalThis, {
    ResizeObserver: class {
      callback: () => void
      constructor(callback: () => void) {
        this.callback = callback
        observers.add(callback)
      }
      observe() {}
      disconnect() {
        observers.delete(this.callback)
      }
    },
  })
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return {
      top: 600,
      bottom: this.tagName === 'INPUT' ? 644 : cardBottom,
      left: 20,
      right: 220,
      width: 200,
      height: 44,
      x: 20,
      y: 600,
      toJSON() {},
    }
  }
  const globals = globalThis as typeof globalThis & { __testPlaces?: unknown }
  let fetchFields = async () => {}
  const sessionTokens: unknown[] = []
  globals.__testPlaces = {
    AutocompleteSessionToken: class {},
    AutocompleteSuggestion: {
      fetchAutocompleteSuggestions: async ({ sessionToken }: { sessionToken: unknown }) => {
        sessionTokens.push(sessionToken)
        return {
          suggestions: [
            {
              placePrediction: {
                placeId: 'new',
                mainText: { text: 'New place' },
                secondaryText: { text: '' },
                text: { text: 'New place' },
                toPlace: () => ({ location: { toJSON: () => c }, displayName: 'New place', fetchFields: () => fetchFields() }),
              },
            },
          ],
        }
      },
    },
  }
  const server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/regressions',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    ssr: { noExternal: ['@vis.gl/react-google-maps'] },
    plugins: [
      {
        name: 'regression-test-maps',
        enforce: 'pre',
        resolveId(id) {
          if (id === '@vis.gl/react-google-maps') return '\0test-maps'
          if (id === './map/MapView') return '\0test-map-view'
        },
        load(id) {
          if (id === '\0test-maps')
            return `export const useMapsLibrary = () => globalThis.__testPlaces;
          export const useMap = () => null; export const ColorScheme = {}; export const Map = () => null;
          export const AdvancedMarker = () => null;`
          if (id === '\0test-map-view')
            return `import React from 'react'; export const MapView = (p) => React.createElement('div', {
          'data-testid': 'map', 'data-fit-key': p.fitKey ?? '', 'data-pan-key': p.panTo?.key ?? '',
          'data-pan-position': JSON.stringify(p.panTo?.position ?? null), 'data-padding': JSON.stringify(p.fitPadding),
          'data-layer-count': p.layers.length }, p.children);`
        },
      },
    ],
  })
  const { createRoot } = await import('react-dom/client')
  let root = createRoot(document.getElementById('root')!)
  const flush = async (ms = 0) => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms))
    })
  }
  const button = (name: string) => {
    const matches = [...document.querySelectorAll('button')].filter(
      (el) => el.getAttribute('aria-label') === name || el.textContent?.trim() === name,
    )
    assert.equal(matches.length, 1, `Expected one button: ${name}`)
    return matches[0]
  }
  const click = async (name: string) => {
    await act(async () => button(name).click())
  }
  // The round Preferences button: named "Preferences (customised)" once they're changed.
  const openPreferences = async () => {
    const matches = [...document.querySelectorAll('button')].filter((el) =>
      /^Preferences( \(customised\))?$/.test(el.getAttribute('aria-label') ?? ''),
    )
    assert.equal(matches.length, 1, 'Expected one Preferences button')
    await act(async () => matches[0].click())
  }
  const input = (name: string) =>
    document.getElementById(
      [...document.querySelectorAll('label')].find((l) => l.textContent === name)!.htmlFor,
    ) as HTMLInputElement
  const type = async (el: HTMLInputElement, text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(el, text)
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
  }
  const map = () => document.querySelector('[data-testid="map"]')!
  const reset = async () => {
    await act(async () => root.unmount())
    root = createRoot(document.getElementById('root')!)
  }
  try {
    const { MapsAvailableContext } = await server.ssrLoadModule('/src/lib/mapsAvailable.ts')
    const { PlaceSearch } = await server.ssrLoadModule('/src/components/search/PlaceSearch.tsx')
    const place = { position: a, label: 'Committed start', source: 'preset' }
    await t.test('typing, Escape and blur preserve a committed place; only empty text clears', async () => {
      const changes: unknown[] = []
      await act(async () =>
        root.render(
          React.createElement(PlaceSearch, {
            label: 'Search',
            placeholder: 'Search',
            value: place,
            onChange: (v: unknown) => changes.push(v),
            biasCenter: a,
            bounds: null,
          }),
        ),
      )
      const field = input('Search')
      await act(async () => field.focus())
      await type(field, 'x')
      assert.equal(field.value, 'x')
      assert.equal(changes.length, 0)
      await act(async () => field.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      assert.equal(field.value, place.label)
      await type(field, 'another draft')
      await act(async () => (document.getElementById('outside') as HTMLElement).focus())
      assert.equal(field.value, place.label)
      assert.equal(changes.length, 0)
      await act(async () => field.focus())
      await type(field, '')
      assert.deepEqual(changes, [null])
    })
    await reset()
    await t.test('a delayed search selection survives blur and keeps its pending label', async () => {
      const changes: unknown[] = []
      let resolve!: () => void
      fetchFields = () =>
        new Promise<void>((done) => {
          resolve = done
        })
      await act(async () =>
        root.render(
          React.createElement(PlaceSearch, {
            label: 'Search',
            placeholder: 'Search',
            value: place,
            onChange: (v: unknown) => changes.push(v),
            biasCenter: a,
            bounds: null,
          }),
        ),
      )
      const field = input('Search')
      await act(async () => field.focus())
      await type(field, 'new')
      await flush(300)
      await act(async () =>
        document.querySelector('[role="option"]')!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })),
      )
      await act(async () => (document.getElementById('outside') as HTMLElement).focus())
      assert.equal(field.value, 'New place')
      assert.equal(changes.length, 0)
      await act(async () => resolve())
      assert.deepEqual(changes, [{ position: c, label: 'New place', source: 'search' }])
      fetchFields = async () => {}
    })
    await reset()
    for (const cancellation of ['typing', 'Escape'] as const) {
      await t.test(`${cancellation} cancels a pending pick and the next search uses a fresh session`, async () => {
        const changes: unknown[] = []
        let resolve!: () => void
        fetchFields = () =>
          new Promise<void>((done) => {
            resolve = done
          })
        sessionTokens.length = 0
        await act(async () =>
          root.render(
            React.createElement(PlaceSearch, {
              label: 'Search',
              placeholder: 'Search',
              value: place,
              onChange: (v: unknown) => changes.push(v),
              biasCenter: a,
              bounds: null,
            }),
          ),
        )
        const field = input('Search')
        await act(async () => field.focus())
        await type(field, 'new')
        await flush(300)
        const originalToken = sessionTokens.at(-1)
        assert.ok(originalToken)
        await act(async () =>
          document.querySelector('[role="option"]')!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })),
        )
        if (cancellation === 'Escape') {
          await act(async () => field.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
          assert.equal(field.value, place.label)
        }
        await type(field, 'different search')
        await flush(300)
        assert.notEqual(sessionTokens.at(-1), originalToken)
        await act(async () => resolve())
        assert.equal(changes.length, 0)
        assert.equal(field.value, 'different search')
        fetchFields = async () => {}
      })
      await reset()
    }
    await t.test('upward suggestions use bottom anchoring rather than maximum list height', async () => {
      await act(async () =>
        root.render(
          React.createElement(PlaceSearch, {
            label: 'Search',
            placeholder: 'Search',
            value: null,
            onChange() {},
            biasCenter: a,
            bounds: null,
          }),
        ),
      )
      const field = input('Search')
      await act(async () => field.focus())
      await type(field, 'new')
      await flush(300)
      const list = document.querySelector('[role="listbox"]') as HTMLElement
      assert.ok(list)
      assert.equal(list.style.top, '')
      assert.equal(list.style.bottom, '204px')
    })
    await reset()
    const { api } = await server.ssrLoadModule('/src/api/client.ts')
    api.getConfig = async () => mockConfig
    const pending: {
      request: RouteRequest
      policy: AvoidancePolicy
      resolve: (r: RouteResponse) => void
      reject: (e: Error) => void
    }[] = []
    api.postRoute = (req: RouteRequest, policy: AvoidancePolicy) =>
      new Promise<RouteResponse>((resolve, reject) => pending.push({ request: req, policy, resolve, reject }))
    const { PlannerPage } = await server.ssrLoadModule('/src/components/PlannerPage.tsx')
    const mountPlanner = async () => {
      await act(async () =>
        root.render(
          React.createElement(
            MapsAvailableContext.Provider,
            { value: true },
            React.createElement(PlannerPage, { theme: { preference: 'light', resolved: 'light', set() {}, cycle() {} } }),
          ),
        ),
      )
      await flush()
    }
    const settle = async () => {
      const last = pending.at(-1)!
      await act(async () => last.resolve(mockRoute(last.request)))
    }
    await t.test('buddy matching shows shared walking percentage and never changes planner routes or the map', async () => {
      const { buddyGateway } = await server.ssrLoadModule('/src/buddy/client.ts')
      const original = { ...buddyGateway }
      const profile = {
        id: 'fictional',
        name: 'Fictional Student',
        description: 'Demo student',
        start_area: 'Campus',
        destination_area: 'Uptown',
        departure_offset_min: 0,
        preferences: {},
        status: 'incoming',
        metrics: { score: 80, shared_distance_m: 1200, shared_walk_percent: 75, detour_s: 0, wait_s: 0 },
      }
      const shared = {
        meeting: { name: 'Public square', ...a },
        departure_time: '2026-11-13T18:00:00-05:00',
        geometry: [
          [a.lng, a.lat],
          [b.lng, b.lat],
        ],
        approach: [[a.lng, a.lat]],
        finish: [[b.lng, b.lat]],
        shared_distance_m: 1200,
        shared_walk_percent: 75,
        detour_s: 0,
        wait_s: 0,
      }
      const session = { token: 'demo', profiles: [profile], shared: null }
      buddyGateway.profiles = async () => ({ profiles: [{ ...profile, metrics: null }] })
      buddyGateway.search = async (trip: RouteRequest) => {
        assert.deepEqual(trip.origin, a)
        assert.deepEqual(trip.destination, b)
        return structuredClone(session)
      }
      buddyGateway.action = async (_token: string, _id: string, action: string) => ({
        ...session,
        profiles: [{ ...profile, status: action === 'accept' ? 'matched' : 'ended' }],
        shared: action === 'accept' ? shared : null,
      })
      try {
        await mountPlanner()
        await click('Uptown')
        await click('UW DC')
        await flush(450)
        await settle()
        const fit = map().getAttribute('data-fit-key')
        const layerCount = Number(map().getAttribute('data-layer-count'))
        await click('Sign in')
        await click('Buddy Matching')
        await flush()
        assert.ok(document.querySelector('[aria-label="Buddy Matching"]'))
        assert.equal(document.querySelector('[role="dialog"][aria-label="Account"]'), null)
        assert.equal(input('Start').value, 'UW Davis Centre')
        assert.equal(map().getAttribute('data-fit-key'), fit)
        assert.equal(Number(map().getAttribute('data-layer-count')), layerCount)
        await click('Accept')
        assert.equal(map().getAttribute('data-fit-key'), fit)
        assert.equal(Number(map().getAttribute('data-layer-count')), layerCount)
        assert.match(document.body.textContent!, /75% of your walk shared/)
        assert.doesNotMatch(document.body.textContent!, /View shared route|Green:|Blue:/)
        await click('End session')
        assert.equal(map().getAttribute('data-fit-key'), fit)
        assert.equal(Number(map().getAttribute('data-layer-count')), layerCount)
        await click('Close Buddy Matching')
        assert.equal(document.querySelector('[aria-label="Buddy Matching"]'), null)
        assert.equal(input('Start').value, 'UW Davis Centre')
      } finally {
        Object.assign(buddyGateway, original)
      }
    })
    await reset()
    pending.length = 0
    await t.test('quick picks target the edited row and disappear on blur; GPS clears focus', async () => {
      await mountPlanner()
      await click('Uptown')
      await click('UW DC')
      await click('Add stop')
      await click('Kitchener City Hall')
      await flush(450)
      await settle()
      const start = input('Start')
      await act(async () => start.focus())
      assert.ok(document.querySelector('[aria-label="Popular starting points"]'))
      await act(async () => (document.getElementById('outside') as HTMLElement).focus())
      assert.equal(document.querySelector('[data-quick-picks]'), null)
      await act(async () => input('Stop 2').focus())
      await type(input('Stop 2'), 'draft')
      await click('Laurier')
      assert.equal(input('Stop 2').value, 'Wilfrid Laurier University')
      assert.equal(start.value, 'UW Davis Centre')
      await click('Add stop')
      const editing = input('Stop 1')
      await act(async () => editing.focus())
      await type(editing, 'new')
      await flush(300)
      await act(async () =>
        document.querySelector('[role="option"]')!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })),
      )
      // Choosing a result leaves DOM focus on this row. Further typing and a
      // quick pick must still target it rather than the empty Stop 3.
      await type(editing, 'another draft')
      await click('Laurier')
      assert.equal(input('Stop 1').value, 'Wilfrid Laurier University')
      assert.equal(input('Stop 3').value, '')
      await act(async () => start.focus())
      await click('Use my location as the start')
      assert.equal(document.querySelector('[aria-label="Popular starting points"]') === null, true)
      await click('UW DC')
      assert.equal(input('Stop 3').value, 'UW Davis Centre')
      assert.equal(start.value, 'UW Davis Centre')
      assert.equal(document.querySelector('[data-quick-picks]') === null, true)
    })
    await reset()
    pending.length = 0
    await t.test('preferences keep routes and camera visible while pending, but a changed itinerary does not', async () => {
      await mountPlanner()
      await click('Uptown')
      await click('UW DC')
      await flush(450)
      await settle()
      const fit = map().getAttribute('data-fit-key')
      const layers = map().getAttribute('data-layer-count')
      assert.ok(fit)
      await openPreferences()
      // Pick the first preference's Off control without selecting another group.
      const group = document.querySelector('[role="radiogroup"][aria-label="Well-lit streets"]')!
      const off = [...group.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Off')!
      await act(async () => off.click())
      assert.equal(map().getAttribute('data-fit-key'), fit)
      assert.equal(map().getAttribute('data-pan-key'), '')
      assert.equal(map().getAttribute('data-layer-count'), layers)
      await flush(450)
      assert.equal(document.querySelector('[aria-label="Route options"]')?.getAttribute('aria-busy'), 'true')
      assert.equal(map().getAttribute('data-fit-key'), fit)
      await settle()
      assert.equal(map().getAttribute('data-fit-key'), fit)
      await click('Done')
      await openPreferences()
      await click('Leave now')
      await click('Leave at…')
      assert.equal(map().getAttribute('data-fit-key'), fit)
      assert.equal(map().getAttribute('data-pan-key'), '')
      await flush(450)
      assert.equal(document.querySelector('[aria-label="Route options"]')?.getAttribute('aria-busy'), 'true')
      await settle()
      await act(async () => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      await click('Done')
      await click('Add stop')
      assert.equal(map().getAttribute('data-pan-key'), '')
    })
    await reset()
    pending.length = 0
    await t.test('Reset clears spoken changes even when saved preferences are the defaults', async () => {
      // A microphone, GPS and a saved Home, so "Get me home, avoid the bar strip" can run through the real dialog.
      const nav = dom.window.navigator
      let locationCalls = 0
      const fakes = {
        isSecureContext: [dom.window, true],
        permissions: [nav, { query: async () => ({ state: 'granted' }) }],
        geolocation: [
          nav,
          {
            getCurrentPosition: (ok: PositionCallback) => {
              locationCalls++
              ok({ coords: { latitude: a.lat, longitude: a.lng } } as GeolocationPosition)
            },
          },
        ],
        mediaDevices: [nav, { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) }],
        MediaRecorder: [
          globalThis,
          class {
            static isTypeSupported = () => true
            state = 'inactive'
            mimeType = 'audio/webm'
            ondataavailable = (_: { data: Blob }) => {}
            onstop = () => {}
            start() {
              this.state = 'recording'
            }
            stop() {
              this.state = 'inactive'
              this.ondataavailable({ data: new Blob(['voice']) })
              this.onstop()
            }
          },
        ],
        AudioContext: [
          globalThis,
          class {
            createAnalyser = () => ({ fftSize: 0, getFloatTimeDomainData() {} })
            createMediaStreamSource = () => ({ connect() {} })
            resume = async () => {}
            close = async () => {}
          },
        ],
      } as const
      for (const [key, [target, value]] of Object.entries(fakes))
        Object.defineProperty(target, key, { configurable: true, value })
      dom.window.localStorage.setItem('safepath.home', JSON.stringify(c))
      dom.window.localStorage.removeItem('safepath.weights') // saved preferences at their defaults
      dom.window.localStorage.removeItem('safepath.cyclingPreferences')
      dom.window.localStorage.removeItem('safepath.transportMode')
      const originalAsk = api.postAsk
      const originalCycling = api.postCyclingRoute
      const cyclingRequests: RouteRequest[] = []
      api.postCyclingRoute = async (request: RouteRequest) => {
        cyclingRequests.push(request)
        return cyclingResponse(request, cyclingFixture())
      }
      let voiceAnswer = mockAsk(MOCK_HEARD)
      api.postAsk = async () => voiceAnswer
      try {
        await mountPlanner()
        await click('Control SafePath by voice')
        await flush()
        await click('Done')
        await flush()
        await flush(450)
        assert.equal(pending.at(-1)!.request.weights!.bars, 3)
        await settle()
        assert.equal(
          document.querySelector('[aria-label="Changed for this trip"]'),
          null,
          'trip changes show only in Preferences, not over the map',
        )
        await openPreferences()
        const bars = document.querySelector('[role="radiogroup"][aria-label="Avoid late-night bar areas"]')!
        assert.equal(bars.querySelector('[aria-checked="true"]')!.textContent, 'A lot', 'Preferences shows the trip value')
        assert.ok(button('Undo for this trip: Avoid late-night bar areas'), 'walking shows the trip change, as cycling does')
        assert.equal(button('Reset').disabled, false, 'saved preferences are the defaults, but the trip has spoken changes')
        await click('Reset')
        assert.equal(document.querySelector('[aria-label="Avoid late-night bar areas changed for this trip"]'), null)
        await flush(450)
        assert.equal(pending.at(-1)!.request.weights!.bars, mockConfig.factors.find((f) => f.key === 'bars')!.default_weight)
        await settle()
        assert.equal(button('Reset').disabled, true)
        await click('Done')

        assert.equal(button('Control SafePath by voice').getAttribute('title'), 'Control SafePath by voice')
        voiceAnswer = { ...mockAsk('show route details'), intent: 'control', panel: 'route_details' }
        await click('Control SafePath by voice')
        await flush()
        await click('Done')
        await flush()
        await settle()
        assert.ok(document.querySelector('#details-heading'), 'voice opens details for the active trip')
        await click('Back to route options')

        voiceAnswer = {
          ...mockAsk('walk from Laurier to Uptown Waterloo'),
          intent: 'walk',
          origin: { kind: 'place', query: 'Laurier' },
          destination: { kind: 'place', query: 'Uptown Waterloo' },
          mode: 'walking',
        }
        const locationsBeforeNamedStart = locationCalls
        await click('Control SafePath by voice')
        await flush()
        await click('Done')
        await flush()
        await flush(450)
        await settle()
        assert.equal(locationCalls, locationsBeforeNamedStart, 'a named start is not replaced by a new location lookup')
        assert.equal(
          (document.querySelector('input[placeholder="Choose start"]') as HTMLInputElement).value,
          'Wilfrid Laurier University',
        )

        voiceAnswer = { ...mockAsk('clear my trip'), intent: 'control', panel: null, trip_action: 'clear' }
        await click('Control SafePath by voice')
        await flush()
        await click('Done')
        await flush()
        voiceAnswer = {
          ...mockAsk('From Uptown Waterloo'),
          intent: 'walk',
          origin: { kind: 'place', query: 'Uptown Waterloo' },
          destination: null,
          mode: null,
        }
        await click('Control SafePath by voice')
        await flush()
        await click('Done')
        await flush(450)
        await settle()
        assert.equal(
          (document.querySelector('input[placeholder="Choose start"]') as HTMLInputElement).value,
          'Uptown Waterloo Public Square',
        )
        voiceAnswer = { ...mockAsk('swap it'), intent: 'control', panel: null, trip_action: 'swap' }
        await click('Control SafePath by voice')
        await flush()
        await click('Done')
        await flush(450)
        await settle()
        assert.equal(
          (document.querySelector('input[placeholder="Choose start"]') as HTMLInputElement).value,
          'Your location',
          'after swapping a one-stop trip, location fills the new Start rather than replacing the named stop',
        )
        assert.equal(
          (document.querySelector('input[placeholder="Where to?"]') as HTMLInputElement).value,
          'Uptown Waterloo Public Square',
        )

        voiceAnswer = {
          ...mockAsk('swap it, leave at 11 p.m., avoid bars'),
          intent: 'control',
          panel: null,
          trip_action: 'swap',
          departure: { mode: 'at', date: '2026-12-01', time: '23:00' },
          weights: { bars: 3 },
        }
        await click('Control SafePath by voice')
        await flush()
        await click('Done')
        await flush()
        await flush(450)
        await settle()
        assert.equal(
          (document.querySelector('input[placeholder="Choose start"]') as HTMLInputElement).value,
          'Uptown Waterloo Public Square',
        )
        assert.equal(pending.at(-1)!.request.weights?.bars, 3, 'the spoken preference is applied to the swapped trip')
        assert.match(pending.at(-1)!.request.departure_time!, /T23:00:00/, 'the requested departure time is kept')

        voiceAnswer = {
          ...mockAsk('Cycle to Kitchener City Hall with less traffic'),
          intent: 'walk',
          destination: { kind: 'place', query: 'Kitchener City Hall' },
          mode: 'cycling',
          cycling_preferences: { traffic_avoidance: 100 },
          preference_scope: 'trip',
        }
        const savedCyclingBeforeTrip = dom.window.localStorage.getItem('safepath.cyclingPreferences')
        await click('Control SafePath by voice')
        await flush()
        await click('Done')
        await flush()
        await flush(450)
        assert.equal(cyclingRequests.at(-1)?.cycling_preferences?.traffic_avoidance, 100)
        assert.equal(
          dom.window.localStorage.getItem('safepath.cyclingPreferences'),
          savedCyclingBeforeTrip,
          'a trip change does not alter saved preferences',
        )
        await openPreferences()
        const traffic = document.querySelector('[role="radiogroup"][aria-label="Avoid heavy traffic"]')!
        assert.equal(traffic.querySelector('[aria-checked="true"]')!.textContent, 'A lot', 'Preferences shows the trip override')
        assert.equal(button('Reset').disabled, false, 'a spoken trip change enables Reset, as in walking')
        const lighting = document.querySelector('[role="radiogroup"][aria-label="Well-lit streets"]')!
        await act(async () => (lighting.querySelectorAll('button')[3] as HTMLButtonElement).click())
        const savedCycling = JSON.parse(dom.window.localStorage.getItem('safepath.cyclingPreferences')!)
        assert.equal(savedCycling.traffic_avoidance, 60, 'changing a saved preference does not copy the trip override')
        assert.equal(savedCycling.lighting, 100)
        await click('Done')
        await flush(450)
        assert.equal(cyclingRequests.at(-1)?.cycling_preferences?.traffic_avoidance, 100, 'the trip override remains active')
        await openPreferences()
        await click('Undo for this trip: Avoid heavy traffic')
        await click('Done')
        await flush(450)
        assert.equal(cyclingRequests.at(-1)?.cycling_preferences?.traffic_avoidance, 60, 'undo restores the saved cycling value')

        voiceAnswer = { ...mockAsk('clear my trip'), intent: 'control', panel: null, trip_action: 'clear' }
        await click('Control SafePath by voice')
        await flush()
        await click('Done')
        await flush()
        assert.equal((document.querySelector('input[placeholder="Choose start"]') as HTMLInputElement).value, '')
      } finally {
        api.postAsk = originalAsk
        api.postCyclingRoute = originalCycling
        for (const [key, [target]] of Object.entries(fakes)) Reflect.deleteProperty(target, key)
        dom.window.localStorage.removeItem('safepath.home')
        dom.window.localStorage.removeItem('safepath.weights')
        dom.window.localStorage.removeItem('safepath.cyclingPreferences')
        dom.window.localStorage.removeItem('safepath.transportMode')
      }
    })
    await reset()
    desktop = false
    pending.length = 0
    await t.test('phone padding follows ResizeObserver; selecting only a middle stop does not fit the region', async () => {
      await mountPlanner()
      // The search screen, with Uptown as the destination and the start to choose.
      await click('Uptown')
      for (let i = 0; i < 4; i++) await click('Add stop')
      await act(async () => {
        cardBottom = 490
        observers.forEach((callback) => callback())
      })
      assert.equal(JSON.parse(map().getAttribute('data-padding')!).top, 502)
      // Changing row targeting must not move the map.
      await act(async () => input('Stop 1').focus())
      await click('Choose on map for stop 1')
      assert.match(document.body.textContent!, /Tap the map to set stop 1/)
      assert.notEqual(map().getAttribute('data-pan-position'), JSON.stringify(a))
      assert.equal(map().getAttribute('data-fit-key'), '')
      await click('Cancel')
      await act(async () => input('Stop 1').focus())
      await type(input('Stop 1'), 'new')
      await flush(300)
      const option = document.querySelector('[role="option"]')!
      await act(async () => option.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })))
      assert.equal(map().getAttribute('data-pan-position'), JSON.stringify(c))
      assert.equal(map().getAttribute('data-fit-key'), '')
    })
    await reset()
    desktop = true
    pending.length = 0
    await t.test('places to avoid can be searched inside the dialog, saved, sent and removed', async () => {
      await mountPlanner()
      await click('Menu')
      await click('Places to avoid')
      const search = input('Search for a place to avoid')
      await act(async () => search.focus())
      await type(search, 'new')
      await flush(300)
      const option = document.querySelector('[role="option"]')!
      assert.equal(Boolean(option.closest('dialog')), true, 'suggestions must stay inside the native modal top layer')
      await act(async () => option.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })))
      const name = [...document.querySelectorAll('input')].find((el) => el.placeholder === 'A name for this place')!
      assert.equal(name.value, '', 'search result names must never populate the saved label')
      await type(name, 'x'.repeat(151))
      await click('Add place to avoid')
      assert.match(document.querySelector('[role="alert"]')!.textContent!, /150/)
      assert.equal(dom.window.localStorage.getItem('safepath.avoidPlaces'), null)
      await type(name, 'Avoided cafe')
      await click('Add place to avoid')
      assert.equal(JSON.parse(dom.window.localStorage.getItem('safepath.avoidPlaces')!)[0].label, 'Avoided cafe')
      await click('Done')
      await click('Uptown')
      await click('UW DC')
      await flush(450)
      assert.deepEqual(pending.at(-1)!.request.avoid_places, [c])
      await settle()
      const original = pending.at(-1)!.request
      await openPreferences()
      await click('Places to avoid (1)')
      await click('Remove Avoided cafe from places to avoid')
      await click('Done')
      await flush(450)
      assert.deepEqual(pending.at(-1)!.request.avoid_places, [])
      assert.deepEqual(pending.at(-1)!.request.origin, original.origin)
      assert.deepEqual(pending.at(-1)!.request.destination, original.destination)
      assert.equal(map().getAttribute('data-pan-key'), '')
      await settle()
      assert.deepEqual(JSON.parse(dom.window.localStorage.getItem('safepath.avoidPlaces')!), [])
    })
    await reset()
    desktop = false
    pending.length = 0
    await t.test('phone route cards explain why comfort routes are unavailable, and generic labels are safe', async () => {
      await mountPlanner()
      await click('Menu')
      await click('Places to avoid')
      const field = input('Search for a place to avoid')
      await act(async () => field.focus())
      await type(field, 'new')
      await flush(300)
      await act(async () =>
        document.querySelector('[role="option"]')!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })),
      )
      await click('Add place to avoid')
      const saved = JSON.parse(dom.window.localStorage.getItem('safepath.avoidPlaces')!)
      assert.equal(saved[0].label, 'Avoided place')
      assert.equal(saved[0].labelSource, 'generic')
      assert.ok(!JSON.stringify(saved).includes('New place'))
      await click('Done')
      // Uptown, then the start from the search screen's popular places.
      await click('Uptown')
      const start = [...document.querySelectorAll('section[aria-label="Choose places"] button')].find((el) =>
        el.textContent?.startsWith('UW Davis Centre'),
      ) as HTMLButtonElement
      await act(async () => start.click())
      await flush(450)
      const last = pending.at(-1)!
      const response = mockRoute(last.request)
      response.routes = response.routes.filter((r) => r.kind === 'fastest').map((r) => ({ ...r, same_as: [] }))
      response.unavailable_routes = [
        { kind: 'comfort', reason: 'No route keeps the required clearance.' },
        { kind: 'balanced', reason: 'No route keeps the required clearance.' },
      ]
      await act(async () => last.resolve(response))
      const cards = document.querySelector('[role="radiogroup"][aria-label="Route options"]')!
      assert.equal(cards.querySelectorAll('[role="radio"]').length, 1, 'only Fastest')
      // Over the cards, at the bottom of the map.
      const notice = [...document.querySelectorAll('[role="status"]')].find((el) =>
        /Only the fastest route is available/.test(el.textContent!),
      )!
      assert.ok(notice.parentElement!.parentElement!.contains(cards))
      dom.window.localStorage.removeItem('safepath.avoidPlaces')
    })
    await reset()
    desktop = true
    await t.test('planner uses a late server limit and passes the policy with each route request', async () => {
      const originalConfig = api.getConfig
      const entries = Array.from({ length: 25 }, (_, i) => ({
        id: String(i),
        label: `My place ${i}`,
        labelSource: 'user',
        position: c,
      }))
      dom.window.localStorage.setItem('safepath.avoidPlaces', JSON.stringify(entries))
      try {
        for (const max of [30, 5]) {
          pending.length = 0
          const policy = { radius_m: 200, clearance_m: 201, max_places: max }
          api.getConfig = async () => ({ ...mockConfig, avoidance: policy })
          await mountPlanner()
          await click('Uptown')
          await click('UW DC')
          await flush(450)
          assert.equal(pending.at(-1)!.request.avoid_places!.length, Math.min(max, entries.length))
          assert.deepEqual(pending.at(-1)!.policy, policy)
          assert.equal(JSON.parse(dom.window.localStorage.getItem('safepath.avoidPlaces')!).length, entries.length)
          await reset()
        }
      } finally {
        api.getConfig = originalConfig
        dom.window.localStorage.removeItem('safepath.avoidPlaces')
      }
    })
  } finally {
    await act(async () => root.unmount())
    await server.close()
    dom.window.close()
    delete globals.__testPlaces
  }
})

test('mock routes list police and hospitals within 250 m, in the order you pass them', () => {
  // UW Davis Centre → Uptown Waterloo runs past campus police and the Laurier special constables.
  const res = mockRoute({
    origin: { lat: 43.4729, lng: -80.5422 },
    destination: { lat: 43.4651, lng: -80.5225 },
    departure_time: '2026-11-13T23:00:00-05:00',
    weights: { lighting: 2, businesses: 1, police: 1, bars: 1 },
  })
  for (const route of res.routes) {
    const places = route.help_places ?? []
    assert.ok(places.every((p) => (p.distance_m ?? Infinity) <= 250 && p.passes_at))
    const times = places.map((p) => Date.parse(p.passes_at!))
    assert.deepEqual(
      times,
      [...times].sort((a, b) => a - b),
    )
  }
  assert.ok(
    res.routes.some((r) => r.help_places?.length),
    'some route passes a police station or hospital',
  )
})

test('multi-stop mock routes list help places once for the whole trip, in passing order', () => {
  const res = mockRoute({
    origin: { lat: 43.4729, lng: -80.5422 },
    waypoints: [{ lat: 43.4738, lng: -80.5275 }],
    destination: { lat: 43.4651, lng: -80.5225 },
    departure_time: '2026-11-13T23:00:00-05:00',
    weights: { lighting: 2, businesses: 1, police: 1, bars: 1 },
  })
  for (const route of res.routes) {
    const places = route.help_places ?? []
    assert.equal(new Set(places.map((p) => p.id)).size, places.length)
    const times = places.map((p) => Date.parse(p.passes_at!))
    assert.deepEqual(
      times,
      [...times].sort((a, b) => a - b),
    )
  }
  assert.ok(res.routes.some((r) => r.help_places?.length))
})

test('crowded open places get one badge each and the rest stay tappable dots', () => {
  const place = (id: string, lat: number, lng: number) =>
    ({ id, name: id, category: 'cafe', lat, lng, opening_hours: null, open: true, closes_at: null }) as Business
  // At zoom 16 one screen pixel is ~1.7 m here: a and b are ~4 px apart, c is far away.
  const a = place('a', 43.4645, -80.5225)
  const b = place('b', 43.46455, -80.52245)
  const c = place('c', 43.47, -80.5)
  const split = splitBadges([a, b, c], 16)
  assert.deepEqual(
    split.badges.map((p) => p.id),
    ['a', 'c'],
  )
  assert.deepEqual(
    split.dots.map((p) => p.id),
    ['b'],
  )
  // Zoomed in far enough, the same two places no longer collide.
  assert.equal(splitBadges([a, b], 21).badges.length, 2)
})

test('badges stacked north–south use the map projection, so they never overlap', () => {
  const place = (id: string, lat: number, lng: number) =>
    ({ id, name: id, category: 'cafe', lat, lng, opening_hours: null, open: true, closes_at: null }) as Business
  const zoom = 16
  const size = 256 * 2 ** zoom
  // Latitude whose Web Mercator y is `y` pixels at this zoom (the inverse of mercatorPx).
  const latAt = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / size))) * 180) / Math.PI
  const [, y] = mercatorPx(-80.5225, 43.4645, zoom)
  const a = place('a', 43.4645, -80.5225)
  const below = place('below', latAt(y + 20), -80.5225)
  assert.ok(Math.abs(mercatorPx(below.lng, below.lat, zoom)[1] - y - 20) < 0.01)
  const split = splitBadges([a, below], zoom)
  assert.deepEqual(
    split.badges.map((p) => p.id),
    ['a'],
  )
  assert.deepEqual(
    split.dots.map((p) => p.id),
    ['below'],
  )
  // 40 px apart is clear of the 30 px gap: both get badges.
  assert.equal(splitBadges([a, place('far', latAt(y + 40), -80.5225)], zoom).badges.length, 2)
})

test('fastest and most comfortable are the main options; balanced, as a path of its own, comes last', () => {
  const [fastest, balanced, comfort] = mockRoute({ origin: a, destination: c }).routes
  const route = (base: typeof fastest, kind: typeof fastest.kind, same_as: (typeof fastest.kind)[]) => ({
    ...base,
    kind,
    same_as,
  })
  // Explicit numbers, so the test doesn't depend on how different the mock's three walks happen to be.
  const walk = { duration_s: 600, lit_share: 0.3, open_businesses: 4, bar_area_share: 0 }
  const fast = { ...route(fastest, 'fastest', []), ...walk }
  const cosy = { ...route(comfort, 'comfort', []), ...walk, duration_s: 840, lit_share: 0.7 }
  const middle = { ...route(balanced, 'balanced', []), ...walk, duration_s: 720, lit_share: 0.5 }
  const three = groupRoutes([fast, middle, cosy])
  assert.deepEqual(
    three.map((g) => [g.name, g.secondary]),
    [
      ['Fastest', false],
      ['Balanced', true],
      ['Most comfortable', false],
    ],
  )
  // A different path that walks almost the same as a main option is still an option of its own, last.
  const lookalike = { ...middle, duration_s: 820, lit_share: 0.68, open_businesses: 5 }
  const withLookalike = groupRoutes([fast, lookalike, cosy])
  assert.deepEqual(
    withLookalike.map((g) => [g.name, g.secondary]),
    [
      ['Fastest', false],
      ['Balanced', true],
      ['Most comfortable', false],
    ],
  )
  assert.equal(groupOf(withLookalike, 'balanced')?.name, 'Balanced')
  // Balanced sharing a path with a main option just disappears into it, without renaming it.
  const merged = groupRoutes([
    route(fastest, 'fastest', ['balanced']),
    route(fastest, 'balanced', ['fastest']),
    route(comfort, 'comfort', []),
  ])
  assert.deepEqual(
    merged.map((g) => [g.name, g.primary, g.secondary]),
    [
      ['Fastest', 'fastest', false],
      ['Most comfortable', 'comfort', false],
    ],
  )
  // Balanced sharing Most comfortable's path: the row is selected and rated as Most comfortable.
  const withComfort = groupRoutes([fast, route(comfort, 'balanced', ['comfort']), route(comfort, 'comfort', ['balanced'])])
  assert.deepEqual(
    withComfort.map((g) => [g.name, g.primary]),
    [
      ['Fastest', 'fastest'],
      ['Most comfortable', 'comfort'],
    ],
  )
  const one = groupRoutes([
    route(fastest, 'fastest', ['balanced', 'comfort']),
    route(fastest, 'balanced', ['fastest', 'comfort']),
    route(fastest, 'comfort', ['fastest', 'balanced']),
  ])
  assert.equal(one.length, 1)
  assert.equal(one[0].name, 'Fastest · Most comfortable')
  assert.equal(one[0].highlight, 'Shortest, and the most comfortable for your settings')
})

test('the comfort option states its trade-off against the fastest route in one line', () => {
  const [base] = mockRoute({ origin: a, destination: c }).routes
  const fastest = {
    ...base,
    kind: 'fastest' as const,
    same_as: [],
    duration_s: 600,
    lit_share: 0.45,
    open_businesses: 2,
    bar_area_share: 0,
    comfort_score: 50,
  }
  const comfort = { ...fastest, kind: 'comfort' as const, duration_s: 780, lit_share: 0.85, open_businesses: 7 }
  const g = { kinds: ['comfort' as const], route: comfort }
  // After dark lighting leads; by day the open places do.
  assert.equal(tradeOff(g, fastest, true), '85% near streetlights vs 45% · +3 min')
  assert.equal(tradeOff(g, fastest, false), 'Passes 5 more open places · +3 min')
  // The extra time matches the rows' own rounded minutes (1949 s → 32 min, 2091 s → 35 min).
  assert.match(
    tradeOff({ ...g, route: { ...comfort, duration_s: 2091 } }, { ...fastest, duration_s: 1949 }, true)!,
    / · \+3 min$/,
  )
  // Under a minute extra reads as the same time.
  assert.equal(
    tradeOff({ ...g, route: { ...comfort, duration_s: 620 } }, fastest, true),
    '85% near streetlights vs 45% · same time',
  )
  // Nothing single stands out: the overall score, or a plain "no better".
  const flat = { ...fastest, kind: 'comfort' as const, duration_s: 700 }
  assert.equal(tradeOff({ ...g, route: { ...flat, comfort_score: 58 } }, fastest, true), 'Comfort score 58 vs 50 · +2 min')
  assert.equal(tradeOff({ ...g, route: flat }, fastest, true), 'About as comfortable as the fastest · +2 min')
  assert.equal(tradeOff({ kinds: ['fastest'], route: fastest }, fastest, true), null)
})
