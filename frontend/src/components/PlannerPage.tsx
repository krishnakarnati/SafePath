import type { Layer } from '@deck.gl/core'
import { useCallback, useMemo, useState } from 'react'
import { api } from '../api/client'
import type { Business, ConfigResponse, LatLng, LngLat, RouteKind, RouteRequest, Segment, Weights } from '../api/types'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useFetch } from '../hooks/useFetch'
import type { ThemePreference } from '../hooks/useTheme'
import { ROUTE_KIND_LABEL } from '../lib/colors'
import { departureIso, type Departure } from '../lib/departure'
import { formatLatLng } from '../lib/geo'
import { useMapsAvailable } from '../lib/mapsAvailable'
import { PRESETS, type PlaceValue } from '../lib/places'
import { formatClock, formatDistance, formatDuration } from '../lib/time'
import { BusinessPanel } from './business/BusinessPanel'
import { RateRouteDialog } from './feedback/RateRouteDialog'
import { ReportSegmentDialog } from './feedback/ReportSegmentDialog'
import { Disclaimer } from './layout/Disclaimer'
import { Header } from './layout/Header'
import { ResponsiveShell } from './layout/ResponsiveShell'
import { Attribution } from './map/Attribution'
import { LayerToggles, type LayerVisibility } from './map/LayerToggles'
import { businessesLayer, lightingLayers, plannerRouteLayers, POLE_DOT_MIN_ZOOM, studyAreaLayer } from './map/layers'
import { Legend } from './map/Legend'
import { MapNotice } from './map/MapNotice'
import { MapView } from './map/MapView'
import { DepartureTime } from './planner/DepartureTime'
import { TripPlanner, type Field } from './planner/TripPlanner'
import { WeightSliders } from './planner/WeightSliders'
import { RouteCards } from './routes/RouteCards'
import { RouteDetails } from './routes/RouteDetails'
import { btnGhost, btnSecondary } from './ui/buttons'
import { Icon } from './ui/Icon'

const FALLBACK_CENTER: LatLng = { lat: 43.4643, lng: -80.5204 }
const NO_BUSINESSES: Business[] = []

function defaultWeights(cfg: ConfigResponse | null): Weights | null {
  if (!cfg) return null
  return Object.fromEntries(cfg.factors.map((f) => [f.key, f.default_weight])) as Weights
}

interface PlannerPageProps {
  theme: { preference: ThemePreference; resolved: 'light' | 'dark'; cycle: () => void }
}

