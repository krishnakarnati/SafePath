import { toTorontoIso, torontoInputValues, torontoWallTimeToDate } from './time'

export type Departure = { mode: 'now' } | { mode: 'at'; date: string; time: string }

/** ISO-with-offset for the API, or null for "leave now". */
export function departureIso(dep: Departure): string | null {
  if (dep.mode === 'now') return null
  const d = torontoWallTimeToDate(dep.date, dep.time)
  return d ? toTorontoIso(d) : null
}

/** A sensible default when switching to "choose a time": the next half hour. */
export function defaultDepartureAt(): Departure {
  const now = new Date()
  const next = new Date(Math.ceil(now.getTime() / (30 * 60000)) * 30 * 60000)
  const { date, time } = torontoInputValues(next)
  return { mode: 'at', date, time }
}
