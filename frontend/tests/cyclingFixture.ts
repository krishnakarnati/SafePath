import type { CyclingApiResponse } from '../src/api/types.ts'
const request = { origin: { lat: 43.45, lng: -80.54 }, destination: { lat: 43.451, lng: -80.539 } }
export function cyclingFixture(): CyclingApiResponse {
  return {
    mode: 'cycling',
    request_id: 'cycling-test',
    snapped: { origin: request.origin, destination: request.destination },
    departure_time: null,
    compute_ms: 1,
    warnings: ['Cycling time is estimated.'],
    routes: (['fastest', 'balanced', 'comfort'] as const).map((kind, i) => ({
      kind,
      same_as: [],
      geometry: [
        [-80.54, 43.45],
        [-80.5398 + i * 0.0001, 43.4503],
        [-80.539, 43.451],
      ],
      distance_m: 150 + i * 5,
      duration_s: 40 + i,
      comfort_score: 0.5 + i * 0.1,
      reason: `Cycling comparison ${kind}`,
      summary: kind === 'fastest' ? '' : 'More dedicated cycling paths · +1 min',
      time_aware: {
        departure_time: '2026-11-22T19:00:00-05:00',
        arrival_time: '2026-11-22T19:01:00-05:00',
        dark_share: 1,
        lighting_evidence_share: 0.7,
        streetlight_proximity_share: 0.6,
        dark_streetlight_proximity_share: 0.6,
        unknown_lighting_share: 0.3,
        expected_open_businesses: 2,
        unknown_hours_businesses: 1,
        business_association_share: 0.2,
        limitations: ['Partial lighting coverage.'],
      },
      main_streets: ['Test cycleway'],
      segments: [
        {
          id: `cycling-${kind}`,
          coords: [
            [-80.54, 43.45],
            [-80.5398, 43.4503],
            [-80.539, 43.451],
          ],
          length_m: 150 + i * 5,
          name: 'Test cycleway',
          score: 0.5 + i * 0.1,
          penalties: { traffic: 0.2 },
        },
      ],
      infrastructure_share: 0.7,
      infrastructure_distance_m: 105,
      protected_dedicated_distance_m: 100,
      major_road_distance_m: 0,
      network_distance_m: 150 + i * 5,
      connector_distance_m: 2,
      extra_duration_s: i,
      data_coverage: { reported_aadt_share: 0.3 },
      warnings: ['Unverified connectors.'],
    })),
  }
}
