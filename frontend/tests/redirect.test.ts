import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// The redirect script at the top of index.html, run as the browser would, with the build's VITE_CANONICAL_ORIGIN.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((m) => m[1])
  .find((s) => s.includes('VITE_CANONICAL_ORIGIN'))!

function visit(address: string, canonical?: string): string | null {
  const url = new URL(address)
  let movedTo: string | null = null
  const location = {
    origin: url.origin,
    hostname: url.hostname,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    replace: (to: string) => {
      movedTo = to
    },
  }
  // Vite replaces %VITE_CANONICAL_ORIGIN% at build time and leaves it as is when the variable isn't set.
  const code = canonical === undefined ? script : script.replace('%VITE_CANONICAL_ORIGIN%', canonical)
  new Function('window', code)({ location })
  return movedTo
}

test('the old Render address moves to the main domain, keeping where people were going', () => {
  const main = 'https://safepathmaps.ca'
  assert.equal(visit('https://safepath-web.onrender.com/', main), 'https://safepathmaps.ca/')
  assert.equal(visit('https://safepath-web.onrender.com/study', main), 'https://safepathmaps.ca/study')
  assert.equal(visit('https://safepath-web.onrender.com/?ref=nfc#/study', main), 'https://safepathmaps.ca/?ref=nfc#/study')
  assert.equal(visit('https://safepath-web.onrender.com/', `${main}/`), 'https://safepathmaps.ca/', 'a trailing slash is fine')
})

test('nothing moves unless the main domain is set and the page is on the old address', () => {
  assert.equal(visit('https://safepath-web.onrender.com/'), null, 'off while VITE_CANONICAL_ORIGIN is unset')
  assert.equal(visit('https://safepath-web.onrender.com/', ''), null)
  assert.equal(visit('https://safepath-web.onrender.com/', 'http://safepathmaps.ca'), null, 'never to a non-https address')
  assert.equal(visit('https://safepath-web.onrender.com/', 'not a url'), null)
  assert.equal(visit('https://safepathmaps.ca/', 'https://safepathmaps.ca'), null, 'already there: no loop')
  assert.equal(visit('https://www.safepathmaps.ca/', 'https://safepathmaps.ca'), null, 'other addresses are left alone')
  assert.equal(visit('http://localhost:5173/', 'https://safepathmaps.ca'), null, 'local development')
})
