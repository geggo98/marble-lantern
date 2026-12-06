# Spec: signalling Worker (`signal/`, plan phase P3)

**TL;DR:** `signal/` is a TypeScript Cloudflare Worker with one Durable Object class. It only sets up online games. It has four jobs: presence between contacts, relay of end-to-end encrypted blobs, an invite mailbox (24 hours) and TURN credentials (10 minutes, at most 1,000 a day). It sees only opaque 32-byte tokens and encrypted blobs. It never stores or logs a client IP address. This spec fixes the wire protocol (version 1), the limits, the privacy constraints and the acceptance tests. The plan of the build chooses the code layout and the sequence.

## Terms

- **Plan:** the online-mode plan that the project owner approved on 2026-12-06, sections "Architecture", "Presence and privacy", "Signalling Worker", "WebRTC" and "Opt-in".
- **ADR:** architecture decision record, in `docs/adr/`.
- **Worker, Durable Object (DO), hibernation, workerd:** as defined in [ADR 0004](../adr/0004-signalling-worker-language.md), section "Terms". A hibernated DO is evicted from memory, but its WebSockets stay open. Its in-memory state is lost. Each WebSocket keeps an *attachment* of at most 16,384 bytes (Cloudflare docs, `serializeAttachment`, read on 2026-12-06).
- **ICE, STUN, TURN:** Interactive Connectivity Establishment (RFC 8445) finds a network path between two browsers; a Session Traversal Utilities for NAT (STUN) server tells a browser its public address; a Traversal Using Relays around NAT (TURN) server relays traffic when no direct path works ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Terms").
- **IP, UTC, MB:** Internet Protocol address; Coordinated Universal Time; megabyte (10⁶ bytes).
- **WAF:** Cloudflare's Web Application Firewall, which filters requests before they reach the Worker.
- **Connection:** one WebSocket between one browser tab and the Worker.
- **Pair secret:** a secret that two contacts share after pairing. Only the two clients know it.
- **Rendezvous token (token):** 32 bytes that a client derives as `HMAC(pairSecret, "presence" ‖ UTC day)` (plan, "Presence and privacy"). For the server it is an opaque value.
- **Invite ID:** 32 bytes that the client derives from the one-time invite secret. For the server it is an opaque mailbox key.
- **Blob:** bytes that the clients encrypted end to end. The server never decrypts or parses a blob.
- **`ratelimit` binding:** the Workers rate limiter: period 10 s or 60 s, counted per Cloudflare location, approximate.
- **Normalised IP:** the client IP as a limit key. An IPv4 address stays as it is. An IPv4-mapped IPv6 address (`::ffff:a.b.c.d`, RFC 4291, section 2.5.5.2) becomes its IPv4 address. Any other IPv6 address becomes its first 64 bits (its `/64` prefix). Anything that is not an address becomes the shared key `unknown`. Origin: review finding of 2026-12-06. Rationale: one IPv6 host usually controls a whole `/64` (2^64 addresses), and a limit per full address would give every new address a fresh budget. Limits: a `/64` can hold many real users (a mobile carrier, a campus), who then share one budget; a host with a larger prefix (`/48`) still gets one budget per `/64`; 6to4, Teredo and NAT64 addresses are treated as plain IPv6.
- **IP pseudonym:** `HMAC-SHA-256(RL_PEPPER, normalised IP)`, truncated to 16 bytes. `RL_PEPPER` is a secret binding.
- **TURN provider:** the code that obtains TURN credentials. Version 1 has one implementation, Cloudflare's `generate-ice-servers` API ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Switching the backend").

## Intent

Two browsers that want to play must find each other, exchange encrypted connection offers, and, when no direct path exists, get TURN credentials. A server is needed for that, and it is the only place where the online mode meets infrastructure that the players do not control. So the server must know as little as possible: it learns which opaque tokens meet, never who the players are, never what they say, and never keeps their IP addresses. Its limits must keep the free Cloudflare plan and the unbounded TURN bill safe from abuse ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Cloudflare: limits and failure modes").

