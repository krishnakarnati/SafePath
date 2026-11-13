import type { AskResponse, Weights } from '../api/types'

/** What the mock "hears" in any recording. */
export const MOCK_HEARD = 'Get me home, avoid the bar strip'

/** A rough offline stand-in for Gemini: a few keywords, so the flow can be tried with VITE_USE_MOCK. */
export function mockAsk(text: string): AskResponse {
  const t = text.toLowerCase()
  const weights: Partial<Weights> = {}
  if (/\bbars?\b/.test(t)) weights.bars = 3
  if (/\blit\b|light/.test(t)) weights.lighting = 3
  if (/busy|shops?\b|caf/.test(t)) weights.businesses = 3
  if (/police|hospital/.test(t)) weights.police = 2
  const to = /\bto ([a-z][\w .'&-]*?)(?=,| avoid| at | with |$)/.exec(t)?.[1]?.trim()
  const destination = /\bhome\b/.test(t) ? ({ kind: 'home' } as const) : to ? ({ kind: 'place', query: to } as const) : null
  const answer: AskResponse = {
    heard: text,
    intent: 'walk',
    emergency: /follow|danger|threat/.test(t),
    origin: null,
    destination,
    stops: [],
    departure: /\bnow\b/.test(t) ? { mode: 'now' } : null,
    weights,
    route: /fast|quick/.test(t) ? 'fastest' : null,
  }
  if (!destination && !Object.keys(weights).length && !answer.route) answer.intent = answer.emergency ? 'other' : 'unclear'
  return answer
}
