import { cyclingFixture } from './cyclingFixture.ts'
import { cyclingResponse } from '../src/api/cycling.ts'
import type { RouteRequest } from '../src/api/types.ts'
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { createServer, type ViteDevServer } from 'vite'

// One page for the whole file: the Back stack is module state, so it has to see the same window throughout.
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/study' })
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
// A menu's cover holds on to the pointer that presses it, which jsdom can't.
dom.window.Element.prototype.setPointerCapture = function () {}
// A phone: narrower than the desktop layout, and not an installed app.
dom.window.matchMedia = ((query: string) => ({
  matches: false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
})) as typeof dom.window.matchMedia
Object.assign(globalThis, {
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
})
const { history } = dom.window
const globals = globalThis as typeof globalThis & { __phonePlaces?: unknown }

let server: ViteDevServer
let root: Root
let useBackClose: (open: boolean, onClose: () => void) => void

before(async () => {
  server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/phone',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    ssr: { noExternal: ['@vis.gl/react-google-maps'] },
    plugins: [
      {
        name: 'phone-test-maps',
        enforce: 'pre',
        resolveId(id) {
          if (id === '@vis.gl/react-google-maps') return '\0phone-maps'
          if (id === './map/MapView') return '\0phone-map-view'
        },
        load(id) {
          if (id === '\0phone-maps')
            return `export const useMapsLibrary = () => globalThis.__phonePlaces; export const useMap = () => null;
            export const ColorScheme = {}; export const Map = () => null; export const AdvancedMarker = () => null;`
          // A map that only shows what's laid over it (controls, notices).
          if (id === '\0phone-map-view')
            return `import React from 'react'; export const MapView = (p) => React.createElement('div', null, p.children);`
        },
      },
    ],
  })
  ;({ useBackClose } = await server.ssrLoadModule('/src/hooks/useBackClose.ts'))
  const { createRoot } = await import('react-dom/client')
  root = createRoot(document.getElementById('root')!)
})

after(async () => {
  await act(async () => root.unmount())
  await server.close()
  dom.window.close()
})

/** Lets the scheduled history update, the browser's traversal and any re-render that follows finish. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 2))
  })
const render = async (node: ReactNode) => {
  await act(async () => root.render(node))
  await settle()
}
const back = async () => {
  history.back()
  await settle()
}
/** How many layer entries the page is on: one per open layer. */
const depth = () => (history.state as { safepathLayer?: number } | null)?.safepathLayer ?? 0
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!
/** A button by its label or text, or undefined when there's none. */
const named = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button, [role="button"]')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
  )
const click = async (name: string) => {
  await act(async () => named(name)!.click())
  await settle()
}
const text = () => document.body.textContent ?? ''

/** Layers a, b and c: each shows its name while open, and Back closes it. */
let setOpen: (update: (open: string[]) => string[]) => void = () => {}
function Layers() {
  const [open, set] = React.useState<string[]>([])
  React.useEffect(() => {
    setOpen = set
  }, [])
  return ['a', 'b', 'c'].map((name) =>
    React.createElement(Layer, {
      key: name,
      name,
      open: open.includes(name),
      onClose: () => set((names) => names.filter((n) => n !== name)),
    }),
  )
}
function Layer({ name, open, onClose }: { name: string; open: boolean; onClose: () => void }) {
  useBackClose(open, onClose)
  return open ? React.createElement('p', null, name) : null
}
const shown = () => [...document.querySelectorAll('p')].map((p) => p.textContent)
const show = async (name: string) => {
  await act(async () => setOpen((names) => [...names, name]))
  await settle()
}
const hide = async (name: string) => {
  await act(async () => setOpen((names) => names.filter((n) => n !== name)))
  await settle()
}

test('opening a layer pushes one entry with the same URL, and Back closes it', async () => {
  await render(React.createElement(Layers))
  assert.equal(history.length, 1)
  await show('a')
  assert.equal(history.length, 2, 'one entry for the open layer')
  assert.equal(depth(), 1)
  assert.equal(dom.window.location.pathname, '/study', 'the route stays')
  await back()
  assert.deepEqual(shown(), [])
  assert.equal(depth(), 0, 'back on the page’s own entry, so the next Back leaves')
  await render(null)
})

test('Back closes only the top layer, one at a time', async () => {
  await render(React.createElement(Layers))
  await show('a')
  await show('b')
  await show('c')
  assert.equal(depth(), 3)
  await back()
  assert.deepEqual(shown(), ['a', 'b'])
  assert.equal(depth(), 2)
  await back()
  assert.deepEqual(shown(), ['a'])
  await back()
  assert.deepEqual(shown(), [])
  assert.equal(depth(), 0)
  await render(null)
})

test('closing a layer on the page gives its entry back and leaves the others open', async () => {
  await render(React.createElement(Layers))
  await show('a')
  await show('b')
  await hide('a') // the one underneath
  assert.deepEqual(shown(), ['b'])
  assert.equal(depth(), 1, 'one entry for the one open layer')
  await back()
  assert.deepEqual(shown(), [])
  assert.equal(depth(), 0)

  await show('a')
  await show('b')
  await show('c')
  await hide('c') // the top one
  assert.deepEqual(shown(), ['a', 'b'])
  assert.equal(depth(), 2)
  await back()
  assert.deepEqual(shown(), ['a'], 'Back now closes the next layer down')
  await hide('a')
  assert.equal(depth(), 0)
  await render(null)
})

test('a layer opened while SafePath is still going back over a closed one stays open', async () => {
  await render(React.createElement(Layers))
  await show('a')
  // Hold SafePath's own step back over a's entry, so that b opens before the browser gets there.
  const go = history.go.bind(history)
  let arrive = () => {}
  history.go = (delta?: number) => {
    arrive = () => go(delta)
  }
  try {
    await hide('a')
  } finally {
    history.go = go
  }
  await show('b')
  arrive()
  await settle()
  assert.deepEqual(shown(), ['b'])
  assert.equal(depth(), 1)
  await back()
  assert.deepEqual(shown(), [])
  await render(null)
})

test('a layer that closes as another opens hands its entry over without moving in history', async () => {
  await render(React.createElement(Layers))
  await show('a')
  const length = history.length
  let moves = 0
  const count = () => moves++
  dom.window.addEventListener('popstate', count)
  try {
    await act(async () => setOpen(() => ['b']))
    await settle()
    assert.deepEqual(shown(), ['b'])
    assert.equal(history.length, length)
    assert.equal(moves, 0)
    assert.equal(depth(), 1)
  } finally {
    dom.window.removeEventListener('popstate', count)
  }
  await back()
  assert.deepEqual(shown(), [])
  await render(null)
})

test('a menu item that opens a dialog reuses the menu’s entry, and Back closes the dialog', async () => {
  const { Popover } = await server.ssrLoadModule('/src/components/ui/Popover.tsx')
  const { Dialog } = await server.ssrLoadModule('/src/components/ui/Dialog.tsx')
  function Menu() {
    const [about, setAbout] = React.useState(false)
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(
        Popover,
        {
          label: 'Menu',
          trigger: ({ toggle }: { toggle: () => void }) =>
            React.createElement('button', { type: 'button', onClick: toggle }, 'Menu'),
        },
        (close: () => void) =>
          React.createElement(
            'button',
            {
              type: 'button',
              onClick: () => {
                close()
                setAbout(true)
              },
            },
            'About',
          ),
      ),
      React.createElement(Dialog, { open: about, title: 'About SafePath', onClose: () => setAbout(false) }, 'Data sources'),
    )
  }
  await render(React.createElement(Menu))
  await act(async () => button('Menu').click())
  await settle()
  assert.ok(document.querySelector('[role="dialog"][aria-label="Menu"]'))
  assert.equal(depth(), 1)
  const length = history.length
  await act(async () => button('About').click())
  await settle()
  assert.equal(document.querySelector('[role="dialog"][aria-label="Menu"]'), null)
  assert.equal(document.querySelector('h2')?.textContent, 'About SafePath')
  assert.equal(history.length, length)
  assert.equal(depth(), 1)
  await back()
  assert.equal(document.querySelector('h2'), null)
  assert.equal(depth(), 0)
  await render(null)
})