## Goals

1. Presence: a client learns which of its tokens another connection holds right now, and nothing else.
2. Relay: a client sends a blob to the other connections on a token it holds.
3. Invite mailbox: a client leaves up to 4 blobs under an invite ID for 24 hours; whoever knows the invite ID reads them.
4. TURN: a client gets credentials with a lifetime of 10 minutes, only while a peer with another IP pseudonym is present on the same token, and only while the daily budget of the service lasts.
5. Abuse limits that bound request quota and TURN cost.
6. A message contract in the new file `signal/src/protocol.ts` that the web client (phase P4) imports.

## Non-goals

- Accounts, logins, cookies or any client identifier beyond the connection.
- Game logic or move validation. The peers validate every move with `GameController.play()` (plan, "Game integration").
- Decryption, key handling or inspection of blobs. The crypto suite is phase P1 and ADR 0006.
- Checking consent. The Worker cannot know whether a user consented; the client makes no request without consent (plan, "Opt-in"), and phase P6 tests that.
- Store-and-forward of relay blobs. A relay to an absent peer fails; only the mailbox stores data.
- Push notification when a mailbox receives a blob. Clients read the mailbox with `mailbox.get`.
- Deleting a mailbox entry before its expiry. Withdrawn consent relies on the 24-hour lifetime (plan, "Opt-in").
- The coturn credential implementation of ADR 0005, option 3. It is built only if the owner chooses that option.
- Provisioning: custom domain, the WAF rule, `workers_dev = false`, secrets in sops, deployment. That is phase P7 in the owner's infrastructure repository.
- Changes to `signal/spike-teavm/`. Whether it stays is the owner's decision ([ADR 0004](../adr/0004-signalling-worker-language.md), "Consequences").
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
  D-->>A: ok, presence {on:[]}
  B->>D: subscribe {tokens incl. T}
  D-->>B: ok, presence {on:[T]}
  D-->>A: presence {on:[T]}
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
| Frame size | at most 32,768 bytes; a larger frame closes the connection with code 1009 | this spec; 1009 "message too big" from RFC 6455, section 7.4.1 |
| Binary frame | closes the connection with code 1003 | RFC 6455, section 7.4.1 ("unsupported data") |
| Version | the first server frame is `hello` with `v: 1`. A breaking change gets a new path (`/v2/ws`) | ADR 0005, "Switching the backend" |
| Unknown fields | ignored in both directions | this spec, so that version 1 can grow by optional fields |
| Unknown `t` | error `unknown_type`; the connection stays open | this spec |

### Field formats

| Name | Format | Source |
|---|---|---|
| `B32` | exactly 32 bytes, base64url without padding (RFC 4648, section 5): 43 characters. The server rejects a value that does not decode to 32 bytes or that is not canonical (decode, then encode, must give the same string) | plan (token = HMAC output); RFC 4648 |
| `Blob` | 1 to 16,384 bytes, base64url without padding: at most 21,846 characters, canonical | plan, "Signalling Worker" (blob ≤ 16 KB) |
| `id` | optional integer from 0 to 2,147,483,647, chosen by the client; the server copies it into the reply | this spec |
| `RTCIceServer` | the WebRTC dictionary `{urls, username?, credential?}` | W3C WebRTC, `RTCIceServer` |

### Client to server

