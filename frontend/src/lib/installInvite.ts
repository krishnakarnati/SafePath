import { readStorage, writeStorage } from './storage'

const KEY = 'safepath.installInvite'
const DAY = 24 * 60 * 60 * 1000
/** After the first "Not now" (or Install), the invitation comes back once, this much later. */
export const INVITE_AGAIN_AFTER = 14 * DAY

/** Whether this device has had routes, and how often and when it last saw the invitation to install SafePath. */
export interface InviteRecord {
  planned: boolean
  shown: number
  last: number
}

const NONE: InviteRecord = { planned: false, shown: 0, last: 0 }

export function storedInvite(): InviteRecord {
  try {
    const r = JSON.parse(readStorage(KEY) ?? 'null')
    if (!r || typeof r !== 'object') return NONE
    return {
      planned: r.planned === true,
      shown: Number.isInteger(r.shown) && r.shown > 0 ? r.shown : 0,
      last: Number.isFinite(r.last) ? r.last : 0,
    }
  } catch {
    return NONE
  }
}

function store(record: InviteRecord): InviteRecord {
  writeStorage(KEY, JSON.stringify(record))
  return record
}

/** Routes have shown on this device, so the invitation can follow, on later visits too (nothing before the first route, #29). */
export function notePlanned(): void {
  const record = storedInvite()
  if (!record.planned) store({ ...record, planned: true })
}

/** The invitation was closed, or its Install used: it comes back once, two weeks on, and then no more. */
export function noteInvited(record: InviteRecord, now: number): InviteRecord {
  return store({ ...record, shown: record.shown + 1, last: now })
}

export function inviteDue(record: InviteRecord, now: number): boolean {
  if (!record.planned) return false
  return record.shown === 0 || (record.shown === 1 && now - record.last >= INVITE_AGAIN_AFTER)
}
