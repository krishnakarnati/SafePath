import { env } from './env'
import { supabase } from './supabase'

export type AnalyticsEvent =
  'open-installed' | 'open-browser' | 'route-walking' | 'route-cycling' | 'voice' | 'install-open' | 'buddy-open' | 'study-open'

// Pinned and integrity-checked: the script runs in this page, which holds the signed-in session.
const SCRIPT = 'https://gc.zgo.at/count.v5.js'
const INTEGRITY = 'sha384-atnOLvQb9t+jTSipvd75X2yginT4PjVbqDdlJAmxMm+wYElFmeR6EmLP5bYeoRVQ'

declare global {
  interface Window {
    goatcounter?: { path?: string; count?: (vars: { path: string; title?: string; event?: boolean }) => void }
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', ''])
let queued: AnalyticsEvent[] | null = null

function enabled(): boolean {
  return typeof window !== 'undefined' && Boolean(env.analyticsUrl) && !env.useMock && !LOCAL_HOSTS.has(window.location.hostname)
}

function send(name: AnalyticsEvent) {
  try {
    window.goatcounter?.count?.({ path: name, title: name, event: true })
  } catch {
    // never break the app
  }
}

export function track(name: AnalyticsEvent): void {
  if (!enabled()) return
  if (queued) queued.push(name)
  else send(name)
}

function installedApp(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

function load() {
  // Never the query: a sign-in's one-time code can be in it.
  window.goatcounter = { path: window.location.pathname }
  const script = document.createElement('script')
  script.async = true
  script.src = SCRIPT
  script.integrity = INTEGRITY
  script.crossOrigin = 'anonymous'
  script.dataset.goatcounter = env.analyticsUrl
  script.onload = () => {
    const pending = queued ?? []
    queued = null
    pending.forEach(send)
  }
  script.onerror = () => {
    queued = null
  }
  document.head.appendChild(script)
}

export function startAnalytics(): void {
  if (!enabled() || document.querySelector('script[data-goatcounter]')) return
  queued = []
  track(installedApp() ? 'open-installed' : 'open-browser')
  // Wait until sign-in has taken its code out of the address: the script sends the query with every count.
  if (!supabase) return load()
  supabase.auth
    .initialize()
    .catch(() => undefined)
    .then(() => {
      if (new URLSearchParams(window.location.search).has('code')) queued = null
      else load()
    })
}
