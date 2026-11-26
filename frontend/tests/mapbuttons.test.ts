import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { createServer, type ViteDevServer } from 'vite'

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  IS_REACT_ACT_ENVIRONMENT: true,
})
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
dom.window.HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
dom.window.HTMLDialogElement.prototype.close = function () {
  this.open = false
}
dom.window.Element.prototype.setPointerCapture = function () {}
// A phone, until a test turns it into a computer.
let desktop = false
const mediaListeners = new Set<() => void>()
dom.window.matchMedia = ((query: string) => ({
  matches: desktop && query === '(min-width: 768px)',
  media: query,
  addEventListener: (_: string, fn: () => void) => mediaListeners.add(fn),
  removeEventListener: (_: string, fn: () => void) => mediaListeners.delete(fn),
})) as unknown as typeof dom.window.matchMedia
// jsdom has no layout: the tests say where the card and the map end, and tell whoever watches them, as a browser would.
const watching = new Map<Element, Set<() => void>>()
Object.assign(globalThis, {
  ResizeObserver: class {
    onResize: () => void
    constructor(onResize: () => void) {
      this.onResize = onResize
    }
    observe(el: Element) {
      if (!watching.has(el)) watching.set(el, new Set())
      watching.get(el)!.add(this.onResize)
    }
    disconnect() {
      for (const fns of watching.values()) fns.delete(this.onResize)
    }
  },
})

let server: ViteDevServer
let root: Root

before(async () => {
  server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/mapbuttons',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    ssr: { noExternal: ['@vis.gl/react-google-maps'] },
    plugins: [
      {
        name: 'mapbuttons-test-maps',
        enforce: 'pre',
        resolveId(id) {
          if (id === '@vis.gl/react-google-maps') return '\0mapbuttons-maps'
          if (id === './map/MapView') return '\0mapbuttons-map-view'
        },
        load(id) {
          if (id === '\0mapbuttons-maps')
            return `export const useMapsLibrary = () => null; export const useMap = () => null;
            export const ColorScheme = {}; export const Map = () => null; export const AdvancedMarker = () => null;`
          // A map that only shows what's laid over it, and which map type it was asked for.
          if (id === '\0mapbuttons-map-view')
            return `import React from 'react'; export const MapView = (p) => React.createElement('div', { 'data-map-type': p.mapType }, p.children);`
        },
      },
    ],
  })
  const { createRoot } = await import('react-dom/client')
  root = createRoot(document.getElementById('root')!)
})

after(async () => {
  await act(async () => root.unmount())
  await server.close()
  dom.window.close()
})

const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 2))
  })
const named = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button, [role="button"]')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
  )
const click = async (el: HTMLElement) => {
  await act(async () => el.click())
  await settle()
}
const satelliteButton = () =>
  [...document.querySelectorAll<HTMLElement>('button[aria-pressed]')].find((b) => b.textContent?.trim() === 'Satellite')
const satelliteSwitch = () =>
  document.querySelector<HTMLElement>('[role="dialog"][aria-label="Map layers"] [role="switch"][aria-label="Satellite"]')
const mapType = () => document.querySelector('[data-map-type]')!.getAttribute('data-map-type')
/** Which of the right-hand map buttons are on the page. */
const shown = () =>
  ['Layers', 'Satellite', 'Show my location', 'Zoom in', 'Zoom out'].filter((name) =>
    name === 'Satellite' ? satelliteButton() : named(name),
  )
/** The account button is in the search pill, beside the microphone (as in map apps), not over the map. */
const accountInPill = () =>
  named('Sign in')!.closest('div.shadow-float') === named('Search for a destination')!.closest('div.shadow-float')

