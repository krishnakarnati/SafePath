import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createServer } from 'vite'
import type { AskResponse, FactorKey, Weights } from '../src/api/types.ts'
import {
  askUiEffects,
  askedRoute,
  findPlaces,
  findPlace,
  homePlace,
  namedPreset,
  needsHome,
  plausibleMatch,
  quotedList,
  searchCentre,
  tripFromAsk,
  unfilledNotice,
} from '../src/lib/ask.ts'
import { storedHome, storeHome } from '../src/lib/home.ts'
import type { PlaceValue, TripStop } from '../src/lib/places.ts'
import { pauseDetector, startRecording, toBase64 } from '../src/lib/recorder.ts'
import { MOCK_HEARD, mockAsk } from '../src/mocks/ask.ts'
import { mockConfig } from '../src/mocks/data.ts'

const HOME = { lat: 43.47, lng: -80.53 }
const DC: PlaceValue = { position: { lat: 43.4728, lng: -80.5421 }, label: 'Davis Centre', source: 'search' }
const UPTOWN: PlaceValue = { position: { lat: 43.4643, lng: -80.5204 }, label: 'Uptown Waterloo', source: 'search' }
const PLAZA: PlaceValue = { position: { lat: 43.4725, lng: -80.537 }, label: 'Plaza', source: 'preset' }

const answer = (over: Partial<AskResponse> = {}): AskResponse => ({
  heard: '',
  intent: 'walk',
  emergency: false,
  origin: null,
  destination: null,
  stops: [],
  departure: null,
  weights: {},
  weight_adjustments: {},
  route: null,
  panel: null,
  mode: null,
  preference_scope: 'trip',
  cycling_preferences: {},
  cycling_adjustments: {},
  layers: {},
  map_type: null,
  theme: null,
  trip_action: null,
  ...over,
})
const trip = (...places: (PlaceValue | null)[]): TripStop[] =>
  places.map((place, i) => ({ id: i === 0 ? 'start' : i === places.length - 1 ? 'end' : `s${i}`, place }))
let ids = 0
const newId = () => `new${++ids}`
const searchMap = (known: Record<string, PlaceValue>) => async (query: string) => known[query] ?? null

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

test('home is looked up on this device, and asked for when none is saved', async () => {
  const getHome = answer({ destination: { kind: 'home' } })
  assert.equal(needsHome(getHome, null), true)
  assert.equal(needsHome(getHome, HOME), false)
  assert.equal(needsHome(answer({ destination: { kind: 'place', query: 'Uptown' } }), null), false)
  const found = await findPlaces(getHome, HOME, async () => assert.fail('home must not be searched for'))
  assert.deepEqual(found.destination, { place: homePlace(HOME) })
  assert.equal(found.origin, undefined)
})

test('named places are searched; ones not found, or a failed search, come back missing', async () => {
  const found = await findPlaces(
    answer({
      origin: { kind: 'current_location' },
      destination: { kind: 'place', query: 'Uptown Waterloo' },
      stops: [
        { kind: 'place', query: 'Nowhere St' },
        { kind: 'place', query: 'Davis Centre' },
      ],
    }),
    null,
    async (query) => {
      if (query === 'Nowhere St') throw new Error('Places is down')
      return searchMap({ 'Uptown Waterloo': UPTOWN, 'Davis Centre': DC })(query)
    },
  )
  assert.deepEqual(found, {
    origin: { locate: true },
    destination: { place: UPTOWN },
    stops: [{ missing: 'Nowhere St' }, { place: DC }],
  })
})

