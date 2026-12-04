import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { PEPPOL, SapiError, SapiRejectedError, sha256Hex } from '../../src'
import {
  BASE,
  INVOICE_XML,
  makeClient,
  PARTICIPANT,
  sapiError,
  server,
  tokenEndpoint,
  useServer,
} from './helpers'

useServer()

const accepted = {
  providerDocumentId: 'p-1',
  status: 'ACCEPTED',
  receivedAt: '2026-12-04T10:00:00Z',
  timestamp: '2026-12-04T10:00:00Z',
}

const meta = (id: string) => ({
  documentId: id,
  documentTypeId: PEPPOL.documentType.invoice,
  processId: PEPPOL.process.billing,
  senderParticipantId: '0245:1111111111',
  receiverParticipantId: PARTICIPANT,
  creationDateTime: '2026-12-01T00:00:00Z',
})

describe('documents.send', () => {
  it('fills defaults, checksum and the required headers', async () => {
    let captured: { headers: Headers; body: any } | undefined
    server.use(
      tokenEndpoint().handler,
      http.post(`${BASE}/document/send`, async ({ request }) => {
        captured = { headers: request.headers, body: await request.json() }
        return HttpResponse.json(accepted, { status: 202 })
      }),
    )

    const res = await makeClient().documents.send({
      metadata: { documentId: 'INV-1', receiverParticipantId: '0245:9999999999' },
      payload: INVOICE_XML,
    })

    expect(res.providerDocumentId).toBe('p-1')
    expect(captured!.headers.get('x-peppol-participant-id')).toBe(PARTICIPANT)
    expect(captured!.headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/)
    expect(captured!.headers.get('authorization')).toBe('Bearer token-1')
    expect(captured!.body).toMatchObject({
      metadata: {
        documentId: 'INV-1',
        documentTypeId: PEPPOL.documentType.invoice,
        processId: PEPPOL.process.billing,
        senderParticipantId: PARTICIPANT,
        receiverParticipantId: '0245:9999999999',
      },
      payload: INVOICE_XML,
      payloadFormat: 'XML',
      checksum: await sha256Hex(INVOICE_XML),
    })
    expect(Date.parse(captured!.body.metadata.creationDateTime)).not.toBeNaN()
  })

  it('retries retryable errors with the same Idempotency-Key', async () => {
    const keys: (string | null)[] = []
    server.use(
      tokenEndpoint().handler,
      http.post(`${BASE}/document/send`, ({ request }) => {
        keys.push(request.headers.get('idempotency-key'))
        if (keys.length === 1) return sapiError(502, 'SAPI-TMP-002', 'TEMPORARY', true)
        if (keys.length === 2) return HttpResponse.error()
        return HttpResponse.json(accepted, { status: 202 })
      }),
    )

    await makeClient().documents.send(
      {
        metadata: { documentId: 'INV-1', receiverParticipantId: PARTICIPANT },
        payload: INVOICE_XML,
      },
      { idempotencyKey: 'my-key' },
    )
    expect(keys).toEqual(['my-key', 'my-key', 'my-key'])
  })

  it('does not retry non-retryable errors and exposes details', async () => {
    let calls = 0
    server.use(
      tokenEndpoint().handler,
      http.post(`${BASE}/document/send`, () => {
        calls++
        return HttpResponse.json(
          {
            error: {
              category: 'VALIDATION',
              code: 'SAPI-VAL-005',
              message: 'Document rejected',
              details: [{ field: 'payload', issue: 'BR-CO-15' }],
              retryable: false,
              correlation_id: 'c-1',
            },
          },
          { status: 400 },
        )
      }),
    )

    const err = await makeClient()
      .documents.send({
        metadata: { documentId: 'X', receiverParticipantId: PARTICIPANT },
        payload: INVOICE_XML,
      })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SapiError)
    expect(err).toMatchObject({
      category: 'VALIDATION',
      code: 'SAPI-VAL-005',
      correlationId: 'c-1',
      details: [{ field: 'payload', issue: 'BR-CO-15' }],
    })
    expect(calls).toBe(1)
  })

  it('throws SapiRejectedError on 202 REJECTED', async () => {
    server.use(
      tokenEndpoint().handler,
      http.post(`${BASE}/document/send`, () =>
        HttpResponse.json({ ...accepted, status: 'REJECTED' }, { status: 202 }),
      ),
    )
    await expect(
      makeClient().documents.send({
        metadata: { documentId: 'X', receiverParticipantId: PARTICIPANT },
        payload: INVOICE_XML,
      }),
    ).rejects.toBeInstanceOf(SapiRejectedError)
  })

  it('validates input before calling the server', async () => {
    const docs = makeClient().documents
    await expect(
      docs.send({
        metadata: {
          documentId: 'X',
          receiverParticipantId: PARTICIPANT,
          senderParticipantId: '0245:1',
        },
        payload: INVOICE_XML,
      }),
    ).rejects.toThrow(/senderParticipantId/)
    await expect(
      docs.send({
        metadata: { documentId: 'X', receiverParticipantId: PARTICIPANT },
        payload: '<Order/>',
      }),
    ).rejects.toThrow(/documentTypeId/)
    await expect(
      makeClient({ participantId: undefined as never }).documents.list(),
    ).rejects.toThrow(/participantId is required/)
  })

  it('infers the credit note document type', async () => {
    const req = await makeClient().documents.buildSendRequest({
      metadata: { documentId: 'CN-1', receiverParticipantId: PARTICIPANT },
      payload: '<?xml version="1.0"?><ubl:CreditNote xmlns:ubl="x"></ubl:CreditNote>',
      checksum: false,
    })
    expect(req.metadata.documentTypeId).toBe(PEPPOL.documentType.creditNote)
    expect(req).not.toHaveProperty('checksum')
  })
})