test('a dialog that must finish first stays open on Back and keeps its entry', async () => {
  const { Dialog } = await server.ssrLoadModule('/src/components/ui/Dialog.tsx')
  // Like deleting an account: not dismissible while the request runs.
  function Deleting({ busy }: { busy: boolean }) {
    const [open, setOpen] = React.useState(true)
    return React.createElement(Dialog, { open, dismissible: !busy, title: 'Deleting', onClose: () => setOpen(false) }, 'Wait')
  }
  await render(React.createElement(Deleting, { busy: true }))
  assert.equal(depth(), 1)
  await back()
  assert.equal(document.querySelector('h2')?.textContent, 'Deleting')
  assert.equal(depth(), 1, 'its entry is back, so the next Back can’t leave either')
  await render(React.createElement(Deleting, { busy: false }))
  await back()
  assert.equal(document.querySelector('h2'), null)
  assert.equal(depth(), 0)
  await render(null)
})

const coverSelector = '.fixed.inset-0[aria-hidden="true"]'
/** Opens a menu with one item, and returns the cover over the rest of the page. */
async function openMenu() {
  const { Popover } = await server.ssrLoadModule('/src/components/ui/Popover.tsx')
  await render(
    React.createElement(
      Popover,
      {
        label: 'Menu',
        trigger: ({ toggle }: { toggle: () => void }) =>
          React.createElement('button', { type: 'button', onClick: toggle }, 'Menu'),
      },
      () => React.createElement('button', { type: 'button' }, 'About'),
    ),
  )
  await click('Menu')
  // While it's open, a cover over the whole page takes the press that closes it, so the map underneath never gets it.
  const cover = document.querySelector<HTMLElement>(coverSelector)
  assert.ok(cover)
  return cover
}
const pointer = async (el: HTMLElement, type: string, pointerType = 'touch') => {
  await act(async () => void el.dispatchEvent(new dom.window.PointerEvent(type, { bubbles: true, pointerType })))
  await settle()
}

test('the tap that closes a menu goes no further than the menu', async () => {
  const cover = await openMenu()
  await pointer(cover, 'pointerdown')
  assert.ok(!named('About'), 'the menu closes as the finger lands')
  assert.ok(cover.isConnected, 'and the cover stays until it lifts')
  // The tap's click would come once the cover is gone, and land on the map.
  const touch = new dom.window.TouchEvent('touchstart', { bubbles: true, cancelable: true })
  assert.equal(cover.dispatchEvent(touch), false, 'so the tap sends none')
  await pointer(cover, 'pointerup')
  assert.equal(cover.isConnected, false)
  assert.equal(depth(), 0)
  await render(null)
})

test('the drag that closes a menu doesn’t move the map, and the next press reaches it', async () => {
  // A touch the system takes over (an edge swipe, say) ends in pointercancel, with no pointerup.
  for (const [pointerType, end] of [
    ['touch', 'pointerup'],
    ['mouse', 'pointerup'],
    ['touch', 'pointercancel'],
  ]) {
    const cover = await openMenu()
    await pointer(cover, 'pointerdown', pointerType)
    assert.ok(!named('About'), 'the menu closes as the drag starts')
    for (let i = 0; i < 3; i++) await pointer(cover, 'pointermove', pointerType)
    assert.ok(cover.isConnected, `the ${pointerType} drag stays on the cover`)
    await pointer(cover, end, pointerType)
    assert.ok(!document.querySelector(coverSelector), `the cover is gone after ${end}`)
    assert.equal(depth(), 0)
    await render(null)
  }
})

test('a wheel turn or pinch over the page closes a menu and goes no further, and the next one reaches the map', async () => {
  // A trackpad pinch is a wheel event with ctrlKey, which would zoom the whole page.
  for (const ctrlKey of [false, true]) {
    const cover = await openMenu()
    const wheel = new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120, ctrlKey })
    await act(async () => void cover.dispatchEvent(wheel))
    await settle()
    assert.equal(wheel.defaultPrevented, true, 'no map zoom, page scroll or page zoom')
    assert.ok(!named('About'), 'the menu closes')
    assert.equal(cover.isConnected, false, 'and nothing is left over the map for the next turn')
    assert.equal(depth(), 0)
    await render(null)
  }
})

test('Escape closes a menu and puts focus back on its button', async () => {
  await openMenu()
  named('About')!.focus()
  await act(async () => void document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await settle()
  assert.ok(!named('About'), 'the menu closes')
  assert.ok(document.activeElement === button('Menu'), 'so the keyboard carries on from there, not from the top of the page')
  assert.equal(depth(), 0)
  await render(null)
})

test('a menu that doesn’t fit below its button opens above it when there’s more room there, and scrolls only when it still doesn’t fit', async () => {
  const { Popover } = await server.ssrLoadModule('/src/components/ui/Popover.tsx')
  const box = (top: number, bottom: number) => () => new dom.window.DOMRect(0, top, 44, bottom - top)
  // Every panel is 300px tall; jsdom has no layout.
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get() {
      return this.getAttribute('role') === 'dialog' ? 300 : 0
    },
  })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 800 })
  const viewport = Object.assign(new dom.window.EventTarget(), { height: 800, offsetTop: 0, scale: 1 })
  Object.defineProperty(dom.window, 'visualViewport', { configurable: true, value: viewport })
  const menu = (inList = false) =>
    React.createElement(
      'div',
      // The phone sheet's list clips what's in it.
      { style: inList ? { overflowY: 'auto' } : undefined },
      React.createElement(
        Popover,
        {
          label: 'Menu',
          trigger: ({ toggle }: { toggle: () => void }) =>
            React.createElement('button', { type: 'button', onClick: toggle }, 'Menu'),
        },
        () => React.createElement('button', { type: 'button' }, 'About'),
      ),
    )
  /** Opens the menu with its button at `top`-`bottom`, and returns which way the panel went and how tall it can be. */
  const open = async (top: number, bottom: number) => {
    button('Menu').parentElement!.getBoundingClientRect = box(top, bottom)
    await click('Menu')
    return shownAt()
  }
  const shownAt = () => {
    const panel = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Menu"]')!
    return {
      side: panel.classList.contains('top-full') ? 'below' : 'above',
      maxHeight: panel.style.maxHeight,
      // A scrolling panel clips sideways too, so one that fits doesn't scroll.
      scrolls: panel.classList.contains('overflow-y-auto'),
    }
  }
  try {
    await render(menu())
    // Near the bottom of the screen (under a tall From/To card): 136px below, 580px above.
    assert.deepEqual(await open(600, 644), { side: 'above', maxHeight: '580px', scrolls: false })
    await click('Menu')
    assert.deepEqual(await open(100, 144), { side: 'below', maxHeight: '636px', scrolls: false })
    // The keyboard opens: it's capped to what's still visible, and scrolls, but stays where it is.
    Object.assign(viewport, { height: 400 })
    await act(async () => viewport.dispatchEvent(new dom.window.Event('resize')))
    assert.deepEqual(shownAt(), { side: 'below', maxHeight: '236px', scrolls: true })
    await click('Menu')
    Object.assign(viewport, { height: 800 })

    // In the sheet's list, only the room inside the list counts: none above, so it stays below and scrolls.
    await render(menu(true))
    button('Menu').parentElement!.parentElement!.getBoundingClientRect = box(500, 800)
    assert.deepEqual(await open(520, 564), { side: 'below', maxHeight: '216px', scrolls: true })
  } finally {
    await render(null)
    Reflect.deleteProperty(dom.window.HTMLElement.prototype, 'scrollHeight')
    Reflect.deleteProperty(dom.window, 'visualViewport')
  }
})

