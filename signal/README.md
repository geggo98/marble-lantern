<!-- STATUS: facts only, input for a writer. Written by a Sonnet-class step, which the skill technical-writing
     does not allow to write texts for people. Needs a pass by an Opus or Sol class writer and a cold review. -->

# signal: signalling Worker

TL;DR: TypeScript Cloudflare Worker with one SQLite-backed Durable Object (`Rendezvous`). It sets up online games only: presence, relay of end-to-end encrypted blobs, invite mailbox (24 hours), TURN credentials (10 minutes, 1,000 a day).

## Facts

- Contract: `docs/plans/2026-12-06-signal-worker.spec.md` (wire protocol version 1, limits, acceptance criteria 1 to 26). Message types and validators: `src/protocol.ts` (pure, no Cloudflare imports; the web client imports it).
- Language decision: `docs/adr/0004-signalling-worker-language.md`. Hosting decision: `docs/adr/0005-signalling-hosting-cloudflare-vs-ionos.md`.
- Files: `src/index.ts` (HTTP routing, Origin allow-list, per-IP connect limit), `src/rendezvous.ts` (Durable Object, Hibernation API), `src/protocol.ts`, `src/limits.ts` (token bucket and server limits), `src/turn.ts` (credential request, injectable fetch).
- `signal/spike-teavm/` is the throwaway spike of ADR 0004. Product code does not use it.

## Run

Use the Node of devenv (npm 11.10 or newer, for `min-release-age`). Install without scripts: `npm ci --ignore-scripts`.

- Tests: `npm test` (project `pure` in Node, project `workers` in workerd; no network access). One project: `npx vitest run --project pure`.
- Types: `npm run typecheck` (`tsconfig.json` for Workers code, `tsconfig.node.json` for pure code).
- Bindings and secrets the Worker expects (phase P7 provisions them): Durable Object `RENDEZVOUS`; rate limiters `RL_CONNECT`, `RL_TURN`, `RL_MAILBOX`; secrets `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`, `RL_PEPPER`; variables `ALLOWED_ORIGINS` (comma-separated origins), `STUN_URLS` (comma-separated). `wrangler.jsonc` holds placeholders only.

## Privacy invariants

Each is a test (spec, criteria 20 and 21).

- The Worker reads `CF-Connecting-IP` only to compute `HMAC-SHA-256(RL_PEPPER, IP)` truncated to 16 bytes. It forwards the upgrade to the Durable Object without the four IP headers and adds the pseudonym header.
- No raw IP in storage, attachment, frame, response or log. Only the mailbox is stored (invite ID, blob, expiry).
- `observability.enabled = false`; no `console.` call in `src/`.
- No outbound request except to the TURN API. Errors carry codes only, never upstream text, the API token or the key ID.
- Missing `RL_PEPPER` gives 500 on upgrade. A rate limiter that is missing or throws refuses the action.

## Measured and not measured

- Tests ran in local workerd (miniflare) only. Nothing was run on the Cloudflare edge.
- DO jurisdiction `eu`: `env.RENDEZVOUS.jurisdiction("eu")` throws "Jurisdiction restrictions are not implemented in workerd" locally, so it is not used. Whether the free plan accepts it is unconfirmed.
- Sharding: one Durable Object named `v1` serves all connections.
- Test package: `@cloudflare/vitest-plugin` 1.9.0 replaces `@cloudflare/vitest-pool-workers`, which npm marks deprecated and renamed. `npm audit` reports high findings in transitive dev dependencies of wrangler and miniflare (sharp, undici, ws); no override was added (`docs/supply-chain.md`).
- Criterion 26 (web type-check of `src/protocol.ts`) belongs to phase P4 and was not run.
