import type { Layer } from '@deck.gl/core'
import { useMemo, useState, type ReactNode } from 'react'
import { api } from '../api/client'
import type { AvoidancePolicy, Route, RouteKind, RouteRequest, StudyTrip, Weights } from '../api/types'
import { DisclaimerLine } from '../components/directions/DisclaimerLine'
import { Logo } from '../components/layout/Logo'
import { Attribution } from '../components/map/Attribution'
import { MapControls } from '../components/map/MapControls'
import { AboutDialog } from '../components/menu/AboutDialog'
import { AppMenu } from '../components/menu/AppMenu'
import { studyAreaLayer, studyRouteLayers } from '../components/map/layers'
import { MapView } from '../components/map/MapView'
import { btnPrimary, btnSecondary, input, label as labelCls } from '../components/ui/buttons'
import { Icon } from '../components/ui/Icon'
import { useFetch } from '../hooks/useFetch'
import { useIsDesktop } from '../hooks/useMediaQuery'
import type { ThemeState } from '../hooks/useTheme'
import { useMapsAvailable } from '../lib/mapsAvailable'
import { avoidancePolicy } from '../lib/avoidancePolicy'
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
  theme: ThemeState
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

  const [aboutOpen, setAboutOpen] = useState(false)
  const header = (
    <div className="flex items-center gap-3">
      <Logo size={30} />
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-semibold text-fg">SafePath</p>
        <p className="text-[13px] text-muted">User study</p>
      </div>
      <AppMenu
        theme={theme.preference}
        onTheme={theme.set}
        onAbout={() => setAboutOpen(true)}
        showStudyLink={false}
        showPlannerLink
      />
      <AboutDialog
        open={aboutOpen}
        onClose={() => setAboutOpen(false)}
        disclaimer={config.data?.disclaimer}
        attribution={config.data?.attribution ?? []}
      />
    </div>
  )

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
            <h2 className="text-[22px] font-semibold">Welcome</h2>
            <p className="mt-2 text-[15px] leading-relaxed text-muted">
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
        <p className="text-[15px] font-medium text-fg">Couldn't load the study trips.</p>
        <p className="mt-1 text-[14px] text-muted">{trips.error.message}</p>
        <button type="button" className={`${btnSecondary} mt-4`} onClick={trips.reload}>
          Try again
        </button>
      </Centered>
    )
  }

  if (!trips.data) {
    return (
      <Centered header={header}>
        <p className="animate-pulse text-[15px] text-muted">Loading trips…</p>
      </Centered>
    )
  }

  if (index >= trips.data.length) {
    return (
      <Centered header={header}>
        <div className="text-center">
          <Icon name="check" size={36} className="mx-auto text-accent" />
          <h2 className="mt-3 text-[22px] font-semibold">Thank you!</h2>
          <p className="mt-2 text-[15px] text-muted">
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
      avoidPolicy={avoidancePolicy(config.data?.avoidance)}
      theme={theme.resolved}
      studyArea={config.data?.study_area}
      attribution={config.data?.attribution ?? []}
      onDone={() => setIndex((i) => i + 1)}
    />
  )
}