| `t` | Fields | Success reply | Error codes |
|---|---|---|---|
| `subscribe` | `id`, `tokens: B32[1..200]` | `ok {id}`, then `presence` | `bad_request`, `too_many_tokens`, `token_full`, `rate_limited` |
| `unsubscribe` | `id`, `tokens: B32[1..200]` | `ok {id}` | `bad_request`, `rate_limited` |
| `relay` | `id`, `token: B32`, `blob: Blob` | `ok {id}` | `bad_request`, `too_large`, `not_subscribed`, `no_peer`, `rate_limited` |
| `mailbox.put` | `id`, `inviteId: B32`, `blob: Blob` | `ok {id}` | `bad_request`, `too_large`, `mailbox_full`, `rate_limited` |
| `mailbox.get` | `id`, `inviteId: B32` | `mailbox {id, inviteId, blobs: Blob[0..4]}` in the order of `put` | `bad_request`, `rate_limited` |
| `turn` | `id`, `token: B32` | `turn {id, iceServers: RTCIceServer[], ttl: 600}` | `bad_request`, `not_subscribed`, `no_peer`, `rate_limited`, `turn_unavailable` |
| `ping` | none (extra fields are ignored) | `pong` | none, except `rate_limited` for a ping in any other form than the exact string `{"t":"ping"}` |

### Server to client

| `t` | Fields | When |
|---|---|---|
| `hello` | `v: 1`, `stun: RTCIceServer[]`, `limits: {tokens: 200, blob: 16384, frame: 32768}` | first frame after the upgrade |
| `ok` | `id` | a request succeeded |
| `presence` | `on: B32[]`, `off: B32[]` | after each `subscribe` (only `on`), and whenever another connection joins or leaves a token this connection holds |
| `relay` | `token: B32`, `blob: Blob` | another connection relayed a blob on a token this connection holds |
| `mailbox` | `id`, `inviteId`, `blobs` | reply to `mailbox.get` |
| `turn` | `id`, `iceServers`, `ttl` | reply to `turn` |
| `pong` | none | reply to `ping` |
| `error` | `id` (if the request had one), `code`, `retryAfter` (seconds, only with `rate_limited`) | a request failed |

### HTTP responses before the upgrade

| Request | Response |
|---|---|
| `GET /v1/ws`, upgrade, allowed `Origin`, under the connect limit | `101` |
| `Origin` missing or not in `ALLOWED_ORIGINS` | `403` |
| connect limit reached, the rate limiter fails, or a connection cap is reached (section "Connections") | `429` with `Retry-After: 60` |
| `/v1/ws` without an upgrade header | `426` |
| any other path or method | `404` |

Response bodies are empty or a fixed short text. They never echo request data.

Origin: the plan ("Signalling Worker") for the message set and the blob size. ADR 0005 for the `hello` frame, the STUN list from the server and the version in the first message. The 32 KiB frame limit, `ping`, the error codes and the HTTP table are decisions of this spec.
Rationale: one small, fixed contract lets the client (phase P4) and a possible second backend run the same tests (ADR 0005, "A shared conformance suite"). A canonical encoding gives each token exactly one string, so equal tokens compare equal as strings.
Limits: version 1 only. A `/v2/ws` may change any row; the server may serve both paths during a transition.

## Presence, relay and the 200-token limit

- A connection holds at most 200 distinct tokens at a time, summed over all `subscribe` messages. Duplicates count once. A `subscribe` that would exceed 200 fails as a whole with `too_many_tokens` and changes nothing.
- At most 4 connections hold one token. A `subscribe` that contains a full token fails as a whole with `token_full` and changes nothing.
- A connection sees a token as `on` exactly when it holds the token **and** at least one other connection holds it. It receives no frame about a token it does not hold, and no count of connections.
- `relay` reaches every other connection that holds the token, without any sender information. With no other connection the reply is `no_peer`.
- `unsubscribe` of a token the connection does not hold is a no-op. A closed connection leaves all its tokens; the remaining holders get `off` where they are now alone.
- Tokens live in memory and in the WebSocket attachments only, never in DO storage.

Origin: the plan ("Presence and privacy", "Signalling Worker"); the cap of 4 per token is this spec.
Rationale: only the two contacts can compute a token, so presence leaks only to contacts. The cap of 4 covers two tabs on each side and stops a leaked token from collecting many listeners. 200 tokens fit about 100 contacts while clients hold yesterday's and today's token around midnight UTC (inference from the daily rotation).
Limits: the server still sees which tokens share one connection; the plan names this residual risk for ADR 0006.

