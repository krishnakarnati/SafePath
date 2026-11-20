import assert from 'node:assert/strict'
import { test } from 'node:test'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'
import type { BuddyGateway, BuddySession, BuddyTrip, SharedWalk } from '../src/buddy/client.ts'
import type { PlaceValue } from '../src/lib/places.ts'

test('buddy menu and consent/session interactions', async (t) => {
  const dom = new JSDOM('<html><body><div id="root"></div><button id="outside">Outside</button></body></html>', {
    url: 'http://localhost',
  })
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Event: dom.window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
  const server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/buddy',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    ssr: { noExternal: ['@vis.gl/react-google-maps'] },
    plugins: [
      {
        name: 'buddy-test-map-library',
        enforce: 'pre',
        resolveId(id) {
          if (id === '@vis.gl/react-google-maps') return '\0buddy-maps'
        },
        load(id) {
          if (id === '\0buddy-maps') return 'export const useMapsLibrary = () => globalThis.__buddyPlaces;'
        },
      },
    ],
  })
  const { createRoot } = await import('react-dom/client')
  let root = createRoot(document.getElementById('root')!)
  const flush = async () => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
  const button = (text: string) => {
    const found = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === text || b.getAttribute('aria-label') === text,
    )
    assert.ok(found, `Missing button ${text}`)
    return found
  }
  const click = async (text: string) => {
    await act(async () => button(text).click())
    await flush()
  }
  const location = (label: string) =>
    document.getElementById(
      [...document.querySelectorAll('label')].find((el) => el.textContent === label)!.htmlFor,
    ) as HTMLInputElement
  const type = async (field: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, value)
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
  }
  const reset = async () => {
    await act(async () => root.unmount())
    root = createRoot(document.getElementById('root')!)
  }
  try {
    const { AccountMenu } = await server.ssrLoadModule('/src/components/menu/AccountMenu.tsx')
    const { BuddyPanel } = await server.ssrLoadModule('/src/components/buddy/BuddyPanel.tsx')
    await t.test('available without auth; menu toggles and closes before opening panel', async () => {
      let opens = 0
      const account = {
        available: false,
        ready: true,
        user: null,
        error: null,
        signIn() {},
        signOut() {},
        async deleteAccount() {},
      }
      await act(async () =>
        root.render(
          React.createElement(AccountMenu, {
            account,
            syncStatus: 'off',
            onDelete() {},
            onBuddy() {
              opens++
            },
          }),
        ),
      )
      assert.equal(document.querySelector('[role="dialog"]'), null)
      await click('Sign in')
      assert.equal(button('Sign in with Google').disabled, true)
      await click('Sign in')
      assert.equal(document.querySelector('[role="dialog"]'), null)
      await click('Sign in')
      await act(async () =>
        document.getElementById('outside')!.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true })),
      )
      assert.equal(document.querySelector('[role="dialog"]'), null)
      await click('Sign in')
      await click('Buddy Matching')
      assert.equal(opens, 1)
      assert.equal(document.querySelector('[role="dialog"]'), null)
      await reset()
      let signIns = 0
      await act(async () =>
        root.render(
          React.createElement(AccountMenu, {
            account: {
              ...account,
              available: true,
              signIn() {
                signIns++
              },
            },
            syncStatus: 'off',
            onDelete() {},
            onBuddy() {},
          }),
        ),
      )
      await click('Sign in')
      await click('Sign in with Google')
      assert.equal(signIns, 1)
      await reset()
    })

    const shared: SharedWalk = {
      meeting: { name: 'Public campus square', lat: 43.47, lng: -80.54 },
      departure_time: '2026-11-13T18:00:00-05:00',
      geometry: [
        [-80.54, 43.47],
        [-80.52, 43.46],
      ],
      approach: [],
      finish: [],
      shared_distance_m: 1400,
      shared_walk_percent: 70,
      detour_s: 120,
      wait_s: 60,
    }
    const profiles = ['Maya Chen', 'Owen Patel'].map((name, i) => ({
      id: String(i),
      name,
      description: 'Biology student',
      start_area: 'Campus area',
      destination_area: 'Uptown area',
      departure_offset_min: i * 5,
      preferences: i ? { lighting: 0, businesses: 3, police: 3, bars: 3 } : { lighting: 3, businesses: 2, police: 0, bars: 1 },
      status: i ? 'available' : 'incoming',
      metrics: { score: 80, shared_distance_m: 1400, shared_walk_percent: 70, detour_s: 120, wait_s: 60 },
    }))
    let state: BuddySession
    const actions: string[] = []
    let resolveSearch: ((s: BuddySession) => void) | null = null
    let defer = false
    const searches: BuddyTrip[] = []
    const fresh = () => ({ token: 'test-capability', profiles: structuredClone(profiles), shared: null })
    const gateway: BuddyGateway = {
      async profiles() {
        return { profiles: profiles.map(({ metrics: _metrics, status: _status, ...p }) => p) }
      },
      async search(trip) {
        searches.push(trip)
        state = fresh()
        if (defer)
          return new Promise<BuddySession>((resolve) => {
            resolveSearch = resolve
          })
        return structuredClone(state)
      },
      async action(_token, id, action) {
        actions.push(action)
        const p = state.profiles.find((p) => p.id === id)!
        p.status = (
          {
            send: 'pending',
            accept: 'matched',
            simulate_accept: 'matched',
            simulate_decline: 'declined',
            decline: 'declined',
            cancel: 'cancelled',
            end: 'ended',
          } as Record<string, string>
        )[action]
        state.shared = p.status === 'matched' ? shared : null
        return structuredClone(state)
      },
    }
    const props = {
      origin: { position: { lat: 43.4728, lng: -80.5421 }, label: 'UW Davis Centre', source: 'preset' } as PlaceValue,
      destination: { position: { lat: 43.4643, lng: -80.5204 }, label: 'Uptown Waterloo', source: 'preset' } as PlaceValue,
      departure: null,
      weights: { lighting: 2, businesses: 1, police: 0, bars: 1 },
      biasCenter: { lat: 43.451, lng: -80.4925 },
      avoidPlaces: [],
      bounds: null,
      onClose() {},
      gateway,
    }
    await t.test('preference badges use individual preferences regardless of rank and update with user settings', async () => {
      const badgeGateway = {
        ...gateway,
        async profiles() {
          return {
            profiles: [
              ...profiles,
              { ...profiles[0], id: 'third', name: 'Sofia Martinez', preferences: { ...props.weights, bars: 3 } },
              { ...profiles[0], id: 'fourth', name: 'Noah Brooks', preferences: props.weights },
            ],
          }
        },
      }
      const mount = async (weights: typeof props.weights | null) => {
        await act(async () =>
          root.render(
            React.createElement(BuddyPanel, { ...props, origin: null, destination: null, weights, gateway: badgeGateway }),
          ),
        )
        await flush()
      }
      const card = (name: string) =>
        [...document.querySelectorAll('article')].find((el) => el.querySelector('h3')?.textContent === name)!
      await mount(props.weights)
      const badge = card('Maya Chen').querySelector('h3')!.parentElement!
      assert.match(badge.textContent!, /Maya ChenSimilar preferences/)
      assert.doesNotMatch(card('Owen Patel').textContent!, /Similar preferences/)
      assert.doesNotMatch(card('Sofia Martinez').textContent!, /Similar preferences/)
      assert.match(card('Noah Brooks').textContent!, /Similar preferences/)
      assert.doesNotMatch(document.body.textContent!, /lighting|businesses|police|bars|\d\/3/)
      await mount({ lighting: 0, businesses: 3, police: 3, bars: 3 })
      assert.doesNotMatch(card('Maya Chen').textContent!, /Similar preferences/)
      assert.match(card('Owen Patel').textContent!, /Similar preferences/)
      assert.doesNotMatch(card('Sofia Martinez').textContent!, /Similar preferences/)
      assert.doesNotMatch(card('Noah Brooks').textContent!, /Similar preferences/)
      await mount(null)
      assert.doesNotMatch(document.body.textContent!, /Similar preferences/)
      assert.equal(button('Find walking buddies').disabled, true)
      await reset()
    })
    await t.test('missing main locations stay empty, with exactly two location boxes and no dropdowns or demo copy', async () => {
      const before = searches.length
      for (const endpoints of [
        { origin: null, destination: null },
        { origin: props.origin, destination: null },
        { origin: null, destination: props.destination },
      ]) {
        await act(async () => root.render(React.createElement(BuddyPanel, { ...props, ...endpoints })))
        await flush()
        assert.equal(document.querySelectorAll('input[role="combobox"]').length, 2)
        assert.equal(document.querySelectorAll('select').length, 0)
        assert.equal(location('Origin').value, endpoints.origin?.label ?? '')
        assert.equal(location('Destination').value, endpoints.destination?.label ?? '')
        assert.doesNotMatch(document.body.textContent!, /demo|fictional|simulat|Scores combine|Exact peer|excluded places/i)
        assert.equal(document.querySelector('[role="alert"]'), null)
        assert.equal(searches.length, before)
        await reset()
      }
    })
    await t.test(
      'inherits main coordinates and independently selects real autocomplete details on desktop and mobile',
      async () => {
        const chosen = { lat: 43.4738, lng: -80.5275 }
        Object.assign(globalThis, {
          __buddyPlaces: {
            AutocompleteSessionToken: class {},
            AutocompleteSuggestion: {
              async fetchAutocompleteSuggestions(request: { origin: { lat: number; lng: number } }) {
                assert.deepEqual(request.origin, props.biasCenter)
                return {
                  suggestions: [
                    {
                      placePrediction: {
                        placeId: 'laurier',
                        mainText: { text: 'Laurier' },
                        secondaryText: { text: 'Waterloo' },
                        text: { text: 'Laurier' },
                        toPlace: () => ({
                          location: { toJSON: () => chosen },
                          displayName: 'Wilfrid Laurier University',
                          async fetchFields() {},
                        }),
                      },
                    },
                  ],
                }
              },
            },
          },
        })
        dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
          return { top: 600, bottom: 644, left: 20, right: 320, width: 300, height: 44, x: 20, y: 600, toJSON() {} }
        }
        Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 800 })
        for (const width of [1280, 390]) {
          Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: width })
          await act(async () => root.render(React.createElement(BuddyPanel, props)))
          await flush()
          assert.equal(location('Origin').value, props.origin.label)
          assert.equal(location('Destination').value, props.destination.label)
          assert.deepEqual(searches.at(-1)!.origin, props.origin.position)
          assert.deepEqual(searches.at(-1)!.destination, props.destination.position)
          for (const label of ['Origin', 'Destination']) {
            const field = location(label)
            await act(async () => field.focus())
            await type(field, 'Laurier')
            await act(async () => {
              await new Promise((resolve) => setTimeout(resolve, 300))
            })
            await flush()
            const list = document.querySelector('[role="listbox"]') as HTMLElement
            assert.ok(list)
            assert.equal(list.parentElement, document.body, 'suggestions escape the scrolling Buddy panel')
            assert.equal(list.style.top, '')
            assert.equal(list.style.bottom, '204px')
            assert.ok(list.classList.contains('fixed') && list.classList.contains('z-50'))
            assert.ok(Number.parseFloat(list.style.width) <= width - 16)
            await act(async () =>
              list.querySelector('[role="option"]')!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })),
            )
            assert.equal(field.value, 'Wilfrid Laurier University')
            await click('Find walking buddies')
            assert.deepEqual(searches.at(-1)![label === 'Origin' ? 'origin' : 'destination'], chosen)
          }
          assert.equal(props.origin.label, 'UW Davis Centre')
          assert.deepEqual(props.origin.position, { lat: 43.4728, lng: -80.5421 })
          assert.equal(props.destination.label, 'Uptown Waterloo')
          const before = searches.length
          await type(location('Destination'), '')
          await click('Find walking buddies')
          assert.equal(searches.length, before, 'clearing must remove the selected coordinates')
          assert.match(document.querySelector('[role="alert"]')!.textContent!, /Choose a start/)
          await reset()
        }
        Object.assign(globalThis, { __buddyPlaces: null })
      },
    )
    await t.test('profiles show the shared walking percentage without a map button; ending clears the match', async () => {
      defer = true
      await act(async () => root.render(React.createElement(BuddyPanel, props)))
      await flush()
      assert.match(document.body.textContent!, /Maya Chen/)
      assert.match(document.body.textContent!, /Calculating compatibility/)
      assert.doesNotMatch(document.body.textContent!, /Public campus square/)
      await act(async () => resolveSearch!(fresh()))
      defer = false
      await click('Accept')
      assert.match(document.body.textContent!, /Match confirmed/)
      assert.match(document.body.textContent!, /Public campus square/)
      assert.match(document.body.textContent!, /70% of your walk shared \(1.4 km\)/)
      assert.doesNotMatch(document.body.textContent!, /View shared route|Green:|Blue:|Show buddy details/)
      await click('End session')
      assert.doesNotMatch(document.body.textContent!, /Public campus square/)
      await reset()
    })
    await t.test('outgoing simulated responses, cancellation and declines are interactive', async () => {
      await act(async () => root.render(React.createElement(BuddyPanel, props)))
      await flush()
      await click('Decline')
      await click('Send request')
      assert.doesNotMatch(document.body.textContent!, /Public campus square/)
      await click('Decline request')
      assert.match(document.body.textContent!, /Request declined/)
      await click('Find walking buddies')
      await click('Send request')
      await click('Cancel request')
      assert.match(document.body.textContent!, /Request cancelled/)
      await click('Find walking buddies')
      await click('Send request')
      await click('Accept request')
      assert.match(document.body.textContent!, /Match confirmed/)
      await click('Cancel match')
      assert.doesNotMatch(document.body.textContent!, /Match confirmed/)
      assert.ok(actions.includes('simulate_accept') && actions.includes('simulate_decline'))
      await reset()
    })
    await t.test('editing a trip drops the old session and ignores stale route responses', async () => {
      defer = true
      await act(async () => root.render(React.createElement(BuddyPanel, props)))
      await flush()
      await type(location('Destination'), '')
      await act(async () => resolveSearch!({ ...fresh(), shared }))
      assert.doesNotMatch(document.body.textContent!, /Public campus square/)
      assert.equal(
        [...document.querySelectorAll('button')].some((b) => b.textContent === 'Accept'),
        false,
      )
      await reset()
    })
  } finally {
    await act(async () => root.unmount())
    await server.close()
    dom.window.close()
  }
})
