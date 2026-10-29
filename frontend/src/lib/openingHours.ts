/** Minimal shape of Places API (New) opening-hours periods (structurally typed for testing). */
interface Point {
  day: number
  hour: number
  minute: number
}
interface Period {
  open: Point
  close: Point | null
}

const WEEK = 7 * 1440
const minuteOfWeek = (p: Point) => p.day * 1440 + p.hour * 60 + p.minute

/**
 * Whether a place is open at `at`, from its regular opening periods and UTC offset.
 * (Place.isOpen() is beta-only, so we compute it.) Returns null when hours are unknown.
 */
export function isOpenAt(
  periods: Period[] | undefined | null,
  utcOffsetMinutes: number | null | undefined,
  at = new Date(),
): boolean | null {
  if (!periods?.length || utcOffsetMinutes == null) return null
  // A single period that opens Sunday 00:00 with no close means "always open".
  if (periods.some((p) => p.close === null)) return true
  const local = new Date(at.getTime() + utcOffsetMinutes * 60000)
  const t = local.getUTCDay() * 1440 + local.getUTCHours() * 60 + local.getUTCMinutes()
  return periods.some((p) => {
    const o = minuteOfWeek(p.open)
    let c = minuteOfWeek(p.close as Point)
    if (c <= o) c += WEEK
    return (t >= o && t < c) || (t + WEEK >= o && t + WEEK < c)
  })
}
