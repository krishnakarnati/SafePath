/** deck.gl layer builders. Every function returns plain layer instances for <DeckOverlay>. */
import { HeatmapLayer } from '@deck.gl/aggregation-layers'
import type { Color, Layer, PickingInfo } from '@deck.gl/core'
import { GeoJsonLayer, IconLayer, PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers'
import type { AreaFeature, Business, LngLat, Route, RouteKind, Segment, CyclingSegment } from '../../api/types'
import {
  BUSINESS_BADGE_PX,
  BUSINESS_BADGE_ZOOM,
  BUSINESS_CLOSED_ZOOM,
  OPEN_BADGE_URL,
  OPEN_BUSINESS_CSS,
  type splitBadges,
} from '../../lib/businessMarkers'
import { hexRgb, scoreColor } from '../../lib/colors'
import { helpIconUrl } from '../../lib/helpIcons'
import { pointAlong } from '../../lib/geo'

type Theme = 'light' | 'dark'

// --- Context layers --------------------------------------------------------

/** The whole Kitchener–Waterloo–Cambridge service area: a faint outline only, no label. */
export function studyAreaLayer(area: AreaFeature | null | undefined, theme: Theme): Layer | null {
  if (!area) return null
  return new GeoJsonLayer<AreaFeature['properties']>({
    id: 'study-area',
    data: { type: 'FeatureCollection', features: [area] },
    filled: false,
    stroked: true,
    getLineColor: theme === 'dark' ? [148, 163, 184, 55] : [71, 85, 105, 45],
    getLineWidth: 1,
    lineWidthUnits: 'pixels',
    pickable: false,
  })
}

/** Colours shared by the map layers and the legend swatch. */
export const LIT_AREA_COLOR: Record<Theme, Color> = {
  dark: [255, 200, 90, 46],
  light: [245, 160, 20, 56],
}
export const POLE_COLOR: Record<Theme, Color> = {
  dark: [255, 238, 190, 235],
  light: [150, 90, 0, 230],
}
export const rgbaCss = (c: Color): string => `rgb(${c[0]} ${c[1]} ${c[2]} / ${((c[3] ?? 255) / 255).toFixed(2)})`

/**
 * Light-density ramp, few lights → many. On a light map more lights read darker; on a dark map
 * (or satellite imagery) "darker" would vanish, so there more lights read brighter instead.
 */
export const LIGHT_DENSITY_COLORS: Record<Theme, Color[]> = {
  light: [
    [255, 236, 160, 70],
    [253, 208, 100, 125],
    [248, 165, 45, 165],
    [230, 118, 20, 195],
    [190, 78, 8, 215],
    [125, 45, 5, 230],
  ],
  dark: [
    [150, 100, 20, 70],
    [195, 135, 30, 120],
    [235, 170, 50, 160],
    [255, 205, 90, 190],
    [255, 230, 150, 210],
    [255, 248, 215, 230],
  ],
}

/**
 * Each heatmap sums its points into a float texture this many texels wide. deck.gl's 2048 is 64 MB per heatmap, a lot
 * for a phone's GPU with two of them; 1024 covers 2048 screen pixels around the view, still well past a phone's edges.
 */
const HEATMAP_TEXTURE_SIZE = 1024

/** Pole dots and lit circles take over from the density heatmap around this zoom level. */
export const STREET_ZOOM = 15

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))

/**
 * How strongly each streetlight style is drawn at this zoom (0 = hidden, 1 = full). The heatmap
 * fades out while the pole dots and lit circles fade in; the legend uses the same values.
 */
export function lightingMix(zoom: number, heatmap: boolean): { heat: number; street: number } {
  if (!heatmap) return { heat: 0, street: 1 }
  return {
    heat: clamp01((STREET_ZOOM + 0.75 - zoom) / 1.5), // 1 up to z14.25, 0 from z15.75
    street: clamp01(zoom - (STREET_ZOOM - 1)), // 0 up to z14, 1 from z15
  }
}

