import { ApiError } from './errors'
import { DEFAULT_AVOIDANCE } from '../lib/avoidancePolicy'
import type { AvoidancePolicy, RouteRequest, RouteResponse } from './types'

export const PLACES_TO_AVOID_UPDATE =
  'The SafePath server needs an update to support places to avoid. Please update the backend and try again.'

/** Protect multi-stop clients during independent frontend/backend deployments. */
export function validateRouteResponse(
  request: RouteRequest,
  response: RouteResponse,
  policy: AvoidancePolicy = DEFAULT_AVOIDANCE,
): RouteResponse {
  const count = request.waypoints?.length ?? 0
  if (
    count &&
    (!Array.isArray(response.snapped?.waypoints) ||
      response.snapped.waypoints.length !== count ||
      !response.routes?.length ||
      response.routes.some(
        (r) =>
          !Array.isArray(r.legs) ||
          r.legs.length !== count + 1 ||
          r.legs.some((leg, i) => leg.from_index !== i || leg.to_index !== i + 1),
      ))
  ) {
    throw new ApiError(
      503,
      'The SafePath server needs an update to support multi-stop routes. Please try again after the backend is updated.',
    )
  }
  if (
    request.avoid_places?.length &&
    (response.avoidance?.radius_m !== policy.radius_m ||
      response.avoidance.clearance_m !== policy.clearance_m ||
      JSON.stringify(response.avoidance.places) !== JSON.stringify(request.avoid_places))
  )
    throw new ApiError(503, PLACES_TO_AVOID_UPDATE)
  // An older backend would ignore avoid_areas and quietly return the same routes.
  if (request.avoid_areas?.length && response.routes?.some((r) => !Array.isArray(r.reported_areas)))
    throw new ApiError(503, 'The SafePath server needs an update to reroute around reported places. Please try again later.')
  return response
}
