import type { ResolvedConfig } from './config.js'
import { SapiError, errorFromResponse, networkError } from './errors.js'
import type { RateLimitState } from './types.js'

export interface TokenSource {
  getAccessToken(signal?: AbortSignal): Promise<string>
  /** Drop a token the server refused, so the next call fetches a new one. */
  invalidate(token: string): Promise<void>
}

export interface RequestSpec {
  method: 'GET' | 'POST'
  /** Absolute URL. */
  url: string
  query?: Record<string, string | number | undefined>
  /** JSON body. Serialized once, before any await, so later mutation by the caller is harmless. */
  body?: unknown
  headers?: Record<string, string>
  /** Send `Authorization: Bearer`. Default `true`. */
  auth?: boolean
  signal?: AbortSignal | undefined
}

function withQuery(url: string, query: RequestSpec['query']): string {
  if (!query) return url
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.set(k, String(v))
  const s = qs.toString()
  return s ? `${url}?${s}` : url
}

function parseRateLimit(headers: Headers): RateLimitState | null {
  const limit = Number(headers.get('x-ratelimit-limit'))
  const remaining = Number(headers.get('x-ratelimit-remaining'))
  const reset = Number(headers.get('x-ratelimit-reset'))
  if (!headers.has('x-ratelimit-limit') || ![limit, remaining, reset].every(Number.isFinite)) {
    return null
  }
  return { limit, remaining, resetAt: new Date(reset * 1000) }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms)
    function done() {
      signal?.removeEventListener('abort', abort)
      resolve()
    }
    function abort() {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

function attemptSignal(timeoutMs: number, user?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  if (!user) return timeout
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([user, timeout]) : user
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text()
  if (text === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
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
    const url = withQuery(spec.url, spec.query)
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
        token = await this.tokens.getAccessToken(spec.signal)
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