/**
 * Streetlights. Zoomed out, a heatmap shows how many poles are nearby on screen: the colour
 * domain depends only on zoom, never on what is in view, so an area turns darker as you zoom out
 * (more poles per pixel) and lighter as you zoom in. Near street level it fades into what routing uses:
 * a soft lit circle of `radiusM` metres around every pole (overlaps still darken) plus pole dots.
 * With `heatmap` off, the dots and lit circles are drawn at every zoom instead. Display only, not
 * pickable.
 */
export function lightingLayers(
  points: LngLat[] | undefined,
  radiusM: number | undefined,
  theme: Theme,
  zoom: number,
  heatmap: boolean,
): Layer[] {
  if (!points?.length) return []
  const { heat, street } = lightingMix(zoom, heatmap)
  const layers: Layer[] = []
  if (heat > 0) {
    layers.push(
      new HeatmapLayer<LngLat>({
        id: 'lighting-density',
        data: points,
        getPosition: (d) => d,
        radiusPixels: 28,
        intensity: 1,
        threshold: 0.03,
        colorDomain: lightDensityDomain(zoom),
        colorRange: LIGHT_DENSITY_COLORS[theme],
        opacity: heat,
        debounceTimeout: 150,
        weightsTextureSize: HEATMAP_TEXTURE_SIZE,
        pickable: false,
      }),
    )
  }
  if (street > 0) {
    layers.push(
      new ScatterplotLayer<LngLat>({
        id: 'lighting-lit-area',
        data: points,
        getPosition: (d) => d,
        getRadius: radiusM && radiusM > 0 ? radiusM : 25,
        radiusUnits: 'meters',
        getFillColor: LIT_AREA_COLOR[theme],
        opacity: street,
        stroked: false,
        filled: true,
        pickable: false,
      }),
      new ScatterplotLayer<LngLat>({
        id: 'lighting-poles',
        data: points,
        getPosition: (d) => d,
        // Without the heatmap, zoomed out the 25 m lit circles are under a pixel, so the dots carry the layer.
        getRadius: zoom >= STREET_ZOOM ? 2 : heatmap ? 1.5 : 1,
        radiusUnits: 'pixels',
        getFillColor: POLE_COLOR[theme],
        opacity: street,
        stroked: false,
        filled: true,
        pickable: false,
      }),
    )
  }
  return layers
}

/**
 * Heatmap weight range for the lightest → darkest colour, tuned on the region's ~17.6k poles. The
 * same on-screen spot holds about 2x more poles per zoom level out; the range widens by only √2
 * per level, so zooming out still darkens the map without the whole region turning solid.
 */
function lightDensityDomain(zoom: number): [number, number] {
  const widen = 2 ** (0.5 * (14 - Math.min(16, Math.max(9, zoom))))
  return [0.05 * widen, 1.5 * widen]
}

// --- Businesses ------------------------------------------------------------

const OPEN_COLOR: Color = [...hexRgb(OPEN_BUSINESS_CSS), 255]
const closedColor = (theme: Theme): Color => (theme === 'dark' ? [172, 180, 192, 235] : [107, 114, 128, 235])

/** Density of open places, few → many. On a dark map more reads brighter, as with streetlights. */
export const BUSINESS_DENSITY_COLORS: Record<Theme, Color[]> = {
  light: [
    [244, 170, 220, 60],
    [236, 120, 196, 110],
    [222, 70, 170, 150],
    [...hexRgb(OPEN_BUSINESS_CSS), 185],
    [150, 12, 118, 210],
    [105, 6, 90, 230],
  ],
  dark: [
    [150, 30, 120, 60],
    [190, 40, 150, 110],
    [225, 60, 175, 150],
    [245, 95, 195, 185],
    [252, 140, 215, 210],
    [255, 190, 235, 230],
  ],
}

