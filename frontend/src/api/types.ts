/**
 * Types mirroring docs/API.md (SafePath API v1).
 *
 * Coordinates in geometry arrays are [lng, lat] (GeoJSON order). Point objects are { lat, lng }.
 * Times are ISO 8601 strings with an offset; the backend interprets them in America/Toronto.
 */

/** [lng, lat] */
export type LngLat = [number, number]

export interface LatLng {
  lat: number
  lng: number
}

/** ISO 8601 date-time with offset, e.g. "2026-10-28T23:00:00-04:00". */
export type IsoDateTime = string

// ---------------------------------------------------------------------------
// Minimal GeoJSON (only what the API returns)
// ---------------------------------------------------------------------------

export interface PolygonGeometry {
  type: 'Polygon'
  coordinates: LngLat[][]
}

export interface MultiPolygonGeometry {
  type: 'MultiPolygon'
  coordinates: LngLat[][][]
}

export type AreaGeometry = PolygonGeometry | MultiPolygonGeometry

/** Why a route request was refused (422 body, docs/API.md "Route errors"). */
export type RouteErrorCode = 'outside_area' | 'no_street_nearby' | 'same_place' | 'no_route'
/** The place a route error is about; `stop` comes with its 1-based number. */
export type RoutePoint = 'origin' | 'destination' | 'stop'

export interface RouteErrorBody {
  detail: string
  code?: RouteErrorCode
  point?: RoutePoint
  stop?: number
}

export interface AreaFeature {
  type: 'Feature'
  geometry: AreaGeometry
  properties: Record<string, unknown> | null
  id?: string | number
}

// ---------------------------------------------------------------------------
// Factors & config
// ---------------------------------------------------------------------------

export type FactorKey = 'lighting' | 'businesses' | 'police' | 'bars'

export const FACTOR_KEYS: readonly FactorKey[] = ['lighting', 'businesses', 'police', 'bars']

export interface Factor {
  key: FactorKey
  label: string
  description: string
  default_weight: number
  min: number
  max: number
}

export type ReportCategoryKey =
  'poor_lighting' | 'few_people' | 'harassment_experienced' | 'sidewalk_problem' | 'winter_conditions' | 'other'

export interface ReportCategory {
  key: ReportCategoryKey
  label: string
}

/** Service-area bounding box (Waterloo Region). */
export interface Bounds {
  south: number
  west: number
  north: number
  east: number
}

export interface AvoidancePolicy {
  radius_m: number
  clearance_m: number
  max_places: number
  /** Trip-only `avoid_areas`: streets this close to one are avoided. Missing from older backends. */
  area_radius_m?: number
  max_areas?: number
}

