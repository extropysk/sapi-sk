/**
 * Wire types for SAPI-SK 1.0, transcribed from the official OpenAPI document
 * (https://www.sapi-sk.sk/openapi.json, local copy in `spec/openapi.json`).
 *
 * Where the published schema is known to be incomplete, the deviation is
 * marked with `@remarks`.
 */

/** Peppol participant identifier, `<scheme>:<value>`, e.g. `0245:2020123456`. */
export type ParticipantId = string

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export interface TokenRequest {
  client_id: string
  client_secret: string
  grant_type: 'client_credentials'
  scope?: string
}

export interface TokenResponse {
  access_token: string
  token_type: 'Bearer'
  /** Lifetime of the access token in seconds (900 in the spec examples). */
  expires_in: number
  scope?: string
  /**
   * @remarks Not in the published schema, but the spec text says a refresh
   * token is issued and `/auth/renew` needs one. Providers that implement
   * renew return it here.
   */
  refresh_token?: string
  /** @remarks Provider extension (eFaktura), seconds. */
  refresh_expires_in?: number
}

export interface TokenStatus {
  valid: boolean
  token_type: string
  client_id: string
  issued_at: string
  expires_at: string
  expires_in_seconds: number
  /** `true` when less than 3 minutes of validity remain. */
  should_refresh: boolean
  refresh_recommended_at: string
}

export interface RevokeResponse {
  success: boolean
  message: string
  timestamp: string
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export interface DocumentMetadata {
  /** Client-assigned document identifier, e.g. the invoice number. */
  documentId: string
  /** Peppol document type identifier (see `PEPPOL` constants). */
  documentTypeId: string
  /** Peppol process identifier (see `PEPPOL` constants). */
  processId: string
  senderParticipantId: ParticipantId
  receiverParticipantId: ParticipantId
  /** ISO 8601 date-time. */
  creationDateTime: string
}

export interface SendDocumentRequest {
  metadata: DocumentMetadata
  /** UBL XML document, UTF-8, max 10 MB. */
  payload: string
  payloadFormat: 'XML'
  payloadEncoding?: string
  /** Lowercase hex SHA-256 over the UTF-8 bytes of `payload`. */
  checksum?: string
}

export type SendDocumentStatus = 'ACCEPTED' | 'REJECTED'

export interface SendDocumentResponse {
  providerDocumentId: string
  status: SendDocumentStatus
  /** Present when `status` is `ACCEPTED`. */
  receivedAt?: string
  timestamp: string
}

export type ReceivedDocumentStatus = 'RECEIVED' | 'ACKNOWLEDGED'

export interface ListReceivedDocumentsParams {
  /** Opaque cursor from a previous `nextPageToken`. */
  pageToken?: string
  /** 1–100, server default 20. */
  limit?: number
  status?: ReceivedDocumentStatus
}

export interface ReceivedDocumentListResponse {
  /** Oldest first. */
  documents: DocumentMetadata[]
  /** Absent on the last page. */
  nextPageToken?: string
}

export interface ReceivedDocumentDetailResponse {
  metadata: DocumentMetadata
  /** Document XML exactly as received from the Peppol network. */
  payload: string
  payloadFormat: string
}

export interface AcknowledgeResponse {
  documentId: string
  status: 'ACKNOWLEDGED'
  acknowledgedDateTime: string
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type SapiErrorCategory = 'AUTH' | 'VALIDATION' | 'PROCESSING' | 'TEMPORARY' | 'PERMANENT'

export interface SapiErrorDetail {
  field?: string
  issue?: string
  value?: unknown
}

export interface SapiErrorBody {
  category: SapiErrorCategory
  code: string
  message: string
  details?: SapiErrorDetail[]
  retryable: boolean
  correlation_id: string
}

export interface ErrorResponseEnvelope {
  error: SapiErrorBody
}

// ---------------------------------------------------------------------------
// Client-side helpers
// ---------------------------------------------------------------------------

/** Parsed `X-RateLimit-*` headers from the most recent response. */
export interface RateLimitState {
  limit: number
  remaining: number
  /** When the window resets (from `X-RateLimit-Reset`, Unix seconds). */
  resetAt: Date
}