## Invite mailbox

- `mailbox.put` stores one blob under an invite ID with the expiry `put time + 86,400,000 ms`. A blob is expired when `now ≥ expiry`.
- At most 4 unexpired blobs per invite ID; a fifth `put` fails with `mailbox_full`.
- At most 10,000 unexpired blobs in total; above that every `put` fails with `mailbox_full`. This bounds storage to about 164 MB.
- Cost bound: a `put`, a refused `put` and an alarm run each read a bounded number of rows however many blobs are stored. The storage keeps an index on `expiry` and a counter of the rows, and the cap check never scans the table. The clean-up alarm is set to the earliest remaining expiry plus 30 minutes, so rows that expire in that window go in one run (at most 48 runs a day).
- `mailbox.get` returns the unexpired blobs in `put` order and deletes nothing. It never returns an expired blob, even before the clean-up has run.
- Expired blobs are deleted from storage at the latest 1 hour after their expiry (the alarm above: at most 30 minutes after).
- The storage holds the mailbox (invite ID, blob, expiry) and a table of counters, nothing else. The counters hold numbers only: the number of mailbox rows and the number of TURN credentials issued on the current UTC day. They hold no token, IP, pseudonym or invite ID.

Origin: the plan (TTL 24 h, encrypted); the caps of 4 and 10,000, the one-hour clean-up and the cost bound are this spec; the cost bound follows from two review findings of 2026-12-06, which measured `rowsRead` in local workerd (a full scan per `put`, 2,000 rows read for 2,000 stored).
Rationale: an invite needs a handful of messages (inviter's bundle, invitee's answer, one retry each); the global cap stops one attacker from filling storage with unguessable invite IDs.
Rationale (cost): the free plan allows 5 million SQLite rows read per day (Cloudflare Durable Objects pricing, read 2026-12-06); after that, storage calls fail until 00:00 UTC. A scan per `put` and one alarm per stored row grow with the square of the number of puts and could reach that quota with ordinary use.
Limits: the global cap lets a flood block new invites for up to 24 hours; the per-IP limit below makes such a flood need many `/64` prefixes. The counter includes expired rows until the clean-up, so near the cap a `put` first purges expired rows. Not measured on the edge.

## TURN credentials

- `turn {token}` succeeds only if the requesting connection holds the token **and** at least one other connection with a **different IP pseudonym** holds it at that moment. Otherwise the reply is `not_subscribed` or `no_peer`, and the TURN API is not called.
- The service issues at most 1,000 credentials per UTC day, all users together. The count is a number in DO storage (no personal data). Above it the reply is `turn_unavailable` and the TURN API is not called (fail closed). A credential that the provider failed to issue is given back. The count restarts at 00:00 UTC.
- The credentials have a lifetime of 600 s. The Worker asks the provider for exactly that lifetime and returns `ttl: 600`. The client asks again before it expires (client side, phase P4).
- The API token (`TURN_KEY_API_TOKEN`) and key ID (`TURN_KEY_ID`) stay in the Worker. They never appear in a frame, an error, an HTTP response, storage or a log. An upstream failure becomes `turn_unavailable` without the upstream body.
- The `hello` frame carries the STUN list from the variable `STUN_URLS`; the client hard-codes no ICE server.

