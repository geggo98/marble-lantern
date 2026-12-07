# Spec: signalling Worker (`signal/`, plan phase P3)

**TL;DR:** `signal/` is a TypeScript Cloudflare Worker with one Durable Object class, `Rendezvous` in `signal/src/rendezvous.ts`. It only sets up online games. It has four jobs: presence between contacts, relay of end-to-end encrypted blobs, an invite mailbox (up to 8 blobs per invite ID, kept until 48 hours after the first put) and TURN credentials (10 minutes, at most 1,000 a day). It sees only opaque 32-byte tokens and encrypted blobs. It never stores or logs a client IP address. It starts on the Workers Free plan. This spec fixes the wire protocol (version 1), the limits, the privacy constraints and the acceptance tests. [Decided](#decided) fixes the remaining design choices, [Left to the builder](#left-to-the-builder) lists the open ones, and the rest of the code layout is the builder's. The Worker in `signal/src/` exists since commit b583fdf. The decisions of 2026-12-06, those of the owner and those the owner delegated to the developers, changed this spec in the places that [Changes of 2026-12-06](#changes-of-2026-12-06) lists. The code must still follow this spec in two places: the mailbox (8 instead of 4 blobs per invite ID, one expiry 48 hours after the first put instead of 24 hours per blob) and two keys of `signal/wrangler.jsonc` that turn off the public `workers.dev` routes ([Code that must still follow](#code-that-must-still-follow)). This spec and the Worker also differ from ADR 0006. The web client of phase P4 connects only after a revision closes those differences ([Open differences from ADR 0006](#open-differences-from-adr-0006)).

## Terms

- **Plan:** the online-mode plan that the project owner approved on 2026-12-06. It is not stored in this repository. This spec cites its sections "Architecture", "Presence and privacy", "Signalling Worker", "WebRTC", "Game integration" and "Opt-in". Every value that this spec takes from the plan is stated in this spec, in the row or section that cites the plan; a test takes its expected value from that statement.
- **Phases P0a to P8:** the steps of the plan. This spec names six of them. P0a is the spike that chose the language of the Worker ([ADR 0004](../adr/0004-signalling-worker-language.md)). P1 is the crypto suite in `web/src/online/crypto/` ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md)). P3 is this Worker. P4 is the web client: the transport (WebRTC connection and encrypted channel), which speaks this protocol; the plan puts it in the directory `web/src/online/transport`, which does not exist yet on 2026-12-06. P4 needs P1 and P3 (plan). P6 is the user interface, including the consent screen. P7 provisions and deploys the Worker from the owner's infrastructure repository, before the online mode goes live ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7").
- **Owner's infrastructure repository:** as defined in [ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Terms": a separate repository of the project owner. Its name stays out of this repository; a developer of phase P7 asks the owner for access.
- **Review finding of 2026-12-06:** a finding of the reviews of the first build of this Worker on 2026-12-06. Their records are not in this repository; each section that cites a finding states it in its Rationale or Limits.
- **ADR:** architecture decision record, in `docs/adr/`.
- **Decided by delegation 2026-12-06, revisit after the first tests:** the label of a choice that the owner left to the developers on 2026-12-06 ("make a good guess and test it in the first versions"). The owner reviews each such choice after the *first tests*, which [ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Terms", defines: the hallway test of the consent texts (an informal check of the texts with about five people, [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Recommended practice", row B7) is done and the online mode has run on the Cloudflare edge for four weeks after the first deployment of phase P7.
- **Worker, Durable Object (DO), hibernation, workerd, isolate:** as defined in [ADR 0004](../adr/0004-signalling-worker-language.md), section "Terms". A hibernated DO is evicted from memory, but its WebSockets stay open. Its in-memory state is lost. Each WebSocket keeps an *attachment* of at most 16,384 bytes (Cloudflare docs, `serializeAttachment`, read on 2026-12-06).
- **Alarm:** the DO alarm API, which wakes the DO at a set time ([ADR 0004](../adr/0004-signalling-worker-language.md), section "Why criterion 5 fails").
- **Wrangler, binding:** Wrangler is Cloudflare's command-line tool that builds, runs (`wrangler dev`) and deploys a Worker; `signal/wrangler.jsonc` is its configuration file ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Terms"). A binding is a named resource that the configuration declares and the platform passes to the Worker in `env`: a DO namespace, a rate limiter, a secret or a variable.
- **ICE, STUN, TURN:** Interactive Connectivity Establishment (RFC 8445) finds a network path between two browsers; a Session Traversal Utilities for NAT (STUN) server tells a browser its public address; a Traversal Using Relays around NAT (TURN) server relays traffic when no direct path works ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Terms").
- **IP, UTC, KB, MB:** Internet Protocol address; Coordinated Universal Time; kilobyte (10³ bytes); megabyte (10⁶ bytes).
- **WAF, zone:** Cloudflare's Web Application Firewall filters requests before they reach the Worker. A zone is Cloudflare's configuration unit for one domain; WAF rules are set per zone.
- **Connection:** one WebSocket between one browser tab and the Worker.
- **Pairing, contact:** pairing is the in-app exchange that turns an invite into a contact: the key bundles travel end-to-end encrypted through the invite mailbox, and the two users compare codes ([ADR 0004](../adr/0004-signalling-worker-language.md), "Terms"; the steps: [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), "Pairing over the mailbox"). A contact is a person the user paired with ([ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Terms").
- **Pair secret:** a secret that two contacts share after pairing. Only the two clients know it.
- **Rendezvous token (token):** 32 bytes that a client derives as `HMAC(pairSecret, "presence" ‖ UTC day)` (plan, "Presence and privacy"). For the server it is an opaque value. ADRs 0004 to 0007 call the same concept *presence token*.
- **Invite ID:** 32 bytes that the client derives from the one-time invite secret. For the server it is an opaque mailbox key.
- **Blob:** bytes that the clients encrypted end to end. The server never decrypts or parses a blob.
- **Capability:** as defined in [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), "Terms": 32 random bytes that authorise a mailbox write or delete. The server stores only their SHA-256 hash and compares a presented value against it. Version 1 of this spec has no capabilities; see [Open differences from ADR 0006](#open-differences-from-adr-0006).
- **`ratelimit` binding:** the Workers rate limiter: period 10 s or 60 s, counted per Cloudflare location, approximate ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Cloudflare: limits and prices", which cites the Cloudflare docs of the rate limit binding).
- **Normalised IP:** the client IP as a limit key. An IPv4 address stays as it is. An IPv4-mapped IPv6 address (`::ffff:a.b.c.d`, RFC 4291, section 2.5.5.2) becomes its IPv4 address. Any other IPv6 address becomes its first 64 bits (its `/64` prefix). Anything that is not an address becomes the shared key `unknown`. The function `normaliseIp` in `signal/src/ip.ts` computes it. Origin: review finding of 2026-12-06. Rationale: one IPv6 host usually controls a whole `/64` (2^64 addresses), and a limit per full address would give every new address a fresh budget. Limits: a `/64` can hold many real users (a mobile carrier, a campus), who then share one budget; a host with a larger prefix (`/48`) still gets one budget per `/64`; 6to4, Teredo and NAT64 addresses are treated as plain IPv6.
- **IP pseudonym:** `HMAC-SHA-256(RL_PEPPER, normalised IP)`, truncated to 16 bytes. `RL_PEPPER` is a secret binding.
- **TURN provider:** the code that obtains TURN credentials. Version 1 has one implementation, Cloudflare's `generate-ice-servers` API ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Switching the backend").

## Intent

Two browsers that want to play must find each other, exchange encrypted connection offers, and, when no direct path exists, get TURN credentials. A server is needed for that, and it is the only place where the online mode meets infrastructure that the players do not control. So the server must know as little as possible: it learns which opaque tokens meet, never who the players are, never what they say, and never keeps their IP addresses. Its limits must bound what abuse can take from the free Cloudflare plan and how many TURN credentials abuse can obtain. The TURN bill has no spending limit ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Cloudflare: limits and prices"). The service starts on the Workers Free plan. The daily TURN credential budget of [TURN credentials](#turn-credentials) bounds the number of relays, not the TURN cost; the cost alarm and the kill switch of phase P7 watch the cost ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7", condition 2). The owner moves the account to Workers Paid on the first day on which a free daily limit runs out; a notice that phase P7 sets up tells the owner ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Decided items", item 5, and "Requirements for P7", condition 5).

## Goals

1. Presence: a client learns which of its tokens another connection holds right now, and nothing else.
2. Relay: a client sends a blob to the other connections on a token it holds.
3. Invite mailbox: a client leaves up to 8 blobs under an invite ID until 48 hours after the first of them; whoever knows the invite ID reads them.
4. TURN: a client gets credentials with a lifetime of 10 minutes, only while a peer with another IP pseudonym is present on the same token, and only while the daily budget of the service lasts.
5. Abuse limits that bound the use of the request quota and the number of TURN credentials.
6. A message contract in the file `signal/src/protocol.ts` that the web client (phase P4) imports.

## Non-goals

- Accounts, logins, cookies or any client identifier beyond the connection.
- Game logic or move validation. The peers validate every move with `GameController.play()` in `web/src/game/game.ts` (plan, "Game integration").
- Decryption, key handling or inspection of blobs. The crypto suite is phase P1 and ADR 0006.
- Checking consent. The Worker cannot know whether a user consented; the client makes no request without consent (plan, "Opt-in"), and phase P6 tests that. [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md) specifies the consent text.
- Store-and-forward of relay blobs. A relay to an absent peer fails; only the mailbox stores data.
- Push notification when a mailbox receives a blob. Clients read the mailbox with `mailbox.get`.
- Deleting a mailbox entry before its expiry. On the server, withdrawn consent relies on the expiry (plan, "Opt-in"): 48 hours after the first put, at most 49 hours with the clean-up ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), D15; [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), D6).
- The coturn credential implementation of ADR 0005, option 3. It is built only if the owner chooses that option.
- Provisioning: custom domain, the WAF rule, the secret values, deployment. That is phase P7 in the owner's infrastructure repository (section [Terms](#terms)).
- Changes to `signal/spike-teavm/`. It stays as the evidence of [ADR 0004](../adr/0004-signalling-worker-language.md) (ADR 0004, "Status": "the spike sources stay as evidence", decided by delegation 2026-12-06, revisit after the first tests).
- German and English texts. The server sends error codes, not user-facing text.

