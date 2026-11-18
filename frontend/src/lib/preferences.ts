import type { FactorKey, Weights } from '../api/types'
import { readStorage, writeStorage } from './storage'

const KEY = 'safepath.weights'
const FACTOR_KEYS: readonly FactorKey[] = ['lighting', 'businesses', 'police', 'bars']

/**
 * Comfort weights from storage or an account row. Anything that is not a full set of 0–3 steps
 * (an older format, a hand-edited value) is ignored, so the app falls back to the defaults.
 */
export function parseWeights(value: unknown): Weights | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const out = {} as Weights
  for (const key of FACTOR_KEYS) {
    const v = raw[key]
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 3) return null
    out[key] = v
  }
  return out
}

/** Preferences chosen on this device (null = the defaults). */
export function storedWeights(): Weights | null {
  try {
    return parseWeights(JSON.parse(readStorage(KEY) ?? 'null'))
  } catch {
    return null
  }
}

export function storeWeights(weights: Weights | null): void {
  writeStorage(KEY, JSON.stringify(weights))
}

export const sameWeights = (a: Weights | null, b: Weights | null): boolean =>
  a === b || (a !== null && b !== null && FACTOR_KEYS.every((k) => a[k] === b[k]))
