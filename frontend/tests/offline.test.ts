import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { createServer } from 'vite'
import { persistInstalledStorage } from '../src/lib/storage.ts'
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

const OFFLINE = "You're offline. Routes and search need a connection."

test('the planner says when the connection is gone, and loads its settings again once it is back', async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
  let online = true
  let desktop = true
  Object.defineProperty(dom.window.navigator, 'onLine', { configurable: true, get: () => online })
  dom.window.matchMedia = ((query: string) => ({
    matches: query === '(min-width: 768px)' && desktop,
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
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/offline',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    ssr: { noExternal: ['@vis.gl/react-google-maps'] },
    plugins: [
      {
        name: 'offline-test-maps',
        enforce: 'pre',
        resolveId(id) {
          if (id === '@vis.gl/react-google-maps') return '\0offline-maps'
          if (id === './map/MapView') return '\0offline-map-view'
        },
        load(id) {
          if (id === '\0offline-maps')
            return `export const useMapsLibrary = () => null; export const useMap = () => null;
            export const ColorScheme = {}; export const Map = () => null; export const AdvancedMarker = () => null;`
          if (id === '\0offline-map-view')
            return `import React from 'react'; export const MapView = (p) => React.createElement('div', null, p.children);`
        },
      },
    ],
  })
  const { createRoot } = await import('react-dom/client')
  let root: Root | undefined
  const flush = () =>
    act(async () => {
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 2))
    })
  const connection = async (now: boolean) => {
    online = now
    await act(async () => dom.window.dispatchEvent(new dom.window.Event(now ? 'online' : 'offline')))
    await flush()
  }
  const banner = () =>
    [...dom.window.document.querySelectorAll('[role="status"]')].find((el) => el.textContent?.trim() === OFFLINE)
  const text = () => dom.window.document.body.textContent ?? ''
  try {
    const { api } = await server.ssrLoadModule('/src/api/client.ts')
    const { MapsAvailableContext } = await server.ssrLoadModule('/src/lib/mapsAvailable.ts')
    const { PlannerPage } = await server.ssrLoadModule('/src/components/PlannerPage.tsx')
    let configFails = true
    let configCalls = 0
    api.getConfig = async () => {
      configCalls++
      if (configFails) throw new Error("Can't reach SafePath right now. Check your connection and try again.")
      return mockConfig
    }
    const mount = async () => {
      root = createRoot(dom.window.document.getElementById('root')!)
      await act(async () =>
        root!.render(
          React.createElement(
            MapsAvailableContext.Provider,
            { value: true },
            React.createElement(PlannerPage, { theme: { preference: 'light', resolved: 'light', set() {}, cycle() {} } }),
          ),
        ),
      )
      await flush()
    }

    await t.test('on a computer', async () => {
      await mount()
      assert.match(text(), /Couldn't load SafePath settings\./)
      assert.equal(banner(), undefined)
      await connection(false)
      assert.ok(banner(), 'the offline notice shows')
      assert.equal(configCalls, 1, 'nothing is retried while offline')
      configFails = false
      await connection(true)
      assert.equal(banner(), undefined, 'the notice goes once the connection is back')
      assert.equal(configCalls, 2, 'the settings that failed are loaded again')
      assert.doesNotMatch(text(), /Couldn't load SafePath settings/)
      await connection(true)
      assert.equal(configCalls, 2, 'settings that loaded are not asked for again')
      await act(async () => root!.unmount())
    })

    await t.test('on a phone', async () => {
      desktop = false
      configFails = true
      online = false
      await mount()
      assert.ok(banner(), 'the notice shows when SafePath opens offline')
      assert.match(text(), /Couldn't load SafePath settings\./)
      configFails = false
      await connection(true)
      assert.equal(banner(), undefined)
      assert.doesNotMatch(text(), /Couldn't load SafePath settings/)
      await act(async () => root!.unmount())
    })

    await t.test('a spoken request says straight away that it needs a connection', async () => {
      online = false
      let microphones = 0
      Object.defineProperty(dom.window.navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => {
            microphones++
            throw new DOMException('Permission denied', 'NotAllowedError')
          },
        },
      })
      try {
        const { AskDialog } = await server.ssrLoadModule('/src/components/ask/AskDialog.tsx')
        root = createRoot(dom.window.document.getElementById('root')!)
        await act(async () =>
          root!.render(
            React.createElement(AskDialog, {
              open: true,
              onClose() {},
              maxSeconds: 15,
              home: null,
              onHome() {},
              center: mockConfig.center,
              bounds: null,
              onApply: () => assert.fail('nothing was said'),
            }),
          ),
        )
        await flush()
        assert.match(text(), /You’re offline\. Spoken requests need a connection\./)
        assert.equal(microphones, 0, 'nobody is asked to speak first')
        await act(async () => root!.unmount())
      } finally {
        Reflect.deleteProperty(dom.window.navigator, 'mediaDevices')
        online = true
      }
    })
  } finally {
    await server.close()
    dom.window.close()
    restore()
  }
})

test('an installed app asks once at startup for its storage to be kept', async () => {
  for (const [standalone, asks] of [
    [true, 1],
    [false, 0],
  ] as const) {
    let persists = 0
    const restore = stubGlobals({
      window: { matchMedia: (query: string) => ({ matches: query === '(display-mode: standalone)' && standalone }) },
      navigator: {
        storage: {
          persist: async () => {
            persists++
            return true
          },
        },
      },
    })
    try {
      persistInstalledStorage()
      assert.equal(persists, asks, standalone ? 'installed app' : 'browser tab')
    } finally {
      restore()
    }
  }
  // A refusal, or no storage API at all, changes nothing.
  for (const navigator of [{ storage: { persist: async () => Promise.reject(new Error('refused')) } }, {}]) {
    const restore = stubGlobals({ window: { matchMedia: () => ({ matches: true }) }, navigator })
    try {
      assert.doesNotThrow(() => persistInstalledStorage())
      await new Promise((resolve) => setTimeout(resolve, 0))
    } finally {
      restore()
    }
  }
})
