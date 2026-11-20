import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { createServer } from 'vite'
import type { RouteRequest, StudyResponseRequest } from '../src/api/types.ts'
import { mockConfig, mockStudyTrips } from '../src/mocks/data.ts'
import { mockRoute } from '../src/mocks/routes.ts'

const KEY = 'safepath.studyProgress'
const HOUR = 60 * 60 * 1000

test('study progress outlasts a reload for a few hours, and ends with the session', async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/#/study' })
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
  dom.window.matchMedia = ((query: string) => ({
    matches: query === '(min-width: 768px)',
    addEventListener() {},
    removeEventListener() {},
  })) as typeof dom.window.matchMedia
  const server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/study',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    ssr: { noExternal: ['@vis.gl/react-google-maps'] },
    plugins: [
      {
        name: 'study-test-maps',
        enforce: 'pre',
        resolveId(id) {
          if (id === '@vis.gl/react-google-maps') return '\0study-maps'
          if (id.endsWith('/map/MapView')) return '\0study-map-view'
        },
        load(id) {
          if (id === '\0study-maps') return 'export const useMap = () => null; export const useMapsLibrary = () => null;'
          if (id === '\0study-map-view') return 'export const MapView = () => null;'
        },
      },
    ],
  })
  const { createRoot } = await import('react-dom/client')
  let root: Root
  const flush = () =>
    act(async () => {
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 2))
    })
  const storage = dom.window.localStorage
  const stored = () => JSON.parse(storage.getItem(KEY) ?? 'null')
  const text = () => document.body.textContent ?? ''
  const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!
  const type = async (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value)
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
  }
  const answer = async (reason: string) => {
    await act(async () => document.querySelector<HTMLInputElement>('input[name="choice"][value="A"]')!.click())
    await type(document.querySelector('textarea')!, reason)
    await act(async () => button(button('Finish') ? 'Finish' : 'Next trip').click())
    await flush()
  }

  try {
    const { api } = await server.ssrLoadModule('/src/api/client.ts')
    const answers: StudyResponseRequest[] = []
    api.getConfig = async () => mockConfig
    api.getStudyTrips = async () => ({ trips: structuredClone(mockStudyTrips.slice(0, 2)) })
    api.postRoute = async (req: RouteRequest) => mockRoute(req)
    api.postStudyResponse = async (body: StudyResponseRequest) => {
      answers.push(body)
      return { ok: true, id: String(answers.length) }
    }
    const { StudyPage } = await server.ssrLoadModule('/src/study/StudyPage.tsx')
    const theme = { preference: 'light', resolved: 'light', set() {}, cycle() {} }
    const mount = async () => {
      root = createRoot(document.getElementById('root')!)
      await act(async () => root.render(React.createElement(StudyPage, { theme })))
      await flush()
    }
    const leave = () => act(async () => root.unmount())

    await t.test('starting and answering keeps the participant ID and trip number, and nothing else', async () => {
      await mount()
      assert.equal(stored(), null)
      await type(document.querySelector('input')!, 'P07')
      assert.equal(stored(), null, 'nothing is kept before the study starts')
      await act(async () => button('Start').click())
      await flush()
      assert.match(text(), /Trip 1 of 2/)
      const before = Date.now()
      await answer('Brighter streets near 43.47')
      assert.equal(answers.length, 1)
      assert.match(text(), /Trip 2 of 2/)
      assert.deepEqual({ ...stored(), savedAt: 0 }, { participant: 'P07', started: true, index: 1, savedAt: 0 })
      assert.ok(stored().savedAt >= before && stored().savedAt <= Date.now())
      assert.doesNotMatch(storage.getItem(KEY)!, /Brighter|43\.4|-80\.|comfort|fastest/, 'no answers or places')
    })

    await t.test('after a reload, the same participant picks up at the same trip once someone says it’s them', async () => {
      const saved = storage.getItem(KEY)!
      await leave()
      assert.equal(stored(), null, 'going back to the route planner ends the session')
      // A reload runs no cleanup, so what was saved is still there when SafePath opens again.
      storage.setItem(KEY, saved)
      await mount()
      assert.match(text(), /Who is taking part\?/)
      assert.doesNotMatch(text(), /Trip 2 of 2/, 'nothing is answered under P07 until someone chooses')
      assert.equal(storage.getItem(KEY), saved, 'and the progress stays as it was')
      await act(async () => button('Continue as P07, trip 2').click())
      await flush()
      assert.match(text(), /Trip 2 of 2/)
      assert.match(text(), /Participant P07/)
    })

    await t.test('finishing the last trip clears it', async () => {
      await answer('Shorter')
      assert.match(text(), /Thank you!/)
      assert.equal(answers.at(-1)?.participant_id, 'P07')
      assert.equal(stored(), null)
      await leave()
    })

    await t.test('in development, React’s extra mount doesn’t lose progress nobody has chosen about yet', async () => {
      const saved = JSON.stringify({ participant: 'P07', started: true, index: 1, savedAt: Date.now() })
      storage.setItem(KEY, saved)
      root = createRoot(document.getElementById('root')!)
      await act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement(StudyPage, { theme }))))
      await flush()
      assert.match(text(), /Who is taking part\?/)
      assert.equal(storage.getItem(KEY), saved)
      await leave()
    })

    await t.test('a new participant starts at trip 1, and their answers go under their own ID', async () => {
      storage.setItem(KEY, JSON.stringify({ participant: 'P07', started: true, index: 1, savedAt: Date.now() }))
      await mount()
      await act(async () => button('New participant').click())
      await flush()
      assert.match(text(), /Welcome/)
      assert.equal(document.querySelector('input')!.value, '')
      assert.equal(stored(), null, 'P07’s progress is gone')
      await type(document.querySelector('input')!, 'P11')
      await act(async () => button('Start').click())
      await flush()
      assert.match(text(), /Trip 1 of 2/)
      await answer('Quieter')
      assert.equal(answers.at(-1)?.participant_id, 'P11')
      await leave()
    })

    await t.test('progress more than three hours old is not used', async () => {
      storage.setItem(
        KEY,
        JSON.stringify({ participant: 'P08', started: true, index: 1, savedAt: Date.now() - 3 * HOUR - 60_000 }),
      )
      await mount()
      assert.match(text(), /Welcome/)
      assert.equal(document.querySelector('input')!.value, '')
      assert.equal(stored(), null, 'the old progress is cleared')
      await leave()

      storage.setItem(KEY, JSON.stringify({ participant: 'P09', started: true, index: 1, savedAt: Date.now() - 2 * HOUR }))
      await mount()
      await act(async () => button('Continue as P09, trip 2').click())
      await flush()
      assert.match(text(), /Trip 2 of 2/)
      assert.match(text(), /Participant P09/)
      await leave()
    })

    await t.test('anything that is not saved progress is ignored', async () => {
      for (const bad of ['{broken', '"P07"', JSON.stringify({ participant: '', started: true, index: 0, savedAt: Date.now() })]) {
        storage.setItem(KEY, bad)
        await mount()
        assert.match(text(), /Welcome/, bad)
        await leave()
      }
      assert.equal(stored(), null)
    })

    await t.test('from /study, the menu’s way back to the route planner leaves study mode and ends the session', async () => {
      const { useAppRoute } = await server.ssrLoadModule('/src/hooks/useAppRoute.ts')
      function App() {
        return useAppRoute() === 'study'
          ? React.createElement(StudyPage, { theme })
          : React.createElement('p', null, 'Route planner')
      }
      dom.reconfigure({ url: 'http://localhost/study' })
      root = createRoot(document.getElementById('root')!)
      await act(async () => root.render(React.createElement(App)))
      await flush()
      await type(document.querySelector('input')!, 'P10')
      await act(async () => button('Start').click())
      await flush()
      assert.match(text(), /Trip 1 of 2/)
      assert.equal(stored()?.participant, 'P10')
      await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Menu"]')!.click())
      const planner = [...document.querySelectorAll('a')].find((a) => a.textContent?.trim() === 'Back to the route planner')!
      await act(async () => planner.click())
      await flush()
      assert.equal(dom.window.location.pathname + dom.window.location.hash, '/study#/')
      assert.match(text(), /Route planner/)
      assert.equal(stored(), null)
      await leave()
      dom.reconfigure({ url: 'http://localhost/#/study' })
    })
  } finally {
    await server.close()
    dom.window.close()
  }
})
