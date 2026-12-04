import { TokenManager } from './auth/tokenManager.js'
import type { ResolvedConfig, SapiClientOptions } from './config.js'
import { resolveConfig } from './config.js'
import { DocumentsApi } from './documents.js'
import { HttpClient } from './http.js'
import { parseParticipantId } from './peppol.js'
import type { ParticipantId, RateLimitState, RevokeResponse, TokenStatus } from './types.js'

export interface AuthApi {
  /** A valid access token (cached, renewed when close to expiry). */
  getAccessToken(options?: { signal?: AbortSignal }): Promise<string>
  /** `GET /auth/token/status`. */
  status(options?: { signal?: AbortSignal }): Promise<TokenStatus>
  /**
   * `POST /auth/revoke` for the refresh token, and forget cached tokens.
   * Resolves `undefined` when no refresh token was held.
   */
  revoke(options?: { signal?: AbortSignal }): Promise<RevokeResponse | undefined>
}

export interface ParticipantScope {
  readonly participantId: ParticipantId
  readonly documents: DocumentsApi
}

/** SAPI-SK 1.0 client. Works with any compliant access point. */
export class SapiClient {
  readonly auth: AuthApi
  /** Documents for the participant from the client options. */
  readonly documents: DocumentsApi
  /** Documents for another participant: `client.participants.for('0245:…').documents`. */
  readonly participants: { for(participantId: ParticipantId): ParticipantScope }

  private readonly config: ResolvedConfig
  private readonly http: HttpClient

  constructor(options: SapiClientOptions) {
    this.config = resolveConfig(options)
    if (this.config.participantId) parseParticipantId(this.config.participantId)

    this.http = new HttpClient(this.config)
    const tokens = new TokenManager(this.config, this.http)
    this.http.setTokenSource(tokens)

    this.auth = {
      getAccessToken: o => tokens.getAccessToken(o?.signal),
      status: o => tokens.status(o?.signal),
      revoke: o => tokens.revoke(o?.signal),
    }
    this.documents = new DocumentsApi(this.http, this.config.baseUrl, this.config.participantId)

    const scopes = new Map<ParticipantId, ParticipantScope>()
    this.participants = {
      for: participantId => {
        parseParticipantId(participantId)
        let scope = scopes.get(participantId)
        if (!scope) {
          scope = {
            participantId,
            documents: new DocumentsApi(this.http, this.config.baseUrl, participantId),
          }
          scopes.set(participantId, scope)
        }
        return scope
      },
    }
  }

  /** `X-RateLimit-*` from the most recent response that carried them. */
  get lastRateLimit(): RateLimitState | null {
    return this.http.lastRateLimit
  }

  get baseUrl(): string {
    return this.config.baseUrl
  }
}

export function createSapiClient(options: SapiClientOptions): SapiClient {
  return new SapiClient(options)
}
