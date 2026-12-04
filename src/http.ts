import type { ResolvedConfig } from './config.js'
import { SapiError, errorFromResponse, networkError } from './errors.js'
import type { RateLimitState } from './types.js'
import type { Query } from './utils/http.js'
import { attemptSignal, parseRateLimit, readBody, sleep, withQuery } from './utils/http.js'

export interface TokenSource {
  getAccessToken(options?: { signal?: AbortSignal | undefined }): Promise<string>
  /** Drop a token the server refused, so the next call fetches a new one. */
  invalidate(token: string): Promise<void>
}

export interface RequestSpec {
  method: 'GET' | 'POST'
  /** Path relative to the base URL, e.g. `/document/send`. */
  path: string
  /** Which root `path` is relative to: `api` (`baseUrl`, default) or `auth` (`authUrl`). */
  base?: 'api' | 'auth'
  query?: Query
  /** JSON body. Serialized once, before any await, so later mutation by the caller is harmless. */
  body?: unknown
  headers?: Record<string, string>
  /** Send `Authorization: Bearer`. Default `true`. */
  auth?: boolean
  signal?: AbortSignal | undefined
}

export class HttpClient {
  lastRateLimit: RateLimitState | null = null
  private tokens: TokenSource | undefined

  constructor(private readonly config: ResolvedConfig) {}

  setTokenSource(tokens: TokenSource): void {
    this.tokens = tokens
  }

  private backoff(attempt: number, error: SapiError): number {
    if (error.retryAfter !== undefined) return error.retryAfter * 1000
    const { baseDelayMs, maxDelayMs } = this.config.retry
    return Math.min(baseDelayMs * 2 ** attempt + Math.random() * baseDelayMs, maxDelayMs)
  }

  async request<T>(spec: RequestSpec): Promise<T> {
    const root = spec.base === 'auth' ? this.config.authUrl : this.config.baseUrl
    const url = withQuery(`${root}${spec.path}`, spec.query)
    const body = spec.body === undefined ? undefined : JSON.stringify(spec.body)
    const useAuth = spec.auth !== false
    const { maxRetries, maxDelayMs } = this.config.retry
    let attempt = 0
    let reauthenticated = false

    for (;;) {
      const headers: Record<string, string> = { Accept: 'application/json', ...spec.headers }
      if (body !== undefined) headers['Content-Type'] = 'application/json'

      let token: string | undefined
      if (useAuth) {
        if (!this.tokens) throw new Error('SapiClient: no token source configured')
        token = await this.tokens.getAccessToken({ signal: spec.signal })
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
        if (useAuth && res.status === 401 && !reauthenticated && token) {
          reauthenticated = true
          await this.tokens?.invalidate(token)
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
