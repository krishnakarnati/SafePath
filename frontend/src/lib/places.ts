import type { LatLng } from '../api/types'

export type PlaceSource = 'search' | 'preset' | 'map' | 'gps' | 'home'

/** A chosen origin/destination. Held in memory only (never persisted). */
export interface PlaceValue {
  position: LatLng
  label: string
  source: PlaceSource
}

export interface TripStop {
  id: string
  place: PlaceValue | null
}

export const MAX_TRIP_STOPS = 7 // Start + five intermediate stops + destination.

export interface Preset {
  id: string
  label: string
  short: string
  /** The town it's in: a spoken request may name it too (“Laurier, Waterloo”), and another town means another place. */
  town: string
  position: LatLng
}

export const PRESETS: Preset[] = [
  { id: 'uw-dc', label: 'UW Davis Centre', short: 'UW DC', town: 'Waterloo', position: { lat: 43.4728, lng: -80.5421 } },
  {
    id: 'wlu',
    label: 'Wilfrid Laurier University',
    short: 'Laurier',
    town: 'Waterloo',
    position: { lat: 43.4738, lng: -80.5275 },
  },
  {
    id: 'uptown',
    label: 'Uptown Waterloo Public Square',
    short: 'Uptown',
    town: 'Waterloo',
    position: { lat: 43.4643, lng: -80.5204 },
  },
  {
    id: 'plaza',
    label: 'University Ave plaza (Phillip St)',
    short: 'UW Plaza',
    town: 'Waterloo',
    position: { lat: 43.4725, lng: -80.537 },
  },
  {
    id: 'kch',
    label: 'Kitchener City Hall',
    short: 'Kitchener City Hall',
    town: 'Kitchener',
    position: { lat: 43.451, lng: -80.4925 },
  },
  {
    id: 'cch',
    label: 'Cambridge City Hall',
    short: 'Cambridge City Hall',
    town: 'Cambridge',
    position: { lat: 43.3594, lng: -80.3137 },
  },
]

/** Fallback bias radius around the map centre, used only until /config `bounds` arrives. */
export const SEARCH_BIAS_RADIUS_M = 25000