/** The planner on a phone, with made-up settings and routes. */
async function phonePlanner() {
  const { api } = await server.ssrLoadModule('/src/api/client.ts')
  const { mockConfig } = await server.ssrLoadModule('/src/mocks/data.ts')
  const { mockRoute } = await server.ssrLoadModule('/src/mocks/routes.ts')
  api.getConfig = async () => mockConfig
  api.postRoute = async (request: unknown) => mockRoute(request)
  const { MapsAvailableContext } = await server.ssrLoadModule('/src/lib/mapsAvailable.ts')
  const { PlannerPage } = await server.ssrLoadModule('/src/components/PlannerPage.tsx')
  await render(
    React.createElement(
      MapsAvailableContext.Provider,
      { value: true },
      React.createElement(PlannerPage, { theme: { preference: 'light', resolved: 'light', set() {}, cycle() {} } }),
    ),
  )
}
/** The search screen, where places are chosen on a phone, or null. */
const searchScreen = () => document.querySelector('section[aria-label="Choose places"]')
/** Picks a place from the search screen's list (popular places start with their name, then their town). */
const pickPlace = async (name: string) => {
  const row = [...searchScreen()!.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent?.startsWith(name))!
  await act(async () => row.click())
  await settle()
}
/** The trip over the map, with its routes: its Back button. */
const onRoutes = () => named('Back to search') !== undefined
/** Walk or Cycle, whichever is chosen over the map. */
const mode = () =>
  document.querySelector('[role="radiogroup"][aria-label="Transport mode"] [aria-checked="true"]')?.textContent ?? null
/** Plans Uptown → UW Davis Centre (a quick pick, then the start from the search screen) and waits for its routes. */
const planTrip = async () => {
  await click('Uptown')
  await pickPlace('UW Davis Centre')
  await act(async () => new Promise((resolve) => setTimeout(resolve, 450)))
  await settle()
}
/** Steps the details sheet on, as its handle does with Enter: half → full → closed. */
const stepSheet = async () => {
  const handle = document.querySelector<HTMLElement>('section[aria-label="Route details"] [role="button"]')!
  await act(async () => handle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await settle()
}

test('on a phone, Back cancels picking a place on the map before it closes directions', async () => {
  await phonePlanner()
  // To Uptown: with no location to start from, the search screen asks for the start.
  await click('Uptown')
  assert.ok(searchScreen())
  assert.equal(depth(), 1)
  await click('Choose on map for the start')
  assert.match(text(), /Tap the map to set the start/)
  assert.equal(searchScreen(), null, 'the map, to tap')
  assert.equal(depth(), 2)
  await back()
  assert.doesNotMatch(text(), /Tap the map to set/)
  assert.ok(searchScreen(), 'the trip stays, back in the search screen')
  assert.equal(depth(), 1)
  await back()
  assert.equal(searchScreen(), null)
  assert.ok(named('Search for a destination'), 'the plain map')
  assert.equal(depth(), 0)
  await render(null)
})

test('on a phone, the search screen over a trip goes back to its routes, and Back closes route details first', async () => {
  await phonePlanner()
  await planTrip()
  assert.ok(onRoutes())
  assert.equal(depth(), 1)
  // Changing the destination: the search screen, on it. Back leaves the trip as it was.
  await click('Destination: Uptown Waterloo Public Square')
  assert.ok(searchScreen())
  assert.equal(depth(), 2)
  await back()
  assert.equal(searchScreen(), null)
  assert.ok(onRoutes())
  assert.equal(depth(), 1)
  // A pick that completes the trip goes back to the routes by itself, and gives its entry back.
  await click('Destination: Uptown Waterloo Public Square')
  await pickPlace('Kitchener City Hall')
  assert.equal(searchScreen(), null)
  assert.ok(named('Destination: Kitchener City Hall'))
  assert.equal(depth(), 1)
  await act(async () => new Promise((resolve) => setTimeout(resolve, 450)))
  await settle()

  await click('Details')
  assert.ok(named('Back to route options'), 'the details fill the sheet')
  assert.equal(depth(), 2)
  await back()
  assert.equal(named('Back to route options'), undefined)
  assert.ok(document.querySelector('[role="radiogroup"][aria-label="Route options"]'), 'the route cards again')
  assert.equal(depth(), 1)
  // Down past its smaller size, the sheet closes the details too.
  await click('Details')
  await stepSheet() // full
  assert.ok(named('Back to route options'))
  await stepSheet() // closed
  assert.equal(named('Back to route options'), undefined)
  assert.equal(depth(), 1)
  await back()
  assert.ok(named('Search for a destination'))
  assert.equal(depth(), 0)
  await render(null)
})

test('on a phone, Walk or Cycle and the departure chosen in the search screen are what the trip opens on', async () => {
  const { api } = await server.ssrLoadModule('/src/api/client.ts')
  const saved = api.postCyclingRoute
  const requests: RouteRequest[] = []
  const modes = () =>
    [...searchScreen()!.querySelectorAll('[role="radiogroup"][aria-label="Transport mode"] [role="radio"]')].map(
      (r) => `${r.textContent}${r.getAttribute('aria-checked') === 'true' ? ' *' : ''}`,
    )
  try {
    dom.window.localStorage.removeItem('safepath.transportMode')
    await phonePlanner()
    api.postCyclingRoute = async (request: RouteRequest) => {
      requests.push(request)
      return cyclingResponse(request, cyclingFixture())
    }
    await click('Search for a destination')
    assert.deepEqual(modes(), ['Walk *', 'Cycle'])
    await click('Cycle')
    assert.deepEqual(modes(), ['Walk', 'Cycle *'])
    // Leave now opens the departure panel, hung from the whole row of buttons.
    await click('Leave now')
    const panel = searchScreen()!.querySelector('[role="dialog"][aria-label="Departure time"]')!
    assert.ok(panel)
    assert.ok(
      panel.parentElement!.parentElement!.querySelector('[aria-label="Transport mode"]'),
      'in the row with Walk and Cycle',
    )
    await click('Leave at…')
    const leave = searchScreen()!.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
    assert.notEqual(leave.textContent, 'Leave now', 'the button shows the time instead')
    assert.doesNotMatch(leave.textContent!, /^Leave/, 'just the time, so it fits')
    assert.match(leave.getAttribute('aria-label')!, /\d:\d\d/)
    // Closed again with the same button.
    await act(async () => leave.click())
    await settle()
    assert.equal(searchScreen()!.querySelector('[role="dialog"][aria-label="Departure time"]'), null)
    await pickPlace('Uptown Waterloo Public Square')
    await pickPlace('UW Davis Centre')
    await act(async () => new Promise((resolve) => setTimeout(resolve, 450)))
    await settle()
    assert.ok(onRoutes())
    assert.equal(mode(), 'Cycle', 'the trip opens on its cycling routes')
    assert.equal(requests.at(-1)?.mode, 'cycling')
    assert.ok(requests.at(-1)?.departure_time, 'for the time chosen')
  } finally {
    await render(null)
    api.postCyclingRoute = saved
    dom.window.localStorage.removeItem('safepath.transportMode')
  }
})

test('on a phone, + Stop adds a stop before the destination, and its field takes focus', async () => {
  await phonePlanner()
  // To Uptown: the search screen, with the start to choose.
  await click('Uptown')
  const values = () => [...searchScreen()!.querySelectorAll('ol > li')].map((li) => li.querySelector('input')?.value ?? '')
  const field = (name: string) =>
    document.getElementById([...searchScreen()!.querySelectorAll('label')].find((l) => l.textContent === name)!.htmlFor)
  assert.deepEqual(values(), ['', 'Uptown Waterloo Public Square'])
  await click('Add stop')
  assert.deepEqual(values(), ['', '', 'Uptown Waterloo Public Square'], 'between the start and the destination')
  assert.ok(document.activeElement === field('Stop 1'), 'the new stop has focus')
  // A pick fills it, and goes on to the start, still empty.
  await pickPlace('Wilfrid Laurier University')
  assert.deepEqual(values(), ['', 'Wilfrid Laurier University', 'Uptown Waterloo Public Square'])
  assert.ok(document.activeElement === field('Start'))
  await render(null)
})

test('on a phone, the map’s buttons and notices stay where they can be seen and tapped', async () => {
  const denied = { code: 1, PERMISSION_DENIED: 1 }
  let online = true
  Object.defineProperty(dom.window.navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition: (_found: unknown, failed: (err: typeof denied) => void) => failed(denied) },
  })
  Object.defineProperty(dom.window.navigator, 'onLine', { configurable: true, get: () => online })
  // The map button's message has no close button; it goes after a few seconds.
  const later: (() => void)[] = []
  const setTimeout = dom.window.setTimeout
  dom.window.setTimeout = ((fn: () => void, ms?: number) =>
    ms === 6000 ? later.push(fn) : setTimeout(fn, ms)) as typeof dom.window.setTimeout
  const located = () =>
    [...document.querySelectorAll('[role="status"]')].find((el) => /Location is off for SafePath/.test(el.textContent ?? ''))
  try {
    await phonePlanner()
    await click('Show my location')
    assert.equal(located()?.textContent?.trim(), 'Location is off for SafePath. Turn it on in your settings.')
    assert.equal(located()!.parentElement!.contains(named('Show my location')!), false, 'with the notices, not on the buttons')
    await act(async () => later.splice(0).forEach((fn) => fn()))
    assert.equal(located(), undefined)

    await planTrip()
    assert.ok(named('Show my location'), 'above the route cards')
    await click('Details')
    assert.equal(named('Show my location'), undefined, 'the details sheet covers them')
    await stepSheet() // full
    online = false
    await act(async () => dom.window.dispatchEvent(new dom.window.Event('offline')))
    const offline = [...document.querySelectorAll('[role="status"]')].filter((el) => /You're offline/.test(el.textContent ?? ''))
    assert.equal(offline.length, 1)
    assert.ok(document.querySelector('section[aria-label="Route details"]')!.contains(offline[0]), 'in the full sheet')
    online = true
    await act(async () => dom.window.dispatchEvent(new dom.window.Event('online')))
  } finally {
    await render(null)
    dom.window.setTimeout = setTimeout
    Reflect.deleteProperty(dom.window.navigator, 'geolocation')
    Reflect.deleteProperty(dom.window.navigator, 'onLine')
  }
})

