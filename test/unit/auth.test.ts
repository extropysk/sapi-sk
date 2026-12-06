import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { MemoryTokenStore, SapiError } from '../../src'
import { BASE, makeClient, sapiError, server, tokenEndpoint, useServer } from './helpers'

useServer()

const receiveOk = () =>
  http.get(`${BASE}/document/receive`, () => HttpResponse.json({ documents: [] }))

describe('auth', () => {
  it('requests a token once for concurrent calls and caches it', async () => {
    const token = tokenEndpoint()
    server.use(token.handler, receiveOk())
    const client = makeClient({ scope: 'document:receive' })

    await Promise.all([client.documents.list(), client.documents.list(), client.documents.list()])
    await client.documents.list()

    expect(token.state.calls).toBe(1)
    expect(token.state.bodies[0]).toEqual({
      grant_type: 'client_credentials',
      client_id: 'client',
      client_secret: 'secret',
      scope: 'document:receive',
    })
  })

  it('sends the token request without and token status with a Bearer header', async () => {
    const seen: Record<string, string | null> = {}
    server.use(
      http.post(`${BASE}/auth/token`, ({ request }) => {
        seen.token = request.headers.get('authorization')
        return HttpResponse.json({ access_token: 't-1', token_type: 'Bearer', expires_in: 900 })
      }),
      http.get(`${BASE}/auth/token/status`, ({ request }) => {
        seen.status = request.headers.get('authorization')
        return HttpResponse.json({ valid: true })
      }),
    )

    expect(await makeClient().auth.status()).toMatchObject({ valid: true })
    expect(seen).toEqual({ token: null, status: 'Bearer t-1' })
  })

  it('replaces a rejected token only once', async () => {
    const token = tokenEndpoint()
    server.use(token.handler)
    const client = makeClient()

    expect(await client.auth.getAccessToken()).toBe('token-1')
    expect(await client.auth.getAccessToken({ rejectedToken: 'token-1' })).toBe('token-2')
    // Another caller rejecting the same stale token gets the replacement, no new request.
    expect(await client.auth.getAccessToken({ rejectedToken: 'token-1' })).toBe('token-2')
    expect(token.state.calls).toBe(2)
  })

  it('one caller aborting does not fail others waiting for the same token', async () => {
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    server.use(
      http.post(`${BASE}/auth/token`, async () => {
        await gate
        return HttpResponse.json({ access_token: 'shared', token_type: 'Bearer', expires_in: 3600 })
      }),
    )
    const client = makeClient()
    const controller = new AbortController()

    const first = client.auth.getAccessToken({ signal: controller.signal })
    const second = client.auth.getAccessToken()
    controller.abort(new Error('caller gave up'))
    release()

    await expect(first).rejects.toThrow('caller gave up')
    await expect(second).resolves.toBe('shared')
  })

  it('caches tokens per scope in a shared token store', async () => {
    const token = tokenEndpoint()
    server.use(token.handler)
    const tokenStore = new MemoryTokenStore()

    const a = await makeClient({ tokenStore, scope: 'document:send' }).auth.getAccessToken()
    const b = await makeClient({ tokenStore, scope: 'document:receive' }).auth.getAccessToken()
    const c = await makeClient({ tokenStore, scope: 'document:send' }).auth.getAccessToken()

    expect([a, b, c]).toEqual(['token-1', 'token-2', 'token-1'])
    expect(token.state.calls).toBe(2)
  })

  it('gets a new token and repeats once on 401', async () => {
    const token = tokenEndpoint()
    const seen: string[] = []
    server.use(
      token.handler,
      http.get(`${BASE}/document/receive`, ({ request }) => {
        const auth = request.headers.get('authorization') ?? ''
        seen.push(auth)
        if (auth === 'Bearer token-1') return sapiError(401, 'SAPI-AUTH-002', 'AUTH', false)
        return HttpResponse.json({ documents: [] })
      }),
    )

    await makeClient().documents.list()
    expect(seen).toEqual(['Bearer token-1', 'Bearer token-2'])
  })

  it('renews with the refresh token, then falls back to client credentials', async () => {
    const token = tokenEndpoint({ refresh_token: 'rt-1', expires_in: 1 })
    const renewBodies: unknown[] = []
    let renewOk = true
    server.use(
      token.handler,
      receiveOk(),
      http.post(`${BASE}/auth/renew`, async ({ request }) => {
        renewBodies.push(await request.json())
        if (!renewOk) return sapiError(401, 'SAPI-AUTH-002', 'AUTH', false)
        return HttpResponse.json({
          access_token: 'renewed',
          token_type: 'Bearer',
          expires_in: 1,
          refresh_token: 'rt-2',
        })
      }),
    )
    const client = makeClient()

    expect(await client.auth.getAccessToken()).toBe('token-1')
    await new Promise(r => setTimeout(r, 5)) // 1 s token with 250 ms margin: still fresh
    expect(await client.auth.getAccessToken()).toBe('token-1')

    await new Promise(r => setTimeout(r, 800))
    expect(await client.auth.getAccessToken()).toBe('renewed')
    expect(renewBodies).toEqual([{ refresh_token: 'rt-1' }])

    renewOk = false
    await new Promise(r => setTimeout(r, 800))
    expect(await client.auth.getAccessToken()).toBe('token-2')
    expect(renewBodies).toEqual([{ refresh_token: 'rt-1' }, { refresh_token: 'rt-2' }])
  })

  it('surfaces bad credentials as a typed AUTH error without retrying', async () => {
    let calls = 0
    server.use(
      http.post(`${BASE}/auth/token`, () => {
        calls++
        return sapiError(401, 'SAPI-AUTH-001', 'AUTH', false)
      }),
    )

    const err = await makeClient()
      .auth.getAccessToken()
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SapiError)
    expect(err).toMatchObject({ status: 401, category: 'AUTH', code: 'SAPI-AUTH-001' })
    expect(calls).toBe(1)
  })

  it('does not wait out a lockout longer than maxDelayMs', async () => {
    server.use(
      http.post(`${BASE}/auth/token`, () =>
        sapiError(423, 'SAPI-AUTH-005', 'AUTH', true, { 'Retry-After': '900' }),
      ),
    )
    const err = await makeClient()
      .auth.getAccessToken()
      .catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'SAPI-AUTH-005', retryAfter: 900 })
  })

  it('does not blindly retry a lockout without Retry-After', async () => {
    let calls = 0
    server.use(
      http.post(`${BASE}/auth/token`, () => {
        calls++
        return sapiError(423, 'SAPI-AUTH-005', 'AUTH', true)
      }),
    )
    const err = await makeClient()
      .auth.getAccessToken()
      .catch((e: unknown) => e)
    expect(err).toMatchObject({ status: 423, code: 'SAPI-AUTH-005' })
    expect(calls).toBe(1)
  })

  it('revokes the refresh token and forgets cached tokens', async () => {
    const token = tokenEndpoint({ refresh_token: 'rt-1' })
    let revoked: unknown
    server.use(
      token.handler,
      http.post(`${BASE}/auth/revoke`, async ({ request }) => {
        revoked = await request.json()
        return HttpResponse.json({
          success: true,
          message: 'ok',
          timestamp: '2026-12-04T00:00:00Z',
        })
      }),
    )
    const client = makeClient()
    await client.auth.getAccessToken()

    await expect(client.auth.revoke()).resolves.toMatchObject({ success: true })
    expect(revoked).toEqual({ token: 'rt-1', token_type_hint: 'refresh_token' })
    expect(await client.auth.getAccessToken()).toBe('token-2')
  })
})