function Centered({ header, children }: { header: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-bg px-4 py-10 text-fg">
      <div className="mx-auto max-w-md space-y-6 rounded-2xl bg-surface p-6 shadow-float">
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
  avoidPolicy: AvoidancePolicy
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
  avoidPolicy,
  theme,
  studyArea,
  attribution,
  onDone,
}: StudyTripViewProps) {
  const mapsAvailable = useMapsAvailable()
  const desktop = useIsDesktop()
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
  const routes = useFetch(ready ? JSON.stringify(request) : null, (signal) => api.postRoute(request, avoidPolicy, { signal }))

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
        <div className="flex items-center justify-between text-[13px] text-muted">
          <span>
            Trip {position + 1} of {total}
          </span>
          <span>Participant {participant}</span>
        </div>
        <div
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={position}
          aria-label="Study progress"
        >
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-200"
            style={{ width: `${(position / total) * 100}%` }}
          />
        </div>
      </div>

      <div>
        <h2 className="text-[19px] font-semibold">{trip.label}</h2>
        <p className="mt-1 flex items-center gap-1.5 text-[15px] text-muted">
          <Icon name="clock" size={15} />
          Imagine you are leaving {formatDay(trip.departure_time)} at {formatClock(trip.departure_time)}
          {formatClock(trip.departure_time).endsWith('.') ? '' : '.'}
        </p>
      </div>

      {routes.error ? (
        <div role="alert">
          <p className="text-[15px] font-medium text-fg">Couldn't load routes for this trip.</p>
          <p className="mt-1 text-[14px] text-muted">{routes.error.message}</p>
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
            <legend className="mb-3 text-[15px] font-semibold">Which route would you rather walk?</legend>
            <div className="grid grid-cols-2 gap-3">
              {options.map((o) => (
                <label
                  key={o.label}
                  className={`flex min-h-24 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 p-3 text-center transition-colors duration-150 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus ${
                    chosen === o.label ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2'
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
                  <span className="text-[20px] font-bold">Route {o.label}</span>
                  {SHOW_METRICS && (
                    <span className="mt-0.5 text-[14px] text-muted tabular-nums">
                      {formatDuration(o.route.duration_s)} · {formatDistance(o.route.distance_m)}
                    </span>
                  )}
                </label>
              ))}
            </div>
            {identical && <p className="mt-2 text-[13px] text-muted">On this trip both routes follow the same path.</p>}
            {mapsAvailable && <p className="mt-2 text-[13px] text-muted">You can also tap a route on the map.</p>}
          </fieldset>
          <label className="block">
            <span className="mb-1.5 block text-[15px] font-semibold">Why?</span>
            <textarea
              className={`${input} min-h-24 py-2.5`}
              value={reason}
              maxLength={2000}
              onChange={(e) => setReason(e.target.value)}
              placeholder="In your own words"
              required
            />
          </label>
          {error && <p className="text-[14px] text-danger">{error}</p>}
          <button type="submit" className={`${btnPrimary} w-full`} disabled={!chosen || !reason.trim() || busy}>
            {busy ? 'Saving…' : position + 1 === total ? 'Finish' : 'Next trip'}
          </button>
        </form>
      )}
      <DisclaimerLine />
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
      // Keep both routes clear of the floating card on desktop.
      fitPadding={desktop ? { top: 48, bottom: 48, left: 448, right: 80 } : { top: 24, bottom: 24, left: 24, right: 64 }}
    >
      <div className="pointer-events-none absolute bottom-1.5 left-[86px] max-w-[calc(100%-9rem)]">
        <Attribution items={attribution} />
      </div>
      <div className="pointer-events-none absolute right-3 bottom-7 md:right-4">
        <MapControls onLocated={() => {}} />
      </div>
    </MapView>
  ) : (
    <div className="flex h-full items-center justify-center bg-surface-2 p-6 text-center text-[15px] text-muted">
      Map preview is off (no Google Maps key).
    </div>
  )

  return <StudyShell header={header} panel={panel} map={map} />
}

/** Desktop: full-bleed map with a floating card. Phone: map on top, card below. */
function StudyShell({ header, panel, map }: { header: ReactNode; panel: ReactNode; map: ReactNode }) {
  const desktop = useIsDesktop()
  if (desktop) {
    return (
      <div className="relative h-dvh w-full overflow-hidden bg-bg">
        <div className="absolute inset-0">{map}</div>
        <div className="absolute top-4 bottom-4 left-4 flex w-[400px] flex-col">
          <div className="flex max-h-full min-h-0 flex-col rounded-2xl bg-surface text-fg shadow-float">
            <div className="border-b border-line px-5 py-3">{header}</div>
            <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-5 py-5">{panel}</div>
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="flex h-dvh flex-col bg-bg">
      <div className="relative h-[40dvh] shrink-0">{map}</div>
      <div className="relative z-10 flex min-h-0 flex-1 flex-col rounded-t-[1.25rem] bg-surface text-fg shadow-float">
        <div className="border-b border-line px-4 py-2.5">{header}</div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{panel}</div>
      </div>
    </div>
  )
}