test('on a phone the map’s data credit folds away after a few seconds, and About links OpenStreetMap’s licence', async () => {
  const later: (() => void)[] = []
  const setTimeout = dom.window.setTimeout
  dom.window.setTimeout = ((fn: () => void, ms?: number) =>
    ms === 5000 ? later.push(fn) : setTimeout(fn, ms)) as typeof dom.window.setTimeout
  const credit = () => [...document.querySelectorAll('p')].find((p) => p.textContent?.startsWith('© OpenStreetMap contributors'))
  try {
    await phonePlanner()
    assert.ok(credit(), 'on the map when SafePath opens')
    await act(async () => later.splice(0).forEach((fn) => fn()))
    assert.equal(credit(), undefined)
    await click('Menu')
    await click('About & data sources')
    const link = document.querySelector<HTMLAnchorElement>('a[href="https://www.openstreetmap.org/copyright"]')
    assert.equal(link?.textContent, '© OpenStreetMap contributors')
  } finally {
    await render(null)
    dom.window.setTimeout = setTimeout
  }
})

const INVITE_KEY = 'safepath.installInvite'
const DAY = 24 * 60 * 60 * 1000
const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1'
const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const ANDROID_INSTAGRAM =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A.250105.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 Instagram 389.0.0.29.80 Android'
const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
const useAgent = (value: string) => Object.defineProperty(dom.window.navigator, 'userAgent', { configurable: true, value })
const invite = () => document.querySelector('section[aria-labelledby="install-invite-title"]')
const openSheet = () =>
  [...document.querySelectorAll('dialog')].find((d) => d.open && /Install SafePath/.test(d.textContent ?? ''))
// Booleans, not elements: a failed comparison with a page element would print all of jsdom.
const inviting = () => invite() !== null
const stepsOpen = () => openSheet() !== undefined
/** Done in the open steps: the ⋯ menu has steps of its own, closed, with a Done button too. */
const doneWithSteps = async () => {
  await act(async () => [...openSheet()!.querySelectorAll('button')].find((b) => b.textContent === 'Done')!.click())
  await settle()
}

test('on an iPhone, the invitation to install follows the first route, and comes back once, two weeks after it’s closed', async () => {
  const now = Date.now
  let clock = now()
  Date.now = () => clock
  const reopen = async () => {
    await render(null)
    await phonePlanner()
  }
  try {
    // The tests above plan trips, which is what the invitation waits for: start as a device that hasn't.
    dom.window.localStorage.removeItem(INVITE_KEY)
    useAgent(IPHONE_SAFARI)
    await phonePlanner()
    assert.equal(inviting(), false, 'nothing before the first route (#29)')
    await planTrip()
    assert.equal(inviting(), false, 'not while the routes are up')
    await back()
    assert.equal(onRoutes(), false)
    assert.match(invite()?.textContent ?? '', /Install SafePath/, 'back on the map')
    await reopen()
    assert.equal(inviting(), true, 'and on the next visit, with no routes on screen yet')
    await click('Install')
    assert.equal(inviting(), false)
    assert.match(openSheet()?.textContent ?? '', /iPhone or iPad with Safari.*Add to Home Screen/)
    await doneWithSteps()
    assert.equal(stepsOpen(), false)

    await reopen()
    assert.equal(inviting(), false, 'not again straight away')
    clock += 14 * DAY - 60_000
    await reopen()
    assert.equal(inviting(), false)
    clock += 60_000
    await reopen()
    assert.equal(inviting(), true, 'two weeks later, once more')
    await click('Not now')
    assert.equal(inviting(), false)
    assert.equal(stepsOpen(), false, 'closing it opens nothing')
    clock += 365 * DAY
    await reopen()
    assert.equal(inviting(), false, 'and then no more')
    await click('Menu')
    assert.ok(named('Install SafePath'), 'the menu still has it')
    await click('Menu')
  } finally {
    await render(null)
    Date.now = now
    Reflect.deleteProperty(dom.window.navigator, 'userAgent')
    dom.window.localStorage.removeItem(INVITE_KEY)
  }
})

