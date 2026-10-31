import type { SupabaseClient } from '@supabase/supabase-js'
import { useEffect, useRef, useState } from 'react'
import type { Weights } from '../api/types'
import { parseWeights, sameWeights } from '../lib/preferences'

export type SyncStatus = 'off' | 'loading' | 'saving' | 'saved' | 'error'

const SAVE_DELAY_MS = 800

/**
 * Keeps comfort preferences in the signed-in account. On sign-in, preferences already saved to
 * the account win; a first sign-in carries this device's preferences over to the new account.
 * After that, every change is saved (debounced). `null` weights mean the defaults and are stored
 * as `{}`.
 *
 * Requests go one at a time and each save sends the latest selection, so an older value can never
 * land after a newer one. If the account can't be read, it is read again on the next change or
 * when the browser comes back online, before anything is saved over it.
 */
export function useAccountPreferences(
  client: SupabaseClient | null,
  userId: string | null,
  weights: Weights | null,
  apply: (w: Weights | null) => void,
): SyncStatus {
  // Status of the last account operation, tagged with the account it belongs to.
  const [result, setResult] = useState<{ userId: string; status: SyncStatus } | null>(null)
  const weightsRef = useRef(weights)
  const applyRef = useRef(apply)
  // Tells the signed-in account's sync about a change; null when signed out.
  const changed = useRef<(() => void) | null>(null)

  useEffect(() => {
    weightsRef.current = weights
    applyRef.current = apply
  })

  useEffect(() => {
    if (!client || !userId) return
    let stopped = false
    // What the account holds; undefined until it has been read.
    let saved: Weights | null | undefined
    let busy = false
    // A change came in while a request was running.
    let again = false
    let timer: number | undefined
    const settle = (status: SyncStatus) => {
      if (!stopped) setResult({ userId, status })
    }
    const write = (w: Weights | null) =>
      client.from('user_preferences').upsert({ user_id: userId, weights: w ?? {}, updated_at: new Date().toISOString() })

    // Returns true when the account's own preferences were applied.
    const load = async (): Promise<boolean> => {
      const { data, error } = await client.from('user_preferences').select('weights').eq('user_id', userId).maybeSingle()
      if (stopped) return false
      if (error) {
        settle('error')
        return false
      }
      if (data) {
        saved = parseWeights(data.weights)
        applyRef.current(saved)
        settle('saved')
        return true
      }
      const fromDevice = weightsRef.current
      const { error: saveError } = await write(fromDevice)
      if (stopped) return false
      if (saveError) {
        settle('error')
        return false
      }
      saved = fromDevice
      settle('saved')
      return false
    }

    const run = async () => {
      if (busy) {
        again = true
        return
      }
      busy = true
      try {
        do {
          again = false
          if (saved === undefined) {
            // Anything chosen before the account was read gives way to what it holds.
            if (await load()) again = false
          } else if (sameWeights(weightsRef.current, saved)) {
            settle('saved')
          } else {
            const latest = weightsRef.current
            settle('saving')
            const { error } = await write(latest)
            if (stopped) return
            if (error) {
              // Retried when something changes, not in a loop.
              settle('error')
            } else {
              saved = latest
              again = true // settles, or sends what changed meanwhile
            }
          }
        } while (again && !stopped)
      } finally {
        busy = false
      }
    }

    const retry = () => void run()
    changed.current = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(retry, SAVE_DELAY_MS)
    }
    window.addEventListener('online', retry)
    void run()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      window.removeEventListener('online', retry)
      changed.current = null
    }
  }, [client, userId])

  useEffect(() => {
    changed.current?.()
  }, [weights])

  if (!client || !userId) return 'off'
  return result?.userId === userId ? result.status : 'loading'
}
