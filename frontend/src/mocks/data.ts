/** Static mock fixtures: /config, /layers/*, /study/trips. */
import type { Bounds, Business, ConfigResponse, LightingLayerResponse, LngLat, StudyTrip } from '../api/types'
import { DEFAULT_AVOIDANCE } from '../lib/avoidancePolicy'
import { haversineM, toLatLng } from '../lib/geo'
import { torontoWeekdayMinutes } from '../lib/time'
import { ALL_LEGS, BUSINESS_SEEDS, HELP_SEEDS, STUDY_AREA } from './geodata'
import { evaluateHours } from './hours'

export const ATTRIBUTION = ['© OpenStreetMap contributors', 'Streetlights: City of Kitchener Open Data']

export const DISCLAIMER = 'SafePath estimates how comfortable a walk is likely to feel. It does not guarantee safety.'

export const SERVICE_BOUNDS: Bounds = { south: 43.33, west: -80.63, north: 43.53, east: -80.25 }

/** Mock lit radius around each pole (the backend uses the same radius for routing). */
export const LIT_RADIUS_M = 25

export const mockConfig: ConfigResponse = {
  avoidance: DEFAULT_AVOIDANCE,
  factors: [
    {
      key: 'lighting',
      label: 'Street lighting',
      description: 'Prefer streets with closely spaced streetlights. Applies only after dark.',
      default_weight: 2,
      min: 0,
      max: 3,
    },
    {
      key: 'businesses',
      label: 'Open businesses',
      description: 'Prefer streets with shops, cafés and restaurants open at your departure time.',
      default_weight: 1,
      min: 0,
      max: 3,
    },
    {
      key: 'police',
      label: 'Near police / hospital',
      description: 'Prefer streets within a short walk of a police station or hospital.',
      default_weight: 0,
      min: 0,
      max: 3,
    },
    {
      key: 'bars',
      label: 'Avoid late-night bar areas',
      description: 'Avoid blocks with many active bars; late nights and weekends weigh more.',
      default_weight: 1,
      min: 0,
      max: 3,
    },
  ],
  report_categories: [
    { key: 'poor_lighting', label: 'Poor lighting' },
    { key: 'few_people', label: 'Few people around' },
    { key: 'harassment_experienced', label: 'I experienced harassment' },
    { key: 'sidewalk_problem', label: 'Sidewalk problem' },
    { key: 'winter_conditions', label: 'Winter conditions (snow, ice)' },
    { key: 'other', label: 'Something else' },
  ],
  study_area: {
    type: 'Feature',
    geometry: { type: 'Polygon', coordinates: [STUDY_AREA] },
    properties: { name: 'Waterloo Region (Kitchener, Waterloo, Cambridge)' },
  },
  bounds: SERVICE_BOUNDS,
  center: { lat: 43.4643, lng: -80.5204 },
  disclaimer: DISCLAIMER,
  attribution: ATTRIBUTION,
  help_near_m: 250,
  ask: { enabled: true, max_seconds: 15 },
}

/** All mock POIs with `open` evaluated at `at`. */
export function businessesAt(at: Date): Business[] {
  const { weekday, minutes } = torontoWeekdayMinutes(at)
  return BUSINESS_SEEDS.map((b) => ({ ...b, ...evaluateHours(b.opening_hours, weekday, minutes) }))
}

/** Mock police stations and hospitals with `open` evaluated at `at`. */
export function helpPlacesAt(at: Date): Business[] {
  const { weekday, minutes } = torontoWeekdayMinutes(at)
  return HELP_SEEDS.map((b) => ({ ...b, ...evaluateHours(b.opening_hours, weekday, minutes) }))
}

function sampleLine(coords: LngLat[], spacingM: number, out: LngLat[]): void {
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1]
    const b = coords[i]
    const len = haversineM(toLatLng(a), toLatLng(b))
    const n = Math.max(1, Math.round(len / spacingM))
    for (let k = 0; k < n; k++) {
      const t = k / n
      // Alternate sides of the street a little so it looks like real poles.
      const side = (k % 2 === 0 ? 1 : -1) * 0.00008
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + side])
    }
  }
}

