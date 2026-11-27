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

/** A swiped card this near where it comes to rest (px), moving in no faster than this a frame, is the one chosen. */
const NEARLY_IN_PLACE = 16
const EASING_IN = 8

/** Three numbers to compare routes by, from the route's Details: one short line on a card. */
function facts(route: Route): { icon: IconName; text: string; title: string; tone: string }[] {
  const comfort = {
    icon: 'shield' as const,
    text: `Comfort ${Math.round(route.comfort_score)}`,
    title: 'Comfort score out of 100',
    tone: 'text-muted',
  }
  if (route.mode === 'cycling') {
    const lit = route.cycling.time_aware?.streetlight_proximity_share
    return [
      {
        icon: 'route',
        text: `${formatPercent(route.cycling.infrastructure_share)} bike lanes`,
        title: 'Share of the route on bike lanes and paths',
        tone: 'text-accent',
      },
      ...(lit === undefined
        ? []
        : [
            { icon: 'bulb' as const, text: formatPercent(lit), title: 'Share of the route near streetlights', tone: 'text-warn' },
          ]),
      comfort,
    ]
  }
  return [
    { icon: 'bulb', text: formatPercent(route.lit_share), title: 'Share of the route near streetlights', tone: 'text-warn' },
    { icon: 'store', text: `${route.open_businesses} open`, title: 'Businesses open along the way', tone: 'text-accent' },
    comfort,
  ]
}

/**
 * Phone: one card per route along the bottom of the map. Swiping to a card, or tapping it, selects its route. Most
 * comfortable, selected to start with, is the first card, with Fastest showing past its edge; Balanced, when it's a path
 * of its own, is the last card.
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

  // A swiped card is the selected route as soon as it's all but in place: a phone eases a swipe's last few pixels in
  // for up to a second, too slowly to see. Failing that (a drag held between two cards), once the scrolling stops.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    /** The card coming to rest nearest `left`, and how far it is from there. */
    const nearest = (left: number) => {
      let best = { i: 0, off: Infinity }
      for (const [i, card] of [...el.children].entries()) {
        const off = Math.abs(restingLeft(el, card as HTMLElement) - left)
        if (off < best.off) best = { i, off }
      }
      return best
    }
    let timer = 0
    let last = el.scrollLeft
    const onScroll = () => {
      const left = el.scrollLeft
      const { i, off } = nearest(left)
      const before = Math.abs(restingLeft(el, el.children[i] as HTMLElement) - last)
      // Easing in, a frame at a time: not passing on the way to another card, nor setting off from this one.
      if (off <= NEARLY_IN_PLACE && off < before && before - off <= EASING_IN) settle(i)
      last = left
      window.clearTimeout(timer)
      timer = window.setTimeout(() => settle(nearest(el.scrollLeft).i), 100)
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
              // The next card shows past this one's edge, so there's something to swipe to. Short, so the map keeps the
              // room: the name, the time with the distance beside it, then one line of numbers; Details at the top right.
              className={`relative flex w-[calc(100vw-4.5rem)] max-w-sm shrink-0 snap-start flex-col rounded-2xl bg-surface text-fg shadow-float ring-2 transition-shadow duration-150 ${
                isSel ? 'ring-accent' : 'ring-transparent'
              }`}
            >
              <button
                type="button"
                role="radio"
                aria-checked={isSel}
                aria-label={`${g.name}, ${formatDuration(g.route.duration_s)}, ${formatDistance(g.route.distance_m)}. ${g.highlight}`}
                onClick={() => onSelect(g)}
                className="flex-1 rounded-2xl px-4 py-3 text-left focus-visible:-outline-offset-2"
              >
                <span className={`block pr-20 text-[13px] font-semibold ${isSel ? 'text-accent-strong' : 'text-fg'}`}>
                  {g.name}
                </span>
                <span className="mt-1 flex items-baseline gap-2">
                  <span className="text-[26px] leading-none font-bold tabular-nums">{formatDuration(g.route.duration_s)}</span>
                  <span className="text-[14px] text-muted tabular-nums">{formatDistance(g.route.distance_m)}</span>
                </span>
                <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-muted">
                  {facts(g.route).map((f) => (
                    <span key={f.title} className="inline-flex items-center gap-1 whitespace-nowrap" title={f.title}>
                      <Icon name={f.icon} size={14} className={`shrink-0 ${f.tone}`} />
                      {f.text}
                    </span>
                  ))}
                </span>
                {isSel && g.route.mode === 'cycling' && <CyclingNotices route={g.route} />}
              </button>
              {isSel && selectedExtra && <div className="-mt-1 px-4 pb-2.5">{selectedExtra}</div>}
              <button
                type="button"
                className="absolute top-1.5 right-1.5 inline-flex min-h-9 items-center gap-0.5 rounded-full pr-1.5 pl-3 text-[13px] font-medium text-muted transition-colors duration-150 hover:bg-surface-2 hover:text-fg"
                aria-label={`Details: ${g.name}`}
                onClick={() => {
                  if (!isSel) onSelect(g)
                  onDetails()
                }}
              >
                Details
                <Icon name="chevronRight" size={16} />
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
