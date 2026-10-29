import { useCallback, useEffect, useState } from 'react'
import { readStorage, writeStorage } from '../lib/storage'
import { useMediaQuery } from './useMediaQuery'

export type ThemePreference = 'system' | 'light' | 'dark'
const KEY = 'safepath.theme'

function initial(): ThemePreference {
  const v = readStorage(KEY)
  return v === 'light' || v === 'dark' ? v : 'system'
}

/** Light/dark theme following the system by default; the choice is a per-device convenience. */
export interface ThemeState {
  preference: ThemePreference
  resolved: 'light' | 'dark'
  cycle: () => void
  set: (p: ThemePreference) => void
}

export function useTheme(): ThemeState {
  const [preference, setPreference] = useState<ThemePreference>(initial)
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)')
  const resolved = preference === 'system' ? (systemDark ? 'dark' : 'light') : preference

  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolved === 'dark')
    document.documentElement.style.colorScheme = resolved
  }, [resolved])

  const cycle = useCallback(() => {
    setPreference((p) => {
      const next: ThemePreference = p === 'system' ? 'light' : p === 'light' ? 'dark' : 'system'
      writeStorage(KEY, next)
      return next
    })
  }, [])

  const set = useCallback((p: ThemePreference) => {
    writeStorage(KEY, p)
    setPreference(p)
  }, [])

  return { preference, resolved, cycle, set }
}
