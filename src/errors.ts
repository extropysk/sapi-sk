import type {
  SapiErrorBody,
  SapiErrorCategory,
  SapiErrorDetail,
  SendDocumentResponse,
} from './types.js'

/**
 * Category of a {@link SapiError}. The five SAPI categories, plus
 * `NETWORK` (no HTTP response: DNS, TLS, reset, timeout) and `UNKNOWN`
 * (a response that did not carry the SAPI error envelope).
 */
export type SapiErrorKind = SapiErrorCategory | 'NETWORK' | 'UNKNOWN'

export interface SapiErrorInit {
  status: number
  category: SapiErrorKind
  code: string
  message: string
  retryable: boolean
  correlationId?: string | undefined
  details?: SapiErrorDetail[] | undefined
  retryAfter?: number | undefined
  cause?: unknown
}

/**
 * Any failure of a SAPI call. Providers publish their own error codes, so
 * branch on `category` and `retryable` rather than on `code`.
 */
export class SapiError extends Error {
  override readonly name: string = 'SapiError'
  /** HTTP status, or `0` when no response was received. */
  readonly status: number
  readonly category: SapiErrorKind
  /** Provider code such as `SAPI-VAL-005`, or `HTTP_<status>` / `NETWORK_ERROR`. */
  readonly code: string
  /** Whether repeating the identical request may succeed. */
  readonly retryable: boolean
  readonly correlationId: string | undefined
  readonly details: SapiErrorDetail[]
  /** Seconds from the `Retry-After` header, when present. */
  readonly retryAfter: number | undefined

  constructor(init: SapiErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause })
    this.status = init.status
    this.category = init.category
    this.code = init.code
    this.retryable = init.retryable
    this.correlationId = init.correlationId
    this.details = init.details ?? []
    this.retryAfter = init.retryAfter
  }
}

/**
 * Thrown by `documents.send` when the server answers `202` with
 * `status: "REJECTED"` (allowed by the spec, easy to overlook).
 */
export class SapiRejectedError extends SapiError {
  override readonly name = 'SapiRejectedError'
  readonly response: SendDocumentResponse

  constructor(response: SendDocumentResponse) {
    super({
      status: 202,
      category: 'VALIDATION',
      code: 'REJECTED',
      message: `Document rejected by access point (providerDocumentId ${response.providerDocumentId})`,
      retryable: false,
    })
    this.response = response
  }
}

/** HTTP status → category, per the mapping in the SAPI-SK spec. */
function categoryFromStatus(status: number): SapiErrorKind {
  if (status === 400 || status === 404 || status === 422) return 'VALIDATION'
  if (status === 401 || status === 403 || status === 423) return 'AUTH'
  if (status === 409 || status === 500) return 'PROCESSING'
  if (status === 429 || status === 502 || status === 503 || status === 504) return 'TEMPORARY'
  return 'UNKNOWN'
}

const CATEGORIES = new Set<string>(['AUTH', 'VALIDATION', 'PROCESSING', 'TEMPORARY', 'PERMANENT'])

function isErrorBody(value: unknown): value is SapiErrorBody {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return typeof v.code === 'string' && typeof v.message === 'string'
}

export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds
  const date = Date.parse(header)
  if (Number.isNaN(date)) return undefined
  return Math.max(0, Math.ceil((date - Date.now()) / 1000))
}

/** Build a {@link SapiError} from a non-2xx response body. */
export function errorFromResponse(status: number, body: unknown, headers: Headers): SapiError {
  const retryAfter = parseRetryAfter(headers.get('retry-after'))
  const envelope = (body as { error?: unknown } | null)?.error

  if (isErrorBody(envelope)) {
    const category = CATEGORIES.has(envelope.category)
      ? envelope.category
      : categoryFromStatus(status)
    return new SapiError({
      status,
      category,
      code: envelope.code,
      message: envelope.message,
      retryable: envelope.retryable === true,
      correlationId: envelope.correlation_id,
      details: Array.isArray(envelope.details) ? envelope.details : undefined,
      retryAfter,
    })
  }

  const category = categoryFromStatus(status)
  const text = typeof body === 'string' && body.length > 0 ? body.slice(0, 500) : `HTTP ${status}`
  return new SapiError({
    status,
    category,
    code: `HTTP_${status}`,
    message: text,
    retryable: category === 'TEMPORARY',
    correlationId: headers.get('x-correlation-id') ?? headers.get('x-request-id') ?? undefined,
    retryAfter,
  })
}

export function networkError(cause: unknown): SapiError {
  const isTimeout =
    cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')
  return new SapiError({
    status: 0,
    category: 'NETWORK',
    code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
    message: cause instanceof Error ? cause.message : 'Network error',
    retryable: true,
    cause,
  })
}
