/**
 * Runs against a real SAPI-SK access point configured through SAPI_* env vars
 * (see .env.example). Provider-neutral: point it at another provider to check
 * compatibility. Skipped when credentials are missing.
 */
import { describe, expect, it } from 'vitest'
import { createSapiClient, SapiError } from '../../src'
import { bisInvoice } from '../fixtures/invoice'

const env = process.env
const configured = Boolean(
  env.SAPI_BASE_URL && env.SAPI_CLIENT_ID && env.SAPI_CLIENT_SECRET && env.SAPI_PARTICIPANT_ID,
)
const sendEnabled = configured && Boolean(env.SAPI_RECEIVER_PARTICIPANT_ID)

const client = () =>
  createSapiClient({
    baseUrl: env.SAPI_BASE_URL!,
    clientId: env.SAPI_CLIENT_ID!,
    clientSecret: env.SAPI_CLIENT_SECRET!,
    participantId: env.SAPI_PARTICIPANT_ID!,
  })

describe.skipIf(!configured)('SAPI-SK integration', () => {
  const sapi = configured ? client() : (undefined as never)

  describe('auth', () => {
    it('obtains an access token', async () => {
      expect(await sapi.auth.getAccessToken()).toMatch(/\S{10,}/)
    })

    it('reports token status', async () => {
      const status = await sapi.auth.status()
      expect(status.valid).toBe(true)
      expect(status.expires_in_seconds).toBeGreaterThan(0)
    })

    it('rejects bad credentials with an AUTH error', async () => {
      const bad = createSapiClient({
        baseUrl: env.SAPI_BASE_URL!,
        clientId: env.SAPI_CLIENT_ID!,
        clientSecret: 'definitely-wrong',
        retry: false,
      })
      const err = await bad.auth.getAccessToken().catch((e: unknown) => e)
      expect(err).toBeInstanceOf(SapiError)
      expect(err).toMatchObject({ category: 'AUTH' })
    })
  })

  describe('receive', () => {
    it('lists received documents', async () => {
      const page = await sapi.documents.list({ limit: 5 })
      expect(Array.isArray(page.documents)).toBe(true)
    })

    it('returns a VALIDATION/AUTH error for an unknown document', async () => {
      const err = await sapi.documents.get('does-not-exist-0000').catch((e: unknown) => e)
      expect(err).toBeInstanceOf(SapiError)
      expect((err as SapiError).status).toBeGreaterThanOrEqual(400)
    })

    it('reads and acknowledges the oldest unacknowledged document, if any', async () => {
      const page = await sapi.documents.list({ status: 'RECEIVED', limit: 1 })
      const first = page.documents[0]
      if (!first) return
      const detail = await sapi.documents.get(first.documentId)
      expect(detail.payload).toContain('<')
      const ack = await sapi.documents.acknowledge(first.documentId)
      expect(ack.status).toBe('ACKNOWLEDGED')
      // Idempotent: same timestamp the second time.
      expect((await sapi.documents.acknowledge(first.documentId)).acknowledgedDateTime).toBe(
        ack.acknowledgedDateTime,
      )
    })
  })

  describe.skipIf(!sendEnabled)(
    'send (costs credits, runs when SAPI_RECEIVER_PARTICIPANT_ID is set)',
    () => {
      it('sends an invoice and replays idempotently', async () => {
        // Unique per run: eFaktura also deduplicates by content.
        const invoiceId = `SAPI-IT-${Date.now()}`
        const payload = bisInvoice({
          invoiceId,
          sender: env.SAPI_PARTICIPANT_ID!,
          receiver: env.SAPI_RECEIVER_PARTICIPANT_ID!,
        })
        const input = {
          metadata: {
            documentId: invoiceId,
            receiverParticipantId: env.SAPI_RECEIVER_PARTICIPANT_ID!,
            // Fixed, so the replay below sends a byte-identical body.
            creationDateTime: new Date().toISOString(),
          },
          payload,
        }
        const idempotencyKey = crypto.randomUUID()

        const first = await sapi.documents.send(input, { idempotencyKey })
        expect(first.status).toBe('ACCEPTED')
        expect(first.providerDocumentId).toBeTruthy()

        // Same key + same body: the stored response, nothing sent twice.
        const replay = await sapi.documents.send(input, { idempotencyKey })
        expect(replay.providerDocumentId).toBe(first.providerDocumentId)

        // Same key + different body: 409.
        const conflict = await sapi.documents
          .send(
            { ...input, metadata: { ...input.metadata, documentId: `${invoiceId}-X` } },
            { idempotencyKey },
          )
          .catch((e: unknown) => e)
        expect(conflict).toMatchObject({ status: 409, category: 'PROCESSING' })
      })
    },
  )
})
