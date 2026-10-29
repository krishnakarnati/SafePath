/** Time helpers. The backend interprets all times in America/Toronto, so the UI does too. */

export const TIME_ZONE = 'America/Toronto'

const pad = (n: number): string => String(n).padStart(2, '0')

interface WallParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

const partsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function wallParts(date: Date): WallParts {
  const out: WallParts = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 }
  for (const p of partsFormatter.formatToParts(date)) {
    if (p.type in out) out[p.type as keyof WallParts] = Number(p.value)
  }
  return out
}

/** Offset of America/Toronto from UTC at `date`, in minutes (e.g. -240 for EDT). */
export function torontoOffsetMinutes(date: Date): number {
  const p = wallParts(date)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000)
}

/** ISO 8601 in Toronto wall time with offset, e.g. "2026-10-28T23:00:00-04:00". */
export function toTorontoIso(date: Date): string {
  const p = wallParts(date)
  const off = torontoOffsetMinutes(date)
  const sign = off <= 0 ? '-' : '+'
  const abs = Math.abs(off)
  const offStr = off === 0 ? '+00:00' : `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${offStr}`
}

/** Convert a Toronto wall-clock date ("YYYY-MM-DD") and time ("HH:MM") to an instant. */
export function torontoWallTimeToDate(dateStr: string, timeStr: string): Date | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  const tm = /^(\d{2}):(\d{2})/.exec(timeStr)
  if (!dm || !tm) return null
  const [y, mo, d] = [Number(dm[1]), Number(dm[2]), Number(dm[3])]
  const [h, mi] = [Number(tm[1]), Number(tm[2])]
  const guess = Date.UTC(y, mo - 1, d, h, mi)
  // Two passes handle the DST boundary correctly in all but the skipped hour.
  let ts = guess - torontoOffsetMinutes(new Date(guess)) * 60000
  ts = guess - torontoOffsetMinutes(new Date(ts)) * 60000
  return new Date(ts)
}

/** Toronto wall-clock parts of an instant, formatted for <input type="date"> / <input type="time">. */
export function torontoInputValues(date: Date): { date: string; time: string } {
  const p = wallParts(date)
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` }
}

const clockFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  hour: 'numeric',
  minute: '2-digit',
})

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  weekday: 'short',
  month: 'short',
  day: 'numeric',
})

/** "11:00 p.m." in Toronto time. */
export function formatClock(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  return Number.isNaN(d.getTime()) ? '' : clockFormatter.format(d)
}

const shortWeekdayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, weekday: 'short' })
const monthDayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, month: 'short', day: 'numeric' })

/** "Sat" in Toronto time. */
export function formatWeekday(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  return Number.isNaN(d.getTime()) ? '' : shortWeekdayFormatter.format(d)
}

/** "Oct 31" in Toronto time. */
export function formatMonthDay(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  return Number.isNaN(d.getTime()) ? '' : monthDayFormatter.format(d)
}

/** "Wed, Oct 28" in Toronto time. */
export function formatDay(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  return Number.isNaN(d.getTime()) ? '' : dayFormatter.format(d)
}

export function formatDuration(seconds: number): string {
  const mins = Math.max(1, Math.round(seconds / 60))
  if (mins < 60) return `${mins} min`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters / 10) * 10} m`
  return `${(meters / 1000).toFixed(meters < 10000 ? 1 : 0)} km`
}

export function formatPercent(share: number): string {
  return `${Math.round(Math.max(0, Math.min(1, share)) * 100)}%`
}

const weekdayFormatter = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, weekday: 'short' })
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** Toronto weekday (0 = Monday) and minutes since local midnight. */
export function torontoWeekdayMinutes(date: Date): { weekday: number; minutes: number } {
  const p = wallParts(date)
  return { weekday: Math.max(0, WEEKDAYS.indexOf(weekdayFormatter.format(date))), minutes: p.hour * 60 + p.minute }
}