test('on Android the invitation waits for Chrome’s own prompt; a computer and the installed app get none', async () => {
  const returning = () => dom.window.localStorage.setItem(INVITE_KEY, JSON.stringify({ planned: true, shown: 0, last: 0 }))
  const matchMedia = dom.window.matchMedia
  try {
    returning()
    useAgent(ANDROID_CHROME)
    await phonePlanner()
    assert.equal(inviting(), false, 'no prompt from Chrome: SafePath may be installed already')
    let prompts = 0
    const offer = Object.assign(new dom.window.Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => {
        prompts++
      },
    })
    await act(async () => dom.window.dispatchEvent(offer))
    assert.equal(inviting(), true, 'Chrome offers it: the invitation shows')
    await click('Install')
    assert.equal(prompts, 1)
    assert.equal(stepsOpen(), false, 'Chrome’s prompt, not the steps')
    assert.equal(inviting(), false)
    await render(null)

    // A browser inside another app never offers a prompt: its steps start with opening Chrome.
    returning()
    useAgent(ANDROID_INSTAGRAM)
    await phonePlanner()
    await click('Install')
    assert.match(openSheet()?.textContent ?? '', /Open this page in Chrome first/)
    await doneWithSteps()
    await render(null)

    // A computer with a narrow window has the menu, and its browser's own install button.
    returning()
    useAgent(MAC_CHROME)
    await phonePlanner()
    assert.equal(inviting(), false)
    await render(null)

    // Opened from the home screen: nothing to install.
    useAgent(IPHONE_SAFARI)
    dom.window.matchMedia = ((query: string) => ({
      matches: query === '(display-mode: standalone)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })) as typeof dom.window.matchMedia
    await phonePlanner()
    assert.equal(inviting(), false)
  } finally {
    await render(null)
    dom.window.matchMedia = matchMedia
    Reflect.deleteProperty(dom.window.navigator, 'userAgent')
    dom.window.localStorage.removeItem(INVITE_KEY)
  }
})

test('in a tab left open, the invitation keeps the time it was closed and comes back two weeks on', async () => {
  const now = Date.now
  let clock = now()
  Date.now = () => clock
  // The two-week wait; shorter timers run as usual.
  const waits: { run: () => void; ms: number }[] = []
  const setTimeout = dom.window.setTimeout
  dom.window.setTimeout = ((run: () => void, ms = 0) =>
    ms > DAY ? waits.push({ run, ms }) : setTimeout(run, ms)) as typeof dom.window.setTimeout
  const stored = () => JSON.parse(dom.window.localStorage.getItem(INVITE_KEY) ?? 'null')
  try {
    dom.window.localStorage.setItem(INVITE_KEY, JSON.stringify({ planned: true, shown: 0, last: 0 }))
    useAgent(IPHONE_SAFARI)
    await phonePlanner()
    assert.equal(inviting(), true)
    clock += 60 * 60 * 1000
    await click('Not now')
    assert.equal(stored().last, clock, 'when it was closed, an hour after the page opened')
    assert.deepEqual(
      waits.map((w) => w.ms),
      [14 * DAY],
      'two weeks from closing it, not from when the page opened',
    )

    // Still the same page, back in view two weeks on.
    clock += 14 * DAY - 60_000
    await act(async () => document.dispatchEvent(new dom.window.Event('visibilitychange')))
    assert.equal(inviting(), false, 'not quite two weeks')
    clock += 60_000
    await act(async () => dom.window.dispatchEvent(new dom.window.Event('focus')))
    assert.equal(inviting(), true, 'back in view after two weeks')
    await render(null)

    // Or with the page in view all along: a timer brings it back when the two weeks are up.
    dom.window.localStorage.setItem(INVITE_KEY, JSON.stringify({ planned: true, shown: 1, last: clock }))
    waits.length = 0
    await phonePlanner()
    assert.equal(inviting(), false)
    assert.deepEqual(
      waits.map((w) => w.ms),
      [14 * DAY],
    )
    clock += 14 * DAY
    await act(async () => waits.splice(0).forEach((w) => w.run()))
    assert.equal(inviting(), true, 'on time, without reopening the page')
  } finally {
    await render(null)
    Date.now = now
    dom.window.setTimeout = setTimeout
    Reflect.deleteProperty(dom.window.navigator, 'userAgent')
    dom.window.localStorage.removeItem(INVITE_KEY)
  }
})

test('after a reload with layers open, the first Back leaves', async () => {
  // The browser keeps the layer entries and their state, but the page comes back with nothing open.
  const reloaded = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/privacy.html' })
  const entries = reloaded.window.history
  entries.pushState(null, '', '/')
  entries.pushState({ safepathLayer: 1 }, '')
  entries.pushState({ safepathLayer: 2 }, '')
  const wait = () => new Promise((resolve) => setTimeout(resolve, 20))
  Object.assign(globalThis, { window: reloaded.window })
  try {
    // A copy of its own, run as the reloaded page starts.
    await import('../src/hooks/useBackClose.ts?reloaded')
    await wait()
    assert.equal(entries.state, null, 'back on the page’s own entry')
    assert.equal(reloaded.window.location.pathname, '/')
    entries.back()
    await wait()
    assert.equal(reloaded.window.location.pathname, '/privacy.html', 'the first Back leaves SafePath')
  } finally {
    Object.assign(globalThis, { window: dom.window })
    reloaded.window.close()
  }
})

test('sheet heights follow the visible part of the window, above the on-screen keyboard, but not pinch-zoom', async () => {
  const { snapHeight, useViewportHeight, visibleViewport } = await server.ssrLoadModule('/src/lib/sheet.ts')
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 800 })
  assert.deepEqual(visibleViewport(), { top: 0, height: 800 }, 'without visualViewport: the whole window')
  const viewport = Object.assign(new dom.window.EventTarget(), { height: 800, offsetTop: 0, scale: 1 })
  Object.defineProperty(dom.window, 'visualViewport', { configurable: true, value: viewport })
  function Probe() {
    return React.createElement('output', null, useViewportHeight())
  }
  const height = () => Number(document.querySelector('output')!.textContent)
  try {
    await render(React.createElement(Probe))
    assert.equal(height(), 800)
    // The keyboard opens: the window keeps its size, the visible part shrinks and is scrolled down a little.
    Object.assign(viewport, { height: 450, offsetTop: 120 })
    await act(async () => viewport.dispatchEvent(new dom.window.Event('resize')))
    assert.equal(height(), 450)
    assert.deepEqual(visibleViewport(), { top: 120, height: 450 })
    assert.equal(snapHeight('half', height()), 248)
    assert.equal(snapHeight('peek', height()), 156, 'peek keeps its minimum')
    Object.assign(viewport, { height: 800, offsetTop: 0 })
    await act(async () => viewport.dispatchEvent(new dom.window.Event('resize')))
    assert.equal(height(), 800)
    // Zoomed in twice as far: the visible part is half as tall in page pixels, and the sheet stays as it is.
    Object.assign(viewport, { height: 400, offsetTop: 200, scale: 2 })
    await act(async () => viewport.dispatchEvent(new dom.window.Event('resize')))
    assert.equal(height(), 800)
  } finally {
    await render(null)
    Reflect.deleteProperty(dom.window, 'visualViewport')
  }
})

test('under the on-screen keyboard, the page behind the search screen is its colour, and its list ends with room for the keyboard', async () => {
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 800 })
  const viewport = Object.assign(new dom.window.EventTarget(), { height: 800, offsetTop: 0, scale: 1 })
  Object.defineProperty(dom.window, 'visualViewport', { configurable: true, value: viewport })
  const resize = (changes: Partial<typeof viewport>) =>
    act(async () => {
      Object.assign(viewport, changes)
      viewport.dispatchEvent(new dom.window.Event('resize'))
    })
  try {
    await phonePlanner()
    const page = document.querySelector<HTMLElement>('#root > div')!
    assert.ok(page.classList.contains('bg-bg'))
    await click('Search for a destination')
    const screen = searchScreen() as HTMLElement
    // With the keyboard up, an iPhone shows the page through Safari's see-through bars below the screen: no map there.
    assert.ok(page.classList.contains('bg-surface') && !page.classList.contains('bg-bg'))
    assert.ok(page.children[0].classList.contains('invisible'), 'the map is hidden')
    const list = screen.querySelector<HTMLElement>('.overflow-y-auto')!
    // jsdom has no layout: the screen runs to the window's bottom edge, as on an iPhone before iOS 26.
    screen.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 402, 800)
    await resize({})
    assert.equal(list.style.paddingBottom, '')
    // The keyboard opens: room for what it covers at the end of the list, so its last places can be scrolled into view.
    await resize({ height: 450 })
    assert.equal(list.style.paddingBottom, '350px')
    // iOS 26 ends the screen above the keyboard: nothing covered, no room needed.
    screen.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 402, 450)
    await resize({})
    assert.equal(list.style.paddingBottom, '')
    // Zoomed in, with no keyboard: none either.
    screen.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 402, 800)
    await resize({ height: 400, offsetTop: 200, scale: 2 })
    assert.equal(list.style.paddingBottom, '')
    // Back on the map, the page is the map's colour again.
    await click('Back')
    assert.ok(page.classList.contains('bg-bg'))
    assert.ok(!page.children[0].classList.contains('invisible'))
  } finally {
    await render(null)
    Reflect.deleteProperty(dom.window, 'visualViewport')
  }
})

