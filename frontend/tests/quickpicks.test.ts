import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { createServer, type ViteDevServer } from 'vite'

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div><button id="outside">Outside</button></body></html>', {
  url: 'http://localhost/',
})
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
// A computer: on a phone, places are picked in the search screen, and the directions card with its quick picks is the
// computer's.
dom.window.matchMedia = ((query: string) => ({
  matches: query === '(min-width: 768px)',
  media: query,
  addEventListener() {},
  removeEventListener() {},
})) as unknown as typeof dom.window.matchMedia
Object.assign(globalThis, {
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
})
// jsdom has no layout: which element asked to be scrolled into view, and how, is all there is to see.
const scrolled: [string | null, unknown][] = []
dom.window.Element.prototype.scrollIntoView = function (options?: boolean | ScrollIntoViewOptions) {
  scrolled.push([this.textContent, options])
}

let server: ViteDevServer
let root: Root

before(async () => {
  server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/quickpicks',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    ssr: { noExternal: ['@vis.gl/react-google-maps'] },
    plugins: [
      {
        name: 'quickpicks-test-maps',
        enforce: 'pre',
        resolveId(id) {
          if (id === '@vis.gl/react-google-maps') return '\0quickpicks-maps'
          if (id === './map/MapView') return '\0quickpicks-map-view'
        },
        load(id) {
          if (id === '\0quickpicks-maps')
            return `export const useMapsLibrary = () => null; export const useMap = () => null;
            export const ColorScheme = {}; export const Map = () => null; export const AdvancedMarker = () => null;`
          // A map that only shows what's laid over it.
          if (id === '\0quickpicks-map-view')
            return `import React from 'react'; export const MapView = (p) => React.createElement('div', null, p.children);`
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
const focus = async (el: HTMLElement) => {
  await act(async () => el.focus())
  await settle()
}
const input = (name: string) =>
  document.getElementById(
    [...document.querySelectorAll('label')].find((l) => l.textContent === name)!.htmlFor,
  ) as HTMLInputElement
const outside = () => document.getElementById('outside')!
/** The quick-pick row in the directions card (its label says what it fills), or null. */
const picks = () => document.querySelector('[data-quick-picks]')?.getAttribute('aria-label') ?? null
const mouse = (el: HTMLElement, type: string, x = 0, y = 0) =>
  el.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y }))
/** A tap at (x, y) that lands on `el`, which takes focus unless its mousedown is cancelled, as in a browser. */
const press = (el: HTMLElement, x: number, y: number) => {
  if (el.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y })))
    el.focus()
  mouse(el, 'mouseup', x, y)
  mouse(el, 'click', x, y)
}

/** The planner on a computer, with made-up settings and routes. */
async function planner() {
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
}

test('after a quick pick, its row waits for the click of the press that takes focus from the field, so the click lands where it was pressed', async () => {
  try {
    await planner()
    // To Uptown; with no location to start from, the start field asks for one.
    await click(named('Uptown')!)
    const start = input('Start')
    assert.equal(document.activeElement, start)
    assert.equal(picks(), 'Popular starting points')
    // A chip's press doesn't take focus, so the start keeps it, and with it the row.
    await click(named('UW DC')!)
    assert.equal(start.value, 'UW Davis Centre')
    assert.equal(document.activeElement, start)
    assert.ok(picks())

    // A press on Layers: focus moves as it starts, and nothing may move before its click.
    const layers = named('Layers')!
    await act(async () => {
      mouse(layers, 'mousedown')
      layers.focus()
    })
    await settle()
    assert.ok(picks(), 'the row is still there while the press is down')
    await act(async () => {
      mouse(layers, 'mouseup')
      layers.click()
    })
    await settle()
    assert.equal(picks(), null, 'its click came, so the row goes')
    assert.ok(document.querySelector('[role="dialog"][aria-label="Map layers"]'), 'and the click opened Layers')
    await click(layers)

    // A press let go without a click (dragged off the window): the row goes once it's over.
    await focus(start)
    assert.ok(picks())
    await act(async () => {
      mouse(layers, 'mousedown')
      outside().focus()
    })
    await settle()
    assert.ok(picks())
    await act(async () => void mouse(layers, 'mouseup'))
    await settle()
    assert.equal(picks(), null)
    // So does a press that turns into a drag, or opens a context menu, which can end with no mouseup at all.
    for (const end of ['dragend', 'contextmenu']) {
      await focus(start)
      await act(async () => {
        mouse(layers, 'mousedown')
        outside().focus()
      })
      await settle()
      assert.ok(picks())
      await act(async () => void layers.dispatchEvent(new dom.window.Event(end, { bubbles: true })))
      await settle()
      assert.equal(picks(), null, end)
    }

    // Without a press (Tab, say), it goes as focus leaves.
    await focus(start)
    assert.ok(picks())
    await focus(outside())
    assert.equal(picks(), null)
  } finally {
    await act(async () => root.render(null))
  }
})

