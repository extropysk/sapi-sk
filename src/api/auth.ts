import type { ResolvedConfig } from '../config.js'
import type { HttpClient } from '../http.js'
import type { RevokeResponse, TokenResponse, TokenStatus } from '../types.js'
import type { StoredToken } from '../utils/tokenStore.js'

/** Refresh this long before expiry (capped at a quarter of the token lifetime). */
const REFRESH_MARGIN_MS = 60_000

export interface AuthCallOptions {
  signal?: AbortSignal | undefined
}

export interface GetAccessTokenOptions extends AuthCallOptions {
  /**
   * A token the server refused (401). Returns a different one: from the
   * cache if another call already replaced it, otherwise a newly obtained one.
   */
  rejectedToken?: string | undefined
}

/**
 * Access tokens of the client: `client.auth`.
 *
 * - Tokens are cached in the `tokenStore` and renewed shortly before expiry.
 * - Concurrent callers share one in-flight token request.
 * - With a refresh token (not in the published schema, but issued by
 *   providers that implement `/auth/renew`), renews first and falls back to
 *   `client_credentials` if renewing fails.
 */
export class AuthApi {
  private inflight: Promise<StoredToken> | null = null
  private readonly key: string

  constructor(
    private readonly config: ResolvedConfig,
    private readonly http: HttpClient,
  ) {
    this.key = `sapi:${config.authUrl}:${config.clientId}`
  }

  /** A valid access token (cached, renewed when close to expiry). */
  async getAccessToken(options: GetAccessTokenOptions = {}): Promise<string> {
    const cached = await this.config.tokenStore.get(this.key)
    if (cached && cached.accessToken !== options.rejectedToken && this.isFresh(cached)) {
      return cached.accessToken
    }

    if (!this.inflight) {
      this.inflight = this.obtain(cached, options.signal).finally(() => {
        this.inflight = null
      })
    }
    return (await this.inflight).accessToken
  }

  /** `GET /auth/token/status` for the current access token. */
  async status(options: AuthCallOptions = {}): Promise<TokenStatus> {
    // The only auth endpoint that needs a Bearer token; the auth transport
    // has no token source (it is the token source), so add it here.
    const token = await this.getAccessToken(options)
    return this.http.request<TokenStatus>({
      method: 'GET',
      path: '/token/status',
      headers: { Authorization: `Bearer ${token}` },
      signal: options.signal,
    })
  }

  /**
   * `POST /auth/revoke` for the refresh token, and forget cached tokens.
   * Resolves `undefined` when no refresh token was held.
   */
  async revoke(options: AuthCallOptions = {}): Promise<RevokeResponse | undefined> {
    const cached = await this.config.tokenStore.get(this.key)
    await this.config.tokenStore.delete(this.key)
    if (!cached?.refreshToken) return undefined
    return this.http.request<RevokeResponse>({
      method: 'POST',
      path: '/revoke',
      body: { token: cached.refreshToken, token_type_hint: 'refresh_token' },
      signal: options.signal,
    })
  }

  private isFresh(token: StoredToken): boolean {
    return Date.now() < token.expiresAt - this.marginFor(token)
  }

  private marginFor(token: StoredToken): number {
    const lifetime = token.issuedAt === undefined ? Infinity : token.expiresAt - token.issuedAt
    return Math.min(REFRESH_MARGIN_MS, lifetime / 4)
  }

  private async obtain(
    cached: StoredToken | undefined,
    signal?: AbortSignal,
  ): Promise<StoredToken> {
    const canRenew =
      cached?.refreshToken !== undefined &&
      (cached.refreshExpiresAt === undefined || Date.now() < cached.refreshExpiresAt)

    let response: TokenResponse | undefined
    if (canRenew) {
      try {
        response = await this.http.request<TokenResponse>({
          method: 'POST',
          path: '/renew',
          body: { refresh_token: cached.refreshToken },
          signal,
        })
      } catch (err) {
        if (signal?.aborted) throw err
        // Renew failed (expired, revoked, unsupported): fall back to credentials.
      }
    }

    response ??= await this.http.request<TokenResponse>({
      method: 'POST',
      path: '/token',
      body: {
        grant_type: 'client_credentials',
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        ...(this.config.scope ? { scope: this.config.scope } : {}),
      },
      signal,
    })

    const now = Date.now()
    const token: StoredToken = {
      accessToken: response.access_token,
      issuedAt: now,
      expiresAt: now + response.expires_in * 1000,
      refreshToken: response.refresh_token,
      refreshExpiresAt:
        response.refresh_expires_in === undefined
          ? undefined
          : now + response.refresh_expires_in * 1000,
    }
    await this.config.tokenStore.set(this.key, token)
    return token
  }
}
