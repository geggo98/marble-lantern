# Spec: signalling Worker (`signal/`, plan phase P3)

**TL;DR:** `signal/` is a TypeScript Cloudflare Worker with one Durable Object class, `Rendezvous` in `signal/src/rendezvous.ts`. It only sets up online games. It tracks presence between contacts on 16-byte presence tokens and relays end-to-end encrypted blobs. It keeps an invite mailbox with five write-once slots per invite. It issues TURN credentials, valid for 10 minutes, at most 200 a day for the whole service. It closes a stale connection when a newer connection of the same installation claims its connection ID. It sees only opaque tokens, connection IDs, capabilities and encrypted blobs. It never stores or logs a client IP address. It starts on the Workers Free plan. The revision of 2026-12-07 makes this spec match ADR 0006 and the owner's decisions: it defines wire protocol version 2 on `/v2/ws`, which replaces version 1 ([Changes of 2026-12-07](#changes-of-2026-12-07)). [Security goals a to e](#security-goals-a-to-e-measurable-bounds) states the bounds that the security review checks; values that the revision derived carry the mark *(proposal)*. The Worker in `signal/src/` (commit b583fdf) still speaks version 1; [Code that must still follow](#code-that-must-still-follow) lists what changes before the web client of phase P4 connects and before the first deployment.

## Terms

- **Plan:** the online-mode plan that the project owner approved on 2026-12-06. It is not stored in this repository. This spec cites its sections "Architecture", "Presence and privacy", "Signalling Worker", "WebRTC", "Game integration" and "Opt-in". Every value that this spec takes from the plan is stated in this spec, in the row or section that cites the plan; a test takes its expected value from that statement.
- **Review plan of 2026-12-07:** the plan of the next waves of the online mode, [`2026-12-07-online-mode-next-waves.review.md`](2026-12-07-online-mode-next-waves.review.md), which the owner approved on 2026-12-07. Its section "Decisions you can change" records the owner's cap of 200 TURN credentials a day ("relay passes"). Its section "What you will get" names the five security goals (a) to (e).
- **Phases P0a to P8:** the steps of the plan. This spec names six of them. P0a is the spike that chose the language of the Worker ([ADR 0004](../adr/0004-signalling-worker-language.md)). P1 is the crypto suite in `web/src/online/crypto/` ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md)). P3 is this Worker. P4 is the web client: the transport (WebRTC connection and encrypted channel), which speaks this protocol; the plan puts it in the directory `web/src/online/transport`, which does not exist yet on 2026-12-07. P4 needs P1 and P3 (plan). P6 is the user interface, including the consent screen. P7 provisions and deploys the Worker from the owner's infrastructure repository, before the online mode goes live ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7").
- **Owner's infrastructure repository:** as defined in [ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Terms": a separate repository of the project owner. Its name stays out of this repository; a developer of phase P7 asks the owner for access.
- **Review finding of 2026-12-06:** a finding of the reviews of the first build of this Worker on 2026-12-06. Their records are not in this repository; each section that cites a finding states it in its Rationale or Limits.
- **ADR:** architecture decision record, in `docs/adr/`.
- **Decided by delegation 2026-12-06, revisit after the first tests:** the label of a choice that the owner left to the developers on 2026-12-06 ("make a good guess and test it in the first versions"). The owner reviews each such choice after the *first tests*, which [ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Terms", defines: the hallway test of the consent texts (an informal check of the texts with about five people, [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Recommended practice", row B7) is done and the online mode has run on the Cloudflare edge for four weeks after the first deployment of phase P7.
- **Proposal:** the mark *(proposal)* labels a bound that the revision of 2026-12-07 derived from the limits of this spec, from ADR 0005 or from ADR 0006, and that the owner has not confirmed. Tests and the security review treat it like any other value of this spec; the owner confirms or changes it.
- **Security goals (a) to (e):** the five goals that the security review of the review plan of 2026-12-07 checks for this Worker. They are (a) no unnecessary costs, (b) the service stays available, (c) no remote code execution, (d) only allowed information is passed on, and (e) reliably and on time.
- **Worker, Durable Object (DO), hibernation, workerd, isolate:** as defined in [ADR 0004](../adr/0004-signalling-worker-language.md), section "Terms". A hibernated DO is evicted from memory, but its WebSockets stay open. Its in-memory state is lost. Each WebSocket keeps an *attachment* of at most 16,384 bytes (Cloudflare docs, `serializeAttachment`, read on 2026-12-06).
- **Alarm:** the DO alarm API, which wakes the DO at a set time ([ADR 0004](../adr/0004-signalling-worker-language.md), section "Why criterion 5 fails").
- **Wrangler, binding:** Wrangler is Cloudflare's command-line tool that builds, runs (`wrangler dev`) and deploys a Worker; `signal/wrangler.jsonc` is its configuration file ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Terms"). A binding is a named resource that the configuration declares and the platform passes to the Worker in `env`: a DO namespace, a rate limiter, a secret or a variable.
- **ICE, STUN, TURN:** Interactive Connectivity Establishment (RFC 8445) finds a network path between two browsers; a Session Traversal Utilities for NAT (STUN) server tells a browser its public address; a Traversal Using Relays around NAT (TURN) server relays traffic when no direct path works ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Terms").
- **IP, UTC, KB, MB, GB, USD:** Internet Protocol address; Coordinated Universal Time; kilobyte (10³ bytes); megabyte (10⁶ bytes); gigabyte (10⁹ bytes); US dollars.
- **WAF, zone:** Cloudflare's Web Application Firewall filters requests before they reach the Worker. A zone is Cloudflare's configuration unit for one domain; WAF rules are set per zone.
- **Connection:** one WebSocket between one browser tab and the Worker.
- **Wire protocol version:** the version of the JSON messages between a browser and this Worker. The `hello` frame announces it and the path names it (`/v2/ws`). It is independent of protocol version 1 of ADR 0006, which versions the encrypted blobs and the session handshake (version byte `0x01`).
- **Pairing, contact:** pairing is the in-app exchange that turns an invite into a contact: the key bundles travel end-to-end encrypted through the invite mailbox, and the two users compare six-digit codes, the short authentication string (SAS) ([ADR 0004](../adr/0004-signalling-worker-language.md), "Terms"; the steps: [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), "Pairing over the mailbox"). A contact is a person the user paired with ([ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Terms").
- **Pair secret, installation secret:** a pair secret is a secret that two contacts share after pairing; only the two clients know it. An installation secret is 32 random bytes per installation, created at opt-in ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), "Terms").
- **Presence token (token):** 16 bytes that both contacts of a pair derive for each UTC day d, `KDF(pairSecret, "", "presence", pairCtx ‖ u32(d), 16)` ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), D10, "Pair keys and presence tokens"). A client also subscribes padding tokens of the same length, which the server cannot tell apart from real ones. For the server every token is an opaque value. Wire protocol version 1 used 32-byte tokens and called them rendezvous tokens.
- **Connection ID:** 16 bytes that an installation derives for each UTC day d, `connId(d) = KDF(installSecret, "", "connection id", u32(d), 16)` ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), "Pair keys and presence tokens"). For the server it is an opaque value. A connection tells the server its connection ID with the request `claim` ([Connection ID](#connection-id)).
- **Invite ID:** 32 bytes that the client derives from the one-time invite secret; ADR 0006 calls it `mailboxId`. For the server it is an opaque mailbox key.
- **Mailbox, slot, live:** a mailbox is the server-side store of one pairing under one invite ID. It has five slots, `offer`, `answer`, `confirm`, `sasOkB` and `sasOkA`, and each slot is written at most once ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), "Pairing over the mailbox"). A mailbox is *live* from the accepted write of its offer until it is deleted or expires ([Invite mailbox](#invite-mailbox)).
- **Blob:** bytes that the clients encrypted end to end. The server never decrypts or parses a blob.
- **Capability, verifier:** a capability is 32 random bytes that authorise mailbox writes and the delete: `capA` of the inviter and `capB` of the invitee. Its verifier is `SHA-256(cap)`, 32 bytes. A client sends the verifier with its first write (`vA` with the offer, `vB` with the answer) and the capability itself with its later writes and with a delete. The server stores only the verifiers ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), "Terms").
- **`ratelimit` binding:** the Workers rate limiter: period 10 s or 60 s, counted per Cloudflare location, approximate ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Cloudflare: limits and prices", which cites the Cloudflare docs of the rate limit binding).
- **Normalised IP:** the client IP as a limit key. An IPv4 address stays as it is. An IPv4-mapped IPv6 address (`::ffff:a.b.c.d`, RFC 4291, section 2.5.5.2) becomes its IPv4 address. Any other IPv6 address becomes its first 64 bits (its `/64` prefix). Anything that is not an address becomes the shared key `unknown`. The function `normaliseIp` in `signal/src/ip.ts` computes it. Origin: review finding of 2026-12-06. Rationale: one IPv6 host usually controls a whole `/64` (2^64 addresses), and a limit per full address would give every new address a fresh budget. Limits: a `/64` can hold many real users (a mobile carrier, a campus), who then share one budget; a host with a larger prefix (`/48`) still gets one budget per `/64`; 6to4, Teredo and NAT64 addresses are treated as plain IPv6.
- **IP pseudonym:** `HMAC-SHA-256(RL_PEPPER, normalised IP)`, truncated to 16 bytes. `RL_PEPPER` is a secret binding.
- **Attacker budget:** k addresses, that is k IPv4 addresses or IPv6 `/64` prefixes and so k IP pseudonyms, each of which sends at the highest rate that the limits of this spec allow, for the stated time. A bound that needs more, such as a known presence token, says so.
- **TURN provider:** the code that obtains TURN credentials. Version 2 has one implementation, Cloudflare's `generate-ice-servers` API ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Switching the backend").

## Intent

