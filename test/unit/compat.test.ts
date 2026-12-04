import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { createSapiClient } from '../../src'
import { PARTICIPANT, server, useServer } from './helpers'

useServer()

/**
 * The same client code against differently laid out providers: only the
 * options change. Hosts are fictional; paths follow each provider's docs/SDK.
 */
const PROVIDERS = [
  { name: 'spec / eFaktura layout', baseUrl: 'https://api.ap-one.test/sapi' },
  { name: 'versioned layout (ePošťák style)', baseUrl: 'https://ap-two.test/sapi/v1' },
  {
    name: 'separate auth host',
    baseUrl: 'https://ap-three.test/peppol/sapi',
    authUrl: 'https://login.ap-three.test/oauth',
  },
] as const

describe.each(PROVIDERS)('$name', provider => {
  it('sends to {baseUrl}/document/send with a token from {authUrl}/token', async () => {
    const authUrl = 'authUrl' in provider ? provider.authUrl : `${provider.baseUrl}/auth`
    const hits: string[] = []
    server.use(
      http.post(`${authUrl}/token`, ({ request }) => {
        hits.push(request.url)
        return HttpResponse.json({ access_token: 't', token_type: 'Bearer', expires_in: 900 })
      }),
      http.post(`${provider.baseUrl}/document/send`, ({ request }) => {
        hits.push(request.url)
        return HttpResponse.json(
          { providerDocumentId: 'p', status: 'ACCEPTED', timestamp: '2026-12-04T00:00:00Z' },
          { status: 202 },
        )
      }),
    )

    const client = createSapiClient({
      baseUrl: `${provider.baseUrl}/`, // trailing slash is normalized
      clientId: 'id',
      clientSecret: 'secret',
      participantId: PARTICIPANT,
      ...('authUrl' in provider ? { authUrl: provider.authUrl } : {}),
    })
    await client.documents.send({
      metadata: { documentId: 'INV-1', receiverParticipantId: PARTICIPANT },
      payload: '<Invoice/>',
    })

    expect(hits).toEqual([`${authUrl}/token`, `${provider.baseUrl}/document/send`])
  })
})

describe('options validation', () => {
  it('rejects missing or relative values early', () => {
    const base = { baseUrl: 'https://x.test/sapi', clientId: 'a', clientSecret: 'b' }
    expect(() => createSapiClient({ ...base, baseUrl: '/sapi' })).toThrow(/absolute URL/)
    expect(() => createSapiClient({ ...base, clientSecret: '' })).toThrow(/clientSecret/)
    expect(() => createSapiClient({ ...base, participantId: '2020123456' })).toThrow(
      /participant id/,
    )
  })
})
