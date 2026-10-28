import { readStorage, writeStorage } from './storage'

const KEY = 'safepath.session_id'

function uuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Fallback for non-secure contexts (e.g. testing on a phone over plain http on the LAN).
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

let memo: string | null = null

/** Anonymous per-device session id (uuid). Falls back to an in-memory id if storage is blocked. */
export function getSessionId(): string {
  if (memo) return memo
  const stored = readStorage(KEY)
  if (stored) {
    memo = stored
    return stored
  }
  const id = uuid()
  writeStorage(KEY, id)
  memo = id
  return id
}

export { uuid }
