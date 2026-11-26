import { useEffect, useEffectEvent, useLayoutEffect, useRef, type ReactNode } from 'react'
import type { Route } from '../../api/types'
import type { RouteGroup } from '../../lib/routeGroups'
import { formatDistance, formatDuration, formatPercent } from '../../lib/time'
import { Icon, type IconName } from '../ui/Icon'
import { CyclingNotices } from './CyclingNotices'

interface RouteCardsProps {
  groups: RouteGroup[]
  selected: RouteGroup
  onSelect: (g: RouteGroup) => void
  onDetails: () => void
  updating: boolean
  /** Shown on the selected card (e.g. recent reports, with "Reroute around it"). */
  selectedExtra?: ReactNode
}

/** Three numbers to compare routes by, from the route's Details: two lines of chips on a phone. */
function facts(route: Route): { icon: IconName; text: string; tone: string }[] {
  const comfort = { icon: 'shield' as const, text: `Comfort ${Math.round(route.comfort_score)}`, tone: 'text-muted' }
  if (route.mode === 'cycling') {
    const lit = route.cycling.time_aware?.streetlight_proximity_share
    return [
      { icon: 'route', text: `${formatPercent(route.cycling.infrastructure_share)} bike lanes & paths`, tone: 'text-accent' },
      ...(lit === undefined ? [] : [{ icon: 'bulb' as const, text: `${formatPercent(lit)} near lights`, tone: 'text-warn' }]),
      comfort,
    ]
  }
  return [
    { icon: 'bulb', text: `${formatPercent(route.lit_share)} near lights`, tone: 'text-warn' },
    { icon: 'store', text: `${route.open_businesses} open`, tone: 'text-accent' },
    comfort,
  ]
}

/**
 * Phone: one card per route along the bottom of the map. Swiping to a card, or tapping it, selects its route. Most
 * comfortable, selected to start with, is the first card, with Fastest showing past its edge; Balanced, when it's a path
 * of its own, is the last card (the list's "More options").
 */
export function RouteCards({ groups, selected, onSelect, onDetails, updating, selectedExtra }: RouteCardsProps) {
  const main = groups.filter((g) => !g.secondary)
  const ordered = [
    ...main.filter((g) => g.kinds.includes('comfort')),
    ...main.filter((g) => !g.kinds.includes('comfort')),
    ...groups.filter((g) => g.secondary),
  ]
  const index = Math.max(
    0,
    ordered.findIndex((g) => g.primary === selected.primary),
  )
  const scroller = useRef<HTMLDivElement>(null)
  // The selection came from a swipe, which has already put its card in place.
  const swiped = useRef(false)
  // The cards have been put in place once: they open on the selected one at once, and slide to later ones.
  const placed = useRef(false)

  const settle = useEffectEvent((i: number) => {
    const g = ordered[i]
    if (!g || g.primary === selected.primary) return
    swiped.current = true
    onSelect(g)
  })

  // Once a swipe comes to rest, the card in place is the selected route.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let timer = 0
    const onScroll = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const cards = [...el.children] as HTMLElement[]
        const distance = (card: HTMLElement) => Math.abs(restingLeft(el, card) - el.scrollLeft)
        let nearest = 0
        cards.forEach((card, i) => {
          if (distance(card) < distance(cards[nearest])) nearest = i
        })
        settle(nearest)
      }, 100)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      window.clearTimeout(timer)
    }
  }, [])

  // A route selected some other way (a tap on its card or on the map, a new trip) brings its card into view.
  useLayoutEffect(() => {
    if (swiped.current) {
      swiped.current = false
      return
    }
    const el = scroller.current
    const card = el?.children[index] as HTMLElement | undefined
    if (!el || !card || typeof el.scrollTo !== 'function') return
    const left = restingLeft(el, card)
    if (Math.abs(el.scrollLeft - left) > 1) el.scrollTo({ left, behavior: placed.current ? 'smooth' : 'instant' })
    placed.current = true
  }, [index])

  return (
    <div
      role="radiogroup"
      aria-label="Route options"
      aria-busy={updating}
      className={`transition-opacity duration-150 ${updating ? 'opacity-60' : ''}`}
    >
      <div
        ref={scroller}
        className="no-scrollbar pointer-events-auto relative flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pt-1 pb-2"
      >
        {ordered.map((g) => {
          const isSel = g.primary === selected.primary
          return (
            <div
              key={g.primary}
              // The next card shows past this one's edge, so there's something to swipe to.
              className={`flex w-[calc(100vw-4.5rem)] max-w-sm shrink-0 snap-start flex-col rounded-2xl bg-surface text-fg shadow-float ring-2 transition-shadow duration-150 ${
                isSel ? 'ring-accent' : 'ring-transparent'
              }`}
            >
              <button
                type="button"
                role="radio"
                aria-checked={isSel}
                aria-label={`${g.name}, ${formatDuration(g.route.duration_s)}, ${formatDistance(g.route.distance_m)}. ${g.highlight}`}
                onClick={() => onSelect(g)}
                className="flex-1 rounded-t-2xl px-4 pt-3 text-left focus-visible:-outline-offset-2"
              >
                <span className={`block text-[14px] font-semibold ${isSel ? 'text-accent-strong' : 'text-fg'}`}>{g.name}</span>
                <span className="flex items-baseline justify-between gap-3">
                  <span className="text-[28px] leading-tight font-bold tabular-nums">{formatDuration(g.route.duration_s)}</span>
                  <span className="text-[15px] text-muted tabular-nums">{formatDistance(g.route.distance_m)}</span>
                </span>
                <span className="mt-2 flex flex-wrap gap-1.5">
                  {facts(g.route).map((f) => (
                    <span
                      key={f.text}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-surface-2 px-2.5 py-1 text-[13px] text-fg"
                    >
                      <Icon name={f.icon} size={15} className={f.tone} />
                      {f.text}
                    </span>
                  ))}
                </span>
                {isSel && g.route.mode === 'cycling' && <CyclingNotices route={g.route} />}
              </button>
              {isSel && selectedExtra && <div className="px-4 pt-2">{selectedExtra}</div>}
              <button
                type="button"
                className="mx-1 mb-1 flex min-h-11 items-center justify-between rounded-xl px-3 text-[15px] font-medium text-fg transition-colors duration-150 hover:bg-surface-2"
                aria-label={`Details: ${g.name}`}
                onClick={() => {
                  if (!isSel) onSelect(g)
                  onDetails()
                }}
              >
                Details
                <Icon name="chevronRight" size={18} className="text-muted" />
              </button>
            </div>
          )
        })}
      </div>
      {ordered.length > 1 && (
        <div className="flex justify-center gap-1.5" aria-hidden="true">
          {ordered.map((g, i) => (
            <span
              key={g.primary}
              className={`h-1.5 rounded-full transition-all duration-200 ${i === index ? 'w-4 bg-accent' : 'w-1.5 bg-muted/45'}`}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/** Where `card` comes to rest in the list: at the list's padding, or as far along as the list scrolls. */
function restingLeft(list: HTMLElement, card: HTMLElement): number {
  const first = list.firstElementChild as HTMLElement | null
  return Math.min(card.offsetLeft - (first?.offsetLeft ?? 0), list.scrollWidth - list.clientWidth)
}