Two browsers that want to play must find each other, exchange encrypted connection offers, and, when no direct path exists, get TURN credentials. A server is needed for that, and it is the only place where the online mode meets infrastructure that the players do not control. So the server must know as little as possible: it learns which opaque tokens meet, never who the players are, never what they say, and never keeps their IP addresses. Its limits must bound what abuse can take from the free Cloudflare plan and how many TURN credentials abuse can obtain. The TURN bill has no spending limit ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Cloudflare: limits and prices"). The service starts on the Workers Free plan. The daily TURN credential budget of [TURN credentials](#turn-credentials) bounds the number of relays, not the TURN cost; the cost alarm and the kill switch of phase P7 watch the cost ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7", condition 2), and the budget stays at 200 until both exist (owner's decision of 2026-12-07). The owner moves the account to Workers Paid on the first day on which a free daily limit runs out; a notice that phase P7 sets up tells the owner ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Decided items", item 5, and "Requirements for P7", condition 5).

## Goals

1. Presence: a client learns which of its tokens another connection holds right now, and nothing else.
2. Relay: a client sends a blob to the other connections on a token it holds.
3. Invite mailbox: five write-once slots per invite ID, each written only with its verifier or capability. A capability deletes the whole mailbox. The mailbox lives 48 hours from its offer. Whoever knows the invite ID reads the slots.
4. TURN: a client gets credentials with a lifetime of 10 minutes. It gets them only while a peer with another IP pseudonym is present on the same token, and only while the daily budget of 200 credentials lasts.
5. One connection per installation: a connection claims its connection ID, and the server closes an older connection with the same connection ID.
6. Abuse limits that bound the use of the request quota and the number of TURN credentials, with the bounds of [Security goals a to e](#security-goals-a-to-e-measurable-bounds).
7. A message contract in the file `signal/src/protocol.ts` that the web client (phase P4) imports.

## Non-goals

- Accounts, logins, cookies or any client identifier beyond the connection and its daily connection ID.
- Game logic or move validation. The peers validate every move with `GameController.play()` in `web/src/game/game.ts` (plan, "Game integration").
- Decryption, key handling or inspection of blobs. The crypto suite is phase P1 and ADR 0006. The server hashes a presented capability to compare it with a verifier and does nothing else with it.
- Checking consent. The Worker cannot know whether a user consented; the client makes no request without consent (plan, "Opt-in"), and phase P6 tests that. [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md) specifies the consent text.
- Store-and-forward of relay blobs. A relay to an absent peer fails; only the mailbox stores data.
- Push notification when a mailbox slot is written. Clients read the mailbox with `mailbox.get`.
- Deleting a single slot, or a mailbox without a capability. A mailbox that no client deletes ends by expiry: 48 hours after its offer, at most 49 hours with the clean-up ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), D15; [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), D6). Whether the client sends a delete when the user withdraws consent is ADR 0007's matter.
- The coturn credential implementation of ADR 0005, option 3. It is built only if the owner chooses that option.
- Provisioning: custom domain, the WAF rule, the secret values, deployment. That is phase P7 in the owner's infrastructure repository (section [Terms](#terms)).
- Changes to `signal/spike-teavm/`. It stays as the evidence of [ADR 0004](../adr/0004-signalling-worker-language.md) (ADR 0004, "Status": "the spike sources stay as evidence", decided by delegation 2026-12-06, revisit after the first tests).
- German and English texts. The server sends error codes, not user-facing text.
- Wire protocol version 1 next to version 2. No client uses version 1, so the Worker serves only `/v2/ws`.

## Wire protocol, version 2

```mermaid
sequenceDiagram
  participant A as Browser A
  participant W as Worker
  participant D as Rendezvous DO
  participant B as Browser B
  A->>W: GET /v2/ws (Upgrade, Origin)
  W->>W: origin policy, RL_CONNECT(IP pseudonym)
  W->>D: forward upgrade, IP headers removed, pseudonym added
  D-->>A: hello {v:2, stun, limits}
  A->>D: claim {connId}
  D->>D: close an older connection with this connId (code 4000)
  D-->>A: ok
  A->>D: subscribe {tokens}
  D-->>A: ok, presence {on:[], off:[]}
  B->>D: claim, then subscribe {tokens incl. T}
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
| Endpoint | `GET /v2/ws` with a WebSocket upgrade; `wss://` in production | this spec; the path carries the version |
| Frames | text frames only, UTF-8 JSON, one message per frame | this spec |
| Message | a JSON object whose string field `t` names the message type; the fields of the tables below sit next to `t`, for example `{"t":"ok","id":1}`. A client frame that is no object or has no string `t` gets `bad_request` | this spec |
| Frame size | a client frame has at most 32,768 bytes; a larger one closes the connection with code 1009. `limits.frame` in `hello` states this limit. Server frames are not bound by it: a `mailbox` reply with five blobs of 16,384 bytes has about 110,000 bytes | this spec; 1009 "message too big" from RFC 6455, section 7.4.1 |
| Binary frame | closes the connection with code 1003 | RFC 6455, section 7.4.1 ("unsupported data") |
| Version | the first server frame is `hello` with `v: 2`. A breaking change gets a new path (`/v3/ws`). Version 2 replaced version 1 (`/v1/ws`) on 2026-12-07 | ADR 0005, "Switching the backend" |
| Claim | the first request of a connection, other than a ping, is `claim`. Until then every other request gets `not_claimed` and changes nothing | ADR 0006, "Presence confirmation"; this spec |
| Unknown fields | ignored in both directions | this spec, so that version 2 can grow by optional fields |
| Unknown `t` | error `unknown_type`; the connection stays open | this spec |

### Field formats

| Name | Format | Source |
|---|---|---|
| `B16` | exactly 16 bytes, base64url without padding (RFC 4648, section 5): 22 characters. Used for tokens and the connection ID | ADR 0006, D10 and "Pair keys and presence tokens" (both 16 bytes); RFC 4648 |
| `B32` | exactly 32 bytes, base64url without padding: 43 characters. Used for the invite ID, a capability and a verifier | ADR 0006, "Invite link" (`mailboxId`, 32 bytes) and "Terms" (capability, 32 bytes); FIPS 180-4 (SHA-256, 32 bytes) |
| canonical | the server rejects a `B16` or `B32` value that does not decode to its length or that is not canonical: decode, then encode, must give the same string | RFC 4648, section 3.5 |
| `Blob` | 1 to 16,384 bytes, base64url without padding: at most 21,846 characters, canonical | plan, "Signalling Worker" ("blob ≤ 16 KB", which this spec reads as 16,384 bytes) |
| `Slot` | one of the strings `"offer"`, `"answer"`, `"confirm"`, `"sasOkB"`, `"sasOkA"` | ADR 0006, "Pairing over the mailbox" |
| `id` | optional integer from 0 to 2,147,483,647, chosen by the client; the server copies it into the reply (`ok`, `mailbox`, `turn` or `error`). The reply to a request without `id` has no `id` | this spec |
| `RTCIceServer` | the WebRTC dictionary `{urls, username?, credential?}` | W3C WebRTC, `RTCIceServer` |

### Client to server

Every request in this table except `claim` and `ping` gets `not_claimed` before the connection has claimed its connection ID.

| `t` | Fields | Success reply | Error codes |
|---|---|---|---|
| `claim` | `id`, `connId: B16` | `ok {id}` | `bad_request` (also for a second `claim` on the same connection), `rate_limited` |
| `subscribe` | `id`, `tokens: B16[1..200]` | `ok {id}`, then `presence` | `bad_request`, `too_many_tokens`, `token_full`, `rate_limited` |
| `unsubscribe` | `id`, `tokens: B16[1..200]` | `ok {id}` | `bad_request`, `rate_limited` |
| `relay` | `id`, `token: B16`, `blob: Blob` | `ok {id}` | `bad_request`, `too_large`, `not_subscribed`, `no_peer`, `rate_limited` |
| `mailbox.write` | `id`, `inviteId: B32`, `slot: Slot`, `blob: Blob`, and `verifier: B32` for the slots `offer` and `answer`, or `cap: B32` for the slots `confirm`, `sasOkB` and `sasOkA`. A request with the other field, or with both, gets `bad_request` | `ok {id}` | `bad_request`, `too_large`, `rate_limited`, `mailbox_full`, `mailbox_gone`, `slot_taken`, `bad_capability`, `out_of_order`, `server_error` |
| `mailbox.get` | `id`, `inviteId: B32` | `mailbox {id, inviteId, slots}` | `bad_request`, `rate_limited`, `mailbox_gone`, `server_error` |
| `mailbox.delete` | `id`, `inviteId: B32`, `cap: B32` | `ok {id}` | `bad_request`, `rate_limited`, `mailbox_gone`, `bad_capability`, `server_error` |
| `turn` | `id`, `token: B16` | `turn {id, iceServers: RTCIceServer[], ttl: 600}` | `bad_request`, `not_subscribed`, `no_peer`, `rate_limited`, `turn_unavailable` |
| `ping` | none (extra fields are ignored) | `pong` | none, except `rate_limited` for a ping in any other form than the exact string `{"t":"ping"}` |

