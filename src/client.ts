import { AuthApi } from './api/auth.js'
import { DocumentsApi } from './api/documents.js'
import { TokenManager } from './auth/tokenManager.js'
import type { ResolvedConfig, SapiClientOptions } from './config.js'
import { resolveConfig } from './config.js'
import { HttpClient } from './http.js'
import type { ParticipantId, RateLimitState } from './types.js'
import { parseParticipantId } from './utils/peppol.js'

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

    this.auth = new AuthApi(tokens)
    this.documents = new DocumentsApi(this.http, this.config.participantId)

    const scopes = new Map<ParticipantId, ParticipantScope>()
    this.participants = {
      for: participantId => {
        parseParticipantId(participantId)
        let scope = scopes.get(participantId)
        if (!scope) {
          scope = { participantId, documents: new DocumentsApi(this.http, participantId) }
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