test('a new destination starts a new trip; ends a request does not name stay as they are', () => {
  const current = trip(DC, PLAZA, UPTOWN)
  const toHome = tripFromAsk(current, { destination: { place: homePlace(HOME) }, stops: [] }, newId)
  assert.deepEqual(
    toHome.stops.map((s) => s.place),
    [DC, homePlace(HOME)],
  )
  assert.deepEqual([toHome.stops[0].id, toHome.stops[1].id], ['start', 'end'], 'the start and end rows are kept')
  assert.equal(toHome.locateOrigin, false)

  const onlyPrefs = tripFromAsk(current, { stops: [] }, newId)
  assert.deepEqual(onlyPrefs.stops, current, 'a request naming no places leaves the trip alone')

  const newStart = tripFromAsk(current, { origin: { place: UPTOWN }, stops: [] }, newId)
  assert.deepEqual(
    newStart.stops.map((s) => s.place),
    [UPTOWN, PLAZA, UPTOWN],
  )
})

test('your location fills the start; anything not found is left empty and listed', () => {
  const result = tripFromAsk(
    trip(DC, UPTOWN),
    {
      origin: { locate: true },
      destination: { missing: 'my friend’s place' },
      stops: [{ place: PLAZA }, { locate: true }],
    },
    newId,
  )
  assert.equal(result.locateOrigin, true)
  assert.deepEqual(
    result.stops.map((s) => s.place),
    [null, PLAZA, null, null],
    'the old start is not kept while waiting for the location',
  )
  assert.deepEqual(result.missing, ['your location', 'my friend’s place'])
  assert.equal(quotedList(result.missing), '“your location” or “my friend’s place”')
  assert.equal(quotedList(['a', 'b', 'c']), '“a”, “b” or “c”')
})

test('a map search result only counts when it shares a word with what was asked for', () => {
  assert.equal(plausibleMatch('qqzxv blorptown', 'Quesada Burritos & Tacos', '150 University Ave W, Waterloo'), false)
  assert.equal(plausibleMatch('Davis Centre, University of Waterloo', 'Davis Centre', '200 University Ave W'), true)
  assert.equal(plausibleMatch('Uptown Waterloo', 'Waterloo Public Square', 'King St N, Waterloo'), false)
  assert.equal(plausibleMatch('Uptown Waterloo', 'Uptown Waterloo', ''), true)
  assert.equal(plausibleMatch('Cafe Pyrus', 'Café Pyrus', ''), true, 'accents and case are ignored')
  assert.equal(plausibleMatch('200 King St W', 'Some Tower', '200 King St W, Kitchener'), true, 'the address counts too')
  assert.equal(plausibleMatch('University of Waterloo', 'UW', ''), true, 'nothing specific to check')
})

test('a popular place named outright is used as it is, before map search', () => {
  // Map search ranks a restaurant in Uptown above Uptown itself.
  assert.equal(namedPreset('Uptown Waterloo')?.label, 'Uptown Waterloo Public Square')
  assert.equal(namedPreset('Wilfrid Laurier University')?.id, 'wlu')
  assert.equal(namedPreset('kitchener city hall')?.id, 'kch')
  assert.equal(namedPreset('Cambridge City Hall')?.id, 'cch', 'the town counts here')
  assert.equal(namedPreset('Uptown Waterloo coffee'), null, 'more than the name: a different place')
  assert.equal(namedPreset('Waterloo Public Library'), null)
  assert.equal(namedPreset('DC'), null, 'nothing to go by')
  // A short name, or the whole name in any order, with its town.
  assert.equal(namedPreset('Laurier')?.id, 'wlu')
  assert.equal(namedPreset('UW DC')?.id, 'uw-dc')
  assert.equal(namedPreset('city hall, Kitchener')?.id, 'kch')
})

test('part of a popular place’s name names no place in particular, so it’s left to map search', () => {
  for (const query of ['city hall', 'University', 'centre', 'the Centre', 'plaza', 'UW', 'Waterloo', 'public square']) {
    assert.equal(namedPreset(query), null, query)
  }
})

