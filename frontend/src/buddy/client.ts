import type { LatLng, LngLat, Weights } from '../api/types'
import { env } from '../lib/env'

export interface BuddyProfile {
  id: string
  name: string
  description: string
  start_area: string
  destination_area: string
  departure_offset_min: number
  preferences: Partial<Weights>
  status?: string
  reason?: string | null
  metrics?: { score: number; shared_distance_m: number; shared_walk_percent: number; detour_s: number; wait_s: number } | null
}
export interface SharedWalk {
  meeting: LatLng & { name: string }
  departure_time: string
  geometry: LngLat[]
  approach: LngLat[]
  finish: LngLat[]
  shared_distance_m: number
  shared_walk_percent: number
  detour_s: number
  wait_s: number
}
export interface BuddySession {
  token: string
  profiles: BuddyProfile[]
  shared: SharedWalk | null
}
export interface BuddyTrip {
  origin: LatLng
  destination: LatLng
  departure_time: string
  weights: Weights
  avoid_places: LatLng[]
}

/** This demo always uses FastAPI's real graph, including when the main planner uses mocks.
 * Replace this transport/provider for authenticated users; keep matching on the server.
 */
async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${env.apiUrl}/buddy/${path}`, {
      method: body ? 'POST' : 'GET',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    console.warn(`[SafePath] Buddy Matching needs the API at ${env.apiUrl} running with its routing data`, error)
    throw new Error("Can't reach Buddy Matching right now. Check your connection and try again.")
  }
  const data = await response.json().catch(() => {
    throw new Error("Buddy Matching couldn't finish this request. Please try again.")
  })
  if (!response.ok)
    throw new Error(
      typeof data.detail === 'string' ? data.detail : 'Unable to calculate buddy routes. Please check your walking request.',
    )
  return data
}
export interface BuddyGateway {
  profiles(signal?: AbortSignal): Promise<{ profiles: BuddyProfile[] }>
  search(trip: BuddyTrip, signal?: AbortSignal): Promise<BuddySession>
  action(token: string, profile: string, action: string, signal?: AbortSignal): Promise<BuddySession>
}
export const buddyGateway: BuddyGateway = {
  profiles: (signal) => request('demo', undefined, signal),
  search: (trip, signal) => request('search', trip, signal),
  action: (token, profile_id, action, signal) => request('action', { token, profile_id, action }, signal),
}
