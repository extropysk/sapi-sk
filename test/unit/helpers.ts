import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll } from 'vitest'
import { createSapiClient, type SapiClientOptions } from '../../src'
import { toXml } from '../fixtures/invoice'

export const BASE = 'https://ap.example.test/sapi'
export const PARTICIPANT = '0245:2020123456'

export const server = setupServer()

export function useServer(): void {
  beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
  afterEach(() => server.resetHandlers())
  afterAll(() => server.close())
}

export function makeClient(overrides: Partial<SapiClientOptions> = {}) {
  return createSapiClient({
    baseUrl: BASE,
    clientId: 'client',
    clientSecret: 'secret',
    participantId: PARTICIPANT,
    retry: { baseDelayMs: 1, maxDelayMs: 50 },
    ...overrides,
  })
}

export function sapiError(
  status: number,
  code: string,
  category: string,
  retryable: boolean,
  headers?: Record<string, string>,
) {
  return HttpResponse.json(
    {
      error: {
        category,
        code,
        message: `${code} message`,
        retryable,
        correlation_id: '550e8400-e29b-41d4-a716-446655440000',
      },
    },
    { status, ...(headers ? { headers } : {}) },
  )
}

/** Token endpoint that counts calls and issues `token-1`, `token-2`, ... */
export function tokenEndpoint(extra: Record<string, unknown> = {}) {
  const state = { calls: 0, bodies: [] as unknown[] }
  const handler = http.post(`${BASE}/auth/token`, async ({ request }) => {
    state.calls++
    state.bodies.push(await request.json())
    return HttpResponse.json({
      access_token: `token-${state.calls}`,
      token_type: 'Bearer',
      expires_in: 900,
      ...extra,
    })
  })
  return { state, handler }
}

export const INVOICE_XML = toXml({
  Invoice: {
    '@_xmlns': 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
    '@_xmlns:cbc': 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
    'cbc:ID': 'INV-1',
  },
})
