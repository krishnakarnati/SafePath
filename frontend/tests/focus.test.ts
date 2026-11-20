import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { JSDOM } from 'jsdom'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'

let server: ViteDevServer

before(async () => {
  server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/focus',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
  })
})

after(async () => {
  await server.close()
})

/** Every block in compiled CSS: its selector (or at-rule), the blocks around it and its declarations. */
function rules(css: string) {
  const found: { selector: string; within: string[]; body: string }[] = []
  const open: string[] = []
  let text = ''
  for (const ch of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (ch === '{') {
      open.push(text.slice(text.lastIndexOf(';') + 1).trim())
      text = ''
    } else if (ch === '}') {
      found.push({ selector: open.pop()!, within: [...open], body: text })
      text = ''
    } else text += ch
  }
  return found
}

test('the focus outline is a base style, so a field with a ring of its own can turn it off', async () => {
  const { default: css } = await server.ssrLoadModule('/src/index.css?inline')
  const all = rules(css)
  // Outside a layer it beat every utility, and fields drew a square outline inside their rounded ring.
  assert.deepEqual(
    all.filter((r) => r.selector === ':focus-visible' && /outline/.test(r.body)).map((r) => r.within),
    [['@layer base']],
  )
  assert.deepEqual(all.find((r) => r.selector === '.focus\\:outline-hidden:focus')?.within, ['@layer utilities'])
  // Forced colours (Windows High Contrast) drops the rings, which are box shadows, but still draws this outline.
  const forced = all.find((r) =>
    ['@media (forced-colors: active)', '.focus\\:outline-hidden:focus'].every((s) => [...r.within, r.selector].includes(s)),
  )
  assert.match(forced?.body ?? '', /outline: 2px solid transparent/)
})

test('every field that turns the outline off shows a ring on itself or its box instead', async () => {
  const { MapsAvailableContext } = await server.ssrLoadModule('/src/lib/mapsAvailable.ts')
  const { SearchPill } = await server.ssrLoadModule('/src/components/search/SearchPill.tsx')
  const { PlaceSearch } = await server.ssrLoadModule('/src/components/search/PlaceSearch.tsx')
  const { DirectionsFields } = await server.ssrLoadModule('/src/components/directions/DirectionsFields.tsx')
  const { BuddyPanel } = await server.ssrLoadModule('/src/components/buddy/BuddyPanel.tsx')
  const noop = () => {}
  const at = { lat: 43.4728, lng: -80.5421 }
  const place = { biasCenter: at, bounds: null, value: null, onChange: noop }
  const fields = [
    React.createElement(SearchPill, { ...place, menu: null }),
    // The shared field style, as in dialogs.
    React.createElement(PlaceSearch, { ...place, label: 'Place', placeholder: 'Place' }),
    React.createElement(DirectionsFields, {
      stops: ['start', 'one', 'two'].map((id) => ({ id, place: null })),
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
      biasCenter: at,
      bounds: null,
    }),
    // Buddy Matching: its place fields have a style of their own, its date and time the shared one.
    React.createElement(BuddyPanel, {
      origin: null,
      destination: null,
      departure: null,
      weights: null,
      biasCenter: at,
      avoidPlaces: [],
      bounds: null,
      onClose: noop,
    }),
  ]
  const ringed = (el: Element | null): boolean =>
    !!el && (/(^|\s)(focus|focus-within|has-\[input:focus\]):ring-2(\s|$)/.test(el.className) || ringed(el.parentElement))
  for (const maps of [true, false]) {
    const dom = new JSDOM(renderToStaticMarkup(React.createElement(MapsAvailableContext.Provider, { value: maps }, ...fields)))
    try {
      const plain = [...dom.window.document.querySelectorAll('[class~="focus:outline-hidden"]')]
      assert.ok(plain.length >= 5, `found ${plain.length} with Maps ${maps}`)
      // Buddy Matching's place fields, date and time are among them.
      const buddy = [...dom.window.document.querySelectorAll('section[aria-label="Buddy Matching"] input')]
      assert.ok(buddy.length >= 4, `found ${buddy.length} in Buddy Matching with Maps ${maps}`)
      assert.deepEqual(
        buddy.filter((el) => !plain.includes(el)).map((el) => el.outerHTML.slice(0, 120)),
        [],
        `Buddy Matching with Maps ${maps}`,
      )
      assert.deepEqual(
        plain.filter((el) => !ringed(el)).map((el) => el.outerHTML.slice(0, 120)),
        [],
        `with Maps ${maps}`,
      )
      // outline-none would leave them no focus indicator at all in forced colours.
      assert.equal(dom.window.document.querySelectorAll('[class*="outline-none"]').length, 0, `with Maps ${maps}`)
    } finally {
      dom.window.close()
    }
  }
})
