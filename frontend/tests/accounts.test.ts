import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Weights } from '../src/api/types.ts'
import { parseWeights, sameWeights } from '../src/lib/preferences.ts'

const DEVICE: Weights = { lighting: 3, businesses: 0, police: 1, bars: 2 }
const ACCOUNT: Weights = { lighting: 1, businesses: 3, police: 0, bars: 0 }
const USER = '11111111-1111-1111-1111-111111111111'

test('stored or account weights are used only when they are a full set of 0–3 steps', () => {
  assert.deepEqual(parseWeights(DEVICE), DEVICE)
  assert.deepEqual(parseWeights({ ...DEVICE, extra: 9 }), DEVICE)
  for (const bad of [null, {}, '[]', { ...DEVICE, bars: 4 }, { ...DEVICE, police: 1.5 }, { ...DEVICE, lighting: '2' }]) {
    assert.equal(parseWeights(bad), null)
  }
  assert.ok(sameWeights(DEVICE, { ...DEVICE }))
  assert.ok(sameWeights(null, null))
  assert.ok(!sameWeights(DEVICE, null))
  assert.ok(!sameWeights(DEVICE, ACCOUNT))
})

/** Just enough of the Supabase client for user_preferences: one read, and upserts. */
function fakeClient(row: { weights: unknown } | null, { failSaves = false } = {}) {
  const upserts: { user_id: string; weights: unknown }[] = []
  const client = {
    from: (table: string) => {
      assert.equal(table, 'user_preferences')
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
        upsert: async (value: { user_id: string; weights: unknown }) => {
          upserts.push(value)
          return { error: failSaves ? { message: 'offline' } : null }
        },
      }
    },
  }
  return { client: client as unknown as SupabaseClient, upserts }
}

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))

test('account preferences sync', async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const { useAccountPreferences } = await import('../src/hooks/useAccountPreferences.ts')

  // What the harness last rendered, published from an effect for the assertions below.
  const view = { weights: null as Weights | null, status: '', set: null as ((w: Weights | null) => void) | null }
  function Harness({
    client,
    userId,
    initial,
  }: {
    client: SupabaseClient | null
    userId: string | null
    initial: Weights | null
  }) {
    const [weights, setWeights] = React.useState<Weights | null>(initial)
    const status = useAccountPreferences(client, userId, weights, setWeights)
    React.useEffect(() => {
      Object.assign(view, { status, weights, set: setWeights })
    }, [status, weights])
    return null
  }
  const mount = async (client: SupabaseClient | null, userId: string | null, initial: Weights | null = DEVICE) => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(React.createElement(Harness, { client, userId, initial })))
    await wait(20)
    return root
  }

  try {
    await t.test('signed out: nothing is read or written', async () => {
      const { client, upserts } = fakeClient({ weights: ACCOUNT })
      const root = await mount(client, null)
      assert.equal(view.status, 'off')
      assert.deepEqual(view.weights, DEVICE)
      assert.equal(upserts.length, 0)
      await act(async () => root.unmount())
    })

    await t.test('preferences already in the account win over this device', async () => {
      const { client, upserts } = fakeClient({ weights: ACCOUNT })
      const root = await mount(client, USER)
      assert.equal(view.status, 'saved')
      assert.deepEqual(view.weights, ACCOUNT)
      await wait(1000)
      assert.equal(upserts.length, 0, 'loading the account must not write it back')
      await act(async () => root.unmount())
    })

    await t.test('an account saved with the defaults ({}) brings the defaults back', async () => {
      const { client } = fakeClient({ weights: {} })
      const root = await mount(client, USER)
      assert.equal(view.weights, null)
      await act(async () => root.unmount())
    })

    await t.test('first sign-in carries this device over, then changes are saved once after a pause', async () => {
      const { client, upserts } = fakeClient(null)
      const root = await mount(client, USER)
      assert.equal(view.status, 'saved')
      assert.deepEqual(upserts, [{ user_id: USER, weights: DEVICE, updated_at: upserts[0]?.updated_at }])
      await act(async () => view.set!({ ...DEVICE, bars: 0 }))
      await act(async () => view.set!({ ...DEVICE, bars: 1 }))
      await wait(300)
      assert.equal(upserts.length, 1, 'quick taps wait for the pause')
      await wait(800)
      assert.equal(upserts.length, 2)
      assert.deepEqual(upserts[1].weights, { ...DEVICE, bars: 1 })
      assert.equal(view.status, 'saved')
      await act(async () => view.set!(null))
      await wait(1000)
      assert.deepEqual(upserts[2].weights, {}, 'the defaults are stored as {}')
      await act(async () => root.unmount())
    })

    await t.test('a failed save shows an error and waits for the next change instead of retrying in a loop', async () => {
      const { client, upserts } = fakeClient({ weights: ACCOUNT }, { failSaves: true })
      const root = await mount(client, USER)
      await act(async () => view.set!(DEVICE))
      await wait(2600)
      assert.equal(view.status, 'error')
      assert.equal(upserts.length, 1)
      await act(async () => view.set!({ ...DEVICE, bars: 0 }))
      await wait(1000)
      assert.equal(upserts.length, 2)
      await act(async () => root.unmount())
    })
  } finally {
    dom.window.close()
  }
})