test('a popular place’s own town can come with its name, and small words too; another town is another place', () => {
  assert.equal(namedPreset('Laurier, Waterloo')?.id, 'wlu')
  assert.equal(namedPreset('Uptown Waterloo, ON')?.id, 'uptown')
  assert.equal(namedPreset('Kitchener’s City Hall')?.id, 'kch')
  assert.equal(namedPreset('city hall in Kitchener, Ontario')?.id, 'kch')
  // Laurier has a Kitchener campus; there's no Uptown in Kitchener or Cambridge.
  for (const query of ['Laurier Kitchener', 'Wilfrid Laurier University, Kitchener', 'Uptown Kitchener', 'Uptown Cambridge']) {
    assert.equal(namedPreset(query), null, query)
  }
})

test('places are looked for around the device when the walk will start there, else the trip’s start, else where it last was', async () => {
  const HERE = { lat: 43.4655, lng: -80.523 }
  const START = { lat: 43.45, lng: -80.49 }
  const LAST = { lat: 43.36, lng: -80.31 }
  const calls: string[] = []
  const device = (allowed: boolean, found: boolean) => ({
    allowed: async () => (calls.push('allowed?'), allowed),
    position: async () => (calls.push('position'), found ? HERE : Promise.reject(new Error('no fix'))),
  })
  const city = { kind: 'place', query: 'city hall' } as const
  const fromHere = answer({ origin: { kind: 'current_location' }, destination: city })
  const toCity = answer({ destination: city })

  assert.deepEqual(await searchCentre(fromHere, START, LAST, device(false, true)), HERE, '“from here”, even before it’s allowed')
  assert.deepEqual(calls.splice(0), ['position'])
  assert.deepEqual(await searchCentre(toCity, null, LAST, device(true, true)), HERE, 'no start yet, location allowed')
  assert.deepEqual(await searchCentre(toCity, null, LAST, device(false, true)), LAST, 'not allowed: nobody is asked')
  assert.deepEqual(calls.splice(0), ['allowed?', 'position', 'allowed?'])
  assert.deepEqual(await searchCentre(toCity, START, LAST, device(true, true)), START, 'the trip already starts somewhere')
  assert.deepEqual(await searchCentre(answer({ origin: city }), START, LAST, device(true, true)), START, 'its own start')
  assert.deepEqual(calls.splice(0), [])
  assert.deepEqual(await searchCentre(fromHere, null, LAST, device(true, false)), LAST, 'no fix to be had')
  assert.equal(await searchCentre(toCity, null, null, device(false, true)), null, 'nothing to go by')
})

test('with no point to search around, a name that fits places far apart is left for the person to choose', async () => {
  const REGION = { south: 43.3324, west: -80.6261, north: 43.5312, east: -80.2515 }
  const CENTER = { lat: 43.46, lng: -80.52 }
  const result = (displayName: string, lat: number, lng: number) => ({
    displayName,
    formattedAddress: '',
    location: { toJSON: () => ({ lat, lng }) },
  })
  let results: ReturnType<typeof result>[] = []
  const places = { Place: { searchByText: async () => ({ places: results }) } } as unknown as google.maps.PlacesLibrary
  const halls = [result('Kitchener City Hall', 43.451, -80.4925), result('Waterloo City Hall', 43.4655, -80.523)]

  const label = (found: unknown) => (found as { label?: string } | null)?.label ?? found
  results = halls
  assert.equal(await findPlace('city hall', null, places, REGION, CENTER), 'several')
  assert.equal(
    label(await findPlace('city hall', CENTER, places, REGION, CENTER)),
    'Kitchener City Hall',
    'around a point: its top result',
  )
  results = [result('Davis Centre', 43.4728, -80.5421), result('Davis Centre Library', 43.4729, -80.542)]
  assert.equal(label(await findPlace('Davis Centre', null, places, REGION, CENTER)), 'Davis Centre', 'one place')
  results = [result('Kitchener Market', 43.4495, -80.4875), result('St. Jacobs Farmers’ Market', 43.5137, -80.5544)]
  assert.equal(
    label(await findPlace('Kitchener Market', null, places, REGION, CENTER)),
    'Kitchener Market',
    'one fits every word',
  )

  results = halls
  const found = await findPlaces(answer({ destination: { kind: 'place', query: 'city hall' } }), null, (q, near) =>
    findPlace(q, near, places, REGION, CENTER),
  )
  assert.deepEqual(found.destination, { unclear: 'city hall' })
  const trip2 = tripFromAsk(trip(null, null), found, newId)
  assert.deepEqual([trip2.stops[1].place, trip2.unclear, trip2.missing], [null, ['city hall'], []])
  assert.equal(unfilledNotice([], ['city hall']), 'There’s more than one “city hall”. Choose the one you mean above.')
  assert.equal(
    unfilledNotice(['Nowhere St'], ['city hall', 'library']),
    'Couldn’t find “Nowhere St” on the map. Choose it above. There’s more than one “city hall” or “library”. Choose the ones you mean above.',
  )
  assert.equal(unfilledNotice([], []), null)
})

