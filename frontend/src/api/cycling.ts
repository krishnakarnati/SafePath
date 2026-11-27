import type { CyclingApiResponse, CyclingRoute, RouteRequest, RouteResponse } from './types'
import { ApiError } from './errors'

/** Validate mode and essential geometry before exposing a new backend response to the map. */
export function cyclingResponse(request: RouteRequest, response: CyclingApiResponse): RouteResponse {
  if (request.waypoints?.length)
    throw new ApiError(
      422,
      'Cycling currently supports one destination. Remove intermediate stops or switch to Walking; your stop locations are preserved.',
    )
  const point = (value: unknown) => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
  const nonnegative = (value: number) => Number.isFinite(value) && value >= 0
  const validTemporal = (value: CyclingApiResponse['routes'][number]['time_aware']) =>
    value == null ||
    ([
      'dark_share',
      'lighting_evidence_share',
      'streetlight_proximity_share',
      'dark_streetlight_proximity_share',
      'unknown_lighting_share',
      'business_association_share',
    ].every((key) => {
      const number = value[key as keyof typeof value]
      return typeof number === 'number' && nonnegative(number) && number <= 1
    }) &&
      nonnegative(value.expected_open_businesses) &&
      nonnegative(value.unknown_hours_businesses) &&
      Number.isFinite(Date.parse(value.departure_time)) &&
      Number.isFinite(Date.parse(value.arrival_time)) &&
      Array.isArray(value.limitations))
  // Balanced and Most comfortable may be left out, saying why (no route keeps clear of the places to avoid); Fastest never.
  const unavailable = response?.unavailable_routes ?? []
  const given = (kind: string) =>
    response.routes.some((r) => r?.kind === kind) || (kind !== 'fastest' && unavailable.some((u) => u.kind === kind))
  if (
    response?.mode !== 'cycling' ||
    !response.routes?.length ||
    !Array.isArray(unavailable) ||
    !unavailable.every((u) => u && (u.kind === 'balanced' || u.kind === 'comfort') && typeof u.reason === 'string') ||
    !['fastest', 'balanced', 'comfort'].every(given) ||
    response.routes.some(
      (r) =>
        !r ||
        !validTemporal(r.time_aware) ||
        !Array.isArray(r.geometry) ||
        !r.geometry.length ||
        !r.geometry.every(point) ||
        !Array.isArray(r.segments) ||
        !nonnegative(r.duration_s) ||
        !nonnegative(r.distance_m) ||
        !Number.isFinite(r.comfort_score) ||
        r.comfort_score < 0 ||
        r.comfort_score > 1 ||
        !nonnegative(r.infrastructure_share) ||
        r.infrastructure_share > 1 ||
        !nonnegative(r.protected_dedicated_distance_m) ||
        !nonnegative(r.major_road_distance_m) ||
        !nonnegative(r.connector_distance_m) ||
        !nonnegative(r.extra_duration_s) ||
        !r.data_coverage ||
        !Array.isArray(r.warnings) ||
        r.segments.some(
          (s) =>
            !Array.isArray(s.coords) ||
            s.coords.length < 2 ||
            !s.coords.every(point) ||
            !nonnegative(s.length_m) ||
            !nonnegative(s.score) ||
            s.score > 1,
        ),
    )
  ) {
    throw new ApiError(503, 'The server did not return valid cycling alternatives. Please update the backend and try again.')
  }
  const routes: CyclingRoute[] = response.routes.map((r) => ({
    mode: 'cycling',
    kind: r.kind,
    same_as: r.same_as,
    geometry: r.geometry,
    distance_m: r.distance_m,
    duration_s: r.duration_s,
    comfort_score: r.comfort_score * 100,
    reason: r.reason,
    main_streets: r.main_streets,
    segments: r.segments,
    cycling: { ...r, warnings: [...new Set([...(response.warnings ?? []), ...r.warnings])] },
  }))
  return {
    mode: 'cycling',
    request_id: response.request_id,
    departure_time: response.departure_time ?? request.departure_time ?? new Date().toISOString(),
    is_night: response.is_night ?? false,
    sun: response.sun,
    snapped: response.snapped,
    routes,
    unavailable_routes: unavailable,
    ...(response.avoidance ? { avoidance: response.avoidance } : {}),
    compute_ms: response.compute_ms,
    disclaimer: 'Cycling times and comfort are estimates, not a guarantee of safety.',
    attribution: response.attribution ?? ['© OpenStreetMap contributors'],
  }
}
