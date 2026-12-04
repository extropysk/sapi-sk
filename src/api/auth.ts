import type { ResolvedConfig } from '../config.js'
import type { HttpClient } from '../http.js'
import type { RevokeResponse, TokenResponse, TokenStatus } from '../types.js'
import type { StoredToken } from '../utils/tokenStore.js'

/** Refresh this long before expiry (capped at a quarter of the token lifetime). */
const REFRESH_MARGIN_MS = 60_000

export interface AuthCallOptions {
  signal?: AbortSignal | undefined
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
  async getAccessToken(options: AuthCallOptions = {}): Promise<string> {
    const cached = await this.config.tokenStore.get(this.key)
    if (cached && this.isFresh(cached)) return cached.accessToken

    if (!this.inflight) {
      this.inflight = this.obtain(cached, options.signal).finally(() => {
        this.inflight = null
      })
    }
    return (await this.inflight).accessToken
  }

  /** `GET /auth/token/status` for the current access token. */
  status(options: AuthCallOptions = {}): Promise<TokenStatus> {
    return this.http.request<TokenStatus>({
      method: 'GET',
      base: 'auth',
      path: '/token/status',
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
      base: 'auth',
      path: '/revoke',
      body: { token: cached.refreshToken, token_type_hint: 'refresh_token' },
      auth: false,
      signal: options.signal,
    })
  }

  /**
   * Drop an access token the server refused (401), so the next call gets a
   * new one. The refresh token is kept: it may still be valid.
   * @internal Used by the HTTP layer.
   */
  async invalidate(token: string): Promise<void> {
    const cached = await this.config.tokenStore.get(this.key)
    if (cached?.accessToken === token) {
      await this.config.tokenStore.set(this.key, { ...cached, expiresAt: 0 })
    }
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
          base: 'auth',
          path: '/renew',
          body: { refresh_token: cached.refreshToken },
          auth: false,
          signal,
        })
      } catch (err) {
        if (signal?.aborted) throw err
        // Renew failed (expired, revoked, unsupported): fall back to credentials.
      }
    }

    response ??= await this.http.request<TokenResponse>({
      method: 'POST',
      base: 'auth',
      path: '/token',
      body: {
        grant_type: 'client_credentials',
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        ...(this.config.scope ? { scope: this.config.scope } : {}),
      },
      auth: false,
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
