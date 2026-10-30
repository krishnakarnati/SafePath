import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { env, hasAccounts } from './env'

/**
 * Supabase client for optional accounts, or null when sign-in is not configured. Uses the
 * publishable key only; row-level security limits every account to its own rows. PKCE keeps the
 * Google sign-in code exchange in this browser.
 */
export const supabase: SupabaseClient | null = hasAccounts
  ? createClient(env.supabaseUrl, env.supabaseKey, {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    })
  : null
