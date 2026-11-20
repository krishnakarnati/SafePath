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
/** How the account button and Layers sit under the card: one above the other, or side by side. */
const arrangement = () => {
  const box = named('Layers')!.parentElement!.parentElement!
  assert.equal(named('Sign in')!.parentElement!.parentElement, box)
  if (box.classList.contains('flex-col')) return 'column'
  // A row that runs from the right, so the account button stays at the edge and Layers comes to its left. Their panels
  // hang from the row, not from their own buttons, so Layers' isn't pushed off a narrow screen.
  assert.ok(box.classList.contains('flex-row-reverse') && box.classList.contains('relative'))
  assert.ok(box.classList.contains('[&>div]:static'))
  return 'side by side'
}

/** The planner on a phone, with made-up settings and routes, planning Uptown → UW DC. */
async function phoneTrip() {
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
  await click(named('Uptown')!)
  await click(named('UW DC')!)
  await act(async () => new Promise((resolve) => setTimeout(resolve, 450)))
  await settle()
  const page = document.querySelector('#root > div')!
  return { map: page.children[0], card: page.children[1].children[0] }
}

/** Puts the bottom of an element at `bottom` px and tells whoever watches it. */
async function resize(el: Element, bottom: number) {
  el.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 360, bottom)
  await act(async () => watching.get(el)?.forEach((fn) => fn()))
  await settle()
}
/** A phone where the card ends at `card` px and the map (the sheet's peek) at `map` px. */
async function phone(els: { card: Element; map: Element }, card: number, map: number) {
  await resize(els.card, card)
  await resize(els.map, map)
}

test('on a phone, the map buttons that would run into each other give way: zoom, Satellite, my location, then Layers goes beside the account button', async () => {
  const els = await phoneTrip()
  const all = ['Layers', 'Satellite', 'Show my location', 'Zoom in', 'Zoom out']
  try {
    assert.deepEqual(shown(), all, 'before anything is measured, there is nothing to run into')
    // 412x915 with 2 stops: room for everything, as before.
    await phone(els, 216, 741)
    assert.deepEqual(shown(), all)
    assert.equal(arrangement(), 'column')
    // 360x780 with 4 stops: zoom goes (pinch still zooms), my location moves down to the map's edge.
    await phone(els, 320, 624)
    assert.deepEqual(shown(), ['Layers', 'Satellite', 'Show my location'])
    // 360x640 with 3 stops: Satellite goes too.
    await phone(els, 268, 484)
    assert.deepEqual(shown(), ['Layers', 'Show my location'])
    // 360x640 with 4 stops: my location too. Gone from the page, so Tab and screen readers don't reach them.
    await phone(els, 320, 484)
    assert.deepEqual(shown(), ['Layers'])
    assert.ok(!document.querySelector('button[aria-label="Zoom in"], button[aria-label="Show my location"]'))
    assert.equal(arrangement(), 'column')
    // 320x568 with 4 stops: under the account button, Layers would end under the sheet, so it moves to its left.
    await phone(els, 320, 412)
    assert.deepEqual(shown(), ['Layers'])
    assert.equal(arrangement(), 'side by side')
    await click(named('Layers')!)
    assert.ok(satelliteSwitch(), 'Layers still has the Satellite switch')
    await click(named('Layers')!)

    // Exactly the stacks' own 8px between the column under the card and the buttons above the map's edge, and 1px less;
    // then 8px between Layers, under the account button, and the map's edge, and 1px less.
    const card = 300
    for (const [map, want, how] of [
      [card + 333, all, 'column'],
      [card + 332, ['Layers', 'Satellite', 'Show my location'], 'column'],
      [card + 232, ['Layers', 'Satellite', 'Show my location'], 'column'],
      [card + 231, ['Layers', 'Show my location'], 'column'],
      [card + 180, ['Layers', 'Show my location'], 'column'],
      [card + 179, ['Layers'], 'column'],
      [card + 112, ['Layers'], 'column'],
      [card + 111, ['Layers'], 'side by side'],
    ] as const) {
      await phone(els, card, map)
      assert.deepEqual(shown(), want, `card ends at ${card}, map at ${map}`)
      assert.equal(arrangement(), how, `card ends at ${card}, map at ${map}`)
    }

    // It follows the page: a stop removed (the card shrinks), then the map's edge moving down.
    await phone(els, 320, 412)
    await resize(els.card, 216)
    assert.deepEqual(shown(), ['Layers', 'Show my location'])
    assert.equal(arrangement(), 'column')
    await resize(els.map, 741)
    assert.deepEqual(shown(), all)
  } finally {
    await act(async () => root.render(null))
  }
})

test('without the Satellite button, Layers has a Satellite switch for the same map type, and its button is accented while it’s on', async () => {
  const els = await phoneTrip()
  const layers = () => named('Layers')!
  const accented = () => layers().querySelector('svg')!.classList.contains('text-accent-strong')
  try {
    await phone(els, 268, 484)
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
    assert.ok(accented(), 'satellite is on, and its button is gone')
    await click(layers())

    // Room again (say, the phone turned or a stop went): the button is back, showing satellite on, and the switch goes.
    await phone(els, 216, 741)
    assert.equal(satelliteButton()!.getAttribute('aria-pressed'), 'true')
    assert.equal(accented(), false, 'the Satellite button shows it')
    await click(layers())
    assert.ok(!satelliteSwitch())
    await click(layers())
    await click(satelliteButton()!)
    assert.equal(mapType(), 'roadmap')

    await phone(els, 268, 484)
    await click(layers())
    assert.equal(satelliteSwitch()!.getAttribute('aria-checked'), 'false')
    await click(layers())
  } finally {
    await act(async () => root.render(null))
  }
})

test('on a computer, every map button shows, whatever a phone had measured, except my location and zoom under Buddy Matching', async () => {
  const els = await phoneTrip()
  const { buddyGateway } = await server.ssrLoadModule('/src/buddy/client.ts')
  const gateway = { ...buddyGateway }
  buddyGateway.profiles = async () => ({ profiles: [] })
  buddyGateway.search = async () => ({ token: 'test', profiles: [], shared: null })
  try {
    await phone(els, 320, 484)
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