Origin: the plan ("Signalling Worker", "WebRTC") and ADR 0005 ("TURN has no spending limit", "Switching the backend"). The peer rule with a different pseudonym, the daily budget and the 600 s lifetime come from the review finding of 2026-12-06; the number 1,000 is this spec.
Rationale: TURN is the one cost without a hard cap (0.05 USD per GB after the first 1,000 GB free; ADR 0005). A present peer is **not** a cost control: the client chooses the token, so one attacker with two connections is a peer. The peer rule only removes the cheapest form of that attack (two connections from one address). What bounds the cost is the daily budget: 1,000 credentials a day is about 40 a hour, far above what a hobby game needs, and a hard limit on how many relays the service can hand out. A short lifetime means a leaked credential is worth less.
Limits: the bandwidth of one credential is not limited by this code, and whether Cloudflare limits one allocation is unconfirmed (ADR 0005), so the budget bounds the number of credentials, not the bytes. An attacker with many addresses can use up the daily budget and block TURN for honest users until 00:00 UTC (a denial of service, but no bill beyond the budget). Two honest players in one `/64` or behind one IPv4 address (carrier NAT) get `no_peer`; they usually reach each other directly. The budget does not replace a usage alert or a kill switch on the TURN key, which phase P7 must set.

## Rate limits

| Limit | Value | Where | Key | Source |
|---|---|---|---|---|
| WAF rule | set in phase P7 | zone, before the Worker | client IP | plan, "Signalling Worker" |
| Connect | 20 per 60 s | `ratelimit` binding `RL_CONNECT`, in the Worker before the upgrade | IP pseudonym | plan |
| TURN | 5 per 60 s | `ratelimit` binding `RL_TURN` | IP pseudonym | plan |
| Mailbox put | 10 per 60 s | `ratelimit` binding `RL_MAILBOX` | IP pseudonym | this spec |
| Messages | token bucket, capacity 20, refill 5 per second, every client frame except the exact string `{"t":"ping"}` | DO memory, per connection | connection | plan; values from spike P0a (ADR 0004) |
| Messages per IP | token bucket, capacity 40, refill 2 per second, same frames as above, shared by all connections of one IP pseudonym | DO memory | IP pseudonym | this spec (review finding of 2026-12-06) |
| Abuse | more than 100 `rate_limited` replies on one connection close it with code 1008 | DO memory | connection | this spec; 1008 "policy violation", RFC 6455 |

If a `ratelimit` binding throws or is missing, the action is refused (`429` or `rate_limited`).

Origin: the plan for connect, TURN and the token bucket; the mailbox limit, the abuse close and the fail-closed rule are this spec.
Rationale: the connect limit protects the daily request quota, the TURN limit the rate of credentials, and the mailbox limit the storage. Failing closed keeps an outage of the rate limiter from opening the TURN bill. The shared bucket per IP bounds the billed messages (see the arithmetic below).
Quota arithmetic (Cloudflare Durable Objects pricing, read 2026-12-06): the free plan allows 100,000 DO requests a day, and incoming WebSocket messages are billed at 20 messages to 1 request, including messages that the code answers with `rate_limited`. Only the exact string `{"t":"ping"}` is free, because the platform answers it without waking the DO. At 2 messages per second a pseudonym can send 172,800 messages a day, which bills as 8,640 requests (8.6 % of the quota); about 12 pseudonyms at full rate use up the quota. A per-connection bucket alone (5 per second, 8 connections) would have allowed 40 messages per second, 86,400 requests a day: the whole quota from one address. The connect limit does **not** protect the quota; the shared bucket and the connection caps do.
Limits: the quota can still be used up by about 12 addresses (or `/64` prefixes) that send at the full rate; the WAF rule of phase P7 and the daily alert are the next layers, not this code. The `ratelimit` binding counts per Cloudflare location and only approximately, so a client spread over several locations gets more. The token buckets reset when the DO is evicted from memory; a pseudonym's bucket also ends when its last connection closes.

## Connections

- At most 8 open connections per IP pseudonym and at most 1,000 in total. An upgrade above a cap gets `429` with `Retry-After: 60`, before the WebSocket is accepted. A closed or dropped connection frees its slot at once.
- A connection that holds no token is not closed after a timeout in version 1.

