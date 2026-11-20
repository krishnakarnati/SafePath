import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addStop, moveStop, removeStop, selectedPlaces } from '../src/lib/tripStops.ts'
import { mockRoute } from '../src/mocks/routes.ts'
import { createServer } from 'vite'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'

const position = (lat: number, lng: number) => ({ lat, lng })
const a = position(43.4728, -80.5421)
const b = position(43.4643, -80.5204)
const c = position(43.451, -80.4925)
const makeStop = (id: string, p = a) => ({ id, place: { position: p, label: id, source: 'preset' as const } })

test('add/remove preserve endpoints, require a chosen place, and enforce the limit', () => {
  const initial = [makeStop('start'), makeStop('end', b)]
  let stops = addStop(initial, 'next')
  assert.equal(selectedPlaces(stops), null)
  assert.equal(selectedPlaces(initial)?.length, 2)
  assert.equal(removeStop(initial, 'end'), initial)
  assert.equal(removeStop(stops, 'start'), stops)
  assert.deepEqual(removeStop(stops, 'next'), initial)
  for (let i = 0; i < 10; i++) stops = addStop(stops, `new-${i}`)
  assert.equal(stops.length, 7)
})

test('reordering preserves IDs and selected places without changing the start', () => {
  const stops = [makeStop('start'), makeStop('one', b), makeStop('two', c)]
  const reordered = moveStop(stops, 'two', 'one')
  assert.deepEqual(
    reordered.map((s) => s.id),
    ['start', 'two', 'one'],
  )
  assert.equal(reordered[1], stops[2])
  assert.deepEqual(
    stops.map((s) => s.id),
    ['start', 'one', 'two'],
  )
  assert.equal(moveStop(stops, 'two', 'start'), stops)
  assert.equal(moveStop(stops, 'missing', 'one'), stops)
  assert.deepEqual(
    [...reordered].reverse().map((s) => s.id),
    ['one', 'two', 'start'],
  )
})

test('mock routes visit every point, preserve continuity, and aggregate each kind', () => {
  const response = mockRoute({ origin: a, destination: c, waypoints: [b], departure_time: '2026-11-13T22:55:00-05:00' })
  for (const route of response.routes) {
    assert.equal(route.legs?.length, 2)
    assert.deepEqual(route.geometry[0], [a.lng, a.lat])
    assert.deepEqual(route.geometry.at(-1), [c.lng, c.lat])
    const legs = route.legs!
    assert.equal(legs[1].departure_time, legs[0].arrival_time)
    assert.ok(Math.abs(route.duration_s - route.distance_m / 1.3) < 1)
    assert.ok(Math.abs(route.distance_m - legs.reduce((sum, leg) => sum + leg.distance_m, 0)) < 0.11)
    assert.equal(route.open_businesses, new Set(route.businesses.map((p) => p.id)).size)
    for (let i = 1; i < route.segments.length; i++) {
      assert.deepEqual(route.segments[i - 1].coords.at(-1), route.segments[i].coords[0])
    }
  }
})

test('mock round trips support repeated stops and reject invalid requests', () => {
  const result = mockRoute({
    origin: a,
    destination: a,
    waypoints: [a, b, b],
    departure_time: null,
    weights: { lighting: 0, businesses: 0, police: 0, bars: 0 },
  })
  for (const route of result.routes) {
    assert.equal(route.legs?.[0].duration_s, 0)
    assert.equal(route.legs?.[2].duration_s, 0)
    assert.deepEqual(route.geometry[0], route.geometry.at(-1))
    assert.equal(route.same_as.length, 2)
  }
  assert.throws(() => mockRoute({ origin: a, destination: b, waypoints: [c, c, c, c, c, c], departure_time: null }))
  assert.throws(() => mockRoute({ origin: a, destination: b, waypoints: [position(0, 0)], departure_time: null }))
})

test('directions render numbered, accessible editing controls and the stop limit', async () => {
  const server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/multistop',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
  })
  try {
    const { DirectionsFields } = await server.ssrLoadModule('/src/components/directions/DirectionsFields.tsx')
    const noop = () => {}
    const props = {
      stops: [makeStop('start'), makeStop('one', b), makeStop('two', c)],
      onChange: noop,
      onAdd: noop,
      onRemove: noop,
      onReorder: noop,
      onSwap: noop,
      onBack: noop,
      pickMode: null,
      onPickMode: noop,
      onLocate: noop,
      locating: false,
      locateError: null,
      focusStart: false,
      focusStop: null,
      onFocusStop: noop,
      biasCenter: a,
      bounds: null,
    }
    const html = renderToStaticMarkup(React.createElement(DirectionsFields, props))
    assert.match(html, /Add stop/)
    assert.match(html, /aria-label="Remove stop 2"/)
    assert.match(html, /aria-label="Move stop 2 up"/)
    assert.match(html, /aria-label="Reverse trip"/)
    assert.doesNotMatch(html, /aria-label="Remove stop 0"/)
    const rows = new JSDOM(html)
    try {
      // On phones the 44px arrows sit side by side, so a row with them stays one field tall and the card doesn't grow.
      const arrows = rows.window.document.querySelector('[aria-label="Move stop 2 up"]')!.parentElement!
      assert.deepEqual(
        [...arrows.classList].filter((c) => !c.startsWith('md:')),
        ['flex', 'h-11', 'w-22'],
      )
      // Nor is there a gap or margin around them there, so the stop's field keeps what room is left.
      assert.deepEqual(
        [...arrows.parentElement!.classList].filter((c) => !c.startsWith('md:')),
        ['flex', 'shrink-0', 'items-center'],
      )
      // The list keeps room for its rows' focus rings inside the scroller, also when focus scrolls a row into view.
      assert.deepEqual(
        [...rows.window.document.querySelector('ol')!.classList].filter((c) => /^(scroll-)?p[xy]?-/.test(c)),
        ['scroll-py-1', 'p-1'],
      )
    } finally {
      rows.window.close()
    }
    // Without Maps an empty start asks for the start, an empty stop where to, and the row taking a quick pick says so.
    const empty = new JSDOM(
      renderToStaticMarkup(
        React.createElement(DirectionsFields, {
          ...props,
          stops: ['start', 'one', 'two'].map((id) => ({ id, place: null })),
          focusStop: 'two',
        }),
      ),
    )
    try {
      assert.deepEqual(
        [...empty.window.document.querySelectorAll('li [aria-disabled="true"]')].map((f) => f.textContent),
        ['Choose start', 'Where to?', 'Pick one below'],
      )
    } finally {
      empty.window.close()
    }
    const full = renderToStaticMarkup(
      React.createElement(DirectionsFields, { ...props, stops: Array.from({ length: 7 }, (_, i) => makeStop(String(i))) }),
    )
    assert.match(full, /Maximum 7 locations/)
    for (const [markup, disabled] of [
      [html, false],
      [full, true],
    ] as const) {
      const dom = new JSDOM(markup)
      try {
        const add = [...dom.window.document.querySelectorAll('button')].filter(
          (button) => button.textContent?.trim() === 'Add stop',
        )
        assert.equal(add.length, 1)
        assert.equal(add[0].disabled, disabled)
      } finally {
        dom.window.close()
      }
    }
  } finally {
    await server.close()
  }
})