test('place suggestions open above the on-screen keyboard, and below again once it closes', async () => {
  globals.__phonePlaces = {
    AutocompleteSessionToken: class {},
    AutocompleteSuggestion: {
      fetchAutocompleteSuggestions: async () => ({
        suggestions: [
          {
            placePrediction: {
              placeId: 'up',
              mainText: { text: 'Uptown' },
              secondaryText: { text: '' },
              text: { text: 'Uptown' },
            },
          },
        ],
      }),
    },
  }
  const rect = dom.window.HTMLElement.prototype.getBoundingClientRect
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return { top: 300, bottom: 344, left: 20, right: 320, width: 300, height: 44, x: 20, y: 300, toJSON() {} }
  }
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 800 })
  // The keyboard covers everything below 420px.
  const viewport = Object.assign(new dom.window.EventTarget(), { height: 420, offsetTop: 0 })
  Object.defineProperty(dom.window, 'visualViewport', { configurable: true, value: viewport })
  try {
    const { PlaceSearch } = await server.ssrLoadModule('/src/components/search/PlaceSearch.tsx')
    const place = { lat: 43.46, lng: -80.52 }
    await render(
      React.createElement(PlaceSearch, {
        label: 'To',
        placeholder: 'To',
        value: null,
        onChange() {},
        biasCenter: place,
        bounds: null,
      }),
    )
    const field = document.querySelector('input')!
    await act(async () => field.focus())
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, 'Upt')
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    await settle()
    const list = document.querySelector('[role="listbox"]') as HTMLElement
    assert.ok(list)
    assert.equal(list.style.top, '')
    assert.equal(list.style.bottom, '504px', 'its bottom edge sits just above the field')
    assert.equal(list.style.maxHeight, '288px', 'and it fits between the top of the screen and the field')
    Object.assign(viewport, { height: 800 })
    await act(async () => viewport.dispatchEvent(new dom.window.Event('resize')))
    assert.equal(list.style.bottom, '')
    assert.equal(list.style.top, '348px')
    assert.equal(list.style.maxHeight, '320px')
  } finally {
    await render(null)
    Reflect.deleteProperty(dom.window, 'visualViewport')
    dom.window.HTMLElement.prototype.getBoundingClientRect = rect
    delete globals.__phonePlaces
  }
})

test('Back closes place suggestions first, and a search that failed offline runs again once back online', async () => {
  let offline = true
  globals.__phonePlaces = {
    AutocompleteSessionToken: class {},
    AutocompleteSuggestion: {
      fetchAutocompleteSuggestions: async () => {
        if (offline) throw new TypeError('Failed to fetch')
        return {
          suggestions: [
            {
              placePrediction: {
                placeId: 'dc',
                mainText: { text: 'Davis Centre' },
                secondaryText: { text: '' },
                text: { text: 'Davis Centre' },
              },
            },
          ],
        }
      },
    },
  }
  try {
    const { PlaceSearch } = await server.ssrLoadModule('/src/components/search/PlaceSearch.tsx')
    await render(
      React.createElement(PlaceSearch, {
        label: 'To',
        placeholder: 'To',
        value: null,
        onChange() {},
        biasCenter: { lat: 43.46, lng: -80.52 },
        bounds: null,
      }),
    )
    const field = document.querySelector('input')!
    await act(async () => field.focus())
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, 'Davis')
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    await settle()
    const message = document.querySelector('[role="status"]')!
    assert.equal(message.textContent, 'Search is unavailable right now.')
    assert.equal(field.parentElement!.contains(message), false, 'it floats under the field instead of stretching it')
    assert.equal(document.querySelector('[role="listbox"]'), null)

    offline = false
    await act(async () => dom.window.dispatchEvent(new dom.window.Event('online')))
    await settle()
    assert.equal(document.querySelector('[role="status"]'), null)
    assert.ok(document.querySelector('[role="listbox"]'), 'the same search ran again')
    assert.equal(depth(), 1, 'the suggestions hold an entry of their own')
    await back()
    assert.equal(document.querySelector('[role="listbox"]'), null)
    assert.equal(field.value, 'Davis', 'what was typed stays')
    assert.equal(depth(), 0)
  } finally {
    await render(null)
    delete globals.__phonePlaces
  }
})

test('unified cycling controls keep settings and departure separate; Most comfortable is the first card, Balanced the last', async () => {
  const { api } = await server.ssrLoadModule('/src/api/client.ts')
  const savedCycling = api.postCyclingRoute
  const requests: RouteRequest[] = []
  const waitRoutes = async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 450)))
    await settle()
  }
  try {
    dom.window.localStorage.removeItem('safepath.transportMode')
    dom.window.localStorage.removeItem('safepath.cyclingPreferences')
    await phonePlanner()
    api.postCyclingRoute = async (req: RouteRequest) => {
      requests.push(req)
      return cyclingResponse(req, cyclingFixture())
    }
    await planTrip()
    const places = () =>
      [...document.querySelectorAll('button[aria-label^="Start:"], button[aria-label^="Destination:"]')].map((b) =>
        b.getAttribute('aria-label'),
      )
    const before = places()
    await click('Cycle')
    assert.equal(mode(), 'Cycle')
    assert.deepEqual(places(), before)
    await waitRoutes()
    assert.equal(requests.at(-1)?.cycling_preferences?.infrastructure_preference, 100)
    assert.equal(requests.at(-1)?.weights, undefined)
    // People choose between Fastest and Most comfortable (#31): Balanced is the card after them.
    const options = () => document.querySelector('[role="radiogroup"][aria-label="Route options"]')!
    const cards = () =>
      [...options().querySelectorAll('[role="radio"]')].map(
        (r) => `${r.getAttribute('aria-label')!.split(',')[0]}${r.getAttribute('aria-checked') === 'true' ? ' *' : ''}`,
      )
    // Most comfortable, selected to start with, is the first card.
    assert.deepEqual(cards(), ['Most comfortable *', 'Fastest', 'Balanced'])
    await act(async () =>
      [...options().querySelectorAll<HTMLButtonElement>('button')]
        .find((e) => e.getAttribute('aria-label')?.startsWith('Balanced,'))!
        .click(),
    )
    assert.deepEqual(cards(), ['Most comfortable', 'Fastest', 'Balanced *'])
    await click('Walk')
    await waitRoutes()
    await click('Cycle')
    await waitRoutes()
    assert.deepEqual(cards(), ['Most comfortable *', 'Fastest', 'Balanced'], 'switching modes goes back to Most comfortable')
    await click('Preferences')
    assert.ok(document.querySelector('[role="radiogroup"][aria-label="Well-lit streets"]'))
    assert.equal(document.querySelector('h3')?.textContent === 'Departure time', false)
    assert.doesNotMatch(text(), /Your departure time is shared|does not model traffic/)
    const infrastructureGroup = () => document.querySelector('[role="radiogroup"][aria-label="Prefer cycling infrastructure"]')!
    assert.equal(document.querySelector('input[type="range"]'), null)
    assert.doesNotMatch(text(), /Willingness to take a longer route/)
    for (const label of [
      'Avoid heavy traffic',
      'Prefer cycling infrastructure',
      'Avoid high-speed roads',
      'Prefer residential streets',
      'Well-lit streets',
      'Open shops & cafés',
    ]) {
      const group = document.querySelector(`[role="radiogroup"][aria-label="${label}"]`)!
      assert.deepEqual(
        [...group.querySelectorAll('button')].map((b) => b.textContent),
        ['Off', 'A little', 'Some', 'A lot'],
      )
      assert.equal(group.querySelectorAll('[aria-checked="true"]').length, 1)
    }
    for (const [index, value] of [0, 25, 60, 100].entries()) {
      await act(async () => (infrastructureGroup().querySelectorAll('button')[index] as HTMLButtonElement).click())
      await waitRoutes()
      assert.equal(requests.at(-1)?.cycling_preferences?.infrastructure_preference, value)
      assert.equal(requests.at(-1)?.cycling_preferences?.route_directness, 50)
    }
    await act(async () => (infrastructureGroup().querySelectorAll('button')[1] as HTMLButtonElement).click())
    await click('Walk')
    assert.ok(document.querySelector('[role="radiogroup"][aria-label="Well-lit streets"]'))
    await click('Cycle')
    assert.equal(infrastructureGroup().querySelector('[aria-checked="true"]')?.textContent, 'A little')
    const lightGroup = () => document.querySelector('[role="radiogroup"][aria-label="Well-lit streets"]')!
    const businessGroup = () => document.querySelector('[role="radiogroup"][aria-label="Open shops & cafés"]')!
    await act(async () => (lightGroup().querySelectorAll('button')[3] as HTMLButtonElement).click())
    await act(async () => (businessGroup().querySelectorAll('button')[0] as HTMLButtonElement).click())
    await click('Leave now')
    await click('Leave at…')
    await click('Done')
    await waitRoutes()
    assert.equal(requests.at(-1)?.cycling_preferences?.lighting, 100)
    assert.equal(requests.at(-1)?.cycling_preferences?.businesses, 0)
    assert.doesNotMatch(text(), /Cycling comparison|Lowest estimated cycling time|See Details for traffic/)

    assert.equal(requests.at(-1)?.cycling_preferences?.infrastructure_preference, 25)
    const departure = requests.at(-1)?.departure_time
    assert.ok(departure)
    await click('Walk')
    await waitRoutes()
    assert.equal(mode(), 'Walk')
    await click('Preferences')
    assert.ok(document.querySelector('[role="radiogroup"][aria-label="Well-lit streets"]'))
    assert.equal(document.querySelector('[role="radiogroup"][aria-label="Prefer cycling infrastructure"]'), null)
    await click('Done')
    await click('Cycle')
    await waitRoutes()
    assert.equal(requests.at(-1)?.departure_time, departure)
    assert.equal(requests.at(-1)?.cycling_preferences?.infrastructure_preference, 25)
    await click('Details')
    assert.match(text(), /Cycling infrastructure|Protected lanes and cycling paths/)
    assert.match(text(), /During your ride|Businesses expected open nearby/)
    assert.doesNotMatch(text(), /Cycling comparison fastest/)
    assert.doesNotMatch(text(), /Near streetlights|Open businesses/)
  } finally {
    await render(null)
    api.postCyclingRoute = savedCycling
    dom.window.localStorage.removeItem('safepath.transportMode')
    dom.window.localStorage.removeItem('safepath.cyclingPreferences')
  }
})

