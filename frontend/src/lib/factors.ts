import type { FactorKey } from '../api/types'

/** How each comfort factor is named in the app. */
export const FACTOR_TEXT: Record<FactorKey, { label: string; hint: string }> = {
  lighting: { label: 'Well-lit streets', hint: 'Stay near streetlights after dark.' },
  businesses: { label: 'Open shops & cafés', hint: 'Pass places that are open when you walk.' },
  police: { label: 'Near police or hospital', hint: 'Stay within a short walk of one.' },
  bars: { label: 'Avoid late-night bar areas', hint: 'Skip blocks with busy bars at night.' },
}

/** The four steps of a weight, 0–3. */
export const LEVELS = ['Off', 'A little', 'Some', 'A lot']
