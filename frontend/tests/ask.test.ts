import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import type { AskResponse } from '../src/api/types.ts'
import { askedRoute, findPlaces, homePlace, needsHome, plausibleMatch, quotedList, tripFromAsk } from '../src/lib/ask.ts'
import { storedHome, storeHome } from '../src/lib/home.ts'
import type { PlaceValue, TripStop } from '../src/lib/places.ts'
import { pauseDetector, toBase64 } from '../src/lib/recorder.ts'
import { MOCK_HEARD, mockAsk } from '../src/mocks/ask.ts'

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
  route: null,
  ...over,
})
const trip = (...places: (PlaceValue | null)[]): TripStop[] =>
  places.map((place, i) => ({ id: i === 0 ? 'start' : i === places.length - 1 ? 'end' : `s${i}`, place }))
let ids = 0
const newId = () => `new${++ids}`
const searchMap = (known: Record<string, PlaceValue>) => async (query: string) => known[query] ?? null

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

test('preferences alone select the most comfortable route, since the fastest ignores them', () => {
  assert.equal(askedRoute(answer({ weights: { bars: 3 } })), 'comfort')
  assert.equal(askedRoute(answer({ weights: { bars: 3 }, route: 'balanced' })), 'balanced')
  assert.equal(askedRoute(answer({ destination: { kind: 'home' } })), null)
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
