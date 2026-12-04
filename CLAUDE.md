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

- `client.ts` — `createSapiClient` / `SapiClient`: `auth`, `documents`, `participants.for(id)`, `lastRateLimit`.
- `http.ts` — fetch wrapper: auth header, JSON, timeout, retries (only when the SAPI error says `retryable`, exponential backoff + jitter, `Retry-After`), one re-auth on 401.
- `auth/tokenManager.ts` — `client_credentials` token cache with single-flight; uses `/auth/renew` when the provider returns a `refresh_token`, falls back to credentials. `auth/tokenStore.ts` makes the cache pluggable.
- `documents.ts` — send (fills metadata defaults, checksum, `Idempotency-Key`), list/iterate (cursor), get, acknowledge.
- `errors.ts` — `SapiError` (category/code/retryable/correlationId), `SapiRejectedError` for `202 REJECTED`.
- `types.ts` — wire types from the OpenAPI spec. `peppol.ts` — BIS 3.0 identifiers, participant id helpers.

## Conventions

- Stay within the SAPI-SK standard; provider differences go into options (`baseUrl`, `authUrl`), never provider branches.
- No runtime dependencies (native `fetch`, WebCrypto). Relative imports use `.js` extensions (needed by NodeNext consumers of the .d.ts).
- Error codes are provider-specific: logic branches on `category` / `retryable`, not on `code`.
- Commits follow Conventional Commits; semantic-release publishes from `main`.
