import { env } from './env'

export type AnalyticsEvent =
  | 'open-installed'
  | 'open-browser'
  | 'route-walking'
  | 'route-cycling'
  | 'voice'
  | 'install-open'
  | 'buddy-open'
  | 'study-open'

declare global {
  interface Window {
    goatcounter?: { count?: (vars: { path: string; title?: string; event?: boolean }) => void }
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', ''])
let queued: AnalyticsEvent[] | null = null

function enabled(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(env.analyticsUrl && env.analyticsScript) &&
    !env.useMock &&
    !LOCAL_HOSTS.has(window.location.hostname)
  )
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

export function startAnalytics(): void {
  if (!enabled() || document.querySelector('script[data-goatcounter]')) return
  queued = []
  const script = document.createElement('script')
  script.async = true
  script.src = env.analyticsScript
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
  track(installedApp() ? 'open-installed' : 'open-browser')
}
