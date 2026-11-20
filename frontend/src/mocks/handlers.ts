/** Mock implementations of every endpoint in docs/API.md, used when VITE_USE_MOCK=true. */
import type {
  AskRequest,
  AskResponse,
  BusinessesLayerResponse,
  ConfigResponse,
  CreatedResponse,
  HealthResponse,
  HelpLayerResponse,
  LightingLayerResponse,
  RouteFeedbackRequest,
  RouteRequest,
  RouteResponse,
  SegmentFeedbackRequest,
  SegmentFeedbackResponse,
  StudyResponseRequest,
  StudyTripsResponse,
} from '../api/types'
import { uuid } from '../lib/session'
import { toTorontoIso } from '../lib/time'
import { MOCK_HEARD, mockAsk } from './ask'
import { businessesAt, helpPlacesAt, mockConfig, mockLighting, mockStudyTrips } from './data'
import { BUSINESS_SEEDS } from './geodata'
import { mockRoute } from './routes'

const clone = <T>(v: T): T => structuredClone(v)

function created(kind: string, body: unknown): CreatedResponse {
  console.info(`[mock] ${kind}`, body)
  return { ok: true, id: uuid() }
}

export const mockApi = {
  config: (): ConfigResponse => clone(mockConfig),
  route: (req: RouteRequest): RouteResponse => mockRoute(req),
  ask: (body: AskRequest): AskResponse => mockAsk('text' in body ? body.text : MOCK_HEARD),
  lighting: (): LightingLayerResponse => clone(mockLighting()),
  businesses: (time: string | null): BusinessesLayerResponse => {
    const at = time ? new Date(time) : new Date()
    return { businesses: businessesAt(at), time: toTorontoIso(at) }
  },
  help: (time: string | null): HelpLayerResponse => {
    const at = time ? new Date(time) : new Date()
    return { places: helpPlacesAt(at), time: toTorontoIso(at) }
  },
  routeFeedback: (body: RouteFeedbackRequest): CreatedResponse => created('POST /feedback/route', body),
  // A report sent from your location gets the street it was matched to (the mock just says a street name).
  segmentFeedback: (body: SegmentFeedbackRequest): SegmentFeedbackResponse => ({
    ...created('POST /feedback/segment', body),
    segment_id: body.segment_id ?? 'mock-nearest',
    name: body.location ? 'King Street North' : null,
  }),
  studyTrips: (): StudyTripsResponse => ({ trips: clone(mockStudyTrips) }),
  studyResponse: (body: StudyResponseRequest): CreatedResponse => created('POST /study/response', body),
  health: (): HealthResponse => ({
    ok: true,
    segments: 41234,
    pois: BUSINESS_SEEDS.length,
    lamps: mockLighting().points.length,
    data_built_at: '2026-10-27T03:00:00-04:00',
  }),
}
