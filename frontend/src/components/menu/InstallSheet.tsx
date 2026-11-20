import { inAppBrowser, installPlatform, type InstallPlatform } from '../../hooks/useInstall'
import { btnPrimary } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'

type Guide = Exclude<InstallPlatform, 'other'>

const GUIDES: Record<Guide, { title: string; steps: string[] }> = {
  'ios-safari': {
    title: 'iPhone or iPad with Safari',
    steps: [
      'Tap Share. In iOS 26 it can be inside the ⋯ menu.',
      'Tap Add to Home Screen.',
      'Keep Open as Web App on, then tap Add.',
    ],
  },
  'ios-other': {
    title: 'iPhone or iPad with another browser',
    steps: ['Tap Share.', 'Tap Add to Home Screen.'],
  },
  android: {
    title: 'Android with Chrome',
    steps: ['Tap the ⋮ menu.', 'Tap Install app (or Add to Home screen).'],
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
        {inAppBrowser(navigator.userAgent) && (
          <p className="font-medium">Open this page in {android ? 'Chrome' : 'Safari'} first, then:</p>
        )}
        {guides.map((key) => (
          <section key={key}>
            <h3 className="mb-1 font-semibold">{GUIDES[key].title}</h3>
            <ol className="list-decimal space-y-0.5 pl-5 text-muted">
              {GUIDES[key].steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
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
