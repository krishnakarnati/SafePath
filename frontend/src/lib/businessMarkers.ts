/** Open-business marker look and rules, shared by the map layers, legend and lists. */
import type { Business } from '../api/types'

export const OPEN_BUSINESS_CSS = '#be1893'

/** Open places turn from dots into storefront badges from this zoom level; the density glow stops here. */
export const BUSINESS_BADGE_ZOOM = 16
/** Closed places are hidden when zoomed out further than this, so open ones stand out. */
export const BUSINESS_CLOSED_ZOOM = 15

/** Badge diameter on screen, and the gap kept between badge centres. */
export const BUSINESS_BADGE_PX = 24
const BADGE_GAP_PX = 30

const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

export const OPEN_BADGE_URL = svgUrl(
  `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 32 32"><circle cx="16" cy="17" r="14" fill="#000" fill-opacity=".28"/><circle cx="16" cy="16" r="13" fill="${OPEN_BUSINESS_CSS}" stroke="#fff" stroke-width="2"/><g transform="translate(8 8) scale(.667)" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9l1.5-5h13L20 9M4 9v11h16V9M4 9h16M9 20v-6h6v6"/></g></svg>`,
)

/**
 * Crowded streets would otherwise become a blob of overlapping badges: a place gets a badge unless
 * one already sits within the gap on screen. The rest stay small dots, so every place is still tappable.
 */
export function splitBadges(open: Business[], zoom: number, gapPx = BADGE_GAP_PX): { badges: Business[]; dots: Business[] } {
  const pxPerDegree = (256 * 2 ** zoom) / 360
  const taken = new Map<string, [number, number][]>()
  const badges: Business[] = []
  const dots: Business[] = []
  for (const b of open) {
    const x = b.lng * pxPerDegree
    const y = (b.lat * pxPerDegree) / Math.cos((b.lat * Math.PI) / 180)
    const cx = Math.floor(x / gapPx)
    const cy = Math.floor(y / gapPx)
    let clear = true
    for (let i = cx - 1; i <= cx + 1 && clear; i++) {
      for (let j = cy - 1; j <= cy + 1 && clear; j++) {
        clear = !taken.get(`${i}:${j}`)?.some(([px, py]) => Math.hypot(px - x, py - y) < gapPx)
      }
    }
    if (!clear) {
      dots.push(b)
      continue
    }
    badges.push(b)
    const key = `${cx}:${cy}`
    taken.set(key, [...(taken.get(key) ?? []), [x, y]])
  }
  return { badges, dots }
}
