import type { TokenStore } from './utils/tokenStore.js'
import { MemoryTokenStore } from './utils/tokenStore.js'
import type { ParticipantId } from './types.js'

export interface RetryOptions {
  /** Retries after the first attempt. Default 3; `0` disables retries. */
  maxRetries: number
  /** Base for exponential backoff with jitter. Default 500 ms. */
  baseDelayMs: number
  /**
   * Upper bound for one wait. A `Retry-After` longer than this is not waited
   * out: the error is thrown instead. Default 30 s.
   */
  maxDelayMs: number
}

export interface SapiClientOptions {
  /**
   * Root of the provider's SAPI API, the URL that `/document/send` is appended
   * to. Examples: `https://api.efaktura.sk/sapi`, `https://epostak.sk/sapi/v1`.
   */
  baseUrl: string
  clientId: string
  clientSecret: string
  /**
   * Default `X-Peppol-Participant-Id` for document calls. Can be overridden
   * per participant with `client.participants.for(id)`.
   */
  participantId?: ParticipantId
  /** OAuth scope to request, e.g. `"document:send document:receive"`. */
  scope?: string
  /**
   * Root of the auth endpoints (`/token`, `/token/status`, `/renew`,
   * `/revoke`). Default `${baseUrl}/auth`. Only for providers that issue
   * tokens elsewhere.
   */
  authUrl?: string
  /** Custom fetch (tests, proxies, instrumentation). Default `globalThis.fetch`. */
  fetch?: typeof fetch
  /** Retry policy, or `false` to disable retries. */
  retry?: Partial<RetryOptions> | false
  /** Per-attempt timeout. Default 30 000 ms. */
  timeoutMs?: number
  /** Where tokens are cached. Default: in memory, per client instance. */
  tokenStore?: TokenStore
}

export interface ResolvedConfig {
  baseUrl: string
  authUrl: string
  clientId: string
  clientSecret: string
  scope: string | undefined
  participantId: ParticipantId | undefined
  fetch: typeof fetch
  retry: RetryOptions
  timeoutMs: number
  tokenStore: TokenStore
}

const DEFAULT_RETRY: RetryOptions = { maxRetries: 3, baseDelayMs: 500, maxDelayMs: 30_000 }

function normalizeUrl(name: string, value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new TypeError(`SapiClient: ${name} must be an absolute URL, got "${value}"`)
  }
  if (url.search || url.hash) {
    throw new TypeError(`SapiClient: ${name} must not contain a query or fragment`)
  }
  return url.toString().replace(/\/+$/, '')
}

function required(name: string, value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`SapiClient: ${name} is required`)
  }
  return value
}

export function resolveConfig(options: SapiClientOptions): ResolvedConfig {
  const baseUrl = normalizeUrl('baseUrl', required('baseUrl', options.baseUrl))
  const fetchImpl = options.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('SapiClient: no fetch implementation available, pass options.fetch')
  }
  return {
    baseUrl,
    authUrl: options.authUrl ? normalizeUrl('authUrl', options.authUrl) : `${baseUrl}/auth`,
    clientId: required('clientId', options.clientId),
    clientSecret: required('clientSecret', options.clientSecret),
    scope: options.scope,
    participantId: options.participantId,
    fetch: fetchImpl,
    retry:
      options.retry === false
        ? { ...DEFAULT_RETRY, maxRetries: 0 }
        : { ...DEFAULT_RETRY, ...options.retry },
    timeoutMs: options.timeoutMs ?? 30_000,
    tokenStore: options.tokenStore ?? new MemoryTokenStore(),
  }
}
