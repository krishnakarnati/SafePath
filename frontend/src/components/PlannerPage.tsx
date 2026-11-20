import type { Layer } from '@deck.gl/core'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '../api/client'
import { BuddyPanel } from './buddy/BuddyPanel'
import type {
  AskResponse,
  Business,
  ConfigResponse,
  FactorKey,
  LatLng,
  LngLat,
  RouteKind,
  RouteRequest,
  Segment,
  Weights,
} from '../api/types'
import { useAccount } from '../hooks/useAccount'
import { useAccountPreferences } from '../hooks/useAccountPreferences'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useFetch } from '../hooks/useFetch'
import { useIsDesktop } from '../hooks/useMediaQuery'
import type { ThemeState } from '../hooks/useTheme'
import { BUSINESS_BADGE_ZOOM, splitBadges } from '../lib/businessMarkers'
import { departureIso, type Departure } from '../lib/departure'
import { formatLatLng } from '../lib/geo'
import { businessName } from '../lib/business'
import { locateForReport, nearestHelp, REPORTED_LINE, sameArea, unavoidedAreas } from '../lib/reportHere'
import { useMapsAvailable } from '../lib/mapsAvailable'
import { askedRoute, quotedList, tripFromAsk, type FoundPlaces } from '../lib/ask'
import { storedHome, storeHome } from '../lib/home'
import { voiceAvailable } from '../lib/recorder'
import { MAX_TRIP_STOPS, type PlaceValue, type Preset, type TripStop } from '../lib/places'
import { avoidancePolicy } from '../lib/avoidancePolicy'
import { storedAvoidPlaces, storeAvoidPlaces, type AvoidPlace } from '../lib/avoidPlaces'
import { storedWeights, storeWeights } from '../lib/preferences'
import { supabase } from '../lib/supabase'
import { uuid } from '../lib/session'
import { addStop, moveStop, quickPickTarget, removeStop, routeTripKey, selectedPlaces } from '../lib/tripStops'
import { groupOf, groupRoutes, type RouteGroup } from '../lib/routeGroups'
import { formatClock, formatDistance } from '../lib/time'
import { AskDialog } from './ask/AskDialog'
import { HomeDialog } from './ask/Home'
import { BusinessPanel } from './business/BusinessPanel'
import { DirectionsFields, type Field } from './directions/DirectionsFields'
import { DisclaimerLine } from './directions/DisclaimerLine'
import { AvoidPlacesDialog } from './directions/AvoidPlacesDialog'
import { PreferencesDialog } from './directions/PreferencesDialog'
import { RouteDetailsView } from './directions/RouteDetailsView'
import { RouteList, RouteSummary } from './directions/RouteList'
import { TripChanges } from './directions/TripChanges'
import { TripOptions } from './directions/TripOptions'
import { RateRouteDialog } from './feedback/RateRouteDialog'
import { ReportSegmentDialog } from './feedback/ReportSegmentDialog'
import { BottomSheet } from './layout/BottomSheet'
import { snapHeight, useViewportHeight, type Snap } from '../lib/sheet'
import { storedHeatmap, storeHeatmap } from '../lib/heatmap'
import { storedMapType, storeMapType, type MapType } from '../lib/mapType'
import { PanelCard } from './layout/PanelCard'
import { Attribution } from './map/Attribution'
import { LayerChips } from './map/LayerChips'
import {
  avoidPlacesLayer,
  businessDensityLayer,
  businessesLayer,
  helpLayer,
  lightingLayers,
  plannerRouteLayers,
  studyAreaLayer,
} from './map/layers'
import { LayersMenu, type LayerVisibility } from './map/LayersMenu'
import { MapControls, ReportButton } from './map/MapControls'
import { MapTypeToggle } from './map/MapTypeToggle'
import { MapNotice } from './map/MapNotice'
import { MapView } from './map/MapView'
import { AboutDialog } from './menu/AboutDialog'
import { AccountMenu } from './menu/AccountMenu'
import { AppMenu } from './menu/AppMenu'
import { DeleteAccountDialog } from './menu/DeleteAccountDialog'
import { QuickPicks } from './search/QuickPicks'
import { SearchPill } from './search/SearchPill'
import { btnPrimary, btnSecondary, btnText } from './ui/buttons'
import { Icon } from './ui/Icon'

const FALLBACK_CENTER: LatLng = { lat: 43.4643, lng: -80.5204 }
const NO_BUSINESSES: Business[] = []
const NO_AREAS: LatLng[] = []
const NO_KINDS: RouteKind[] = []
const PANEL_W = 400
const PANEL_GAP = 16
// Desktop: the floating panel stops this far above the bottom edge, so the bottom-left map controls
// (Satellite, Layers, key chips, attribution) can stay at the left edge without being covered.
const PANEL_BOTTOM_CLEARANCE = 92

function defaultWeights(cfg: ConfigResponse | null): Weights | null {
  if (!cfg) return null
  return Object.fromEntries(cfg.factors.map((f) => [f.key, f.default_weight])) as Weights
}

const presetPlace = (p: Preset): PlaceValue => ({ position: p.position, label: p.label, source: 'preset' })