describe('documents receive', () => {
  it('normalizes participant ids of received documents', async () => {
    const raw = {
      ...meta('a'),
      senderParticipantId: 'iso6523-actorid-upis::9915:2121818105',
      receiverParticipantId: ' 9915:1085995218 ',
    }
    server.use(
      tokenEndpoint().handler,
      http.get(`${BASE}/document/receive`, () => HttpResponse.json({ documents: [raw] })),
      http.get(`${BASE}/document/receive/:id`, () =>
        HttpResponse.json({ metadata: raw, payload: INVOICE_XML, payloadFormat: 'XML' }),
      ),
    )
    const docs = makeClient().documents
    const expected = {
      senderParticipantId: '9915:2121818105',
      receiverParticipantId: '9915:1085995218',
    }

    expect((await docs.list()).documents[0]).toMatchObject(expected)
    expect((await docs.get('a')).metadata).toMatchObject(expected)
  })

  it('iterates all pages in order', async () => {
    const tokens: (string | null)[] = []
    server.use(
      tokenEndpoint().handler,
      http.get(`${BASE}/document/receive`, ({ request }) => {
        const url = new URL(request.url)
        tokens.push(url.searchParams.get('pageToken'))
        expect(url.searchParams.get('status')).toBe('RECEIVED')
        expect(url.searchParams.get('limit')).toBe('2')
        if (!url.searchParams.get('pageToken')) {
          return HttpResponse.json({ documents: [meta('a'), meta('b')], nextPageToken: 'p2' })
        }
        return HttpResponse.json({ documents: [meta('c')] })
      }),
    )

    const ids: string[] = []
    for await (const doc of makeClient().documents.iterate({ status: 'RECEIVED', limit: 2 })) {
      ids.push(doc.documentId)
    }
    expect(ids).toEqual(['a', 'b', 'c'])
    expect(tokens).toEqual([null, 'p2'])
  })

  it('gets and acknowledges a document, encoding the id', async () => {
    const paths: string[] = []
    server.use(
      tokenEndpoint().handler,
      http.get(`${BASE}/document/receive/:id`, ({ request }) => {
        paths.push(new URL(request.url).pathname)
        return HttpResponse.json({
          metadata: meta('a/b'),
          payload: INVOICE_XML,
          payloadFormat: 'XML',
        })
      }),
      http.post(`${BASE}/document/receive/:id/acknowledge`, ({ request }) => {
        paths.push(new URL(request.url).pathname)
        return HttpResponse.json({
          documentId: 'a/b',
          status: 'ACKNOWLEDGED',
          acknowledgedDateTime: '2026-12-04T10:00:00Z',
        })
      }),
    )
    const docs = makeClient().documents

    expect((await docs.get('a/b')).payload).toBe(INVOICE_XML)
    expect((await docs.acknowledge('a/b')).status).toBe('ACKNOWLEDGED')
    expect(paths).toEqual([
      '/sapi/document/receive/a%2Fb',
      '/sapi/document/receive/a%2Fb/acknowledge',
    ])
  })

  it('scopes calls to another participant via participants.for()', async () => {
    let header: string | null = null
    server.use(
      tokenEndpoint().handler,
      http.get(`${BASE}/document/receive`, ({ request }) => {
        header = request.headers.get('x-peppol-participant-id')
        return HttpResponse.json({ documents: [] })
      }),
    )
    const client = makeClient()
    await client.participants.for('0245:5555555555').documents.list()
    expect(header).toBe('0245:5555555555')
    expect(client.participants.for('0245:5555555555')).toBe(
      client.participants.for('0245:5555555555'),
    )
  })

  it('records rate limit headers', async () => {
    server.use(
      tokenEndpoint().handler,
      http.get(`${BASE}/document/receive`, () =>
        HttpResponse.json(
          { documents: [] },
          {
            headers: {
              'X-RateLimit-Limit': '100',
              'X-RateLimit-Remaining': '99',
              'X-RateLimit-Reset': '1796000000',
            },
          },
        ),
      ),
    )
    const client = makeClient()
    await client.documents.list()
    expect(client.lastRateLimit).toEqual({
      limit: 100,
      remaining: 99,
      resetAt: new Date(1796000000 * 1000),
    })
  })
})