test('a quick pick from the keyboard keeps focus on its chip: the row stays until focus leaves it, and the next chip corrects the pick', async () => {
  try {
    await planner()
    await click(named('Uptown')!)
    // Away from the empty start, which keeps the row up without a field focused.
    await focus(outside())
    assert.equal(picks(), 'Popular starting points')
    const chip = named('UW DC')!
    await focus(chip)
    // Enter on a focused chip clicks it.
    await click(chip)
    assert.equal(input('Start').value, 'UW Davis Centre')
    assert.equal(document.activeElement, chip, 'not dropped to the page with the row')
    // No stop is empty any more, so the row is for the one just filled.
    assert.equal(picks(), 'Popular starting points')
    const next = named('Laurier')!
    await focus(next)
    await click(next)
    assert.equal(input('Start').value, 'Wilfrid Laurier University')
    assert.equal(input('Stop 1').value, 'Uptown Waterloo Public Square')
    await focus(outside())
    assert.equal(picks(), null, 'the row goes with focus')
  } finally {
    await act(async () => root.render(null))
  }
})

test('a press into a field while a chip has focus leaves the row to that field', async () => {
  try {
    await planner()
    // To Uptown: the start is empty, and the keyboard moves on into the chips.
    await click(named('Uptown')!)
    await focus(named('UW DC')!)
    assert.equal(picks(), 'Popular starting points')
    const stop = input('Stop 1')
    await act(async () => {
      mouse(stop, 'mousedown')
      stop.focus()
      mouse(stop, 'mouseup')
      stop.click()
    })
    await settle()
    // (Not assert.equal: a failure would print the whole of jsdom.)
    assert.ok(document.activeElement === stop, 'Stop 1 has focus')
    assert.equal(picks(), 'Popular destinations')
    // A chip's press fills the focused field, not the empty start.
    await click(named('Laurier')!)
    assert.equal(stop.value, 'Wilfrid Laurier University')
    assert.equal(input('Start').value, '')
  } finally {
    await act(async () => root.render(null))
  }
})

test("a double tap's second tap does nothing where the first one's changes moved what it landed on", async () => {
  try {
    await planner()
    await click(named('Uptown')!)
    const start = input('Start')
    const layers = named('Layers')!
    const satellite = named('Satellite')!
    // jsdom has no layout: say both sit a row lower while the quick picks show above them, as the routes under the card do.
    layers.getBoundingClientRect = () => new dom.window.DOMRect(319, picks() ? 336 : 284, 44, 44)
    satellite.getBoundingClientRect = () => new dom.window.DOMRect(259, picks() ? 388 : 336, 104, 44)
    // The start is still empty, so the row stays when a double tap on Satellite takes focus from it: both taps count.
    for (const pressed of ['true', 'false']) {
      await act(async () => press(satellite, 311, 410))
      await settle()
      assert.equal(satellite.getAttribute('aria-pressed'), pressed)
    }
    // With the start filled and focused, the first tap on Layers takes the row away, and Layers moves up.
    await click(named('UW DC')!)
    await focus(start)
    assert.ok(picks())
    await act(async () => press(layers, 341, 358))
    await settle()
    assert.equal(picks(), null)
    // The second, at the same spot, lands on whatever is there now (Satellite, say): it does nothing, and takes no focus.
    await act(async () => press(satellite, 343, 356))
    await settle()
    assert.equal(satellite.getAttribute('aria-pressed'), 'false')
    assert.ok(document.activeElement === layers, 'Layers keeps focus')
    // A tap a little way off does.
    await act(async () => press(satellite, 311, 362))
    await settle()
    assert.equal(satellite.getAttribute('aria-pressed'), 'true')
    // Only these changes hold the next tap back: one that moves what it lands on by itself doesn't.
    satellite.getBoundingClientRect = () =>
      new dom.window.DOMRect(259, satellite.getAttribute('aria-pressed') === 'true' ? 300 : 336, 104, 44)
    for (const pressed of ['false', 'true']) {
      await act(async () => press(satellite, 311, 320))
      await settle()
      assert.equal(satellite.getAttribute('aria-pressed'), pressed)
    }
    await click(satellite)
  } finally {
    await act(async () => root.render(null))
  }
})

test('a chip that gets focus comes all the way into its row, which keeps room at its ends for the focus ring', async () => {
  try {
    await planner()
    const chip = named('Kitchener City Hall')!
    scrolled.length = 0
    await focus(chip)
    // Nearest: nothing that already shows all of it scrolls, so the page doesn't move sideways.
    assert.deepEqual(scrolled, [['Kitchener City Hall', { block: 'nearest', inline: 'nearest' }]])
    assert.deepEqual(
      [...chip.parentElement!.classList].filter((c) => /^(scroll-)?p[xy]?-/.test(c)),
      ['scroll-px-1', 'px-1', 'py-1'],
    )
  } finally {
    await act(async () => root.render(null))
  }
})
