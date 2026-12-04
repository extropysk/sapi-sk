import type { RateLimitState } from '../types.js'

export type Query = Record<string, string | number | undefined>

/** Append `query` to `url`, skipping `undefined` values. */
export function withQuery(url: string, query?: Query): string {
  if (!query) return url
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.set(k, String(v))
  const s = qs.toString()
  return s ? `${url}?${s}` : url
}

/** Parse `X-RateLimit-*` headers; `null` when absent or malformed. */
export function parseRateLimit(headers: Headers): RateLimitState | null {
  const limit = Number(headers.get('x-ratelimit-limit'))
  const remaining = Number(headers.get('x-ratelimit-remaining'))
  const reset = Number(headers.get('x-ratelimit-reset'))
  if (!headers.has('x-ratelimit-limit') || ![limit, remaining, reset].every(Number.isFinite)) {
    return null
  }
  return { limit, remaining, resetAt: new Date(reset * 1000) }
}

/** Wait `ms`, rejecting early with the signal's reason if it aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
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

/** Per-attempt timeout, combined with the caller's signal when given. */
export function attemptSignal(timeoutMs: number, user?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return user ? AbortSignal.any([user, timeout]) : timeout
}

/**
 * Wait for `promise`, rejecting early with the signal's reason if it aborts.
 * The promise itself keeps running: other callers may still be waiting for it.
 */
export function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** `Retry-After` in seconds (delta-seconds or HTTP date); `undefined` when absent or malformed. */
export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds
  const date = Date.parse(header)
  if (Number.isNaN(date)) return undefined
  return Math.max(0, Math.ceil((date - Date.now()) / 1000))
}

/** Response body as JSON, as text when not JSON, `undefined` when empty. */
export async function readBody(res: Response): Promise<unknown> {
  const text = await res.text()
  if (text === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
