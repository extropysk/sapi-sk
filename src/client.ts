import { AuthApi } from './api/auth.js'
import { DocumentsApi } from './api/documents.js'
import type { ResolvedConfig, SapiClientOptions } from './config.js'
import { resolveConfig } from './config.js'
import { HttpClient } from './http.js'
import type { ParticipantId, RateLimitState } from './types.js'

export interface ParticipantScope {
  readonly participantId: ParticipantId
  readonly documents: DocumentsApi
}

/** SAPI-SK 1.0 client. Works with any compliant access point. */
export class SapiClient {
  readonly auth: AuthApi
  /** Documents for the participant from the client options. */
  readonly documents: DocumentsApi

  private readonly config: ResolvedConfig
  /** Transport for the document endpoints, shared by all participants. */
  private readonly http: HttpClient

  constructor(options: SapiClientOptions) {
    this.config = resolveConfig(options)

    // One transport per root URL; the APIs only pass relative paths. The auth
    // endpoints go out without a Bearer token, the document endpoints with one.
    this.auth = new AuthApi(this.config, new HttpClient(this.config, this.config.authUrl))
    this.http = new HttpClient(this.config, this.config.baseUrl, options =>
      this.auth.getAccessToken(options),
    )

    this.documents = new DocumentsApi(this.http, this.config.participantId)
  }

  /**
   * APIs for another participant with the same credentials (integrators):
   * `client.participant('0245:…').documents.list()`. Cheap: shares the
   * transport and token, so it is not cached.
   */
  participant(participantId: ParticipantId): ParticipantScope {
    return { participantId, documents: new DocumentsApi(this.http, participantId) }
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
