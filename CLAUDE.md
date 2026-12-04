# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

`@extropysk/sapi-sk` is a provider-independent TypeScript client for SAPI-SK 1.0, the standard API of Slovak Peppol access points. There is no provider-specific code: any compliant access point is configured with `baseUrl`, `clientId`, `clientSecret` and `participantId`. The normative OpenAPI document is in `spec/openapi.json` (copy of https://www.sapi-sk.sk/openapi.json with a trailing comma fixed). Integration tests run against eFaktura.sk.

## Commands

- **Build**: `yarn build` (tsc typecheck, then Vite library build: ESM + CJS + .d.ts)
- **Lint**: `yarn lint`
- **Format**: `yarn format`
- **Test**: `yarn test` (watch) / `yarn test:run` — unit tests with msw, no network
- **Integration**: `yarn test:integration` — needs `SAPI_*` vars in `.env.local` (see `.env.example`); skipped without them. The send test runs only when `SAPI_RECEIVER_PARTICIPANT_ID` is set, because it sends a real document (free in the eFaktura sandbox).

## Architecture

- `client.ts` — `createSapiClient` / `SapiClient`: wires config, `HttpClient`, `TokenManager` and the APIs; `participants.for(id)`, `lastRateLimit`.
- `http.ts` — `HttpClient`: takes a relative `path` (against `baseUrl`, or `authUrl` with `base: 'auth'`), auth header, JSON, timeout, retries (only when the SAPI error says `retryable`, exponential backoff + jitter, `Retry-After`), one re-auth on 401.
- `api/` — public API surface: `auth.ts` (`AuthApi`: token, status, revoke) and `documents.ts` (`DocumentsApi`: send with metadata defaults, checksum and `Idempotency-Key`; list/iterate (cursor), get, acknowledge; participant ids of received documents normalized).
- `auth/` — `tokenManager.ts`: `client_credentials` token cache with single-flight; uses `/auth/renew` when the provider returns a `refresh_token`, falls back to credentials. `tokenStore.ts` makes the cache pluggable.
- `utils/` — helpers: `peppol.ts` (BIS 3.0 identifiers, participant id helpers), `checksum.ts` (SHA-256), `http.ts` (query string, rate-limit headers, sleep, timeouts, body parsing).
- `errors.ts` — `SapiError` (category/code/retryable/correlationId), `SapiRejectedError` for `202 REJECTED`.
- `config.ts` — option validation and defaults. `types.ts` — wire types from the OpenAPI spec.

## Conventions

- Stay within the SAPI-SK standard; provider differences go into options (`baseUrl`, `authUrl`), never provider branches.
- No runtime dependencies (native `fetch`, WebCrypto). Relative imports use `.js` extensions (needed by NodeNext consumers of the .d.ts).
- Error codes are provider-specific: logic branches on `category` / `retryable`, not on `code`.
- Commits follow Conventional Commits; semantic-release publishes from `main`.
