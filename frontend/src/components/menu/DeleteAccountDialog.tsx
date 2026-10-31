import { useState } from 'react'
import { btnSecondary } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'

const btnDanger =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-danger px-5 text-[15px] font-semibold text-white transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45'

/** Confirms, then permanently deletes the signed-in account and the preferences saved to it. */
export function DeleteAccountDialog({
  open,
  email,
  onClose,
  onConfirm,
}: {
  open: boolean
  email: string | null
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const close = () => {
    if (busy) return
    setError(null)
    setDone(false)
    onClose()
  }

  return (
    <Dialog open={open} onClose={close} dismissible={!busy} title={done ? 'Account deleted' : 'Delete your account?'}>
      {done ? (
        <div className="space-y-4 text-[15px] leading-relaxed">
          <p className="text-muted">
            Your account and the preferences saved to it are gone. You can keep using SafePath without an account.
          </p>
          <div className="flex justify-end">
            <button type="button" className={btnSecondary} onClick={close}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4 text-[15px] leading-relaxed">
          <p className="text-muted">
            This permanently deletes {email ? <strong className="text-fg">{email}</strong> : 'your account'} and the preferences
            saved to it. It can&apos;t be undone.
          </p>
          <p className="text-muted">
            Settings on this device stay until you clear them. Ratings and reports you sent use an anonymous device ID and were
            never linked to your account.
          </p>
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={btnSecondary} onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className={btnDanger}
              disabled={busy}
              onClick={() => {
                setBusy(true)
                setError(null)
                onConfirm()
                  .then(() => setDone(true))
                  .catch(() => setError("Couldn't delete your account. Check your connection and try again."))
                  .finally(() => setBusy(false))
              }}
            >
              {busy ? 'Deleting…' : 'Delete account'}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