test('late cycling responses cannot replace walking routes after a mode switch', async () => {
  const { api } = await server.ssrLoadModule('/src/api/client.ts')
  const previous = api.postCyclingRoute
  let finish: (() => void) | undefined
  const waitRoutes = async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 450)))
    await settle()
  }
  try {
    await phonePlanner()
    await planTrip()
    api.postCyclingRoute = (request: RouteRequest) =>
      new Promise((resolve) => {
        finish = () => resolve(cyclingResponse(request, cyclingFixture()))
      })
    await click('Cycle')
    await waitRoutes()
    assert.ok(finish)
    await click('Walk')
    await waitRoutes()
    await act(async () => finish!())
    assert.equal(mode(), 'Walk')
    assert.ok(document.querySelector('[role="radiogroup"][aria-label="Route options"]'), 'the walking routes stay')
    assert.doesNotMatch(text(), /Cycling comparison/)
  } finally {
    await render(null)
    api.postCyclingRoute = previous
    dom.window.localStorage.removeItem('safepath.transportMode')
  }
})

test('cycling cards and Details stay compact on phone and desktop without hiding material access notices', async () => {
  const { RouteList } = await server.ssrLoadModule('/src/components/directions/RouteList.tsx')
  const { RouteDetailsView } = await server.ssrLoadModule('/src/components/directions/RouteDetailsView.tsx')
  const { groupRoutes } = await server.ssrLoadModule('/src/lib/routeGroups.ts')
  const originalWidth = dom.window.innerWidth
  try {
    for (const width of [360, 1280]) {
      Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: width })
      const raw = cyclingFixture()
      raw.routes.forEach((r) => {
        r.connector_distance_m = 30
        r.warnings = [
          'Reachability-aware node snapping.',
          'Cycling times use 15 km/h riding estimates.',
          'Reported traffic observations are not hourly forecasts.',
          'OSM access assumptions apply.',
          'Posted vehicle speeds are incomplete.',
          'Unconfirmed municipal infrastructure direction.',
          'Lighting proximity does not guarantee illumination.',
          'locked: raw backend exception',
        ]
      })
      Object.assign(raw.routes[2], { snapped_origin: { distance_m: 80, fallback_used: true } })
      const groups = groupRoutes(
        cyclingResponse(
          { origin: { lat: 43.45, lng: -80.54 }, destination: { lat: 43.451, lng: -80.539 }, departure_time: null },
          raw,
        ).routes,
      )
      const selected = groups.find((g: { primary: string }) => g.primary === 'comfort')
      await render(
        React.createElement(RouteList, {
          groups,
          selected,
          onSelect() {},
          onDetails() {},
          updating: false,
        }),
      )
      assert.equal(document.querySelectorAll('[role="radio"]').length, 3, 'Balanced too, last')
      assert.match(text(), /Check the start of your cycling route/)
      assert.equal(text().match(/Check the start of your cycling route/g)?.length, 1)
      assert.doesNotMatch(
        text(),
        /Cycling comparison|30 m|80 m|unverified off-network|raw backend exception|15 km|OSM|node snapping/,
      )
      await render(
        React.createElement(RouteDetailsView, {
          group: selected,
          onBack() {},
          rated: false,
          onRate() {},
          onBusinessClick() {},
          selectedBusinessId: null,
          showHelpPlaces: false,
          helpNearM: 250,
          mapsAvailable: true,
        }),
      )
      assert.match(text(), /Comfort|Cycling infrastructure|During your ride|Businesses expected open nearby/)
      assert.match(text(), /Check the start of your cycling route/)
      assert.equal(text().match(/SafePath estimates comfort/g)?.length, 1)
      assert.doesNotMatch(
        text(),
        /15 km|off-network|node snapping|AADT|proxy|OSM|raw backend exception|guarantee illumination|Reported traffic data/,
      )
      assert.equal(document.querySelector('[aria-label="Cycling limitations"]'), null)
    }
  } finally {
    await render(null)
    Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: originalWidth })
  }
})

