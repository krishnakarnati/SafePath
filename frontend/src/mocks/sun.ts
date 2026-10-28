/** Approximate sunrise/sunset (sunrise equation, ±2 min) — mock backend only. */
import { torontoInputValues } from '../lib/time'

const rad = (d: number) => (d * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI

export function sunTimes(date: Date, lat: number, lng: number): { sunrise: Date; sunset: Date } {
  const { date: ymd } = torontoInputValues(date)
  const [y, m, d] = ymd.split('-').map(Number)
  const jd = Date.UTC(y, m - 1, d, 12) / 86400000 + 2440587.5
  const n = Math.round(jd - 2451545.0 + 0.0008)
  const jStar = n - lng / 360
  const M = (357.5291 + 0.98560028 * jStar) % 360
  const C = 1.9148 * Math.sin(rad(M)) + 0.02 * Math.sin(rad(2 * M)) + 0.0003 * Math.sin(rad(3 * M))
  const lambda = (M + C + 180 + 102.9372) % 360
  const jTransit = 2451545.0 + jStar + 0.0053 * Math.sin(rad(M)) - 0.0069 * Math.sin(rad(2 * lambda))
  const sinDec = Math.sin(rad(lambda)) * Math.sin(rad(23.4397))
  const cosDec = Math.cos(Math.asin(sinDec))
  const cosW = (Math.sin(rad(-0.833)) - Math.sin(rad(lat)) * sinDec) / (Math.cos(rad(lat)) * cosDec)
  const w = deg(Math.acos(Math.max(-1, Math.min(1, cosW))))
  const toDate = (j: number) => new Date((j - 2440587.5) * 86400000)
  return { sunrise: toDate(jTransit - w / 360), sunset: toDate(jTransit + w / 360) }
}
