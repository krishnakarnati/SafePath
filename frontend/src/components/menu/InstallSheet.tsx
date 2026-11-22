import { inAppBrowser, installPlatform, type InstallPlatform } from '../../hooks/useInstall'
import { btnPrimary } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'

type Guide = Exclude<InstallPlatform, 'other'>

/** `missing`: a view of Safari or Chrome inside another app looks like the browser itself, but can't add to the home screen. */
const GUIDES: Record<Guide, { title: string; steps: string[]; missing?: string }> = {
  'ios-safari': {
    title: 'iPhone or iPad with Safari',
    steps: [
      'Tap Share. In iOS 26 it can be inside the ⋯ menu.',
      'Tap Add to Home Screen.',
      'Keep Open as Web App on, then tap Add.',
    ],
    missing: 'No Add to Home Screen? This page may be open inside another app: open it in Safari first.',
  },
  'ios-other': {
    title: 'iPhone or iPad with another browser',
    steps: ['Tap Share.', 'Tap Add to Home Screen.'],
  },
  android: {
    title: 'Android with Chrome',
    steps: ['Tap the ⋮ menu.', 'Tap Install app (or Add to Home screen).'],
    missing: 'No Install app? This page may be open inside another app: tap Open in Chrome first.',
  },
  'android-other': {
    title: 'Android with another browser',
    steps: ["Open the browser's menu.", 'Tap Install or Add to Home screen.'],
  },
}

/** Steps for adding SafePath to the home screen where the app can't show an install prompt itself. */
export function InstallSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const platform = installPlatform(navigator.userAgent, navigator.maxTouchPoints)
  const android = platform === 'android' || platform === 'android-other'
  const inApp = inAppBrowser(navigator.userAgent)
  const browser = android ? 'Chrome' : 'Safari'
  // On a computer, or a browser we don't recognise, show the steps for each kind of phone.
  const guides = platform === 'other' ? (Object.keys(GUIDES) as Guide[]) : [platform]
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Install SafePath"
      description="Add it to your home screen and open it like any app."
    >
      <div className="space-y-4 text-[15px] leading-relaxed">
        {inApp && (
          <p className="font-medium">
            Open this page in {browser} first (in this app’s menu, look for Open in {browser} or Open in browser), then:
          </p>
        )}
        {guides.map((key) => (
          <section key={key}>
            <h3 className="mb-1 font-semibold">{GUIDES[key].title}</h3>
            <ol className="list-decimal space-y-0.5 pl-5 text-muted">
              {GUIDES[key].steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            {/* Not for a known in-app browser, whose line above says this already, nor on a computer showing each phone. */}
            {GUIDES[key].missing && !inApp && platform !== 'other' && <p className="mt-1 text-muted">{GUIDES[key].missing}</p>}
          </section>
        ))}
        {/* Once SafePath is installed, an Android browser's menu can offer to open it instead, and this tab can't tell. */}
        {(android || platform === 'other') && (
          <p className="text-muted">Already installed? Open SafePath from your home screen.</p>
        )}
        {/* Android's installed app shares its browser's storage; on iOS it starts with its own. */}
        {!android && (
          <p className="text-muted">On iPhone and iPad, the installed app keeps its own settings, separate from the browser.</p>
        )}
        <div className="flex justify-end">
          <button type="button" className={btnPrimary} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Dialog>
  )
}