export function PlannerPage({ theme }: PlannerPageProps) {
  const mapsAvailable = useMapsAvailable()
  const config = useFetch('config', (signal) => api.getConfig({ signal }))
  const cfg = config.data

  const [origin, setOrigin] = useState<PlaceValue | null>(null)
  const [destination, setDestination] = useState<PlaceValue | null>(null)
  const [weightsOverride, setWeights] = useState<Weights | null>(null)
  const [departure, setDeparture] = useState<Departure>({ mode: 'now' })
  // Normal navigation by default: the fastest route is selected; comfort/balanced are options.
  const [selectedKind, setSelectedKind] = useState<RouteKind>('fastest')
  const [streetLevel, setStreetLevel] = useState(false)
  const [layersVis, setLayersVis] = useState<LayerVisibility>({ lighting: false, businesses: false })
  const [lightingRequested, setLightingRequested] = useState(false)
  const [pickMode, setPickMode] = useState<Field | null>(null)
  const [business, setBusiness] = useState<Business | null>(null)
  const [segment, setSegment] = useState<Segment | null>(null)
  const [rateOpen, setRateOpen] = useState(false)
  const [rated, setRated] = useState<ReadonlySet<string>>(new Set())

  // A new trip starts on the fastest route again (adjust state during render, no effect needed).
  const tripKey = origin && destination ? `${formatLatLng(origin.position)}|${formatLatLng(destination.position)}` : null
  const [prevTripKey, setPrevTripKey] = useState(tripKey)
  if (tripKey !== prevTripKey) {
    setPrevTripKey(tripKey)
    setSelectedKind('fastest')
  }

  const weights = weightsOverride ?? defaultWeights(cfg)
  const depIso = departureIso(departure)

  // --- Routes (debounced so slider drags and typing do not flood the API) ---
  const routeRequest: RouteRequest | null =
    origin && destination && weights
      ? { origin: origin.position, destination: destination.position, departure_time: depIso, weights }
      : null
  const routeKey = routeRequest ? JSON.stringify(routeRequest) : null
  const debouncedRouteKey = useDebouncedValue(routeKey, 400)
  const routes = useFetch(debouncedRouteKey, (signal) =>
    debouncedRouteKey
      ? api.postRoute(JSON.parse(debouncedRouteKey) as RouteRequest, { signal })
      : Promise.reject(new Error('no request')),
  )
  const routeData = routeKey ? routes.data : null
  const routesPending = routeKey !== null && (routes.loading || routeKey !== debouncedRouteKey)
  const selectedRoute =
    routeData?.routes.find((r) => r.kind === selectedKind) ?? routeData?.routes[routeData.routes.length - 1] ?? null

  // --- Layers ---
  const lighting = useFetch(lightingRequested ? 'lighting' : null, (signal) => api.getLightingLayer({ signal }))
  const businessesKey = layersVis.businesses ? `businesses:${depIso ?? 'now'}` : null
  const businessesLayerData = useFetch(businessesKey, (signal) => api.getBusinessesLayer(depIso, { signal }))

  const changeLayers = useCallback((next: LayerVisibility) => {
    if (next.lighting) setLightingRequested(true)
    setLayersVis(next)
  }, [])

  const setField = useCallback((field: Field, value: PlaceValue | null) => {
    if (field === 'origin') setOrigin(value)
    else setDestination(value)
    setPickMode(null)
  }, [])

  const handleMapClick = useCallback(
    (p: LatLng) => {
      const pin: PlaceValue = { position: p, label: `Pin ${formatLatLng(p)}`, source: 'map' }
      if (pickMode) {
        setField(pickMode, pin)
      } else if (!origin) {
        setOrigin(pin)
      } else if (!destination) {
        setDestination(pin)
      } else {
        setBusiness(null)
      }
    },
    [pickMode, origin, destination, setField],
  )

  const onSelectRoute = useCallback((kind: RouteKind) => setSelectedKind(kind), [])
  const onSegmentClick = useCallback((s: Segment) => setSegment(s), [])
  const onBusinessClick = useCallback((b: Business) => setBusiness(b), [])

  const shownBusinesses: Business[] =
    (layersVis.businesses ? (businessesLayerData.data?.businesses ?? selectedRoute?.businesses) : selectedRoute?.businesses) ??
    NO_BUSINESSES

  const resolvedTheme = theme.resolved
  const layers = useMemo(() => {
    const out: (Layer | null)[] = [studyAreaLayer(cfg?.study_area, resolvedTheme)]
    if (layersVis.lighting && lighting.data) {
      out.push(...lightingLayers(lighting.data.points, lighting.data.radius_m, resolvedTheme, streetLevel))
    }
    if (routeData) {
      out.push(
        ...plannerRouteLayers({
          routes: routeData.routes,
          selected: selectedRoute?.kind ?? selectedKind,
          theme: resolvedTheme,
          onSelectRoute,
          onSegmentClick,
        }),
      )
    }
    out.push(...businessesLayer(shownBusinesses, onBusinessClick, business?.id ?? null, resolvedTheme))
    return out.filter((l): l is Layer => l !== null)
  }, [
    cfg,
    layersVis.lighting,
    lighting.data,
    streetLevel,
    routeData,
    selectedRoute,
    selectedKind,
    resolvedTheme,
    onSelectRoute,
    onSegmentClick,
    shownBusinesses,
    onBusinessClick,
    business,
  ])

  const bounds = cfg?.bounds
  const fitPoints = useMemo<LngLat[]>(() => {
    if (routeData) return routeData.routes.flatMap((r) => r.geometry)
    if (bounds)
      return [
        [bounds.west, bounds.south],
        [bounds.east, bounds.north],
      ]
    return []
  }, [routeData, bounds])
  // Fit the route when there is one; otherwise show the whole service area until a place is chosen.
  const fitKey = routeData
    ? `${formatLatLng(routeData.snapped.origin)}|${formatLatLng(routeData.snapped.destination)}`
    : bounds && !origin && !destination
      ? 'service-area'
      : null
  const lastChosen = destination ?? origin
  const panTo =
    lastChosen && !routeData
      ? { key: `${lastChosen.source}:${formatLatLng(lastChosen.position)}`, position: lastChosen.position }
      : null

  const attribution = useMemo(() => [...(cfg?.attribution ?? []), ...(routeData?.attribution ?? [])], [cfg, routeData])
  const night = routeData ? { isNight: routeData.is_night, sunrise: routeData.sun.sunrise, sunset: routeData.sun.sunset } : null
  const timeLabel = departure.mode === 'now' || !depIso ? 'now' : `at ${formatClock(depIso)}`
  const ratedKey = routeData && selectedRoute ? `${routeData.request_id}:${selectedRoute.kind}` : ''

  const header = <Header theme={theme.preference} onCycleTheme={theme.cycle} />

  const tryDemo = () => {
    setOrigin({ position: PRESETS[0].position, label: PRESETS[0].label, source: 'preset' })
    setDestination({ position: PRESETS[2].position, label: PRESETS[2].label, source: 'preset' })
  }

  const routesSection = !routeRequest ? (
    <div className="rounded-2xl border border-dashed border-line p-4 text-sm text-muted">
      <p>
        Choose a start and destination. SafePath shows the normal fastest walk, plus a balanced and a more comfortable option.
      </p>
      <button type="button" className={`${btnSecondary} mt-3`} onClick={tryDemo}>
        <Icon name="walk" size={16} /> Try UW Davis Centre → Uptown
      </button>
    </div>
  ) : routes.error && !routesPending ? (
    <div className="rounded-2xl border border-danger/40 p-4 text-sm" role="alert">
      <p className="font-medium text-danger">Couldn't get routes.</p>
      <p className="mt-1 text-muted">{routes.error.message}</p>
      <button type="button" className={`${btnSecondary} mt-3`} onClick={routes.reload}>
        Try again
      </button>
    </div>
  ) : !routeData ? (
    <div className="grid grid-cols-3 gap-2" aria-busy="true" aria-label="Loading routes">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-40 animate-pulse rounded-2xl bg-surface-2" />
      ))}
    </div>
  ) : (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-fg">Compare routes</h2>
        {routesPending && (
          <span className="text-xs text-muted" aria-live="polite">
            Updating…
          </span>
        )}
      </div>
      <RouteCards
        routes={routeData.routes}
        selected={selectedRoute?.kind ?? selectedKind}
        onSelect={setSelectedKind}
        loading={routesPending}
      />
      <Disclaimer detail={routeData.disclaimer} />
      {selectedRoute && (
        <RouteDetails
          route={selectedRoute}
          rated={rated.has(ratedKey)}
          onRate={() => setRateOpen(true)}
          onBusinessClick={onBusinessClick}
          selectedBusinessId={business?.id ?? null}
          mapsAvailable={mapsAvailable}
        />
      )}
    </div>
  )

  const panel = (
    <div className="space-y-6">
      {config.error && (
        <div className="rounded-2xl border border-danger/40 p-4 text-sm" role="alert">
          <p className="font-medium text-danger">Couldn't load SafePath settings.</p>
          <p className="mt-1 text-muted">{config.error.message}</p>
          <button type="button" className={`${btnSecondary} mt-3`} onClick={config.reload}>
            Retry
          </button>
        </div>
      )}
      <TripPlanner
        origin={origin}
        destination={destination}
        onChange={setField}
        onSwap={() => {
          setOrigin(destination)
          setDestination(origin)
        }}
        pickMode={pickMode}
        onPickModeChange={setPickMode}
        biasCenter={cfg?.center ?? FALLBACK_CENTER}
        bounds={cfg?.bounds ?? null}
      />
      <DepartureTime value={departure} onChange={setDeparture} night={night} />
      {routesSection}
      {cfg && weights && (
        <WeightSliders factors={cfg.factors} weights={weights} onChange={setWeights} isNight={routeData?.is_night} />
      )}
      <footer className="border-t border-line pt-4 text-xs text-muted">
        <p>Routing uses OpenStreetMap streets, municipal streetlight data and opening hours. Your choices stay on this device.</p>
        <a href="#/study" className={`${btnGhost} -ml-2 mt-1`}>
          User study mode
        </a>
      </footer>
    </div>
  )

  const peek = selectedRoute ? (
    <div className="space-y-2">
      <p className="text-sm text-fg">
        <span className="font-semibold">{ROUTE_KIND_LABEL[selectedRoute.kind]}</span> · {formatDuration(selectedRoute.duration_s)}{' '}
        · {formatDistance(selectedRoute.distance_m)} · comfort {Math.round(selectedRoute.comfort_score)}
      </p>
      <p className="text-xs text-muted">{selectedRoute.reason}</p>
      <Disclaimer compact />
    </div>
  ) : (
    <p className="text-sm text-muted">Choose a start and destination to compare routes.</p>
  )

  const overlays = (
    <>
      <div className="pointer-events-none absolute inset-x-3 top-3 flex flex-col items-end gap-2 md:flex-row md:items-start md:justify-between">
        <div className="flex flex-col items-start gap-2 self-stretch md:self-auto">
          {pickMode && (
            <MapNotice>
              <Icon name="pin" size={16} />
              Tap the map to set the {pickMode === 'origin' ? 'start' : 'destination'}
              <button type="button" className="ml-1 font-semibold text-accent-strong" onClick={() => setPickMode(null)}>
                Cancel
              </button>
            </MapNotice>
          )}
          {routes.error && routeKey && !routesPending && (
            <MapNotice tone="warn">
              <Icon name="alert" size={16} /> Routes unavailable
            </MapNotice>
          )}
          {lighting.error && layersVis.lighting && (
            <MapNotice tone="warn">
              <Icon name="alert" size={16} /> Lighting layer unavailable
            </MapNotice>
          )}
          {business && (
            <div className="hidden md:block">
              <BusinessPanel business={business} onClose={() => setBusiness(null)} timeLabel={timeLabel} />
            </div>
          )}
        </div>
        <LayerToggles
          value={layersVis}
          onChange={changeLayers}
          loading={{ lighting: lighting.loading, businesses: businessesLayerData.loading }}
        />
      </div>
      {business && (
        <div className="pointer-events-none absolute inset-x-2 bottom-2 z-10 flex justify-center md:hidden">
          <BusinessPanel business={business} onClose={() => setBusiness(null)} timeLabel={timeLabel} />
        </div>
      )}
      <div className="pointer-events-none absolute bottom-7 left-3 flex flex-col items-start gap-2 md:bottom-8">
        <div className={business ? 'hidden md:block' : ''}>
          <Legend
            theme={resolvedTheme}
            showRoute={Boolean(selectedRoute)}
            showLighting={layersVis.lighting}
            showBusinesses={shownBusinesses.length > 0}
          />
        </div>
        {selectedRoute && (
          <div className="pointer-events-auto hidden md:block">
            <Disclaimer compact />
          </div>
        )}
        <Attribution items={attribution} />
      </div>
    </>
  )

  const map = mapsAvailable ? (
    <MapView
      center={cfg?.center ?? FALLBACK_CENTER}
      layers={layers}
      colorScheme={resolvedTheme}
      origin={origin?.position}
      destination={destination?.position}
      onMapClick={handleMapClick}
      fitKey={fitKey}
      fitPoints={fitPoints}
      panTo={panTo}
      onZoomChange={(z) => setStreetLevel(z >= POLE_DOT_MIN_ZOOM)}
    >
      {overlays}
    </MapView>
  ) : (
    <div className="flex h-full items-center justify-center bg-surface-2 p-6 text-center text-sm text-muted">
      <div className="max-w-xs space-y-2">
        <Icon name="layers" size={28} className="mx-auto" />
        <p className="font-medium text-fg">Map disabled</p>
        <p>Set VITE_GOOGLE_MAPS_API_KEY to see routes, lighting and businesses on the map.</p>
        {business && (
          <div className="pt-2 text-left">
            <BusinessPanel business={business} onClose={() => setBusiness(null)} timeLabel={timeLabel} />
          </div>
        )}
        <Attribution items={attribution} />
      </div>
    </div>
  )

  return (
    <>
      <ResponsiveShell header={header} panel={panel} map={map} peek={peek} />
      {routeData && selectedRoute && (
        <RateRouteDialog
          open={rateOpen}
          requestId={routeData.request_id}
          routeKind={selectedRoute.kind}
          onClose={() => setRateOpen(false)}
          onSubmitted={() => {
            setRated((prev) => new Set(prev).add(ratedKey))
            setRateOpen(false)
          }}
        />
      )}
      <ReportSegmentDialog segment={segment} categories={cfg?.report_categories ?? []} onClose={() => setSegment(null)} />
    </>
  )
}