test('on a phone, "Your location" for a place gives way to another choice, and a failed one keeps the editor open', async () => {
  // Fixes answered by hand, so each can come late.
  const asked: { found: (pos: unknown) => void; failed: (err: unknown) => void }[] = []
  Object.defineProperty(dom.window.navigator, 'geolocation', {
    configurable: true,
    value: {
      getCurrentPosition: (found: (pos: unknown) => void, failed: (err: unknown) => void) => asked.push({ found, failed }),
    },
  })
  const fix = { coords: { latitude: 43.47, longitude: -80.54, accuracy: 10 } }
  const denied = { code: 1, PERMISSION_DENIED: 1 }
  const destination = () =>
    [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Destination: '))!
  const yourLocation = () =>
    [...searchScreen()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.startsWith('Your location'))!
  try {
    await phonePlanner()
    await planTrip()
    assert.equal(destination().getAttribute('aria-label'), 'Destination: Uptown Waterloo Public Square')

    // Another place chosen while your location is on its way: the late fix doesn't replace it.
    await act(async () => destination().click())
    await settle()
    await act(async () => yourLocation().click())
    await settle()
    assert.equal(asked.length, 1)
    await pickPlace('Wilfrid Laurier University')
    assert.ok(onRoutes())
    await act(async () => asked[0].found(fix))
    await settle()
    assert.equal(destination().getAttribute('aria-label'), 'Destination: Wilfrid Laurier University')
    assert.ok(onRoutes())

    // Location off: the search screen stays, saying why, and the destination is as it was.
    await act(async () => destination().click())
    await settle()
    await act(async () => yourLocation().click())
    await settle()
    await act(async () => asked[1].failed(denied))
    await settle()
    assert.ok(searchScreen(), 'still choosing')
    assert.match(text(), /Location is off for SafePath\. Turn it on in your settings, or search for a place\./)
    await click('Back')
    assert.equal(destination().getAttribute('aria-label'), 'Destination: Wilfrid Laurier University')

    // Found: it fills the destination, and the routes come back.
    await act(async () => destination().click())
    await settle()
    await act(async () => yourLocation().click())
    await settle()
    await act(async () => asked[2].found(fix))
    await settle()
    assert.ok(onRoutes())
    assert.equal(destination().getAttribute('aria-label'), 'Destination: Your location')
  } finally {
    await render(null)
    Reflect.deleteProperty(dom.window.navigator, 'geolocation')
  }
})

test('on a phone, Buddy Matching opens from the routes, under Preferences, with the trip’s places', async () => {
  const { buddyGateway } = await server.ssrLoadModule('/src/buddy/client.ts')
  const gateway = { ...buddyGateway }
  buddyGateway.profiles = async () => ({ profiles: [] })
  try {
    await phonePlanner()
    await planTrip()
    await click('Buddy Matching')
    const panel = document.querySelector('[role="dialog"][aria-label="Buddy Matching"]')!
    assert.ok(panel)
    assert.deepEqual(
      [...panel.querySelectorAll('input')].slice(0, 2).map((i) => i.value),
      ['UW Davis Centre', 'Uptown Waterloo Public Square'],
    )
    await click('Close Buddy Matching')
    assert.ok(onRoutes(), 'the trip is still there')
  } finally {
    Object.assign(buddyGateway, gateway)
    await render(null)
  }
})

test('on a phone, only the latest "Your location" for a place can fill it: an earlier one answering late is dropped', async () => {
  const asked: { found: (pos: unknown) => void }[] = []
  Object.defineProperty(dom.window.navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition: (found: (pos: unknown) => void) => asked.push({ found }) },
  })
  const at = (latitude: number, longitude: number) => ({ coords: { latitude, longitude, accuracy: 10 } })
  const destination = () =>
    [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Destination: '))!
  const yourLocation = () =>
    [...searchScreen()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.startsWith('Your location'))!
  const locateDestination = async () => {
    await act(async () => destination().click())
    await settle()
    await act(async () => yourLocation().click())
    await settle()
  }
  try {
    await phonePlanner()
    const { api } = await server.ssrLoadModule('/src/api/client.ts')
    const sent: RouteRequest[] = []
    const route = api.postRoute
    api.postRoute = async (request: RouteRequest, ...rest: unknown[]) => {
      sent.push(request)
      return route(request, ...rest)
    }
    await planTrip()
    // Your location, then another destination before it comes, then Your location again.
    await locateDestination()
    await pickPlace('Wilfrid Laurier University')
    await locateDestination()
    assert.equal(asked.length, 2)

    // The first answers late: dropped, and the editor stays open for the second.
    await act(async () => asked[0].found(at(43.41, -80.41)))
    await settle()
    assert.ok(searchScreen(), 'still waiting for the latest one')
    assert.equal(destination(), undefined)

    // The second fills the destination.
    await act(async () => asked[1].found(at(43.47, -80.54)))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 450)))
    await settle()
    assert.ok(onRoutes())
    assert.equal(destination().getAttribute('aria-label'), 'Destination: Your location')
    assert.deepEqual(sent.at(-1)!.destination, { lat: 43.47, lng: -80.54 })
    assert.ok(!sent.some((r) => r.destination.lat === 43.41), 'the earlier fix was never routed to')
    api.postRoute = route
  } finally {
    await render(null)
    Reflect.deleteProperty(dom.window.navigator, 'geolocation')
  }
})

test('on a phone, a swiped route card is the selected route as it eases into place, not only once it has stopped', async () => {
  try {
    await phonePlanner()
    // An evening, when the mock's three routes all differ, whatever the time now (by day or late at night some are the same).
    const { api } = await server.ssrLoadModule('/src/api/client.ts')
    const { mockRoute } = await server.ssrLoadModule('/src/mocks/routes.ts')
    api.postRoute = async (request: RouteRequest) => mockRoute({ ...request, departure_time: '2026-11-24T19:30:00-05:00' })
    await planTrip()
    const options = document.querySelector('[role="radiogroup"][aria-label="Route options"]')!
    const list = options.firstElementChild as HTMLElement
    // jsdom has no layout: cards 300px wide and 12px apart after 16px of padding, in a list 390px wide. The last card,
    // Balanced, comes to rest at the end of the list (566).
    for (const [i, card] of [...list.children].entries())
      Object.defineProperty(card, 'offsetLeft', { configurable: true, value: 16 + i * 312 })
    Object.defineProperty(list, 'clientWidth', { configurable: true, value: 390 })
    Object.defineProperty(list, 'scrollWidth', { configurable: true, value: 956 })
    let left = 0
    Object.defineProperty(list, 'scrollLeft', {
      configurable: true,
      get: () => left,
      set: (x: number) => {
        left = x
      },
    })
    const scrollThrough = async (...xs: number[]) => {
      for (const x of xs) {
        left = x
        await act(async () => list.dispatchEvent(new dom.window.Event('scroll')))
      }
    }
    const selected = () => options.querySelector('[role="radio"][aria-checked="true"]')!.getAttribute('aria-label')!.split(',')[0]
    assert.equal(selected(), 'Most comfortable')
    // A fling past Fastest on its way to Balanced doesn't stop to choose it.
    await scrollThrough(120, 240, 305, 330, 450, 540)
    assert.equal(selected(), 'Most comfortable')
    // Balanced easing its last pixels in is chosen there and then, before the swipe has stopped.
    await scrollThrough(556, 560, 563)
    assert.equal(selected(), 'Balanced')
    // And back to Fastest, slowing as it comes.
    await scrollThrough(450, 340, 320, 316)
    assert.equal(selected(), 'Fastest')
    // A drag held between two cards: the nearer is chosen once the scrolling stops.
    await scrollThrough(120)
    assert.equal(selected(), 'Fastest')
    await act(async () => new Promise((resolve) => setTimeout(resolve, 150)))
    assert.equal(selected(), 'Most comfortable')
  } finally {
    await render(null)
  }
})

test('on a phone, cycling keeps clear of places to avoid too, and a trip that can’t offers Fastest and says why', async () => {
  const { api } = await server.ssrLoadModule('/src/api/client.ts')
  const savedCycling = api.postCyclingRoute
  const requests: RouteRequest[] = []
  const avoided = { lat: 43.4516, lng: -80.4925 }
  const reason = 'No cycling route can keep 200 m from all your avoided places.'
  const waitRoutes = async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 450)))
    await settle()
  }
  const cards = () =>
    [...document.querySelectorAll('[role="radiogroup"][aria-label="Route options"] [role="radio"]')].map(
      (r) => r.getAttribute('aria-label')!.split(',')[0],
    )
  try {
    dom.window.localStorage.setItem('safepath.transportMode', 'cycling')
    dom.window.localStorage.setItem(
      'safepath.avoidPlaces',
      JSON.stringify([{ id: 'office', label: 'Old office', labelSource: 'user', position: avoided }]),
    )
    await phonePlanner()
    api.postCyclingRoute = async (req: RouteRequest) => {
      requests.push(req)
      const raw = cyclingFixture()
      if (req.avoid_places?.length) {
        raw.routes = raw.routes.filter((r) => r.kind === 'fastest')
        raw.unavailable_routes = (['balanced', 'comfort'] as const).map((kind) => ({ kind, reason }))
        raw.avoidance = { radius_m: 200, clearance_m: 201, places: req.avoid_places }
      }
      return cyclingResponse(req, raw)
    }
    // The menu has the list while cycling, as while walking.
    await click('Menu')
    await click('Places to avoid')
    assert.match(document.querySelector('[aria-label="Avoided places"]')!.textContent!, /Old office/)
    await click('Done')

    await planTrip()
    assert.equal(mode(), 'Cycle')
    assert.deepEqual(requests.at(-1)?.avoid_places, [avoided])
    assert.deepEqual(cards(), ['Fastest'])
    assert.match(text(), new RegExp(`Only the fastest route is available\\. ${reason}`))

    // Preferences shows the list is in use, and it can be changed from there.
    await click('Preferences (customised)')
    await click('Places to avoid (1)')
    await click('Remove Old office from places to avoid')
    await click('Done')
    await waitRoutes()
    assert.deepEqual(requests.at(-1)?.avoid_places, [])
    assert.deepEqual(cards(), ['Most comfortable', 'Fastest', 'Balanced'])
    assert.doesNotMatch(text(), /Only the fastest route is available/)
    assert.ok(named('Preferences'), 'no longer customised')
  } finally {
    await render(null)
    api.postCyclingRoute = savedCycling
    dom.window.localStorage.removeItem('safepath.avoidPlaces')
    dom.window.localStorage.removeItem('safepath.transportMode')
  }
})
