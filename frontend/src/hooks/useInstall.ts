import { useSyncExternalStore } from 'react'
import { useMediaQuery } from './useMediaQuery'

/** Chrome's install prompt event (Android and desktop); TypeScript's DOM types don't include it. */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<unknown>
}

/** Which install steps fit this browser: Safari or another on iPhone or iPad, Chrome or another on Android, or unknown. */
export type InstallPlatform = 'ios-safari' | 'ios-other' | 'android' | 'android-other' | 'other'

export function installPlatform(userAgent: string, maxTouchPoints = 0): InstallPlatform {
  // iPads ask for desktop sites and then say they're a Mac, but Macs have no touch screen.
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) {
    // Chrome, Edge, Firefox, Opera and DuckDuckGo name themselves; the rest look like Safari.
    return /CriOS|EdgiOS|FxiOS|OPT\/|Ddg\//.test(userAgent) ? 'ios-other' : 'ios-safari'
  }
  if (!/Android/.test(userAgent)) return 'other'
  // Samsung Internet, Firefox, Edge, Opera and DuckDuckGo name themselves; the rest, in-app browsers too, look like Chrome.
  return /SamsungBrowser\/|Firefox\/|EdgA\/|OPR\/|DuckDuckGo\//.test(userAgent) ? 'android-other' : 'android'
}

/**
 * A browser inside another app: it can't add to the home screen (on iOS only real browsers can). WeChat, Instagram,
 * Facebook and Messenger, Threads (Barcelona), TikTok (musical_ly, trill_, Bytedance), Snapchat, LinkedIn, Pinterest,
 * X, LINE, the Google app, WhatsApp's link viewer and Android web views say so in their user agent; Telegram's says
 * nothing, only the bridge it adds to the page does. A view of Safari or Chrome inside an app can't be told apart.
 */
export function inAppBrowser(userAgent: string, page: object = globalThis): boolean {
  return (
    /MicroMessenger\/|FBAN|FBAV|FB_IAB|MetaIAB|Instagram|Barcelona|musical_ly|trill_|BytedanceWebview|Snapchat|LinkedInApp|Pinterest\/|Twitter for iPhone|TwitterAndroid|GSA\/|Line\/|WAiOS\/|WA4A\/|; wv\)/.test(
      userAgent,
    ) ||
    'TelegramWebview' in page ||
    'TelegramWebviewProxy' in page
  )
}

/** Chrome's prompt until it's shown (each one can be shown only once), and whether this tab installed SafePath. */
let state: { event: InstallPromptEvent | null; installedHere: boolean } = { event: null, installedHere: false }
const listeners = new Set<() => void>()

function update(next: Partial<typeof state>) {
  state = { ...state, ...next }
  listeners.forEach((onChange) => onChange())
}

// Listen from the start: Chrome can offer its prompt before the menu has mounted.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    // Nothing shows on its own on first open (#29): the menu's "Install SafePath" shows it instead, and so does the
    // invitation a phone gets after its first routes (InstallInvite).
    e.preventDefault()
    update({ event: e as InstallPromptEvent })
  })
  // The tab SafePath was installed from stays a browser tab.
  window.addEventListener('appinstalled', () => update({ event: null, installedHere: true }))
}

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

/** Shows Chrome's saved prompt; does nothing when there is none. */
async function install(): Promise<void> {
  const { event } = state
  if (!event) return
  update({ event: null })
  await event.prompt()
}

export interface InstallState {
  /** SafePath runs as an installed app, not in a browser tab (or was just installed from this one). */
  installed: boolean
  /** Chrome offered its install prompt, so `install()` can show it. */
  canPrompt: boolean
  install: () => Promise<void>
}

/** Installing SafePath: Chrome's own prompt where it offers one; other browsers only have steps to follow. */
export function useInstall(): InstallState {
  const { event, installedHere } = useSyncExternalStore(subscribe, () => state)
  const standalone = useMediaQuery('(display-mode: standalone)')
  // Safari's own flag for an app opened from the iPhone or iPad Home Screen.
  const homeScreen = (navigator as Navigator & { standalone?: boolean }).standalone === true
  return { installed: standalone || homeScreen || installedHere, canPrompt: event !== null, install }
}
