# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

`@extropysk/sapi-sk` is a provider-independent TypeScript client for SAPI-SK 1.0, the standard API of Slovak Peppol access points. There is no provider-specific code: any compliant access point is configured with `baseUrl`, `clientId`, `clientSecret` and `participantId`. The normative OpenAPI document is in `spec/openapi.json` (copy of https://www.sapi-sk.sk/openapi.json with a trailing comma fixed). Integration tests are verified against eFaktura.sk and ePošťák (sandbox `https://dev.epostak.sk/sapi/v1`).

## Commands

- **Build**: `yarn build` (tsc typecheck, then Vite library build: ESM + CJS + .d.ts)
- **Lint**: `yarn lint`
- **Format**: `yarn format`
- **Test**: `yarn test` (watch) / `yarn test:run` — unit tests with msw, no network
- **Integration**: `yarn test:integration` — needs `SAPI_*` vars in `.env.local` (see `.env.example`); skipped without them. The send test runs only when `SAPI_RECEIVER_PARTICIPANT_ID` is set, because it sends a real document (free in the eFaktura and ePošťák sandboxes).

## Architecture

- `client.ts` — `createSapiClient` / `SapiClient`: wires config, `HttpClient` and the APIs; `participant(id)`, `lastRateLimit`.
- `http.ts` — `HttpClient`: the client's single transport, bound to `baseUrl` and shared by `AuthApi` and `DocumentsApi`; APIs pass only a relative `path` (`/auth/token`, `/document/send`). Takes only `TransportOptions` (fetch, retry, timeout); defines `CallOptions` (`signal`) shared by all API methods. Gets a `getToken` callback (`options => auth.getAccessToken(options)`): Bearer header, and after a 401 one retry with `rejectedToken` set; the token endpoints (`/auth/token`, `/auth/renew`, `/auth/revoke`) opt out with `bearer: false`. Handles JSON, timeout, retries (only when the SAPI error says `retryable`, exponential backoff + jitter, `Retry-After`).
- `api/` — public API surface: `auth.ts` (`AuthApi`: `client_credentials` token cache (key: base URL, client id, scope) with single-flight: the shared request runs without any caller's signal, each caller waits with its own; renew via `/auth/renew` when the provider returns a `refresh_token` with fallback to credentials, status, revoke; `getAccessToken({ rejectedToken })` replaces a token the server refused) and `documents.ts` (`DocumentsApi`: send with metadata defaults, checksum and `Idempotency-Key`; list/iterate (cursor), get, acknowledge; participant ids of received documents normalized).
- `utils/` — helpers: `tokenStore.ts` (pluggable token cache), `peppol.ts` (BIS 3.0 identifiers, participant id helpers), `checksum.ts` (SHA-256), `http.ts` (query string, rate-limit headers, sleep, timeouts, abortable waits, `Retry-After`, body parsing).
- `errors.ts` — `SapiError` (category/code/retryable/correlationId), `SapiRejectedError` for `202 REJECTED`.
- `config.ts` — option validation and defaults. `types.ts` — wire types from the OpenAPI spec.

## Conventions

- Stay within the SAPI-SK standard; provider differences go into options (`baseUrl`, `scope`), never provider branches.
- No runtime dependencies (native `fetch`, WebCrypto). Relative imports use `.js` extensions (needed by NodeNext consumers of the .d.ts).
- Error codes are provider-specific: logic branches on `category` / `retryable`, not on `code`.
- Commits follow Conventional Commits; semantic-release publishes from `main`.
