import { DISCLAIMER_LINE } from '../directions/DisclaimerLine'
import { Logo } from '../layout/Logo'
import { btnPrimary } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'

interface AboutDialogProps {
  open: boolean
  onClose: () => void
  disclaimer?: string
  attribution: string[]
}

const OSM_CREDIT = '© OpenStreetMap contributors'

/** Full disclaimer, data sources and licences (kept out of the main UI). */
export function AboutDialog({ open, onClose, disclaimer, attribution }: AboutDialogProps) {
  const sources = Array.from(new Set([OSM_CREDIT, ...attribution]))
  return (
    <Dialog open={open} onClose={onClose} title="About SafePath">
      <div className="space-y-4 text-[15px] leading-relaxed">
        <div className="flex items-center gap-3">
          <Logo size={40} />
          <p className="text-muted">
            Walking directions for Kitchener, Waterloo and Cambridge that favour streets likely to feel more comfortable.
          </p>
        </div>
        <section>
          <h3 className="mb-1 font-semibold">Please note</h3>
          <p className="text-muted">{DISCLAIMER_LINE}</p>
          {disclaimer && <p className="mt-1 text-muted">{disclaimer}</p>}
          <p className="mt-1 text-muted">
            Comfort is estimated from mapped streetlights, opening hours and late-night bar areas. Most light poles outside
            Kitchener aren&apos;t mapped yet, so a street without mapped poles is not necessarily dark.
          </p>
        </section>
        <section>
          <h3 className="mb-1 font-semibold">Data sources &amp; licences</h3>
          <ul className="list-disc space-y-0.5 pl-5 text-muted">
            {sources.map((s) => (
              <li key={s}>
                {/* On a phone the map's own credit folds away, so this is where OpenStreetMap's licence is linked. */}
                {s === OSM_CREDIT ? (
                  <a
                    href="https://www.openstreetmap.org/copyright"
                    target="_blank"
                    rel="noopener"
                    className="text-accent-strong underline"
                  >
                    {s}
                  </a>
                ) : (
                  s
                )}
              </li>
            ))}
            <li>Map and place details: Google Maps Platform. Place details are fetched live and never stored.</li>
          </ul>
        </section>
        <section>
          <h3 className="mb-1 font-semibold">Privacy</h3>
          <p className="text-muted">
            Your choices stay on this device. If you sign in, only your comfort preferences are saved to your account. Ratings and
            reports are sent with an anonymous random ID, never your name, account or location history. See the{' '}
            <a href="/privacy.html" target="_blank" rel="noopener" className="text-accent-strong underline">
              privacy policy
            </a>
            .
          </p>
        </section>
        <div className="flex justify-end">
          <button type="button" className={btnPrimary} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Dialog>
  )
}