/** A street grid of poles: `rows` × `cols` straight streets through a box, slightly rotated. */
function sampleGrid(west: number, south: number, east: number, north: number, step: number, spacingM: number, out: LngLat[]) {
  for (let lat = south; lat <= north; lat += step)
    sampleLine(
      [
        [west, lat + step * 0.4],
        [east, lat - step * 0.4],
      ],
      spacingM,
      out,
    )
  for (let lng = west; lng <= east; lng += step * 1.4)
    sampleLine(
      [
        [lng, south],
        [lng + step, north],
      ],
      spacingM,
      out,
    )
}

function buildLighting(): LightingLayerResponse {
  const points: LngLat[] = []
  for (const leg of ALL_LEGS) {
    if (leg.lighting === 'lit') sampleLine(leg.coords, 30, points)
    else if (leg.lighting === 'partial') sampleLine(leg.coords, 80, points)
  }
  // A few other Waterloo streets (OSM-mapped poles)
  const waterlooStreets: LngLat[][] = [
    [
      [-80.5185, 43.4655],
      [-80.5215, 43.4725],
      [-80.525, 43.48],
    ], // Weber St N
    [
      [-80.53, 43.4672],
      [-80.5235, 43.4674],
      [-80.515, 43.469],
    ], // Bridgeport Rd
    [
      [-80.5262, 43.4656],
      [-80.5276, 43.4688],
      [-80.529, 43.471],
    ], // Caroline St
    [
      [-80.5262, 43.4733],
      [-80.5195, 43.4752],
    ], // Columbia-ish connector
  ]
  for (const s of waterlooStreets) sampleLine(s, 40, points)
  // Cambridge: a small OSM-mapped area around Galt
  sampleGrid(-80.322, 43.352, -80.305, 43.365, 0.0025, 40, points)
  const osmCount = points.length
  // Kitchener: dense municipal data across the city (~15k poles, like the real layer)
  sampleLine(
    [
      [-80.512, 43.4568],
      [-80.495, 43.4523],
      [-80.48, 43.4478],
    ],
    28,
    points,
  ) // King St
  sampleGrid(-80.535, 43.415, -80.43, 43.462, 0.0018, 34, points)
  return {
    points,
    radius_m: LIT_RADIUS_M,
    counts: { kitchener: points.length - osmCount, osm: osmCount, survey: 0 },
  }
}

let lightingCache: LightingLayerResponse | null = null
export function mockLighting(): LightingLayerResponse {
  lightingCache ??= buildLighting()
  return lightingCache
}

export const mockStudyTrips: StudyTrip[] = [
  {
    id: 't01',
    label: 'Davis Centre → Uptown Waterloo',
    origin: { lat: 43.4728, lng: -80.5421 },
    destination: { lat: 43.4643, lng: -80.5204 },
    departure_time: '2026-10-30T23:00:00-04:00',
  },
  {
    id: 't02',
    label: 'Wilfrid Laurier → Kitchener City Hall',
    origin: { lat: 43.4738, lng: -80.5275 },
    destination: { lat: 43.451, lng: -80.4925 },
    departure_time: '2026-10-31T22:30:00-04:00',
  },
  {
    id: 't03',
    label: 'Uptown Waterloo → Davis Centre',
    origin: { lat: 43.4643, lng: -80.5204 },
    destination: { lat: 43.4728, lng: -80.5421 },
    departure_time: '2026-11-01T01:15:00-05:00',
  },
  {
    id: 't04',
    label: 'Cambridge City Hall → Main St, Galt',
    origin: { lat: 43.3594, lng: -80.3137 },
    destination: { lat: 43.3585, lng: -80.3165 },
    departure_time: '2026-11-01T22:00:00-05:00',
  },
]
