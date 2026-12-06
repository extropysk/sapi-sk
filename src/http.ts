import type { ResolvedConfig } from './config.js'
import { SapiError, errorFromResponse, networkError } from './errors.js'
import type { RateLimitState } from './types.js'
import type { Query } from './utils/http.js'
import { attemptSignal, parseRateLimit, readBody, sleep, withQuery } from './utils/http.js'

/** Per-call options of every API method. */
export interface CallOptions {
  signal?: AbortSignal | undefined
}

/** What the transport needs from the client config. */
export type TransportOptions = Pick<ResolvedConfig, 'fetch' | 'retry' | 'timeoutMs'>

/**
 * Supplies the Bearer token. `rejectedToken` is set after a 401: the server
 * refused that token, so return a different one.
 */
export type GetToken = (
  options: CallOptions & { rejectedToken?: string | undefined },
) => Promise<string>

export interface RequestSpec extends CallOptions {
  method: 'GET' | 'POST'
  /** Path relative to the client's root URL, e.g. `/document/send`. */
  path: string
  query?: Query
  /** JSON body. Serialized once, before any await, so later mutation by the caller is harmless. */
  body?: unknown
  headers?: Record<string, string>
  /**
   * Send `Authorization: Bearer` (default `true`). The token endpoints
   * (`/auth/token`, `/auth/renew`, `/auth/revoke`) pass `false`.
   */
  bearer?: boolean
}

/**
 * HTTP transport bound to the client's `baseUrl`. APIs compose it and only
 * pass relative paths.
 *
 * Requests carry `Authorization: Bearer` from `getToken` and a 401 is retried
 * once with a fresh token, unless the request sets `bearer: false`.
 */
export class HttpClient {
  lastRateLimit: RateLimitState | null = null

  constructor(
    private readonly config: TransportOptions,
    /** Absolute root that request paths are appended to. */
    readonly rootUrl: string,
    private readonly getToken: GetToken,
  ) {}

  private backoff(attempt: number, error: SapiError): number {
    if (error.retryAfter !== undefined) return error.retryAfter * 1000
    const { baseDelayMs, maxDelayMs } = this.config.retry
    return Math.min(baseDelayMs * 2 ** attempt + Math.random() * baseDelayMs, maxDelayMs)
  }

  async request<T>(spec: RequestSpec): Promise<T> {
    const url = withQuery(`${this.rootUrl}${spec.path}`, spec.query)
    const body = spec.body === undefined ? undefined : JSON.stringify(spec.body)
    const { maxRetries, maxDelayMs } = this.config.retry
    let attempt = 0
    let rejectedToken: string | undefined

    for (;;) {
      const headers: Record<string, string> = { Accept: 'application/json', ...spec.headers }
      if (body !== undefined) headers['Content-Type'] = 'application/json'

      let token: string | undefined
      if (spec.bearer !== false) {
        token = await this.getToken({ signal: spec.signal, rejectedToken })
        headers.Authorization = `Bearer ${token}`
      }

      let error: SapiError
      try {
        const res = await this.config.fetch(url, {
          method: spec.method,
          headers,
          ...(body === undefined ? {} : { body }),
          signal: attemptSignal(this.config.timeoutMs, spec.signal),
        })

        const rateLimit = parseRateLimit(res.headers)
        if (rateLimit) this.lastRateLimit = rateLimit

        const parsed = await readBody(res)
        if (res.ok) return parsed as T

        error = errorFromResponse(res.status, parsed, res.headers)

        // Expired or revoked token: get a fresh one and repeat once.
        if (token && res.status === 401 && rejectedToken === undefined) {
          rejectedToken = token
          continue
        }
      } catch (cause) {
        if (spec.signal?.aborted) throw cause
        error = cause instanceof SapiError ? cause : networkError(cause)
      }

      // A retryable AUTH error (e.g. 423 lockout) is only waited out when the
      // server says how long; blind retries would just extend the lockout.
      const blindAuthRetry = error.category === 'AUTH' && error.retryAfter === undefined
      const delay = this.backoff(attempt, error)
      if (!error.retryable || blindAuthRetry || attempt >= maxRetries || delay > maxDelayMs) {
        throw error
      }
      await sleep(delay, spec.signal)
      attempt++
    }
  }
}