/**
 * Zoomed out, a tight magenta glow shows which streets have the most places open. Kept narrow so it
 * doesn't cover the streetlight heatmap. Drawn under the routes, and gone once badges take over.
 */
export function businessDensityLayer(open: Business[], theme: Theme, zoom: number): Layer | null {
  if (zoom >= BUSINESS_BADGE_ZOOM || !open.length) return null
  const widen = 2 ** (0.5 * (14 - Math.min(16, Math.max(9, zoom))))
  return new HeatmapLayer<Business>({
    id: 'business-density',
    data: open,
    getPosition: (b) => [b.lng, b.lat],
    radiusPixels: 20,
    opacity: 0.8,
    threshold: 0.03,
    colorDomain: [0.02 * widen, 0.45 * widen],
    colorRange: BUSINESS_DENSITY_COLORS[theme],
    debounceTimeout: 150,
    weightsTextureSize: HEATMAP_TEXTURE_SIZE,
    pickable: false,
  })
}

function businessDots(
  id: string,
  data: Business[],
  radius: number,
  outline: number,
  fill: Color,
  onClick: (b: Business) => void,
): Layer {
  return new ScatterplotLayer<Business>({
    id,
    data,
    getPosition: (b) => [b.lng, b.lat],
    getRadius: radius,
    radiusUnits: 'pixels',
    getFillColor: fill,
    getLineColor: [255, 255, 255, 255],
    getLineWidth: outline,
    lineWidthUnits: 'pixels',
    stroked: outline > 0,
    pickable: true,
    autoHighlight: true,
    highlightColor: [255, 255, 255, 120],
    onClick: (info: PickingInfo<Business>) => {
      if (info.object) onClick(info.object)
    },
  })
}

/**
 * Open places get bolder as you zoom in; closed or unknown ones stay small and only appear up close.
 * `badges` is `splitBadges` for the current whole zoom level, or null below the badge zoom.
 */
export function businessesLayer(
  open: Business[],
  closed: Business[],
  badges: ReturnType<typeof splitBadges> | null,
  onClick: (b: Business) => void,
  selectedId: string | null,
  theme: Theme,
  zoom: number,
): Layer[] {
  if (!open.length && !closed.length) return []
  const layers: Layer[] = []
  if (zoom >= BUSINESS_CLOSED_ZOOM && closed.length) {
    layers.push(businessDots('businesses-closed', closed, 3, 1, closedColor(theme), onClick))
  }
  if (badges) {
    layers.push(businessDots('businesses-open-dots', badges.dots, 4, 1, OPEN_COLOR, onClick))
    layers.push(
      new IconLayer<Business>({
        id: 'businesses-open-badges',
        data: badges.badges,
        getPosition: (b) => [b.lng, b.lat],
        getIcon: () => ({ id: 'open', url: OPEN_BADGE_URL, width: 64, height: 64 }),
        getSize: BUSINESS_BADGE_PX,
        sizeUnits: 'pixels',
        pickable: true,
        autoHighlight: true,
        highlightColor: [255, 255, 255, 90],
        onClick: (info: PickingInfo<Business>) => {
          if (info.object) onClick(info.object)
        },
      }),
    )
  } else {
    const radius = zoom >= BUSINESS_CLOSED_ZOOM ? 5 : zoom >= 13 ? 3 : 1.5
    const outline = zoom >= BUSINESS_CLOSED_ZOOM ? 1.5 : zoom >= 13 ? 1 : 0
    layers.push(businessDots('businesses-open', open, radius, outline, OPEN_COLOR, onClick))
  }
  const selected = selectedId ? (open.find((b) => b.id === selectedId) ?? closed.find((b) => b.id === selectedId)) : undefined
  if (selected) {
    layers.push(
      new ScatterplotLayer<Business>({
        id: 'business-selected',
        data: [selected],
        getPosition: (b) => [b.lng, b.lat],
        getRadius: badges ? 16 : 12,
        radiusUnits: 'pixels',
        filled: false,
        stroked: true,
        getLineColor: theme === 'dark' ? [255, 255, 255, 255] : [20, 32, 48, 255],
        getLineWidth: 2.5,
        lineWidthUnits: 'pixels',
        pickable: false,
      }),
    )
  }
  return layers
}