test('what the walk goes on to is looked for near its start: the start the request names, else the trip’s', async () => {
  const START = { lat: 43.45, lng: -80.49 }
  const LAURIER: PlaceValue = { position: { lat: 43.4738, lng: -80.5275 }, label: 'Laurier', source: 'search' }
  const asked: [string, unknown][] = []
  const find = async (query: string, near: unknown) => {
    asked.push([query, near])
    return query === 'Laurier' ? LAURIER : DC
  }
  const city = { kind: 'place', query: 'city hall' } as const
  await findPlaces(answer({ origin: { kind: 'place', query: 'Laurier' }, destination: city }), null, find, START)
  assert.deepEqual(asked.splice(0), [
    ['Laurier', START],
    ['city hall', LAURIER.position],
  ])
  await findPlaces(answer({ destination: city, stops: [{ kind: 'place', query: 'coffee' }] }), null, find, START)
  assert.deepEqual(asked.splice(0), [
    ['city hall', START],
    ['coffee', START],
  ])
  await findPlaces(answer({ origin: { kind: 'current_location' }, destination: city }), null, find, null)
  assert.deepEqual(asked.splice(0), [['city hall', null]], 'no start known yet: anywhere in the region')
})

test('map search looks around the start when there is one, and only results inside the region count', async () => {
  const REGION = { south: 43.3324, west: -80.6261, north: 43.5312, east: -80.2515 } // the service area's box
  const CENTER = { lat: 43.46, lng: -80.52 }
  const START = { lat: 43.36, lng: -80.31 } // in Cambridge
  const result = (displayName: string, lat: number, lng: number) => ({
    displayName,
    formattedAddress: '',
    location: { toJSON: () => ({ lat, lng }) },
  })
  const asked: Record<string, unknown>[] = []
  const places = {
    Place: {
      searchByText: async (request: Record<string, unknown>) => {
        asked.push(request)
        // Around a point, map search can rank one beyond the region first.
        return { places: [result('Guelph City Hall', 43.5434, -80.2482), result('Cambridge City Hall', 43.3594, -80.3137)] }
      },
    },
  } as unknown as google.maps.PlacesLibrary
  const area = ({ textQuery, fields, maxResultCount, ...where }: Record<string, unknown>) => {
    assert.deepEqual([textQuery, fields, maxResultCount], ['city hall', ['location', 'displayName', 'formattedAddress'], 5])
    return where
  }

  assert.deepEqual(await findPlace('city hall', START, places, REGION, CENTER), {
    position: { lat: 43.3594, lng: -80.3137 },
    label: 'Cambridge City Hall',
    source: 'search',
  })
  assert.deepEqual(area(asked.pop()!), { locationBias: { center: START, radius: 5000 } })
  await findPlace('city hall', null, places, REGION, CENTER)
  assert.deepEqual(area(asked.pop()!), { locationRestriction: REGION }, 'no start: anywhere in the region')
  await findPlace('city hall', { lat: 43.65, lng: -79.38 }, places, REGION, CENTER)
  assert.deepEqual(area(asked.pop()!), { locationRestriction: REGION }, 'a start outside the region: anywhere in it')
  await findPlace('city hall', null, places, null, CENTER)
  assert.deepEqual(area(asked.pop()!), { locationBias: { center: CENTER, radius: 25000 } })
  assert.equal((await findPlace('Kitchener City Hall', START, places, REGION, CENTER))?.source, 'preset')
  assert.equal(asked.length, 0, 'a popular place named outright needs no search')
})

