# signal: signalling Worker

TL;DR: `signal/` is a TypeScript Cloudflare Worker with one SQLite-backed Durable Object (`Rendezvous`). It only sets up games of the peer-to-peer online mode (section "Terms"). It speaks wire protocol version 2 on the path `/v2/ws`. It tracks presence on 16-byte presence tokens, relays end-to-end encrypted blobs, and holds each invite in a mailbox of five write-once slots that lives 48 hours from its first write. It also issues credentials for Traversal Using Relays around NAT (TURN), a relay for players who cannot connect directly. Each credential is valid for 10 minutes, and the Worker issues at most 200 a day for the whole service. The code follows its spec as revised on 2026-12-08, since commit `2e83a27`. The spec of 2026-12-09 adds the owner's decisions D9 to D12, which still need a code change (section "Facts"): at most 10 TURN credentials in any 600 s and a revoke, a connect delay, the end of long idle and busy connections, and a relay mode `turn`, `ws` or `both` with a WebSocket relay through the Durable Object. Cloudflare runs the Worker, the Durable Object, the STUN server that `signal/wrangler.jsonc` names by default (section "Terms") and TURN on its global network. So player data, at least every player's IP address, can be processed outside the European Union (EU) (section "Data location").

## Terms

- **Peer-to-peer online mode:** the opt-in mode in which two contacts play browser to browser over WebRTC, after this Worker has set up the session. It is not the "online mode" of the root `README.md` and of [`docs/web-ui.md`](../docs/web-ui.md#the-two-modes), section "The two modes". That mode is the Spring Boot jar from `app/` with engines on the server. The spec and the ADRs 0004 to 0007 in `docs/adr/` call the peer-to-peer mode "the online mode".
- **Spec:** [`docs/plans/2026-12-06-signal-worker.spec.md`](../docs/plans/2026-12-06-signal-worker.spec.md), the contract that this Worker implements.
- **ADR:** architecture decision record, in `docs/adr/`.
- **Security argument:** [`docs/online-signalling-security-argument.md`](../docs/online-signalling-security-argument.md), the informal argument of 2026-12-08, per security goal, of how far this Worker keeps its bounds. It lists the findings that are still open.
- **Contact, invite, invite ID:** a contact is a player with whom one has finished pairing. An invite is the one-time link or QR code with which a player starts the pairing. It carries a 32-byte invite secret ([ADR 0006](../docs/adr/0006-online-crypto-suite-and-threat-model.md), sections "Invite link" and "Pairing over the mailbox"). The invite ID is 32 bytes that the client derives from the invite secret. For the Worker it is an opaque mailbox key (spec, section "Terms"). ADR 0006 calls it the mailbox ID (`mailboxId`).
- **Capability, capability verifier:** the mailbox access control of ADR 0006 (sections "Terms" and "Pairing over the mailbox"). A capability is 32 random bytes that one side of a pairing keeps and presents to write to the mailbox; the spec lets only the inviter's capability delete the mailbox. Its verifier is its SHA-256 hash; the server stores only the verifier and compares the hash of a presented capability with it.
- **SAS comparison, SAS confirmation:** terms of ADR 0006, section "Terms". A short authentication string (SAS) is a 6-digit code that each device computes during pairing. In the SAS comparison, each player types the code of the other player's device, read out in person or on a voice or video call. ADR 0006 requires it for every pairing. An SAS confirmation is a mailbox blob that tells the other device: my player typed your code correctly. A pairing writes two of them.
- **Worker:** code that Cloudflare runs in its data centres for each incoming HTTP request.
- **Durable Object, Hibernation API, workerd:** as defined in [ADR 0004](../docs/adr/0004-signalling-worker-language.md), section "Terms". In short: a Durable Object is a Cloudflare object with its own state and a single thread. The Hibernation API keeps its WebSockets open while the object is evicted from memory. workerd is the open-source runtime of Workers.
- **miniflare:** the local simulator that runs workerd for the tests. **wrangler:** Cloudflare's command-line tool; `wrangler.jsonc` is its configuration.
- **NAT, STUN, TURN:** network address translation (NAT) lets many devices share one public address, for example behind a home router. A Session Traversal Utilities for NAT (STUN) server tells a browser its public address. A TURN server relays the WebRTC traffic between two players when no direct path works. A STUN or TURN server sees the IP address of every client that uses it ([ADR 0005](../docs/adr/0005-signalling-hosting-cloudflare-vs-ionos.md), section "Terms").
- **Presence, presence token:** the Worker tells a connection which of its presence tokens at least one other connection holds right now. A presence token is 16 bytes that only two paired contacts can compute for one day in Coordinated Universal Time (UTC). For the Worker it is an opaque value (spec, sections "Terms" and "Presence, relay and the 200-token limit").
- **Connection ID, claim:** 16 bytes that an installation derives for each UTC day. A connection sends it as its first request (`claim`); the Worker then closes an older connection with the same ID (spec, section "Connection ID").
- **Dropped connection:** a connection that the server closed, for example after a binary frame or after a newer connection claimed its ID (spec, section "Close codes").
- **Phases P3, P4, P6 and P7:** steps of the plan for the peer-to-peer online mode, which the owner approved on 2026-12-06. The plan is not in this repository; the spec cites it (spec, section "Terms"). P3 builds this Worker. P4 is the transport that talks to this Worker: WebRTC connection and encrypted channel. It lives in `web/src/online/transport/` since commit `50c5316` of 2026-12-08; the spec calls it "the web client". P6 is the user interface, including the consent screen ([ADR 0006](../docs/adr/0006-online-crypto-suite-and-threat-model.md), section "Consequences", bullets on P6). P7 provisions and deploys the Worker from the owner's separate infrastructure repository (spec, section "Non-goals").
- **IP pseudonym:** `HMAC-SHA-256(RL_PEPPER, normalised IP)`, truncated to 16 bytes. A hash-based message authentication code (HMAC) mixes the secret `RL_PEPPER` into the hash, and IP is the client's Internet Protocol (IP) address. `signal/src/ip.ts` normalises the address: an IPv4 address stays as it is, and an IPv4-mapped IPv6 address becomes its IPv4 address. Any other IPv6 address becomes its first 64 bits (its `/64` prefix). Anything that is not an address, for example in a request that did not come through Cloudflare's edge, becomes the shared key `unknown`. The limits per client address in this code use the pseudonym as key, never the IP.

## Facts

- Contract: the spec, with wire protocol version 2 on `/v2/ws`, its limits and the acceptance criteria 1 to 65 in section "Done looks like". Criteria 1 to 25 and 27 to 49 are tests in `signal/test/`. Most `describe` names carry the criterion number; criteria 27 to 32 are the first six `describe` blocks of `signal/test/workers/abuse.test.ts`, in this order, and criteria 46 and 47 are the tests of findings F-B1 and F-B3 in `signal/test/workers/review-findings.test.ts`. Criteria 51 to 64 wait for the code of the revision of 2026-12-09. Criteria 26, 50 and 65 belong to phase P4. Criteria 43 to 49 come with the code change of the next item.
- Not yet matching the spec of 2026-12-09: the spec, section "Code that must still follow", lists the places. In short: `hello` has no `relay` and no `wait`; there is no connect delay, long idle timeout, traffic limit, credential window, revoke or WebSocket relay; `RELAY_MODE` is missing from `signal/wrangler.jsonc`. The change must come before the transport of phase P4 relies on these parts and before the first `wrangler deploy` from `signal/`.
- Test state, run on 2026-12-09 in `signal/` with `devenv shell -- npx vitest run`: 639 tests in 33 files, all passed. The former red tests of findings F-B1, F-B2 and F-B3 now pass in `signal/test/workers/review-findings.test.ts`.
- Message types and validators: `signal/src/protocol.ts`. It is pure (no Cloudflare imports), so that the web client can import it in phase P4. No file in `web/` imports it yet.
- Language decision: [ADR 0004](../docs/adr/0004-signalling-worker-language.md). Hosting: [ADR 0005](../docs/adr/0005-signalling-hosting-cloudflare-vs-ionos.md), accepted on 2026-12-06 (option 1, Cloudflare).
- Sharding: every connection goes to one Durable Object, named `v2` (`rendezvousStub` in `signal/src/rendezvous.ts`), as the spec requires (section "Decided", row "Sharding"). The global limits rely on it: the daily TURN budget, the mailbox cap, the connection caps, the shared bucket per IP pseudonym and the replacement by a claim.
- Files:
  - `signal/src/index.ts`: HTTP routing, Origin allow-list, connect limit per IP pseudonym.
  - `signal/src/ip.ts`: normalised IP and IP pseudonym.
  - `signal/src/rendezvous.ts`: the Durable Object with the Hibernation API; presence, relay, claim, mailbox and counters.
  - `signal/src/protocol.ts`: message types and validators.
  - `signal/src/limits.ts`: token bucket and server limits.
  - `signal/src/turn.ts`: request to Cloudflare's TURN credential API, with an injectable `fetch` for the tests. The spec of 2026-12-09 adds the revoke request here.
  - `signal/fuzz/`: the fuzz harness for the pure modules ([`signal/fuzz/README.md`](fuzz/README.md)).
- `signal/spike-teavm/` is the throwaway spike of ADR 0004. Product code does not use it.

## Run

From the repository root. Each command starts its own devenv shell. devenv is the Nix-based developer environment of this repository. It provides Node and npm, and the root `README.md` requires it:

```sh
cd signal
devenv shell -- npm ci --ignore-scripts
devenv shell -- npm test
devenv shell -- npm run typecheck
```

Use the npm of devenv (11.19.0, `npm --version` on 2026-12-06). The key `min-release-age=14` in `signal/.npmrc` refuses package versions younger than 14 days. It needs npm 11.10 or newer, and an older npm ignores it silently (`docs/supply-chain.md`, "Limits").

- `npm test` runs two Vitest projects: `pure` in Node and `workers` in workerd. The tests need no network, because they mock the TURN API. To run one project: `devenv shell -- npx vitest run --project pure`. The committed fuzz corpus runs in `pure`, through `signal/test/pure/fuzz-regression.test.ts`.
- `npm run typecheck` checks `tsconfig.json` (Workers code) and `tsconfig.node.json` (pure code).
- Fuzz harness: `devenv shell -- fuzz/build.sh` bundles the pure modules, and `devenv shell -- fuzz/run.sh parseRaw 90 1` fuzzes one target for 90 s with random seed 1. Targets, corpus and oracles: [`signal/fuzz/README.md`](fuzz/README.md).

## Configuration

The Worker expects the bindings below. For deployment, the owner's infrastructure repository provisions them (phase P7). `signal/wrangler.jsonc` holds the rate limits (20, 5 and 10 per 60 s), `observability.enabled = false`, `workers_dev = false`, `preview_urls = false` and Cloudflare's STUN URL. Its rate-limit namespace IDs are placeholders, and it holds no route and no secret. The committed `ALLOWED_ORIGINS` is empty, so that a deploy without the values of phase P7 refuses every upgrade (spec, section "Decided", row "Committed defaults"). The spec of 2026-12-09 adds the variable `RELAY_MODE`, committed as `turn`; on 2026-12-09 the file does not have it yet. The tests set their own values in `signal/vitest.config.ts`.

| Name | Kind | Meaning |
|---|---|---|
| `RENDEZVOUS` | Durable Object binding | the class `Rendezvous` |
| `RL_CONNECT`, `RL_TURN`, `RL_MAILBOX` | rate limiters | limits per IP pseudonym for upgrades, TURN requests, and mailbox writes and deletes (spec, section "Rate limits") |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` | secrets | key ID and API token of the Cloudflare TURN key |
| `RL_PEPPER` | secret | HMAC key of the IP pseudonym |
| `ALLOWED_ORIGINS` | variable | comma-separated origins that may open a WebSocket |
| `STUN_URLS` | variable | comma-separated STUN server URLs that the `hello` frame sends to the client; `hello` is the first frame after the upgrade (spec, section "Server to client") |
| `RELAY_MODE` | variable | `turn`, `ws` or `both`: the relay that the service offers, announced in `hello`; any other value refuses every upgrade with 500 (spec, section "Relay mode and the WebSocket relay"). Not in the code on 2026-12-09 |

## Privacy invariants

Each invariant is a test. The numbers are the acceptance criteria of the spec, section "Done looks like".

- The Worker reads `CF-Connecting-IP` only to compute the IP pseudonym. It forwards the upgrade to the Durable Object without `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP` and `True-Client-IP`, and adds the header `X-Ip-Pseudonym` (criterion 20). The test "the pseudonym is HMAC-SHA-256(RL_PEPPER, IP), truncated to 16 bytes" in `signal/test/workers/privacy.test.ts` checks the value of the header.
- No raw IP in storage, attachment, frame or HTTP response (criterion 20), and no log (criterion 21). Storage holds two tables. `mailbox` has one row per mailbox: the invite ID, the expiry, the verifiers `vA` and `vB`, and the five slots as bytes. `counters` holds numbers under two kinds of key: under `mailbox` the number of mailbox rows, under `daily/turn/<UTC day>` the number of TURN credentials issued on that day. Storage holds no token, IP, pseudonym, connection ID or capability. The spec of 2026-12-09 adds the issue times of the TURN credentials of the last 600 s, numbers only, and keeps credential user names and the byte counts of the WebSocket relay out of storage. The test "the storage holds the mailbox rows and the counters, no KV entry, and the counters hold numbers only" in `signal/test/workers/mailbox.test.ts` checks the tables, the counter keys and that the key-value (KV) storage is empty.
- The attachment of a connection holds its IP pseudonym, its tokens, its connection ID, the dropped mark, the number of its `rate_limited` replies and the time of its last frame (`Attachment` in `signal/src/rendezvous.ts`). The spec of 2026-12-09 adds the end of the connect delay, the traffic count, the user names of the credentials that the connection requested, and the records of its rooms.
- `observability.enabled = false`, `workers_dev = false` and `preview_urls = false` in `signal/wrangler.jsonc`, and no `console.` call in `signal/src/` (criterion 21). Whether `observability.enabled = false` alone turns off every log on the Cloudflare edge is check P7-1 of the spec.
- The only outbound request goes to Cloudflare's TURN credential API (`generate-ice-servers`; spec, section "Terms", "TURN provider") (criteria 12 to 14 and 21). The spec of 2026-12-09 adds a revoke request to the same host, with the user name of a credential that the provider issued (criterion 57). Errors carry codes only, never upstream text, the API token or the key ID (criteria 13 and 14).
- Missing `RL_PEPPER` gives 500 on upgrade. A rate limiter that is missing or throws refuses the action (criteria 22 and 23).

## Data location

Section "Cloudflare: data location and IP handling" of [ADR 0005](../docs/adr/0005-signalling-hosting-cloudflare-vs-ionos.md) is the source of the first three items.

- **Worker and TURN:** the Worker runs in the Cloudflare location nearest each client, and TURN allocations sit in the nearest data centre. In relay mode `ws` the relayed games pass the Durable Object, in the location of the next item. Neither is pinned to the EU on a self-serve plan. A self-serve plan is any Cloudflare plan without an Enterprise contract, the free plan included (bullets "Contract" and "EU options").
- **STUN:** `STUN_URLS` in `signal/wrangler.jsonc` names `stun.cloudflare.com`. Phase P7 sets the deployed value; nothing in this repository fixes it. With a Cloudflare STUN server, every player's IP address goes to Cloudflare, also when no TURN is used (bullet "STUN").
- **Cloudflare's edge:** Cloudflare processes every client IP address at its edge, outside this code. Its privacy policy (effective 2025-11-04, read 2026-12-06) states no retention period for it (bullet "IP addresses"; spec, section "Privacy constraints", Limits).
- **Durable Object:** in phase P3 it runs without a jurisdiction (section "Decision: jurisdiction of the Durable Object"). So the stored mailbox and counters can sit in any Cloudflare location, also outside the EU. This is an inference from the ADR section, which says that only the jurisdiction `eu` keeps a Durable Object in the EU.
- **Deleted data:** Cloudflare's point-in-time recovery can restore the database of a SQLite-backed Durable Object to any moment of the past 30 days. It is on by default, and no setting to turn it off was found (Cloudflare docs and blog, read 2026-12-08; [ADR 0007](../docs/adr/0007-online-consent-and-privacy-notice.md), row D6). So a mailbox that the Worker deleted stays restorable for the owner's account for up to 30 days.

## Rule: the consent screen warns about processing outside the EU

The consent screen of phase P6 shows the warning before a player opts in to the peer-to-peer online mode. It warns that the player's IP address goes to Cloudflare's global network and can be processed outside the EU. Without consent the client sends no request to this Worker (spec, section "Non-goals"). [ADR 0007](../docs/adr/0007-online-consent-and-privacy-notice.md), status "proposed", drafts the consent texts in layers. Its first layer, text W-CONSENT, carries the warning. The warning need not list the five items of section "Data location" one by one. ADR 0007 puts the details into its second layer, text W-DETAILS, and into the privacy notice page. W-DETAILS lists what goes to the game server (this Worker), to STUN and to TURN. It covers storage too: "the server keeps encrypted pairing data for at most 49 hours", Cloudflare's backups can bring them back for up to 30 days after that, and "Cloudflare does not say how long it keeps IP addresses". The 49 hours are the mailbox lifetime of the spec, 48 hours from the first write, plus the clean-up within 1 hour (spec, section "Invite mailbox"; ADR 0007, row D6).

- Origin: the owner's decision of 2026-12-06, when the owner accepted option 1 of ADR 0005; this README records it. ADR 0005, section "Consequences", says: "The consent text warns that processing is global and also takes place outside the EU, and that IP addresses are processed and possibly stored."
- Rationale: the player decides with knowledge of where the data goes, before any of it leaves the browser. The IP address reaches Cloudflare in the first three items of section "Data location"; the Durable Object stores only encrypted pairing data and counters, no IP address. So one warning about the IP address covers the data that every player sends. The first screen stays short, and the most surprising fact comes first (ADR 0007, section "Design rules", rule 4).
- Limits: this rule covers only the data flows of this Worker and of Cloudflare. ADR 0007 decides the wording and when the app shows the texts again. ADR 0007 is not legal advice; it lists points for a lawyer.

## Decision: jurisdiction of the Durable Object

In phase P3 the Durable Object runs without a jurisdiction. At the first deployment on the Cloudflare edge, phase P7 tries the jurisdiction `eu` on the Workers Free plan. If the free plan accepts it, P7 uses it; ADR 0005 requires this in section "Requirements for P7", condition 4. If not, the Durable Object stays without a jurisdiction. In both cases P7 records the result in this README. Using the jurisdiction needs a change to `rendezvousStub` in `signal/src/rendezvous.ts`, which today calls `env.RENDEZVOUS.idFromName("v2")` without one. With or without it, the service does not promise that data stays in the EU. That part has the status: decided by delegation 2026-12-06, revisit after the first tests (ADR 0005, section "Decided items", item 2). For it, the first tests are the first deployments on the Cloudflare edge in phase P7.

- Origin: ADR 0005, condition 4, reads: "Durable Objects in the jurisdiction `eu`, if the Workers Free plan allows it (unconfirmed)." The spec, section "Decided", row "DO jurisdiction" (DO: Durable Object), decides "none in phase P3", because local workerd does not accept one. The same row says that it becomes `eu` if the free plan accepts `eu` on the Cloudflare edge. Condition 4 tells P7 to record that result in this README. On 2026-12-06 the owner accepted option 1 and handed each remaining open question to the developers: make a good guess and test it in the first versions. "No EU-only promise" is that guess for the question "Promise EU-only processing?".
- Rationale: workerd does not accept a jurisdiction. Phase P3 builds and tests the Worker only in local workerd. So the Worker of phase P3 cannot use a jurisdiction, and no local test could cover one. In local workerd, `env.RENDEZVOUS.jurisdiction("eu")` throws "Jurisdiction restrictions are not implemented in workerd" (workerd 1.20261119.1 with wrangler 4.166.0, 2026-12-06). Whether the free plan accepts it is unconfirmed (ADR 0005, bullet "EU options"). Condition 4 keeps the stored mailbox in the EU where the platform allows it. An EU-only promise could not hold even then: with the jurisdiction, the Worker, STUN and TURN stay global (ADR 0005, bullet "EU options").
- Limits: the jurisdiction covers only the Durable Object, that is, the stored mailbox and counters. It does not cover the IP addresses that the Worker, STUN, TURN and Cloudflare's edge process (section "Data location"). The owner may reopen the delegated decision at any time (ADR 0005, section "Decided items", "Limits").

## Measured and not measured

- Tests ran in local workerd (miniflare) only (section "Facts", item "Test state"). Nothing was run on the Cloudflare edge.
- Checks for phase P7 (spec, section "Checks for phase P7"): P7-1 (logs), P7-2 (billing of the exact ping), P7-3 (a client that never answers the Close frame), P7-4 (deployed values) and P7-5 (whether a revoke ends a running TURN allocation) have not run. P7 records each result here, with its date.
- Test package: `@cloudflare/vitest-plugin` 1.9.0 replaces `@cloudflare/vitest-pool-workers`. npm marks the old package deprecated: "has been renamed to @cloudflare/vitest-plugin" (`npm view`, 2026-12-06).
- `ws`: `npm audit` on 2026-12-06 reported 4 high findings, all from `ws` 8.0.0 to 8.22.2 (GHSA-37g9-w4hg-h9qr, memory exhaustion through unbounded pong responses). `ws` comes in through miniflare, under wrangler and `@cloudflare/vitest-plugin`; all of them are dev dependencies for local runs and tests. `signal/package.json` overrides `ws` to 8.23.0, as `docs/supply-chain.md`, section "Overrides for security fixes", prescribes, and `signal/package-lock.json` holds `ws` 8.23.0 (both read 2026-12-08). `npm audit` was not run again, because it sends the dependency list to the npm registry, which the owner has not approved for this work (security argument, question 20).
- The supply-chain policy covers `signal/` through the spec, section "Decided", row "Package". The table "What the policy covers" in `docs/supply-chain.md` names `signal/` and `signal/spike-teavm/worker/` since 2026-12-09, and `.github/dependabot.yml` has an npm entry for `/signal` with a cooldown of 14 days since commit `a25ccd4`.
- Criterion 26 (`web/` type-checks an import of `signal/src/protocol.ts`) belongs to phase P4 and was not run.

## Open work

- **The change of 2026-12-09.** The spec, section "Code that must still follow", lists what `signal/src/`, `signal/wrangler.jsonc`, `signal/vitest.config.ts` and `signal/test/` still need for the owner's decisions D9 to D12. Do it before the transport of phase P4 relies on these parts and before the first `wrangler deploy` from `signal/`. Then update section "Facts" of this README and delete this item.
- **Checks on the edge.** Phase P7 runs the checks P7-1 to P7-5 of the spec before the online mode goes live and records them in section "Measured and not measured".