/** The planner on a phone, with made-up settings and routes, on the plain map: the card is the search pill and what's under it. */
async function phoneMap() {
  const { api } = await server.ssrLoadModule('/src/api/client.ts')
  const { mockConfig } = await server.ssrLoadModule('/src/mocks/data.ts')
  const { mockRoute } = await server.ssrLoadModule('/src/mocks/routes.ts')
  api.getConfig = async () => mockConfig
  api.postRoute = async (request: unknown) => mockRoute(request)
  const { MapsAvailableContext } = await server.ssrLoadModule('/src/lib/mapsAvailable.ts')
  const { PlannerPage } = await server.ssrLoadModule('/src/components/PlannerPage.tsx')
  await act(async () =>
    root.render(
      React.createElement(
        MapsAvailableContext.Provider,
        { value: true },
        React.createElement(PlannerPage, { theme: { preference: 'light', resolved: 'light', set() {}, cycle() {} } }),
      ),
    ),
  )
  await settle()
  const page = document.querySelector('#root > div')!
  return { map: page.children[0], card: page.children[1].children[0] }
}
/** Plans Uptown → UW Davis Centre: a quick pick for the destination, then the start from the search screen's list. */
async function planTrip() {
  await click(named('Uptown')!)
  const start = [...document.querySelectorAll<HTMLElement>('section[aria-label="Choose places"] button')].find((b) =>
    b.textContent?.startsWith('UW Davis Centre'),
  )!
  await click(start)
  await act(async () => new Promise((resolve) => setTimeout(resolve, 450)))
  await settle()
}

/** Puts the bottom of an element at `bottom` px and tells whoever watches it. */
async function resize(el: Element, bottom: number) {
  el.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 360, bottom)
  await act(async () => watching.get(el)?.forEach((fn) => fn()))
  await settle()
}
/** A phone where the card ends at `card` px and the map at `map` px. */
async function phone(els: { card: Element; map: Element }, card: number, map: number) {
  await resize(els.card, card)
  await resize(els.map, map)
}

test('on a phone, the map buttons that would run into each other give way: zoom, then my location', async () => {
  const els = await phoneMap()
  const all = ['Layers', 'Show my location', 'Zoom in', 'Zoom out']
  try {
    assert.deepEqual(shown(), all, 'before anything is measured, there is nothing to run into')
    assert.ok(accountInPill())
    // 412x915: room for everything.
    await phone(els, 160, 741)
    assert.deepEqual(shown(), all)
    // 320x568 with the install invitation under the search pill: zoom goes (pinch still zooms).
    await phone(els, 320, 480)
    assert.deepEqual(shown(), ['Layers', 'Show my location'])
    // Shorter still: my location too. Gone from the page, so Tab and screen readers don't reach them.
    await phone(els, 320, 420)
    assert.deepEqual(shown(), ['Layers'])
    assert.ok(!document.querySelector('button[aria-label="Zoom in"], button[aria-label="Show my location"]'))

    // Exactly the stacks' own 8px between Layers under the card and the buttons above the map's edge, and 1px less.
    const card = 300
    for (const [map, want] of [
      [card + 229, all],
      [card + 228, ['Layers', 'Show my location']],
      [card + 128, ['Layers', 'Show my location']],
      [card + 127, ['Layers']],
    ] as const) {
      await phone(els, card, map)
      assert.deepEqual(shown(), want, `card ends at ${card}, map at ${map}`)
    }

    // It follows the page: the invitation closed (the card shrinks), then the map's edge moving down.
    await phone(els, 320, 420)
    await resize(els.card, 216)
    assert.deepEqual(shown(), ['Layers', 'Show my location'])
    await resize(els.map, 741)
    assert.deepEqual(shown(), all)
    assert.ok(accountInPill())
  } finally {
    await act(async () => root.render(null))
  }
})

test('on a phone, Satellite is the first switch in Layers, whatever the room, and Layers is accented while it’s on', async () => {
  const els = await phoneMap()
  const layers = () => named('Layers')!
  const accented = () => layers().querySelector('svg')!.classList.contains('text-accent-strong')
  try {
    // Room for every button: still no Satellite button.
    await phone(els, 216, 741)
    assert.ok(!satelliteButton())
    await click(layers())
    // First, so a panel too short for every row (it scrolls) doesn't hide it below the others.
    assert.deepEqual(
      [...document.querySelectorAll('[role="dialog"][aria-label="Map layers"] [role="switch"]')].map((s) =>
        s.getAttribute('aria-label'),
      ),
      ['Satellite', 'Streetlights', 'Open businesses', 'Police & hospitals'],
    )
    assert.equal(satelliteSwitch()!.getAttribute('aria-checked'), 'false')
    assert.equal(accented(), false)
    await click(satelliteSwitch()!)
    assert.equal(mapType(), 'satellite')
    assert.equal(satelliteSwitch()!.getAttribute('aria-checked'), 'true')
    await click(layers())
    assert.ok(accented(), 'satellite is on')

    // Less room changes nothing about it.
    await phone(els, 300, 440)
    assert.ok(!satelliteButton())
    await click(layers())
    await click(satelliteSwitch()!)
    assert.equal(mapType(), 'roadmap')
    await click(layers())
    assert.equal(accented(), false)
  } finally {
    await act(async () => root.render(null))
  }
})

