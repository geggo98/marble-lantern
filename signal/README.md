# signal: signalling Worker

TL;DR: `signal/` is a TypeScript Cloudflare Worker with one SQLite-backed Durable Object (`Rendezvous`). It only sets up games of the peer-to-peer online mode (section "Terms"). It tracks presence, relays end-to-end encrypted blobs and holds invites in a mailbox, up to 4 blobs per invite and 24 hours per blob. It also issues credentials for Traversal Using Relays around NAT (TURN), a relay for players who cannot connect directly. Each credential is valid for 10 minutes, and the Worker issues at most 1,000 a day. The Worker follows its spec of 2026-12-06, except for the mailbox (section "Facts") and the name of its test package (section "Measured and not measured"). The spec now asks for 8 blobs per invite and one expiry 48 hours after the first blob; the code must follow. The Worker also does not match architecture decision record (ADR) 0006 yet and must change before the web client connects to it (section "Facts"). Cloudflare runs the Worker, the Durable Object, the STUN server that `signal/wrangler.jsonc` names by default (section "Terms") and TURN on its global network. So player data, at least every player's IP address, can be processed outside the European Union (EU) (section "Data location").

## Terms

- **Peer-to-peer online mode:** the opt-in mode in which two contacts play browser to browser over WebRTC, after this Worker has set up the session. It is not the "online mode" of the root `README.md` and of [`docs/web-ui.md`](../docs/web-ui.md#the-two-modes), section "The two modes". That mode is the Spring Boot jar from `app/` with engines on the server. The spec and the ADRs 0004 to 0007 in `docs/adr/` call the peer-to-peer mode "the online mode".
- **Spec:** [`docs/plans/2026-12-06-signal-worker.spec.md`](../docs/plans/2026-12-06-signal-worker.spec.md), the contract that this Worker implements. ADR 0006 requires changes to it (section "Facts").
- **Contact, invite, invite ID:** a contact is a player with whom one has finished pairing. An invite is the one-time link or QR code with which a player starts the pairing. It carries a 32-byte invite secret ([ADR 0006](../docs/adr/0006-online-crypto-suite-and-threat-model.md), sections "Invite link" and "Pairing over the mailbox"). The invite ID is 32 bytes that the client derives from the invite secret. For the Worker it is an opaque mailbox key (spec, section "Terms"). ADR 0006 calls it the mailbox ID (`mailboxId`).
- **Capability, capability verifier:** mailbox access control of ADR 0006 (sections "Terms" and "Pairing over the mailbox"), which this Worker does not implement yet. A capability is 32 random bytes that one side of a pairing keeps and presents to write to the mailbox or to delete it. Its verifier is its SHA-256 hash; the server stores only the verifier and compares the hash of a presented capability with it.
- **SAS comparison, SAS confirmation:** terms of ADR 0006, section "Terms". A short authentication string (SAS) is a 6-digit code that each device computes during pairing. In the SAS comparison, each player types the code of the other player's device, read out in person or on a voice or video call. ADR 0006 requires it for every pairing. An SAS confirmation is a mailbox blob that tells the other device: my player typed your code correctly. A pairing writes two of them.
- **Worker:** code that Cloudflare runs in its data centres for each incoming HTTP request.
- **Durable Object, Hibernation API, workerd:** as defined in [ADR 0004](../docs/adr/0004-signalling-worker-language.md), section "Terms". In short: a Durable Object is a Cloudflare object with its own state and a single thread. The Hibernation API keeps its WebSockets open while the object is evicted from memory. workerd is the open-source runtime of Workers.
- **miniflare:** the local simulator that runs workerd for the tests. **wrangler:** Cloudflare's command-line tool; `wrangler.jsonc` is its configuration.
- **NAT, STUN, TURN:** network address translation (NAT) lets many devices share one public address, for example behind a home router. A Session Traversal Utilities for NAT (STUN) server tells a browser its public address. A TURN server relays the WebRTC traffic between two players when no direct path works. A STUN or TURN server sees the IP address of every client that uses it ([ADR 0005](../docs/adr/0005-signalling-hosting-cloudflare-vs-ionos.md), section "Terms").
- **Presence:** the Worker tells a connection which of its rendezvous tokens at least one other connection holds right now. A rendezvous token is 32 bytes that only two paired contacts can compute. For the Worker it is an opaque value (spec, sections "Terms" and "Presence, relay and the 200-token limit"). ADR 0006 calls it a presence token and makes it 16 bytes (section "Facts").
- **Phases P3, P4, P6 and P7:** steps of the plan for the peer-to-peer online mode, which the owner approved on 2026-12-06. The plan is not in this repository; the spec cites it (spec, section "Terms"). P3 builds this Worker. P4 is the transport that talks to this Worker: WebRTC connection and encrypted channel. The plan puts it in `web/src/online/transport/`, which does not exist yet; the spec calls it "the web client". P6 is the user interface, including the consent screen ([ADR 0006](../docs/adr/0006-online-crypto-suite-and-threat-model.md), section "Consequences", bullets on P6). P7 provisions and deploys the Worker from the owner's separate infrastructure repository (spec, section "Non-goals").
- **IP pseudonym:** `HMAC-SHA-256(RL_PEPPER, normalised IP)`, truncated to 16 bytes. A hash-based message authentication code (HMAC) mixes the secret `RL_PEPPER` into the hash, and IP is the client's Internet Protocol (IP) address. `signal/src/ip.ts` normalises the address: an IPv4 address stays as it is, and an IPv4-mapped IPv6 address becomes its IPv4 address. Any other IPv6 address becomes its first 64 bits (its `/64` prefix). Anything that is not an address, for example in a request that did not come through Cloudflare's edge, becomes the shared key `unknown`. The limits per client address in this code use the pseudonym as key, never the IP.

## Facts

- Contract: the spec (wire protocol version 1, limits, acceptance criteria 1 to 33 in section "Done looks like"). Criteria 1 to 25 and 27 to 33 are tests in `signal/test/`; criterion 26 belongs to phase P4. The `describe` names of the tests for criteria 1 to 25 carry the criterion number. Criteria 27 to 32 are the six `describe` blocks of `signal/test/workers/abuse.test.ts`, in this order. Criterion 33 is the two `describe` blocks "mailbox cost" in `signal/test/workers/mailbox.test.ts`.
- Not yet matching the spec: the mailbox. The spec, section "Changes of 2026-12-06", says: "The Worker in `signal/src/` was built before these changes; its mailbox constants (4 blobs, 24 hours per blob) must follow." Criteria 9 and 10 now ask for 8 blobs per invite ID. All blobs of an invite ID share one expiry, 48 hours after the first `put`. The code still has `MAILBOX_PER_INVITE = 4` and `MAILBOX_TTL_MS = 86_400_000` (24 hours) in `signal/src/limits.ts`. `mailbox.put` in `signal/src/rendezvous.ts` sets the expiry of each blob from its own `put`. The tests for criteria 9 and 10 in `signal/test/workers/mailbox.test.ts` check the earlier wording of the criteria. Their names contain "4 puts succeed, the 5th gives mailbox_full" and "expiry after 24 h". They pass against the code and do not test the current spec. The same file defines `const DAY = 86_400_000` as the 24-hour blob lifetime. The test for criterion 10 and both "mailbox cost" blocks (criterion 33) use it, for example `expect(seen[0]).toBe(t0 + DAY + MAILBOX_CLEANUP_SLACK_MS)`. These tests will fail when `MAILBOX_TTL_MS` becomes 48 hours, because they expect rows to expire after 24 hours (inferred from the code on 2026-12-06, not run; section "Open work").
- Not yet matching [ADR 0006](../docs/adr/0006-online-crypto-suite-and-threat-model.md): this Worker and the spec were written before ADR 0006, which the owner accepted on 2026-12-06. The spec then took over the owner decisions of 2026-12-06 on the plan and the mailbox, "not the rest" (ADR 0006, section "Consequences", bullet "Other documents must follow"). The bullet lists these decisions: "Free plan first, enough mailbox room for the two SAS confirmations, 48-hour lifetime". The same bullet says: "P3 must match this ADR before P4 connects to it." The differences:

  | Item | This Worker | Spec | ADR 0006 |
  |---|---|---|---|
  | Mailbox | up to 4 blobs per invite ID, append-only, no deletion | up to 8 blobs per invite ID, append-only, no deletion | five write-once slots guarded by capability verifiers (section "Terms"), deletion on request |
  | Mailbox lifetime | 24 hours after each `put` | 48 hours after the first `put` | 48 hours after the first write |
  | Presence token | 32 bytes; a 16-byte token gets `bad_request` | 32 bytes | 16 bytes |
  | Tokens per connection | at most 200 | at most 200 | 100 contacts need "the limit of 400 tokens per connection" (section "Pair keys and presence tokens"); 200 tokens allow only 96 contacts, 400 allow 200 (section "Consequences") |
  | Connection ID | none | none | one per installation and day in Coordinated Universal Time (UTC); the server may close an older connection with the same ID |

  A revised spec and code for phase P3 close these differences. Until then the web client of phase P4 cannot use this Worker.
- Message types and validators: `signal/src/protocol.ts`. It is pure (no Cloudflare imports), so that the web client can import it in phase P4. No file in `web/` imports it yet.
- Language decision: [ADR 0004](../docs/adr/0004-signalling-worker-language.md). Hosting: [ADR 0005](../docs/adr/0005-signalling-hosting-cloudflare-vs-ionos.md), accepted on 2026-12-06 (option 1, Cloudflare).
- Sharding: every connection goes to one Durable Object, named `v1` (`rendezvousStub` in `signal/src/rendezvous.ts`; the spec allows one shard for version 1, section "Left to the builder"). The code gives no reason for the name. It matches protocol version 1 and the path `/v1/ws`, but nothing in the code ties the two together.
- Files:
  - `signal/src/index.ts`: HTTP routing, Origin allow-list, connect limit per IP pseudonym.
  - `signal/src/ip.ts`: normalised IP and IP pseudonym.
  - `signal/src/rendezvous.ts`: the Durable Object with the Hibernation API; presence, relay, mailbox and counters.
  - `signal/src/protocol.ts`: message types and validators.
  - `signal/src/limits.ts`: token bucket and server limits.
  - `signal/src/turn.ts`: request to Cloudflare's TURN credential API, with an injectable `fetch` for the tests.
- `signal/spike-teavm/` is the throwaway spike of ADR 0004. Product code does not use it.

## Run

From the repository root. Each command starts its own devenv shell. [devenv](https://devenv.sh) is the Nix-based developer environment of this repository. It provides Node and npm, and the root `README.md` requires it:

```sh
cd signal
devenv shell -- npm ci --ignore-scripts
devenv shell -- npm test
devenv shell -- npm run typecheck
```

Use the npm of devenv (11.19.0, `npm --version` on 2026-12-06). The key `min-release-age=14` in `signal/.npmrc` refuses package versions younger than 14 days. It needs npm 11.10 or newer, and an older npm ignores it silently (`docs/supply-chain.md`, "Limits").

- `npm test` runs two Vitest projects: `pure` in Node and `workers` in workerd. The tests need no network, because they mock the TURN API. To run one project: `devenv shell -- npx vitest run --project pure`.
- `npm run typecheck` checks `tsconfig.json` (Workers code) and `tsconfig.node.json` (pure code).

## Configuration

The Worker expects the bindings below. For deployment, the owner's infrastructure repository provisions them (phase P7). `signal/wrangler.jsonc` holds the rate limits (20, 5 and 10 per 60 s), `observability.enabled = false` and Cloudflare's STUN URL. Its rate-limit namespace IDs and allowed origin are placeholders; it holds no route and no secret. The tests set test values in `signal/vitest.config.ts`.

| Name | Kind | Meaning |
|---|---|---|
| `RENDEZVOUS` | Durable Object binding | the class `Rendezvous` |
| `RL_CONNECT`, `RL_TURN`, `RL_MAILBOX` | rate limiters | limits per IP pseudonym for upgrades, TURN requests and mailbox puts (spec, section "Rate limits") |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` | secrets | key ID and API token of the Cloudflare TURN key |
| `RL_PEPPER` | secret | HMAC key of the IP pseudonym |
| `ALLOWED_ORIGINS` | variable | comma-separated origins that may open a WebSocket |
| `STUN_URLS` | variable | comma-separated STUN server URLs that the `hello` frame sends to the client; `hello` is the first frame after the upgrade (spec, section "Server to client") |

## Privacy invariants

Each invariant is a test. The numbers are the acceptance criteria of the spec, section "Done looks like".

- The Worker reads `CF-Connecting-IP` only to compute the IP pseudonym. It forwards the upgrade to the Durable Object without `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP` and `True-Client-IP`, and adds the header `X-Ip-Pseudonym` (criterion 20). The test "the pseudonym is HMAC-SHA-256(RL_PEPPER, IP), truncated to 16 bytes" in `signal/test/workers/privacy.test.ts` checks the value of the header.
- No raw IP in storage, attachment, frame or HTTP response (criterion 20), and no log (criterion 21). Storage holds two tables: `mailbox` (insertion sequence number `seq`, invite ID, blob, expiry) and `counters`. `counters` holds numeric values under two kinds of key. Under `mailbox` it holds the number of mailbox rows. Under `daily/turn/<UTC day>` it holds the number of TURN credentials issued on that UTC day. Storage holds no token, IP, pseudonym or invite ID outside the mailbox. The test "the storage holds invite ID, blob and expiry, and nothing else" in `signal/test/workers/mailbox.test.ts` checks all of this. It checks the columns of `mailbox` other than `seq`, which holds only the insertion order, and that no third table exists. It also checks that every counter key is `mailbox` or `daily/turn/<UTC day>`, and that the key-value storage is empty.
- `observability.enabled = false`; no `console.` call in `signal/src/` (criterion 21).
- The only outbound request goes to Cloudflare's TURN credential API (`generate-ice-servers`; spec, section "Terms", "TURN provider") (criteria 12 to 14 and 21). Errors carry codes only, never upstream text, the API token or the key ID (criteria 13 and 14).
- Missing `RL_PEPPER` gives 500 on upgrade. A rate limiter that is missing or throws refuses the action (criteria 22 and 23).

## Data location

Section "Cloudflare: data location and IP handling" of [ADR 0005](../docs/adr/0005-signalling-hosting-cloudflare-vs-ionos.md) is the source of the first three items.

- **Worker and TURN:** the Worker runs in the Cloudflare location nearest each client, and TURN allocations sit in the nearest data centre. Neither is pinned to the EU on a self-serve plan. A self-serve plan is any Cloudflare plan without an Enterprise contract, the free plan included (bullets "Contract" and "EU options").
- **STUN:** `STUN_URLS` in `signal/wrangler.jsonc` names `stun.cloudflare.com`. Phase P7 sets the deployed value; nothing in this repository fixes it. With a Cloudflare STUN server, every player's IP address goes to Cloudflare, also when no TURN is used (bullet "STUN").
- **Cloudflare's edge:** Cloudflare processes every client IP address at its edge, outside this code. Its privacy policy (effective 2025-11-04, read 2026-12-06) states no retention period for it (bullet "IP addresses"; spec, section "Privacy constraints", Limits).
- **Durable Object:** in phase P3 it runs without a jurisdiction (section "Decision: jurisdiction of the Durable Object"). So the stored mailbox and counters can sit in any Cloudflare location, also outside the EU. This is an inference from the ADR section, which says that only the jurisdiction `eu` keeps a Durable Object in the EU.

## Rule: the consent screen warns about processing outside the EU

The consent screen of phase P6 shows the warning before a player opts in to the peer-to-peer online mode. It warns that the player's IP address goes to Cloudflare's global network and can be processed outside the EU. Without consent the client sends no request to this Worker (spec, section "Non-goals"). [ADR 0007](../docs/adr/0007-online-consent-and-privacy-notice.md), status "proposed" on 2026-12-06, drafts the consent texts in layers. Its first layer, text W-CONSENT, carries the warning. The warning need not list the four items of section "Data location" one by one. ADR 0007 puts the details into its second layer, text W-DETAILS, and into the privacy notice page. W-DETAILS lists what goes to the game server (this Worker), to STUN and to TURN. It covers storage too. It says: "the server keeps encrypted pairing data for at most 25 hours", and "Cloudflare does not say how long it keeps IP addresses". The 25 hours are the 24-hour blob lifetime of this Worker, plus the clean-up within 1 hour after expiry (spec, section "Invite mailbox"). The mailbox of the spec changes the value (section "Open work").

- Origin: the owner's decision of 2026-12-06, when the owner accepted option 1 of ADR 0005; this README records it. ADR 0005, section "Consequences", says: "The consent text warns that processing is global and also takes place outside the EU, and that IP addresses are processed and possibly stored."
- Rationale: the player decides with knowledge of where the data goes, before any of it leaves the browser. The IP address reaches Cloudflare in the first three items of section "Data location"; the fourth stores only encrypted pairing data and counters, no IP address. So one warning about the IP address covers the data that every player sends. The first screen stays short, and the most surprising fact comes first (ADR 0007, section "Design rules", rule 4).
- Limits: this rule covers only the data flows of this Worker and of Cloudflare. ADR 0007 decides the wording and when the app shows the texts again. ADR 0007 is not legal advice; it lists points for a lawyer.

## Decision: jurisdiction of the Durable Object

In phase P3 the Durable Object runs without a jurisdiction. At the first deployment on the Cloudflare edge, phase P7 tries the jurisdiction `eu` on the Workers Free plan. If the free plan accepts it, P7 uses it; ADR 0005 requires this in section "Requirements for P7", condition 4. If not, the Durable Object stays without a jurisdiction. In both cases P7 records the result in this README. Using the jurisdiction needs a change to `rendezvousStub` in `signal/src/rendezvous.ts`, which today calls `env.RENDEZVOUS.idFromName("v1")` without one. With or without it, the service does not promise that data stays in the EU. That part has the status: decided by delegation 2026-12-06, revisit after the first tests (ADR 0005, section "Decided items", item 2). For it, the first tests are the first deployments on the Cloudflare edge in phase P7.

- Origin: ADR 0005, condition 4, reads: "Durable Objects in the jurisdiction `eu`, if the Workers Free plan allows it (unconfirmed)." The spec narrows the condition for phase P3 to "if workerd and the free plan accept it" and asks this README to record the result (section "Left to the builder"). On 2026-12-06 the owner accepted option 1 and handed each remaining open question to the developers: make a good guess and test it in the first versions. "No EU-only promise" is that guess for the question "Promise EU-only processing?".
- Rationale: workerd does not accept a jurisdiction, so the spec's condition fails in phase P3, and no local test could cover it. There, `env.RENDEZVOUS.jurisdiction("eu")` throws "Jurisdiction restrictions are not implemented in workerd" (workerd 1.20261119.1 with wrangler 4.166.0, 2026-12-06). Whether the free plan accepts it is unconfirmed (ADR 0005, bullet "EU options"). Condition 4 keeps the stored mailbox in the EU where the platform allows it. An EU-only promise could not hold even then: with the jurisdiction, the Worker, STUN and TURN stay global (ADR 0005, bullet "EU options").
- Limits: the jurisdiction covers only the Durable Object, that is, the stored mailbox and counters. It does not cover the IP addresses that the Worker, STUN, TURN and Cloudflare's edge process (section "Data location"). The owner may reopen the delegated decision at any time (ADR 0005, section "Decided items", "Limits").

## Measured and not measured

- Tests ran in local workerd (miniflare) only. Nothing was run on the Cloudflare edge.
- Test package: `@cloudflare/vitest-plugin` 1.9.0 replaces `@cloudflare/vitest-pool-workers`. npm marks the old package deprecated: "has been renamed to @cloudflare/vitest-plugin" (`npm view`, 2026-12-06). The spec, section "Decided", still names the old package.
- `npm audit` on 2026-12-06 reports 4 high findings, all from `ws` 8.0.0 to 8.22.2 (GHSA-37g9-w4hg-h9qr, memory exhaustion through unbounded pong responses). `ws` comes in through miniflare, under wrangler and `@cloudflare/vitest-plugin`. All of them are dev dependencies for local runs and tests; the Worker source imports only `cloudflare:workers` and its own modules.
- The supply-chain policy covers `signal/` through the spec, section "Decided", row "Package"; the table "What the policy covers" in `docs/supply-chain.md` does not list `signal/` yet. Its section "Overrides for security fixes" prescribes the fix for such a finding: an `overrides` entry with an exact version that is at least 14 days old. `ws` 8.23.0 qualifies: it is outside the affected range and was released on 2026-11-12 (`npm view ws time`, 2026-12-06). `signal/package.json` has no such entry yet (section "Open work"). `npm audit fix --force` is no such fix: npm says that it would install `@cloudflare/vitest-plugin` 1.10.3, "outside the stated dependency range".
- Criterion 26 (`web/` type-checks an import of `signal/src/protocol.ts`) belongs to phase P4 and was not run.

## Open work

- **The `ws` override.** Whoever next changes `signal/` adds the override of `docs/supply-chain.md`, section "Overrides for security fixes", in the same change. In `signal/package.json`, add `"overrides": {"ws": "8.23.0"}`. Then, in `signal/`, run `devenv shell -- npm install --package-lock-only --ignore-scripts` and `devenv shell -- npm audit`. `signal/package-lock.json` holds one copy of `ws`, 8.21.0, which miniflare pins (checked 2026-12-06), so a plain `ws` key changes no other package. Nobody has tried the override yet. Do not run `npm audit fix --force`.
- **Mailbox of the spec.** In `signal/src/limits.ts`, set `MAILBOX_PER_INVITE` to 8 and `MAILBOX_TTL_MS` to 172,800,000 (48 hours). In `mailbox.put` in `signal/src/rendezvous.ts`, give a new blob the expiry of the oldest unexpired blob of its invite ID. Without such a blob, the expiry is `now + MAILBOX_TTL_MS` (spec, section "Invite mailbox"). In `signal/test/workers/mailbox.test.ts`, change the tests for criteria 9 and 10 to the spec's criteria 9 and 10. In the same file, replace the constant `DAY` with `MAILBOX_TTL_MS` from `signal/src/limits.ts`, so that both "mailbox cost" blocks follow the new lifetime. In the same change, update the retention in [ADR 0007](../docs/adr/0007-online-consent-and-privacy-notice.md), and in the privacy notice page, which ADR 0007 assigns to a later phase P8 and which does not exist yet. ADR 0007 states 25 hours, for example in text W-DETAILS. The mailbox of the spec keeps pairing data for at most 49 hours: 48 hours, plus at most 1 hour until the clean-up.
- **Match ADR 0006** before phase P4 connects (section "Facts", item "Not yet matching ADR 0006").