test('preferences alone select the most comfortable route, since the fastest ignores them', () => {
  assert.equal(askedRoute(answer({ weights: { bars: 3 } })), 'comfort')
  assert.equal(askedRoute(answer({ weights: { bars: 3 }, route: 'balanced' })), 'balanced')
  assert.equal(askedRoute(answer({ destination: { kind: 'home' } })), null)
})

test('voice UI effects keep trip changes in the trip and open details for an existing route', () => {
  const plan = answer({
    intent: 'walk',
    destination: { kind: 'place', query: 'Uptown' },
    cycling_preferences: { traffic_avoidance: 100 },
  })
  assert.deepEqual(
    askUiEffects(plan, { hasTripRequest: true, routeAvailable: false, startAvailable: false, destinationAvailable: false }),
    { opensPreferences: false, opensRouteDetails: false, needsOrigin: false, saveCyclingPreferences: false },
    'trip preferences do not cover the new routes and a named trip handles its own origin lookup',
  )
  assert.deepEqual(
    askUiEffects(answer({ panel: 'route_details' }), {
      hasTripRequest: false,
      routeAvailable: true,
      startAvailable: true,
      destinationAvailable: true,
    }),
    { opensPreferences: false, opensRouteDetails: true, needsOrigin: false, saveCyclingPreferences: true },
  )
  assert.deepEqual(
    askUiEffects(answer({ panel: 'route_details' }), {
      hasTripRequest: false,
      routeAvailable: false,
      startAvailable: false,
      destinationAvailable: false,
    }),
    { opensPreferences: false, opensRouteDetails: false, needsOrigin: true, saveCyclingPreferences: true },
    'asking for details without a route opens directions and requests the start',
  )
})

test('voice direction, mode and swap commands request a missing start; clear does not', () => {
  const options = { hasTripRequest: false, routeAvailable: false, startAvailable: false, destinationAvailable: false }
  assert.equal(askUiEffects(answer({ panel: 'directions' }), options).needsOrigin, true)
  assert.equal(askUiEffects(answer({ mode: 'cycling' }), options).needsOrigin, true)
  assert.equal(askUiEffects(answer({ trip_action: 'swap' }), options).needsOrigin, true)
  assert.equal(
    askUiEffects(answer({ trip_action: 'swap' }), { ...options, destinationAvailable: true }).needsOrigin,
    false,
    'after reversing, an existing destination is already the start',
  )
  assert.equal(askUiEffects(answer({ trip_action: 'clear' }), options).needsOrigin, false)
  assert.equal(
    askUiEffects(answer({ panel: 'preferences', mode: 'cycling' }), options).needsOrigin,
    false,
    'showing cycling preferences changes the selected mode without opening directions or looking up a start',
  )
  assert.equal(
    askUiEffects(answer({ mode: 'walking' }), { ...options, startAvailable: true }).needsOrigin,
    false,
    'a trip start already supplied by the request is retained when the mode changes',
  )
})