## Wire protocol, version 1

```mermaid
sequenceDiagram
  participant A as Browser A
  participant W as Worker
  participant D as Rendezvous DO
  participant B as Browser B
  A->>W: GET /v1/ws (Upgrade, Origin)
  W->>W: Origin allow-list, RL_CONNECT(IP pseudonym)
  W->>D: forward upgrade, IP headers removed, pseudonym added
  D-->>A: hello {v:1, stun, limits}
  A->>D: subscribe {tokens}
  D-->>A: ok, presence {on:[], off:[]}
  B->>D: subscribe {tokens incl. T}
  D-->>B: ok, presence {on:[T], off:[]}
  D-->>A: presence {on:[T], off:[]}
  A->>D: relay {token:T, blob}
  D-->>B: relay {token:T, blob}
  B->>D: turn {token:T}
  D->>D: peer of another IP pseudonym on T? RL_TURN, daily budget
  D-->>B: turn {iceServers, ttl:600}
```

### Transport

| Item | Rule | Source |
|---|---|---|
| Endpoint | `GET /v1/ws` with a WebSocket upgrade; `wss://` in production | this spec; the path carries the version |
| Frames | text frames only, UTF-8 JSON, one message per frame | this spec |
| Message | a JSON object whose string field `t` names the message type; the fields of the tables below sit next to `t`, for example `{"t":"ok","id":1}`. A client frame that is no object or has no string `t` gets `bad_request` | this spec |
| Frame size | a client frame has at most 32,768 bytes; a larger one closes the connection with code 1009. `limits.frame` in `hello` states this limit. Server frames are not bound by it: a `mailbox` reply with 8 blobs of 16,384 bytes has about 175,000 bytes | this spec; 1009 "message too big" from RFC 6455, section 7.4.1 |
| Binary frame | closes the connection with code 1003 | RFC 6455, section 7.4.1 ("unsupported data") |
| Version | the first server frame is `hello` with `v: 1`. A breaking change gets a new path (`/v2/ws`) | ADR 0005, "Switching the backend" |
| Unknown fields | ignored in both directions | this spec, so that version 1 can grow by optional fields |
| Unknown `t` | error `unknown_type`; the connection stays open | this spec |

### Field formats

| Name | Format | Source |
|---|---|---|
| `B32` | exactly 32 bytes, base64url without padding (RFC 4648, section 5): 43 characters. The server rejects a value that does not decode to 32 bytes or that is not canonical (decode, then encode, must give the same string) | plan (token = HMAC output); RFC 4648 |
| `Blob` | 1 to 16,384 bytes, base64url without padding: at most 21,846 characters, canonical | plan, "Signalling Worker" ("blob ≤ 16 KB", which this spec reads as 16,384 bytes) |
| `id` | optional integer from 0 to 2,147,483,647, chosen by the client; the server copies it into the reply (`ok`, `mailbox`, `turn` or `error`). The reply to a request without `id` has no `id` | this spec |
| `RTCIceServer` | the WebRTC dictionary `{urls, username?, credential?}` | W3C WebRTC, `RTCIceServer` |

### Client to server

