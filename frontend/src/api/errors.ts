import type { RouteErrorCode, RoutePoint } from './types'

/** HTTP error from the SafePath API (`status` 0 = network failure). A route 422 may say which case it is and which
 * place it's about (docs/API.md, Route errors). */
export class ApiError extends Error {
  readonly status: number
  readonly code?: RouteErrorCode
  readonly point?: RoutePoint
  readonly stop?: number

  constructor(status: number, message: string, extra: { code?: RouteErrorCode; point?: RoutePoint; stop?: number } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = extra.code
    this.point = extra.point
    this.stop = extra.stop
  }
}
