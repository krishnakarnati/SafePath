/** deck.gl layer builders. Every function returns plain layer instances for <DeckOverlay>. */
import type { Color, Layer, PickingInfo } from '@deck.gl/core'
import { GeoJsonLayer, IconLayer, PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers'
import type { AreaFeature, Business, LngLat, Route, RouteKind, Segment } from '../../api/types'
import { scoreColor } from '../../lib/colors'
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

/** Pole dots appear from this zoom level (they are noise when zoomed out). */
export const POLE_DOT_MIN_ZOOM = 15

/**
 * Streetlights: every pole gets a soft lit circle of `radiusM` metres (the radius routing uses);
 * overlapping circles add up, so dense lighting reads brighter. Small pole dots are drawn once the
 * map is zoomed in. Display only, not pickable. Both layers use constant radius/colour props (no
 * per-point accessors beyond position), which keeps ~20k points cheap.
 */
export function lightingLayers(
  points: LngLat[] | undefined,
  radiusM: number | undefined,
  theme: Theme,
  streetLevel: boolean,
): Layer[] {
  if (!points?.length) return []
  return [
    new ScatterplotLayer<LngLat>({
      id: 'lighting-lit-area',
      data: points,
      getPosition: (d) => d,
      getRadius: radiusM && radiusM > 0 ? radiusM : 25,
      radiusUnits: 'meters',
      getFillColor: LIT_AREA_COLOR[theme],
      stroked: false,
      filled: true,
      pickable: false,
    }),
    new ScatterplotLayer<LngLat>({
      id: 'lighting-poles',
      data: points,
      getPosition: (d) => d,
      // Always drawn: zoomed out, the 25 m lit circles are under a pixel, so the dots carry the layer.
      getRadius: streetLevel ? 2 : 1,
      radiusUnits: 'pixels',
      getFillColor: POLE_COLOR[theme],
      stroked: false,
      filled: true,
      pickable: false,
    }),
  ]
}

// --- Businesses ------------------------------------------------------------

export function businessesLayer(
  businesses: Business[],
  onClick: (b: Business) => void,
  selectedId: string | null,
  theme: Theme,
): Layer[] {
  if (!businesses.length) return []
  // Draw closed/unknown first so open ones sit on top.
  const sorted = [...businesses].sort((a, b) => Number(a.open === true) - Number(b.open === true))
  const layers: Layer[] = [
    new ScatterplotLayer<Business>({
      id: 'businesses',
      data: sorted,
      getPosition: (b) => [b.lng, b.lat],
      // Metres with pixel clamps: tiny dots across the region, normal markers at street level.
      getRadius: (b) => (b.open === true ? 12 : 8),
      radiusUnits: 'meters',
      radiusMinPixels: 1.5,
      radiusMaxPixels: 6,
      getFillColor: (b) => (b.open === true ? [124, 92, 255, 255] : theme === 'dark' ? [148, 163, 184, 90] : [100, 116, 139, 80]),
      getLineColor: (b) => (b.open === true ? [255, 255, 255, 255] : [255, 255, 255, 60]),
      getLineWidth: (b) => (b.open === true ? 1 : 0),
      lineWidthUnits: 'pixels',
      stroked: true,
      pickable: true,
      autoHighlight: true,
      highlightColor: [255, 255, 255, 120],
      onClick: (info: PickingInfo<Business>) => {
        if (info.object) onClick(info.object)
      },
      updateTriggers: { getFillColor: theme },
    }),
  ]
  const selected = selectedId ? businesses.find((b) => b.id === selectedId) : undefined
  if (selected) {
    layers.push(
      new ScatterplotLayer<Business>({
        id: 'business-selected',
        data: [selected],
        getPosition: (b) => [b.lng, b.lat],
        getRadius: 12,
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
  onSegmentClick: (segment: Segment) => void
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
      new PathLayer<Segment>({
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
        onClick: (info: PickingInfo<Segment>) => {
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
