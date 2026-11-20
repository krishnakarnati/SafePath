import type { LayersList } from '@deck.gl/core'
import { AdvancedMarker, ColorScheme, Map, useMap, type MapMouseEvent } from '@vis.gl/react-google-maps'
import { useCallback, useEffect, useRef, type ReactNode, type RefObject } from 'react'
import type { LatLng, LngLat } from '../../api/types'
import { env } from '../../lib/env'
import { boundsOf } from '../../lib/geo'
import type { MapType } from '../../lib/mapType'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { DeckOverlay } from './DeckOverlay'

interface MapViewProps {
  center: LatLng
  layers: LayersList
  colorScheme: 'light' | 'dark'
  /** Normal map or satellite imagery (shown with street names, like Google's "Satellite"). */
  mapType?: MapType
  origin?: LatLng | null
  destination?: LatLng | null
  stops?: { id: string; position: LatLng; label: string; title: string }[]
  /** Clicks on empty map (not on a deck.gl object). */
  onMapClick?: (p: LatLng) => void
  /** When this key changes the map fits `fitPoints`. */
  fitKey?: string | null
  fitPoints?: LngLat[]
  /** When `key` changes the map pans to `position` (e.g. a newly chosen start point). */
  panTo?: { key: string; position: LatLng } | null
  /** Called when the zoom level changes. */
  onZoomChange?: (zoom: number) => void
  /** Padding used when fitting bounds, so floating panels don't cover the route. */
  fitPadding?: google.maps.Padding
  /** "My location" dot. */
  userPosition?: LatLng | null
  /**
   * The map runs on below this view by the home indicator's height (iPhone and iPad), so it reaches the screen's
   * bottom edge. The children stay in the view; Google's logo and links move just clear of the rounded corners.
   */
  underHomeIndicator?: boolean
  /** Google's keyboard shortcuts, and their link next to Google's logo. Phones have no keyboard to use them with. */
  keyboardShortcuts?: boolean
  children?: ReactNode
}

/**
 * The one place the map's zoom is tracked. `<Map onZoomChanged>` missed the first fit: React runs
 * child effects before their parent's, so <FitBounds> zoomed the map before <Map> had subscribed to
 * zoom_changed. When the map was already laid out the zoom changed synchronously and no event
 * reached us (when it wasn't, the change came later and got through, hence "sometimes"). Rendered
 * before <FitBounds> and <PanTo>, this subscribes first and also reads the zoom when it subscribes,
 * which covers a remounted map (theme change) too.
 */
function ZoomTracker({ onChange }: { onChange: (zoom: number) => void }) {
  const map = useMap()
  useEffect(() => {
    if (!map) return
    const read = () => {
      const zoom = map.getZoom()
      if (zoom !== undefined) onChange(zoom)
    }
    read()
    const listener = map.addListener('zoom_changed', read)
    return () => listener.remove()
  }, [map, onChange])
  return null
}

function PanTo({ target }: { target: { key: string; position: LatLng } | null | undefined }) {
  const map = useMap()
  const positionRef = useRef(target?.position)
  useEffect(() => {
    positionRef.current = target?.position
  }, [target])
  const key = target?.key
  useEffect(() => {
    if (!map || !key || !positionRef.current) return
    map.panTo(positionRef.current)
    // Coming from the region overview, zoom in to street level.
    if ((map.getZoom() ?? 0) < 14) map.setZoom(15)
  }, [map, key])
  return null
}

function FitBounds({
  fitKey,
  points,
  padding,
  view,
}: {
  fitKey: string | null | undefined
  points: LngLat[] | undefined
  padding: google.maps.Padding | undefined
  view: RefObject<HTMLDivElement | null>
}) {
  const map = useMap()
  const pointsRef = useRef(points)
  const paddingRef = useRef(padding)
  useEffect(() => {
    pointsRef.current = points
    paddingRef.current = padding
  }, [points, padding])
  useEffect(() => {
    if (!map || !fitKey) return
    const b = boundsOf(pointsRef.current ?? [])
    if (!b) return
    const pad = paddingRef.current ?? { top: 72, bottom: 56, left: 48, right: 48 }
    // A map that runs on under the home indicator fits within the view.
    const below = view.current
      ? Math.max(0, map.getDiv().getBoundingClientRect().bottom - view.current.getBoundingClientRect().bottom)
      : 0
    map.fitBounds(b, { ...pad, bottom: (pad.bottom ?? 0) + below })
  }, [map, fitKey, view])
  return null
}

function Endpoint({ position, kind }: { position: LatLng; kind: 'origin' | 'destination' }) {
  return (
    <AdvancedMarker
      position={position}
      title={kind === 'origin' ? 'Start' : 'Destination'}
      anchorLeft="-50%"
      anchorTop={kind === 'origin' ? '-50%' : '-100%'}
      zIndex={1000}
    >
      {kind === 'origin' ? (
        <span className="block h-5 w-5 rounded-full border-[3px] border-white bg-accent shadow-md ring-1 ring-black/30" />
      ) : (
        <svg width="30" height="38" viewBox="0 0 30 38" aria-hidden="true" className="drop-shadow-md">
          <path d="M15 37s12-11.6 12-21A12 12 0 0 0 3 16c0 9.4 12 21 12 21Z" fill="#c2410c" stroke="#fff" strokeWidth="2.5" />
          <circle cx="15" cy="16" r="4.5" fill="#fff" />
        </svg>
      )}
    </AdvancedMarker>
  )
}

