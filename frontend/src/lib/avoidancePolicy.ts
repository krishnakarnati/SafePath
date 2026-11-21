import type { AvoidancePolicy } from '../api/types'

/** Used by mocks and older /config responses; current backends supply this contract. */
const radius = 200
export const DEFAULT_AVOIDANCE: AvoidancePolicy = {
  radius_m: radius,
  clearance_m: radius + 1,
  max_places: 20,
  area_radius_m: 75,
  max_areas: 5,
}

export function avoidancePolicy(policy?: AvoidancePolicy): AvoidancePolicy {
  return policy &&
    Number.isFinite(policy.radius_m) &&
    policy.radius_m > 0 &&
    Number.isFinite(policy.clearance_m) &&
    policy.clearance_m >= policy.radius_m &&
    Number.isInteger(policy.max_places) &&
    policy.max_places > 0
    ? policy
    : DEFAULT_AVOIDANCE
}
