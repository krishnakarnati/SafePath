/** Runtime configuration read from Vite env vars (see .env.example). */
export const env = {
  googleMapsApiKey: (import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '').trim(),
  googleMapId: (import.meta.env.VITE_GOOGLE_MAP_ID ?? '').trim() || 'DEMO_MAP_ID',
  apiUrl: ((import.meta.env.VITE_API_URL ?? '').trim() || 'http://localhost:8000').replace(/\/+$/, ''),
  useMock: (import.meta.env.VITE_USE_MOCK ?? '').trim().toLowerCase() === 'true',
} as const

export const hasMapsKey = env.googleMapsApiKey.length > 0