test('on a computer, every map button shows, whatever a phone had measured, except my location and zoom under Buddy Matching', async () => {
  const els = await phoneMap()
  const { buddyGateway } = await server.ssrLoadModule('/src/buddy/client.ts')
  const gateway = { ...buddyGateway }
  buddyGateway.profiles = async () => ({ profiles: [] })
  buddyGateway.search = async () => ({ token: 'test', profiles: [], shared: null })
  try {
    await phone(els, 320, 420)
    assert.deepEqual(shown(), ['Layers'])
    desktop = true
    await act(async () => mediaListeners.forEach((fn) => fn()))
    await settle()
    assert.deepEqual(shown(), ['Layers', 'Satellite', 'Show my location', 'Zoom in', 'Zoom out'])
    await click(named('Layers')!)
    assert.ok(!satelliteSwitch())
    await click(named('Layers')!)

    // Buddy Matching runs down the right side, over where they'd be, so they're gone until it closes.
    await click(named('Sign in')!)
    await click(named('Buddy Matching')!)
    assert.ok(document.querySelector('[role="dialog"][aria-label="Buddy Matching"]'))
    assert.deepEqual(shown(), ['Layers', 'Satellite'])
    await click(named('Close Buddy Matching')!)
    assert.ok(!document.querySelector('[role="dialog"][aria-label="Buddy Matching"]'))
    assert.deepEqual(shown(), ['Layers', 'Satellite', 'Show my location', 'Zoom in', 'Zoom out'])
  } finally {
    desktop = false
    Object.assign(buddyGateway, gateway)
    await act(async () => root.render(null))
  }
})

test('on a phone with routes, Layers (with its Satellite switch) and my location sit above the route cards, and there’s no account button', async () => {
  await phoneMap()
  try {
    await planTrip()
    assert.ok(document.querySelector('[role="radiogroup"][aria-label="Route options"]'), 'the route cards')
    assert.deepEqual(shown(), ['Layers', 'Show my location'], 'no zoom (pinch zooms) and no Satellite button')
    await click(named('Layers')!)
    assert.ok(satelliteSwitch(), 'Satellite is a switch in Layers')
    await click(named('Layers')!)
    assert.equal(named('Sign in'), undefined, 'the map gets the room')
    // Walk and Cycle, when to leave and Preferences are in the trip's card, under its places.
    const card = named('Back to search')!.parentElement!.parentElement!
    assert.ok(card.querySelector('[role="radiogroup"][aria-label="Transport mode"]'))
    assert.ok(card.contains(named('Leave now')!) && card.contains(named('Preferences')!))
  } finally {
    await act(async () => root.render(null))
  }
})

test('on a phone, the layers’ key folds into one Key button over the map, and opens on a tap', async () => {
  const els = await phoneMap()
  const { api } = await server.ssrLoadModule('/src/api/client.ts')
  api.getHelpLayer = async () => ({ places: [] })
  const key = () => named('Map key')
  const police = () => [...document.querySelectorAll('span')].some((s) => s.textContent?.trim() === 'Police Hospital')
  try {
    await phone(els, 300, 700)
    assert.equal(key(), undefined, 'no layer on, no key')
    await click(named('Layers')!)
    await click(document.querySelector<HTMLElement>('[role="switch"][aria-label="Police & hospitals"]')!)
    await click(named('Layers')!)
    assert.equal(key()!.getAttribute('aria-expanded'), 'false')
    assert.ok(!police(), 'folded away')
    await click(key()!)
    assert.equal(key()!.getAttribute('aria-expanded'), 'true')
    assert.ok(police())
    await click(key()!)
    assert.ok(!police())
  } finally {
    await act(async () => root.render(null))
  }
})
