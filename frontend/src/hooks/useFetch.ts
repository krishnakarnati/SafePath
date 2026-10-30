import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isAbortError } from '../api/client'

export interface FetchState<T> {
  data: T | null
  /** Key that produced data; remains stable while another request is pending. */
  dataKey: string | null
  error: Error | null
  loading: boolean
  reload: () => void
}

interface Settled<T> {
  token: string | null
  data: T | null
  dataKey: string | null
  error: Error | null
}

/**
 * Runs `fetcher` whenever `key` changes (null = idle). Aborts the previous request, keeps the last
 * successful data while a new request is in flight (stale-while-revalidate), and ignores stale
 * responses. `loading`/`error` always describe the current key.
 */
export function useFetch<T>(key: string | null, fetcher: (signal: AbortSignal) => Promise<T>): FetchState<T> {
  const fetcherRef = useRef(fetcher)
  useLayoutEffect(() => {
    fetcherRef.current = fetcher
  })
  const [nonce, setNonce] = useState(0)
  const [settled, setSettled] = useState<Settled<T>>({ token: null, data: null, dataKey: null, error: null })
  const token = key === null ? null : `${nonce}\u0000${key}`

  useEffect(() => {
    if (token === null) return
    const ctrl = new AbortController()
    fetcherRef
      .current(ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) setSettled({ token, data, dataKey: key, error: null })
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || isAbortError(err)) return
        const error = err instanceof Error ? err : new Error(String(err))
        setSettled((prev) => ({ token, data: prev.data, dataKey: prev.dataKey, error }))
      })
    return () => ctrl.abort()
  }, [token, key])

  const reload = useCallback(() => setNonce((n) => n + 1), [])
  const current = token !== null && settled.token === token
  return {
    data: settled.data,
    dataKey: settled.dataKey,
    error: current ? settled.error : null,
    loading: token !== null && !current,
    reload,
  }
}
