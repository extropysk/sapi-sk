import type { ResolvedConfig } from '../config.js'
import type { HttpClient, TokenSource } from '../http.js'
import type { RevokeResponse, TokenResponse, TokenStatus } from '../types.js'
import type { StoredToken } from './tokenStore.js'

/** Refresh this long before expiry (capped at a quarter of the token lifetime). */
const REFRESH_MARGIN_MS = 60_000

/**
 * Obtains and caches access tokens.
 *
 * - Concurrent callers share one in-flight token request.
 * - With a refresh token (not in the published schema, but issued by
 *   providers that implement `/auth/renew`), renews first and falls back to
 *   `client_credentials` if renewing fails.
 */
export class TokenManager implements TokenSource {
  private inflight: Promise<StoredToken> | null = null
  private readonly key: string

  constructor(
    private readonly config: ResolvedConfig,
    private readonly http: HttpClient,
  ) {
    this.key = `sapi:${config.authUrl}:${config.clientId}`
  }

  async getAccessToken(signal?: AbortSignal): Promise<string> {
    const cached = await this.config.tokenStore.get(this.key)
    if (cached && this.isFresh(cached)) return cached.accessToken

    if (!this.inflight) {
      this.inflight = this.obtain(cached, signal).finally(() => {
        this.inflight = null
      })
    }
    return (await this.inflight).accessToken
  }

  async invalidate(token: string): Promise<void> {
    const cached = await this.config.tokenStore.get(this.key)
    if (cached?.accessToken === token) {
      // Keep the refresh token: it may still be valid.
      await this.config.tokenStore.set(this.key, { ...cached, expiresAt: 0 })
    }
  }

  /** `GET /auth/token/status` for the current access token. */
  async status(signal?: AbortSignal): Promise<TokenStatus> {
    return this.http.request<TokenStatus>({
      method: 'GET',
      base: 'auth',
      path: '/token/status',
      signal,
    })
  }

  /** `POST /auth/revoke` for the cached refresh token, then forget all tokens. */
  async revoke(signal?: AbortSignal): Promise<RevokeResponse | undefined> {
    const cached = await this.config.tokenStore.get(this.key)
    await this.config.tokenStore.delete(this.key)
    if (!cached?.refreshToken) return undefined
    return this.http.request<RevokeResponse>({
      method: 'POST',
      base: 'auth',
      path: '/revoke',
      body: { token: cached.refreshToken, token_type_hint: 'refresh_token' },
      auth: false,
      signal,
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
