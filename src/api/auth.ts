import type { TokenManager } from '../auth/tokenManager.js'
import type { RevokeResponse, TokenStatus } from '../types.js'

export interface AuthCallOptions {
  signal?: AbortSignal | undefined
}

/** Access tokens of the client: `client.auth`. */
export class AuthApi {
  constructor(private readonly tokens: TokenManager) {}

  /** A valid access token (cached, renewed when close to expiry). */
  getAccessToken(options: AuthCallOptions = {}): Promise<string> {
    return this.tokens.getAccessToken(options.signal)
  }

  /** `GET /auth/token/status`. */
  status(options: AuthCallOptions = {}): Promise<TokenStatus> {
    return this.tokens.status(options.signal)
  }

  /**
   * `POST /auth/revoke` for the refresh token, and forget cached tokens.
   * Resolves `undefined` when no refresh token was held.
   */
  revoke(options: AuthCallOptions = {}): Promise<RevokeResponse | undefined> {
    return this.tokens.revoke(options.signal)
  }
}
