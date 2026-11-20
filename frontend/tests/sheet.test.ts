import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act, useState, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { createServer, type ViteDevServer } from 'vite'
import type { Snap } from '../src/lib/sheet.ts'

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  IS_REACT_ACT_ENVIRONMENT: true,
})
// jsdom has no pointer capture.
dom.window.HTMLElement.prototype.setPointerCapture = () => {}

let server: ViteDevServer
let root: Root
let BottomSheet: (props: {
  snap: Snap
  onSnapChange: (s: Snap) => void
  peek: ReactNode
  children: ReactNode
  label: string
}) => ReactNode

before(async () => {
  server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/sheet',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
  })
  ;({ BottomSheet } = await server.ssrLoadModule('/src/components/layout/BottomSheet.tsx'))
  const { createRoot } = await import('react-dom/client')
  root = createRoot(dom.window.document.getElementById('root')!)
})

after(async () => {
  await act(async () => root.unmount())
  await server.close()
  dom.window.close()
})

/** A sheet at peek; `peek` and `children` get a setter for the snap, as the planner's summary has. */
async function mountSheet(peek: (setSnap: (s: Snap) => void) => ReactNode, children: ReactNode) {
  function Sheet() {
    const [snap, setSnap] = useState<Snap>('peek')
    return React.createElement(
      BottomSheet,
      { snap, onSnapChange: setSnap, peek: peek(setSnap), label: 'Route options' },
      children,
    )
  }
  await act(async () => root.render(React.createElement(Sheet)))
}
const handle = () => dom.window.document.querySelector<HTMLElement>('section [role="button"]')!

test("the phone sheet's handle is a 44px tap area inside the sheet, and 24px when the peek summary needs the room", async () => {
  await mountSheet(() => 'Summary', 'Everything')
  const shown = () => ({
    height: [...handle().classList].find((c) => c === 'h-6' || c === 'h-11'),
    content: handle().nextElementSibling!.textContent,
  })
  // Nothing is drawn around the handle, so its tap area can't reach above the sheet onto the directions card.
  const outside = () => [...handle().classList].filter((c) => /^(before|after):/.test(c))
  const key = (k: string) =>
    act(async () => handle().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true })))
  const pointer = (type: string, clientY: number) =>
    act(async () => handle().dispatchEvent(new dom.window.PointerEvent(type, { clientY, pointerId: 1, bubbles: true })))

  assert.deepEqual(shown(), { height: 'h-6', content: 'Summary' }, 'at peek the summary keeps its room')
  // Its focus outline is drawn inside it, along the sheet's rounded top. It's rounded only while that outline shows,
  // so otherwise the corners outside the curve still take a drag.
  const top = [...handle().parentElement!.classList].find((c) => c.startsWith('rounded-t-'))
  assert.deepEqual(
    [...handle().classList].filter((c) => /rounded|outline/.test(c)).sort(),
    [`focus-visible:${top}`, 'focus-visible:-outline-offset-2'].sort(),
  )
  await key('Enter')
  assert.deepEqual(shown(), { height: 'h-11', content: 'Everything' }, 'half')
  assert.deepEqual(outside(), [])
  await key(' ')
  assert.deepEqual(shown(), { height: 'h-11', content: 'Everything' }, 'full')
  assert.deepEqual(outside(), [])
  await key('Enter')
  assert.deepEqual(shown(), { height: 'h-6', content: 'Summary' }, 'back at peek')

  // Dragging up from peek shows everything at once, and the handle grows with it, so nothing moves when it settles.
  await pointer('pointerdown', 700)
  await pointer('pointermove', 650)
  assert.deepEqual(shown(), { height: 'h-11', content: 'Everything' }, 'while dragging')
  await pointer('pointermove', 400)
  await pointer('pointerup', 400)
  assert.deepEqual(shown(), { height: 'h-11', content: 'Everything' }, 'settled at half')
  assert.equal(handle().getAttribute('aria-label'), 'Make panel bigger')
  await act(async () => root.render(null))
})