| `t` | Fields | Success reply | Error codes |
|---|---|---|---|
| `subscribe` | `id`, `tokens: B32[1..200]` | `ok {id}`, then `presence` | `bad_request`, `too_many_tokens`, `token_full`, `rate_limited` |
| `unsubscribe` | `id`, `tokens: B32[1..200]` | `ok {id}` | `bad_request`, `rate_limited` |
| `relay` | `id`, `token: B32`, `blob: Blob` | `ok {id}` | `bad_request`, `too_large`, `not_subscribed`, `no_peer`, `rate_limited` |
| `mailbox.put` | `id`, `inviteId: B32`, `blob: Blob` | `ok {id}` | `bad_request`, `too_large`, `mailbox_full`, `rate_limited` |
| `mailbox.get` | `id`, `inviteId: B32` | `mailbox {id, inviteId, blobs: Blob[0..8]}` in the order of `put` | `bad_request`, `rate_limited` |
| `turn` | `id`, `token: B32` | `turn {id, iceServers: RTCIceServer[], ttl: 600}` | `bad_request`, `not_subscribed`, `no_peer`, `rate_limited`, `turn_unavailable` |
| `ping` | none (extra fields are ignored) | `pong` | none, except `rate_limited` for a ping in any other form than the exact string `{"t":"ping"}` |

### Server to client