Origin: review finding of 2026-12-06; the numbers are this spec.
Rationale: one DO shard serves all users from one isolate with 128 MB of memory. A V8 estimate (Node, not workerd) of the token map, the held sets and an attachment gave about 50 KB for a connection that holds 200 tokens, so 1,000 connections stay near 50 MB, below the limit with headroom. Without a cap, about 2,500 idle connections would exceed 128 MB; a memory overflow resets the DO and closes every socket. The cap of 8 per pseudonym allows two tabs on each of two devices and more.
Limits: the 50 KB estimate was not measured in workerd. About 125 pseudonyms can fill the total cap with idle connections and lock out new users until they close; an idle timeout would shorten that and is left for a later version. A `/64` or a carrier NAT shares the 8 slots.

## Privacy constraints

- The Worker reads `CF-Connecting-IP` only to compute the IP pseudonym in memory. It forwards the upgrade to the DO without `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP` and `True-Client-IP`, and adds the pseudonym instead.
- No raw client IP is ever written to DO storage, an attachment, an alarm, a frame, an HTTP response or a log. The attachment may hold the pseudonym, which disappears when the connection closes.
- The wrangler configuration sets `observability.enabled = false`. The source in `signal/src/` contains no `console.*` call.
- The Worker makes no outbound request except to the TURN provider.
- If `RL_PEPPER` is missing, the Worker refuses every upgrade with `500`, because it cannot compute the key without the raw IP.

Origin: the plan ("Presence and privacy": no IPs, no logs, state in memory apart from the mailbox) and ADR 0005 ("Workers Logs is on by default").
Rationale: data that is never written cannot leak, be subpoenaed or need deletion; the pseudonym lets per-IP limits survive hibernation without the IP.
Limits: the pseudonym is still personal data while the connection lives; Cloudflare itself processes every IP at its edge, outside this code (consent text, plan "Opt-in").

## Failure modes

| Event | Required behaviour |
|---|---|
| DO hibernates and wakes | sockets stay open; the DO rebuilds the token map from the attachments; presence and relay keep working without a resubscribe |
| DO restarts (deploy, crash) | sockets close; the client reconnects and resubscribes (client side, phase P4); peers get `off` or see the close |
| TURN API error, timeout after 5 s, or missing TURN secret | `turn_unavailable`; no retry on the server; the direct path keeps running |
| Malformed JSON or a field outside its format | `bad_request`; the connection stays open |
| Free-plan quota exhausted | the platform refuses requests until 00:00 UTC; no code path for it (ADR 0005) |
| UTC day rollover | nothing on the server; clients subscribe the new tokens |

Origin: the hibernation behaviour from the Cloudflare docs (read on 2026-12-06), the quota behaviour from ADR 0005; the 5-second timeout and the no-retry rule are this spec.
Rationale: every failure ends in a defined error code, so the client can tell "no peer" from "server trouble" and fall back to the direct path.
Limits: nothing here was measured on the Cloudflare edge; local workerd is the only test environment.

## Decided

| Item | Value |
|---|---|
| Language and runtime | TypeScript on workerd ([ADR 0004](../adr/0004-signalling-worker-language.md)) |
| DO | one class `Rendezvous`, SQLite-backed (free plan), WebSocket Hibernation API |
| Bindings | DO `RENDEZVOUS`; `ratelimit` `RL_CONNECT`, `RL_TURN`, `RL_MAILBOX`; secrets `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`, `RL_PEPPER`; variables `ALLOWED_ORIGINS`, `STUN_URLS`. Phase P7 provisions the same names |
| Protocol module | `signal/src/protocol.ts`: message types, field validators and constants, without imports from `cloudflare:*`, so `web/` can import it |
| Package | own `package.json`, lock file and `.npmrc` with `min-release-age=14` and `ignore-scripts=true`; exact versions ([supply chain](../supply-chain.md)) |
| Tests | Vitest inside workerd through `@cloudflare/vitest-pool-workers`; no network access |
| Repository content | no hostname, zone, account ID or secret value in `signal/`; the deployed route comes from phase P7 |