test('a touch drags the phone sheet from anywhere on it; at full height the list scrolls until it is back at its top', async () => {
  let presses = 0
  await mountSheet(
    (setSnap) => React.createElement('button', { type: 'button', onClick: () => setSnap('half') }, 'Summary'),
    React.createElement(
      'div',
      null,
      React.createElement('button', { type: 'button', onClick: () => presses++ }, 'Fastest'),
      React.createElement('div', { role: 'dialog' }, 'A menu'),
    ),
  )
  const byText = (text: string) =>
    [...dom.window.document.querySelectorAll<HTMLElement>('section *')].find(
      (el) => el.textContent === text && !el.firstElementChild,
    )!
  const size = () => handle().getAttribute('aria-label') + (handle().getAttribute('aria-expanded') === 'true' ? '' : ' (peek)')
  /** A one-finger touch event on `target`; true when the sheet took it from the page (no scrolling). */
  const touch = async (target: Element, type: 'touchstart' | 'touchmove' | 'touchend', clientY: number) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'touches', {
      value: type === 'touchend' ? [] : [{ identifier: 7, clientX: 100, clientY }],
    })
    await act(async () => target.dispatchEvent(event))
    return event.defaultPrevented
  }
  const pause = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)))
  const tap = async (target: HTMLElement) => {
    await touch(target, 'touchstart', 500)
    await touch(target, 'touchend', 500)
    await act(async () => target.click())
  }

  // From peek, up on the summary: the summary makes way for the whole list, and the drag carries on all the same.
  const summary = byText('Summary')
  await touch(summary, 'touchstart', 700)
  assert.equal(await touch(summary, 'touchmove', 690), true, 'the page doesn’t scroll instead')
  assert.equal(summary.isConnected, false, 'the summary has gone')
  await touch(summary, 'touchmove', 400)
  await pause(150) // held still before letting go: no flick
  await touch(summary, 'touchend', 400)
  assert.equal(size(), 'Make panel bigger', 'half')

  // A quick flick goes on to the next snap point, though it's nearer the last; the drag doesn't press the button it's on.
  const fastest = byText('Fastest')
  await touch(fastest, 'touchstart', 500)
  await touch(fastest, 'touchmove', 490)
  await pause(20)
  await touch(fastest, 'touchmove', 460)
  await touch(fastest, 'touchend', 460)
  assert.equal(size(), 'Make panel smaller', 'full')
  await act(async () => fastest.click())
  assert.equal(presses, 0)

  // At full height the list scrolls: up, and down too until it's back at its top.
  const list = handle().nextElementSibling!
  let scrolled = 50
  Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => scrolled })
  await touch(fastest, 'touchstart', 300)
  assert.equal(await touch(fastest, 'touchmove', 320), false, 'down, while the list is scrolled')
  await touch(fastest, 'touchend', 320)
  await touch(fastest, 'touchstart', 300)
  assert.equal(await touch(fastest, 'touchmove', 280), false, 'up')
  await touch(fastest, 'touchend', 280)
  assert.equal(size(), 'Make panel smaller')
  scrolled = 0
  await touch(fastest, 'touchstart', 300)
  assert.equal(await touch(fastest, 'touchmove', 310), true, 'down from the top')
  await touch(fastest, 'touchmove', 600)
  await pause(150)
  await touch(fastest, 'touchend', 600)
  assert.equal(size(), 'Make panel bigger', 'half again')

  // A menu in the sheet keeps its own touches.
  const menu = byText('A menu')
  await touch(menu, 'touchstart', 500)
  assert.equal(await touch(menu, 'touchmove', 300), false)
  await touch(menu, 'touchend', 300)
  assert.equal(size(), 'Make panel bigger')

  // A tap still presses what's under it.
  await pause(450)
  await tap(byText('Fastest'))
  assert.equal(presses, 1)
  await act(async () => root.render(null))
})
