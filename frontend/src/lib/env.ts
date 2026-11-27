/** Runtime configuration read from Vite env vars (see .env.example). */
export const env = {
  googleMapsApiKey: (import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '').trim(),
  googleMapId: (import.meta.env.VITE_GOOGLE_MAP_ID ?? '').trim() || 'DEMO_MAP_ID',
  apiUrl: ((import.meta.env.VITE_API_URL ?? '').trim() || 'http://localhost:8000').replace(/\/+$/, ''),
  useMock: (import.meta.env.VITE_USE_MOCK ?? '').trim().toLowerCase() === 'true',
  supabaseUrl: (import.meta.env.VITE_SUPABASE_URL ?? '').trim().replace(/\/+$/, ''),
  supabaseKey: (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim(),
  analyticsUrl: (import.meta.env.VITE_ANALYTICS_URL ?? '').trim(),
  analyticsScript: (import.meta.env.VITE_ANALYTICS_SCRIPT ?? '').trim(),
} as const

export const hasMapsKey = env.googleMapsApiKey.length > 0
/** Accounts are optional: without Supabase settings the app runs signed-out only. */
export const hasAccounts = env.supabaseUrl.length > 0 && env.supabaseKey.length > 0
