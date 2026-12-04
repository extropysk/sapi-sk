import { sha256Hex } from './checksum.js'
import type { HttpClient } from './http.js'
import { inferDocumentTypeId, normalizeParticipantId, PEPPOL } from './peppol.js'
import type {
  AcknowledgeResponse,
  DocumentMetadata,
  ListReceivedDocumentsParams,
  ParticipantId,
  ReceivedDocumentDetailResponse,
  ReceivedDocumentListResponse,
  SendDocumentRequest,
  SendDocumentResponse,
} from './types.js'
import { SapiRejectedError } from './errors.js'

const MAX_PAYLOAD_BYTES = 10 * 1024 * 1024

/** Participant ids of received documents in `<scheme>:<value>` form, whatever the provider sent. */
function normalizeMetadata<T extends DocumentMetadata>(metadata: T): T {
  return {
    ...metadata,
    senderParticipantId: normalizeParticipantId(metadata.senderParticipantId ?? ''),
    receiverParticipantId: normalizeParticipantId(metadata.receiverParticipantId ?? ''),
  }
}

/**
 * `SendDocumentRequest` with sensible defaults: only `documentId`,
 * `receiverParticipantId` and `payload` are required.
 */
export interface SendDocumentInput {
  metadata: Pick<DocumentMetadata, 'documentId' | 'receiverParticipantId'> & {
    /** Default: inferred from the UBL root (`Invoice` / `CreditNote`, BIS 3.0). */
    documentTypeId?: string
    /** Default: Peppol BIS Billing 3.0 (`PEPPOL.process.billing`). */
    processId?: string
    /** Default: the client's participant id. Must equal it if given. */
    senderParticipantId?: ParticipantId
    /** Default: now. */
    creationDateTime?: string | Date
  }
  /** UBL 2.1 XML. */
  payload: string
  payloadEncoding?: string
  /** Default: computed. `false` to omit, a string to send your own. */
  checksum?: string | false
}

export interface CallOptions {
  signal?: AbortSignal | undefined
}

export interface SendOptions extends CallOptions {
  /**
   * Default: a new UUID per `send` call (retries inside the call reuse it).
   * Pass your own, stored with the invoice, to make retries across process
   * restarts safe.
   */
  idempotencyKey?: string
}

export type IterateParams = Omit<ListReceivedDocumentsParams, 'pageToken'> & CallOptions

/** Document send/receive, scoped to one Peppol participant. */
export class DocumentsApi {
  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
    private readonly participantId: ParticipantId | undefined,
  ) {}

  private participant(): ParticipantId {
    if (!this.participantId) {
      throw new TypeError(
        'SapiClient: participantId is required for document calls; set it in the client options or use client.participants.for(id)',
      )
    }
    return this.participantId
  }

  private headers(): Record<string, string> {
    return { 'X-Peppol-Participant-Id': this.participant() }
  }

  /** Build the exact wire request `send` would post. */
  async buildSendRequest(input: SendDocumentInput): Promise<SendDocumentRequest> {
    const participant = this.participant()
    const { metadata, payload } = input

    if (metadata.senderParticipantId && metadata.senderParticipantId !== participant) {
      throw new TypeError(
        `SapiClient: metadata.senderParticipantId (${metadata.senderParticipantId}) must equal the participant id (${participant})`,
      )
    }
    if (new TextEncoder().encode(payload).byteLength > MAX_PAYLOAD_BYTES) {
      throw new TypeError('SapiClient: payload exceeds 10 MB')
    }
    const documentTypeId = metadata.documentTypeId ?? inferDocumentTypeId(payload)
    if (!documentTypeId) {
      throw new TypeError(
        'SapiClient: cannot infer documentTypeId from payload root element; set metadata.documentTypeId',
      )
    }
    const created = metadata.creationDateTime ?? new Date()

    const request: SendDocumentRequest = {
      metadata: {
        documentId: metadata.documentId,
        documentTypeId,
        processId: metadata.processId ?? PEPPOL.process.billing,
        senderParticipantId: participant,
        receiverParticipantId: metadata.receiverParticipantId,
        creationDateTime: created instanceof Date ? created.toISOString() : created,
      },
      payload,
      payloadFormat: 'XML',
    }
    if (input.payloadEncoding) request.payloadEncoding = input.payloadEncoding
    if (input.checksum !== false) request.checksum = input.checksum ?? (await sha256Hex(payload))
    return request
  }

  /**
   * `POST /document/send`. Resolves on technical acceptance (`ACCEPTED`);
   * delivery to the receiver is asynchronous and not reported by SAPI-SK 1.0.
   *
   * @throws {SapiRejectedError} when the server answers `202` with `REJECTED`.
   */
  async send(input: SendDocumentInput, options: SendOptions = {}): Promise<SendDocumentResponse> {
    const body = await this.buildSendRequest(input)
    const response = await this.http.request<SendDocumentResponse>({
      method: 'POST',
      url: `${this.baseUrl}/document/send`,
      headers: {
        ...this.headers(),
        'Idempotency-Key': options.idempotencyKey ?? globalThis.crypto.randomUUID(),
      },
      body,
      signal: options.signal,
    })
    if (response.status === 'REJECTED') throw new SapiRejectedError(response)
    return response
  }

  /** `GET /document/receive`: one page of received documents, oldest first. */
  async list(
    params: ListReceivedDocumentsParams = {},
    options: CallOptions = {},
  ): Promise<ReceivedDocumentListResponse> {
    const page = await this.http.request<ReceivedDocumentListResponse>({
      method: 'GET',
      url: `${this.baseUrl}/document/receive`,
      query: { pageToken: params.pageToken, limit: params.limit, status: params.status },
      headers: this.headers(),
      signal: options.signal,
    })
    return { ...page, documents: (page.documents ?? []).map(normalizeMetadata) }
  }

  /** All received documents across pages, oldest first. */
  async *iterate(params: IterateParams = {}): AsyncGenerator<DocumentMetadata, void, undefined> {
    const { signal, ...query } = params
    let pageToken: string | undefined
    do {
      const page = await this.list({ ...query, ...(pageToken ? { pageToken } : {}) }, { signal })
      yield* page.documents
      pageToken = page.nextPageToken || undefined
    } while (pageToken)
  }

  /** `GET /document/receive/{documentId}`: metadata and the original XML. */
  async get(
    documentId: string,
    options: CallOptions = {},
  ): Promise<ReceivedDocumentDetailResponse> {
    const detail = await this.http.request<ReceivedDocumentDetailResponse>({
      method: 'GET',
      url: `${this.baseUrl}/document/receive/${encodeURIComponent(documentId)}`,
      headers: this.headers(),
      signal: options.signal,
    })
    return detail.metadata ? { ...detail, metadata: normalizeMetadata(detail.metadata) } : detail
  }

  /** `POST /document/receive/{documentId}/acknowledge`. Idempotent. */
  async acknowledge(documentId: string, options: CallOptions = {}): Promise<AcknowledgeResponse> {
    return this.http.request<AcknowledgeResponse>({
      method: 'POST',
      url: `${this.baseUrl}/document/receive/${encodeURIComponent(documentId)}/acknowledge`,
      headers: this.headers(),
      signal: options.signal,
    })
  }
}
