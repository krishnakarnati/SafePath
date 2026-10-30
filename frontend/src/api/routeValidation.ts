import { ApiError } from './errors'
import type { RouteRequest, RouteResponse } from './types'

/** Protect multi-stop clients during independent frontend/backend deployments. */
export function validateRouteResponse(request: RouteRequest, response: RouteResponse): RouteResponse {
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
  return response
}