test('saved preferences open their panel only when the command is not also planning a trip', () => {
  const saved = answer({ preference_scope: 'saved', weights: { lighting: 3 } })
  const options = { routeAvailable: false, startAvailable: true, destinationAvailable: false }
  assert.equal(askUiEffects(saved, { ...options, hasTripRequest: false }).opensPreferences, true)
  assert.equal(askUiEffects(saved, { ...options, hasTripRequest: true }).opensPreferences, false)
  assert.equal(
    askUiEffects(answer({ preference_scope: 'saved', weight_adjustments: { lighting: 'increase' } }), {
      ...options,
      hasTripRequest: false,
    }).opensPreferences,
    true,
    'a saved relative walking preference opens Preferences too',
  )
  const tripCycling = answer({ intent: 'walk', cycling_preferences: { traffic_avoidance: 100 } })
  assert.equal(
    askUiEffects(tripCycling, { ...options, hasTripRequest: true }).saveCyclingPreferences,
    false,
    'cycling settings attached to a trip are transient',
  )
  assert.equal(
    askUiEffects(tripCycling, { ...options, hasTripRequest: false }).saveCyclingPreferences,
    true,
    'a cycling preference-only command updates saved settings',
  )
  assert.equal(
    askUiEffects(answer({ ...tripCycling, preference_scope: 'saved' }), { ...options, hasTripRequest: true })
      .saveCyclingPreferences,
    true,
    'an explicit saved setting stays saved even when a trip is also requested',
  )
  assert.equal(askUiEffects(answer({ panel: 'preferences' }), { ...options, hasTripRequest: false }).opensPreferences, true)
})

test('home is stored as coordinates only, and bad stored values are ignored', () => {
  const dom = new JSDOM('', { url: 'http://localhost' })
  Object.assign(globalThis, { window: dom.window })
  try {
    assert.equal(storedHome(), null)
    storeHome(HOME)
    assert.equal(dom.window.localStorage.getItem('safepath.home'), JSON.stringify(HOME))
    assert.deepEqual(storedHome(), HOME)
    for (const bad of ['{broken', '{"lat": 95, "lng": 1}', '"home"']) {
      dom.window.localStorage.setItem('safepath.home', bad)
      assert.equal(storedHome(), null)
    }
    storeHome(null)
    assert.equal(storedHome(), null)
  } finally {
    dom.window.close()
    Reflect.deleteProperty(globalThis, 'window')
  }
})

test('recording stops once a pause follows speech, not during the quiet before it', () => {
  const paused = pauseDetector(1500)
  assert.equal(paused(0.001, 0), false)
  assert.equal(paused(0.001, 4000), false, 'nothing said yet: keep listening')
  assert.equal(paused(0.1, 4100), false)
  assert.equal(paused(0.005, 5000), false)
  assert.equal(paused(0.08, 5500), false, 'speaking again restarts the pause')
  assert.equal(paused(0.005, 6900), false)
  assert.equal(paused(0.005, 7000), true)
})

test('the microphone is turned off when recording can’t start after permission', async () => {
  for (const failing of ['MediaRecorder', 'AudioContext', 'start'] as const) {
    const fail = () => {
      throw new DOMException(`${failing} failed`, 'NotSupportedError')
    }
    const micOff: string[] = []
    const timers = new Set<ReturnType<typeof setInterval>>()
    let contextsClosed = 0
    const restore = stubGlobals({
      window: {
        setInterval: (fn: () => void, ms: number) => {
          const id = setInterval(fn, ms)
          timers.add(id)
          return id
        },
        clearInterval: (id: ReturnType<typeof setInterval>) => {
          clearInterval(id)
          timers.delete(id)
        },
      },
      navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => micOff.push('track') }] }) } },
      MediaRecorder: class {
        static isTypeSupported = () => true
        state = 'inactive'
        mimeType = 'audio/webm'
        constructor() {
          if (failing === 'MediaRecorder') fail()
        }
        start() {
          if (failing === 'start') fail()
        }
        stop() {}
      },
      AudioContext: class {
        constructor() {
          if (failing === 'AudioContext') fail()
        }
        createAnalyser = () => ({ fftSize: 0, getFloatTimeDomainData() {} })
        createMediaStreamSource = () => ({ connect() {} })
        resume = async () => {}
        close = async () => {
          contextsClosed++
        }
      },
    })
    try {
      const rec = startRecording({ maxMs: 15000, onStart: () => assert.fail('recording never started') })
      await assert.rejects(rec.done, { name: 'NotSupportedError', message: `${failing} failed` })
      assert.deepEqual(micOff, ['track'], `${failing}: the microphone is released`)
      assert.equal(timers.size, 0, `${failing}: no level timer left running`)
      assert.equal(contextsClosed, failing === 'start' ? 1 : 0, `${failing}: the audio context is closed`)
      rec.cancel()
      rec.stop()
    } finally {
      restore()
    }
  }
})