A frame passes these checks in this order, and the first that fails gives the reply: the token buckets ([Rate limits](#rate-limits)), the message format and the field formats, the claim, then the checks of its type.

### Server to client

A server frame carries exactly the fields of its row, `t` included, and no other field.

| `t` | Fields | When |
|---|---|---|
| `hello` | `v: 2`, `stun: RTCIceServer[]`, `limits: {tokens: 200, blob: 16384, frame: 32768}` | first frame after the upgrade |
| `ok` | `id` (if the request had one) | a request succeeded |
| `presence` | `on: B16[]`, `off: B16[]`; both fields are always present, an unused one as an empty array | after each `subscribe`, with `on` listing every distinct token of that `subscribe` message that another connection holds, also a token that this connection already held and that was already `on`. Later only when a token this connection holds changes state for it: `on` when a second connection starts to hold it, `off` when this connection becomes its only holder |
| `relay` | `token: B16`, `blob: Blob` | another connection relayed a blob on a token this connection holds |
| `mailbox` | `id` (if the request had one), `inviteId`, `slots: {offer, answer, confirm, sasOkB, sasOkA}`, each a `Blob` or `null`; all five keys are always present | reply to `mailbox.get` on a live mailbox |
| `turn` | `id` (if the request had one), `iceServers`, `ttl` | reply to `turn` |
| `pong` | none | reply to `ping` |
| `error` | `id` (if the request had one), `code`, `retryAfter` (only with `rate_limited`): 60 seconds after a refusal by a `ratelimit` binding; after a refusal by a token bucket, the time until the bucket that refused holds one token again (section [Rate limits](#rate-limits) gives the order of the two buckets), rounded up to whole seconds, at least 1 | a request failed |

### Error codes

| Code | Meaning | For a pairing write (ADR 0006, "Writes and retries") |
|---|---|---|
| `bad_request` | malformed JSON, a field outside its format, the wrong capability field for the slot, or a second `claim` | retried |
| `unknown_type` | the value of `t` is not in [Client to server](#client-to-server) | — |
| `not_claimed` | a request other than `claim` or `ping` before the claim | — |
| `too_many_tokens`, `token_full` | the limits of [Presence, relay and the 200-token limit](#presence-relay-and-the-200-token-limit) | — |
| `too_large` | a blob decodes to more than 16,384 bytes | retried |
| `not_subscribed`, `no_peer` | the token rules of `relay` and `turn` | — |
| `mailbox_full` | an offer while 2,000 live mailboxes are stored | retried |
| `mailbox_gone` | no live mailbox under the invite ID | final |
| `slot_taken` | the slot already holds a blob | the client reads the slot: its own blob, byte for byte, counts as accepted; another blob is final |
| `bad_capability` | the capability does not match the verifier that the request needs | final |
| `out_of_order` | the slot before it in the order `offer`, `answer`, `confirm`, `sasOkB`, `sasOkA` is empty | retried |
| `rate_limited` | a token bucket or a `ratelimit` binding refused the frame | retried |
| `turn_unavailable` | no credential: daily budget used up, TURN secret missing, provider failure, or storage failure | — |
| `server_error` | a storage call failed | retried |

### Close codes

| Code | When | Source |
|---|---|---|
| 1003 | a binary frame | RFC 6455, section 7.4.1 |
| 1008 | more than 100 `rate_limited` replies on one connection | RFC 6455, section 7.4.1 ("policy violation"); this spec |
| 1009 | a client frame of more than 32,768 bytes | RFC 6455, section 7.4.1 |
| 4000 | a newer connection claimed the same connection ID ([Connection ID](#connection-id)) | RFC 6455, section 7.4.2 (4000 to 4999 for private use); this spec |

### HTTP responses before the upgrade

The Worker checks a request against the rows in this order; the first row that matches gives the response.

| # | Request | Response |
|---|---|---|
| 1 | a path other than `/v2/ws`, `/v1/ws` included, or a method other than `GET` | `404` |
| 2 | no `Upgrade: websocket` header | `426` |
| 3 | `Origin` fails the [origin policy](#origin-policy) | `403` |
| 4 | the secret `RL_PEPPER` is missing (section "Privacy constraints") | `500` |
| 5 | connect limit reached, or the rate limiter fails | `429` with `Retry-After: 60` |
| 6 | a connection cap is reached (section "Connections") | `429` with `Retry-After: 60` |
| 7 | any other request | `101` |

Response bodies are empty or a fixed short text. They never echo request data.

### Origin policy

- The Worker accepts an upgrade only if the request's `Origin` header equals one entry of `ALLOWED_ORIGINS` as an exact, case-sensitive string ([Decided](#decided), row `ALLOWED_ORIGINS`). A missing header, the value `null`, the empty string, another scheme, host or port, a trailing slash or a path, and another letter case get `403`. An empty `ALLOWED_ORIGINS` refuses every upgrade. An entry `*` matches only the header value `*`.
- Production *(proposal)*: phase P7 sets `ALLOWED_ORIGINS` to exactly one entry, `https://<app origin>`, the origin of the app that [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), D12, requires. A local origin such as `http://localhost:5173` appears only in `signal/wrangler.jsonc` and in the test configuration of this repository. P7 checks the deployed value.

Origin: ADR 0006, D12 (the online mode ships only from an origin that serves nothing else) and "Actors and trust assumptions" (a copy of the app at another origin is attacker code). The browser writes `Origin` in the serialisation of RFC 6454, section 6.2: scheme and host in lower case, and the port only when it is not the default port. The exact comparison is this spec; the production value is a proposal of 2026-12-07.
Rationale: a browser sets `Origin` itself, and a script cannot change it. So the check stops a web page of another origin, a copy of the app included, from using the service through a visitor's browser. An exact string comparison leaves no parser to get wrong.
Limits: a client outside a browser sends any `Origin` it likes, so the check is no access control against it; the limits of this spec bound such clients. A copy of the app at another origin can still reach the service through a server of its own that sets the header ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), residual risk 9).

Origin of the wire protocol: the plan ("Signalling Worker") for the message set and the blob size. ADR 0005 for the `hello` frame, the STUN list from the server and the version in the first message. ADR 0006 for the 16-byte tokens, the connection ID and the mailbox rules. The frame limit of 32,768 bytes, `ping`, the error codes, the close code 4000, the order of checks and the HTTP table are decisions of this spec.
Rationale: one small, fixed contract lets the client (phase P4) and a possible second backend run the same tests (ADR 0005, "A shared conformance suite"). A canonical encoding gives each token exactly one string, so equal tokens compare equal as strings. A fixed order of checks makes every error reply predictable for tests and clients.
Limits: version 2 only. A `/v3/ws` may change any row; the server may serve both paths during a transition.

## Presence, relay and the 200-token limit

- A connection holds at most 200 distinct tokens at a time, summed over all `subscribe` messages. Duplicates count once. A `subscribe` that would exceed 200 fails as a whole with `too_many_tokens` and changes nothing.
- At most 4 connections hold one token. A token is *full* for a connection when 4 other connections hold it; a token that the connection already holds is never full for it. A `subscribe` that contains a full token fails as a whole with `token_full` and changes nothing. A `subscribe` that breaks both limits gets `too_many_tokens`.
- A connection sees a token as `on` exactly when it holds the token **and** at least one other connection holds it. It receives no frame about a token it does not hold, and no count of connections.
- `relay` reaches every other connection that holds the token, without any sender information. With no other connection the reply is `no_peer`.
- `unsubscribe` of a token the connection does not hold is a no-op. A closed connection leaves all its tokens; the remaining holders get `off` where they are now alone.
- Tokens live in memory and in the WebSocket attachments only, never in DO storage.

Origin: the plan ("Presence and privacy", "Signalling Worker"); the token length of 16 bytes: ADR 0006, D10; the cap of 4 per token is this spec.
Rationale: only the two contacts can compute a token, so presence leaks only to contacts. The cap of 4 covers two tabs on each side and stops a leaked token from collecting many listeners. ADR 0006, D10, pads the token set to a multiple of 8. It also holds the neighbouring day's tokens within 10 minutes of midnight UTC. So 200 tokens fit at most 96 contacts (ADR 0006, "Pair keys and presence tokens", "Contact limit").
Limits: the server still sees which tokens share one connection; ADR 0006, residual risk 1, names this. Padding hides the exact number of contacts, not which tokens two connections share.

## Connection ID

- A connection sends `claim {connId}` once, as its first request other than `ping`. Until then the server answers every other request with `not_claimed` and changes nothing. A second `claim` on the same connection gets `bad_request` and changes nothing.
- When a connection claims a connection ID that an older open connection has claimed, the server first closes the older connection with code 4000, then replies `ok` to the claim. The older connection leaves all its tokens as any closed connection does: each remaining holder that is now alone on a token gets `off`, and the older connection's slot under the connection caps is free at once. This holds whatever the IP pseudonyms of the two connections are.
- The server compares connection IDs as strings and does nothing at 00:00 UTC. A connection opened before midnight keeps its claim; a newer connection of the next UTC day claims another ID and does not replace it.
- The connection ID lives in DO memory and in the attachment of its connection only. The server never sends it in a frame, never stores it and never logs it. After hibernation the DO rebuilds the map of claimed IDs from the attachments.
- Client side, phase P4: after close code 4000 the client does not reconnect on its own.

Origin: ADR 0006, "Presence confirmation", paragraph "One connection per installation": "At connect the client sends `connId(d)`, and the server SHOULD close an older connection with the same ID (P3)"; ADR 0006, "Consequences", bullet P3. The request `claim`, the code `not_claimed`, the close code 4000 and the rule for the client after 4000 are this spec.
Rationale: an installation holds one signalling connection ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), D13). After a network change or a suspended tab, the old WebSocket can stay half-open on the server, because the server sends no keep-alive. It would keep its tokens, so a contact would never get `off`, and it would keep a connection slot. The claim of the new connection ends it. The server learns nothing new: the token set of a connection already links its reconnects within a day (ADR 0006). A required claim gives every connection that holds tokens an ID that a later claim can match. A client that does not reconnect after 4000 keeps two live connections of one installation, for example after a copied browser profile, from closing each other in a loop.
Limits: only a connection of the same UTC day is replaced; a half-open connection of the previous day stays until the platform reports its close, and ADR 0006 gives no bound for it. Whoever knows a connection ID can close that connection; only the installation and the server know it, and the server is trusted for availability only (ADR 0006, "Actors and trust assumptions"). A client that never claims can hold an idle connection; the connection caps bound that. If 8 connections of one IP pseudonym are open, a ninth upgrade from that pseudonym gets `429` before it can claim.

## Invite mailbox

```mermaid
stateDiagram-v2
  [*] --> offer: write offer with vA
  offer --> answer: write answer with vB
  answer --> confirm: write confirm with capA
  confirm --> sasOkB: write sasOkB with capB
  sasOkB --> sasOkA: write sasOkA with capA
  offer --> gone: delete or expiry
  answer --> gone: delete or expiry
  confirm --> gone: delete or expiry
  sasOkB --> gone: delete or expiry
  sasOkA --> gone: delete or expiry
  gone --> [*]
```

Each state names the last slot written. Before the checks of this table, a request passes the token buckets, the field formats, the claim and, for a write or a delete, the limit `RL_MAILBOX` ([Rate limits](#rate-limits)).

| Request | Checks, in this order; the first that fails gives its code | Effect |
|---|---|---|
| `mailbox.write`, slot `offer`, with `verifier` | 1. a live mailbox exists under the invite ID: `slot_taken`. 2. 2,000 live mailboxes are stored: `mailbox_full` | creates the mailbox with the expiry `now + 172,800,000 ms`, stores the blob in `offer` and the verifier as `vA` |
| `mailbox.write`, slot `answer`, with `verifier` | 1. no live mailbox: `mailbox_gone`. 2. `answer` holds a blob: `slot_taken` | stores the blob in `answer` and the verifier as `vB` |
| `mailbox.write`, slot `confirm`, with `cap` | 1. no live mailbox: `mailbox_gone`. 2. `SHA-256(cap) ≠ vA`: `bad_capability`. 3. `confirm` holds a blob: `slot_taken`. 4. `answer` is empty: `out_of_order` | stores the blob in `confirm` |
| `mailbox.write`, slot `sasOkB`, with `cap` | 1. `mailbox_gone` as above. 2. no `vB` stored, or `SHA-256(cap) ≠ vB`: `bad_capability`. 3. `sasOkB` holds a blob: `slot_taken`. 4. `confirm` is empty: `out_of_order` | stores the blob in `sasOkB` |
| `mailbox.write`, slot `sasOkA`, with `cap` | 1. `mailbox_gone` as above. 2. `SHA-256(cap) ≠ vA`: `bad_capability`. 3. `sasOkA` holds a blob: `slot_taken`. 4. `sasOkB` is empty: `out_of_order` | stores the blob in `sasOkA` |
| `mailbox.delete`, with `cap` | 1. `mailbox_gone` as above. 2. `SHA-256(cap)` equals neither `vA` nor a stored `vB`: `bad_capability` | deletes the whole mailbox from storage in this request |
| `mailbox.get` | 1. `mailbox_gone` as above | replies `mailbox` with the five slots, an empty slot as `null`; never `vA` or `vB` |

A refused request changes no slot, no verifier and no expiry. `mailbox.get` deletes nothing.

**Lifetime, one rule.** A mailbox is live from its accepted offer write until the earlier of an accepted `mailbox.delete` and its expiry, `offer time + 172,800,000 ms` (48 hours). It is expired when `now ≥ expiry`. All five slots share this expiry; no later write moves it. Every request on an expired or deleted mailbox gets `mailbox_gone`, also before the clean-up has run. Expired mailboxes are deleted from storage at the latest 1 hour after their expiry (the clean-up alarm below: at most 30 minutes after). An offer write under an invite ID whose mailbox is gone creates a new mailbox.

**Capacity.** At most 2,000 live mailboxes. While 2,000 live mailboxes are stored, every offer write fails with `mailbox_full`; writes into existing mailboxes go on. This bounds the stored blobs to 2,000 × 5 × 16,384 bytes = 163,840,000 bytes (about 164 MB), plus 64 bytes of verifiers per mailbox.

**Cap check.** The storage keeps a counter of the stored mailboxes. It counts expired mailboxes until they are deleted, so it is never below the number of live mailboxes. While the counter is below 2,000, an offer write checks the cap against the counter and scans no table. When the counter has reached 2,000, the offer write first deletes the expired mailboxes and corrects the counter, then checks again; so the cap applies to live mailboxes. An accepted delete lowers the counter by 1.

**Cost bound.** The storage keeps one row per mailbox, keyed by the invite ID, with an index on the expiry. Each mailbox request reads at most 5 rows and writes at most 5 rows, apart from deleting expired mailboxes; so does each alarm run. A mailbox request is an accepted or refused write, a read or a delete. The rows count as the sums of `rowsRead` and `rowsWritten` over the cursors that the DO SQL API `ctx.storage.sql.exec()` returns. Deleting expired mailboxes reads each expired row once, through the index on the expiry, whether an offer write at the cap or the alarm deletes it. So all deletions together read at most as many rows as were written. The clean-up alarm is set to the earliest remaining expiry plus 30 minutes, so rows that expire in that window go in one run (at most 48 runs a day).

**What the storage holds.** The mailbox rows (invite ID, expiry, `vA`, `vB`, five slots) and a table of counters, nothing else. The counters hold numbers only: the number of stored mailboxes and the number of TURN credentials issued on the current UTC day. The storage holds no token, IP, pseudonym, connection ID or capability. A presented capability exists only in memory while the DO handles its request: the DO hashes it with `crypto.subtle.digest("SHA-256", …)` over its 32 decoded bytes, compares the hash with the verifier and drops it.

Origin: ADR 0006, "Pairing over the mailbox", for the five write-once slots, the table of what the server accepts and the delete on request. The same section gives the reads that never return `vA` or `vB`, the 48 hours after the first write and the deletion from storage at most 1 hour later. Further sources are ADR 0006, D9 and D15, and ADR 0006, "Negative tests", item "Mailbox server (P3)". ADR 0006, "Consequences", says: "P3 must match this ADR before P4 connects to it". The order of checks, the error codes, the cap of 2,000 mailboxes, the one row per mailbox and the cost bound of 5 rows are this spec (2026-12-07). The cost bound follows from two review findings of 2026-12-06, which measured in local workerd the `rowsRead` property of the cursor that the DO SQL API returns (a full scan per `put`, 2,000 rows read for 2,000 stored). The one lifetime from the offer replaces the rule of 2026-12-06, up to 8 blobs per invite ID with one expiry 48 hours after the first put, which no code implemented ([Changes of 2026-12-07](#changes-of-2026-12-07)).
Rationale: a holder of a leaked invite link knows the invite ID but no capability. It can read the slots and answer before the invitee, but it cannot write the confirmation or an SAS confirmation and cannot delete the mailbox (ADR 0006, threat row "Holder of a leaked invite secret"). Write-once slots make a repeated write after a lost acknowledgement harmless: the client reads the slot, finds its own blob and counts the write as accepted (ADR 0006, "Writes and retries"). Because the DO checks the capability before the state of the slot, a write without the capability learns nothing that a read would not show. The lifetime starts at the offer, and A writes the offer after it created the invite, so the mailbox lives at least until the pairing deadline as A's clock counts it (ADR 0006, "Deadline and lifetimes"). A plain JavaScript comparison of the verifier can leak its bytes through timing; finding `capA` from `vA` is still a preimage search on SHA-256 (ADR 0006, "Pairing over the mailbox"). The cap of 2,000 mailboxes keeps the storage bound of version 1, 10,000 blobs of 16,384 bytes. The global cap stops one attacker from filling storage with unguessable invite IDs.
Rationale (cost): the free plan allows 5 million SQLite rows read and 100,000 rows written per day (Cloudflare Durable Objects pricing, read 2026-12-06); after that, storage calls fail until 00:00 UTC. Each update of an index counts as one more row written (Cloudflare docs, SQLite storage API, read 2026-12-07). One row per mailbox and a counter keep each request at a few rows; a scan per request, or one row per slot, would multiply the rows that every request reads and writes. [Security goals a to e](#security-goals-a-to-e-measurable-bounds) relies on the bound of 5 rows.
Limits: one IP pseudonym fills the cap of 2,000 live mailboxes in 200 minutes. `RL_MAILBOX` lets it write 10 offers a minute under fresh invite IDs, and each of these mailboxes lives 48 hours (inference from the limits of this spec, not measured). While the flood goes on, every new invite fails with `mailbox_full`; pairings already started go on. More `/64` prefixes fill the cap faster. This is a denial of service of new pairings, not a storage overflow; the WAF rule of phase P7 is the next layer. The server keeps no tombstone, so an invite ID whose mailbox is gone can carry a new mailbox (ADR 0006, "Reviewed and rejected", alternative to R17 and R22). A client never reuses an invite ID, and the checks of ADR 0006, step 2, reject an offer that A did not sign. Whoever knows the invite ID reads every slot and learns which slots are filled (ADR 0006, "Who learns what"). The server checks no size per slot beyond 16,384 bytes. Not measured on the edge.

## TURN credentials

- `turn {token}` succeeds only if the requesting connection holds the token **and** at least one other connection with a **different IP pseudonym** holds it at that moment. Otherwise the reply is `not_subscribed` or `no_peer`, and the TURN API is not called.
- The service issues at most 200 credentials per UTC day, all users together. The count is a number in DO storage (no personal data). Above it the reply is `turn_unavailable` and the TURN API is not called (fail closed). A credential that the provider failed to issue is given back. The count restarts at 00:00 UTC. The budget stays at 200 until the cost alarm and the kill switch of [ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7", condition 2, exist; a raise after that is the owner's decision.
- The credentials have a lifetime of 600 s. The Worker asks the provider for exactly that lifetime and returns `ttl: 600`. The client asks again before it expires (client side, phase P4).
- The API token (`TURN_KEY_API_TOKEN`) and key ID (`TURN_KEY_ID`) stay in the Worker. They never appear in a frame, an error, an HTTP response, storage or a log. An upstream failure becomes `turn_unavailable` without the upstream body. The request to the provider carries the key ID in its URL, the API token in its `Authorization` header and the body `{"ttl":600}`, and nothing of a client.
- The `hello` frame carries the STUN list from the variable `STUN_URLS`; the client hard-codes no ICE server.

Origin: the plan ("Signalling Worker", "WebRTC") and ADR 0005 ("TURN has no spending limit", "Switching the backend"). The peer rule with a different pseudonym, the daily budget and the 600 s lifetime come from the review finding of 2026-12-06. The number 200 is the owner's decision of 2026-12-07 (review plan of 2026-12-07, "Decisions you can change": "Relay passes per day: at most 200 (your choice), raised only after the cost alert and the kill switch exist"). It replaces the budget of 1,000 that this spec, ADR 0005 and ADR 0006 (decided item 9) named on 2026-12-06.
Rationale: TURN is the one cost without a hard cap (0.05 USD per GB; the first 1,000 GB each month are free; ADR 0005, "Cloudflare: limits and prices"). A present peer is **not** a cost control: the client chooses the token, so one attacker with two connections is a peer. The peer rule only removes the cheapest form of that attack (two connections from one address). What bounds the number of relays is the daily budget: a hard limit on how many credentials the service hands out. 200 credentials a day carry about 50 relayed games a day, about 1 game around the clock. This assumes that a game lasts 30 minutes and that its relaying player needs 4 credentials of 600 s, because three credentials, each renewed shortly before it expires, cover a little less than 1,800 s ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "TURN traffic and its cost", base case, assumption 5). In the pessimistic case, in which both players relay, they carry 25 games a day, about 0.5 around the clock. Their traffic, about 450 MB a day in both cases, stays far inside the free TURN allowance. A player who turns on "Hide my IP address" ([ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Controls") sends every game through TURN and so draws on the same budget. A short lifetime means a leaked credential is worth less.
Limits: the bandwidth of one credential is not limited by this code, and whether Cloudflare limits one allocation is unconfirmed (ADR 0005), so the budget bounds the number of credentials, not the bytes. Two addresses (two IPv4 addresses or two `/64` prefixes) that hold one token suffice to use up the daily budget. `RL_TURN` lets each of them request 5 credentials a minute, so one of them uses up 200 credentials in 40 minutes, both together in 20 minutes (inference from the limits of this spec, not measured). Then TURN is blocked for honest users until 00:00 UTC: a denial of service. The bill has no confirmed bound, because the bytes of one credential are not limited. If each credential serves only one TURN client and Cloudflare throttles that client at about 100 Mbit/s, one credential moves at most 7.5 GB. Then 200 credentials move at most 1,500 GB a day, about 75 USD. Neither assumption is confirmed; if one credential can serve k clients at once, the bound grows k-fold, and if the throttle does not hold, the abuser's own bandwidth sets the cost ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Cloudflare: limits and prices", bullet "TURN has no spending limit"). The cost alarm and the kill switch on the TURN key, which phase P7 must set, are the only stop ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7", condition 2). Two honest players in one `/64` or behind one IPv4 address (carrier NAT) get `no_peer`. Usually they reach each other directly. For a player who turned on "Hide my IP address", the app never falls back to a direct path on its own: it shows that player text W-RELAY-BUSY, and the game starts only if the player chooses "Play directly this time" ([ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Design rules", rule 7, and "What the app shows when", row S10).

## Rate limits

| Limit | Value | Where | Key | Source |
|---|---|---|---|---|
| WAF rule | set in phase P7 | zone, before the Worker | client IP | plan, "Signalling Worker" |
| Connect | 20 per 60 s | `ratelimit` binding `RL_CONNECT`, in the Worker before the upgrade | IP pseudonym | plan |
| TURN | 5 per 60 s | `ratelimit` binding `RL_TURN` | IP pseudonym | plan |
| Mailbox write | 10 per 60 s; every `mailbox.write` and `mailbox.delete` that passes the field formats and the claim counts, also one that the mailbox rules then refuse | `ratelimit` binding `RL_MAILBOX` | IP pseudonym | this spec |
| Messages | token bucket, capacity 20, refill 5 per second, every client frame except the exact string `{"t":"ping"}` | DO memory, per connection | connection | plan; values from spike P0a (ADR 0004) |
| Messages per IP | token bucket, capacity 40, refill 2 per second, same frames as above, shared by all connections of one IP pseudonym | DO memory | IP pseudonym | this spec (review finding of 2026-12-06) |
| Abuse | more than 100 `rate_limited` replies on one connection close it with code 1008 | DO memory | connection | this spec; 1008 "policy violation", RFC 6455 |

If a `ratelimit` binding throws or is missing, the action is refused (`429` or `rate_limited`).

A frame that counts takes a token from the connection's bucket first. If that bucket is empty, the frame is refused and the bucket per IP pseudonym is not touched. Otherwise the frame takes a token from the bucket per IP pseudonym; if that bucket is empty, the frame is refused, and the token already taken from the connection's bucket stays spent. `retryAfter` reports the bucket that refused.

Origin: the plan for connect, TURN and the token bucket; the mailbox limit, the abuse close, the fail-closed rule and the order of the two buckets are this spec; the Worker of commit b583fdf already checks the buckets in that order.
Rationale: the connect limit bounds how often one address can reconnect and get fresh buckets, the TURN limit the rate of credentials, and the mailbox limit the storage and the rows written. Failing closed keeps an outage of the rate limiter from opening the TURN bill. The shared bucket per IP bounds the billed messages of a client that keeps its connections (see the arithmetic below). An honest pairing writes five slots, plus retries and at most one delete (ADR 0006, "Writes and retries"), so 10 writes a minute leave room for it.
Rationale (quota arithmetic; Cloudflare Durable Objects pricing, read 2026-12-06; the totals are inferred from the limits of this spec, not measured): the free plan allows 100,000 DO requests and 100,000 Worker requests a day. Each upgrade costs 1 Worker request and 1 DO request (ADR 0005, "Signalling load on Cloudflare"). Incoming WebSocket messages are billed at 20 messages to 1 request, including messages that the code answers with `rate_limited`. Only the exact string `{"t":"ping"}` is free, because the platform's WebSocket auto-response answers it without waking the DO (section [Decided](#decided)).

- A pseudonym that keeps its connections open sends at most 2 accepted messages per second: 172,800 messages a day, billed as 8,640 requests (8.6 % of the quota). The abuse close ends each connection at its 101st refused message. A per-connection bucket alone (5 per second, 8 connections) would have allowed 40 messages per second: 3,456,000 messages, billed as 172,800 requests a day, 1.7 times the quota from one address.
- A pseudonym that reconnects gets fresh buckets, because a closed connection frees its slot at once and the shared bucket ends with the pseudonym's last connection. `RL_CONNECT` allows 20 upgrades in 60 s, which cost 20 DO requests. Each new connection brings about 20 accepted messages (the capacity of its bucket) and 101 refused ones before the abuse close: about 2,420 messages, billed as 121 requests. That is about 141 DO requests per 60 s, about 203,000 a day: twice the quota from one address. The same client uses 28,800 of the 100,000 Worker requests a day; refused upgrades count as Worker requests too, and no limit of this code bounds them.

So the shared bucket and the connection caps protect the quota only from a client that keeps its connections. The connect limit and the abuse close bound a client that reconnects, at about twice the quota per address.
Limits: one address that reconnects, or about 12 addresses (or `/64` prefixes) that keep their connections and send at the full rate, can use up the daily quota. The free plan then refuses requests until 00:00 UTC: a denial of service, not a bill (ADR 0005, "The free plan fails closed"). The WAF rule of phase P7 is the next layer; it counts per IP, so it slows one source, not many (ADR 0005). The owner moves the account to Workers Paid on the first day on which a free daily limit runs out. This Worker writes no logs that would show that day. A notice that phase P7 sets up tells the owner (ADR 0005, "Decided items", item 5): a Cloudflare usage notification if the free plan offers one (unconfirmed), otherwise an external uptime check every 5 minutes (ADR 0005, "Requirements for P7", condition 5). The `ratelimit` binding counts per Cloudflare location and only approximately, so a client spread over several locations gets more. The token buckets reset when the DO is evicted from memory; a pseudonym's bucket also ends when its last connection closes.

## Connections

- At most 8 open connections per IP pseudonym and at most 1,000 in total. An upgrade above a cap gets `429` with `Retry-After: 60`, before the WebSocket is accepted. A closed, dropped or replaced connection ([Connection ID](#connection-id)) frees its slot at once.
- A connection that holds no token is not closed after a timeout in version 2.
- The attachment of a connection holds its tokens, its IP pseudonym and its connection ID. That is at most 200 tokens of 22 characters and two values of 22 characters: about 5,200 bytes as JSON, below the 16,384 bytes of an attachment (inference from the field formats).

Origin: review finding of 2026-12-06; the numbers are this spec.
Rationale: one DO shard serves all users from one isolate with 128 MB of memory (Cloudflare Workers limits, read on 2026-12-06: "Each isolate can consume up to 128 MB of memory"). A V8 estimate (Node, not workerd) of the token map, the held sets and an attachment gave about 50 KB for a connection that holds 200 tokens of 32 bytes; tokens of 16 bytes need less. So 1,000 connections stay near 50 MB, below the limit with headroom. Without a cap, more than about 2,560 connections that hold 200 tokens each (128 MB / 50 KB) would exceed 128 MB. This arithmetic reads Cloudflare's "128 MB" as 128 × 10⁶ bytes; the docs do not say whether they mean 2²⁰-byte units, which would raise the threshold by about 5 % to about 2,680; a memory overflow resets the DO and closes every socket. The cap of 8 per pseudonym allows two tabs on each of two devices and more.
Limits: the 50 KB estimate was not measured in workerd. About 125 pseudonyms can fill the total cap with idle connections and lock out new users until they close; an idle timeout would shorten that and is left for a later version. A `/64` or a carrier NAT shares the 8 slots.

## Privacy constraints

- The Worker reads `CF-Connecting-IP` only to compute the IP pseudonym in memory. It forwards the upgrade to the DO without `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP` and `True-Client-IP`, and adds the pseudonym instead.
- No raw client IP is ever written to DO storage, an attachment, an alarm, a frame, an HTTP response or a log. The attachment may hold the pseudonym, which disappears when the connection closes.
- No connection ID and no capability is ever written to DO storage, a frame, an HTTP response or a log. The connection ID lives in memory and in the attachment of its connection until that connection closes; a capability lives in memory only while the DO handles its request.
- No frame carries another connection's IP, pseudonym, connection ID, tokens or number of connections, and no frame carries a verifier ([Server to client](#server-to-client): exactly the fields of each row).
- The wrangler configuration sets `observability.enabled = false`. The source in `signal/src/` contains no `console.*` call.
- The Worker makes no outbound request except to the TURN provider.
- If `RL_PEPPER` is missing, the Worker refuses every upgrade with `500`, because it cannot compute the key without the raw IP.

Origin: the plan ("Presence and privacy": no IPs, no logs, state in memory apart from the mailbox), ADR 0005 ("Workers Logs is on by default"), ADR 0006 ("Who learns what", row "Signalling server") and ADR 0007, row D4 (the connection ID in DO memory and attachments until the connection closes).
Rationale: data that is never written cannot leak, be subpoenaed or need deletion. The pseudonym in the attachment lets the connection count per IP survive hibernation without the IP; the token buckets do not survive it (section "Rate limits").
Limits: the pseudonym is still personal data while the connection lives, and in the `ratelimit` bindings up to 60 s after the last request that they counted for it. The 60 s are inferred from the 60-second periods of the bindings, not confirmed by Cloudflare (2026-12-06); the owner checks them before the public launch ([ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), row D3 and "Consequences"). Every upgrade that passes rows 1 to 4 of the [HTTP table](#http-responses-before-the-upgrade) is checked against `RL_CONNECT`, which receives the pseudonym, also when it refuses the upgrade (ADR 0007, D3). The connection ID links the connections of one installation within one UTC day, as its token set already does (ADR 0006). Cloudflare itself processes every IP at its edge, outside this code. The draft consent text of [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md) (status "proposed" on 2026-12-06) tells the user so.

## Failure modes

| Event | Required behaviour |
|---|---|
| DO hibernates and wakes | sockets stay open; the DO rebuilds the token map and the map of claimed connection IDs from the attachments; presence, relay and the replacement by a claim keep working without a resubscribe |
| DO restarts (deploy, crash) | every socket closes and every client sees its close; no `off` is sent. The mailboxes and the TURN counter stay in storage. The client reconnects, claims and resubscribes (client side, phase P4) |
| A newer connection claims the connection ID of an open one | the older one closes with code 4000 ([Connection ID](#connection-id)) |
| TURN API error, timeout after 5 s, or missing TURN secret | `turn_unavailable`; no retry on the server; the direct path keeps running |
| A storage call throws, for example after a free daily quota of SQLite rows ran out | `server_error` for a mailbox request and `turn_unavailable` for `turn`; the connection stays open; presence, relay and claims keep working, because they use no storage |
| Malformed JSON or a field outside its format | `bad_request`, except for a `subscribe` with more than 200 tokens (`too_many_tokens`) and a blob that decodes to more than 16,384 bytes (`too_large`); the connection stays open |
| Free-plan quota of requests exhausted | the platform refuses requests until 00:00 UTC; no code path for it (ADR 0005) |
| UTC day rollover | clients subscribe the new tokens and a new connection claims the new connection ID. The server does nothing at 00:00 UTC: the key of the TURN counter carries the UTC day, so the first `turn` of the new day starts a new count and deletes the counter of the old day |

Origin: the hibernation behaviour from the Cloudflare docs (read on 2026-12-06), the quota behaviour from ADR 0005; the 5-second timeout, the no-retry rule and `server_error` are this spec.
Rationale: every failure ends in a defined error code, so the client can tell "no peer" from "server trouble" and fall back to the direct path; while "Hide my IP address" is on, the client asks the player first ([ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Design rules", rule 7). A client of a pairing retries `server_error` with its stored bytes (ADR 0006, "Writes and retries").
Limits: nothing here was measured on the Cloudflare edge; local workerd is the only test environment.

## Security goals a to e: measurable bounds

The security review of the review plan of 2026-12-07 checks five goals against this Worker ([Terms](#terms), "Security goals"). This section states for each goal the bound that the review checks. The arithmetic is inferred from the limits of this spec, from ADR 0005 ("Cloudflare: limits and prices", "TURN traffic and its cost") and from ADR 0006; none of it was measured on the Cloudflare edge. Each subsection ends with the bound as a *(proposal)*.

### (a) No unnecessary costs

On the Workers Free plan the only charge is TURN egress. Every other use counts against a free daily quota and fails closed when that quota runs out (ADR 0005, "The free plan fails closed"); goal (b) covers that. The table gives, per attacker address and UTC day, the use that the limits of this spec allow.

| Resource | Free quota a day | One address that keeps its connections | One address that reconnects | Limit that sets the rate |
|---|---|---|---|---|
| TURN credentials | none; the budget is 200 for the service | 0 alone; with a second address on the same token, 5 a minute, until the budget of 200 is used | same | `RL_TURN`, daily budget, peer rule |
| TURN egress | none; 0.05 USD per GB beyond 1,000 GB a month | not bounded by this code. For the service at most 1,500 GB and about 75 USD a day, under the two unconfirmed assumptions of [TURN credentials](#turn-credentials), Limits | same | daily budget |
| Worker requests | 100,000 | 8 upgrades | 28,800 accepted upgrades; refused upgrades are not bounded by this code | `RL_CONNECT`; the WAF rule of P7 |
| DO requests | 100,000 | 8,648 (172,800 messages billed at 20:1, plus 8 upgrades) | about 203,000 | the token buckets, `RL_CONNECT`, the abuse close |
| SQLite rows written | 100,000 | at most 72,000 (14,400 mailbox writes and deletes of at most 5 rows each) | same | `RL_MAILBOX`; cost bound |
| SQLite rows read | 5,000,000 | at most 864,000 (172,800 mailbox requests of at most 5 rows each) | at most 2,880,000 (576,000 accepted messages) | the token buckets; cost bound |
| Stored data | 5 GB | at most 164 MB for all mailboxes together | same | mailbox cap |

Bound (a) *(proposal)*: no UTC day sees more than 200 TURN credentials, whatever the attacker budget; no address exceeds the rates of this table; and the Worker makes no outbound request other than to the TURN provider. The bytes of a TURN credential have no bound in this code; the cost alarm and the kill switch of phase P7 stop them (ADR 0005, "Requirements for P7", condition 2). On Workers Paid the same use becomes a charge; this spec does not convert it.

### (b) The service stays available

| What stops for every user | Smallest attack that stops it | Recovers |
|---|---|---|
| Every function (Worker request quota) | 1 address that sends more than about 70 refused upgrades a minute for a day, or more for a shorter time; no limit of this code bounds refused upgrades | at 00:00 UTC |
| Every function (DO request quota) | 1 address that reconnects, for about 12 hours; or 12 addresses that keep their connections, for about 23 hours | at 00:00 UTC |
| Pairing and TURN (SQLite rows written) | 2 addresses at the full mailbox rate, for about 17 hours | at 00:00 UTC; presence, relay and claims keep working |
| Pairing and TURN (SQLite rows read) | 6 addresses that keep their connections and send only mailbox reads, for about 23 hours | at 00:00 UTC; presence, relay and claims keep working |
| New invites (mailbox cap) | 1 address, for 200 minutes | as the flood's mailboxes expire, the last one 48 hours after the last offer of the flood; pairings already started go on |
| TURN (daily budget) | 2 addresses on one token, for 20 minutes | at 00:00 UTC |
| New connections (total cap) | 125 addresses with 8 idle connections each | when those connections close |
| Presence and relay of one pair on one UTC day | 4 connections on the pair's token. This needs the token: only the pair computes it, and the server sees it (ADR 0006, threat row "Malicious stranger who learns a presence token") | at 00:00 UTC, when the token changes, or when those connections close |
| One installation's connection | a claim of its connection ID; only the installation and the server know it | at the next connect of the installation |

Bound (b) *(proposal)*: no attack smaller than the second column stops its function, and every function recovers by itself at the time of the last column, without an action of the owner. This spec gives no availability figure beyond that: a Cloudflare platform incident stops the service as it stops every customer (ADR 0005, "Availability"). The WAF rule of phase P7 and the owner's move to Workers Paid (ADR 0005, "Decided items", item 5) are the next layers.

### (c) No remote code execution

| # | Bound | Test |
|---|---|---|
| C1 | `signal/src/` runs no code that a request supplies: it contains no `eval`, no `Function` constructor, no dynamic `import()`, and no `setTimeout` or `setInterval` with a string as first argument | criterion 40 |
| C2 | at run time `signal/src/` imports only its own modules and `cloudflare:workers`, so no npm package runs in the deployed Worker | criterion 40 |
| C3 | client input enters only as a text frame of at most 32,768 bytes, through `JSON.parse` and the validators of `signal/src/protocol.ts`; a binary frame closes the connection | criteria 7, 8 |
| C4 | no client value enters the outbound request to the TURN provider ([TURN credentials](#turn-credentials)) | criterion 13 |
| C5 | for every text frame of at most 32,768 bytes, the DO sends the replies of its row in [Client to server](#client-to-server), or one `error` frame, or closes the connection with 1008 or 1009; no exception leaves the message handler; after any frame that did not close the connection, a valid request gets its normal reply | criterion 41 |

Bound (c) *(proposal)*: C1 to C5 hold. The bound covers the code in `signal/src/`, not workerd, the Cloudflare platform or the build tools; `docs/supply-chain.md` covers the packages of the build.

### (d) Only allowed information is passed on

| Recipient | Receives | Never receives |
|---|---|---|
| A connection | `hello`; the replies to its own requests; `presence` for tokens it holds; `relay` blobs on tokens it holds; the slots of a mailbox whose invite ID it names | another connection's IP, pseudonym, connection ID, tokens or number; a verifier or a capability; the upstream text of the TURN provider |
| The TURN provider | the key ID, the API token and the lifetime of 600 s | anything of a client |
| The `ratelimit` bindings | the IP pseudonym | the IP |
| DO storage | the mailbox rows and the counters ([Invite mailbox](#invite-mailbox)) | a token, IP, pseudonym, connection ID or capability |
| Logs | nothing: observability off, no `console` call | — |
| A web page of another origin, in a browser | `403` before any frame ([Origin policy](#origin-policy)) | any frame |

Bound (d) *(proposal)*: every server frame carries exactly the fields of its row in [Server to client](#server-to-client), and no recipient of this table receives anything from its last column. Criteria 4, 13, 20, 21, 25 and 38 test it.

### (e) Reliably and on time

| Operation | Semantics | Time |
|---|---|---|
| `relay` | reaches each other connection that holds the token when the DO handles the relay, at most once and byte-identical. Per sender and receiver, relays arrive in the order in which the DO received them. The server never stores a relay. `ok` means that the DO handed the blob to the send of each such connection, not that it arrived; a receiver that closes first loses it, and the sender is not told | the DO forwards it while it handles the request, without a storage call or an outbound request (criterion 39). On the edge, with both connections open, 95 % of relays reach the receiver within 1 s of the send, and every relay within 5 s *(proposal; P7 measures it, local workerd cannot)* |
| `presence` | `on` and `off` go out while the DO handles the `subscribe`, `unsubscribe`, close or claim that causes them | an `off` after a half-open connection waits until the platform reports the close; no bound, except the claim of the same installation on the same UTC day |
| `mailbox.write` | an accepted write is stored until the mailbox is deleted or expires; every later `mailbox.get`, on any connection, returns it byte-identical, also after hibernation and a DO restart; a slot is never overwritten | the mailbox is live for exactly 48 hours from its offer (criterion 10) |
| `turn` | credentials or `turn_unavailable` | at most 5 s for the provider call (criterion 14) |

Bound (e) *(proposal)*: the semantics and times of this table hold. The relay times derive from the timers of ADR 0006. An unanswered offer of the Session Description Protocol (SDP) and a presence probe end after 30 s. The initiator starts an ICE restart 8 s after it accepted the answer if no path works. A relay of at most 5 s leaves at least 3 s of those 8 s for the path checks. A relay time of 1 s for 95 % of relays keeps the setup of a game, which needs several relays, within a few seconds.

Origin: the five goals: review plan of 2026-12-07, "What you will get". The bounds: this revision, 2026-12-07, derived from the limits of this spec, ADR 0005 and ADR 0006 (the timers of "Signalling blobs" and "Presence confirmation"); Cloudflare's quotas and prices as ADR 0005 read them on 2026-12-06.
Rationale: a goal without a number cannot fail a review. Each bound names the attack, the field or the time that the review can check against the code, the tests and the arithmetic.
Limits: inferred, not measured on the edge. The `ratelimit` binding counts per Cloudflare location and only approximately, so a client spread over several locations gets more ([Rate limits](#rate-limits)). Cloudflare can change its quotas and prices. The rows of an index update count as Cloudflare documents them; the bound of 5 rows per request is tested in local workerd only.

## Decided

| Item | Value |
|---|---|
| Language and runtime | TypeScript on workerd ([ADR 0004](../adr/0004-signalling-worker-language.md)) |
| Cloudflare plan | Workers Free to start; the owner moves the account to Workers Paid when a free daily limit runs out ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), decided by delegation 2026-12-06, revisit after the first tests) |
| DO | one class `Rendezvous`, SQLite-backed (free plan), WebSocket Hibernation API |
| Sharding | exactly one DO instance, named `v2`, for all connections. The global limits rely on it: the daily TURN budget, the mailbox cap, the connection caps, the shared bucket per IP pseudonym and the replacement by a claim. More shards need a revised spec that says how they share these limits. The name carries the wire protocol version: version 2 changes the storage schema, so it starts with an empty object and needs no migration of the rows of version 1 |
| Ping | the DO registers the exact string `{"t":"ping"}` with the platform's WebSocket auto-response, with the answer `{"t":"pong"}`, so the platform answers it without waking the DO. The quota arithmetic of section "Rate limits" relies on it |
| DO jurisdiction | none in phase P3, because local workerd does not accept one: `env.RENDEZVOUS.jurisdiction("eu")` throws "Jurisdiction restrictions are not implemented in workerd" (workerd 1.20261119.1 with wrangler 4.166.0, 2026-12-06; `signal/README.md`, section "Decision: jurisdiction of the Durable Object"). Whether the free plan accepts `eu` on the Cloudflare edge is unconfirmed; [ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7", condition 4, gives the steps that establish it before go-live. If it does, this row becomes `eu`; the shard name `v2` and every criterion stay |
| Bindings | DO `RENDEZVOUS`; `ratelimit` `RL_CONNECT`, `RL_TURN`, `RL_MAILBOX`; secrets `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`, `RL_PEPPER`; variables `ALLOWED_ORIGINS`, `STUN_URLS`. Phase P7 provisions the same names with the formats below. Version 2 adds no binding |
| `ALLOWED_ORIGINS` | a comma-separated list of origins, each written exactly as the browser sends the `Origin` header: scheme and host, and the port only when it is not the default port, with no trailing slash. Spaces around a comma are ignored; the Worker compares each origin with the header as an exact string ([Origin policy](#origin-policy)) |
| `STUN_URLS` | a comma-separated list of STUN URLs, for example `stun:<host>:3478`. The `hello` frame sends them as one `RTCIceServer` whose `urls` hold the list; an empty value sends an empty `stun` list |
| Mailbox storage | one row per mailbox, keyed by the invite ID, with an index on the expiry, and a table of counters ([Invite mailbox](#invite-mailbox)) |
| Capability check | `crypto.subtle.digest("SHA-256", …)` over the 32 decoded bytes of the capability, compared with the stored verifier. ADR 0006, "Browser and Worker support", names SHA-256 as the only WebCrypto function of the Worker |
| Protocol module | `signal/src/protocol.ts`: message types, field validators and constants, without imports from `cloudflare:*`, so `web/` can import it |
| Package | own `package.json`, lock file and `.npmrc` with `min-release-age=14` and `ignore-scripts=true`; exact versions ([supply chain](../supply-chain.md)) |
| Tests | Vitest in two projects without network access: `workers` runs the tests in `signal/test/workers/` inside workerd through `@cloudflare/vitest-plugin` (formerly `@cloudflare/vitest-pool-workers`, [ADR 0004](../adr/0004-signalling-worker-language.md)); `pure` runs the tests in `signal/test/pure/` in Node: code without Cloudflare imports and the static checks of criteria 21 and 40 |
| Public routes | `signal/wrangler.jsonc` sets `"workers_dev": false` and `"preview_urls": false`, so that a `wrangler deploy` from `signal/` publishes no `workers.dev` hostname and no preview URL. Custom rules of the zone do not apply to a `workers.dev` hostname, and whether the WAF rate-limiting rule of phase P7 does is unconfirmed; the configuration schema of Wrangler 4.166.0 gives `workers_dev` the default `true` (read 2026-12-06) ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7", condition 1). The custom domain itself is phase P7 |
| Repository content | no hostname of the deployment (its route or custom domain), no zone or account ID and no secret value in `signal/`; the deployed route comes from phase P7. Public hosts of third parties are allowed only where criterion 21 lists them |

Origin: ADR 0004 (language, package, tests), the plan (SQLite-backed DO, phase P7 provisioning) and the owner's rule that the repository becomes public, which [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Operator identification", states (the repository records no date for it). The binding names and value formats are this spec. The one shard and the ping auto-response are this spec, because the global limits and the quota arithmetic rely on them; the Worker of commit b583fdf already uses both. The shard name `v2`, the mailbox storage and the capability check are this spec (2026-12-07). The jurisdiction follows ADR 0005, "Requirements for P7", condition 4, and the public routes follow condition 1 of the same section, which assigns the two keys to a developer of this repository.
Rationale: phase P7 provisions the Worker from the owner's infrastructure repository, so the binding names and value formats are the interface between the two phases and must be fixed before either is built. Version 2 keeps every binding name, so P7 changes only the path of its checks.
Limits: a change of a binding name or value format needs the same change in phase P7.

## Left to the builder

- How the DO keeps time testable; the boundary tests below must be deterministic.
- The SQL table and column names and the key of each counter. They follow the rules of section [Invite mailbox](#invite-mailbox): one row per mailbox, keyed by the invite ID, a counter of stored mailboxes, an index on the expiry and the clean-up alarm.
- The order of the peer check and the TURN rate limit.
- The close reason that goes with code 4000: a fixed ASCII text of at most 123 bytes (RFC 6455, section 5.5: a control frame carries at most 125 bytes, 2 of them the code).

## Changes of 2026-12-06

On 2026-12-06 the owner answered the open questions of ADRs 0004 to 0006 in one message ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Decided items", Origin). Some answers are the owner's own decisions. For every other open question the owner told the developers to make a good guess. Those choices carry the label "decided by delegation 2026-12-06, revisit after the first tests" ([Terms](#terms)). This spec changed only where these decisions touch the Worker:

| Decision | Decided by | Change here |
|---|---|---|
| Cloudflare ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Decided items", item 1) and the Workers Free plan to start (item 5) | item 1: the owner; item 5: decided by delegation 2026-12-06, revisit after the first tests | [Intent](#intent) and [Decided](#decided) name the Cloudflare plan; the TURN daily budget stays the bound on the number of relays, and the cost alarm and kill switch of phase P7 watch the TURN cost |
| TURN bounds as in this spec, plus a cost alarm and a kill switch in P7 (ADR 0005, "Decided items", item 6) | decided by delegation 2026-12-06, revisit after the first tests | none; the alarm and the kill switch are phase P7. The budget of 1,000 credentials became 200 on 2026-12-07 |
| SAS comparison required for every pairing ([ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), D15); from it, room for the two SAS confirmations and a 48-hour mailbox (ADR 0006, "Consequences") | the requirement: the owner; the room and the 48 hours: decided by delegation 2026-12-06, revisit after the first tests | on 2026-12-06: 8 instead of 4 blobs per invite ID and one expiry 48 hours after the first put. The revision of 2026-12-07 replaced both, before any code followed, by the five write-once slots with one lifetime of 48 hours from the offer ([Invite mailbox](#invite-mailbox)) |
| Spike sources stay as evidence ([ADR 0004](../adr/0004-signalling-worker-language.md), "Status") | decided by delegation 2026-12-06, revisit after the first tests | [Non-goals](#non-goals) |
| A warning about global processing outside the EU (ADR 0005, "Decided items", item 2), written into the draft consent text of [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md) (status "proposed" on 2026-12-06) | the owner | references in [Non-goals](#non-goals) and [Privacy constraints](#privacy-constraints) |
| Cloudflare (ADR 0005, "Decided items", item 1), with the [requirements for P7](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), condition 1 | the owner; condition 1 is part of ADR 0005 | [Decided](#decided), row "Public routes"; criterion 21 |

## Changes of 2026-12-07

The spec of 2026-12-06 differed from [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), which the owner accepted on 2026-12-06, in three points, and ADR 0006, "Consequences", requires: "P3 must match this ADR before P4 connects to it." The revision of 2026-12-07 closes the three points and takes over the owner's decision on the TURN budget. 16-byte tokens break the field format of version 1, so the revision defines wire protocol version 2 ([Transport](#transport), row "Version").

| Change | Decided by | Sections and criteria |
|---|---|---|
| Presence tokens of 16 bytes instead of 32; field format `B16` (ADR 0006, D10) | ADR 0006, accepted by the owner on 2026-12-06 | [Field formats](#field-formats); criteria 2 to 4 |
| Five write-once slots, each written only with its verifier or capability, and deletion of the whole mailbox on request, instead of an append-only mailbox of up to 8 blobs per invite ID; one lifetime of 48 hours from the offer (ADR 0006, "Pairing over the mailbox", D9, D15, "Negative tests") | ADR 0006; the order of checks, the error codes and the cap of 2,000 mailboxes instead of 10,000 blobs: this spec | [Invite mailbox](#invite-mailbox), [Error codes](#error-codes); criteria 9 to 11, 17, 33 to 35 |
| A connection ID of 16 bytes per installation and UTC day; the server closes an older connection with the same connection ID (ADR 0006, "Presence confirmation", "Consequences") | ADR 0006; `claim`, `not_claimed` and close code 4000: this spec | [Connection ID](#connection-id); criteria 36 and 37 |
| Wire protocol version 2 on `/v2/ws`; the shard `v2`; the old path gets `404` | this spec | [Transport](#transport), [Decided](#decided); criteria 1 and 25 |
| At most 200 TURN credentials per UTC day instead of 1,000, until the cost alarm and the kill switch of ADR 0005 exist | the owner, 2026-12-07 (review plan of 2026-12-07, "Decisions you can change") | [TURN credentials](#turn-credentials); criterion 32 |
| Measurable bounds of the security goals (a) to (e), the origin policy, the semantics of relays, `server_error`, the exact fields of server frames and the checks of criteria 38 to 42 | the goals: review plan of 2026-12-07; the bounds: proposals of this revision | [Security goals a to e](#security-goals-a-to-e-measurable-bounds), [Origin policy](#origin-policy); criteria 13, 25, 38 to 42 |
| The non-goal "Deleting a mailbox entry before its expiry" is gone: the server deletes a mailbox on request | ADR 0006 | [Non-goals](#non-goals) |

The limit of 200 tokens per connection did not change: ADR 0006 keeps it and fits the client to it with at most 96 contacts (ADR 0006, "Consequences", bullet P3). ADR 0005 and ADR 0006 still name the budget of 1,000 credentials; they follow the owner's decision of 2026-12-07 in their next revision.

## Code that must still follow

The Worker in `signal/src/` (commit b583fdf) speaks wire protocol version 1 and was built before the changes of 2026-12-06 and 2026-12-07. Whoever next changes `signal/` makes it follow this spec in that change. In any case this happens before phase P4 connects to the Worker (ADR 0006, "Consequences") and before the first `wrangler deploy` from `signal/` ([ADR 0005](../adr/0005-signalling-hosting-cloudflare-vs-ionos.md), "Requirements for P7", condition 1, sets this trigger). The draft consent text of ADR 0007 already states the 49 hours of the mailbox (ADR 0007, row D6). The WAF rule of phase P7 may not cover a `workers.dev` route (row "Public routes" in [Decided](#decided)). The change has these parts:

- `signal/src/protocol.ts`: `PROTOCOL_VERSION` 2; the field formats `B16` and `B32` of [Field formats](#field-formats); the requests `claim`, `mailbox.write`, `mailbox.get` and `mailbox.delete`; the reply `mailbox` with `slots`; the error codes of [Error codes](#error-codes). On 2026-12-07 it has version 1, 32-byte tokens, `mailbox.put` and a `mailbox` reply with `blobs`.
- `signal/src/index.ts`: the path `/v2/ws` (`/v1/ws` on 2026-12-07).
- `signal/src/rendezvous.ts`: the shard `v2`; the claim, `not_claimed` and the replacement with close code 4000; `server_error` and `turn_unavailable` when a storage call throws. It also gets the mailbox of [Invite mailbox](#invite-mailbox): verifiers, capability checks, the delete, one row per mailbox, the cap of 2,000 mailboxes and the cost bound. On 2026-12-07 it has the shard `v1` and an append-only mailbox with one row and one expiry per blob.
- `signal/src/limits.ts`: `MAILBOX_TTL_MS` 172,800,000 (86,400,000 on 2026-12-07); a cap of 2,000 mailboxes in place of `MAILBOX_TOTAL` (10,000 blobs) and `MAILBOX_PER_INVITE` (4); `TURN_DAILY_BUDGET` 200 (1,000 on 2026-12-07).
- `signal/wrangler.jsonc`: the two keys of the row "Public routes" in [Decided](#decided); on 2026-12-07 it has neither.
- `signal/test/`: every test of a connection changes, because each connection claims first and tokens have 16 bytes. The content of criteria 1 to 3, 9 to 11, 13, 17, 20, 22, 24, 25, 28, 29, 32 and 33 changed, and criteria 34 to 42 get new tests. The test of criterion 21 in `signal/test/pure/static.test.ts` also checks `workers_dev = false` and `preview_urls = false`; on 2026-12-07 it checks only `observability`. Each changed or new test is seen red for the reason that its criterion names: against the code of commit b583fdf where that code breaks the criterion, otherwise against a mutation of the code in a scratch worktree.

The mailbox change of 2026-12-06, 8 blobs per invite ID with one shared expiry, is not built; the five slots replace it.

Two documents tie further items to the next change of `signal/`, so the same change carries them. The first is the `ws` override (`signal/README.md`, section "Open work"). The second is the supply-chain entries for `signal/` ([ADR 0004](../adr/0004-signalling-worker-language.md), "Consequences").

## Done looks like

Each criterion is a test in `signal/` unless it says otherwise. Tests that need the Worker or the DO are in `signal/test/workers/` and run inside workerd. Tests of code without Cloudflare imports (for example `normaliseIp` and the field validators) are in `signal/test/pure/` and run in Node, and so do the static checks of criteria 21 and 40 (row "Tests" in [Decided](#decided)). `signal/README.md`, section "Run", gives the commands; `devenv shell -- npm test` runs both. The expected values come from the source named in the row, never from the output of the Worker. A verifier in a test is a SHA-256 value computed outside the code under test, for example with `openssl dgst -sha256`, and written into the test as a constant: the verifier of 32 zero bytes is `66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925` in hexadecimal. Boundary tests check both sides of the limit. "This spec" as a source means the decision in the section above that states the value. A criterion marked *(proposal)* checks a bound that the owner has not confirmed ([Terms](#terms)).

| # | Criterion | Source |
|---|---|---|
| 1 | A fresh connection receives `hello` with `v: 2`, the STUN list from `STUN_URLS` and the three limits, before any other frame | ADR 0005; this spec ("Transport", row "Version") |
| 2 | After a claim, a `subscribe` with 200 distinct tokens succeeds; with 201 it fails with `too_many_tokens`, and a following `subscribe` of 200 still succeeds (nothing was applied). Two `subscribe` messages of 150 tokens each, 300 distinct tokens in all, fail on the second | plan (≤ 200); ADR 0006 ("Contact limit") |
| 3 | A token or a connection ID of 16 bytes is accepted; 15 bytes, 17 bytes, 32 bytes, a padded or a non-canonical form give `bad_request`. An invite ID, a capability or a verifier of 32 bytes is accepted; 31 bytes, 33 bytes, a padded or a non-canonical form give `bad_request` | ADR 0006 (D10; "Pair keys and presence tokens"; "Terms"); RFC 4648, section 5 |
| 4 | Connections A and B subscribe token T; C subscribes token U. A and B each get `presence {on:[T], off:[]}`; C gets no frame that names T. When B closes, A gets `presence {on:[], off:[T]}` | plan, "Presence and privacy" |
| 5 | A fifth connection on one token gets `token_full`; the fourth succeeds | this spec |
| 6 | A relays a blob of 16,384 bytes on T; B receives the identical bytes; A does not receive it back. A blob of 16,385 bytes gives `too_large`. A relay on a token without a peer gives `no_peer`; on a token A does not hold, `not_subscribed` | plan ("blob ≤ 16 KB", read as 16,384 bytes) |
| 7 | A frame of 32,769 bytes closes the connection with 1009; a binary frame closes it with 1003 | RFC 6455, section 7.4.1 |
| 8 | Unknown `t` gives `unknown_type`; malformed JSON gives `bad_request`; in both cases the next valid request on the same connection succeeds | this spec |
| 9 | Mailbox slots: under one invite ID, the writes of `offer` with `vA`, `answer` with `vB`, `confirm` with `capA`, `sasOkB` with `capB` and `sasOkA` with `capA` succeed in this order. `get` returns each blob byte for byte in its slot, and the same on a second `get`. A second write to each filled slot, with the same bytes and with other bytes, and with the right verifier or capability, gives `slot_taken`, and the slot keeps its first blob. No reply contains `vA` or `vB` | ADR 0006, "Pairing over the mailbox" |
| 10 | Mailbox lifetime: an offer is written at t0 and an answer at t0 + 1 h. With the clock at t0 + 172,799,999 ms, `get` returns both and a `confirm` write with `capA` succeeds. At t0 + 172,800,000 ms, `get`, every write except an offer, and a delete give `mailbox_gone`. After the clean-up, DO storage holds no row for the invite ID. An offer under the same invite ID then creates a new mailbox | ADR 0006, "Pairing over the mailbox" (48 hours after the first write) and "Negative tests" (readable at 48 hours minus 1 ms, not at 48 hours) |
| 11 | Mailbox global cap: with 2,000 live mailboxes stored, an offer under a new invite ID gives `mailbox_full`, and an answer write into one of the stored mailboxes succeeds; after one mailbox is deleted, an offer under a new invite ID succeeds | this spec ("Invite mailbox") |
| 12 | `turn` on a token without a second present connection gives `no_peer` and makes no outbound request (checked with a mocked provider) | plan |
| 13 | `turn` with a peer (of another IP pseudonym) present calls the mocked provider once with lifetime 600 s and the API token, and returns the provider's `iceServers` with `ttl: 600`. The provider receives the body `{"ttl":600}`, and the token, the IP and the pseudonym of the client appear neither in its URL nor in its headers nor in its body. No frame sent to any client contains the API token or key ID | plan; ADR 0005; this spec (goals c and d) |
| 14 | When the mocked provider returns `500` with a body, or does not answer within 5 s, the client gets `turn_unavailable`, and the frame contains nothing of the upstream body | this spec |
| 15 | Connect limit: 20 upgrades from one IP within 60 s succeed, and the test closes each connection before the next upgrade, so that the cap of 8 connections per IP does not apply; the 21st upgrade gets `429` | plan |
| 16 | TURN limit: with a peer of another IP pseudonym on the token, the 5th `turn` from one IP within 60 s succeeds, the 6th gets `rate_limited` with `retryAfter` | plan |
| 17 | Mailbox limit: 10 offers from one IP within 60 s, each under a fresh invite ID, succeed; the 11th request, a `mailbox.delete` with the right capability, gets `rate_limited` | this spec ("Rate limits") |
| 18 | Token bucket: with the clock held still, 20 frames succeed and the 21st gets `rate_limited`; after 1 s, 5 more succeed | plan; spike P0a contract (ADR 0004) |
| 19 | The 101st `rate_limited` reply on one connection is followed by close code 1008 | this spec |
| 20 | Privacy: the upgrade carries `CF-Connecting-IP: 203.0.113.7`; the test chooses a connection ID and two capabilities. After a session that runs every message type, the IP string and both capabilities appear in no DO storage row, no attachment, no frame and no HTTP response; the connection ID appears in no DO storage row, no frame and no HTTP response, and in no attachment other than that of its own connection. The request that reaches the DO has none of the four IP headers | plan; RFC 5737 (documentation address); ADR 0006 ("Who learns what") |
| 21 | Static checks: the wrangler configuration has `observability.enabled = false`, `workers_dev = false` and `preview_urls = false`; `signal/src/` contains no `console.` call; no URL in `signal/` (scheme `http`, `https`, `ws`, `wss`, `stun`, `stuns`, `turn` or `turns`) names a host other than `localhost`, `stun.cloudflare.com` (Cloudflare's public STUN host) and `rtc.live.cloudflare.com` (the host of the TURN API); a link in a Markdown file counts too. The check reads the files with the extensions `.ts`, `.json`, `.jsonc`, `.md` and `.toml`. It skips `node_modules/`, `spike-teavm/`, `.wrangler/` and `package-lock.json`, which name the hosts of the npm registry, and its own file `signal/test/pure/static.test.ts`, which names a foreign host to test the check | plan; ADR 0005; `signal/src/turn.ts` |
| 22 | A rate limiter that throws leads to `429` on connect and `rate_limited` on `turn`, `mailbox.write` and `mailbox.delete` | this spec |
| 23 | Missing `RL_PEPPER` gives `500` on upgrade; missing TURN secrets give `turn_unavailable` | this spec |
| 24 | Hibernation: after the DO is evicted (or its in-memory state is dropped in the test), A and B still exchange a relay on T; B's close still gives A `off`; a newer connection that claims A's connection ID still closes A with 4000; and `get` still returns the stored slots | Cloudflare docs, hibernation; this spec ("Connection ID", "Failure modes") |
| 25 | `404` for another path, `/v1/ws` included, or another method; `426` for `GET /v2/ws` without upgrade, with or without `Origin`; with `ALLOWED_ORIGINS` set to `http://localhost:5173, http://localhost:5174`, both origins get `101`, and `403` follows for a missing `Origin`, `null`, the empty string, `http://localhost:9999`, `https://localhost:5173`, `http://localhost:5173/`, `http://localhost:51730`, `HTTP://LOCALHOST:5173` and the whole list as one value; with `ALLOWED_ORIGINS` empty, every upgrade gets `403`; with `ALLOWED_ORIGINS` set to `*`, an upgrade with `Origin: http://localhost:5173` gets `403`; no body contains request data | this spec ("HTTP responses before the upgrade", "Origin policy"); RFC 6454, section 6.2 |
| 26 | `web/` type-checks an import of `signal/src/protocol.ts` (checked in phase P4) | ADR 0004 |
| 27 | Only the exact string `{"t":"ping"}` is free. With the clock held still, 20 pings in another form (extra field, padding, spaces) get `pong` and the 21st gets `rate_limited` | review finding of 2026-12-06; Cloudflare pricing (billing of incoming messages) |
| 28 | Two addresses in one `/64` share one budget (mailbox: 5 + 5 offers under fresh invite IDs use the 10, the 11th from a third address of the `/64` gets `rate_limited`); a neighbouring `/64` has its own; `::ffff:a.b.c.d` and `a.b.c.d` share one; `normaliseIp` in `signal/src/ip.ts` maps the forms of RFC 4291, section 2.2 to one key | RFC 4291; this spec ("Normalised IP") |
| 29 | Connection caps: the 8th connection of one IP is accepted and the 9th upgrade gets `429`; a closed, a server-dropped or a replaced connection frees its slot; at the total cap the next upgrade gets `429` | this spec ("Connections") |
| 30 | Shared bucket: three connections of one IP send 20, 20 and 1 frames with the clock held still; the 41st frame gets `rate_limited` although its connection's own bucket is full; with the clock at the time of the 41st frame plus 499 ms a frame is refused, at plus 500 ms one frame passes | this spec ("Rate limits") |
| 31 | TURN peer rule: two connections of one IP (or one `/64`) on one token get `no_peer` and no provider call; a third holder with another IP is enough | this spec ("TURN credentials") |
| 32 | TURN daily budget: with 199 credentials used on the current UTC day, the next (the 200th) is issued and the one after gets `turn_unavailable` without a provider call; after 00:00 UTC the first `turn` is issued, and after it the old day's counter is gone; a provider failure gives the credential back; a refused request uses none | the owner's decision of 2026-12-07 (review plan of 2026-12-07, "Decisions you can change"); this spec ("TURN credentials") |
| 33 | Mailbox cost: each of these reads at most 5 rows and writes at most 5 rows (the sums of `rowsRead` and `rowsWritten` over the cursors that `ctx.storage.sql.exec()` returns): an offer with 1,999 stored mailboxes; an offer refused by the cap with 2,000 live mailboxes and none expired; a write of each other slot; a refused write of each kind; a `get`; a delete; an alarm run with 2,000 live mailboxes and none expired. The counter equals the number of stored mailboxes after offers, deletes and the clean-up. 5 offers a minute apart, each under a fresh invite ID, share one alarm set at the first expiry plus 30 minutes; the alarm after a run is set at the earliest remaining expiry plus 30 minutes | this spec ("Invite mailbox", cost bound) |
| 34 | Mailbox capabilities: a `confirm` write that carries `verifier` instead of `cap` gives `bad_request`; with a wrong capability it gives `bad_capability`, also when the `confirm` slot is filled. An `answer` write under an invite ID without a mailbox gives `mailbox_gone`. An `sasOkB` write before the confirmation gives `out_of_order`, and with `capA` gives `bad_capability`. An `sasOkA` write before `sasOkB` gives `out_of_order`, and with `capB` gives `bad_capability`. After each refusal, `get` shows the slots unchanged | ADR 0006, "Pairing over the mailbox" and "Negative tests", item "Mailbox server (P3)" |
| 35 | Mailbox delete: a delete with `capA` before the answer succeeds; in a second mailbox, a delete with `capB` after the answer succeeds; a delete with a wrong capability gives `bad_capability` and changes nothing. After a delete, `get`, every write except an offer, and a second delete give `mailbox_gone`; DO storage holds no row of the invite ID, and the counter of stored mailboxes is 1 lower | ADR 0006, "Pairing over the mailbox" |
| 36 | Replacement: A claims X and holds T together with B. A2, from another IP, claims X. A is closed with code 4000 and A2 gets `ok`; B gets `presence {on:[], off:[T]}`; A's slot under the cap per IP is free. A2 subscribes T; A2 gets `on` for T, and B gets `on` for T after the `off`. A connection that claims Y while the connection with X is open closes nothing | ADR 0006, "Presence confirmation" ("One connection per installation"); this spec ("Connection ID") |
| 37 | Claim rules: before the claim, `subscribe`, `unsubscribe`, `relay`, `mailbox.write`, `mailbox.get`, `mailbox.delete` and `turn` get `not_claimed` and change nothing, and a ping gets `pong`; a second claim on one connection gets `bad_request` and changes nothing | this spec ("Transport", row "Claim"; "Connection ID") |
| 38 | Server frames: in a session that runs every request and every error code that a test can provoke, each server frame carries exactly the fields of its row in "Server to client", `t` included | this spec ("Server to client"; goal d) |
| 39 | Relay semantics: A sends 50 relays on T with distinct blobs; B receives exactly 50 `relay` frames, in the order sent and byte-identical, and A receives none. With a spy on `ctx.storage.sql.exec` set by the test, `claim`, `subscribe`, `unsubscribe`, `relay` and `ping` make no storage call | this spec ("Security goals", goal e) |
| 40 | Static checks *(proposal)*: `signal/src/` contains no `eval`, no `Function` constructor, no dynamic `import(` and no `setTimeout` or `setInterval` with a string as first argument; its import statements name only its own modules and `cloudflare:workers` | this spec ("Security goals", goal c, C1 and C2) |
| 41 | Robustness *(proposal)*: for at least 10,000 generated text frames of at most 32,768 bytes, among them JSON with the field names of this spec and wrong types, deep nesting, `__proto__` and `constructor` keys and long strings, with the clock advanced so that no bucket refuses, the DO sends the replies of the frame's row, one `error` frame, or closes with 1008 or 1009; no exception leaves the message handler; after each frame that did not close the connection, a valid `ping` in another form than the exact string gets `pong` | review plan of 2026-12-07 (security check, step 3); this spec ("Security goals", goal c, C5) |
| 42 | Storage failure: when the test makes `ctx.storage.sql.exec` throw inside the DO, a mailbox request gets `server_error` and `turn` gets `turn_unavailable` without a provider call; the connection stays open, and a relay on it still succeeds | this spec ("Failure modes") |
