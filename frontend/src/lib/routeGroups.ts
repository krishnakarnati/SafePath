import type { Route, RouteKind } from '../api/types'
import { ROUTE_KIND_LABEL } from './colors'
import { formatPercent } from './time'

/** Routes with an identical path (`same_as`) merged into one option. */
export interface RouteGroup {
  /** First kind in API order (fastest → balanced → comfort); used for selection and rating. */
  primary: RouteKind
  kinds: RouteKind[]
  route: Route
  name: string
  highlight: string
}

export function groupRoutes(routes: Route[]): RouteGroup[] {
  const groups: { kinds: RouteKind[]; route: Route }[] = []
  for (const r of routes) {
    const g = groups.find((x) => x.kinds.some((k) => r.same_as.includes(k)))
    if (g) g.kinds.push(r.kind)
    else groups.push({ kinds: [r.kind], route: r })
  }
  return groups.map((g, i) => ({
    primary: g.kinds[0],
    kinds: g.kinds,
    route: g.route,
    name: g.kinds.map((k) => ROUTE_KIND_LABEL[k]).join(' · '),
    highlight: highlightFor(
      g,
      groups.map((x) => x.route),
      i,
    ),
  }))
}

export function groupOf(groups: RouteGroup[], kind: RouteKind): RouteGroup | undefined {
  return groups.find((g) => g.kinds.includes(kind))
}

/** One plain-language highlight: what this option is uniquely best at. */
function highlightFor(g: { kinds: RouteKind[]; route: Route }, all: Route[], index: number): string {
  const r = g.route
  const others = all.filter((_, i) => i !== index)
  const near = `${formatPercent(r.lit_share)} near streetlights`
  if (others.length === 0) return g.kinds.includes('fastest') ? 'Shortest' : near
  if (g.kinds.includes('fastest') && others.every((o) => o.duration_s >= r.duration_s)) return 'Shortest'
  if (r.lit_share > 0 && others.every((o) => r.lit_share >= o.lit_share + 0.05)) return `Best lit · ${near}`
  if (r.open_businesses > 0 && others.every((o) => r.open_businesses > o.open_businesses)) {
    return `Passes ${r.open_businesses} open place${r.open_businesses === 1 ? '' : 's'}`
  }
  if (others.some((o) => o.bar_area_share > 0.05) && others.every((o) => r.bar_area_share + 0.05 <= o.bar_area_share)) {
    return 'Avoids bar areas'
  }
  return near
}

/** Comfort score in words, for the Details view only. */
export function comfortWords(score: number): string {
  if (score >= 75) return 'Very good'
  if (score >= 60) return 'Good'
  if (score >= 45) return 'Fair'
  return 'Low'
}