// --- Police & hospitals ----------------------------------------------------

export function helpLayer(places: Business[], onClick: (b: Business) => void, selectedId: string | null, theme: Theme): Layer[] {
  if (!places.length) return []
  const layers: Layer[] = [
    new IconLayer<Business>({
      id: 'help-places',
      data: places,
      getPosition: (b) => [b.lng, b.lat],
      getIcon: (b) => ({ id: b.category, url: helpIconUrl(b.category), width: 48, height: 48 }),
      getSize: 24,
      sizeUnits: 'pixels',
      pickable: true,
      autoHighlight: true,
      highlightColor: [255, 255, 255, 90],
      onClick: (info: PickingInfo<Business>) => {
        if (info.object) onClick(info.object)
      },
    }),
  ]
  const selected = selectedId ? places.find((b) => b.id === selectedId) : undefined
  if (selected) {
    layers.push(
      new ScatterplotLayer<Business>({
        id: 'help-selected',
        data: [selected],
        getPosition: (b) => [b.lng, b.lat],
        getRadius: 17,
        radiusUnits: 'pixels',
        filled: false,
        stroked: true,
        getLineColor: theme === 'dark' ? [255, 255, 255, 255] : [20, 32, 48, 255],
        getLineWidth: 2.5,
        lineWidthUnits: 'pixels',
        pickable: false,
      }),
    )
  }
  return layers
}

// --- Routes ----------------------------------------------------------------

/** Routes the user is not looking at, de-duplicated by `same_as`. */
function otherRoutes(routes: Route[], selected: RouteKind): Route[] {
  const out: Route[] = []
  for (const r of routes) {
    if (r.kind === selected || r.same_as.includes(selected)) continue
    if (out.some((o) => r.same_as.includes(o.kind))) continue
    out.push(r)
  }
  return out
}

export function plannerRouteLayers(opts: {
  routes: Route[]
  selected: RouteKind
  theme: Theme
  /** Satellite imagery: grey alternatives vanish on aerial photos, so draw them light with an outline. */
  satellite?: boolean
  onSelectRoute: (kind: RouteKind) => void
  onSegmentClick: (segment: Segment | CyclingSegment) => void
}): Layer[] {
  const { routes, selected, theme, satellite, onSelectRoute, onSegmentClick } = opts
  const sel = routes.find((r) => r.kind === selected)
  const muted: Color = satellite ? [226, 232, 240, 235] : theme === 'dark' ? [148, 163, 184, 150] : [100, 116, 139, 150]
  const others = otherRoutes(routes, selected)
  const layers: Layer[] = []
  if (satellite) {
    layers.push(
      new PathLayer<Route>({
        id: 'routes-muted-casing',
        data: others,
        getPath: (r) => r.geometry,
        getColor: [15, 23, 42, 200],
        getWidth: 8,
        widthUnits: 'pixels',
        capRounded: true,
        jointRounded: true,
        pickable: false,
      }),
    )
  }
  layers.push(
    new PathLayer<Route>({
      id: 'routes-muted',
      data: others,
      getPath: (r) => r.geometry,
      getColor: muted,
      getWidth: 5,
      widthUnits: 'pixels',
      capRounded: true,
      jointRounded: true,
      pickable: true,
      autoHighlight: true,
      highlightColor: satellite ? [255, 255, 255, 255] : theme === 'dark' ? [203, 213, 225, 200] : [51, 65, 85, 200],
      onClick: (info: PickingInfo<Route>) => {
        if (info.object) onSelectRoute(info.object.kind)
      },
    }),
  )
  if (sel) {
    layers.push(
      new PathLayer<Route>({
        id: 'route-casing',
        data: [sel],
        getPath: (r) => r.geometry,
        getColor: theme === 'dark' ? [2, 6, 23, 235] : [15, 23, 42, 210],
        getWidth: 11,
        widthUnits: 'pixels',
        capRounded: true,
        jointRounded: true,
        pickable: false,
      }),
      new PathLayer<Segment | CyclingSegment>({
        id: 'route-segments',
        data: sel.segments,
        getPath: (s) => s.coords,
        getColor: (s) => scoreColor(s.score),
        getWidth: 7,
        widthUnits: 'pixels',
        capRounded: true,
        jointRounded: true,
        pickable: true,
        autoHighlight: true,
        highlightColor: [255, 255, 255, 140],
        onClick: (info: PickingInfo<Segment | CyclingSegment>) => {
          if (info.object) onSegmentClick(info.object)
        },
      }),
    )
  }
  return layers
}