export interface ConfigResponse {
  avoidance?: AvoidancePolicy
  factors: Factor[]
  report_categories: ReportCategory[]
  /** The whole Kitchener–Waterloo–Cambridge service area. */
  study_area: AreaFeature
  bounds: Bounds
  center: LatLng
  disclaimer: string
  attribution: string[]
  /** A police station or hospital this close (metres) counts as near a route. Missing from older backends. */
  help_near_m?: number
  /** Spoken requests (POST /ask). Missing from older backends. */
  ask?: { enabled: boolean; max_seconds: number }
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

export type Weights = Record<FactorKey, number>

export type RouteKind = 'fastest' | 'balanced' | 'comfort'

export const ROUTE_KINDS: readonly RouteKind[] = ['fastest', 'balanced', 'comfort']

export interface RouteRequest {
  mode?: TransportMode
  cycling_preferences?: CyclingPreferences
  origin: LatLng
  destination: LatLng
  waypoints?: LatLng[]
  /** Personal places excluded by 200 m from balanced and comfort, walking or cycling; fastest ignores them. */
  avoid_places?: LatLng[]
  /**
   * Spots to keep away from on this trip only ("Reroute around it", or right after a report).
   * Balanced and comfort treat nearby streets as much longer, so a route can still start inside one.
   */
  avoid_areas?: LatLng[]
  /** null = leave now */
  departure_time: IsoDateTime | null
  /** Missing weights use defaults. */
  weights?: Partial<Weights>
}

/**
 * Summary of `lit_fraction`: `lit` (≥ 0.7), `partial` (≥ 0.2) or `none`. `none` means no mapped
 * poles nearby — NOT that the street is dark (most poles outside Kitchener aren't mapped).
 */
export type LightingState = 'lit' | 'partial' | 'none'

export interface Segment {
  id: string
  coords: LngLat[]
  length_m: number
  name: string | null
  /** Segment comfort score 0–1 (1 = most comfortable). */
  score: number
  lighting: LightingState
  /** Share of the segment within `radius_m` of a mapped light pole, 0–1. */
  lit_fraction: number
  open_businesses: number
  /** Penalty per factor, 0 = comfortable, 1 = not. */
  penalties: Record<FactorKey, number>
}

export interface Business {
  /** OSM id, e.g. "node/2390234" */
  id: string
  /** null for the few OSM POIs without a name — use businessName() to display. */
  name: string | null
  /** OSM amenity/leisure/tourism value, or "shop:<value>" for shops. */
  category: string
  lat: number
  lng: number
  opening_hours: string | null
  /** true / false, or null when hours are unknown. */
  open: boolean | null
  /** "HH:MM" local time, when known. */
  closes_at: string | null
  /** Route lists only: when the walker passes it. `open` and `closes_at` are judged at this time. */
  passes_at?: IsoDateTime
  /** Route `help_places` only: metres from the route. */
  distance_m?: number
}

export interface WalkingRoute {
  mode?: 'walking'
  kind: RouteKind
  /** Other kinds that produced an identical path. */
  same_as: RouteKind[]
  geometry: LngLat[]
  distance_m: number
  duration_s: number
  open_businesses: number
  /** Length-weighted share of the route within reach of a light pole, 0–1. */
  lit_share: number
  bar_area_share: number
  comfort_score: number
  reason: string
  main_streets: string[]
  segments: Segment[]
  businesses: Business[]
  /** Police stations and hospitals within `help_near_m`, in the order you pass them. Missing from older backends. */
  help_places?: Business[]
  legs?: RouteLeg[]
  /**
   * Centres of places on this route where people nearby reported feeling uncomfortable recently
   * (the reason line then says so). Never lists one the trip starts, stops or ends in. Missing from older backends.
   */
  reported_areas?: LatLng[]
}

export interface RouteLeg {
  from_index: number
  to_index: number
  /** Inclusive start and exclusive end in Route.segments. */
  segment_start: number
  segment_end: number
  distance_m: number
  duration_s: number
  departure_time: IsoDateTime
  arrival_time: IsoDateTime
}

export interface SunTimes {
  sunrise: IsoDateTime
  sunset: IsoDateTime
}

export interface RouteResponse {
  mode?: TransportMode
  request_id: string
  departure_time: IsoDateTime
  is_night: boolean
  sun?: SunTimes
  snapped: { origin: LatLng; destination: LatLng; waypoints?: LatLng[] }
  /** Ordered fastest, balanced, comfort; unavailable constrained options are omitted. */
  routes: Route[]
  unavailable_routes?: { kind: RouteKind; reason: string }[]
  avoidance?: { radius_m: number; clearance_m?: number; places: LatLng[] }
  compute_ms: number
  disclaimer: string
  attribution: string[]
}

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

export interface LightingLayerResponse {
  /** [lng, lat] light-pole positions. */
  points: LngLat[]
  /** Lit radius around each pole in metres (the same radius routing uses). */
  radius_m: number
  counts: Record<string, number>
}

export interface BusinessesLayerResponse {
  businesses: Business[]
  time: IsoDateTime
}

/** Police stations (`category: "police"`) and hospitals (`"hospital"`). */
export interface HelpLayerResponse {
  places: Business[]
  time: IsoDateTime
}

// ---------------------------------------------------------------------------
// Spoken requests
// ---------------------------------------------------------------------------

/** A recording (base64, with its MediaRecorder type) or, e.g. for tests, text. */
export type AskRequest = { session_id: string } & ({ audio: string; audio_type: string } | { text: string })

/** A place named in a request: the person's location, their home, or something to search for. */
export type AskPlace = { kind: 'current_location' } | { kind: 'home' } | { kind: 'place'; query: string }

/** The planner fields read from a request. Anything not mentioned is null or empty. */
export interface AskResponse {
  /** What the person said, as Gemini heard it ("" if nothing). */
  heard: string
  /** A trip request, an app-control command, an unsupported request, or an unclear request. */
  intent: 'walk' | 'control' | 'other' | 'unclear'
  /** The person says they are in danger right now. */
  emergency: boolean
  origin: AskPlace | null
  destination: AskPlace | null
  stops: AskPlace[]
  /** Toronto wall time, as in the departure picker. */
  departure: { mode: 'now' } | { mode: 'at'; date: string; time: string } | null
  /** Only the factors the request asks about, 0–3. */
  weights: Partial<Weights>
  weight_adjustments: Partial<Record<FactorKey, 'increase' | 'decrease'>>
  route: RouteKind | null
  /** A SafePath panel or page to open. */
  panel:
    | 'preferences'
    | 'buddy'
    | 'avoid_places'
    | 'home'
    | 'about'
    | 'layers'
    | 'directions'
    | 'route_details'
    | 'account'
    | 'study'
    | 'planner'
    | 'privacy'
    | 'terms'
    | null
  mode: TransportMode | null
  preference_scope: 'trip' | 'saved'
  cycling_preferences: Partial<Omit<CyclingPreferences, 'route_directness'>>
  cycling_adjustments: Partial<Record<Exclude<keyof CyclingPreferences, 'route_directness'>, 'increase' | 'decrease'>>
  layers: Partial<{ lighting: boolean; businesses: boolean; help: boolean; heatmap: boolean }>
  map_type: 'roadmap' | 'satellite' | null
  theme: 'system' | 'light' | 'dark' | null
  trip_action: 'swap' | 'clear' | null
}

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

export interface RouteFeedbackRequest {
  request_id: string
  route_kind: RouteKind
  /** 1–5 */
  rating: number
  comment?: string
  session_id: string
}

/** Send `segment_id` (a street tapped on the map) or `location` (where you are; the nearest street is used). */
export type SegmentFeedbackRequest = ({ segment_id: string; location?: never } | { location: LatLng; segment_id?: never }) & {
  category: ReportCategoryKey
  observed_at: IsoDateTime
  comment?: string
  session_id: string
}

export interface CreatedResponse {
  ok: boolean
  id: string
}

export interface SegmentFeedbackResponse extends CreatedResponse {
  /** The street the report was saved on, and its name (null for unnamed paths). Missing from older backends. */
  segment_id?: string
  name?: string | null
}

// ---------------------------------------------------------------------------
// User study
// ---------------------------------------------------------------------------

export interface StudyTrip {
  id: string
  label: string
  origin: LatLng
  destination: LatLng
  departure_time: IsoDateTime
}

export interface StudyTripsResponse {
  trips: StudyTrip[]
}

export interface StudyResponseRequest {
  participant_id: string
  trip_id: string
  option_a: RouteKind
  option_b: RouteKind
  choice: 'a' | 'b'
  reason: string
  request_id: string
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export interface HealthResponse {
  ok: boolean
  segments: number
  pois: number
  lamps: number
  data_built_at: string
}

export type TransportMode = 'walking' | 'cycling'
export interface CyclingPreferences {
  traffic_avoidance: number
  infrastructure_preference: number
  high_speed_avoidance: number
  residential_preference: number
  lighting: number
  businesses: number
  route_directness: number
}
export interface CyclingSegment {
  id: string
  coords: LngLat[]
  length_m: number
  name: string | null
  score: number
  penalties: Record<string, number>
}
export interface CyclingTimeMetrics {
  departure_time: string
  arrival_time: string
  dark_share: number
  lighting_evidence_share: number
  streetlight_proximity_share: number
  dark_streetlight_proximity_share: number
  expected_open_businesses: number
  unknown_hours_businesses: number
  unknown_lighting_share: number
  business_association_share: number
  limitations: string[]
}
export interface CyclingMetrics {
  time_aware?: CyclingTimeMetrics | null
  extra_distance_m?: number
  infrastructure_share: number
  infrastructure_distance_m: number
  protected_dedicated_distance_m: number
  major_road_distance_m: number
  network_distance_m: number
  connector_distance_m: number
  extra_duration_s: number
  data_coverage: Record<string, number>
  warnings: string[]
}
export type CyclingRoute = Omit<
  WalkingRoute,
  'mode' | 'segments' | 'open_businesses' | 'lit_share' | 'bar_area_share' | 'businesses' | 'help_places'
> & {
  mode: 'cycling'
  cycling: CyclingMetrics
  segments: CyclingSegment[]
  open_businesses?: never
  lit_share?: never
  bar_area_share?: never
  businesses?: never
  help_places?: never
}
export type Route = WalkingRoute | CyclingRoute
export type CyclingApiRoute = CyclingMetrics & {
  kind: RouteKind
  same_as: RouteKind[]
  geometry: LngLat[]
  distance_m: number
  duration_s: number
  comfort_score: number
  reason: string
  main_streets: string[]
  segments: CyclingSegment[]
}
export interface CyclingApiResponse {
  mode: 'cycling'
  is_night?: boolean
  sun?: { sunrise: string; sunset: string }
  request_id: string
  routes: CyclingApiRoute[]
  snapped: { origin: LatLng; destination: LatLng }
  departure_time: IsoDateTime | null
  compute_ms: number
  warnings: string[]
  attribution?: string[]
  /** As for walking: options left out because they can't keep clear of the places to avoid. Missing from older backends. */
  unavailable_routes?: { kind: RouteKind; reason: string }[]
  avoidance?: { radius_m: number; clearance_m?: number; places: LatLng[] }
}
