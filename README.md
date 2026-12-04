# @extropysk/sapi-sk

Provider-independent TypeScript client for **SAPI-SK 1.0**, the standard interface of Slovak Peppol access points ([sapi-sk.sk](https://www.sapi-sk.sk), local copy of the spec in [`spec/openapi.json`](spec/openapi.json)).

There is no provider code: any compliant access point is configured with its URL and credentials. No runtime dependencies (native `fetch` and WebCrypto), Node ≥ 22 and browsers, ESM and CJS.

```ts
import { createSapiClient } from '@extropysk/sapi-sk'

const sapi = createSapiClient({
  baseUrl: 'https://api.efaktura.sk/sapi', // root of the provider's SAPI API
  clientId: process.env.SAPI_CLIENT_ID!,
  clientSecret: process.env.SAPI_CLIENT_SECRET!,
  participantId: '0245:2020123456', // your organization (X-Peppol-Participant-Id)
})

// Send: documentTypeId, processId, sender, creationDateTime, checksum and
// Idempotency-Key are filled in.
const res = await sapi.documents.send({
  metadata: { documentId: 'FA-2026-001', receiverParticipantId: '0245:2021234567' },
  payload: ublXml,
})

// Receive: all pages, oldest first, then acknowledge.
for await (const doc of sapi.documents.iterate({ status: 'RECEIVED' })) {
  const { payload } = await sapi.documents.get(doc.documentId)
  await importInvoice(payload)
  await sapi.documents.acknowledge(doc.documentId)
}

// Integrators: another participant with the same credentials.
await sapi.participants.for('0245:2029999999').documents.list()
```

## Providers

| Provider    | `baseUrl`                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------ |
| eFaktura.sk | `https://api.efaktura.sk/sapi` (sandbox: same URL, test client, participant scheme `9915`) |
| ePošťák     | `https://epostak.sk/sapi/v1` (unverified; token endpoint may need `authUrl`)               |

Auth endpoints default to `${baseUrl}/auth/…`. Set `authUrl` if a provider issues tokens elsewhere.

## Options

| Option                                | Default                                                  |                                                          |
| ------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------- |
| `baseUrl`, `clientId`, `clientSecret` | required                                                 |                                                          |
| `participantId`                       | –                                                        | Default participant for `documents.*`                    |
| `scope`                               | –                                                        | e.g. `document:send document:receive`                    |
| `authUrl`                             | `${baseUrl}/auth`                                        |                                                          |
| `retry`                               | `{ maxRetries: 3, baseDelayMs: 500, maxDelayMs: 30000 }` | `false` disables                                         |
| `timeoutMs`                           | `30000`                                                  | per attempt                                              |
| `tokenStore`                          | in memory                                                | share tokens between processes (rotating refresh tokens) |
| `fetch`                               | `globalThis.fetch`                                       |                                                          |

## Behaviour

- **Tokens**: `client_credentials`, cached, refreshed 60 s before expiry; concurrent calls share one token request. If the provider returns a `refresh_token`, `/auth/renew` is used first, with fallback to credentials. A `401` triggers one re-authentication and repeat.
- **Retries**: only when the error says `retryable: true` (or, without a SAPI envelope, on 429/502/503/504 and network errors), exponential backoff with jitter, `Retry-After` honoured. A `Retry-After` longer than `maxDelayMs` (e.g. a 15-minute lockout) is thrown, not waited out.
- **Send is retried with the same `Idempotency-Key`**, which the spec makes safe. Pass your own key (stored with the invoice) to stay safe across process restarts.
- **Errors**: everything is a `SapiError` with `status`, `category` (`AUTH`, `VALIDATION`, `PROCESSING`, `TEMPORARY`, `PERMANENT`, `NETWORK`, `UNKNOWN`), `code`, `retryable`, `correlationId`, `details`. Error codes are provider-specific: branch on `category` / `retryable`. A `202` with `status: "REJECTED"` throws `SapiRejectedError`.
- **Participant ids** of received documents are normalized to `<scheme>:<value>` (some providers, e.g. eFaktura, send the sender as `iso6523-actorid-upis::9915:…`). `normalizeParticipantId()` is exported for your own data.
- `client.lastRateLimit` holds the latest `X-RateLimit-*` values.

## Development

```sh
yarn test:run          # unit tests (msw)
yarn test:integration  # real access point, from .env.local (see .env.example)
yarn lint
yarn build             # dist/: index.js (ESM), index.cjs, .d.ts
```

Integration tests are provider-neutral and skip without credentials. The send test runs only when `SAPI_RECEIVER_PARTICIPANT_ID` is set, because it sends a real document (free in the eFaktura sandbox).

## Known gaps in SAPI-SK 1.0

- `TokenResponse` has no `refresh_token` in the schema, though `/auth/renew` needs one (typed here as optional).
- No error code catalogue, no rate limits, no status of sent documents, no webhooks.
- The published `openapi.json` had a trailing comma (fixed in the local copy).