test('closing Home before the location arrives saves nothing; Preferences replace spoken settings', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
  const located: ((pos: GeolocationPosition) => void)[] = []
  Object.defineProperty(dom.window.navigator, 'geolocation', {
    value: { getCurrentPosition: (ok: (pos: GeolocationPosition) => void) => located.push(ok) },
  })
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
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/ask',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
  })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.window.document.getElementById('root')!)
  const buttons = (text: string, within: ParentNode = dom.window.document) =>
    [...within.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text)
  const at = (lat: number, lng: number) => ({ coords: { latitude: lat, longitude: lng } }) as GeolocationPosition
  try {
    const { HomeDialog } = await server.ssrLoadModule('/src/components/ask/Home.tsx')
    const saved: unknown[] = []
    const home = (open: boolean) =>
      act(async () =>
        root.render(
          React.createElement(HomeDialog, {
            open,
            onClose() {},
            home: null,
            onChange: (h: unknown) => saved.push(h),
            center: HOME,
            bounds: null,
          }),
        ),
      )
    await home(true)
    await act(async () => buttons("I'm at home now")[0].click())
    await home(false)
    await act(async () => located[0](at(43.1, -80.1)))
    assert.deepEqual(saved, [], 'cancelled before the location arrived')
    await home(true)
    await act(async () => buttons("I'm at home now")[0].click())
    await act(async () => located[1](at(HOME.lat, HOME.lng)))
    assert.deepEqual(saved, [HOME])

    const { PreferencesDialog } = await server.ssrLoadModule('/src/components/directions/PreferencesDialog.tsx')
    const changes: [Weights, FactorKey[]][] = []
    const savedWeights: Weights = { lighting: 2, businesses: 1, police: 0, bars: 2 }
    await act(async () =>
      root.render(
        React.createElement(PreferencesDialog, {
          open: true,
          onClose() {},
          factors: mockConfig.factors,
          weights: savedWeights,
          onChange: (w: Weights, chosen: FactorKey[]) => changes.push([w, chosen]),
        }),
      ),
    )
    const bars = dom.window.document.querySelector('[role=radiogroup][aria-label="Avoid late-night bar areas"]')!
    const some = buttons('Some', bars)[0]
    assert.equal(some.getAttribute('aria-checked'), 'true', 'the saved value is already selected')
    await act(async () => some.click())
    assert.deepEqual(changes.at(-1), [savedWeights, ['bars']], 'choosing the saved value still counts as a choice')
    await act(async () => buttons('Reset')[0].click())
    assert.deepEqual(changes.at(-1)![1], ['lighting', 'businesses', 'police', 'bars'])
  } finally {
    await act(async () => root.unmount())
    await server.close()
    dom.window.close()
    restore()
  }
})

test('a recording is sent as plain base64, whatever its size', async () => {
  const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7) % 256)
  const b64 = await toBase64(new Blob([bytes], { type: 'audio/webm' }))
  assert.deepEqual(Uint8Array.from(Buffer.from(b64, 'base64')), bytes)
})

test('the offline mock hears the issue example', () => {
  const out = mockAsk(MOCK_HEARD)
  assert.equal(out.heard, MOCK_HEARD)
  assert.deepEqual(out.destination, { kind: 'home' })
  assert.deepEqual(out.weights, { bars: 3 })
  assert.equal(mockAsk('what is the weather').intent, 'unclear')
})
