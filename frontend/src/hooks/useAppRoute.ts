import { useSyncExternalStore } from 'react'

export type AppRoute = 'planner' | 'study'

function current(): AppRoute {
  const path = window.location.pathname.replace(/\/+$/, '')
  if (path.endsWith('/study') || window.location.hash.startsWith('#/study')) return 'study'
  return 'planner'
}

/** Minimal routing: `/study` or `#/study` opens user-study mode; everything else is the planner. */
export function useAppRoute(): AppRoute {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener('hashchange', onChange)
      window.addEventListener('popstate', onChange)
      return () => {
        window.removeEventListener('hashchange', onChange)
        window.removeEventListener('popstate', onChange)
      }
    },
    current,
    () => 'planner',
  )
}
