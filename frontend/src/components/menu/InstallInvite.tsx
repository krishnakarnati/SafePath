import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { inAppBrowser, installPlatform, useInstall } from '../../hooks/useInstall'
import { track } from '../../lib/analytics'
import { INVITE_AGAIN_AFTER, inviteDue, notePlanned, noteInvited, storedInvite } from '../../lib/installInvite'
import { btnText, iconButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'
import { InstallSheet } from './InstallSheet'

/**
 * Phone, in a browser tab: once this device has had routes, a card under the search bar offers to install SafePath,
 * with Chrome's own prompt where it offers one and the steps everywhere else. Nothing shows before the first route
 * (#29). Closed or used, it comes back once, two weeks later; the ⋯ menu's "Install SafePath" stays.
 */
export function InstallInvite({ planned, hidden }: { planned: boolean; hidden: boolean }) {
  const { installed, canPrompt, install } = useInstall()
  const [stored, setRecord] = useState(storedInvite)
  // Routes count for the rest of this visit once they've shown (closing directions clears them), and storage keeps it
  // for later visits.
  const [hadRoutes, setHadRoutes] = useState(false)
  if (planned && !hadRoutes) setHadRoutes(true)
  const record = planned || hadRoutes ? { ...stored, planned: true } : stored
  const [now, setNow] = useState(() => Date.now())
  const [steps, setSteps] = useState(false)
  useEffect(() => {
    if (planned) notePlanned()
  }, [planned])
  // A tab can stay open for days: look again when it's back in view, and when the two weeks run out while it's open.
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  const again = record.shown === 1 ? record.last + INVITE_AGAIN_AFTER : null
  useEffect(() => {
    if (again === null || again <= now) return
    // From the time it is, not `now`, which can be older: closing the card an hour after the page opened doesn't move
    // `now`. Timers can't wait longer than about 24.8 days; a shorter wait just checks again then.
    const wait = Math.max(0, again - Date.now())
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(wait, 2 ** 31 - 1))
    return () => window.clearTimeout(timer)
  }, [again, now])

  const platform = installPlatform(navigator.userAgent, navigator.maxTouchPoints)
  // Chrome on Android offers its prompt only while SafePath isn't installed, so without one it may well be installed
  // already. A browser inside another app never offers one: its steps start with opening Chrome.
  const offered = canPrompt || platform !== 'android' || inAppBrowser(navigator.userAgent)
  const show = !hidden && !installed && platform !== 'other' && offered && inviteDue(record, now)

  return (
    <>
      {show && (
        <section
          aria-labelledby="install-invite-title"
          className="pointer-events-auto flex items-center gap-2 rounded-2xl bg-surface py-1.5 pr-1 pl-3 text-fg shadow-float"
        >
          <img src="/icons/icon-192.png" alt="" className="hidden size-9 shrink-0 rounded-[10px] min-[360px]:block" />
          <p className="min-w-0 flex-1 text-[13px] leading-snug text-muted">
            <span id="install-invite-title" className="block text-[15px] font-semibold text-fg">
              Install SafePath
            </span>
            Open it from your home screen, like an app.
          </p>
          <button
            type="button"
            className={btnText}
            onClick={() => {
              setRecord(noteInvited(record, Date.now()))
              track('install-open')
              // Chrome's own prompt when it has offered one; otherwise the steps for this browser.
              if (canPrompt) void install().catch(() => setSteps(true))
              else setSteps(true)
            }}
          >
            Install
          </button>
          <button
            type="button"
            className={iconButton}
            aria-label="Not now"
            onClick={() => setRecord(noteInvited(record, Date.now()))}
          >
            <Icon name="close" size={20} />
          </button>
        </section>
      )}
      {/* In <body>, so the sheet doesn't inherit styles from the overlay the card sits in. */}
      {createPortal(<InstallSheet open={steps} onClose={() => setSteps(false)} />, document.body)}
    </>
  )
}
