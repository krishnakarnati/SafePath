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
 */
export function useAccountPreferences(
  client: SupabaseClient | null,
  userId: string | null,
  weights: Weights | null,
  apply: (w: Weights | null) => void,
): SyncStatus {
  // Status of the last account operation, tagged with the account it belongs to.
  const [result, setResult] = useState<{ userId: string; status: SyncStatus; loads: number } | null>(null)
  const weightsRef = useRef(weights)
  const applyRef = useRef(apply)
  // What the account holds right now; undefined until the account has been read.
  const saved = useRef<Weights | null | undefined>(undefined)

  useEffect(() => {
    weightsRef.current = weights
    applyRef.current = apply
  })

  useEffect(() => {
    saved.current = undefined
    if (!client || !userId) return
    let cancelled = false
    const settle = (status: SyncStatus) =>
      setResult((prev) => ({ userId, status, loads: (prev?.loads ?? 0) + (status === 'saved' ? 1 : 0) }))
    void (async () => {
      const { data, error } = await client.from('user_preferences').select('weights').eq('user_id', userId).maybeSingle()
      if (cancelled) return
      if (error) return settle('error')
      if (data) {
        const fromAccount = parseWeights(data.weights)
        saved.current = fromAccount
        applyRef.current(fromAccount)
        return settle('saved')
      }
      const fromDevice = weightsRef.current
      const { error: saveError } = await client
        .from('user_preferences')
        .upsert({ user_id: userId, weights: fromDevice ?? {}, updated_at: new Date().toISOString() })
      if (cancelled) return
      if (saveError) return settle('error')
      saved.current = fromDevice
      settle('saved')
    })()
    return () => {
      cancelled = true
    }
  }, [client, userId])

  // `loads` changes once the account has been read, so changes made while it loaded get saved too.
  // A failed save is retried on the next change, not in a loop.
  const loads = result?.userId === userId ? result.loads : 0
  useEffect(() => {
    if (!client || !userId || saved.current === undefined || sameWeights(weights, saved.current)) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      setResult({ userId, status: 'saving', loads })
      void client
        .from('user_preferences')
        .upsert({ user_id: userId, weights: weights ?? {}, updated_at: new Date().toISOString() })
        .then(({ error }) => {
          if (cancelled) return
          if (!error) saved.current = weights
          setResult({ userId, status: error ? 'error' : 'saved', loads })
        })
    }, SAVE_DELAY_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [client, userId, weights, loads])

  if (!client || !userId) return 'off'
  return result?.userId === userId ? result.status : 'loading'
}