Origin: ADR 0004 (language, package, tests), the plan (SQLite-backed DO, phase P7 provisioning) and the owner's rule that the repository becomes public; the binding names are this spec.
Rationale: phase P7 provisions the Worker from another repository, so the binding names are the interface between the two phases and must be fixed before either is built.
Limits: a change of a binding name needs the same change in phase P7.

## Left to the builder

- The number of DO shards and how tokens map to them. One shard is acceptable for version 1. Every acceptance test below must hold for the chosen sharding, with one WebSocket per client.
- How the DO keeps time testable (an injected clock is one way); the boundary tests below must be deterministic.
- Whether `ping` is answered by the platform's WebSocket auto-response, which avoids waking the DO.
- The DO jurisdiction `eu`, if workerd and the free plan accept it (unconfirmed, ADR 0005); record the result in the README of `signal/`.
- The clean-up mechanism of the mailbox, within the one-hour bound.
- The order of the peer check and the TURN rate limit.

## Done looks like

Each criterion is a test in `signal/` unless it says otherwise. The expected values come from the source named in the row, never from the output of the Worker. Boundary tests check both sides of the limit. "This spec" as a source means the decision in the section above that states the value.

| # | Criterion | Source |
|---|---|---|
| 1 | A fresh connection receives `hello` with `v: 1`, the STUN list from `STUN_URLS` and the three limits, before any other frame | ADR 0005 |
| 2 | A `subscribe` with 200 distinct tokens succeeds; with 201 it fails with `too_many_tokens`, and a following `subscribe` of 200 still succeeds (nothing was applied). Two `subscribe` messages of 150 tokens each fail on the second | plan (≤ 200) |
| 3 | A token of 32 bytes is accepted; 31 bytes, 33 bytes, a padded or a non-canonical form give `bad_request` | RFC 4648, section 5 |
| 4 | Connections A and B subscribe token T; C subscribes token U. A and B each get `presence {on:[T]}`; C gets no frame that names T. When B closes, A gets `presence {off:[T]}` | plan, "Presence and privacy" |
| 5 | A fifth connection on one token gets `token_full`; the fourth succeeds | this spec |
| 6 | A relays a blob of 16,384 bytes on T; B receives the identical bytes; A does not receive it back. A blob of 16,385 bytes gives `too_large`. A relay on a token without a peer gives `no_peer`; on a token A does not hold, `not_subscribed` | plan (≤ 16 KB) |
| 7 | A frame of 32,769 bytes closes the connection with 1009; a binary frame closes it with 1003 | RFC 6455, section 7.4.1 |
| 8 | Unknown `t` gives `unknown_type`; malformed JSON gives `bad_request`; in both cases the next valid request on the same connection succeeds | this spec |
| 9 | Mailbox: 4 `put`s under one invite ID succeed, the fifth gives `mailbox_full`; `get` returns the 4 blobs in `put` order and still returns them on a second `get` | this spec |
| 10 | Mailbox expiry: with the clock at `put + 86,399,999 ms` `get` returns the blob; at `put + 86,400,000 ms` it returns none; after the clean-up, DO storage holds no row for it | plan (TTL 24 h) |
| 11 | Mailbox global cap: with 10,000 unexpired blobs stored, a further `put` gives `mailbox_full` | this spec |
| 12 | `turn` on a token without a second present connection gives `no_peer` and makes no outbound request (checked with a mocked provider) | plan |
| 13 | `turn` with a peer (of another IP pseudonym) present calls the mocked provider once with lifetime 600 s and the API token, and returns the provider's `iceServers` with `ttl: 600`. No frame sent to any client contains the API token or key ID | plan; ADR 0005 |
| 14 | When the mocked provider returns `500` with a body, or does not answer within 5 s, the client gets `turn_unavailable`, and the frame contains nothing of the upstream body | this spec |
| 15 | Connect limit: the 20th upgrade from one IP within 60 s succeeds, the 21st gets `429` | plan |
| 16 | TURN limit: the 5th `turn` from one IP within 60 s succeeds, the 6th gets `rate_limited` with `retryAfter` | plan |
| 17 | Mailbox limit: the 10th `put` from one IP within 60 s succeeds, the 11th gets `rate_limited` | this spec |
| 18 | Token bucket: with the clock held still, 20 frames succeed and the 21st gets `rate_limited`; after 1 s, 5 more succeed | plan; spike P0a contract (ADR 0004) |
| 19 | The 101st `rate_limited` reply on one connection is followed by close code 1008 | this spec |
| 20 | Privacy: the upgrade carries `CF-Connecting-IP: 203.0.113.7`. After a session that runs every message type, that string appears in no DO storage row, no attachment, no frame and no HTTP response; the request that reaches the DO has none of the four IP headers | plan; RFC 5737 (documentation address) |
| 21 | Static checks: the wrangler configuration has `observability.enabled = false`; `signal/src/` contains no `console.` call; `signal/` (outside `spike-teavm/`) contains no hostname other than `localhost`, Cloudflare's public STUN host and the host of the TURN API | plan; ADR 0005 |
| 22 | A rate limiter that throws leads to `429` on connect and `rate_limited` on `turn` and `mailbox.put` | this spec |
| 23 | Missing `RL_PEPPER` gives `500` on upgrade; missing TURN secrets give `turn_unavailable` | this spec |
| 24 | Hibernation: after the DO is evicted (or its in-memory state is dropped in the test), A and B still exchange a relay on T and B's close still gives A `off` | Cloudflare docs, hibernation |
| 25 | `403` for a missing or foreign `Origin`, `426` for `/v1/ws` without upgrade, `404` for another path; no body contains request data | this spec |
| 26 | `web/` type-checks an import of `signal/src/protocol.ts` (checked in phase P4) | ADR 0004 |
| 27 | Only the exact string `{"t":"ping"}` is free. With the clock held still, 20 pings in another form (extra field, padding, spaces) get `pong` and the 21st gets `rate_limited` | review finding; Cloudflare pricing (billing of incoming messages) |
| 28 | Two addresses in one `/64` share one budget (mailbox: 5 + 5 puts use the 10, the 11th from a third address of the `/64` gets `rate_limited`); a neighbouring `/64` has its own; `::ffff:a.b.c.d` and `a.b.c.d` share one; `normaliseIp` maps the forms of RFC 4291, section 2.2 to one key | RFC 4291; this spec ("Normalised IP") |
| 29 | Connection caps: the 8th connection of one IP is accepted and the 9th upgrade gets `429`; a closed or server-dropped connection frees its slot; at the total cap the next upgrade gets `429` | this spec ("Connections") |
| 30 | Shared bucket: three connections of one IP send 20, 20 and 1 frames with the clock held still; the 41st frame gets `rate_limited` although its connection's own bucket is full; 500 ms later one frame passes, 499 ms later none | this spec ("Rate limits") |
| 31 | TURN peer rule: two connections of one IP (or one `/64`) on one token get `no_peer` and no provider call; a third holder with another IP is enough | this spec ("TURN credentials") |
| 32 | TURN daily budget: with 999 credentials used today the next is issued and the one after gets `turn_unavailable` without a provider call; at 00:00 UTC the budget restarts and the old day's counter is gone; a provider failure gives the credential back; a refused request uses none | this spec ("TURN credentials") |
| 33 | Mailbox cost: a `put` with 2,000 stored rows, a `put` refused by the cap and an alarm run with 2,000 stored rows each read fewer than 100 rows (`cursor.rowsRead`); the row counter equals the row count after puts and after the clean-up; 5 puts a minute apart share one alarm set at the first expiry plus 30 minutes; the alarm after a run is set at the earliest remaining expiry plus 30 minutes | this spec ("Invite mailbox", cost bound) |
