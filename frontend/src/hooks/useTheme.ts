import { useCallback, useEffect, useState } from 'react'
import type { MapType } from '../lib/mapType'
import { readStorage, writeStorage } from '../lib/storage'
import { useMediaQuery } from './useMediaQuery'

export type ThemePreference = 'system' | 'light' | 'dark'
const KEY = 'safepath.theme'
/** Browser bar and status bar colour per theme (the theme-color tags in index.html). */
const BAR_COLOR = { light: '#ffffff', dark: '#202124' } as const
/**
 * Over the planner's Google map, the bars and the page behind the map take the map's own colour, so the status bar
 * blends into it, as does the page while the map loads: the land of Google's default map style in each theme, and
 * dark for satellite imagery whatever the theme.
 */
const MAP_COLOR = {
  roadmap: { light: '#d3f8e2', dark: '#133949' },
  satellite: { light: '#17181b', dark: '#17181b' },
} as const

/**
 * Both theme-color tags (one per system scheme) take one colour, and over the map so does the page: iPhone and iPad
 * colour the status bar from the page. It reads <html>, so the theme's effect and the planner's leave the right
 * colours in either order.
 */
function paintBars() {
  const html = document.documentElement
  const theme = html.classList.contains('dark') ? 'dark' : 'light'
  const map = html.dataset.map as MapType | undefined
  const color = map ? MAP_COLOR[map][theme] : BAR_COLOR[theme]
  if (map) html.style.setProperty('--bg', color)
  else html.style.removeProperty('--bg')
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = color
}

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
    // Light or Dark chosen against the system setting also colours the browser bar and the installed app's status bar.
    paintBars()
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

/** While the planner shows the Google map (null when it can't), the page behind it and the bars take its colour. */
export function useMapBars(map: MapType | null): void {
  useEffect(() => {
    if (!map) return
    const html = document.documentElement
    html.dataset.map = map
    paintBars()
    return () => {
      delete html.dataset.map
      paintBars()
    }
  }, [map])
}
