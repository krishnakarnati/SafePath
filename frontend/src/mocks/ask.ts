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
    weight_adjustments: {},
    route: /fast|quick/.test(t) ? 'fastest' : null,
    panel: /buddy/.test(t)
      ? 'buddy'
      : /preferences|settings/.test(t)
        ? 'preferences'
        : /sign in|account/.test(t)
          ? 'account'
          : /places to avoid|avoid places/.test(t)
            ? 'avoid_places'
            : /about/.test(t)
              ? 'about'
              : /layers/.test(t)
                ? 'layers'
                : /home settings|saved home/.test(t)
                  ? 'home'
                  : null,
    mode: /cycl|bike/.test(t) ? 'cycling' : null,
    preference_scope: /my preferences|my settings|always|from now on/.test(t) ? 'saved' : 'trip',
    cycling_preferences: {},
    cycling_adjustments: {},
    layers: {},
    map_type: /satellite/.test(t) ? 'satellite' : null,
    theme: /dark mode/.test(t) ? 'dark' : /light mode/.test(t) ? 'light' : null,
    trip_action: /swap|reverse/.test(t) ? 'swap' : /clear|reset/.test(t) ? 'clear' : null,
  }
  if (/street.?lights?|lighting/.test(t)) answer.layers.lighting = !/turn off|hide|disable/.test(t)
  if (/businesses|shops|caf/.test(t) && /show|turn|hide|disable|enable/.test(t))
    answer.layers.businesses = !/turn off|hide|disable/.test(t)
  if (/heatmap/.test(t)) answer.layers.heatmap = !/turn off|hide|disable/.test(t)
  if (!destination && !Object.keys(weights).length && !answer.route) {
    answer.intent =
      answer.panel || answer.mode || answer.map_type || answer.theme || Object.keys(answer.layers).length || answer.trip_action
        ? 'control'
        : answer.emergency
          ? 'other'
          : 'unclear'
  }
  return answer
}
