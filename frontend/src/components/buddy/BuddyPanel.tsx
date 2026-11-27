import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { Bounds, LatLng, Weights } from '../../api/types'
import { FACTOR_KEYS } from '../../api/types'
import { buddyGateway, type BuddyGateway, type BuddyProfile, type BuddySession } from '../../buddy/client'
import { useBackClose } from '../../hooks/useBackClose'
import { track } from '../../lib/analytics'
import type { PlaceValue } from '../../lib/places'
import { formatClock, torontoInputValues, torontoWallTimeToDate } from '../../lib/time'
import { PlaceSearch } from '../search/PlaceSearch'
import { btnSecondary, input } from '../ui/buttons'

interface Props {
  origin: PlaceValue | null
  destination: PlaceValue | null
  departure: string | null
  weights: Weights | null
  biasCenter: LatLng
  avoidPlaces: LatLng[]
  bounds: Bounds | null
  onClose: () => void
  gateway?: BuddyGateway
  /** Phone, opened over a trip's routes: from the top of the screen (on the plain map it leaves the search pill showing). */
  overTrip?: boolean
}
const FIELD_INPUT = 'h-11 w-full bg-transparent px-2 text-base text-fg placeholder:text-muted focus:outline-hidden'
const metres = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} km` : `${Math.round(n)} m`)
const minutes = (n: number) => `${Math.ceil(n / 60)} min`

function similarPreferences(preferences: Partial<Weights>, weights: Weights | null): boolean {
  if (!weights) return false
  const differences = FACTOR_KEYS.map((key) => {
    const value = preferences[key]
    return typeof value === 'number' ? Math.abs(value - weights[key]) : Infinity
  })
  // Require at least 80% similarity across all factors and no disagreement larger than one step.
  const similarity = 1 - differences.reduce((sum, value) => sum + value, 0) / (3 * FACTOR_KEYS.length)
  return similarity >= 0.8 && differences.every((difference) => difference <= 1)
}

export function BuddyPanel({
  origin,
  destination,
  departure,
  weights,
  biasCenter,
  avoidPlaces,
  bounds,
  onClose,
  gateway = buddyGateway,
  overTrip = false,
}: Props) {
  const [start, setStart] = useState<PlaceValue | null>(origin)
  const [end, setEnd] = useState<PlaceValue | null>(destination)
  const [initialTime] = useState(() => torontoInputValues(departure ? new Date(departure) : new Date()))
  const [date, setDate] = useState(initialTime.date)
  const [time, setTime] = useState(initialTime.time)
  const [profiles, setProfiles] = useState<BuddyProfile[]>([])
  const [session, setSession] = useState<BuddySession | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const work = useRef<AbortController | null>(null)
  const generation = useRef(0)
  const closeButton = useRef<HTMLButtonElement>(null)
  const closePanel = useEffectEvent(onClose)
  useEffect(() => track('buddy-open'), [])
  useEffect(() => {
    closeButton.current?.focus()
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) closePanel()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [])
  useBackClose(true, onClose)

  function invalidate() {
    generation.current++
    work.current?.abort()
    setSession(null)
    setBusy(false)
    setError('')
  }

  async function search() {
    const when = torontoWallTimeToDate(date, time)
    if (!weights) {
      setError('SafePath preferences are still loading. Please try again in a moment.')
      return
    }
    if (!start || !end || !when || Number.isNaN(when.getTime())) {
      setError('Choose a start, destination and departure time.')
      return
    }
    invalidate()
    const version = generation.current
    const controller = new AbortController()
    work.current = controller
    setBusy(true)
    try {
      const result = await gateway.search(
        {
          origin: start.position,
          destination: end.position,
          departure_time: when.toISOString(),
          weights,
          avoid_places: avoidPlaces,
        },
        controller.signal,
      )
      if (version === generation.current) setSession(result)
    } catch (err) {
      if (!controller.signal.aborted)
        setError(err instanceof Error ? err.message : 'Could not calculate routes. Please try again.')
    } finally {
      if (version === generation.current) setBusy(false)
    }
  }
  const initialSearch = useEffectEvent(() => {
    if (start && end && weights) void search()
  })

  useEffect(() => {
    const controller = new AbortController()
    gateway
      .profiles(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setProfiles(data.profiles)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Buddy Matching isn't available right now. Please try again.")
      })
    // Start after mounting; StrictMode's discarded mount must not start a graph search.
    queueMicrotask(() => {
      if (!controller.signal.aborted) initialSearch()
    })
    const cancelPending = () => {
      work.current?.abort()
      generation.current++
    }
    return () => {
      controller.abort()
      cancelPending()
    }
  }, [gateway])

  async function act(profile: string, action: string) {
    if (!session || busy) return
    const version = generation.current
    const controller = new AbortController()
    work.current = controller
    setBusy(true)
    setError('')
    try {
      const result = await gateway.action(session.token, profile, action, controller.signal)
      if (version === generation.current) {
        setSession(result)
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Request failed. Try again.')
    } finally {
      if (version === generation.current) setBusy(false)
    }
  }

  // Response controls retain the existing local invitation simulation.
  const shown = session?.profiles ?? profiles
  const active = session?.profiles.some((p) => p.status === 'matched' || p.status === 'pending')
  const field = (label: string, value: PlaceValue | null, update: (p: PlaceValue | null) => void) => (
    <div className="rounded-xl bg-surface-2 focus-within:ring-2 focus-within:ring-accent/30">
      <PlaceSearch
        label={label}
        placeholder={label}
        value={value}
        onChange={(p) => {
          invalidate()
          update(p)
        }}
        biasCenter={biasCenter}
        bounds={bounds}
        inputClassName={FIELD_INPUT}
      />
    </div>
  )
  return (
    <section
      role="dialog"
      aria-label="Buddy Matching"
      // Desktop: below the account button and level at the bottom with the directions panel (PlannerPage's
      // PANEL_BOTTOM_CLEARANCE), clear of an iPad's status bar and home indicator.
      className={`pointer-events-auto fixed inset-x-3 ${overTrip ? 'top-[max(0.75rem,env(safe-area-inset-top))]' : 'top-[calc(max(0.75rem,env(safe-area-inset-top))+4rem)]'} bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 flex min-h-0 flex-col rounded-2xl bg-surface text-fg shadow-float md:inset-x-auto md:top-[calc(4.75rem+env(safe-area-inset-top))] md:right-4 md:bottom-[calc(92px+env(safe-area-inset-bottom))] md:w-[min(400px,calc(100vw-448px))]`}
    >
      <header className="flex items-center justify-between border-b border-line px-4 py-3">
        <h2 className="font-semibold">Buddy Matching</h2>
        <button
          ref={closeButton}
          type="button"
          className="-m-1 h-11 w-11 rounded-full hover:bg-surface-2"
          aria-label="Close Buddy Matching"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            void search()
          }}
        >
          {field('Origin', start, setStart)}
          {field('Destination', end, setEnd)}
          <div className="flex gap-2">
            <label className="min-w-0 flex-1 text-xs text-muted">
              Departure date (Toronto)
              <input
                required
                type="date"
                className={`${input} mt-1 w-full`}
                value={date}
                onChange={(e) => {
                  invalidate()
                  setDate(e.target.value)
                }}
              />
            </label>
            <label className="min-w-0 flex-1 text-xs text-muted">
              Time
              <input
                required
                type="time"
                className={`${input} mt-1 w-full`}
                value={time}
                onChange={(e) => {
                  invalidate()
                  setTime(e.target.value)
                }}
              />
            </label>
          </div>
          <button className={`${btnSecondary} w-full`} type="submit" disabled={busy || !weights}>
            {busy ? 'Calculating…' : 'Find walking buddies'}
          </button>
        </form>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error.replace(/^Demo session\b/i, 'Session')}
          </p>
        )}
        <div aria-live="polite" className="space-y-3">
          {shown.map((p) => (
            <article key={p.id} className="space-y-2 rounded-xl border border-line p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h3 className="min-w-0 truncate font-medium" title={p.name}>
                      {p.name}
                    </h3>
                    {similarPreferences(p.preferences, weights) && (
                      <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-accent">
                        Similar preferences
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted">{p.description}</p>
                </div>
                {p.metrics && <strong className="text-accent">{p.metrics.score}%</strong>}
              </div>
              <p className="text-sm">
                {p.start_area} → {p.destination_area}
              </p>
              <p className="text-xs text-muted">
                Departure:{' '}
                {p.departure_offset_min === 0
                  ? 'same time as you'
                  : `${Math.abs(p.departure_offset_min)} min ${p.departure_offset_min < 0 ? 'earlier' : 'later'}`}
              </p>
              {p.metrics ? (
                <p className="text-sm">
                  {p.metrics.shared_walk_percent}% of your walk shared ({metres(p.metrics.shared_distance_m)}) ·{' '}
                  {minutes(p.metrics.detour_s)} extra walking · up to {minutes(p.metrics.wait_s)} waiting
                </p>
              ) : (
                <p className="text-xs text-muted">
                  {p.reason ?? (busy ? 'Calculating compatibility…' : 'Update your walking request to calculate compatibility.')}
                </p>
              )}
              {p.metrics && (
                <div className="flex flex-wrap gap-2">
                  {p.status === 'available' && (
                    <button className={btnSecondary} disabled={busy || active} onClick={() => void act(p.id, 'send')}>
                      Send request
                    </button>
                  )}
                  {p.status === 'incoming' && (
                    <>
                      <p className="w-full text-xs text-accent">Incoming request</p>
                      <button className={btnSecondary} disabled={busy || active} onClick={() => void act(p.id, 'accept')}>
                        Accept
                      </button>
                      <button className={btnSecondary} disabled={busy} onClick={() => void act(p.id, 'decline')}>
                        Decline
                      </button>
                    </>
                  )}
                  {p.status === 'pending' && (
                    <>
                      <p className="w-full text-xs text-muted">Request sent</p>
                      <button className={btnSecondary} disabled={busy} onClick={() => void act(p.id, 'simulate_accept')}>
                        Accept request
                      </button>
                      <button className={btnSecondary} disabled={busy} onClick={() => void act(p.id, 'simulate_decline')}>
                        Decline request
                      </button>
                      <button className={btnSecondary} disabled={busy} onClick={() => void act(p.id, 'cancel')}>
                        Cancel request
                      </button>
                    </>
                  )}
                  {p.status === 'matched' && session?.shared && (
                    <>
                      <p className="w-full text-sm">
                        Match confirmed. Meet at {session.shared.meeting.name}, {formatClock(session.shared.departure_time)}. Use
                        the public outdoor meeting point.
                      </p>
                      <button className={btnSecondary} disabled={busy} onClick={() => void act(p.id, 'cancel')}>
                        Cancel match
                      </button>
                      <button className={btnSecondary} disabled={busy} onClick={() => void act(p.id, 'end')}>
                        End session
                      </button>
                    </>
                  )}
                  {['declined', 'cancelled', 'ended'].includes(p.status ?? '') && (
                    <p className="text-xs text-muted">Request {p.status}. Find buddies again to start a new session.</p>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}
