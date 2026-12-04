export interface StoredToken {
  accessToken: string
  /** Epoch milliseconds. */
  issuedAt?: number | undefined
  /** Epoch milliseconds. */
  expiresAt: number
  refreshToken?: string | undefined
  /** Epoch milliseconds, when the provider says. */
  refreshExpiresAt?: number | undefined
}

/**
 * Token cache. Implement it over Redis, a database or a file to share tokens
 * between processes: with rotating refresh tokens, two processes renewing
 * the same refresh token can make the provider revoke the whole token family.
 */
export interface TokenStore {
  get(key: string): Promise<StoredToken | undefined> | StoredToken | undefined
  set(key: string, token: StoredToken): Promise<void> | void
  delete(key: string): Promise<void> | void
}

export class MemoryTokenStore implements TokenStore {
  private readonly tokens = new Map<string, StoredToken>()

  get(key: string): StoredToken | undefined {
    return this.tokens.get(key)
  }

  set(key: string, token: StoredToken): void {
    this.tokens.set(key, token)
  }

  delete(key: string): void {
    this.tokens.delete(key)
  }
}
