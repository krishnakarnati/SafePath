import { useSyncExternalStore } from 'react'

export type AppRoute = 'planner' | 'study'

function current(): AppRoute {
  const { hash } = window.location
  // A route in the hash wins, so the menu's "#/" leads back to the planner from /study too.
  if (hash.startsWith('#/study')) return 'study'
  if (hash.startsWith('#/')) return 'planner'
  const path = window.location.pathname.replace(/\/+$/, '')
  return path.endsWith('/study') ? 'study' : 'planner'
}

/** Minimal routing: `#/study`, or `/study` without a route in the hash, opens user-study mode; everything else is the planner. */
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