/** User-study routes: identical neutral styling, labelled only "A" / "B". */
export function studyRouteLayers(opts: {
  options: { label: 'A' | 'B'; route: Route }[]
  chosen: 'A' | 'B' | null
  theme: Theme
  onChoose: (label: 'A' | 'B') => void
}): Layer[] {
  const { options, chosen, theme, onChoose } = opts
  const base: Color = theme === 'dark' ? [125, 170, 255, 235] : [37, 99, 235, 220]
  const casing: Color = theme === 'dark' ? [2, 6, 23, 230] : [255, 255, 255, 230]
  // Draw the chosen one last so it sits on top.
  const ordered = [...options].sort((a, b) => Number(a.label === chosen) - Number(b.label === chosen))
  type Opt = (typeof options)[number]
  return [
    new PathLayer<Opt>({
      id: 'study-casing',
      data: ordered,
      getPath: (o) => o.route.geometry,
      getColor: casing,
      getWidth: (o) => (o.label === chosen ? 12 : 9),
      widthUnits: 'pixels',
      capRounded: true,
      jointRounded: true,
      updateTriggers: { getWidth: chosen },
    }),
    new PathLayer<Opt>({
      id: 'study-routes',
      data: ordered,
      getPath: (o) => o.route.geometry,
      getColor: base,
      getWidth: (o) => (o.label === chosen ? 8 : 5),
      widthUnits: 'pixels',
      capRounded: true,
      jointRounded: true,
      pickable: true,
      onClick: (info: PickingInfo<Opt>) => {
        if (info.object) onChoose(info.object.label)
      },
      updateTriggers: { getWidth: chosen },
    }),
    new TextLayer<Opt>({
      id: 'study-labels',
      data: ordered,
      // Offset the label positions so overlapping routes still show both letters.
      getPosition: (o) => pointAlong(o.route.geometry, o.label === 'A' ? 0.4 : 0.6),
      getText: (o) => o.label,
      getSize: 15,
      sizeUnits: 'pixels',
      getColor: [255, 255, 255, 255],
      background: true,
      getBackgroundColor: theme === 'dark' ? [30, 64, 175, 255] : [29, 78, 216, 255],
      backgroundPadding: [7, 4],
      fontFamily: 'system-ui, sans-serif',
      fontWeight: 700,
      pickable: true,
      onClick: (info: PickingInfo<Opt>) => {
        if (info.object) onChoose(info.object.label)
      },
    }),
  ]
}

/** Saved personal exclusion buffers; route geometry is checked independently by the backend. */
export function avoidPlacesLayer(places: { position: { lat: number; lng: number } }[], radiusM: number): Layer {
  return new ScatterplotLayer({
    id: 'personal-avoid-areas',
    data: places,
    getPosition: (p) => [p.position.lng, p.position.lat],
    getRadius: radiusM,
    radiusUnits: 'meters',
    getFillColor: [220, 38, 38, 28],
    getLineColor: [220, 38, 38, 180],
    stroked: true,
    filled: true,
    lineWidthUnits: 'pixels',
    getLineWidth: 1.5,
    pickable: false,
  })
}
