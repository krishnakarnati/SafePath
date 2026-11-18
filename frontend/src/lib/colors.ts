import type { LightingState, RouteKind } from '../api/types'

export type RGB = [number, number, number]
export type RGBA = [number, number, number, number]

/** "#be1893" → [190, 24, 147] */
export function hexRgb(hex: string): RGB {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB
}

/**
 * Segment comfort palette, low → high. Red → amber → blue-green: the high end is shifted toward
 * teal so it stays distinguishable from red for the most common colour-vision deficiencies, and
 * lightness differs between the stops. Lines are drawn on a dark casing so they read on both
 * light and dark basemaps.
 */
export const SCORE_STOPS: { at: number; color: RGB }[] = [
  { at: 0, color: [200, 50, 45] },
  { at: 0.5, color: [242, 169, 0] },
  { at: 1, color: [0, 158, 115] },
]

export function scoreColor(score: number): RGB {
  const s = Math.max(0, Math.min(1, Number.isFinite(score) ? score : 0))
  for (let i = 1; i < SCORE_STOPS.length; i++) {
    const a = SCORE_STOPS[i - 1]
    const b = SCORE_STOPS[i]
    if (s <= b.at) {
      const t = (s - a.at) / (b.at - a.at)
      return [
        Math.round(a.color[0] + (b.color[0] - a.color[0]) * t),
        Math.round(a.color[1] + (b.color[1] - a.color[1]) * t),
        Math.round(a.color[2] + (b.color[2] - a.color[2]) * t),
      ]
    }
  }
  return SCORE_STOPS[SCORE_STOPS.length - 1].color
}

export const rgbCss = ([r, g, b]: RGB): string => `rgb(${r} ${g} ${b})`

export const SCORE_GRADIENT_CSS = `linear-gradient(to right, ${SCORE_STOPS.map((s) => `${rgbCss(s.color)} ${s.at * 100}%`).join(
  ', ',
)})`

export function scoreLabel(score: number): string {
  if (score >= 0.75) return 'More comfortable'
  if (score >= 0.45) return 'Mixed'
  return 'Less comfortable'
}

/** Neutral wording: `none` means no mapped poles nearby, not that the street is dark. */
export const LIGHTING_LABEL: Record<LightingState, string> = {
  lit: 'Near streetlights',
  partial: 'Some streetlights nearby',
  none: 'No streetlights mapped',
}

export const ROUTE_KIND_LABEL: Record<RouteKind, string> = {
  fastest: 'Fastest',
  balanced: 'Balanced',
  comfort: 'Most comfortable',
}

export const ROUTE_KIND_BLURB: Record<RouteKind, string> = {
  fastest: 'Shortest walking time',
  balanced: 'A little longer, more activity',
  comfort: 'Weighted by your preferences',
}
