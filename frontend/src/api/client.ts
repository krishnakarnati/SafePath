/**
 * Typed client for the SafePath API (docs/API.md). With VITE_USE_MOCK=true every call is served
 * from src/mocks/ after a short simulated delay, so the UI works without a backend.
 */
import { cyclingResponse } from './cycling'
import type { CyclingApiResponse } from './types'
import { env } from '../lib/env'
import type {
  AskRequest,
  AskResponse,
  AvoidancePolicy,
  BusinessesLayerResponse,
  ConfigResponse,
  CreatedResponse,
  HealthResponse,
  HelpLayerResponse,
  LightingLayerResponse,
  RouteFeedbackRequest,
  RouteErrorCode,
  RouteRequest,
  RouteResponse,
  SegmentFeedbackRequest,
  SegmentFeedbackResponse,
  StudyResponseRequest,
  StudyTripsResponse,
} from './types'

import { ApiError } from './errors'
import { PLACES_TO_AVOID_UPDATE, validateRouteResponse } from './routeValidation'

export { ApiError }

interface RequestOptions {
  signal?: AbortSignal
}

/** Pull a readable message out of a FastAPI error body ({ detail: string | [{ msg }] }). */
function errorMessage(status: number, body: unknown): string {
  if (body && typeof body === 'object' && 'detail' in body) {
    const detail = (body as { detail: unknown }).detail
    if (typeof detail === 'string') return detail
    if (Array.isArray(detail)) {
      const msgs = detail
        .map((d) => (d && typeof d === 'object' && 'msg' in d ? String((d as { msg: unknown }).msg) : ''))
        .filter(Boolean)
      if (msgs.length) return msgs.join('; ')
    }
  }
  return `Request failed (${status})`
}

/** The case and place a route 422 is about, when the body says (docs/API.md, Route errors). */
function errorExtra(body: unknown): ConstructorParameters<typeof ApiError>[2] {
  if (!body || typeof body !== 'object') return {}
  const { code, point, stop } = body as Record<string, unknown>
  return {
    code: typeof code === 'string' ? (code as RouteErrorCode) : undefined,
    point: point === 'origin' || point === 'destination' || point === 'stop' ? point : undefined,
    stop: typeof stop === 'number' ? stop : undefined,
  }
}

async function http<T>(method: 'GET' | 'POST', path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${env.apiUrl}${path}`, {
      method,
      headers:
        body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: opts.signal,
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    console.warn(`[SafePath] Can't reach the API at ${env.apiUrl}${path}`, err)
    throw new ApiError(0, "Can't reach SafePath right now. Check your connection and try again.")
  }
  const text = await res.text()
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }
  if (!res.ok) throw new ApiError(res.status, errorMessage(res.status, parsed), errorExtra(parsed))
  return parsed as T
}

function mock<T>(produce: () => T, opts: RequestOptions = {}, delayMs = 250 + Math.random() * 300): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = window.setTimeout(() => {
      try {
        resolve(produce())
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    }, delayMs)
    opts.signal?.addEventListener('abort', () => {
      window.clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    })
  })
}

// Loaded lazily so mock fixtures are not bundled into the main chunk for real deployments.
const loadMocks = () => import('../mocks/handlers').then((m) => m.mockApi)

type MockApi = Awaited<ReturnType<typeof loadMocks>>

function call<T>(viaMock: (m: MockApi) => T, viaHttp: () => Promise<T>, opts?: RequestOptions): Promise<T> {
  if (!env.useMock) return viaHttp()
  return loadMocks().then((m) => mock(() => viaMock(m), opts))
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
}

export const api = {
  postCyclingRoute: (req: RouteRequest, policy: AvoidancePolicy, opts?: RequestOptions) =>
    http<CyclingApiResponse>(
      'POST',
      '/cycling/route',
      {
        origin: req.origin,
        destination: req.destination,
        waypoints: req.waypoints ?? [],
        preferences: req.cycling_preferences,
        departure_time: req.departure_time,
        // Only when there are some, so trips without any still work with a backend from before cycling took them.
        ...(req.avoid_places?.length ? { avoid_places: req.avoid_places } : {}),
      },
      opts,
    ).then(
      (response) => validateRouteResponse(req, cyclingResponse(req, response), policy),
      (err: unknown) => {
        // That older backend refuses the field outright.
        if (req.avoid_places?.length && err instanceof ApiError && err.status === 422 && /Extra inputs/.test(err.message))
          throw new ApiError(503, PLACES_TO_AVOID_UPDATE)
        throw err
      },
    ),
  retryCycling: () => http('POST', '/cycling/retry'),

  getConfig: (opts?: RequestOptions) =>
    call(
      (m) => m.config(),
      () => http<ConfigResponse>('GET', '/config', undefined, opts),
      opts,
    ),

  postRoute: (req: RouteRequest, policy: AvoidancePolicy, opts?: RequestOptions) =>
    call(
      (m) => m.route(req),
      () => http<RouteResponse>('POST', '/route', req, opts),
      opts,
    ).then((response) => validateRouteResponse(req, response, policy)),

  /** A spoken request read into planner fields. */
  postAsk: (body: AskRequest, opts?: RequestOptions) =>
    call(
      (m) => m.ask(body),
      () => http<AskResponse>('POST', '/ask', body, opts),
      opts,
    ),

  getLightingLayer: (opts?: RequestOptions) =>
    call(
      (m) => m.lighting(),
      () => http<LightingLayerResponse>('GET', '/layers/lighting', undefined, opts),
      opts,
    ),

  /** `time` null = now (backend default). */
  getBusinessesLayer: (time: string | null, opts?: RequestOptions) =>
    call(
      (m) => m.businesses(time),
      () =>
        http<BusinessesLayerResponse>(
          'GET',
          time ? `/layers/businesses?time=${encodeURIComponent(time)}` : '/layers/businesses',
          undefined,
          opts,
        ),
      opts,
    ),

  /** Police stations and hospitals. `time` null = now. */
  getHelpLayer: (time: string | null, opts?: RequestOptions) =>
    call(
      (m) => m.help(time),
      () =>
        http<HelpLayerResponse>('GET', time ? `/layers/help?time=${encodeURIComponent(time)}` : '/layers/help', undefined, opts),
      opts,
    ),

  postRouteFeedback: (body: RouteFeedbackRequest) =>
    call(
      (m) => m.routeFeedback(body),
      () => http<CreatedResponse>('POST', '/feedback/route', body),
    ),

  postSegmentFeedback: (body: SegmentFeedbackRequest) =>
    call(
      (m) => m.segmentFeedback(body),
      () => http<SegmentFeedbackResponse>('POST', '/feedback/segment', body),
    ),

  getStudyTrips: (opts?: RequestOptions) =>
    call(
      (m) => m.studyTrips(),
      () => http<StudyTripsResponse>('GET', '/study/trips', undefined, opts),
      opts,
    ),

  postStudyResponse: (body: StudyResponseRequest) =>
    call(
      (m) => m.studyResponse(body),
      () => http<CreatedResponse>('POST', '/study/response', body),
    ),

  getHealth: (opts?: RequestOptions) =>
    call(
      (m) => m.health(),
      () => http<HealthResponse>('GET', '/health', undefined, opts),
      opts,
    ),
}
