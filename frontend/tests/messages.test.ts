import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createServer } from 'vite'

// The real API client, not mock data, talking to an address that can't be reached (process env wins over .env files).
const API = 'https://api.example.test'
process.env.VITE_USE_MOCK = 'false'
process.env.VITE_API_URL = API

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

/** Words that mean something only to whoever runs SafePath. */
const DEVELOPER_WORDS = /backend|server|VITE_|console|localhost|https?:\/\//i

test('messages people see stay plain, and the details go to the console', async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
  const warnings: string[] = []
  const restore = stubGlobals({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async () => Promise.reject(new TypeError('Failed to fetch')),
    console: {
      ...console,
      warn: (...args: unknown[]) => warnings.push(args.map(String).join(' ')),
      // The error boundary reports what broke the map; that's expected here.
      error() {},
    },
  })
  const server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/messages',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    ssr: { noExternal: ['@vis.gl/react-google-maps'] },
    plugins: [
      {
        name: 'messages-test-maps',
        enforce: 'pre',
        resolveId(id) {
          if (id === '@vis.gl/react-google-maps') return '\0messages-maps'
          if (id === './DeckOverlay') return '\0messages-deck'
        },
        load(id) {
          // A map that breaks as it draws, like one without WebGL.
          if (id === '\0messages-maps')
            return `export const useMapsLibrary = () => null; export const useMap = () => null; export const ColorScheme = {};
            export const AdvancedMarker = () => null; export const Map = () => { throw new Error('WebGL unavailable') };`
          if (id === '\0messages-deck') return 'export const DeckOverlay = () => null;'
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
  const text = () => dom.window.document.body.textContent ?? ''
  const button = (name: string) =>
    [...dom.window.document.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
    )!
  try {
    await t.test('SafePath can’t be reached', async () => {
      const { api } = await server.ssrLoadModule('/src/api/client.ts')
      await assert.rejects(api.getConfig(), (err: Error & { status?: number }) => {
        assert.equal(err.status, 0)
        assert.equal(err.message, "Can't reach SafePath right now. Check your connection and try again.")
        return true
      })
      assert.ok(
        warnings.some((w) => w.includes(`${API}/config`)),
        'the address is in the console',
      )
    })

    await t.test('Buddy Matching can’t be reached', async () => {
      warnings.length = 0
      const { buddyGateway } = await server.ssrLoadModule('/src/buddy/client.ts')
      await assert.rejects(buddyGateway.profiles(), {
        message: "Can't reach Buddy Matching right now. Check your connection and try again.",
      })
      assert.ok(warnings.some((w) => w.includes(API) && /routing data/.test(w)))

      const { BuddyPanel } = await server.ssrLoadModule('/src/components/buddy/BuddyPanel.tsx')
      await render(
        React.createElement(BuddyPanel, {
          origin: null,
          destination: null,
          departure: null,
          weights: null,
          biasCenter: { lat: 43.4643, lng: -80.5204 },
          avoidPlaces: [],
          bounds: null,
          onClose() {},
          gateway: {
            profiles: async () => Promise.reject(new Error('503')),
            search: async () => Promise.reject(new Error('503')),
            action: async () => Promise.reject(new Error('503')),
          },
        }),
      )
      await act(async () => {})
      const alert = dom.window.document.querySelector('[role="alert"]')
      assert.equal(alert?.textContent, "Buddy Matching isn't available right now. Please try again.")
    })
    await reset()

    await t.test('the map breaks', async () => {
      warnings.length = 0
      const { MapView } = await server.ssrLoadModule('/src/components/map/MapView.tsx')
      await render(React.createElement(MapView, { center: { lat: 43.4643, lng: -80.5204 }, layers: [], colorScheme: 'light' }))
      assert.match(text(), /The map couldn't load\./)
      assert.ok(button('Try again'))
      assert.doesNotMatch(text(), DEVELOPER_WORDS)
      assert.ok(warnings.some((w) => w.includes('VITE_GOOGLE_MAPS_API_KEY')))
    })
    await reset()

    await t.test('a sign-in that didn’t finish shows under the Google button', async () => {
      const { AccountMenu } = await server.ssrLoadModule('/src/components/menu/AccountMenu.tsx')
      const account = (error: string | null) => ({
        available: true,
        ready: true,
        user: null,
        error,
        signIn() {},
        signOut() {},
        async deleteAccount() {},
      })
      const menu = (error: string | null) =>
        render(React.createElement(AccountMenu, { account: account(error), syncStatus: 'off', onDelete() {}, onBuddy() {} }))

      await menu('Sign-in was cancelled.')
      await act(async () => button('Sign in').click())
      const google = button('Sign in with Google')
      const shown = dom.window.document.querySelector('[role="alert"]')
      assert.equal(shown?.textContent, 'Sign-in was cancelled.')
      assert.equal(google.nextElementSibling, shown, 'right under the button')
      assert.equal(google.getAttribute('aria-describedby'), shown?.id)
      assert.equal(google.textContent?.trim(), 'Sign in with Google')
      assert.equal(google.getAttribute('title'), null)
      await reset()

      await menu(null)
      await act(async () => button('Sign in').click())
      assert.equal(dom.window.document.querySelector('[role="alert"]'), null)
      assert.equal(button('Sign in with Google').getAttribute('aria-describedby'), null)
    })
  } finally {
    await act(async () => root.unmount())
    await server.close()
    dom.window.close()
    restore()
  }
})
