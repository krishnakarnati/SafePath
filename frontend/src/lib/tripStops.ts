import { MAX_TRIP_STOPS, type PlaceValue, type TripStop } from './places'
import type { RouteRequest } from '../api/types'

export function addStop(stops: TripStop[], id: string): TripStop[] {
  return stops.length < MAX_TRIP_STOPS ? [...stops, { id, place: null }] : stops
}

/** Phone search screen: a new empty stop on the way, just before the destination. */
export function insertStop(stops: TripStop[], id: string): TripStop[] {
  return stops.length < MAX_TRIP_STOPS ? [...stops.slice(0, -1), { id, place: null }, stops[stops.length - 1]] : stops
}

export function removeStop(stops: TripStop[], id: string): TripStop[] {
  return stops.length > 2 && stops[0].id !== id ? stops.filter((s) => s.id !== id) : stops
}

export function moveStop(stops: TripStop[], from: string, to: string): TripStop[] {
  const index = stops.findIndex((s) => s.id === from)
  const target = stops.findIndex((s) => s.id === to)
  if (index < 1 || target < 1 || index === target) return stops
  const next = [...stops]
  next.splice(target, 0, ...next.splice(index, 1))
  return next
}

/** No route is requested while an added row still needs a selected location. */
export function selectedPlaces(stops: TripStop[]): PlaceValue[] | null {
  const places = stops.flatMap((s) => (s.place ? [s.place] : []))
  return places.length === stops.length ? places : null
}

export function routeTripKey(request: RouteRequest): string {
  return JSON.stringify([
    request.mode ?? 'walking',
    request.origin,
    ...(request.waypoints ?? []),
    request.destination,
    request.avoid_places ?? [],
  ])
}

/** An explicit active row wins; without one, chips only fill unselected places. */
export function quickPickTarget(stops: TripStop[], active: string | null): TripStop | undefined {
  return stops.find((s) => s.id === active) ?? stops.find((s) => !s.place)
}
