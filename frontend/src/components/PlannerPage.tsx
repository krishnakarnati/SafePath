import { cyclingErrorMessage } from '../lib/cyclingPresentation'
import type { TransportMode } from '../api/types'
import {
  CYCLING_DEFAULTS,
  CYCLING_FACTORS,
  cyclingLevelValue,
  cyclingValueLevel,
  storedCyclingPreferences,
  storeCyclingPreferences,
  storedTransportMode,
  storeTransportMode,
} from '../lib/cyclingPreferences'
import type { Layer } from '@deck.gl/core'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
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
import { useBackClose } from '../hooks/useBackClose'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useFetch, useOnline } from '../hooks/useFetch'
import { useIsDesktop } from '../hooks/useMediaQuery'
import { useMapBars, type ThemeState } from '../hooks/useTheme'
import { BUSINESS_BADGE_ZOOM, splitBadges } from '../lib/businessMarkers'
import { departureIso, type Departure } from '../lib/departure'
import { formatLatLng } from '../lib/geo'
import { businessName } from '../lib/business'
import { locateForReport, nearestHelp, REPORTED_LINE, sameArea, unavoidedAreas } from '../lib/reportHere'
import { useMapsAvailable } from '../lib/mapsAvailable'
import { askUiEffects, askedRoute, tripFromAsk, unfilledNotice, type FoundPlaces } from '../lib/ask'
import { storedHome, storeHome } from '../lib/home'
import { getPosition, permissionState, type LocationError } from '../lib/location'
import { AREA_MESSAGES, inServiceArea, routeLimitNotice } from '../lib/serviceArea'
import { voiceAvailable } from '../lib/recorder'
import { MAX_TRIP_STOPS, type PlaceValue, type Preset, type TripStop } from '../lib/places'
import { avoidancePolicy } from '../lib/avoidancePolicy'
import { storedAvoidPlaces, storeAvoidPlaces, type AvoidPlace } from '../lib/avoidPlaces'
import { storedWeights, storeWeights } from '../lib/preferences'
import { supabase } from '../lib/supabase'
import { uuid } from '../lib/session'
import { addStop, insertStop, moveStop, quickPickTarget, removeStop, routeTripKey, selectedPlaces } from '../lib/tripStops'
import { groupOf, groupRoutes, type RouteGroup } from '../lib/routeGroups'
import { formatClock, formatDistance } from '../lib/time'
import { AskDialog } from './ask/AskDialog'
import { HomeDialog } from './ask/Home'
import { BusinessPanel } from './business/BusinessPanel'
import { DirectionsFields, type Field } from './directions/DirectionsFields'
import { DisclaimerLine } from './directions/DisclaimerLine'
import { AvoidPlacesDialog } from './directions/AvoidPlacesDialog'
import { PreferencesDialog } from './directions/PreferencesDialog'
import { RouteCards } from './directions/RouteCards'
import { RouteDetailsView } from './directions/RouteDetailsView'
import { RouteList } from './directions/RouteList'
import { TripChanges } from './directions/TripChanges'
import { TripCyclingChanges } from './directions/TripCyclingChanges'
import { RouteTripOptions, TripOptions, DepartureOptions } from './directions/TripOptions'
import { TripSummary } from './directions/TripSummary'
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
import { InstallInvite } from './menu/InstallInvite'
import { QuickPicks } from './search/QuickPicks'
import { SearchPill } from './search/SearchPill'
import { SearchScreen } from './search/SearchScreen'
import { btnPrimary, btnSecondary, btnText, mapButton } from './ui/buttons'
import { Icon } from './ui/Icon'

const FALLBACK_CENTER: LatLng = { lat: 43.4643, lng: -80.5204 }
const NO_BUSINESSES: Business[] = []
const NO_AREAS: LatLng[] = []
const PANEL_W = 400
const PANEL_GAP = 16
// Desktop: the side panels (directions, and Buddy Matching's md:bottom) stop this far above the map's bottom edge, which
// is above an iPad's home indicator, so the bottom-left map controls (Satellite, Layers, key chips, attribution) can stay
// at the left edge without being covered.
const PANEL_BOTTOM_CLEARANCE = 92
// Desktop: `px` below the top inset, which is an iPad's status bar where the page runs under it (0 elsewhere).
const belowTopInset = (px: number) => `calc(${px}px + env(safe-area-inset-top))`

function defaultWeights(cfg: ConfigResponse | null): Weights | null {
  if (!cfg) return null
  return Object.fromEntries(cfg.factors.map((f) => [f.key, f.default_weight])) as Weights
}

const ALL_MAP_BUTTONS = { zoom: true, location: true }
// Phone: the route cards end this far above where Google's logo and links sit (index.css .map-under-home-indicator,
// --google-row-bottom): the logo's 26px and 4px between.
const CARDS_OVER_GOOGLE_ROW = 30

/**
 * Phone, on the plain map: which map buttons fit between Layers (44px, 8px below the card; Satellite is a switch in it,
 * and the account button is in the search pill) and the stack 24px above the map's bottom edge (my location, then zoom:
 * 145px, or 44px without zoom), with 8px between them. The least needed go first: zoom (pinch and double-tap still
 * zoom), then my location. With the routes, the buttons have places of their own (see the route view).
 */
function phoneMapButtons(cardBottom: number, mapBottom: number): typeof ALL_MAP_BUTTONS {
  const room = mapBottom - 24 - (cardBottom + 52 + 8)
  // Nothing measured yet (no layout), so nothing to run into.
  if (!mapBottom || room >= 145) return ALL_MAP_BUTTONS
  return { zoom: false, location: room >= 44 }
}

/**
 * Runs a change at once, or, while a press is under way (a mouse's or a tap's), once it has had its click. Focus leaves a
 * field as the press starts and the click comes as it ends: a change of layout in between would move what's under the
 * pointer, and the click would land on something else. At the click, the changes can still bring something new under
 * the pointer, like the menu of a button they moved: the second tap of a double tap, there and straight after, was
 * aimed before that, so it does nothing.
 */
function useAfterPress(): (change: () => void) => void {
  const pressing = useRef(false)
  const waiting = useRef<(() => void)[]>([])
  useEffect(() => {
    // The last click that had changes waiting, and where what it landed on was before they ran.
    let last: { target: Element; box: DOMRect; x: number; y: number; at: number } | null = null
    // This press comes straight after that click, at the same spot, and what that landed on has moved since.
    let stale = false
    const down = (e: MouseEvent) => {
      pressing.current = true
      stale = false
      if (last && e.timeStamp - last.at < 500 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 24) {
        const box = last.target.getBoundingClientRect()
        stale = box.top !== last.box.top || box.left !== last.box.left
      }
      // Focus stays where it is.
      if (stale) e.preventDefault()
    }
    const done = () => {
      pressing.current = false
      for (const change of waiting.current.splice(0)) change()
    }
    const click = (e: MouseEvent) => {
      if (stale) {
        e.preventDefault()
        e.stopImmediatePropagation()
      } else {
        last =
          waiting.current.length && e.target instanceof Element
            ? { target: e.target, box: e.target.getBoundingClientRect(), x: e.clientX, y: e.clientY, at: e.timeStamp }
            : null
      }
      stale = false
      done()
    }
    // A press that ends without a click: let go off the window, a drag (it ends in a dragend, with no mouseup) or a
    // context menu (on a Mac, the menu takes the mouseup). A click would have come in the same task as the mouseup.
    const ends = ['mouseup', 'dragend', 'contextmenu']
    const up = () =>
      window.setTimeout(() => {
        stale = false
        done()
      })
    document.addEventListener('mousedown', down, true)
    document.addEventListener('click', click, true)
    for (const type of ends) document.addEventListener(type, up, true)
    return () => {
      document.removeEventListener('mousedown', down, true)
      document.removeEventListener('click', click, true)
      for (const type of ends) document.removeEventListener(type, up, true)
    }
  }, [])
  return useCallback((change: () => void) => {
    if (pressing.current) waiting.current.push(change)
    else change()
  }, [])
}

