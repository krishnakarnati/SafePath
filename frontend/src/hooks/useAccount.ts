import type { User } from '@supabase/supabase-js'
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

export interface AccountUser {
  id: string
  email: string | null
  /** From the Google profile, shown in the app only; never copied into our tables. */
  name: string | null
  /** Google profile picture URL, loaded from Google when shown. */
  avatarUrl: string | null
}

export interface Account {
  /** False when sign-in is not configured (no Supabase settings). */
  available: boolean
  /** False until the saved session has been checked. */
  ready: boolean
  user: AccountUser | null
  error: string | null
  signIn: () => void
  signOut: () => void
  /** Deletes the account and everything saved to it; throws if the server refuses. */
  deleteAccount: () => Promise<void>
}

function toAccountUser(user: User | null | undefined): AccountUser | null {
  if (!user) return null
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>
  const text = (...keys: string[]) => {
    for (const k of keys) if (typeof meta[k] === 'string' && meta[k]) return meta[k] as string
    return null
  }
  const avatar = text('avatar_url', 'picture')
  return {
    id: user.id,
    email: user.email ?? null,
    name: text('full_name', 'name'),
    avatarUrl: avatar?.startsWith('https://') ? avatar : null,
  }
}

/** Optional Google sign-in through Supabase Auth. The app works the same signed out. */
export function useAccount(): Account {
  const [ready, setReady] = useState(!supabase)
  const [user, setUser] = useState<AccountUser | null>(null)
  // Google sends people back with ?error=… when they cancel or the app refuses them.
  const [error, setError] = useState<string | null>(() => {
    if (!supabase) return null
    const params = new URLSearchParams(window.location.search)
    const denied = params.get('error_description') ?? params.get('error')
    return denied ? `Sign-in didn't finish: ${denied}` : null
  })

  useEffect(() => {
    if (!supabase) return
    const params = new URLSearchParams(window.location.search)
    if (params.has('error') || params.has('error_description')) {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash)
    }
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser((prev) => {
        const next = toAccountUser(session?.user)
        return prev?.id === next?.id && prev?.email === next?.email && prev?.avatarUrl === next?.avatarUrl ? prev : next
      })
      setReady(true)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  const signIn = useCallback(() => {
    if (!supabase) return
    setError(null)
    void supabase.auth
      .signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin + window.location.pathname,
          queryParams: { prompt: 'select_account' },
        },
      })
      .then(({ error: e }) => {
        if (e) setError("Couldn't start Google sign-in. Please try again.")
      })
  }, [])

  const signOut = useCallback(() => {
    if (!supabase) return
    void supabase.auth.signOut({ scope: 'local' })
  }, [])

  const deleteAccount = useCallback(async () => {
    if (!supabase) return
    const { error: e } = await supabase.rpc('delete_my_account')
    if (e) throw new Error(e.message)
    // The account is gone, so only the session on this device is left to clear.
    await supabase.auth.signOut({ scope: 'local' })
  }, [])

  return { available: supabase !== null, ready, user, error, signIn, signOut, deleteAccount }
}
