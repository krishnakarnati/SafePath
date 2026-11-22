import type { CyclingPreferences, TransportMode } from '../api/types'
import { readStorage, writeStorage } from './storage'

export const CYCLING_DEFAULTS: CyclingPreferences = {
  traffic_avoidance: 60,
  infrastructure_preference: 100,
  high_speed_avoidance: 60,
  residential_preference: 60,
  lighting: 60,
  businesses: 25,
  route_directness: 50,
}
export type CyclingPreferenceKey = Exclude<keyof CyclingPreferences, 'route_directness'>
export const CYCLING_FACTORS: { key: CyclingPreferenceKey; label: string; hint: string }[] = [
  { key: 'traffic_avoidance', label: 'Avoid heavy traffic', hint: 'Prefer roads with less vehicle traffic.' },
  {
    key: 'infrastructure_preference',
    label: 'Prefer cycling infrastructure',
    hint: 'Favor dedicated bike lanes and cycling paths.',
  },
  { key: 'high_speed_avoidance', label: 'Avoid high-speed roads', hint: 'Prefer roads with lower vehicle speed limits.' },
  { key: 'residential_preference', label: 'Prefer residential streets', hint: 'Favor quieter residential roads.' },
  { key: 'lighting', label: 'Well-lit streets', hint: 'Prefer well-lit roads and cycling paths after dark.' },
  { key: 'businesses', label: 'Open shops & cafés', hint: 'Prefer routes near businesses open during your ride.' },
]
const CYCLING_VALUES = [0, 25, 60, 100] as const
export function cyclingLevelValue(level: number): number {
  return CYCLING_VALUES[level] ?? 60
}
/** Existing numeric settings use the closest level; ties choose the lower value. */
export function cyclingValueLevel(value: number): number {
  return CYCLING_VALUES.reduce<number>(
    (best, candidate, index) => (Math.abs(candidate - value) < Math.abs(CYCLING_VALUES[best] - value) ? index : best),
    0,
  )
}
export function normalizeCyclingPreferences(value: Partial<CyclingPreferences> | null): CyclingPreferences {
  const result = { ...CYCLING_DEFAULTS }
  for (const { key } of CYCLING_FACTORS) {
    const number = value?.[key]
    if (typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= 100)
      result[key] = cyclingLevelValue(cyclingValueLevel(number))
  }
  // The engine calls detour willingness route_directness. It is no longer a user setting.
  result.route_directness = 50
  return result
}
export function storedCyclingPreferences(): CyclingPreferences {
  try {
    const result = normalizeCyclingPreferences(JSON.parse(readStorage('safepath.cyclingPreferences') ?? '{}'))
    storeCyclingPreferences(result)
    return result
  } catch {
    return { ...CYCLING_DEFAULTS }
  }
}
export function storeCyclingPreferences(value: CyclingPreferences) {
  const normalized = normalizeCyclingPreferences(value)
  const visible = Object.fromEntries(CYCLING_FACTORS.map(({ key }) => [key, normalized[key]]))
  writeStorage('safepath.cyclingPreferences', JSON.stringify(visible))
}
export function storedTransportMode(): TransportMode {
  return readStorage('safepath.transportMode') === 'cycling' ? 'cycling' : 'walking'
}
export function storeTransportMode(mode: TransportMode) {
  writeStorage('safepath.transportMode', mode)
}
