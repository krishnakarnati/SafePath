import type { Route, RouteKind } from '../api/types'
import { ROUTE_KIND_LABEL } from './colors'
import { formatPercent } from './time'
import { cyclingSummary } from './cyclingPresentation'

/** Routes with an identical path (`same_as`) merged into one option. */
export interface RouteGroup {
  /** The kind the row is named after (a main kind before Balanced); used for selection and rating. */
  primary: RouteKind
  kinds: RouteKind[]
  route: Route
  name: string
  highlight: string
  /**
   * Shown only under "More options". People pick the fastest or the most comfortable route
   * (issue #31), so Balanced is tucked away when it's a path of its own.
   */
  secondary: boolean
  /**
   * Kinds left out because they walk nearly the same as this option (a Balanced lookalike). A
   * selection of one of them lands here, not on the first row, when routes are recalculated.
   */
  standsFor: RouteKind[]
}

/** The two options people actually choose between; Balanced only names a group it shares with neither. */
const MAIN_KINDS: readonly RouteKind[] = ['fastest', 'comfort']

/**
 * Options in API order. Balanced is left out altogether when it's nearly the same walk as Fastest or
 * Most comfortable, so "More options" only appears when it offers something clearly different.
 */
export function groupRoutes(routes: Route[], isNight = false): RouteGroup[] {
  const all: { kinds: RouteKind[]; route: Route }[] = []
  for (const r of routes) {
    const g = all.find((x) => x.kinds.some((k) => r.same_as.includes(k)))
    if (g) g.kinds.push(r.kind)
    else all.push({ kinds: [r.kind], route: r })
  }
  const isMain = (g: { kinds: RouteKind[] }) => g.kinds.some((k) => MAIN_KINDS.includes(k))
  // Most comfortable first: a lookalike that matches both options is closer in spirit to comfort.
  const mains = all.filter(isMain).sort((a, b) => Number(b.kinds.includes('comfort')) - Number(a.kinds.includes('comfort')))
  const standsFor = new Map<{ kinds: RouteKind[]; route: Route }, RouteKind[]>()
  const groups = all.filter((g) => {
    if (isMain(g)) return true
    const twin = g.route.mode === 'cycling' ? undefined : mains.find((m) => nearlySame(g.route, m.route))
    if (twin) standsFor.set(twin, [...(standsFor.get(twin) ?? []), ...g.kinds])
    return !twin
  })
  const fastest = routes.find((r) => r.kind === 'fastest') ?? null
  return groups.map((g, i) => {
    const main = g.kinds.filter((k) => MAIN_KINDS.includes(k))
    const shown = main.length ? main : g.kinds
    return {
      primary: shown[0],
      kinds: g.kinds,
      route: g.route,
      name: shown.map((k) => ROUTE_KIND_LABEL[k]).join(' · '),
      highlight:
        tradeOff(g, fastest, isNight) ??
        highlightFor(
          g,
          groups.map((x) => x.route),
          i,
        ),
      secondary: main.length === 0,
      standsFor: standsFor.get(g) ?? [],
    }
  })
}

/** Different paths that a walker wouldn't tell apart: within 90 s, 5 points of lighting, 3 open places and 5 points of bar area. */
function nearlySame(a: Route, b: Route): boolean {
  if (a.mode === 'cycling' || b.mode === 'cycling') return false
  return (
    Math.abs(a.duration_s - b.duration_s) < 90 &&
    Math.abs(a.lit_share - b.lit_share) < 0.05 &&
    Math.abs(a.open_businesses - b.open_businesses) < 3 &&
    Math.abs(a.bar_area_share - b.bar_area_share) < 0.05
  )
}

/** The option showing `kind`: its own row, or the row it was left out as a lookalike of. */
export function groupOf(groups: RouteGroup[], kind: RouteKind): RouteGroup | undefined {
  return groups.find((g) => g.kinds.includes(kind)) ?? groups.find((g) => g.standsFor.includes(kind))
}

/**
 * The trade-off against the fastest route in one line, benefit first: "Passes 14 more open places · +3 min".
 * Null for a fastest-only option, which keeps its own highlight.
 */
export function tradeOff(g: { kinds: RouteKind[]; route: Route }, fastest: Route | null, isNight: boolean): string | null {
  if (g.route.mode === 'cycling') return cyclingSummary(g.route, fastest?.mode === 'cycling' ? fastest : null, g.kinds)
  if (fastest?.mode === 'cycling') return null
  if (g.kinds.includes('fastest')) {
    return g.kinds.includes('comfort') ? 'Shortest, and the most comfortable for your settings' : null
  }
  if (!fastest) return null
  const r = g.route
  // Difference of the minutes shown on each row, so "32 min" and "35 min" read as +3, never +2.
  const extraMin = Math.round(r.duration_s / 60) - Math.round(fastest.duration_s / 60)
  const time = extraMin >= 1 ? `+${extraMin} min` : 'same time'

  const lit =
    r.lit_share >= fastest.lit_share + 0.05
      ? `${formatPercent(r.lit_share)} near streetlights vs ${formatPercent(fastest.lit_share)}`
      : null
  const moreOpen = r.open_businesses - fastest.open_businesses
  const open = moreOpen >= 2 ? `passes ${moreOpen} more open places` : null
  const bars = fastest.bar_area_share >= 0.05 && r.bar_area_share + 0.05 <= fastest.bar_area_share ? 'avoids bar areas' : null
  // Lighting only counts after dark, so lead with it then; by day, open places matter more.
  const gain = isNight ? (lit ?? open ?? bars) : (open ?? bars ?? lit)
  if (gain) return `${capitalize(gain)} · ${time}`
  // Nothing single stands out: fall back to the overall score, the same as the backend's reason line.
  if (r.comfort_score > fastest.comfort_score) return `Comfort score ${r.comfort_score} vs ${fastest.comfort_score} · ${time}`
  // A different path that scores no better (common by day, or where no lights are mapped): say so plainly.
  return `About as comfortable as the fastest · ${time}`
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** One plain-language highlight: what this option is uniquely best at. */
function highlightFor(g: { kinds: RouteKind[]; route: Route }, all: Route[], index: number): string {
  const r = g.route
  const others = all.filter((_, i) => i !== index).filter((route) => route.mode !== 'cycling')
  if (r.mode === 'cycling') return `${formatPercent(r.cycling.infrastructure_share)} cycling infrastructure`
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
