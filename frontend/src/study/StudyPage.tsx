import type { Layer } from '@deck.gl/core'
import { useMemo, useState, type ReactNode } from 'react'
import { api } from '../api/client'
import type { Route, RouteKind, RouteRequest, StudyTrip, Weights } from '../api/types'
import { Disclaimer } from '../components/layout/Disclaimer'
import { Header } from '../components/layout/Header'
import { ResponsiveShell } from '../components/layout/ResponsiveShell'
import { Attribution } from '../components/map/Attribution'
import { studyAreaLayer, studyRouteLayers } from '../components/map/layers'
import { MapView } from '../components/map/MapView'
import { btnPrimary, btnSecondary, input, label as labelCls } from '../components/ui/buttons'
import { Icon } from '../components/ui/Icon'
import { useFetch } from '../hooks/useFetch'
import type { ThemePreference } from '../hooks/useTheme'
import { useMapsAvailable } from '../lib/mapsAvailable'
import { formatClock, formatDay, formatDistance, formatDuration } from '../lib/time'

/** Show walking time and distance for each option (neutral facts every nav app shows). */
const SHOW_METRICS = true

type Label = 'A' | 'B'

interface PreparedTrip {
  trip: StudyTrip
  /** Kinds shown as Route A and Route B, randomised once per participant session. */
  order: [RouteKind, RouteKind]
}

interface StudyPageProps {
  theme: { preference: ThemePreference; resolved: 'light' | 'dark'; cycle: () => void }
}

export function StudyPage({ theme }: StudyPageProps) {
  const [participant, setParticipant] = useState('')
  const [started, setStarted] = useState(false)
  const [index, setIndex] = useState(0)

  const config = useFetch('config', (signal) => api.getConfig({ signal }))
  const trips = useFetch(started ? 'study-trips' : null, (signal) =>
    api.getStudyTrips({ signal }).then((r) =>
      r.trips.map<PreparedTrip>((trip) => ({
        trip,
        order: Math.random() < 0.5 ? ['comfort', 'fastest'] : ['fastest', 'comfort'],
      })),
    ),
  )

  const header = <Header theme={theme.preference} onCycleTheme={theme.cycle} subtitle="User study" />

  if (!started) {
    return (
      <Centered header={header}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (participant.trim()) setStarted(true)
          }}
        >
          <div>
            <h2 className="text-lg font-semibold">Welcome</h2>
            <p className="mt-1 text-sm text-muted">
              You will see a few walking trips in Waterloo Region. For each, two routes are shown. Pick the one you would rather
              walk at the given time and tell us why. There are no right answers.
            </p>
          </div>
          <label className="block">
            <span className={labelCls}>Participant ID</span>
            <input
              className={input}
              value={participant}
              onChange={(e) => setParticipant(e.target.value)}
              placeholder="e.g. P07"
              autoComplete="off"
              required
            />
          </label>
          <button type="submit" className={`${btnPrimary} w-full`} disabled={!participant.trim()}>
            Start
          </button>
        </form>
      </Centered>
    )
  }

  if (trips.error) {
    return (
      <Centered header={header}>
        <p className="font-medium text-danger">Couldn't load the study trips.</p>
        <p className="mt-1 text-sm text-muted">{trips.error.message}</p>
        <button type="button" className={`${btnSecondary} mt-4`} onClick={trips.reload}>
          Try again
        </button>
      </Centered>
    )
  }

  if (!trips.data) {
    return (
      <Centered header={header}>
        <p className="animate-pulse text-sm text-muted">Loading trips…</p>
      </Centered>
    )
  }

  if (index >= trips.data.length) {
    return (
      <Centered header={header}>
        <div className="text-center">
          <Icon name="check" size={36} className="mx-auto text-accent" />
          <h2 className="mt-2 text-lg font-semibold">Thank you!</h2>
          <p className="mt-1 text-sm text-muted">
            Your answers have been recorded. You can hand the device back to the researcher.
          </p>
        </div>
      </Centered>
    )
  }

  const defaults = config.data && (Object.fromEntries(config.data.factors.map((f) => [f.key, f.default_weight])) as Weights)
  const configSettled = Boolean(config.data || config.error)

  return (
    <StudyTripView
      key={trips.data[index].trip.id}
      header={header}
      participant={participant.trim()}
      prepared={trips.data[index]}
      position={index}
      total={trips.data.length}
      weights={defaults || undefined}
      ready={configSettled}
      theme={theme.resolved}
      studyArea={config.data?.study_area}
      attribution={config.data?.attribution ?? []}
      onDone={() => setIndex((i) => i + 1)}
    />
  )
}

function Centered({ header, children }: { header: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-bg px-4 py-8 text-fg">
      <div className="mx-auto max-w-md space-y-6 rounded-2xl border border-line bg-surface p-6 shadow-panel">
        {header}
        <div>{children}</div>
      </div>
    </div>
  )
}

interface StudyTripViewProps {
  header: ReactNode
  participant: string
  prepared: PreparedTrip
  position: number
  total: number
  weights: Weights | undefined
  ready: boolean
  theme: 'light' | 'dark'
  studyArea: Parameters<typeof studyAreaLayer>[0]
  attribution: string[]
  onDone: () => void
}