/** Shown when the map fails. What to check goes to the console, not on screen. */
function MapFailed({ onRetry }: { onRetry: () => void }) {
  useEffect(() => {
    console.warn(
      "[SafePath] The map couldn't load. Check VITE_GOOGLE_MAPS_API_KEY, VITE_GOOGLE_MAP_ID and that the Maps JavaScript API is enabled for the key.",
    )
  }, [])
  return (
    <div className="flex h-full items-center justify-center bg-surface-2 p-6 text-center text-sm text-muted">
      <div className="max-w-xs space-y-2">
        <p className="font-medium text-fg">The map couldn't load.</p>
        <button type="button" className="font-semibold text-accent-strong" onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  )
}

/**
 * Google vector map + deck.gl overlay. Children are rendered on top of the map (absolutely
 * positioned controls, legend, attribution, panels).
 */
export function MapView({
  center,
  layers,
  colorScheme,
  mapType = 'roadmap',
  origin,
  destination,
  stops,
  onMapClick,
  fitKey,
  fitPoints,
  panTo,
  onZoomChange,
  fitPadding,
  userPosition,
  underHomeIndicator,
  keyboardShortcuts = true,
  children,
}: MapViewProps) {
  const view = useRef<HTMLDivElement>(null)
  const lastObjectClick = useRef(0)
  const markObjectClick = useCallback(() => {
    lastObjectClick.current = performance.now()
  }, [])

  const handleClick = useCallback(
    (e: MapMouseEvent) => {
      const ll = e.detail.latLng
      if (!ll || !onMapClick) return
      const at = performance.now()
      // deck.gl handles the same Google click event; give it a moment to report a pick so a tap on
      // a route segment or business does not also drop a pin.
      window.setTimeout(() => {
        if (lastObjectClick.current >= at - 5) return
        onMapClick({ lat: ll.lat, lng: ll.lng })
      }, 60)
    },
    [onMapClick],
  )

  return (
    <div ref={view} className={`relative h-full w-full ${underHomeIndicator ? 'map-under-home-indicator' : ''}`}>
      <ErrorBoundary fallback={(_, reset) => <MapFailed onRetry={reset} />}>
        <Map
          // Google applies colorScheme only at construction, so remount on theme change.
          key={colorScheme}
          mapId={env.googleMapId}
          colorScheme={colorScheme === 'dark' ? ColorScheme.DARK : ColorScheme.LIGHT}
          mapTypeId={mapType === 'satellite' ? 'hybrid' : 'roadmap'}
          defaultCenter={center}
          defaultZoom={15}
          gestureHandling="greedy"
          clickableIcons={false}
          disableDefaultUI
          fullscreenControl={false}
          keyboardShortcuts={keyboardShortcuts}
          onClick={handleClick}
          className={underHomeIndicator ? 'h-[calc(100%+env(safe-area-inset-bottom))] w-full' : 'h-full w-full'}
        >
          {onZoomChange && <ZoomTracker onChange={onZoomChange} />}
          <DeckOverlay layers={layers} onObjectClick={markObjectClick} />
          <FitBounds fitKey={fitKey} points={fitPoints} padding={fitPadding} view={view} />
          <PanTo target={panTo} />
          {stops ? (
            stops.map((stop) =>
              stop.label !== 'Start' && stops.filter((s) => s.label !== 'Start').length === 1 ? (
                <Endpoint key={stop.id} position={stop.position} kind="destination" />
              ) : (
                <AdvancedMarker
                  key={stop.id}
                  position={stop.position}
                  title={stop.title}
                  anchorLeft="-50%"
                  anchorTop="-50%"
                  zIndex={1100}
                >
                  <span
                    className={`flex h-8 min-w-8 items-center justify-center rounded-full border-[3px] border-white px-1 text-xs font-bold text-white shadow-md ${stop.label === 'Start' ? 'bg-[#0f766e]' : 'bg-[#c2410c]'}`}
                  >
                    {stop.label === 'Start' ? '○' : stop.label}
                  </span>
                </AdvancedMarker>
              ),
            )
          ) : (
            <>
              {origin && <Endpoint position={origin} kind="origin" />}
              {destination && <Endpoint position={destination} kind="destination" />}
            </>
          )}
          {userPosition && (
            <AdvancedMarker position={userPosition} title="Your location" anchorLeft="-50%" anchorTop="-50%" zIndex={900}>
              <span className="block h-4 w-4 rounded-full border-[3px] border-white bg-[#1a73e8] shadow-[0_0_0_6px_rgb(26_115_232/0.2)]" />
            </AdvancedMarker>
          )}
        </Map>
      </ErrorBoundary>
      {children}
    </div>
  )
}
