/** Accumulate raw traversal numerators and round once, as the backend does. */
export interface TraversalTotals {
  length: number
  litLength: number
  barLength: number
  comfortLength: number
}

export function journeyMetrics(parts: TraversalTotals[]) {
  const sum = (key: keyof TraversalTotals) => parts.reduce((total, part) => total + part[key], 0)
  const length = sum('length')
  return {
    distance_m: Math.round(length * 10) / 10,
    duration_s: Math.round(length / 1.3),
    lit_share: length ? Math.round((sum('litLength') / length) * 1000) / 1000 : 0,
    bar_area_share: length ? Math.round((sum('barLength') / length) * 1000) / 1000 : 0,
    comfort_score: length ? Math.round((sum('comfortLength') / length) * 100) : 100,
  }
}