function StudyTripView({
  header,
  participant,
  prepared,
  position,
  total,
  weights,
  ready,
  theme,
  studyArea,
  attribution,
  onDone,
}: StudyTripViewProps) {
  const mapsAvailable = useMapsAvailable()
  const { trip, order } = prepared
  const [chosen, setChosen] = useState<Label | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const request: RouteRequest = {
    origin: trip.origin,
    destination: trip.destination,
    departure_time: trip.departure_time,
    ...(weights ? { weights } : {}),
  }
  const routes = useFetch(ready ? JSON.stringify(request) : null, (signal) => api.postRoute(request, { signal }))

  const options = useMemo<{ label: Label; kind: RouteKind; route: Route }[] | null>(() => {
    const data = routes.data
    if (!data) return null
    const find = (k: RouteKind) => data.routes.find((r) => r.kind === k)
    const a = find(order[0])
    const b = find(order[1])
    return a && b
      ? [
          { label: 'A', kind: order[0], route: a },
          { label: 'B', kind: order[1], route: b },
        ]
      : null
  }, [routes.data, order])

  const identical = options ? options[0].route.same_as.includes(options[1].kind) : false

  const layers = useMemo(() => {
    const out: (Layer | null)[] = [studyAreaLayer(studyArea, theme)]
    if (options)
      out.push(
        ...studyRouteLayers({
          options: options.map((o) => ({ label: o.label, route: o.route })),
          chosen,
          theme,
          onChoose: setChosen,
        }),
      )
    return out.filter((l): l is Layer => l !== null)
  }, [studyArea, theme, options, chosen])

  async function submit() {
    if (!options || !chosen || !routes.data) return
    setBusy(true)
    setError(null)
    try {
      await api.postStudyResponse({
        participant_id: participant,
        trip_id: trip.id,
        option_a: options[0].kind,
        option_b: options[1].kind,
        choice: chosen === 'A' ? 'a' : 'b',
        reason: reason.trim(),
        request_id: routes.data.request_id,
      })
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.')
      setBusy(false)
    }
  }

  const panel = (
    <div className="space-y-5">
      <div>
        <div className="flex items-center justify-between text-xs font-medium text-muted">
          <span>
            Trip {position + 1} of {total}
          </span>
          <span>Participant {participant}</span>
        </div>
        <div
          className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={position}
          aria-label="Study progress"
        >
          <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${(position / total) * 100}%` }} />
        </div>
      </div>

      <div>
        <h2 className="text-lg font-semibold">{trip.label}</h2>
        <p className="mt-1 flex items-center gap-1.5 text-sm text-muted">
          <Icon name="clock" size={15} />
          Imagine you are leaving {formatDay(trip.departure_time)} at {formatClock(trip.departure_time)}.
        </p>
      </div>

      {routes.error ? (
        <div role="alert" className="text-sm">
          <p className="font-medium text-danger">Couldn't load routes for this trip.</p>
          <p className="text-muted">{routes.error.message}</p>
          <button type="button" className={`${btnSecondary} mt-3`} onClick={routes.reload}>
            Try again
          </button>
        </div>
      ) : !options ? (
        <div className="grid grid-cols-2 gap-2" aria-busy="true">
          <div className="h-24 animate-pulse rounded-2xl bg-surface-2" />
          <div className="h-24 animate-pulse rounded-2xl bg-surface-2" />
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (chosen && reason.trim()) void submit()
          }}
        >
          <fieldset>
            <legend className="mb-2 text-sm font-semibold">Which route would you rather walk?</legend>
            <div className="grid grid-cols-2 gap-2">
              {options.map((o) => (
                <label
                  key={o.label}
                  className={`flex cursor-pointer flex-col rounded-2xl border p-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus ${
                    chosen === o.label ? 'border-accent bg-accent-soft ring-1 ring-accent' : 'border-line hover:border-muted'
                  }`}
                >
                  <input
                    type="radio"
                    name="choice"
                    value={o.label}
                    className="sr-only"
                    checked={chosen === o.label}
                    onChange={() => setChosen(o.label)}
                  />
                  <span className="text-base font-semibold">Route {o.label}</span>
                  {SHOW_METRICS && (
                    <span className="text-sm text-muted tabular-nums">
                      {formatDuration(o.route.duration_s)} · {formatDistance(o.route.distance_m)}
                    </span>
                  )}
                </label>
              ))}
            </div>
            {identical && <p className="mt-2 text-xs text-muted">On this trip both routes follow the same path.</p>}
            {mapsAvailable && <p className="mt-2 text-xs text-muted">You can also tap a route on the map.</p>}
          </fieldset>
          <label className="block">
            <span className="mb-1 block text-sm font-semibold">Why?</span>
            <textarea
              className={`${input} min-h-24`}
              value={reason}
              maxLength={2000}
              onChange={(e) => setReason(e.target.value)}
              placeholder="In your own words"
              required
            />
          </label>
          {error && <p className="text-sm text-danger">{error}</p>}
          <button type="submit" className={`${btnPrimary} w-full`} disabled={!chosen || !reason.trim() || busy}>
            {busy ? 'Saving…' : position + 1 === total ? 'Finish' : 'Next trip'}
          </button>
        </form>
      )}
      <Disclaimer />
    </div>
  )

  const allPoints = options?.flatMap((o) => o.route.geometry) ?? []
  const map = mapsAvailable ? (
    <MapView
      center={trip.origin}
      layers={layers}
      colorScheme={theme}
      origin={trip.origin}
      destination={trip.destination}
      fitKey={options ? trip.id : null}
      fitPoints={allPoints}
    >
      <div className="pointer-events-none absolute bottom-7 left-3 md:bottom-8">
        <Attribution items={attribution} />
      </div>
    </MapView>
  ) : (
    <div className="flex h-full items-center justify-center bg-surface-2 p-6 text-center text-sm text-muted">
      Map disabled (no Google Maps key).
    </div>
  )

  return <ResponsiveShell header={header} panel={panel} map={map} />
}
