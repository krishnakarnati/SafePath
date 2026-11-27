import { useId, useState } from 'react'
import type { Account, AccountUser } from '../../hooks/useAccount'
import type { SyncStatus } from '../../hooks/useAccountPreferences'
import { menuItem } from '../ui/buttons'
import { Icon } from '../ui/Icon'
import { Popover } from '../ui/Popover'

const STATUS: Record<SyncStatus, string> = {
  off: '',
  loading: 'Loading your preferences…',
  saving: 'Saving…',
  saved: 'Preferences saved to your account',
  error: "Couldn't reach your account. Changes stay on this device.",
}

/** Google "G" mark, drawn inline so sign-in needs no extra request. */
function GoogleMark() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48">
      <path
        fill="#EA4335"
        d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.2l7.9 6.2C12.5 13.6 17.8 9.5 24 9.5Z"
      />
      <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 7l7.4 5.8c4.3-4 6.9-9.9 6.9-17.3Z" />
      <path
        fill="#FBBC05"
        d="M10.6 28.6A14.5 14.5 0 0 1 9.5 24c0-1.6.3-3.2.8-4.6l-7.9-6.2A24 24 0 0 0 0 24c0 3.9.9 7.5 2.7 10.8l7.9-6.2Z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.8c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.1-13.4-9.9l-7.9 6.2C6.6 42.6 14.6 48 24 48Z"
      />
    </svg>
  )
}

/** Google profile picture, or the first letter of the name if there is none or it fails to load. */
function Avatar({ user, size }: { user: AccountUser; size: number }) {
  const [failed, setFailed] = useState<string | null>(null)
  const initial = (user.name ?? user.email ?? '?').trim().charAt(0).toUpperCase()
  if (user.avatarUrl && failed !== user.avatarUrl) {
    return (
      <img
        src={user.avatarUrl}
        alt=""
        width={size}
        height={size}
        // Google's picture host can refuse requests that carry another site's address.
        referrerPolicy="no-referrer"
        onError={() => setFailed(user.avatarUrl)}
        className="shrink-0 rounded-full object-cover"
        style={{ width: size, height: size }}
      />
    )
  }
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-accent font-semibold text-accent-fg"
      style={{ width: size, height: size, fontSize: size * 0.42 }}
    >
      {initial}
    </span>
  )
}

/**
 * Round account button for the top-right of the map: the Google profile picture when signed in,
 * a grey person icon when not. Opens sign-in, or the account details with sign-out and delete, plus
 * Buddy Matching and home (kept on this device), signed in or not.
 */
export function AccountMenu({
  account,
  syncStatus,
  onDelete,
  onBuddy,
  onHome,
  homeSet = false,
  inBar = false,
  open,
  onOpenChange,
}: {
  account: Account
  syncStatus: SyncStatus
  onDelete: () => void
  onBuddy?: () => void
  onHome?: () => void
  homeSet?: boolean
  /** In the phone's search pill, beside the microphone (as in map apps): no floating disc of its own. */
  inBar?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const errorId = useId()
  if (!account.available && !onBuddy && !onHome) return null
  const user = account.ready ? account.user : null
  const label = user ? `Account: ${user.name ?? user.email ?? 'signed in'}` : 'Sign in'

  return (
    <Popover
      label="Account"
      placement="bottom-end"
      className={user ? 'w-72' : 'w-56 max-w-[calc(100vw-1.5rem)]'}
      open={open}
      onOpenChange={onOpenChange}
      trigger={({ open, toggle, controls }) => (
        <button
          type="button"
          className={`pointer-events-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors duration-150 hover:bg-surface-2 ${
            inBar ? '' : 'bg-surface shadow-float'
          }`}
          onClick={toggle}
          aria-label={label}
          title={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={controls}
        >
          {user ? (
            <Avatar user={user} size={36} />
          ) : (
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-surface-2 text-muted">
              <Icon name="user" size={20} />
            </span>
          )}
        </button>
      )}
    >
      {(close) => {
        const buddyItem = onBuddy && (
          <button
            type="button"
            className={menuItem}
            onClick={() => {
              close()
              onBuddy()
            }}
          >
            Buddy Matching
          </button>
        )
        const homeItem = onHome && (
          <button
            type="button"
            className={menuItem}
            onClick={() => {
              close()
              onHome()
            }}
          >
            <Icon name="home" size={18} className="shrink-0 text-muted" />
            <span className="flex-1">Home</span>
            <span className="text-[13px] text-muted">{homeSet ? 'Saved' : 'Not set'}</span>
          </button>
        )
        return !user ? (
          <div className="space-y-1">
            <button
              type="button"
              className="flex min-h-11 w-full items-center justify-center gap-2.5 whitespace-nowrap rounded-xl bg-surface px-3 text-[14px] font-medium text-fg transition-colors duration-150 hover:bg-surface-2 disabled:cursor-wait disabled:opacity-60"
              onClick={account.signIn}
              disabled={!account.available || !account.ready}
              aria-busy={!account.ready}
              aria-describedby={account.error ? errorId : undefined}
              title={!account.available ? "Google sign-in isn't available here." : undefined}
            >
              <GoogleMark />
              Sign in with Google
            </button>
            {account.error && (
              <p id={errorId} role="alert" className="px-3 pb-1 text-[13px] text-danger">
                {account.error}
              </p>
            )}
            {(buddyItem || homeItem) && (
              <div className="border-t border-line pt-1">
                {buddyItem}
                {homeItem}
              </div>
            )}
          </div>
        ) : (
          <div>
            <div className="flex items-center gap-3 px-3 pt-2 pb-2">
              <Avatar user={user} size={40} />
              <span className="min-w-0">
                <span className="block truncate text-[15px] font-medium text-fg">{user.name ?? user.email}</span>
                {user.name && user.email && <span className="block truncate text-[13px] text-muted">{user.email}</span>}
              </span>
            </div>
            {STATUS[syncStatus] && (
              <p role="status" className={`px-3 pb-2 text-[13px] ${syncStatus === 'error' ? 'text-danger' : 'text-muted'}`}>
                {STATUS[syncStatus]}
              </p>
            )}
            <div className="border-t border-line pt-1">
              {buddyItem}
              {homeItem}
              <button
                type="button"
                className={menuItem}
                onClick={() => {
                  close()
                  account.signOut()
                }}
              >
                Sign out
              </button>
              <button
                type="button"
                className={menuItem.replace('text-fg', 'text-danger')}
                onClick={() => {
                  close()
                  onDelete()
                }}
              >
                Delete account…
              </button>
            </div>
          </div>
        )
      }}
    </Popover>
  )
}