const presetPlace = (p: Preset): PlaceValue => ({ position: p.position, label: p.label, source: 'preset' })

export function PlannerPage({ theme }: { theme: ThemeState }) {
  const mapsAvailable = useMapsAvailable()
  const desktop = useIsDesktop()
  const [buddyOpen, setBuddyOpen] = useState(false)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const vh = useViewportHeight()
  const config = useFetch('config', (signal) => api.getConfig({ signal }))
  const cfg = config.data
  const studyArea = cfg?.study_area
  const online = useOnline()
  const avoidPolicy = avoidancePolicy(cfg?.avoidance)
  const [panTarget, setPanTarget] = useState<{ key: string; position: LatLng } | null>(null)
  const phoneCard = useRef<HTMLDivElement>(null)
  const phoneMap = useRef<HTMLDivElement>(null)
  const [phoneCardBottom, setPhoneCardBottom] = useState(0)
  const [phoneMapBottom, setPhoneMapBottom] = useState(0)
  useLayoutEffect(() => {
    if (desktop || !phoneCard.current || !phoneMap.current) return
    const element = phoneCard.current
    const mapBox = phoneMap.current
    const measure = () => {
      setPhoneCardBottom(element.getBoundingClientRect().bottom)
      setPhoneMapBottom(mapBox.getBoundingClientRect().bottom)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    observer.observe(mapBox)
    window.addEventListener('resize', measure)
    // Chrome on Android moves a tap on the card's empty space onto the nearest thing it treats as tappable, like the
    // sheet's handle just below. A click listener of its own makes the card count, so the tap stays on the card.
    const noop = () => {}
    element.addEventListener('click', noop)
    measure()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      element.removeEventListener('click', noop)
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
  // A quick pick in the card has focus (from the keyboard): the row stays until focus leaves it, so a pick that fills the
  // last stop doesn't take the focused chip away and drop focus to the page.
  const [pickFocused, setPickFocused] = useState(false)
  // The stop a focused chip filled. With none left empty, the next chip corrects it, as it would a focused field.
  const [pickedStop, setPickedStop] = useState<string | null>(null)
  // The quick picks go when focus leaves, but not in the middle of the press that took it.
  const afterPress = useAfterPress()
  const [directionsOpen, setDirectionsOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [focusStart, setFocusStart] = useState(false)
  // Phone: the search screen, open on purpose (it also shows while a place is still missing), and the field that a
  // pick from its list fills (none: the first empty one).
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchField, setSearchField] = useState<string | null>(null)
  // The start is on its way: SafePath is checking whether it may use your location, then finding you.
  const [originPending, setOriginPending] = useState(false)
  // "Your location" was picked in the search screen; it closes once the position is in, as for any other pick.
  const [locateFromSearch, setLocateFromSearch] = useState(false)
  // Phone: height of the route cards along the map's bottom (with the disclaimer under them).
  const [cardsPx, setCardsPx] = useState(0)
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
  const [tripCyclingChanges, setTripCyclingChanges] = useState<Partial<Omit<typeof cyclingPreferences, 'route_directness'>>>({})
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
  const [mode, setMode] = useState<TransportMode>(storedTransportMode)
  const [cyclingPreferences, setCyclingPreferences] = useState(storedCyclingPreferences)
  const cyclingPreferencesForTrip = { ...cyclingPreferences, ...tripCyclingChanges }
  const changeCyclingPreferences = (next: typeof cyclingPreferences, chosen: (keyof typeof cyclingPreferences)[] = []) => {
    setCyclingPreferences(next)
    storeCyclingPreferences(next)
    if (chosen.length) {
      const changed = new Set(chosen)
      setTripCyclingChanges((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([key]) => !changed.has(key as keyof typeof cyclingPreferences))),
      )
    }
  }
  const [departure, setDeparture] = useState<Departure>({ mode: 'now' })
  // The most comfortable route is selected by default; fastest/balanced are options.
  const [selectedKind, setSelectedKind] = useState<RouteKind>('comfort')
  const [pickMode, setPickMode] = useState<Field | null>(null)
  const [locating, setLocating] = useState(false)
  const [locateError, setLocateError] = useState<string | null>(null)
  const [userPosition, setUserPosition] = useState<LatLng | null>(null)
  // What the map's location button couldn't do. The notice has no close button, so it goes after a few seconds.
  const [mapLocateError, setMapLocateError] = useState<string | null>(null)
  useEffect(() => {
    if (!mapLocateError) return
    const timer = window.setTimeout(() => setMapLocateError(null), 6000)
    return () => window.clearTimeout(timer)
  }, [mapLocateError])
  // A tap on the map, or where you are, outside SafePath's area: a note that it isn't covered, gone after a few seconds.
  const [areaNote, setAreaNote] = useState<string | null>(null)
  useEffect(() => {
    if (!areaNote) return
    const timer = window.setTimeout(() => setAreaNote(null), 6000)
    return () => window.clearTimeout(timer)
  }, [areaNote])
  const onMapLocated = useCallback(
    (p: LatLng) => {
      setUserPosition(p)
      setAreaNote(inServiceArea(studyArea, p) ? null : AREA_MESSAGES.location)
    },
    [studyArea],
  )
  // The map's data credit takes room a phone's map needs. OpenStreetMap's attribution guidelines let it fold away after
  // five seconds, as long as the licences stay easy to find: About & data sources lists them.
  const [creditShown, setCreditShown] = useState(true)
  useEffect(() => {
    if (desktop) return
    const timer = window.setTimeout(() => setCreditShown(false), 5000)
    return () => window.clearTimeout(timer)
  }, [desktop])

  // --- UI state ---
  const [layersVis, setLayersVis] = useState<LayerVisibility>({ lighting: false, businesses: false, help: false })
  const [layersMenuOpen, setLayersMenuOpen] = useState(false)
  const [mapType, setMapType] = useState<MapType>(storedMapType)
  const changeMapType = useCallback((next: MapType) => {
    setMapType(next)
    storeMapType(next)
  }, [])
  useMapBars(mapsAvailable ? mapType : null)
  const [heatmap, setHeatmap] = useState(storedHeatmap)
  const changeHeatmap = useCallback((on: boolean) => {
    setHeatmap(on)
    storeHeatmap(on)
  }, [])
  const [lightingRequested, setLightingRequested] = useState(false)
  const [mapZoom, setMapZoom] = useState(15)
  // In quarter levels: a pinch changes the zoom on every frame, and redrawing this whole page and its map layers that
  // often makes it stutter on a phone. Rounded down, so whole levels (where layers change look) are still exact.
  const onZoomChange = useCallback((zoom: number) => setMapZoom(Math.floor(zoom * 4) / 4), [])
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

  // A new trip starts on the most comfortable route again, or on the one a spoken request asked for
  // (adjust state during render, no effect needed).
  const tripKey = JSON.stringify(stops.map((s) => s.place?.position ?? null))
  const [prevTripKey, setPrevTripKey] = useState(tripKey)
  if (tripKey !== prevTripKey) {
    setPrevTripKey(tripKey)
    setSelectedKind(nextKind ?? askedKind ?? 'comfort')
    setNextKind(null)
    setDetailsOpen(false)
    setBusiness(null)
    setSegment(null)
    setRateOpen(false)
  }
  // The location message under the start goes once a start is chosen some other way (typed, a quick pick, the map).
  const [prevOrigin, setPrevOrigin] = useState(origin)
  if (origin !== prevOrigin) {
    setPrevOrigin(origin)
    if (origin) setLocateError(null)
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
          ...(mode === 'cycling'
            ? { mode, cycling_preferences: cyclingPreferencesForTrip }
            : {
                avoid_places: avoidPlaces.map((p) => p.position),
                ...(tripAvoidAreas.length ? { avoid_areas: tripAvoidAreas } : {}),
                weights,
              }),
          departure_time: depIso,
        }
      : null
  const routeKey = routeRequest ? JSON.stringify(routeRequest) : null
  const debouncedRouteKey = useDebouncedValue(routeKey, 400)
  const routes = useFetch(debouncedRouteKey, (signal) =>
    debouncedRouteKey
      ? (() => {
          const request = JSON.parse(debouncedRouteKey) as RouteRequest
          return request.mode === 'cycling'
            ? api.postCyclingRoute(request, { signal })
            : api.postRoute(request, avoidPolicy, { signal })
        })()
      : Promise.reject(new Error('no request')),
  )
  useEffect(() => {
    if (mode !== 'cycling' || !routes.error?.message.includes('Cycling is initializing')) return
    const timer = window.setTimeout(routes.reload, 1500)
    return () => window.clearTimeout(timer)
  }, [mode, routes.error, routes.reload])
  const retryRoutes = () => {
    if (mode === 'cycling' && routes.error?.message.startsWith('Cycling data unavailable'))
      void api
        .retryCycling()
        .catch(() => undefined)
        .then(routes.reload)
    else routes.reload()
  }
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
  // The fields "Your location" is on its way for, each with its latest lookup. Only that lookup may fill the field: an
  // earlier one answering late is dropped, and so is the latest once something else is chosen for the field.
  const locatingFor = useRef(new Map<Field, number>())
  const lastLookup = useRef(0)
  const setField = useCallback((field: Field, value: PlaceValue | null) => {
    if (locatingFor.current.delete(field)) setLocating(locatingFor.current.size > 0)
    setStops((prev) => prev.map((s) => (s.id === field ? { ...s, place: value } : s)))
    setPanTarget(value ? { key: uuid(), position: value.position } : null)
    setPickMode(null)
  }, [])

  /** Fills `field` (`start`: the trip's start) with where you are, unless something else is chosen for it first. */
  const locateInto = useCallback(
    (field: Field, start: boolean) => {
      setFocusStop(null)
      const lookup = ++lastLookup.current
      locatingFor.current.set(field, lookup)
      setLocating(true)
      setLocateError(null)
      void getPosition().then(
        (p) => {
          setUserPosition(p)
          if (locatingFor.current.get(field) !== lookup) return
          locatingFor.current.delete(field)
          setLocating(locatingFor.current.size > 0)
          // Somewhere SafePath doesn't cover: say so now, rather than fail when the routes load.
          if (!inServiceArea(studyArea, p)) {
            setLocateFromSearch(false)
            if (start) setFocusStart(true)
            setLocateError(AREA_MESSAGES.location)
            return
          }
          // Not setField: a place being picked on the map meanwhile stays in pick mode.
          setStops((prev) =>
            prev.map((s) => (s.id === field ? { ...s, place: { position: p, label: 'Your location', source: 'gps' } } : s)),
          )
          setPanTarget({ key: uuid(), position: p })
          setFocusStart(false)
          setFocusStop(null)
        },
        (err: LocationError) => {
          if (locatingFor.current.get(field) !== lookup) return
          locatingFor.current.delete(field)
          setLocating(locatingFor.current.size > 0)
          // Nothing was chosen, so the search screen stays open, with the reason.
          setLocateFromSearch(false)
          if (start) setFocusStart(true)
          setLocateError(
            err.denied
              ? `Location is off for SafePath. Turn it on in your settings, or ${start ? 'type a start address' : 'search for a place'}.`
              : "Couldn't get your location.",
          )
        },
      )
    },
    [studyArea],
  )
  const startId = stops[0].id
  const locateAsOrigin = useCallback(() => locateInto(startId, true), [locateInto, startId])

  /** Start defaults to "Your location" when permission is already granted; otherwise ask for a start. */
  const ensureOrigin = useCallback(
    (targetId = startId) => {
      setOriginPending(true)
      void permissionState().then((state) => {
        setOriginPending(false)
        if (state === 'granted') locateInto(targetId, true)
        else setFocusStart(true)
      })
    },
    [locateInto, startId],
  )

  const openDirectionsTo = useCallback(
    (dest: PlaceValue) => {
      setDestination(dest)
      setDirectionsOpen(true)
      setSheetSnap('peek')
      setSearchOpen(false)
      setSearchField(null)
      if (!origin) ensureOrigin()
    },
    [origin, ensureOrigin, setDestination],
  )

  // --- Phone: the search screen ---
  const tripComplete = stops.every((s) => s.place)
  // A pick from the search screen's list fills the field last focused, else the first one still empty.
  const activeField = stops.find((s) => s.id === searchField)?.id ?? stops.find((s) => !s.place)?.id ?? stops[stops.length - 1].id
  // It shows while choosing places on purpose, and whenever one is missing, except while your location is on its way
  // for the start (the routes follow it) and while a place is being picked on the map.
  const showSearch =
    !desktop && directionsOpen && pickMode === null && (searchOpen || (!tripComplete && !locating && !originPending))
  // Phone: the map with the trip and its routes.
  const routeView = !desktop && directionsOpen && !showSearch

  /** Opens the search screen on `field`, or on the destination. At once, so the field's focus is part of the tap and an
   *  iPhone opens its keyboard. */
  const openSearch = (field: Field | null) => {
    flushSync(() => {
      if (!directionsOpen) {
        setDirectionsOpen(true)
        if (!origin) ensureOrigin()
      }
      setSearchOpen(true)
      setSearchField(field ?? stops[stops.length - 1].id)
      setDetailsOpen(false)
      setPickMode(null)
      setBusiness(null)
    })
  }
  /** After a pick in the search screen: the next place still to choose, or the routes once every place is in. */
  const finishPick = useCallback(
    (next: TripStop[]) => {
      const empty = next.filter((s) => !s.place)
      // Your location is still coming for the start: the routes follow it.
      const startComing = empty.length === 1 && empty[0].id === next[0].id && (locating || originPending)
      if (empty.length === 0 || startComing) {
        setSearchOpen(false)
        setSearchField(null)
      } else setSearchField(empty[0].id)
    },
    [locating, originPending],
  )
  const pickInSearch = (field: Field, place: PlaceValue) => {
    setField(field, place)
    finishPick(stops.map((s) => (s.id === field ? { ...s, place } : s)))
  }
  const locateInSearch = () => {
    setLocateFromSearch(true)
    locateInto(activeField, activeField === startId)
  }
  // "Your location" is in (or another place was chosen while it was on its way): carry on as after any other pick. When
  // it couldn't be found, the search screen stays open with the reason.
  if (locateFromSearch && !locating) {
    setLocateFromSearch(false)
    finishPick(stops)
  }
  /** Back from the search screen: to the routes when every place is in, else out of directions. */
  const closeSearch = () => {
    if (tripComplete) {
      setSearchOpen(false)
      setSearchField(null)
    } else back()
  }

  // What a quick pick in directions fills: the focused field, else the first empty stop, else the one a focused chip just
  // filled.
  const pickTarget = quickPickTarget(stops, focusStop) ?? stops.find((s) => s.id === pickedStop)
  /** Quick picks in directions fill whichever field is still empty. */
  const pickPreset = (p: Preset) => {
    if (!directionsOpen) openDirectionsTo(presetPlace(p))
    else if (pickTarget) {
      setField(pickTarget.id, presetPlace(p))
      if (pickFocused) setPickedStop(pickTarget.id)
    }
  }

  /** Applies a spoken SafePath command, then uses the normal trip planner for any requested route. */
  const applyAsk = (answer: AskResponse, found: FoundPlaces) => {
    const weightAdjustments = answer.weight_adjustments ?? {}
    const cyclingPreferencesAsked = answer.cycling_preferences ?? {}
    const cyclingAdjustments = answer.cycling_adjustments ?? {}
    const layerChanges = answer.layers ?? {}
    const next = answer.intent === 'walk' && !answer.trip_action ? tripFromAsk(stops, found, uuid) : null
    const hasTripAction = Boolean(next || answer.trip_action)
    const uiEffects = askUiEffects(answer, {
      hasTripRequest: hasTripAction,
      routeAvailable: Boolean(routeData && selectedGroup),
      startAvailable: next
        ? Boolean(next.stops[0].place)
        : answer.trip_action === 'swap'
          ? Boolean(destination)
          : Boolean(origin),
      destinationAvailable: Boolean(destination),
    })
    const walkingBase =
      answer.preference_scope === 'saved' ? (weightsOverride ?? defaultWeights(cfg)) : (weights ?? defaultWeights(cfg))
    const walkingUpdates: Partial<Weights> = { ...answer.weights }
    for (const factor of cfg?.factors ?? []) {
      if (walkingUpdates[factor.key] !== undefined) continue
      const adjustment = weightAdjustments[factor.key]
      if (!adjustment) continue
      const current = walkingBase?.[factor.key] ?? factor.default_weight
      walkingUpdates[factor.key] = Math.max(factor.min, Math.min(factor.max, current + (adjustment === 'increase' ? 1 : -1)))
    }
    const cyclingUpdates = { ...cyclingPreferencesAsked }
    for (const { key } of CYCLING_FACTORS) {
      if (cyclingUpdates[key] !== undefined) continue
      const adjustment = cyclingAdjustments[key]
      if (!adjustment) continue
      const currentLevel = cyclingValueLevel(cyclingPreferencesForTrip[key])
      const nextLevel = Math.max(0, Math.min(3, currentLevel + (adjustment === 'increase' ? 1 : -1)))
      cyclingUpdates[key] = cyclingLevelValue(nextLevel)
    }
    if (answer.mode) changeMode(answer.mode)
    const kind = askedRoute(answer)
    if (kind) {
      setAskedKind(kind)
      setSelectedKind(kind)
    }
    if (Object.keys(walkingUpdates).length && answer.preference_scope === 'saved') {
      const base = weightsOverride ?? defaultWeights(cfg)
      if (base) setWeights({ ...base, ...walkingUpdates })
      const changedKeys = new Set(Object.keys(walkingUpdates))
      setTripChanges((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !changedKeys.has(key))))
    }
    if (Object.keys(cyclingUpdates).length) {
      if (uiEffects.saveCyclingPreferences) {
        changeCyclingPreferences(
          { ...cyclingPreferences, ...cyclingUpdates, route_directness: 50 },
          Object.keys(cyclingUpdates) as (keyof typeof cyclingPreferences)[],
        )
      } else {
        setTripCyclingChanges((prev) => ({ ...prev, ...cyclingUpdates }))
      }
    }
    if (answer.trip_action === 'swap') {
      swapTrip()
      setDirectionsOpen(true)
      setSheetSnap('peek')
      if (answer.departure) setDeparture(answer.departure)
      if (Object.keys(walkingUpdates).length && answer.preference_scope === 'trip') {
        setTripChanges((prev) => ({ ...prev, ...walkingUpdates }))
      }
    } else if (answer.trip_action === 'clear') {
      const firstId = stops[0].id
      const lastId = stops[stops.length - 1].id
      setStops([
        { id: firstId, place: null },
        { id: lastId, place: null },
      ])
      setTripChanges({})
      setTripCyclingChanges({})
      setTripAvoid({ key: '', areas: [] })
      setAskedKind(null)
      setAskNotice(null)
      setDetailsOpen(false)
      setDirectionsOpen(true)
      setSheetSnap('peek')
    }
    if (next) {
      setStops(next.stops)
      if (answer.departure) setDeparture(answer.departure)
      if (Object.keys(walkingUpdates).length && answer.preference_scope === 'trip') {
        setTripChanges((prev) => ({ ...prev, ...walkingUpdates }))
      }
      setAskNotice(unfilledNotice(next.missing, next.unclear))
      setDirectionsOpen(true)
      setSheetSnap('peek')
    } else {
      setAskNotice(null)
    }

    if (Object.keys(layerChanges).length) {
      const nextLayers = { ...layersVis }
      for (const key of ['lighting', 'businesses', 'help'] as const) {
        if (layerChanges[key] !== undefined) nextLayers[key] = layerChanges[key]
      }
      if (layerChanges.heatmap === true) nextLayers.lighting = true
      changeLayers(nextLayers)
      if (layerChanges.heatmap !== undefined) changeHeatmap(layerChanges.heatmap)
    }
    if (answer.map_type) changeMapType(answer.map_type)
    if (answer.theme) theme.set(answer.theme)

    switch (answer.panel) {
      case 'preferences':
        if (uiEffects.opensPreferences) setPrefsOpen(true)
        break
      case 'buddy':
        setBuddyOpen(true)
        break
      case 'avoid_places':
        setAvoidOpen(true)
        break
      case 'home':
        setHomeOpen(true)
        break
      case 'about':
        setAboutOpen(true)
        break
      case 'layers':
        setLayersMenuOpen(true)
        break
      case 'directions':
        setDirectionsOpen(true)
        setSheetSnap('peek')
        break
      case 'route_details':
        if (uiEffects.opensRouteDetails) setDetailsOpen(true)
        else {
          setDirectionsOpen(true)
          setSheetSnap('peek')
          setAskNotice('Plan a route first to see its details.')
        }
        break
      case 'account':
        setAccountMenuOpen(true)
        break
      case 'privacy':
        window.location.assign('/privacy.html')
        break
      case 'terms':
        window.location.assign('/terms.html')
        break
      case 'study':
        window.location.assign('#/study')
        break
      case 'planner':
        window.location.assign('#/')
        break
    }
    if (!answer.panel && uiEffects.opensPreferences) setPrefsOpen(true)
    else if (!answer.panel && answer.mode) {
      setDirectionsOpen(true)
      setSheetSnap('peek')
    }

    setSearchOpen(false)
    setSearchField(null)
    setPanTarget(null)
    setPickMode(null)
    setFocusStop(null)
    if (next?.locateOrigin) locateAsOrigin()
    else if (next && !next.stops[0].place) ensureOrigin(next.stops[0].id)
    else if (uiEffects.needsOrigin) ensureOrigin(answer.trip_action === 'swap' ? stops[stops.length - 1].id : startId)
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
  /** Selects `kind` now, and keeps it through the trip change about to happen (if the trip does change). */
  const selectForNewTrip = (kind: RouteKind, tripChanges: boolean) => {
    setSelectedKind(kind)
    if (tripChanges) setNextKind(kind)
  }
  const samePoint = (a: LatLng | undefined, b: LatLng) => a?.lat === b.lat && a?.lng === b.lng
  /** A new comfort route from where you are that keeps away from the spot you reported. */
  const rerouteFromHere = (p: LatLng) => {
    setTripAvoid({ key: avoidKey, areas: [...tripAvoidAreas, p].slice(-maxAreas) })
    selectForNewTrip('comfort', !samePoint(origin?.position, p))
    setOrigin(here(p))
    setDetailsOpen(false)
    setReportHere(null)
  }
  /** Straight to the nearest police or hospital: the quickest way there, whatever was selected. */
  const walkToHelp = (p: LatLng, place: Business) => {
    const to = { lat: place.lat, lng: place.lng }
    const sameTrip = stops.length === 2 && samePoint(stops[0].place?.position, p) && samePoint(stops[1].place?.position, to)
    selectForNewTrip('fastest', !sameTrip)
    setStops([
      { id: 'start', place: here(p) },
      { id: 'end', place: { position: to, label: businessName(place), source: 'search' } },
    ])
    setPanTarget(null)
    setDetailsOpen(false)
    setReportHere(null)
  }

  const back = () => {
    setTripAvoid({ key: '', areas: [] })
    setReportFallback(null)
    setDirectionsOpen(false)
    setSearchOpen(false)
    setSearchField(null)
    setLocateFromSearch(false)
    // Your location still on its way is for the trip being closed.
    locatingFor.current.clear()
    setLocating(false)
    setTripChanges({})
    setTripCyclingChanges({})
    setAskedKind(null)
    setAskNotice(null)
    setDetailsOpen(false)
    setStops([
      { id: 'start', place: null },
      { id: 'end', place: null },
    ])
    setFocusStop(null)
    setPickFocused(false)
    setPickedStop(null)
    setPanTarget(null)
    setPickMode(null)
    setBusiness(null)
    setFocusStart(false)
    setLocateError(null)
  }

  // Back closes whatever opened last; on the plain map it leaves SafePath as usual.
  useBackClose(directionsOpen, back)
  // Phone: the search screen over a trip that has all its places goes back to its routes. While a place is missing, it's
  // where directions start, so Back leaves directions.
  useBackClose(showSearch && tripComplete, closeSearch)
  useBackClose(detailsOpen, () => setDetailsOpen(false))
  useBackClose(pickMode !== null, () => setPickMode(null))
  useBackClose(business !== null, () => setBusiness(null))

  const handleMapClick = useCallback(
    (p: LatLng) => {
      // Outside the outline nothing is dropped: there'd be no route to it.
      if ((pickMode || !directionsOpen || stops.some((s) => !s.place)) && !inServiceArea(studyArea, p)) {
        setAreaNote(AREA_MESSAGES.mapTap)
        return
      }
      setAreaNote(null)
      const pin: PlaceValue = { position: p, label: `Dropped pin ${formatLatLng(p)}`, source: 'map' }
      if (pickMode) {
        setField(pickMode, pin)
        // Phone: back to the search screen for the next place, or on to the routes.
        if (!desktop) finishPick(stops.map((s) => (s.id === pickMode ? { ...s, place: pin } : s)))
      } else if (!directionsOpen) openDirectionsTo(pin)
      else if (stops.some((s) => !s.place)) setField(stops.find((s) => !s.place)!.id, pin)
      else setBusiness(null)
    },
    [pickMode, desktop, directionsOpen, stops, studyArea, setField, finishPick, openDirectionsTo],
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
  const helpPreferred = mode === 'walking' && (weights?.police ?? 0) > 0
  const routeHelp = helpPreferred ? selectedRoute?.help_places : undefined
  const shownHelp: Business[] = (layersVis.help ? (helpLayerData.data?.places ?? routeHelp) : routeHelp) ?? NO_BUSINESSES
  const resolvedTheme = theme.resolved
  const selectedPrimary = selectedGroup?.primary ?? selectedKind
  // Satellite imagery is dark whatever the theme.
  const overlayTheme = mapType === 'satellite' ? 'dark' : resolvedTheme
  const layers = useMemo(() => {
    const out: (Layer | null)[] = [studyAreaLayer(cfg?.study_area, resolvedTheme)]
    if (mode === 'walking' && avoidPlaces.length) out.push(avoidPlacesLayer(avoidPlaces, avoidPolicy.radius_m))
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
          theme: resolvedTheme,
          satellite: mapType === 'satellite',
          onSelectRoute,
          onSegmentClick: (picked) => {
            if (mode === 'walking' && 'lighting' in picked) onSegmentClick(picked)
          },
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
    mode,
    selectedPrimary,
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
  // Phone: the map shows the route of the card you're on.
  const focusedRoute = desktop ? null : selectedRoute
  const fitPoints = useMemo<LngLat[]>(() => {
    if (routeData) return focusedRoute ? focusedRoute.geometry : routeData.routes.flatMap((r) => r.geometry)
    if (bounds)
      return [
        [bounds.west, bounds.south],
        [bounds.east, bounds.north],
      ]
    return []
  }, [routeData, focusedRoute, bounds])
  // Fit the route when there is one; otherwise show the whole service area until a place is chosen. A phone fits again
  // for another card, and for the details sheet.
  const fitKey = routeData
    ? JSON.stringify([
        routeData.snapped.origin,
        ...(routeData.snapped.waypoints ?? []),
        routeData.snapped.destination,
        ...(desktop ? [] : [selectedPrimary, detailsOpen]),
      ])
    : bounds && stops.every((s) => !s.place)
      ? 'service-area'
      : null
  const panTo = routeData ? null : panTarget
  // Phone, with the routes: their cards sit just above Google's logo and links, which stay along the bottom as on the
  // plain map. The cards' top, above the map view's bottom (give or take the home indicator), is what the camera and the
  // controls keep clear of. The details sheet's height for the camera is where it settles, known as it opens.
  const cardsShown = routeView && !detailsOpen && pickMode === null
  const detailsSettledPx = snapHeight(sheetSnap === 'peek' ? 'half' : sheetSnap, vh)
  const cardsTop = cardsPx + CARDS_OVER_GOOGLE_ROW
  // A CSS bottom in the map's view, `gap` px above the cards: the view ends above the home indicator, the cards don't.
  const aboveCards = (gap: number) => `calc(${cardsTop + gap}px - var(--google-row-drop, 0px))`
  const cardsBlock = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = cardsBlock.current
    if (!element) return
    const measure = () => setCardsPx(element.getBoundingClientRect().height)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [cardsShown])
  const fitPadding: google.maps.Padding = desktop
    ? { top: 48, bottom: 48, left: directionsOpen ? PANEL_W + PANEL_GAP * 3 : 48, right: 80 }
    : {
        top: phoneCardBottom + 12,
        // Above the cards, my location and Report too (Layers sits higher on the right), unless that leaves the route too
        // little room (a small phone); above the details sheet, nothing.
        bottom:
          routeView && detailsOpen
            ? detailsSettledPx + 16
            : cardsShown
              ? cardsTop + (vh - phoneCardBottom - cardsTop > 300 ? 76 : 16)
              : 24,
        left: 24,
        right: 64,
      }

  const attribution = useMemo(() => [...(cfg?.attribution ?? []), ...(routeData?.attribution ?? [])], [cfg, routeData])
  const night = routeData?.sun
    ? { isNight: routeData.is_night, sunrise: routeData.sun.sunrise, sunset: routeData.sun.sunset }
    : null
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
      onAvoidPlaces={mode === 'walking' ? () => setAvoidOpen(true) : undefined}
    />
  )

  const addTripStop = () => {
    if (stops.length >= MAX_TRIP_STOPS) return
    const id = uuid()
    setStops((prev) => addStop(prev, id))
    setPanTarget(null)
    setFocusStop(id)
    setPickMode(null)
  }
  /** Phone search screen: a new stop just before the destination, its field focused at once (an iPhone's keyboard
   *  opens with it, as part of the tap). */
  const insertTripStop = () => {
    if (stops.length >= MAX_TRIP_STOPS) return
    const id = uuid()
    flushSync(() => {
      setStops((prev) => insertStop(prev, id))
      setPanTarget(null)
      setSearchField(id)
      setPickMode(null)
    })
  }
  const removeTripStop = (id: string) => {
    setStops((prev) => removeStop(prev, id))
    setPanTarget(null)
    setPickMode(null)
    setFocusStop(null)
  }
  const reorderTrip = (from: string, to: string) => {
    setStops((prev) => moveStop(prev, from, to))
    setPanTarget(null)
  }
  const swapTrip = () => {
    setStops((prev) => [...prev].reverse())
    setPanTarget(null)
    setPickMode(null)
  }
  const changeMode = (next: TransportMode) => {
    setMode(next)
    storeTransportMode(next)
    setDetailsOpen(false)
    setBusiness(null)
    setSegment(null)
    setRateOpen(false)
    if (selectedKind === 'balanced') setSelectedKind('comfort')
    setPanTarget(null)
  }
  const modePreferencesChanged =
    mode === 'walking' ? preferencesChanged : JSON.stringify(cyclingPreferencesForTrip) !== JSON.stringify(CYCLING_DEFAULTS)

  const fields = (
    <DirectionsFields
      mode={mode}
      stops={stops}
      focusStop={focusStop}
      onFocusStop={setFocusStop}
      onBlurStop={(id) => afterPress(() => setFocusStop((active) => (active === id ? null : active)))}
      onAdd={addTripStop}
      onRemove={removeTripStop}
      onReorder={reorderTrip}
      onChange={setField}
      onSwap={swapTrip}
      onAsk={openAsk}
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
    focusStop || pickFocused || stops.some((s) => !s.place) ? (
      <div className="pt-2 pl-12">
        <QuickPicks
          onPick={pickPreset}
          onFocus={() => setPickFocused(true)}
          // focusStop goes now, so a field taking focus from the row sets it right after; pickFocused holds the row until
          // the press is over.
          onBlur={() => {
            setFocusStop(null)
            afterPress(() => {
              setPickFocused(false)
              setPickedStop(null)
            })
          }}
          label={pickTarget?.id === stops[0].id ? 'Popular starting points' : 'Popular destinations'}
        />
      </div>
    ) : null

  const tripOptions = (
    <TripOptions
      mode={mode}
      onMode={changeMode}
      onPreferences={() => setPrefsOpen(true)}
      preferencesChanged={modePreferencesChanged}
      departure={<DepartureOptions departure={departure} onDeparture={setDeparture} night={night} look="bar" />}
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
  const tripCyclingChangeChips = (
    <TripCyclingChanges
      changes={tripCyclingChanges}
      onRemove={(key) =>
        setTripCyclingChanges((prev) => {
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
    // Fastest never changes, so switch to the other main option.
    if (selectedGroup?.kinds.includes('fastest')) setSelectedKind('comfort')
  }
  const canReport = mode === 'walking' && directionsOpen && Boolean(routeData)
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
  // Phone: one row on the selected route's card (the full line is in the route's reason).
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
  const loadingRoutes = (
    <div className="space-y-3 py-3" aria-busy="true" aria-label="Loading routes">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-14 animate-pulse rounded-xl bg-surface-2" />
      ))}
    </div>
  )
  // What shows instead of the routes: why there are none (yet).
  let routeStatus: ReactNode = null
  if (config.error) {
    routeStatus = <ErrorBox title="Couldn't load SafePath settings." message={config.error.message} onRetry={config.reload} />
  } else if (!routeRequest) {
    routeStatus =
      // Phone: the start is your location, on its way.
      !desktop && (locating || originPending) ? (
        loadingRoutes
      ) : (
        <p className="py-4 text-[15px] text-muted">
          {!origin ? `Choose a start to see ${mode} routes.` : `Choose all stops to see ${mode} routes.`}
          {mapsAvailable && ' You can also tap the map.'}
        </p>
      )
  } else if (mode === 'cycling' && routes.error?.message.includes('Cycling is initializing')) {
    routeStatus = (
      <p role="status" aria-busy="true" className="py-4 text-[15px] text-muted">
        Preparing cycling routes… Walking remains available while cycling loads.
      </p>
    )
  } else if (routes.error && !routesPending && routeLimitNotice(routes.error)) {
    // A place SafePath doesn't cover: not a failure, so no "Couldn't" and no Try again (it would fail the same way).
    const notice = routeLimitNotice(routes.error)!
    routeStatus = (
      <div className="py-4" role="status">
        <p className="text-[15px] font-medium text-fg">{notice.title}</p>
        <p className="mt-1 text-[14px] text-muted">{notice.message}</p>
      </div>
    )
  } else if (routes.error && !routesPending) {
    routeStatus = (
      <ErrorBox
        title="Couldn't get routes."
        message={
          mode === 'cycling' ? cyclingErrorMessage(routes.error, Boolean(routeRequest?.waypoints?.length)) : routes.error.message
        }
        onRetry={retryRoutes}
      />
    )
  } else if (!routeData || !selectedGroup) {
    routeStatus = loadingRoutes
  }
  const openDetails = () => {
    setDetailsOpen(true)
    // Phone: the route stays in view above the sheet.
    if (!desktop) setSheetSnap('half')
  }
  let routeBody: ReactNode = routeStatus
  if (!routeStatus && routeData && selectedGroup && detailsOpen) {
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
  } else if (!routeStatus && routeData && selectedGroup) {
    routeBody = (
      <>
        {avoidanceNotice}
        <RouteList
          groups={groups}
          selected={selectedGroup}
          onSelect={(g) => setSelectedKind(g.primary)}
          selectedExtra={mode === 'walking' ? reportedAction : null}
          onDetails={openDetails}
          updating={routesPending}
        />
        <DisclaimerLine />
      </>
    )
  }

  // --- Map & overlays ---
  // The map's view ends above the home indicator (iPhone and iPad), so the controls anchored to the view's bottom edge
  // stay clear of it, and the map itself runs on under it (MapView underHomeIndicator), so no strip of page shows below
  // it. Google's logo and links stay along the bottom; a phone's route cards and the controls go above them.
  const mapBottomInset = 'env(safe-area-inset-bottom)'
  const leftInset = desktop && directionsOpen ? PANEL_W + PANEL_GAP * 2 : PANEL_GAP
  // A full details sheet covers the notices over the map, so the offline one shows in the sheet instead.
  const detailsSheet = routeView && detailsOpen
  const offlineInSheet = detailsSheet && sheetSnap === 'full'
  // Phone, on the plain map: from where the card and the map end, which no button moves, so it can't flip back and
  // forth. With the routes, Layers and my location go above the cards, and there is no account button.
  const mapButtons = desktop ? ALL_MAP_BUTTONS : phoneMapButtons(phoneCardBottom, phoneMapBottom)

  const pickIndex = stops.findIndex((s) => s.id === pickMode)
  const pickNotice = pickMode && (
    <MapNotice>
      <Icon name="pin" size={16} />
      Tap the map to set{' '}
      {pickIndex === 0 ? 'the start' : !desktop && pickIndex === stops.length - 1 ? 'the destination' : `stop ${pickIndex}`}
      <button type="button" className="ml-1 min-h-11 px-1 font-semibold text-accent-strong" onClick={() => setPickMode(null)}>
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
  const offlineNotice = !online && (
    <MapNotice tone="warn">
      <Icon name="alert" size={16} /> You're offline. Routes and search need a connection.
    </MapNotice>
  )
  const mapLocateNotice = mapLocateError && (
    <MapNotice tone="warn">
      <Icon name="alert" size={16} /> {mapLocateError}
    </MapNotice>
  )
  const areaNotice = areaNote && (
    <MapNotice>
      <Icon name="info" size={16} /> {areaNote}
    </MapNotice>
  )

  const layersMenu = (
    <LayersMenu
      value={layersVis}
      onChange={changeLayers}
      heatmap={heatmap}
      onHeatmapChange={changeHeatmap}
      // On a phone, Satellite is a switch in here; a computer has a button of its own for it.
      mapType={mapType}
      onMapTypeChange={desktop ? undefined : changeMapType}
      placement={desktop ? 'top-start' : routeView ? 'top-end' : 'bottom-end'}
      loading={{ lighting: lighting.loading, businesses: businessesLayerData.loading, help: helpLayerData.loading }}
      compact={!desktop}
      open={layersMenuOpen}
      onOpenChange={setLayersMenuOpen}
    />
  )

  const mapTypeToggle = <MapTypeToggle value={mapType} onChange={changeMapType} />
  // A floating button of its own; or, in the phone's search pill, part of the pill.
  const accountMenu = (inBar = false) => (
    <AccountMenu
      account={account}
      syncStatus={syncStatus}
      onDelete={() => setDeleteOpen(true)}
      onBuddy={() => setBuddyOpen(true)}
      onHome={askEnabled ? () => setHomeOpen(true) : undefined}
      homeSet={home !== null}
      inBar={inBar}
      open={accountMenuOpen}
      onOpenChange={setAccountMenuOpen}
    />
  )

  const mapOverlays = (
    <>
      {/* Bottom-left: Report (phone, on a route), layers (desktop), key chips and attribution. On a phone, above the
          route cards, and hidden behind the details sheet. */}
      <div
        className={`pointer-events-none absolute flex max-w-[calc(100%-5rem)] flex-col items-start gap-2 transition-[left,bottom] duration-200 ${
          detailsSheet ? 'hidden' : ''
        }`}
        style={{ left: desktop ? PANEL_GAP : 8, bottom: cardsShown ? aboveCards(6) : 6 }}
      >
        {/* Phone: the right-hand column is crowded, so Report sits here, above the key chips, and moves with them. */}
        {!desktop && canReport && <ReportButton onClick={startReportHere} busy={reportLocating} />}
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
            collapsible={!desktop}
          />
        </div>
        {/* Desktop: beside Google's logo in the corner. Phone: just above it and lined up with it, wherever index.css
            moves it (.map-under-home-indicator); the margin also keeps the key chips clear of it once the credit has
            folded away. With the route cards between them, no margin. */}
        <div
          style={{
            paddingLeft: desktop
              ? 'calc(70px + var(--google-row-side, 0px))'
              : 'max(0px, calc(var(--google-row-side, 0px) - 8px))',
            marginBottom: desktop || cardsShown ? 0 : 'calc(22px - var(--google-row-drop, 0px))',
          }}
        >
          {(desktop || creditShown) && <Attribution items={attribution} />}
        </div>
      </div>
      {/* Bottom-right: my location + zoom. Hidden on a phone with no room for them under the buttons below the card, and on
          desktop under an open Buddy Matching. Phone, with the routes: Layers and my location above the cards (pinch and
          double-tap zoom), hidden behind the details sheet. */}
      {routeView
        ? !detailsSheet && (
            <div
              className="pointer-events-none absolute right-3 flex flex-col items-end gap-3 transition-[bottom] duration-200"
              style={{ bottom: cardsShown ? aboveCards(24) : 24 }}
            >
              {layersMenu}
              <MapControls onLocated={onMapLocated} onError={setMapLocateError} showZoom={false} />
            </div>
          )
        : mapButtons.location &&
          !(desktop && buddyOpen) && (
            <div
              className="pointer-events-none absolute right-3 transition-[bottom] duration-200 md:right-4"
              style={{ bottom: desktop ? 28 : 24 }}
            >
              <MapControls
                onLocated={onMapLocated}
                onError={setMapLocateError}
                showZoom={mapButtons.zoom}
                onReport={desktop && canReport ? startReportHere : undefined}
                reporting={reportLocating}
              />
            </div>
          )}
      {desktop &&
        (offlineNotice || mapLocateNotice || areaNotice || pickNotice || reportNotice || lightingNotice || helpNotice) && (
          <div
            className="pointer-events-none absolute flex flex-col items-center gap-2"
            // Below the quick-pick chips while they show (no trip open), so a notice is never hidden behind them.
            style={{ left: leftInset, right: 72, top: belowTopInset(directionsOpen ? 16 : PANEL_GAP + 48 + 8) }}
          >
            {offlineNotice}
            {mapLocateNotice}
            {areaNotice}
            {pickNotice}
            {reportNotice}
            {lightingNotice}
            {helpNotice}
          </div>
        )}
      {desktop && business && (
        <div
          className="pointer-events-none absolute"
          // In idle the quick-pick chips occupy the top row next to the search pill. Next to the directions panel, it's
          // narrower where it would reach the account button (2.75rem wide, PANEL_GAP from the edge): an iPad in portrait.
          style={{
            left: directionsOpen ? leftInset : PANEL_GAP,
            top: belowTopInset(directionsOpen ? PANEL_GAP : PANEL_GAP + 60),
            width: `min(360px, calc(100% - ${leftInset + PANEL_GAP * 2}px - 2.75rem))`,
          }}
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
      onZoomChange={onZoomChange}
      userPosition={userPosition}
      underHomeIndicator
      keyboardShortcuts={desktop}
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
          overTrip={routeView}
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
          mode={mode}
          cyclingPreferences={cyclingPreferencesForTrip}
          savedCyclingPreferences={cyclingPreferences}
          onCyclingChange={changeCyclingPreferences}
          cyclingTripChanges={tripCyclingChanges}
          onRemoveCyclingTripChange={(key) =>
            setTripCyclingChanges((prev) => {
              const next = { ...prev }
              delete next[key]
              return next
            })
          }
          // Reset clears the active mode's saved settings and its spoken changes for this trip.
          onReset={() => {
            if (mode === 'cycling') {
              changeCyclingPreferences({ ...CYCLING_DEFAULTS })
              setTripCyclingChanges({})
            } else {
              const defaults = defaultWeights(cfg)
              if (defaults) setWeights(defaults)
              setTripChanges({})
            }
          }}
          open={prefsOpen}
          onClose={() => setPrefsOpen(false)}
          factors={cfg.factors}
          weights={savedWeights ?? weights}
          onChange={(next, chosen) => {
            setWeights(next)
            // A setting chosen here replaces the spoken one for this trip, even when it's the saved value.
            setTripChanges((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !chosen.includes(k as FactorKey))))
          }}
          tripChanges={tripChanges}
          onRemoveTripChange={(key) =>
            setTripChanges((prev) => {
              const next = { ...prev }
              delete next[key]
              return next
            })
          }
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
            start={stops[0].place?.position ?? null}
            lastPosition={userPosition}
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
        <div className="absolute inset-x-0 top-0" style={{ bottom: mapBottomInset }}>
          {map}
        </div>
        <div
          className="pointer-events-none absolute flex flex-col gap-3"
          style={{
            left: PANEL_GAP,
            top: belowTopInset(PANEL_GAP),
            bottom: `calc(${PANEL_BOTTOM_CLEARANCE}px + env(safe-area-inset-bottom))`,
            width: PANEL_W,
          }}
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
            <PanelCard
              // On a short screen (a phone on its side) the whole card scrolls, so the fields don't squeeze the routes away.
              className="flex max-h-full min-h-0 flex-col [@media(max-height:500px)]:overflow-y-auto"
            >
              <div className="border-b border-line px-3 pt-3 pb-2">
                {fields}
                {missingPicks}
                <div className="mt-1">{tripOptions}</div>
                {mode === 'walking' ? tripChangeChips : tripCyclingChangeChips}
              </div>
              <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 [@media(max-height:500px)]:flex-none [@media(max-height:500px)]:overflow-visible">
                {askNoticeLine}
                {routeBody}
              </div>
            </PanelCard>
          )}
        </div>
        {!directionsOpen && (
          <div
            className="pointer-events-none absolute flex h-12 items-center"
            style={{ left: PANEL_W + PANEL_GAP * 2, right: PANEL_GAP + 56, top: belowTopInset(PANEL_GAP) }}
          >
            <QuickPicks onPick={pickPreset} />
          </div>
        )}
        {/* Top-right: account (profile picture, or a grey icon to sign in). */}
        <div
          className="pointer-events-none absolute flex h-12 items-center"
          style={{ right: PANEL_GAP, top: belowTopInset(PANEL_GAP) }}
        >
          {accountMenu()}
        </div>
        {dialogs}
      </div>
    )
  }

  return (
    // Under the search screen the page takes its colour and the map is hidden: with the keyboard up, an iPhone shows the
    // page through Safari's see-through bars below the screen, which iOS 26 ends above the keyboard.
    <div className={`relative h-dvh w-full overflow-hidden ${showSearch ? 'bg-surface' : 'bg-bg'}`}>
      {/* Under the search screen, the map and what's over it can't be reached (inert), as if they weren't there. */}
      <div
        ref={phoneMap}
        className={`absolute inset-x-0 top-0 ${showSearch ? 'invisible' : ''}`}
        style={{ bottom: mapBottomInset }}
        inert={showSearch}
      >
        {map}
      </div>
      {/* Top: search pill (idle), or the trip with Walk / Cycle (directions). No z-index: the sheet and the search screen
          come later, so they still cover this, and an open menu's panel and cover (z-40) can show above the sheet and the
          business panel. */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 space-y-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))]"
        inert={showSearch}
      >
        <div ref={phoneCard} className="space-y-2">
          {routeView ? (
            <>
              {/* With the routes, no account button: the map gets the room (it's in the search pill on the plain map). */}
              <TripSummary
                stops={stops}
                onBack={back}
                onSwap={swapTrip}
                onAsk={openAsk}
                onEdit={openSearch}
                footer={
                  <RouteTripOptions
                    mode={mode}
                    onMode={changeMode}
                    onPreferences={() => setPrefsOpen(true)}
                    preferencesChanged={modePreferencesChanged}
                    departure={<DepartureOptions departure={departure} onDeparture={setDeparture} night={night} look="bar" />}
                  />
                }
              />
              {mode === 'walking' && Object.keys(tripChanges).length > 0 && (
                <PanelCard className="px-3 pb-2">{tripChangeChips}</PanelCard>
              )}
              {mode === 'cycling' && Object.keys(tripCyclingChanges).length > 0 && (
                <PanelCard className="px-3 pb-2">{tripCyclingChangeChips}</PanelCard>
              )}
              {askNotice && <PanelCard className="px-4 pb-3">{askNoticeLine}</PanelCard>}
            </>
          ) : (
            // Under the search screen, nothing: its fields are the trip's.
            !directionsOpen && (
              <>
                <SearchPill
                  value={destination}
                  onChange={(v) => v && openDirectionsTo(v)}
                  biasCenter={cfg?.center ?? FALLBACK_CENTER}
                  bounds={bounds ?? null}
                  menu={menu}
                  onAsk={openAsk}
                  onOpen={() => openSearch(null)}
                  account={accountMenu(true)}
                />
                <QuickPicks onPick={pickPreset} />
              </>
            )
          )}
          {/* Mounted with directions open too, to see the first routes arrive; it shows only without them. */}
          <InstallInvite planned={groups.length > 0} hidden={directionsOpen} />
        </div>
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col items-start gap-2">
            {!offlineInSheet && offlineNotice}
            {mapLocateNotice}
            {areaNotice}
            {pickNotice}
            {reportNotice}
            {lightingNotice}
            {helpNotice}
          </div>
          {!directionsOpen && mapsAvailable && <div className="flex flex-col items-end gap-2">{layersMenu}</div>}
          {/* With the routes there's no account menu, so Buddy Matching has a button of its own, under Preferences (lined
              up with it), and it starts from this trip's places. */}
          {routeView && (
            <button
              type="button"
              className={`${mapButton} mr-2.5 shrink-0`}
              onClick={() => setBuddyOpen(true)}
              aria-label="Buddy Matching"
              title="Buddy Matching"
            >
              <Icon name="users" size={20} />
            </button>
          )}
        </div>
        {!directionsOpen && config.error && (
          <PanelCard className="pointer-events-auto p-4">
            <ErrorBox title="Couldn't load SafePath settings." message={config.error.message} onRetry={config.reload} />
          </PanelCard>
        )}
      </div>
      {/* Bottom, with the routes: one card per route over the map, or what's keeping them, just above Google's logo and
          links, which stay along the bottom (index.css .map-under-home-indicator). The disclaimer is in each route's
          Details. */}
      {cardsShown && (
        <div
          ref={cardsBlock}
          className="pointer-events-none absolute inset-x-0"
          style={{ bottom: `calc(min(14px, env(safe-area-inset-bottom)) + ${CARDS_OVER_GOOGLE_ROW}px)` }}
        >
          {routeStatus ? (
            <div className="pointer-events-auto mx-3 rounded-2xl bg-surface px-4 text-fg shadow-float">{routeStatus}</div>
          ) : (
            routeData &&
            selectedGroup && (
              <>
                {avoidanceNotice && (
                  <div className="pointer-events-auto mx-3 mb-2 rounded-2xl bg-surface px-4 shadow-float">{avoidanceNotice}</div>
                )}
                <RouteCards
                  groups={groups}
                  selected={selectedGroup}
                  onSelect={(g) => setSelectedKind(g.primary)}
                  onDetails={openDetails}
                  updating={routesPending}
                  selectedExtra={mode === 'walking' ? reportedNotice : null}
                />
              </>
            )
          )}
        </div>
      )}
      {detailsSheet && (
        <BottomSheet
          snap={sheetSnap === 'peek' ? 'half' : sheetSnap}
          // Down past half closes the details: the route cards are the sheet's smaller size.
          onSnapChange={(s) => (s === 'peek' ? setDetailsOpen(false) : setSheetSnap(s))}
          peek={null}
          label="Route details"
        >
          {offlineInSheet && offlineNotice && <div className="pb-2">{offlineNotice}</div>}
          {routeBody}
        </BottomSheet>
      )}
      {showSearch && (
        <SearchScreen
          stops={stops}
          active={activeField}
          onActive={setSearchField}
          onChange={(id, place) => (place ? pickInSearch(id, place) : setField(id, null))}
          onPreset={(p) => pickInSearch(activeField, presetPlace(p))}
          onLocate={locateInSearch}
          locating={locating}
          locateError={locateError}
          onPickOnMap={() => setPickMode(activeField)}
          onAdd={insertTripStop}
          onRemove={removeTripStop}
          onReorder={reorderTrip}
          onSwap={swapTrip}
          onBack={closeSearch}
          onPreferences={() => setPrefsOpen(true)}
          preferencesChanged={modePreferencesChanged}
          mode={mode}
          onMode={changeMode}
          departure={departure}
          onDeparture={setDeparture}
          night={night}
          biasCenter={cfg?.center ?? FALLBACK_CENTER}
          bounds={bounds ?? null}
          notice={
            (offlineNotice || askNotice) && (
              <div className="space-y-2 px-4 pt-3">
                {offlineNotice}
                {askNoticeLine}
              </div>
            )
          }
        />
      )}
      {business && (
        <div className="pointer-events-none fixed inset-x-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-30 flex justify-center">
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
