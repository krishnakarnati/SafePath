import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createServer } from 'vite'
import { getFix, getPosition, LocationError, permissionState, watch } from '../src/lib/location.ts'
import { locateForReport } from '../src/lib/reportHere.ts'
import { mockConfig } from '../src/mocks/data.ts'

/** Sets globals for one test; returns a function that puts the old ones back. */
function stubGlobals(values: Record<string, unknown>) {
  const old = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  return () => {
    for (const [key, descriptor] of old) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

const at = (lat: number, lng: number) => ({ coords: { latitude: lat, longitude: lng } }) as GeolocationPosition
/** A geolocation failure: 1 is location turned off, 2 no position, 3 too slow. */
const failure = (code: number) =>
  ({ code, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }) as GeolocationPositionError

test('a position is asked for with high accuracy, a 10 s timeout and fixes up to 30 s old', async () => {
  const asked: PositionOptions[] = []
  const restore = stubGlobals({
    navigator: {
      geolocation: {
        getCurrentPosition(ok: PositionCallback, _fail: PositionErrorCallback, options: PositionOptions) {
          asked.push(options)
          ok(at(43.47, -80.54))
        },
      },
    },
  })
  try {
    assert.deepEqual(await getPosition(), { lat: 43.47, lng: -80.54 })
    assert.deepEqual(asked, [{ enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }])
  } finally {
    restore()
  }
})

test('a report asks for a fresh fix and only uses one precise enough to tell the street', async () => {
  const asked: PositionOptions[] = []
  let accuracy = 12
  const restore = stubGlobals({
    navigator: {
      geolocation: {
        getCurrentPosition(ok: PositionCallback, _fail: PositionErrorCallback, options: PositionOptions) {
          asked.push(options)
          ok({ coords: { latitude: 43.47, longitude: -80.54, accuracy } } as GeolocationPosition)
        },
      },
    },
  })
  try {
    assert.deepEqual(await getFix(), { position: { lat: 43.47, lng: -80.54 }, accuracy: 12 })
    assert.deepEqual(await locateForReport(), { ok: true, position: { lat: 43.47, lng: -80.54 } })
    assert.equal(asked[1].maximumAge, 5000, 'a report reuses a fix only from the last few seconds')
    accuracy = 80
    assert.deepEqual(await locateForReport(), { ok: false, reason: 'imprecise' })
  } finally {
    restore()
  }
})

test('a report tells location turned off apart from no position', async () => {
  for (const [code, reason] of [
    [1, 'denied'],
    [2, 'unavailable'],
  ] as const) {
    const restore = stubGlobals({
      navigator: {
        geolocation: { getCurrentPosition: (_ok: PositionCallback, fail: PositionErrorCallback) => fail(failure(code)) },
      },
    })
    try {
      assert.deepEqual(await locateForReport(), { ok: false, reason })
    } finally {
      restore()
    }
  }
})

test('location turned off is told apart from a position that could not be found', async () => {
  for (const [code, denied] of [
    [1, true],
    [2, false],
    [3, false],
  ] as const) {
    const restore = stubGlobals({
      navigator: {
        geolocation: { getCurrentPosition: (_ok: PositionCallback, fail: PositionErrorCallback) => fail(failure(code)) },
      },
    })
    try {
      await assert.rejects(getPosition(), (err) => err instanceof LocationError && err.denied === denied, `code ${code}`)
    } finally {
      restore()
    }
  }
  const restore = stubGlobals({ navigator: {} })
  try {
    await assert.rejects(getPosition(), (err) => err instanceof LocationError && !err.denied, 'no location on this device')
  } finally {
    restore()
  }
})

test('a watch reports every fix and failure until it is stopped', () => {
  let report: { ok: PositionCallback; fail: PositionErrorCallback; options: PositionOptions } | undefined
  const cleared: number[] = []
  const restore = stubGlobals({
    navigator: {
      geolocation: {
        watchPosition(ok: PositionCallback, fail: PositionErrorCallback, options: PositionOptions) {
          report = { ok, fail, options }
          return 7
        },
        clearWatch: (id: number) => cleared.push(id),
      },
    },
  })
  try {
    const fixes: unknown[] = []
    const errors: LocationError[] = []
    const stop = watch(
      (p) => fixes.push(p),
      (err) => errors.push(err),
    )
    assert.deepEqual(report!.options, { enableHighAccuracy: true, maximumAge: 30000 }, 'no timeout while following')
    report!.ok(at(43.47, -80.54))
    report!.fail(failure(3))
    report!.ok(at(43.48, -80.53))
    assert.deepEqual(fixes, [
      { lat: 43.47, lng: -80.54 },
      { lat: 43.48, lng: -80.53 },
    ])
    assert.deepEqual(
      errors.map((e) => e.denied),
      [false],
    )
    assert.deepEqual(cleared, [])
    stop()
    assert.deepEqual(cleared, [7])
  } finally {
    restore()
  }
})

test('the permission is trusted everywhere but in an iPhone Home Screen app', async () => {
  const cases = [
    { name: 'iPhone Home Screen app', standalone: true, displayStandalone: true, state: 'unknown' },
    { name: 'Safari tab', standalone: false, displayStandalone: false, state: 'granted' },
    { name: 'installed on Android', standalone: undefined, displayStandalone: true, state: 'granted' },
    { name: 'desktop browser', standalone: undefined, displayStandalone: false, state: 'granted' },
  ]
  for (const { name, standalone, displayStandalone, state } of cases) {
    let queries = 0
    const restore = stubGlobals({
      window: { matchMedia: (query: string) => ({ matches: query === '(display-mode: standalone)' && displayStandalone }) },
      navigator: {
        standalone,
        permissions: {
          query: async ({ name: permission }: PermissionDescriptor) => {
            assert.equal(permission, 'geolocation')
            queries++
            return { state: 'granted' }
          },
        },
      },
    })
    try {
      assert.equal(await permissionState(), state, name)
      assert.equal(queries, state === 'unknown' ? 0 : 1, name)
    } finally {
      restore()
    }
  }
  for (const navigator of [{}, { permissions: { query: async () => Promise.reject(new TypeError('not supported')) } }]) {
    const restore = stubGlobals({ window: { matchMedia: () => ({ matches: false }) }, navigator })
    try {
      assert.equal(await permissionState(), 'unknown', 'no answer from the browser')
    } finally {
      restore()
    }
  }
})

test('a refused permission says how to turn it back on, or what to do instead', async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
  const nav = dom.window.navigator
  let homeScreen = false
  let located = 0
  // Each request for a position gets the next answer: a fix, or a failure code.
  const answers: (GeolocationPosition | number)[] = []
  const fakes = {
    geolocation: {
      getCurrentPosition(ok: PositionCallback, fail: PositionErrorCallback) {
        located++
        const answer = answers.shift() ?? 2
        if (typeof answer === 'number') fail(failure(answer))
        else ok(answer)
      },
    },
    permissions: { query: async () => ({ state: 'granted' }) },
    mediaDevices: { getUserMedia: async () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) },
  }
  for (const [key, value] of Object.entries(fakes)) Object.defineProperty(nav, key, { configurable: true, value })
  Object.defineProperty(nav, 'standalone', { configurable: true, get: () => homeScreen })
  dom.window.matchMedia = ((query: string) => ({
    // Desktop layout; display-mode follows `homeScreen`.
    matches: query === '(display-mode: standalone)' ? homeScreen : true,
    addEventListener() {},
    removeEventListener() {},
  })) as typeof dom.window.matchMedia
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  dom.window.HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  const restore = stubGlobals({
    window: dom.window,
    document: dom.window.document,
    navigator: nav,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/location',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    ssr: { noExternal: ['@vis.gl/react-google-maps'] },
    plugins: [
      {
        name: 'location-test-maps',
        enforce: 'pre',
        resolveId(id) {
          if (id === '@vis.gl/react-google-maps') return '\0location-maps'
          if (id === './map/MapView') return '\0location-map-view'
        },
        load(id) {
          if (id === '\0location-maps')
            return `export const useMapsLibrary = () => null; export const useMap = () => null;
            export const ColorScheme = {}; export const Map = () => null; export const AdvancedMarker = () => null;`
          if (id === '\0location-map-view')
            return `import React from 'react'; export const MapView = (p) => React.createElement('div', null, p.children);`
        },
      },
    ],
  })
  const { createRoot } = await import('react-dom/client')
  let root = createRoot(dom.window.document.getElementById('root')!)
  const reset = async () => {
    await act(async () => root.unmount())
    root = createRoot(dom.window.document.getElementById('root')!)
  }
  const render = (node: React.ReactNode) => act(async () => root.render(node))
  const click = async (name: string) => {
    const matches = [...dom.window.document.querySelectorAll('button')].filter(
      (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
    )
    assert.equal(matches.length, 1, `Expected one button: ${name}`)
    await act(async () => matches[0].click())
  }
  const text = () => dom.window.document.body.textContent ?? ''
  const startField = () =>
    dom.window.document.getElementById(
      [...dom.window.document.querySelectorAll('label')].find((l) => l.textContent === 'Start')!.htmlFor,
    ) as HTMLInputElement
  const CENTER = { lat: 43.4643, lng: -80.5204 }
  try {
    await t.test('the map’s location button', async () => {
      const { MapControls } = await server.ssrLoadModule('/src/components/map/MapControls.tsx')
      // Its bubble has no close button, so it goes after a few seconds.
      const later: (() => void)[] = []
      const setTimeout = dom.window.setTimeout
      dom.window.setTimeout = ((fn: () => void, ms?: number) =>
        ms === 6000 ? later.push(fn) : setTimeout(fn, ms)) as typeof dom.window.setTimeout
      try {
        await render(React.createElement(MapControls, { onLocated() {} }))
        answers.push(1)
        await click('Show my location')
        assert.match(text(), /Location is off for SafePath\. Turn it on in your settings\./)
        answers.push(3)
        await click('Show my location')
        assert.match(text(), /Couldn't find you\./)
        assert.doesNotMatch(text(), /Location is off/)
        await act(async () => later.splice(0).forEach((fn) => fn()))
        assert.doesNotMatch(text(), /Couldn't find you/)
      } finally {
        dom.window.setTimeout = setTimeout
      }
    })
    await reset()

    await t.test('home', async () => {
      const { HomeForm } = await server.ssrLoadModule('/src/components/ask/Home.tsx')
      await render(React.createElement(HomeForm, { onSave: () => assert.fail('nothing to save'), center: CENTER, bounds: null }))
      answers.push(1)
      await click("I'm at home now")
      assert.match(text(), /Location is off for SafePath\. Turn it on in your settings, or search for your home\./)
      // Asked on the way home: starting where you are would end there too, so only the search is offered.
      await render(
        React.createElement(HomeForm, {
          onSave: () => assert.fail('nothing to save'),
          center: CENTER,
          bounds: null,
          offerHere: false,
        }),
      )
      assert.doesNotMatch(text(), /I'm at home now/)
    })
    await reset()

    await t.test('the microphone', async () => {
      const { AskDialog } = await server.ssrLoadModule('/src/components/ask/AskDialog.tsx')
      await render(
        React.createElement(AskDialog, {
          open: true,
          onClose() {},
          maxSeconds: 15,
          home: null,
          onHome() {},
          center: CENTER,
          bounds: null,
          start: null,
          lastPosition: null,
          onApply: () => assert.fail('nothing was heard'),
        }),
      )
      await act(async () => {})
      assert.match(text(), /The microphone is off for SafePath\. Turn it on in your settings, or search for a place\./)
      assert.doesNotMatch(text(), /browser/)
    })
    await reset()

    await t.test('the planner: an iPhone Home Screen app asks for a start, and a refusal suggests typing one', async () => {
      const { api } = await server.ssrLoadModule('/src/api/client.ts')
      api.getConfig = async () => mockConfig
      api.postRoute = () => new Promise(() => {})
      const { MapsAvailableContext } = await server.ssrLoadModule('/src/lib/mapsAvailable.ts')
      const { PlannerPage } = await server.ssrLoadModule('/src/components/PlannerPage.tsx')
      const planner = React.createElement(
        MapsAvailableContext.Provider,
        { value: true },
        React.createElement(PlannerPage, { theme: { preference: 'light', resolved: 'light', set() {}, cycle() {} } }),
      )

      homeScreen = true
      located = 0
      await render(planner)
      await click('Uptown')
      await act(async () => {})
      assert.equal(located, 0, 'location is not asked for on its own')
      assert.equal(dom.window.document.activeElement, startField(), 'the start is asked for instead')
      answers.push(1)
      await click('Use my location as the start')
      assert.match(text(), /Location is off for SafePath\. Turn it on in your settings, or type a start address\./)
      assert.doesNotMatch(text(), /permission/i)
      await click('UW DC')
      assert.equal(startField().value, 'UW Davis Centre')
      assert.doesNotMatch(text(), /Location is off/, 'a start chosen another way answers it')

      homeScreen = false
      await click('Back to search')
      answers.push(at(43.47, -80.54))
      await click('Uptown')
      await act(async () => {})
      assert.equal(located, 2, 'in the browser an allowed location fills the start')
      assert.equal(startField().value, 'Your location')
    })
  } finally {
    await act(async () => root.unmount())
    await server.close()
    dom.window.close()
    restore()
  }
})