| `t` | Fields | When |
|---|---|---|
| `hello` | `v: 1`, `stun: RTCIceServer[]`, `limits: {tokens: 200, blob: 16384, frame: 32768}` | first frame after the upgrade |
| `ok` | `id` (if the request had one) | a request succeeded |
| `presence` | `on: B32[]`, `off: B32[]`; both fields are always present, an unused one as an empty array | after each `subscribe`, with `on` listing every distinct token of that `subscribe` message that another connection holds, also a token that this connection already held and that was already `on`. Later only when a token this connection holds changes state for it: `on` when a second connection starts to hold it, `off` when this connection becomes its only holder |
| `relay` | `token: B32`, `blob: Blob` | another connection relayed a blob on a token this connection holds |
| `mailbox` | `id`, `inviteId`, `blobs` | reply to `mailbox.get` |
| `turn` | `id`, `iceServers`, `ttl` | reply to `turn` |
| `pong` | none | reply to `ping` |
| `error` | `id` (if the request had one), `code`, `retryAfter` (only with `rate_limited`): 60 seconds after a refusal by a `ratelimit` binding; after a refusal by a token bucket, the time until the bucket that refused holds one token again (section [Rate limits](#rate-limits) gives the order of the two buckets), rounded up to whole seconds, at least 1 | a request failed |

### HTTP responses before the upgrade

The Worker checks a request against the rows in this order; the first row that matches gives the response.

| # | Request | Response |
|---|---|---|
| 1 | a path other than `/v1/ws`, or a method other than `GET` | `404` |
| 2 | no `Upgrade: websocket` header | `426` |
| 3 | `Origin` missing or not in `ALLOWED_ORIGINS` | `403` |
| 4 | the secret `RL_PEPPER` is missing (section "Privacy constraints") | `500` |
| 5 | connect limit reached, or the rate limiter fails | `429` with `Retry-After: 60` |
| 6 | a connection cap is reached (section "Connections") | `429` with `Retry-After: 60` |
| 7 | any other request | `101` |

Response bodies are empty or a fixed short text. They never echo request data.

Origin: the plan ("Signalling Worker") for the message set and the blob size. ADR 0005 for the `hello` frame, the STUN list from the server and the version in the first message. The frame limit of 32,768 bytes, `ping`, the error codes and the HTTP table are decisions of this spec.
Rationale: one small, fixed contract lets the client (phase P4) and a possible second backend run the same tests (ADR 0005, "A shared conformance suite"). A canonical encoding gives each token exactly one string, so equal tokens compare equal as strings.
Limits: version 1 only. A `/v2/ws` may change any row; the server may serve both paths during a transition.

## Presence, relay and the 200-token limit

- A connection holds at most 200 distinct tokens at a time, summed over all `subscribe` messages. Duplicates count once. A `subscribe` that would exceed 200 fails as a whole with `too_many_tokens` and changes nothing.
- At most 4 connections hold one token. A token is *full* for a connection when 4 other connections hold it; a token that the connection already holds is never full for it. A `subscribe` that contains a full token fails as a whole with `token_full` and changes nothing. A `subscribe` that breaks both limits gets `too_many_tokens`.
- A connection sees a token as `on` exactly when it holds the token **and** at least one other connection holds it. It receives no frame about a token it does not hold, and no count of connections.
- `relay` reaches every other connection that holds the token, without any sender information. With no other connection the reply is `no_peer`.
- `unsubscribe` of a token the connection does not hold is a no-op. A closed connection leaves all its tokens; the remaining holders get `off` where they are now alone.
- Tokens live in memory and in the WebSocket attachments only, never in DO storage.

Origin: the plan ("Presence and privacy", "Signalling Worker"); the cap of 4 per token is this spec.
Rationale: only the two contacts can compute a token, so presence leaks only to contacts. The cap of 4 covers two tabs on each side and stops a leaked token from collecting many listeners. 200 tokens fit 100 contacts while clients hold yesterday's and today's token around midnight UTC (inference from the daily rotation). With the padding of ADR 0006, D10, which this spec does not have, they fit at most 96 contacts ([Open differences from ADR 0006](#open-differences-from-adr-0006)).
Limits: the server still sees which tokens share one connection; the plan names this residual risk for ADR 0006.

## Invite mailbox

- `mailbox.put` stores one blob under an invite ID. All blobs of one invite ID share one expiry: `first put time + 172,800,000 ms` (48 hours), where the first put is the oldest unexpired blob of that invite ID. A `put` to an invite ID without an unexpired blob starts a new mailbox with a new expiry. A blob is expired when `now ≥ expiry`.
- At most 8 unexpired blobs per invite ID; a ninth `put` fails with `mailbox_full`.
- At most 10,000 unexpired blobs in total: while 10,000 unexpired blobs are stored, every `put` fails with `mailbox_full`. This bounds storage to about 164 MB.
- Cap check: the storage keeps a counter of the mailbox rows. It counts expired rows until they are deleted, so it is never below the number of unexpired blobs. While the counter is below 10,000, a `put` checks the global cap against the counter and scans no table. When the counter has reached 10,000, the `put` first deletes the expired rows and corrects the counter, then checks again; so the cap applies to unexpired blobs.
- Cost bound: apart from deleting expired rows, a `put`, a refused `put` and an alarm run each read a bounded number of rows, however many blobs are stored. Deleting reads each expired row once, through an index on `expiry`, whether a `put` at the cap or the alarm deletes it; so all deletions together read at most as many rows as were written. The clean-up alarm is set to the earliest remaining expiry plus 30 minutes, so rows that expire in that window go in one run (at most 48 runs a day).
- `mailbox.get` returns the unexpired blobs in `put` order and deletes nothing. It never returns an expired blob, even before the clean-up has run.
- Expired blobs are deleted from storage at the latest 1 hour after their expiry (the alarm above: at most 30 minutes after).
- The storage holds the mailbox (invite ID, blob, expiry) and a table of counters, nothing else. The counters hold numbers only: the number of mailbox rows and the number of TURN credentials issued on the current UTC day. They hold no token, IP, pseudonym or invite ID.

Origin: the plan (TTL 24 h, encrypted); the cap of 10,000, the one-hour clean-up and the cost bound are this spec; the cost bound follows from two review findings of 2026-12-06, which measured in local workerd the `rowsRead` property of the cursor that the DO SQL API (`ctx.storage.sql.exec()`) returns (a full scan per `put`, 2,000 rows read for 2,000 stored). The cap of 8 per invite ID and the shared 48-hour expiry replace a cap of 4 and an expiry of 24 hours per blob since 2026-12-06: the owner made the SAS (short authentication string) comparison of [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md) required (D15), and the cap of 8 and the 48 hours follow from that decision; they are decided by delegation 2026-12-06, revisit after the first tests (ADR 0006, "Consequences").
Rationale: a pairing writes five blobs (offer, answer, confirmation and two SAS confirmations, ADR 0006). In this append-only mailbox, a `put` that a client repeats after a lost acknowledgement stores a second copy; the cap of 8 leaves room for three such repeats. The retry rule of ADR 0006, "Writes and retries", repeats a write until the pairing deadline (48 hours after the invite was created; ADR 0006, "Terms") and again after every reload; it needs the write-once slots of ADR 0006 and would end in `mailbox_full` here. No client follows that rule against this mailbox, because the web client connects only after the revision of [Open differences from ADR 0006](#open-differences-from-adr-0006). The SAS comparison needs the two people to arrange a call, which can take hours after the answer, so the mailbox lives 48 hours from its first put instead of 24 hours per blob. The global cap stops one attacker from filling storage with unguessable invite IDs.
Rationale (cost): the free plan allows 5 million SQLite rows read per day (Cloudflare Durable Objects pricing, read 2026-12-06); after that, storage calls fail until 00:00 UTC. A scan per `put` and one alarm per stored row grow with the square of the number of puts and could reach that quota with ordinary use.
Limits: one IP pseudonym can fill the global cap and keep it full. `RL_MAILBOX` lets it put 10 blobs a minute (14,400 a day), so it reaches 10,000 blobs in about 17 hours, and each blob lives 48 hours under a fresh invite ID (inference from the limits of this spec, not measured). While the flood goes on, every new invite fails with `mailbox_full`; after it stops, slots free up as its blobs expire, the last of them 48 hours after its put. The per-IP limit only slows one source; more `/64` prefixes fill the cap faster. This is a denial of service of pairing, not a storage overflow; the WAF rule of phase P7 is the next layer. ADR 0006 asks for five write-once slots with capabilities and deletion instead of this append-only mailbox; that change is not part of the decisions of 2026-12-06 and stays open (ADR 0006, "Consequences"; [Open differences from ADR 0006](#open-differences-from-adr-0006)). Not measured on the edge.

## TURN credentials

- `turn {token}` succeeds only if the requesting connection holds the token **and** at least one other connection with a **different IP pseudonym** holds it at that moment. Otherwise the reply is `not_subscribed` or `no_peer`, and the TURN API is not called.
- The service issues at most 1,000 credentials per UTC day, all users together. The count is a number in DO storage (no personal data). Above it the reply is `turn_unavailable` and the TURN API is not called (fail closed). A credential that the provider failed to issue is given back. The count restarts at 00:00 UTC.
- The credentials have a lifetime of 600 s. The Worker asks the provider for exactly that lifetime and returns `ttl: 600`. The client asks again before it expires (client side, phase P4).
- The API token (`TURN_KEY_API_TOKEN`) and key ID (`TURN_KEY_ID`) stay in the Worker. They never appear in a frame, an error, an HTTP response, storage or a log. An upstream failure becomes `turn_unavailable` without the upstream body.
- The `hello` frame carries the STUN list from the variable `STUN_URLS`; the client hard-codes no ICE server.

Origin: the plan ("Signalling Worker", "WebRTC") and ADR 0005 ("TURN has no spending limit", "Switching the backend"). The peer rule with a different pseudonym, the daily budget and the 600 s lifetime come from the review finding of 2026-12-06; the number 1,000 is this spec.
Rationale: TURN is the one cost without a hard cap (0.05 USD per GB; the first 1,000 GB each month are free; ADR 0005, "Cloudflare: limits and prices"). A present peer is **not** a cost control: the client chooses the token, so one attacker with two connections is a peer. The peer rule only removes the cheapest form of that attack (two connections from one address). What bounds the number of relays is the daily budget: a hard limit on how many credentials the service hands out. 1,000 credentials a day carry about 250 relayed games a day, about 5 games around the clock, under the assumption that a game lasts 30 minutes and its relaying player needs 4 credentials of 600 s, because three credentials, each renewed shortly before it expires, cover a little less than 1,800 s; their traffic stays inside the free TURN allowance ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "TURN traffic and its cost", base case, assumption 5; pessimistic case, in which both players relay, about 2.6 games around the clock). A player who turns on "Hide my IP address" ([ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Controls") sends every game through TURN and so draws on the same budget. A short lifetime means a leaked credential is worth less.
Limits: the bandwidth of one credential is not limited by this code, and whether Cloudflare limits one allocation is unconfirmed (ADR 0005), so the budget bounds the number of credentials, not the bytes. Two addresses (two IPv4 addresses or two `/64` prefixes) that hold one token suffice to use up the daily budget. `RL_TURN` lets each of them request 5 credentials a minute, so one of them uses up 1,000 credentials in about 200 minutes, both together in about 100 minutes (inference from the limits of this spec, not measured). Then TURN is blocked for honest users until 00:00 UTC: a denial of service. The bill has no confirmed bound, because the bytes of one credential are not limited: up to about 375 USD a day if each credential serves only one TURN client and Cloudflare throttles that client at about 100 Mbit/s. Neither assumption is confirmed; if one credential can serve k clients at once, the bound grows k-fold, and if the throttle does not hold, the abuser's own bandwidth sets the cost ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Cloudflare: limits and prices", bullet "TURN has no spending limit"). The cost alarm and the kill switch on the TURN key, which phase P7 must set, are the only stop ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7", condition 2). Two honest players in one `/64` or behind one IPv4 address (carrier NAT) get `no_peer`. Usually they reach each other directly. For a player who turned on "Hide my IP address", the app never falls back to a direct path on its own: it shows that player text W-RELAY-BUSY, and the game starts only if the player chooses "Play directly this time" ([ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Design rules", rule 7, and "What the app shows when", row S10).

## Rate limits

| Limit | Value | Where | Key | Source |
|---|---|---|---|---|
| WAF rule | set in phase P7 | zone, before the Worker | client IP | plan, "Signalling Worker" |
| Connect | 20 per 60 s | `ratelimit` binding `RL_CONNECT`, in the Worker before the upgrade | IP pseudonym | plan |
| TURN | 5 per 60 s | `ratelimit` binding `RL_TURN` | IP pseudonym | plan |
| Mailbox put | 10 per 60 s; every `put` that passes validation counts, also one that then fails with `mailbox_full` | `ratelimit` binding `RL_MAILBOX` | IP pseudonym | this spec |
| Messages | token bucket, capacity 20, refill 5 per second, every client frame except the exact string `{"t":"ping"}` | DO memory, per connection | connection | plan; values from spike P0a (ADR 0004) |
| Messages per IP | token bucket, capacity 40, refill 2 per second, same frames as above, shared by all connections of one IP pseudonym | DO memory | IP pseudonym | this spec (review finding of 2026-12-06) |
| Abuse | more than 100 `rate_limited` replies on one connection close it with code 1008 | DO memory | connection | this spec; 1008 "policy violation", RFC 6455 |

If a `ratelimit` binding throws or is missing, the action is refused (`429` or `rate_limited`).

A frame that counts takes a token from the connection's bucket first. If that bucket is empty, the frame is refused and the bucket per IP pseudonym is not touched. Otherwise the frame takes a token from the bucket per IP pseudonym; if that bucket is empty, the frame is refused, and the token already taken from the connection's bucket stays spent. `retryAfter` reports the bucket that refused.

Origin: the plan for connect, TURN and the token bucket; the mailbox limit, the abuse close, the fail-closed rule and the order of the two buckets are this spec; the Worker of commit b583fdf already checks the buckets in that order.
Rationale: the connect limit bounds how often one address can reconnect and get fresh buckets, the TURN limit the rate of credentials, and the mailbox limit the storage. Failing closed keeps an outage of the rate limiter from opening the TURN bill. The shared bucket per IP bounds the billed messages of a client that keeps its connections (see the arithmetic below).
Rationale (quota arithmetic; Cloudflare Durable Objects pricing, read 2026-12-06; the totals are inferred from the limits of this spec, not measured): the free plan allows 100,000 DO requests and 100,000 Worker requests a day. Each upgrade costs 1 Worker request and 1 DO request (ADR 0005, "Signalling load on Cloudflare"). Incoming WebSocket messages are billed at 20 messages to 1 request, including messages that the code answers with `rate_limited`. Only the exact string `{"t":"ping"}` is free, because the platform's WebSocket auto-response answers it without waking the DO (section [Decided](#decided)).

- A pseudonym that keeps its connections open sends at most 2 accepted messages per second: 172,800 messages a day, billed as 8,640 requests (8.6 % of the quota). The abuse close ends each connection at its 101st refused message. A per-connection bucket alone (5 per second, 8 connections) would have allowed 40 messages per second: 3,456,000 messages, billed as 172,800 requests a day, 1.7 times the quota from one address.
- A pseudonym that reconnects gets fresh buckets, because a closed connection frees its slot at once and the shared bucket ends with the pseudonym's last connection. `RL_CONNECT` allows 20 upgrades in 60 s, which cost 20 DO requests. Each new connection brings about 20 accepted messages (the capacity of its bucket) and 101 refused ones before the abuse close: about 2,420 messages, billed as 121 requests. That is about 141 DO requests per 60 s, about 203,000 a day: twice the quota from one address. The same client uses 28,800 of the 100,000 Worker requests a day; refused upgrades count as Worker requests too, and no limit of this code bounds them.

So the shared bucket and the connection caps protect the quota only from a client that keeps its connections. The connect limit and the abuse close bound a client that reconnects, at about twice the quota per address.
Limits: one address that reconnects, or about 12 addresses (or `/64` prefixes) that keep their connections and send at the full rate, can use up the daily quota. The free plan then refuses requests until 00:00 UTC: a denial of service, not a bill (ADR 0005, "The free plan fails closed"). The WAF rule of phase P7 is the next layer; it counts per IP, so it slows one source, not many (ADR 0005). The owner moves the account to Workers Paid on the first day on which a free daily limit runs out. This Worker writes no logs that would show that day. A notice that phase P7 sets up tells the owner (ADR 0005, "Decided items", item 5): a Cloudflare usage notification if the free plan offers one (unconfirmed), otherwise an external uptime check every 5 minutes (ADR 0005, "Requirements for P7", condition 5). The `ratelimit` binding counts per Cloudflare location and only approximately, so a client spread over several locations gets more. The token buckets reset when the DO is evicted from memory; a pseudonym's bucket also ends when its last connection closes.

## Connections

- At most 8 open connections per IP pseudonym and at most 1,000 in total. An upgrade above a cap gets `429` with `Retry-After: 60`, before the WebSocket is accepted. A closed or dropped connection frees its slot at once.
- A connection that holds no token is not closed after a timeout in version 1.

Origin: review finding of 2026-12-06; the numbers are this spec.
Rationale: one DO shard serves all users from one isolate with 128 MB of memory (Cloudflare Workers limits, read on 2026-12-06: "Each isolate can consume up to 128 MB of memory"). A V8 estimate (Node, not workerd) of the token map, the held sets and an attachment gave about 50 KB for a connection that holds 200 tokens, so 1,000 connections stay near 50 MB, below the limit with headroom. Without a cap, more than about 2,560 connections that hold 200 tokens each (128 MB / 50 KB) would exceed 128 MB. This arithmetic reads Cloudflare's "128 MB" as 128 × 10⁶ bytes; the docs do not say whether they mean 2²⁰-byte units, which would raise the threshold by about 5 % to about 2,680; a memory overflow resets the DO and closes every socket. The cap of 8 per pseudonym allows two tabs on each of two devices and more.
Limits: the 50 KB estimate was not measured in workerd. About 125 pseudonyms can fill the total cap with idle connections and lock out new users until they close; an idle timeout would shorten that and is left for a later version. A `/64` or a carrier NAT shares the 8 slots.

## Privacy constraints

- The Worker reads `CF-Connecting-IP` only to compute the IP pseudonym in memory. It forwards the upgrade to the DO without `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP` and `True-Client-IP`, and adds the pseudonym instead.
- No raw client IP is ever written to DO storage, an attachment, an alarm, a frame, an HTTP response or a log. The attachment may hold the pseudonym, which disappears when the connection closes.
- The wrangler configuration sets `observability.enabled = false`. The source in `signal/src/` contains no `console.*` call.
- The Worker makes no outbound request except to the TURN provider.
- If `RL_PEPPER` is missing, the Worker refuses every upgrade with `500`, because it cannot compute the key without the raw IP.

Origin: the plan ("Presence and privacy": no IPs, no logs, state in memory apart from the mailbox) and ADR 0005 ("Workers Logs is on by default").
Rationale: data that is never written cannot leak, be subpoenaed or need deletion. The pseudonym in the attachment lets the connection count per IP survive hibernation without the IP; the token buckets do not survive it (section "Rate limits").
Limits: the pseudonym is still personal data while the connection lives, and in the `ratelimit` bindings up to 60 s after the last request that they counted for it. The 60 s are inferred from the 60-second periods of the bindings, not confirmed by Cloudflare (2026-12-06); the owner checks them before the public launch ([ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), row D3 and "Consequences"). Every upgrade that passes rows 1 to 4 of the [HTTP table](#http-responses-before-the-upgrade) is checked against `RL_CONNECT`, which receives the pseudonym, also when it refuses the upgrade (ADR 0007, D3). Cloudflare itself processes every IP at its edge, outside this code. The draft consent text of [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md) (status "proposed" on 2026-12-06) tells the user so.

## Failure modes

| Event | Required behaviour |
|---|---|
| DO hibernates and wakes | sockets stay open; the DO rebuilds the token map from the attachments; presence and relay keep working without a resubscribe |
| DO restarts (deploy, crash) | every socket closes and every client sees its close; no `off` is sent. The client reconnects and resubscribes (client side, phase P4) |
| TURN API error, timeout after 5 s, or missing TURN secret | `turn_unavailable`; no retry on the server; the direct path keeps running |
| Malformed JSON or a field outside its format | `bad_request`, except for a `subscribe` with more than 200 tokens (`too_many_tokens`) and a blob that decodes to more than 16,384 bytes (`too_large`); the connection stays open |
| Free-plan quota exhausted | the platform refuses requests until 00:00 UTC; no code path for it (ADR 0005) |
| UTC day rollover | clients subscribe the new tokens. The server does nothing at 00:00 UTC: the key of the TURN counter carries the UTC day, so the first `turn` of the new day starts a new count and deletes the counter of the old day |

Origin: the hibernation behaviour from the Cloudflare docs (read on 2026-12-06), the quota behaviour from ADR 0005; the 5-second timeout and the no-retry rule are this spec.
Rationale: every failure ends in a defined error code, so the client can tell "no peer" from "server trouble" and fall back to the direct path; while "Hide my IP address" is on, the client asks the player first ([ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Design rules", rule 7).
Limits: nothing here was measured on the Cloudflare edge; local workerd is the only test environment.

## Decided

| Item | Value |
|---|---|
| Language and runtime | TypeScript on workerd ([ADR 0004](../adr/0004-signalling-worker-language.md)) |
| Cloudflare plan | Workers Free to start; the owner moves the account to Workers Paid when a free daily limit runs out ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), decided by delegation 2026-12-06, revisit after the first tests) |
| DO | one class `Rendezvous`, SQLite-backed (free plan), WebSocket Hibernation API |
| Sharding | exactly one DO instance, named `v1`, for all connections. The global limits rely on it: the daily TURN budget, the mailbox cap, the connection caps and the shared bucket per IP pseudonym. More shards need a revised spec that says how they share these limits |
| Ping | the DO registers the exact string `{"t":"ping"}` with the platform's WebSocket auto-response, with the answer `{"t":"pong"}`, so the platform answers it without waking the DO. The quota arithmetic of section "Rate limits" relies on it |
| DO jurisdiction | none in phase P3, because local workerd does not accept one: `env.RENDEZVOUS.jurisdiction("eu")` throws "Jurisdiction restrictions are not implemented in workerd" (workerd 1.20261119.1 with wrangler 4.166.0, 2026-12-06; `signal/README.md`, section "Decision: jurisdiction of the Durable Object"). Whether the free plan accepts `eu` on the Cloudflare edge is unconfirmed; [ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7", condition 4, gives the steps that establish it before go-live. If it does, this row becomes `eu`; the shard name `v1` and every criterion stay |
| Bindings | DO `RENDEZVOUS`; `ratelimit` `RL_CONNECT`, `RL_TURN`, `RL_MAILBOX`; secrets `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`, `RL_PEPPER`; variables `ALLOWED_ORIGINS`, `STUN_URLS`. Phase P7 provisions the same names with the formats below |
| `ALLOWED_ORIGINS` | a comma-separated list of origins, each written exactly as the browser sends the `Origin` header: scheme and host, and the port only when it is not the default port, with no trailing slash. Spaces around a comma are ignored; the Worker compares each origin with the header as an exact string |
| `STUN_URLS` | a comma-separated list of STUN URLs, for example `stun:<host>:3478`. The `hello` frame sends them as one `RTCIceServer` whose `urls` hold the list; an empty value sends an empty `stun` list |
| Protocol module | `signal/src/protocol.ts`: message types, field validators and constants, without imports from `cloudflare:*`, so `web/` can import it |
| Package | own `package.json`, lock file and `.npmrc` with `min-release-age=14` and `ignore-scripts=true`; exact versions ([supply chain](../supply-chain.md)) |
| Tests | Vitest in two projects without network access: `workers` runs the tests in `signal/test/workers/` inside workerd through `@cloudflare/vitest-plugin` (formerly `@cloudflare/vitest-pool-workers`, [ADR 0004](../adr/0004-signalling-worker-language.md)); `pure` runs the tests in `signal/test/pure/` in Node: code without Cloudflare imports and the static checks of criterion 21 |
| Public routes | `signal/wrangler.jsonc` sets `"workers_dev": false` and `"preview_urls": false`, so that a `wrangler deploy` from `signal/` publishes no `workers.dev` hostname and no preview URL. Custom rules of the zone do not apply to a `workers.dev` hostname, and whether the WAF rate-limiting rule of phase P7 does is unconfirmed; the configuration schema of Wrangler 4.166.0 gives `workers_dev` the default `true` (read 2026-12-06) ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7", condition 1). The custom domain itself is phase P7 |
| Repository content | no hostname of the deployment (its route or custom domain), no zone or account ID and no secret value in `signal/`; the deployed route comes from phase P7. Public hosts of third parties are allowed only where criterion 21 lists them |

Origin: ADR 0004 (language, package, tests), the plan (SQLite-backed DO, phase P7 provisioning) and the owner's rule that the repository becomes public, which [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Operator identification", states (the repository records no date for it). The binding names and value formats are this spec. The one shard and the ping auto-response are this spec, because the global limits and the quota arithmetic rely on them; the Worker of commit b583fdf already uses both. The jurisdiction follows ADR 0005, "Requirements for P7", condition 4, and the public routes follow condition 1 of the same section, which assigns the two keys to a developer of this repository.
Rationale: phase P7 provisions the Worker from the owner's infrastructure repository, so the binding names and value formats are the interface between the two phases and must be fixed before either is built.
Limits: a change of a binding name or value format needs the same change in phase P7.

## Left to the builder

- How the DO keeps time testable; the boundary tests below must be deterministic.
- The SQL schema of the mailbox and the counters (table and column names, the key of each counter), within the rules of section [Invite mailbox](#invite-mailbox): one row per blob, a row counter, an index on the invite ID (for the cap of 8 and the shared expiry, so that a `put` reads only the rows of its invite ID), an index on `expiry` and the clean-up alarm.
- The order of the peer check and the TURN rate limit.

## Open differences from ADR 0006

This spec, and the Worker built from it, differ from [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), which the owner accepted on 2026-12-06, in three points:

- rendezvous tokens, which ADR 0006 calls presence tokens, of 16 bytes instead of 32 (ADR 0006, D10);
- five write-once mailbox slots, each written only with its [capability](#terms), and deletion of the mailbox on request, instead of the append-only mailbox (ADR 0006, "Pairing over the mailbox");
- a connection ID: 16 bytes per installation and UTC day; the server should close an older connection with the same connection ID (ADR 0006, "Pair keys and presence tokens" and "Consequences").

The limit of 200 tokens per connection is no difference: ADR 0006 keeps it and fits the client to it with at most 96 contacts (ADR 0006, "Consequences", bullet on P3).

The decisions of 2026-12-06 did not cover these differences. ADR 0006, "Consequences", requires: "P3 must match this ADR before P4 connects to it." So the web client of phase P4 does not connect to protocol version 1 as this spec defines it. Before P4 connects, phase P3 revises this spec and the Worker to close the three differences. 16-byte tokens change the format `B32`, so the revision is a breaking change: it defines protocol version 2 on `/v2/ws` (section [Transport](#transport), row "Version"). No client uses version 1, so the revised Worker need not keep `/v1/ws`. Until then this spec is the build target for `signal/`.

## Changes of 2026-12-06

On 2026-12-06 the owner answered the open questions of ADRs 0004 to 0006 in one message ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Decided items", Origin). Some answers are the owner's own decisions. For every other open question the owner told the developers to make a good guess. Those choices carry the label "decided by delegation 2026-12-06, revisit after the first tests" ([Terms](#terms)). This spec changed only where these decisions touch the Worker:

| Decision | Decided by | Change here |
|---|---|---|
| Cloudflare ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Decided items", item 1) and the Workers Free plan to start (item 5) | item 1: the owner; item 5: decided by delegation 2026-12-06, revisit after the first tests | [Intent](#intent) and [Decided](#decided) name the Cloudflare plan; the TURN daily budget stays the bound on the number of relays, and the cost alarm and kill switch of phase P7 watch the TURN cost |
| TURN bounds as in this spec, plus a cost alarm and a kill switch in P7 (ADR 0005, "Decided items", item 6) | decided by delegation 2026-12-06, revisit after the first tests | none; the alarm and the kill switch are phase P7 |
| SAS comparison required for every pairing ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), D15); from it, 8 blobs per invite ID and a 48-hour mailbox (ADR 0006, "Consequences") | the requirement: the owner; the cap of 8 and the 48 hours: decided by delegation 2026-12-06, revisit after the first tests | [Invite mailbox](#invite-mailbox): 8 instead of 4 blobs per invite ID, and one expiry for all blobs of an invite ID, 48 hours after the first put, instead of 24 hours per blob; criteria 9 and 10 |
| Spike sources stay as evidence ([ADR 0004](../adr/0004-signalling-worker-language.md), "Status") | decided by delegation 2026-12-06, revisit after the first tests | [Non-goals](#non-goals) |
| A warning about global processing outside the EU (ADR 0005, "Decided items", item 2), written into the draft consent text of [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md) (status "proposed" on 2026-12-06) | the owner | references in [Non-goals](#non-goals) and [Privacy constraints](#privacy-constraints) |
| Cloudflare (ADR 0005, "Decided items", item 1), with the [requirements for P7](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), condition 1 | the owner; condition 1 is part of ADR 0005 | [Decided](#decided), row "Public routes"; criterion 21 |

### Code that must still follow

The Worker in `signal/src/` (commit b583fdf) was built before these changes. Whoever next changes `signal/` makes it follow this spec in that change. In any case this happens before the first `wrangler deploy` from `signal/` ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7", condition 1, sets this trigger). The draft consent text of ADR 0007 already states the 49 hours of the new mailbox (ADR 0007, row D6). The WAF rule of phase P7 may not cover a `workers.dev` route (row "Public routes" in [Decided](#decided)). The change has these parts:

- In `signal/src/limits.ts`, `MAILBOX_PER_INVITE` becomes 8 (4 on 2026-12-06) and `MAILBOX_TTL_MS` becomes 172,800,000 (86,400,000, 24 hours, on 2026-12-06).
- `mailbox.put` in `signal/src/rendezvous.ts` gives a new blob the expiry of the oldest unexpired blob of its invite ID, and `now + MAILBOX_TTL_MS` when there is none. On 2026-12-06 it sets each blob's expiry from its own `put`.
- The tests for criteria 9, 10 and 33 in `signal/test/workers/mailbox.test.ts` follow the criteria of this spec; on 2026-12-06 they check 4 blobs and a 24-hour lifetime.
- `signal/wrangler.jsonc` gets the two keys of the row "Public routes" in [Decided](#decided); on 2026-12-06 it has neither.
- The test of criterion 21 in `signal/test/pure/static.test.ts` also checks `workers_dev = false` and `preview_urls = false`; on 2026-12-06 it checks only `observability`.

Two documents tie further items to the next change of `signal/`, so the same change carries them. The first is the `ws` override (`signal/README.md`, section "Open work", which also lists the mailbox steps above). The second is the supply-chain entries for `signal/` ([ADR 0004](../adr/0004-signalling-worker-language.md), "Consequences").

## Done looks like

Each criterion is a test in `signal/` unless it says otherwise. Tests that need the Worker or the DO are in `signal/test/workers/` and run inside workerd. Tests of code without Cloudflare imports (for example `normaliseIp` and the field validators) are in `signal/test/pure/` and run in Node, and so do the static checks of criterion 21 (row "Tests" in [Decided](#decided)). `signal/README.md`, section "Run", gives the commands; `devenv shell -- npm test` runs both. The expected values come from the source named in the row, never from the output of the Worker. Boundary tests check both sides of the limit. "This spec" as a source means the decision in the section above that states the value.

| # | Criterion | Source |
|---|---|---|
| 1 | A fresh connection receives `hello` with `v: 1`, the STUN list from `STUN_URLS` and the three limits, before any other frame | ADR 0005 |
| 2 | A `subscribe` with 200 distinct tokens succeeds; with 201 it fails with `too_many_tokens`, and a following `subscribe` of 200 still succeeds (nothing was applied). Two `subscribe` messages of 150 tokens each, 300 distinct tokens in all, fail on the second | plan (≤ 200) |
| 3 | A token of 32 bytes is accepted; 31 bytes, 33 bytes, a padded or a non-canonical form give `bad_request` | RFC 4648, section 5 |
| 4 | Connections A and B subscribe token T; C subscribes token U. A and B each get `presence {on:[T], off:[]}`; C gets no frame that names T. When B closes, A gets `presence {on:[], off:[T]}` | plan, "Presence and privacy" |
| 5 | A fifth connection on one token gets `token_full`; the fourth succeeds | this spec |
| 6 | A relays a blob of 16,384 bytes on T; B receives the identical bytes; A does not receive it back. A blob of 16,385 bytes gives `too_large`. A relay on a token without a peer gives `no_peer`; on a token A does not hold, `not_subscribed` | plan ("blob ≤ 16 KB", read as 16,384 bytes) |
| 7 | A frame of 32,769 bytes closes the connection with 1009; a binary frame closes it with 1003 | RFC 6455, section 7.4.1 |
| 8 | Unknown `t` gives `unknown_type`; malformed JSON gives `bad_request`; in both cases the next valid request on the same connection succeeds | this spec |
| 9 | Mailbox: 8 `put`s under one invite ID succeed, the ninth gives `mailbox_full`; `get` returns the 8 blobs in `put` order and still returns them on a second `get` | this spec |
| 10 | Mailbox expiry: a second blob is put under the same invite ID 1 hour after the first. With the clock at `first put + 172,799,999 ms`, `get` returns both blobs; at `first put + 172,800,000 ms` it returns none; after the clean-up, DO storage holds no row for them | ADR 0006, D15 (48 hours) |
| 11 | Mailbox global cap: with 10,000 unexpired blobs stored, a further `put` gives `mailbox_full` | this spec |
| 12 | `turn` on a token without a second present connection gives `no_peer` and makes no outbound request (checked with a mocked provider) | plan |
| 13 | `turn` with a peer (of another IP pseudonym) present calls the mocked provider once with lifetime 600 s and the API token, and returns the provider's `iceServers` with `ttl: 600`. No frame sent to any client contains the API token or key ID | plan; ADR 0005 |
| 14 | When the mocked provider returns `500` with a body, or does not answer within 5 s, the client gets `turn_unavailable`, and the frame contains nothing of the upstream body | this spec |
| 15 | Connect limit: 20 upgrades from one IP within 60 s succeed, and the test closes each connection before the next upgrade, so that the cap of 8 connections per IP does not apply; the 21st upgrade gets `429` | plan |
| 16 | TURN limit: with a peer of another IP pseudonym on the token, the 5th `turn` from one IP within 60 s succeeds, the 6th gets `rate_limited` with `retryAfter` | plan |
| 17 | Mailbox limit: 10 `put`s from one IP within 60 s, each under a fresh invite ID, succeed; the 11th gets `rate_limited` | this spec |
| 18 | Token bucket: with the clock held still, 20 frames succeed and the 21st gets `rate_limited`; after 1 s, 5 more succeed | plan; spike P0a contract (ADR 0004) |
| 19 | The 101st `rate_limited` reply on one connection is followed by close code 1008 | this spec |
| 20 | Privacy: the upgrade carries `CF-Connecting-IP: 203.0.113.7`. After a session that runs every message type, that string appears in no DO storage row, no attachment, no frame and no HTTP response; the request that reaches the DO has none of the four IP headers | plan; RFC 5737 (documentation address) |
| 21 | Static checks: the wrangler configuration has `observability.enabled = false`, `workers_dev = false` and `preview_urls = false`; `signal/src/` contains no `console.` call; no URL in `signal/` (scheme `http`, `https`, `ws`, `wss`, `stun`, `stuns`, `turn` or `turns`) names a host other than `localhost`, `stun.cloudflare.com` (Cloudflare's public STUN host) and `rtc.live.cloudflare.com` (the host of the TURN API); a link in a Markdown file counts too. The check reads the files with the extensions `.ts`, `.json`, `.jsonc`, `.md` and `.toml`. It skips `node_modules/`, `spike-teavm/`, `.wrangler/` and `package-lock.json`, which name the hosts of the npm registry, and its own file `signal/test/pure/static.test.ts`, which names a foreign host to test the check | plan; ADR 0005; `signal/src/turn.ts` |
| 22 | A rate limiter that throws leads to `429` on connect and `rate_limited` on `turn` and `mailbox.put` | this spec |
| 23 | Missing `RL_PEPPER` gives `500` on upgrade; missing TURN secrets give `turn_unavailable` | this spec |
| 24 | Hibernation: after the DO is evicted (or its in-memory state is dropped in the test), A and B still exchange a relay on T and B's close still gives A `off` | Cloudflare docs, hibernation |
| 25 | `404` for another path or method; `426` for `GET /v1/ws` without upgrade, with or without `Origin`; `403` for an upgrade with a missing or foreign `Origin`; no body contains request data | this spec |
| 26 | `web/` type-checks an import of `signal/src/protocol.ts` (checked in phase P4) | ADR 0004 |
| 27 | Only the exact string `{"t":"ping"}` is free. With the clock held still, 20 pings in another form (extra field, padding, spaces) get `pong` and the 21st gets `rate_limited` | review finding of 2026-12-06; Cloudflare pricing (billing of incoming messages) |
| 28 | Two addresses in one `/64` share one budget (mailbox: 5 + 5 puts under fresh invite IDs use the 10, the 11th from a third address of the `/64` gets `rate_limited`); a neighbouring `/64` has its own; `::ffff:a.b.c.d` and `a.b.c.d` share one; `normaliseIp` in `signal/src/ip.ts` maps the forms of RFC 4291, section 2.2 to one key | RFC 4291; this spec ("Normalised IP") |
| 29 | Connection caps: the 8th connection of one IP is accepted and the 9th upgrade gets `429`; a closed or server-dropped connection frees its slot; at the total cap the next upgrade gets `429` | this spec ("Connections") |
| 30 | Shared bucket: three connections of one IP send 20, 20 and 1 frames with the clock held still; the 41st frame gets `rate_limited` although its connection's own bucket is full; with the clock at the time of the 41st frame plus 499 ms a frame is refused, at plus 500 ms one frame passes | this spec ("Rate limits") |
| 31 | TURN peer rule: two connections of one IP (or one `/64`) on one token get `no_peer` and no provider call; a third holder with another IP is enough | this spec ("TURN credentials") |
| 32 | TURN daily budget: with 999 credentials used today the next is issued and the one after gets `turn_unavailable` without a provider call; after 00:00 UTC the first `turn` is issued, and after it the old day's counter is gone; a provider failure gives the credential back; a refused request uses none | this spec ("TURN credentials") |
| 33 | Mailbox cost: a `put` with 2,000 stored rows, a `put` refused by the cap (10,000 unexpired rows, none expired) and an alarm run with 2,000 unexpired rows each read fewer than 100 rows (the sum of `rowsRead` over the cursors that the DO SQL API `ctx.storage.sql.exec()` returns); the row counter equals the row count after puts and after the clean-up; 5 puts a minute apart, each under a fresh invite ID, share one alarm set at the first expiry plus 30 minutes; the alarm after a run is set at the earliest remaining expiry plus 30 minutes | this spec ("Invite mailbox", cost bound) |
