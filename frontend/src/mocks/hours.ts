/**
 * Minimal OSM `opening_hours` evaluator for mock data only (the real backend does this).
 * Supports "24/7" and rules like "Mo-Fr 07:00-23:00; Sa,Su 09:00-03:00".
 */
const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] as const

interface Rule {
  days: Set<number>
  open: number
  close: number
}

function parseDays(spec: string): Set<number> {
  const out = new Set<number>()
  for (const part of spec.split(',')) {
    const [a, b] = part.trim().split('-')
    const ia = DAYS.indexOf(a as (typeof DAYS)[number])
    const ib = b ? DAYS.indexOf(b as (typeof DAYS)[number]) : ia
    if (ia < 0 || ib < 0) continue
    for (let i = ia; ; i = (i + 1) % 7) {
      out.add(i)
      if (i === ib) break
    }
  }
  return out
}

const toMin = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

function parse(hours: string): Rule[] | 'always' | null {
  if (hours.trim() === '24/7') return 'always'
  const rules: Rule[] = []
  for (const raw of hours.split(';')) {
    const m = /^\s*([A-Za-z,-]+)\s+(\d{2}:\d{2})-(\d{2}:\d{2})\s*$/.exec(raw)
    if (!m) return null
    rules.push({ days: parseDays(m[1]), open: toMin(m[2]), close: toMin(m[3]) })
  }
  return rules
}

/** `weekday` is 0 = Monday … 6 = Sunday; `minutes` since local midnight. */
export function evaluateHours(
  hours: string | null,
  weekday: number,
  minutes: number,
): { open: boolean | null; closes_at: string | null } {
  if (!hours) return { open: null, closes_at: null }
  const rules = parse(hours)
  if (rules === null) return { open: null, closes_at: null }
  if (rules === 'always') return { open: true, closes_at: null }
  const fmt = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
  for (const r of rules) {
    const overnight = r.close <= r.open
    if (r.days.has(weekday)) {
      if (!overnight && minutes >= r.open && minutes < r.close) return { open: true, closes_at: fmt(r.close) }
      if (overnight && minutes >= r.open) return { open: true, closes_at: fmt(r.close) }
    }
    // Spill-over from the previous day's overnight hours.
    if (overnight && r.days.has((weekday + 6) % 7) && minutes < r.close) {
      return { open: true, closes_at: fmt(r.close) }
    }
  }
  return { open: false, closes_at: null }
}