export function PlannerPage({ theme }: { theme: ThemeState }) {
  const mapsAvailable = useMapsAvailable()
  const desktop = useIsDesktop()
  const [buddyOpen, setBuddyOpen] = useState(false)
  const vh = useViewportHeight()
  const config = useFetch('config', (signal) => api.getConfig({ signal }))
  const cfg = config.data
  const avoidPolicy = avoidancePolicy(cfg?.avoidance)
  const [panTarget, setPanTarget] = useState<{ key: string; position: LatLng } | null>(null)
  const phoneCard = useRef<HTMLDivElement>(null)
  const [phoneCardBottom, setPhoneCardBottom] = useState(0)
  useLayoutEffect(() => {
    if (desktop || !phoneCard.current) return
    const element = phoneCard.current
    const measure = () => setPhoneCardBottom(element.getBoundingClientRect().bottom)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    window.addEventListener('resize', measure)
    measure()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [desktop])

  // --- Trip state ---
  const [stops, setStops] = useState<TripStop[]>([
    { id: 'start', place: null },
    { id: 'end', place: null },
  ])
  const origin = stops[0].place
  const destination = stops[stops.length - 1].place
  const setOrigin = useCallback((place: PlaceValue | null) => {
    setStops((prev) => prev.map((s, i) => (i === 0 ? { ...s, place } : s)))
    setPanTarget(place ? { key: uuid(), position: place.position } : null)
  }, [])
  const setDestination = useCallback((place: PlaceValue | null) => {
    setStops((prev) => prev.map((s, i) => (i === prev.length - 1 ? { ...s, place } : s)))
    setPanTarget(place ? { key: uuid(), position: place.position } : null)
  }, [])
  const [focusStop, setFocusStop] = useState<string | null>(null)
  const [directionsOpen, setDirectionsOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [focusStart, setFocusStart] = useState(false)
  // Comfort preferences live on this device, and in the account when signed in.
  const [weightsOverride, setWeightsState] = useState<Weights | null>(storedWeights)
  const setWeights = useCallback((next: Weights | null) => {
    setWeightsState(next)
    storeWeights(next)
  }, [])
  const [savedAvoidPlaces, setAvoidPlacesState] = useState(() => storedAvoidPlaces())
  const avoidPlaces = useMemo(() => savedAvoidPlaces.slice(0, avoidPolicy.max_places), [savedAvoidPlaces, avoidPolicy.max_places])
  const [avoidOpen, setAvoidOpen] = useState(false)
  // A spoken request changes preferences for this trip only, on top of the saved ones, and can ask for a route.
  const [tripChanges, setTripChanges] = useState<Partial<Weights>>({})
  const [askedKind, setAskedKind] = useState<RouteKind | null>(null)
  const [askOpen, setAskOpen] = useState(false)
  const [askNotice, setAskNotice] = useState<string | null>(null)
  const [home, setHomeState] = useState(storedHome)
  const [homeOpen, setHomeOpen] = useState(false)
  const setHome = useCallback((next: LatLng | null) => {
    setHomeState(next)
    storeHome(next)
  }, [])
  const account = useAccount()
  const syncStatus = useAccountPreferences(supabase, account.user?.id ?? null, weightsOverride, setWeights)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [departure, setDeparture] = useState<Departure>({ mode: 'now' })
  // Normal navigation by default: the fastest route is selected; comfort/balanced are options.
  const [selectedKind, setSelectedKind] = useState<RouteKind>('fastest')
  // Balanced sits under "More options" (issue #31); closed for each new trip.
  const [moreOpen, setMoreOpen] = useState(false)
  const [pickMode, setPickMode] = useState<Field | null>(null)
  const [locating, setLocating] = useState(false)
  const [locateError, setLocateError] = useState<string | null>(null)
  const [userPosition, setUserPosition] = useState<LatLng | null>(null)

  // --- UI state ---
  const [layersVis, setLayersVis] = useState<LayerVisibility>({ lighting: false, businesses: false, help: false })
  const [mapType, setMapType] = useState<MapType>(storedMapType)
  const changeMapType = useCallback((next: MapType) => {
    setMapType(next)
    storeMapType(next)
  }, [])
  const [heatmap, setHeatmap] = useState(storedHeatmap)
  const changeHeatmap = useCallback((on: boolean) => {
    setHeatmap(on)
    storeHeatmap(on)
  }, [])
  const [lightingRequested, setLightingRequested] = useState(false)
  const [mapZoom, setMapZoom] = useState(15)
  const [business, setBusiness] = useState<Business | null>(null)
  const [segment, setSegment] = useState<Segment | null>(null)
  const [rateOpen, setRateOpen] = useState(false)
  const [prefsOpen, setPrefsOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [rated, setRated] = useState<ReadonlySet<string>>(new Set())
  // Report while walking (#57).
  const [reportHere, setReportHere] = useState<LatLng | null>(null)
  const [reportLocating, setReportLocating] = useState(false)
  const [reportFallback, setReportFallback] = useState<string | null>(null)
  const [helpNearHere, setHelpNearHere] = useState<ReturnType<typeof nearestHelp> | 'loading'>(null)
  // Spots to keep away from on this trip only; kept while the destination and stops stay the same.
  const [tripAvoid, setTripAvoid] = useState<{ key: string; areas: LatLng[] }>({ key: '', areas: [] })
  // The route to show once a reroute from here changes the start.
  const [nextKind, setNextKind] = useState<RouteKind | null>(null)
  const [sheetSnap, setSheetSnap] = useState<Snap>('peek')
  const [sheetPx, setSheetPx] = useState(0)
  const setAvoidPlaces = useCallback(
    (next: AvoidPlace[]) => {
      setAvoidPlacesState(next)
      storeAvoidPlaces(next, avoidPolicy)
      setPanTarget(null)
      setDetailsOpen(false)
      setRateOpen(false)
    },
    [avoidPolicy],
  )

  // A new trip starts on the fastest route again, or on the one a spoken request asked for
  // (adjust state during render, no effect needed).
  const tripKey = JSON.stringify(stops.map((s) => s.place?.position ?? null))
  const [prevTripKey, setPrevTripKey] = useState(tripKey)
  if (tripKey !== prevTripKey) {
    setPrevTripKey(tripKey)
    setSelectedKind(nextKind ?? askedKind ?? 'fastest')
    setNextKind(null)
    setMoreOpen(false)
    setDetailsOpen(false)
    setBusiness(null)
    setSegment(null)
    setRateOpen(false)
  }

  const defaults = defaultWeights(cfg)
  const savedWeights = weightsOverride ?? defaults
  const weights = savedWeights && { ...savedWeights, ...tripChanges }
  const preferencesChanged = Boolean(
    avoidPlaces.length ||
    Object.keys(tripChanges).length ||
    (weightsOverride && defaults && cfg?.factors.some((f) => weightsOverride[f.key] !== defaults[f.key])),
  )
  const depIso = departureIso(departure)
  const places = selectedPlaces(stops)
  const avoidKey = JSON.stringify(stops.slice(1).map((s) => s.place?.position ?? null))
  const tripAvoidAreas = tripAvoid.key === avoidKey ? tripAvoid.areas : NO_AREAS
  const maxAreas = avoidPolicy.max_areas ?? 5

  // --- Routes (debounced so preference taps and typing do not flood the API) ---
  const routeRequest: RouteRequest | null =
    origin && destination && weights && places
      ? {
          origin: origin.position,
          destination: destination.position,
          waypoints: places.slice(1, -1).map((p) => p.position),
          avoid_places: avoidPlaces.map((p) => p.position),
          ...(tripAvoidAreas.length ? { avoid_areas: tripAvoidAreas } : {}),
          departure_time: depIso,
          weights,
        }
      : null
  const routeKey = routeRequest ? JSON.stringify(routeRequest) : null
  const debouncedRouteKey = useDebouncedValue(routeKey, 400)
  const routes = useFetch(debouncedRouteKey, (signal) =>
    debouncedRouteKey
      ? api.postRoute(JSON.parse(debouncedRouteKey) as RouteRequest, avoidPolicy, { signal })
      : Promise.reject(new Error('no request')),
  )
  // Keep the last routes for the same itinerary while settings update. Never
  // label a different set/order of stops as the requested journey.
  const routeData =
    routeRequest && routes.dataKey && routeTripKey(routeRequest) === routeTripKey(JSON.parse(routes.dataKey) as RouteRequest)
      ? routes.data
      : null
  const routesPending = routeKey !== null && (routes.loading || routeKey !== debouncedRouteKey)
  const groups = useMemo(() => (routeData ? groupRoutes(routeData.routes, routeData.is_night) : []), [routeData])
  const selectedGroup: RouteGroup | null = groupOf(groups, selectedKind) ?? groups[0] ?? null
  const selectedRoute = selectedGroup?.route ?? null
  // A selected Balanced route keeps "More options" open, so the selection never disappears.
  const showMore = moreOpen || Boolean(selectedGroup?.secondary)
  // Routes not offered in the list aren't drawn on the map either (left out, or under closed "More options").
  const hiddenKinds = useMemo(() => {
    const listed = groups.filter((g) => showMore || !g.secondary).flatMap((g) => g.kinds)
    const hidden = (routeData?.routes ?? []).map((r) => r.kind).filter((k) => !listed.includes(k))
    return hidden.length ? hidden : NO_KINDS
  }, [groups, showMore, routeData])

  // --- Layers ---
  const lighting = useFetch(lightingRequested ? 'lighting' : null, (signal) => api.getLightingLayer({ signal }))
  const businessesKey = layersVis.businesses ? `businesses:${depIso ?? 'now'}` : null
  const businessesLayerData = useFetch(businessesKey, (signal) => api.getBusinessesLayer(depIso, { signal }))
  // The places never change during a session, so fetch them once (open/closed is judged at "now").
  const helpLayerData = useFetch(layersVis.help ? 'help' : null, (signal) => api.getHelpLayer(null, { signal }))

  const changeLayers = useCallback((next: LayerVisibility) => {
    if (next.lighting) setLightingRequested(true)
    setLayersVis(next)
  }, [])

  // --- Places & location ---
  const locateAsOrigin = useCallback(() => {
    setFocusStop(null)
    if (!('geolocation' in navigator)) {
      setLocateError('Location is not available in this browser.')
      return
    }
    setLocating(true)
    setLocateError(null)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false)
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude }
        setUserPosition(p)
        setOrigin({ position: p, label: 'Your location', source: 'gps' })
        setFocusStart(false)
        setFocusStop(null)
      },
      (err) => {
        setLocating(false)
        setFocusStart(true)
        setLocateError(err.code === err.PERMISSION_DENIED ? 'Location permission was denied.' : "Couldn't get your location.")
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    )
  }, [setOrigin])

  /** Start defaults to "Your location" when permission is already granted; otherwise ask for a start. */
  const ensureOrigin = useCallback(() => {
    const perms = navigator.permissions
    if (!perms?.query) {
      setFocusStart(true)
      return
    }
    perms
      .query({ name: 'geolocation' })
      .then((s) => (s.state === 'granted' ? locateAsOrigin() : setFocusStart(true)))
      .catch(() => setFocusStart(true))
  }, [locateAsOrigin])

  const openDirectionsTo = useCallback(
    (dest: PlaceValue) => {
      setDestination(dest)
      setDirectionsOpen(true)
      setSheetSnap('peek')
      if (!origin) ensureOrigin()
    },
    [origin, ensureOrigin, setDestination],
  )

  const setField = useCallback((field: Field, value: PlaceValue | null) => {
    setStops((prev) => prev.map((s) => (s.id === field ? { ...s, place: value } : s)))
    setPanTarget(value ? { key: uuid(), position: value.position } : null)
    setPickMode(null)
  }, [])

  /** Quick picks in directions fill whichever field is still empty. */
  const pickPreset = (p: Preset) => {
    if (!directionsOpen) openDirectionsTo(presetPlace(p))
    else {
      const target = quickPickTarget(stops, focusStop)
      if (target) setField(target.id, presetPlace(p))
    }
  }

  /** Fills in the trip from a spoken request. Its route stays selected (e.g. once "Your location" arrives) until Back. */
  const applyAsk = (answer: AskResponse, found: FoundPlaces) => {
    const next = tripFromAsk(stops, found, uuid)
    const kind = askedRoute(answer)
    if (kind) {
      setAskedKind(kind)
      setSelectedKind(kind)
    }
    setStops(next.stops)
    if (answer.departure) setDeparture(answer.departure)
    setTripChanges((prev) => ({ ...prev, ...answer.weights }))
    setAskNotice(
      next.missing.length
        ? `Couldn’t find ${quotedList(next.missing)} on the map. Choose ${next.missing.length > 1 ? 'them' : 'it'} above.`
        : null,
    )
    setDirectionsOpen(true)
    setSheetSnap('peek')
    setPanTarget(null)
    setPickMode(null)
    setFocusStop(null)
    if (next.locateOrigin) locateAsOrigin()
    else if (!next.stops[0].place) ensureOrigin()
  }

  // --- Report while walking (#57) ---
  const startReportHere = () => {
    setReportFallback(null)
    setReportLocating(true)
    void locateForReport().then((r) => {
      setReportLocating(false)
      if (!r.ok) {
        setReportFallback(
          r.reason === 'imprecise'
            ? "Couldn't pin down your street."
            : r.reason === 'denied'
              ? 'Location is off.'
              : "Couldn't find you.",
        )
        return
      }
      setUserPosition(r.position)
      setReportHere(r.position)
      setHelpNearHere('loading')
      api
        .getHelpLayer(null)
        .then((res) => setHelpNearHere(nearestHelp(res.places, r.position)))
        .catch(() => setHelpNearHere(null))
    })
  }
  const here = (p: LatLng): PlaceValue => ({ position: p, label: 'Your location', source: 'gps' })
  /** A new comfort route from where you are that keeps away from the spot you reported. */
  const rerouteFromHere = (p: LatLng) => {
    setTripAvoid({ key: avoidKey, areas: [...tripAvoidAreas, p].slice(-maxAreas) })
    setSelectedKind('comfort')
    if (!origin || origin.position.lat !== p.lat || origin.position.lng !== p.lng) setNextKind('comfort')
    setOrigin(here(p))
    setDetailsOpen(false)
    setReportHere(null)
  }
  const walkToHelp = (p: LatLng, place: Business) => {
    setStops([
      { id: 'start', place: here(p) },
      { id: 'end', place: { position: { lat: place.lat, lng: place.lng }, label: businessName(place), source: 'search' } },
    ])
    setPanTarget(null)
    setDetailsOpen(false)
    setReportHere(null)
  }

  const back = () => {
    setTripAvoid({ key: '', areas: [] })
    setReportFallback(null)
    setDirectionsOpen(false)
    setTripChanges({})
    setAskedKind(null)
    setAskNotice(null)
    setDetailsOpen(false)
    setStops([
      { id: 'start', place: null },
      { id: 'end', place: null },
    ])
    setFocusStop(null)
    setPanTarget(null)
    setPickMode(null)
    setBusiness(null)
    setFocusStart(false)
    setLocateError(null)
  }

  const handleMapClick = useCallback(
    (p: LatLng) => {
      const pin: PlaceValue = { position: p, label: `Dropped pin ${formatLatLng(p)}`, source: 'map' }
      if (pickMode) setField(pickMode, pin)
      else if (!directionsOpen) openDirectionsTo(pin)
      else if (stops.some((s) => !s.place)) setField(stops.find((s) => !s.place)!.id, pin)
      else setBusiness(null)
    },
    [pickMode, directionsOpen, stops, setField, openDirectionsTo],
  )

  const onSelectRoute = useCallback((kind: RouteKind) => setSelectedKind(kind), [])
  const onSegmentClick = useCallback((s: Segment) => {
    setReportFallback(null)
    setSegment(s)
  }, [])
  const onBusinessClick = useCallback((b: Business) => setBusiness(b), [])

  // --- Map layers ---
  const shownBusinesses: Business[] =
    (layersVis.businesses ? (businessesLayerData.data?.businesses ?? selectedRoute?.businesses) : selectedRoute?.businesses) ??
    NO_BUSINESSES
  // Split once per data change, not on every layer rebuild (zoom, theme, selection…).
  const businessGroups = useMemo(
    () => ({ open: shownBusinesses.filter((b) => b.open === true), closed: shownBusinesses.filter((b) => b.open !== true) }),
    [shownBusinesses],
  )
  // The glow only ever comes from the layer's own data: never from a route's places while it loads or after an error.
  const layerBusinesses = (layersVis.businesses && businessesLayerData.data?.businesses) || NO_BUSINESSES
  const densityOpen = useMemo(() => layerBusinesses.filter((b) => b.open === true), [layerBusinesses])
  // Badges are laid out per whole zoom level, so they don't flicker while pinch-zooming.
  const badgeZoom = Math.floor(mapZoom)
  const badgeSplit = useMemo(
    () => (badgeZoom >= BUSINESS_BADGE_ZOOM ? splitBadges(businessGroups.open, badgeZoom) : null),
    [businessGroups.open, badgeZoom],
  )
  // Police & hospitals: all of them with the layer on, else the ones near the route while that preference is on.
  const helpPreferred = (weights?.police ?? 0) > 0
  const routeHelp = helpPreferred ? selectedRoute?.help_places : undefined
  const shownHelp: Business[] = (layersVis.help ? (helpLayerData.data?.places ?? routeHelp) : routeHelp) ?? NO_BUSINESSES
  const resolvedTheme = theme.resolved
  const selectedPrimary = selectedGroup?.primary ?? selectedKind
  // Satellite imagery is dark whatever the theme.
  const overlayTheme = mapType === 'satellite' ? 'dark' : resolvedTheme
  const layers = useMemo(() => {
    const out: (Layer | null)[] = [studyAreaLayer(cfg?.study_area, resolvedTheme)]
    if (avoidPlaces.length) out.push(avoidPlacesLayer(avoidPlaces, avoidPolicy.radius_m))
    if (layersVis.lighting && lighting.data) {
      out.push(...lightingLayers(lighting.data.points, lighting.data.radius_m, overlayTheme, mapZoom, heatmap))
    }
    // The glow is for browsing the layer; a route's own places don't need it.
    out.push(businessDensityLayer(densityOpen, overlayTheme, mapZoom))
    if (routeData) {
      out.push(
        ...plannerRouteLayers({
          routes: routeData.routes,
          selected: selectedPrimary,
          hidden: hiddenKinds,
          theme: resolvedTheme,
          satellite: mapType === 'satellite',
          onSelectRoute,
          onSegmentClick,
        }),
      )
    }
    out.push(
      ...businessesLayer(
        businessGroups.open,
        businessGroups.closed,
        badgeSplit,
        onBusinessClick,
        business?.id ?? null,
        overlayTheme,
        mapZoom,
      ),
    )
    out.push(...helpLayer(shownHelp, onBusinessClick, business?.id ?? null, overlayTheme))
    return out.filter((l): l is Layer => l !== null)
  }, [
    cfg,
    avoidPlaces,
    avoidPolicy.radius_m,
    layersVis.lighting,
    densityOpen,
    overlayTheme,
    lighting.data,
    mapZoom,
    heatmap,
    routeData,
    selectedPrimary,
    hiddenKinds,
    resolvedTheme,
    mapType,
    onSelectRoute,
    onSegmentClick,
    businessGroups,
    badgeSplit,
    shownHelp,
    onBusinessClick,
    business,
  ])

  // --- Camera ---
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
    ? JSON.stringify([routeData.snapped.origin, ...(routeData.snapped.waypoints ?? []), routeData.snapped.destination])
    : bounds && stops.every((s) => !s.place)
      ? 'service-area'
      : null
  const panTo = routeData ? null : panTarget
  const fitPadding: google.maps.Padding = desktop
    ? { top: 48, bottom: 48, left: directionsOpen ? PANEL_W + PANEL_GAP * 3 : 48, right: 80 }
    : { top: phoneCardBottom + 12, bottom: 24, left: 24, right: 64 }

  const attribution = useMemo(() => [...(cfg?.attribution ?? []), ...(routeData?.attribution ?? [])], [cfg, routeData])
  const night = routeData ? { isNight: routeData.is_night, sunrise: routeData.sun.sunrise, sunset: routeData.sun.sunset } : null
  const timeLabel = departure.mode === 'now' || !depIso ? 'now' : `at ${formatClock(depIso)}`
  const ratedKey = routeData && selectedGroup ? `${routeData.request_id}:${selectedGroup.primary}` : ''

  // --- Panel pieces ---
  const askEnabled = Boolean(cfg?.ask?.enabled)
  const openAsk = askEnabled && voiceAvailable() ? () => setAskOpen(true) : undefined
  const menu = (
    <AppMenu
      theme={theme.preference}
      onTheme={theme.set}
      onAbout={() => setAboutOpen(true)}
      onAvoidPlaces={() => setAvoidOpen(true)}
    />
  )

  const fields = (
    <DirectionsFields
      stops={stops}
      focusStop={focusStop}
      onFocusStop={setFocusStop}
      onBlurStop={(id) => setFocusStop((active) => (active === id ? null : active))}
      onAdd={() => {
        if (stops.length >= MAX_TRIP_STOPS) return
        const id = uuid()
        setStops((prev) => addStop(prev, id))
        setPanTarget(null)
        setFocusStop(id)
        setPickMode(null)
      }}
      onRemove={(id) => {
        setStops((prev) => removeStop(prev, id))
        setPanTarget(null)
        setPickMode(null)
        setFocusStop(null)
      }}
      onReorder={(from, to) => {
        setStops((prev) => moveStop(prev, from, to))
        setPanTarget(null)
      }}
      onChange={setField}
      onSwap={() => {
        setStops((prev) => [...prev].reverse())
        setPanTarget(null)
        setPickMode(null)
      }}
      onBack={back}
      pickMode={pickMode}
      onPickMode={setPickMode}
      onLocate={locateAsOrigin}
      locating={locating}
      locateError={locateError}
      focusStart={focusStart}
      biasCenter={cfg?.center ?? FALLBACK_CENTER}
      bounds={bounds ?? null}
      menu={menu}
    />
  )
  const missingPicks =
    focusStop || stops.some((s) => !s.place) ? (
      <div className="pt-2 pl-12">
        <QuickPicks
          onPick={pickPreset}
          onBlur={() => setFocusStop(null)}
          label={quickPickTarget(stops, focusStop)?.id === stops[0].id ? 'Popular starting points' : 'Popular destinations'}
        />
      </div>
    ) : null

  const tripOptions = (
    <TripOptions
      departure={departure}
      onDeparture={setDeparture}
      night={night}
      onPreferences={() => setPrefsOpen(true)}
      preferencesChanged={preferencesChanged}
    />
  )
  const tripChangeChips = (
    <TripChanges
      changes={tripChanges}
      onRemove={(key: FactorKey) =>
        setTripChanges((prev) => {
          const next = { ...prev }
          delete next[key]
          return next
        })
      }
    />
  )
  const askNoticeLine = askNotice && (
    <p role="status" className="flex items-start gap-2 pt-3 text-sm text-muted">
      <Icon name="info" size={16} className="mt-0.5 shrink-0" />
      <span className="flex-1">{askNotice}</span>
      <button type="button" className="-mt-1 shrink-0 px-1 font-medium text-accent-strong" onClick={() => setAskNotice(null)}>
        OK
      </button>
    </p>
  )

  // A route through a recently reported place: offer to go round it (for this trip only), or say
  // there's no way round once that's been tried. Fastest never changes, so it points to the others.
  const freshAreas = unavoidedAreas(selectedRoute?.reported_areas, tripAvoidAreas)
  const throughAvoided = Boolean(selectedRoute?.reported_areas?.some((a) => tripAvoidAreas.some((b) => sameArea(a, b))))
  const fastestOnly = Boolean(selectedGroup && selectedGroup.kinds.every((k) => k === 'fastest'))
  const rerouteAround = () => {
    setTripAvoid({ key: avoidKey, areas: [...tripAvoidAreas, ...freshAreas].slice(-maxAreas) })
    // Fastest never changes, so switch to the other main option (Balanced stays under More options).
    if (selectedGroup?.kinds.includes('fastest')) setSelectedKind('comfort')
  }
  const canReport = directionsOpen && Boolean(routeData)
  const reportedAction = freshAreas.length ? (
    <button type="button" className={`${btnText} -ml-3`} onClick={rerouteAround} disabled={routesPending}>
      <Icon name="route" size={16} /> Reroute around it
    </button>
  ) : throughAvoided ? (
    <p className="text-sm text-muted">
      {fastestOnly
        ? 'The other routes keep away from it where they can.'
        : 'There’s no reasonable way around it on this walk. This route spends the least time there.'}
    </p>
  ) : null
  // Phone peek: one row, so the route summary stays in view (the full line is in the route's reason).
  const reportedNotice = selectedRoute?.reported_areas?.length ? (
    <div role="status" className="flex items-center gap-2 text-sm text-fg">
      <Icon name="alert" size={16} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1" title={REPORTED_LINE}>
        Recent reports on this route
      </span>
      {freshAreas.length > 0 && (
        <button
          type="button"
          className="min-h-9 shrink-0 rounded-full px-2 text-sm font-medium text-accent-strong hover:bg-accent-soft disabled:opacity-45"
          onClick={rerouteAround}
          disabled={routesPending}
        >
          Reroute around it
        </button>
      )}
    </div>
  ) : null

  const avoidanceNotice = routeData?.unavailable_routes?.length ? (
    <p role="status" className="py-2 text-sm text-muted">
      Only the fastest route is available. {routeData.unavailable_routes[0].reason}
    </p>
  ) : null
  let routeBody: ReactNode
  if (config.error) {
    routeBody = <ErrorBox title="Couldn't load SafePath settings." message={config.error.message} onRetry={config.reload} />
  } else if (!routeRequest) {
    routeBody = (
      <p className="py-4 text-[15px] text-muted">
        {!origin ? 'Choose a start to see walking routes.' : 'Choose all stops to see walking routes.'}
        {mapsAvailable && ' You can also tap the map.'}
      </p>
    )
  } else if (routes.error && !routesPending) {
    routeBody = <ErrorBox title="Couldn't get routes." message={routes.error.message} onRetry={routes.reload} />
  } else if (!routeData || !selectedGroup) {
    routeBody = (
      <div className="space-y-3 py-3" aria-busy="true" aria-label="Loading routes">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-14 animate-pulse rounded-xl bg-surface-2" />
        ))}
      </div>
    )
  } else if (detailsOpen) {
    routeBody = (
      <RouteDetailsView
        group={selectedGroup}
        onBack={() => setDetailsOpen(false)}
        rated={rated.has(ratedKey)}
        onRate={() => {
          if (!routesPending) setRateOpen(true)
        }}
        onBusinessClick={onBusinessClick}
        selectedBusinessId={business?.id ?? null}
        showHelpPlaces={helpPreferred}
        helpNearM={cfg?.help_near_m ?? 250}
        mapsAvailable={mapsAvailable}
        stopLabels={stops.map((s) => s.place?.label ?? '')}
      />
    )
  } else {
    routeBody = (
      <>
        {avoidanceNotice}
        <RouteList
          groups={groups}
          selected={selectedGroup}
          onSelect={(g) => setSelectedKind(g.primary)}
          showMore={showMore}
          onShowMore={setMoreOpen}
          selectedExtra={reportedAction}
          onDetails={() => {
            setDetailsOpen(true)
            if (!desktop) setSheetSnap('full')
          }}
          updating={routesPending}
        />
        <DisclaimerLine />
      </>
    )
  }

  const peek =
    routeData && selectedGroup && !routes.error ? (
      <>
        {avoidanceNotice}
        {reportedNotice}
        <RouteSummary group={selectedGroup} onExpand={() => setSheetSnap('half')} />
      </>
    ) : (
      <>
        {askNoticeLine}
        {routeBody}
      </>
    )

  // --- Map & overlays ---
  const sheetVisible = !desktop && directionsOpen
  const peekPx = snapHeight('peek', vh)
  const mapBottomInset = sheetVisible ? peekPx : 0
  // Phone: things anchored to the map's bottom edge float above the sheet when it's taller than peek.
  const aboveSheet = sheetVisible ? Math.max(0, sheetPx - peekPx) : 0
  const leftInset = desktop && directionsOpen ? PANEL_W + PANEL_GAP * 2 : PANEL_GAP

  const pickNotice = pickMode && (
    <MapNotice>
      <Icon name="pin" size={16} />
      Tap the map to set{' '}
      {stops.findIndex((s) => s.id === pickMode) === 0 ? 'the start' : `stop ${stops.findIndex((s) => s.id === pickMode)}`}
      <button type="button" className="ml-1 min-h-9 px-1 font-semibold text-accent-strong" onClick={() => setPickMode(null)}>
        Cancel
      </button>
    </MapNotice>
  )
  const reportNotice = reportFallback && (
    <MapNotice tone="warn">
      <Icon name="flag" size={16} />
      <span>{reportFallback} Tap your street on the route to report it.</span>
      <button
        type="button"
        className="ml-1 min-h-9 px-1 font-semibold text-accent-strong"
        onClick={() => setReportFallback(null)}
      >
        OK
      </button>
    </MapNotice>
  )
  const lightingNotice = lighting.error && layersVis.lighting && (
    <MapNotice tone="warn">
      <Icon name="alert" size={16} /> Streetlights unavailable
    </MapNotice>
  )
  const helpNotice = helpLayerData.error && layersVis.help && (
    <MapNotice tone="warn">
      <Icon name="alert" size={16} /> Police & hospitals unavailable
    </MapNotice>
  )

  const layersMenu = (
    <LayersMenu
      value={layersVis}
      onChange={changeLayers}
      heatmap={heatmap}
      onHeatmapChange={changeHeatmap}
      placement={desktop ? 'top-start' : 'bottom-end'}
      loading={{ lighting: lighting.loading, businesses: businessesLayerData.loading, help: helpLayerData.loading }}
    />
  )

  const mapTypeToggle = <MapTypeToggle value={mapType} onChange={changeMapType} />
  const accountMenu = (
    <AccountMenu
      account={account}
      syncStatus={syncStatus}
      onDelete={() => setDeleteOpen(true)}
      onBuddy={() => setBuddyOpen(true)}
      onHome={askEnabled ? () => setHomeOpen(true) : undefined}
      homeSet={home !== null}
    />
  )

  const mapOverlays = (
    <>
      {/* Bottom-left: layers (desktop), key chips and attribution. Hidden behind a full phone sheet. */}
      <div
        className={`pointer-events-none absolute flex max-w-[calc(100%-5rem)] flex-col items-start gap-2 transition-[left,bottom] duration-200 ${
          sheetVisible && sheetSnap === 'full' ? 'hidden' : ''
        }`}
        style={{ left: desktop ? PANEL_GAP : 8, bottom: 6 + aboveSheet }}
      >
        <div className="flex items-end gap-2">
          {desktop && layersMenu}
          {desktop && mapTypeToggle}
          <LayerChips
            lighting={layersVis.lighting}
            heatmap={heatmap}
            zoom={mapZoom}
            businesses={layersVis.businesses}
            help={layersVis.help}
            theme={overlayTheme}
          />
        </div>
        {/* Desktop: clear Google's logo in the corner. */}
        <div style={{ paddingLeft: desktop ? 70 : 0, marginBottom: desktop ? 0 : 22 }}>
          <Attribution items={attribution} />
        </div>
      </div>
      {/* Bottom-right: my location + zoom */}
      {!(sheetVisible && sheetSnap === 'full') && (
        <div
          className="pointer-events-none absolute right-3 transition-[bottom] duration-200 md:right-4"
          style={{ bottom: (desktop ? 28 : 24) + aboveSheet }}
        >
          <MapControls
            onLocated={setUserPosition}
            onReport={desktop && canReport ? startReportHere : undefined}
            reporting={reportLocating}
          />
        </div>
      )}
      {/* Phone: the right-hand column is crowded, so Report sits bottom-left, above the attribution. */}
      {!desktop && canReport && !(sheetVisible && sheetSnap === 'full') && (
        <div className="pointer-events-none absolute left-3 transition-[bottom] duration-200" style={{ bottom: 66 + aboveSheet }}>
          <ReportButton onClick={startReportHere} busy={reportLocating} />
        </div>
      )}
      {desktop && (pickNotice || reportNotice || lightingNotice || helpNotice) && (
        <div
          className="pointer-events-none absolute top-4 flex flex-col items-center gap-2"
          style={{ left: leftInset, right: 72 }}
        >
          {pickNotice}
          {reportNotice}
          {lightingNotice}
          {helpNotice}
        </div>
      )}
      {desktop && business && (
        <div
          className="pointer-events-none absolute w-[360px]"
          // In idle the quick-pick chips occupy the top row next to the search pill.
          style={{ left: directionsOpen ? leftInset : PANEL_GAP, top: directionsOpen ? PANEL_GAP : PANEL_GAP + 60 }}
        >
          <BusinessPanel business={business} onClose={() => setBusiness(null)} timeLabel={timeLabel} />
        </div>
      )}
    </>
  )

  const map = mapsAvailable ? (
    <MapView
      center={cfg?.center ?? FALLBACK_CENTER}
      layers={layers}
      colorScheme={resolvedTheme}
      mapType={mapType}
      stops={stops.flatMap((s, i) =>
        s.place
          ? [
              {
                id: s.id,
                position: s.place.position,
                label: i === 0 ? 'Start' : String(i),
                title: i === 0 ? 'Start' : `Stop ${i}: ${s.place.label}`,
              },
            ]
          : [],
      )}
      onMapClick={handleMapClick}
      fitKey={fitKey}
      fitPoints={fitPoints}
      fitPadding={fitPadding}
      panTo={panTo}
      onZoomChange={setMapZoom}
      userPosition={userPosition}
    >
      {mapOverlays}
    </MapView>
  ) : (
    <div className="flex h-full items-center justify-center bg-surface-2 p-6 text-center text-[15px] text-muted">
      <div className="max-w-xs space-y-2" style={desktop ? { marginLeft: PANEL_W } : undefined}>
        <Icon name="layers" size={28} className="mx-auto" />
        <p className="font-medium text-fg">Map preview is off</p>
        <p>Add VITE_GOOGLE_MAPS_API_KEY to see the map.</p>
        <Attribution items={attribution} />
      </div>
    </div>
  )

  const dialogs = (
    <>
      {buddyOpen && (
        <BuddyPanel
          key={JSON.stringify([weights, avoidPlaces])}
          origin={origin}
          destination={destination}
          departure={depIso}
          weights={weights}
          biasCenter={cfg?.center ?? FALLBACK_CENTER}
          avoidPlaces={avoidPlaces.map((p) => p.position)}
          bounds={bounds ?? null}
          onClose={() => {
            setBuddyOpen(false)
          }}
        />
      )}
      <AvoidPlacesDialog
        open={avoidOpen}
        onClose={() => setAvoidOpen(false)}
        places={avoidPlaces}
        onChange={setAvoidPlaces}
        center={cfg?.center ?? FALLBACK_CENTER}
        bounds={cfg?.bounds ?? null}
        policy={avoidPolicy}
      />
      {routeData && selectedGroup && (
        <RateRouteDialog
          open={rateOpen && !routesPending}
          requestId={routeData.request_id}
          routeKind={selectedGroup.primary}
          onClose={() => setRateOpen(false)}
          onSubmitted={() => {
            setRated((prev) => new Set(prev).add(ratedKey))
            setRateOpen(false)
          }}
        />
      )}
      <ReportSegmentDialog
        segment={segment}
        here={segment ? null : reportHere}
        categories={cfg?.report_categories ?? []}
        onClose={() => {
          setSegment(null)
          setReportHere(null)
        }}
        afterHere={
          reportHere && (
            <div className="divide-y divide-line rounded-xl bg-surface-2 px-3">
              <div className="flex items-center gap-3 py-3">
                <p className="flex-1 text-[15px] text-fg">Reroute through busier streets?</p>
                <button type="button" className={btnPrimary} onClick={() => rerouteFromHere(reportHere)}>
                  Reroute
                </button>
              </div>
              {helpNearHere === 'loading' ? (
                <p className="py-3 text-sm text-muted">Finding the nearest help…</p>
              ) : helpNearHere ? (
                <div className="flex items-center gap-3 py-3">
                  <p className="min-w-0 flex-1 text-sm">
                    <span className="block font-medium text-fg">{businessName(helpNearHere.place)}</span>
                    <span className="text-muted">
                      Nearest {helpNearHere.place.category === 'police' ? 'police station' : 'hospital'} ·{' '}
                      <span className="whitespace-nowrap">{formatDistance(helpNearHere.distance_m)}</span>
                    </span>
                  </p>
                  <button type="button" className={btnSecondary} onClick={() => walkToHelp(reportHere, helpNearHere.place)}>
                    Walk there
                  </button>
                </div>
              ) : null}
            </div>
          )
        }
      />
      {cfg && weights && (
        <PreferencesDialog
          open={prefsOpen}
          onClose={() => setPrefsOpen(false)}
          factors={cfg.factors}
          weights={savedWeights ?? weights}
          onChange={(next, chosen) => {
            setWeights(next)
            // A setting chosen here replaces the spoken one for this trip, even when it's the saved value.
            setTripChanges((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !chosen.includes(k as FactorKey))))
          }}
          tripChanged={Object.keys(tripChanges).length > 0}
          onAvoidPlaces={() => {
            setPrefsOpen(false)
            setAvoidOpen(true)
          }}
          avoidCount={avoidPlaces.length}
          isNight={routeData?.is_night}
        />
      )}
      {cfg?.ask?.enabled && (
        <>
          <AskDialog
            open={askOpen}
            onClose={() => setAskOpen(false)}
            maxSeconds={cfg.ask.max_seconds}
            home={home}
            onHome={setHome}
            center={cfg.center}
            bounds={cfg.bounds}
            onApply={applyAsk}
          />
          <HomeDialog
            open={homeOpen}
            onClose={() => setHomeOpen(false)}
            home={home}
            onChange={setHome}
            center={cfg.center}
            bounds={cfg.bounds}
          />
        </>
      )}
      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} disclaimer={cfg?.disclaimer} attribution={attribution} />
      {account.available && (
        <DeleteAccountDialog
          open={deleteOpen}
          email={account.user?.email ?? null}
          onClose={() => setDeleteOpen(false)}
          onConfirm={account.deleteAccount}
        />
      )}
    </>
  )

  // --- Layout ---
  if (desktop) {
    return (
      <div className="relative h-dvh w-full overflow-hidden bg-bg">
        <div className="absolute inset-0">{map}</div>
        <div
          className="pointer-events-none absolute flex flex-col gap-3"
          style={{ left: PANEL_GAP, top: PANEL_GAP, bottom: PANEL_BOTTOM_CLEARANCE, width: PANEL_W }}
        >
          {!directionsOpen ? (
            <>
              <SearchPill
                value={destination}
                onChange={(v) => v && openDirectionsTo(v)}
                biasCenter={cfg?.center ?? FALLBACK_CENTER}
                bounds={bounds ?? null}
                menu={menu}
                onAsk={openAsk}
              />
              {config.error && (
                <PanelCard className="p-4">
                  <ErrorBox title="Couldn't load SafePath settings." message={config.error.message} onRetry={config.reload} />
                </PanelCard>
              )}
            </>
          ) : (
            <PanelCard className="flex max-h-full min-h-0 flex-col">
              <div className="border-b border-line px-3 pt-3 pb-2">
                {fields}
                {missingPicks}
                <div className="mt-1">{tripOptions}</div>
                {tripChangeChips}
              </div>
              <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4">
                {askNoticeLine}
                {routeBody}
              </div>
            </PanelCard>
          )}
        </div>
        {!directionsOpen && (
          <div
            className="pointer-events-none absolute flex h-12 items-center"
            style={{ left: PANEL_W + PANEL_GAP * 2, right: PANEL_GAP + 56, top: PANEL_GAP }}
          >
            <QuickPicks onPick={pickPreset} />
          </div>
        )}
        {/* Top-right: account (profile picture, or a grey icon to sign in). */}
        <div className="pointer-events-none absolute flex h-12 items-center" style={{ right: PANEL_GAP, top: PANEL_GAP }}>
          {accountMenu}
        </div>
        {dialogs}
      </div>
    )
  }

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-bg">
      <div className="absolute inset-x-0 top-0" style={{ bottom: mapBottomInset }}>
        {map}
      </div>
      {/* Top: search pill (idle) or the From/To card (directions) */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 space-y-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <div ref={phoneCard} className="space-y-2">
          {!directionsOpen ? (
            <>
              <SearchPill
                value={destination}
                onChange={(v) => v && openDirectionsTo(v)}
                biasCenter={cfg?.center ?? FALLBACK_CENTER}
                bounds={bounds ?? null}
                menu={menu}
                onAsk={openAsk}
              />
              <QuickPicks onPick={pickPreset} />
            </>
          ) : (
            <PanelCard className="px-1.5 py-2">
              {fields}
              {missingPicks}
            </PanelCard>
          )}
        </div>
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col items-start gap-2">
            {pickNotice}
            {reportNotice}
            {lightingNotice}
            {helpNotice}
          </div>
          <div className="flex flex-col items-end gap-2">
            {accountMenu}
            {mapsAvailable && layersMenu}
            {mapsAvailable && mapTypeToggle}
          </div>
        </div>
        {!directionsOpen && config.error && (
          <PanelCard className="pointer-events-auto p-4">
            <ErrorBox title="Couldn't load SafePath settings." message={config.error.message} onRetry={config.reload} />
          </PanelCard>
        )}
      </div>
      {sheetVisible && (
        <BottomSheet snap={sheetSnap} onSnapChange={setSheetSnap} peek={peek} onHeightChange={setSheetPx} label="Route options">
          <div className="pb-1">
            {tripOptions}
            {tripChangeChips}
          </div>
          <div className="border-t border-line">
            {askNoticeLine}
            {routeBody}
          </div>
        </BottomSheet>
      )}
      {business && (
        <div className="pointer-events-none fixed inset-x-2 bottom-2 z-30 flex justify-center">
          <BusinessPanel business={business} onClose={() => setBusiness(null)} timeLabel={timeLabel} />
        </div>
      )}
      {dialogs}
    </div>
  )
}

function ErrorBox({ title, message, onRetry }: { title: string; message: string; onRetry: () => void }) {
  return (
    <div className="py-4" role="alert">
      <p className="text-[15px] font-medium text-fg">{title}</p>
      <p className="mt-1 text-[14px] text-muted">{message}</p>
      <button type="button" className={`${btnSecondary} mt-3`} onClick={onRetry}>
        Try again
      </button>
    </div>
  )
}
