# Spec: online transport (`web/src/online/transport/`, phase P4)

**TL;DR:** `web/src/online/transport/` is the network layer of the opt-in online mode. It holds one WebSocket per installation to the signalling Worker of the [P3 spec](2026-12-06-signal-worker.spec.md), speaks its wire protocol version 2, paces its frames below the service's limits and reconnects with a bounded backoff. It shows a contact as online only after an encrypted ping and pong. It relays sealed blobs and serves the mailbox requests of the pairing flow of the [P2 spec](2026-12-08-online-contacts.spec.md). It sets up one `RTCPeerConnection` per game: direct first, and the relay only after 8 s or a failure, or from the start while "Hide my IP address" is on. The relay is TURN or the WebSocket relay through the signalling service, as the service's relay mode in `hello` says (owner decision D12). The committed mode is `ws` (owner decision R1 of 2026-12-10, [ADR 0008](../adr/0008-relay-mode-websocket-default.md)), so a game goes direct first and then through the WebSocket relay; it uses TURN only when the service announces `turn`, or `both` after a `room_unavailable`. It runs the handshake of [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md) on the DataChannel, or on `app` frames of the WebSocket relay, and gives the game layer (P5) an opaque, encrypted message channel. Every connect shows a waiting step with the remaining time of the service's connect delay (D10). After the service ends a connection on purpose, only the user's "Reconnect" connects again (D11). The client accepts ICE servers only from two hosts fixed at build time, limits the remote candidates and restart offers of a peer, and bounds the traffic of a relayed path. Every page load and every new tab starts offline. Only the user's click on "Go online" activates the online mode, at every load again. A stored consent never does (owner decision D8, [Activation per page load and per tab](#activation-per-page-load-and-per-tab)). Before that click, and without a current consent record, no network constructor runs, and the module loads only through one dynamic `import()`. It logs nothing. Section [Interface contract between P2 and P4](#interface-contract-between-p2-and-p4) is the contract that both specs share. Section [Work order of P2 and P4](#work-order-of-p2-and-p4) gives the order of the work for both phases.

## Status

Status on 2026-12-09, after commit `fed2a73`. The commits `ecea199` to `8743127` of 2026-12-08 built the signalling client, presence, the acceptance rules, the peer session with direct-first ICE and the relay fallback, and integration tests against the local Worker. Commit `b6656f0` added the activation of owner decision D8 (`activation`, `onActivation`, `openOnline` and `leaveOnline` in `web/src/online/gate.ts`), the production `MailboxPort` (`createMailboxPort` in `web/src/online/transport/mailbox-port.ts`), leader and follower tabs with `takeOver()` (`web/src/online/transport/leader.ts`) and the measurement of the bundle budget (`web/e2e/bundle/`). Commit `fed2a73` fixed the review findings of the abuse argument ([`docs/online-abuse-and-client-security-argument.md`](../online-abuse-and-client-security-argument.md), "Findings that were fixed") and added tests for its proof obligations. On 2026-12-09 that argument reports, for the `web/` suite, 5,023 passed and 25 skipped tests, and one test that fails on purpose. That red test, in `web/src/online/transport/proof-obligations.test.ts` ("with 2 live sessions, an offer that waits for the store and a connect() in the meantime never leave 4 live sessions"), pins finding OT-1, which [Sessions at a time](#sessions-at-a-time) now decides.

Not built on 2026-12-09: everything of the owner's decisions D9 to D12 and of the delegated decisions of 2026-12-09 ([Terms](#terms)). That is the waiting step of the connect delay, the state `ended` with its reconnect rules, the relay mode and the WebSocket relay, the monitor of the relayed path, the rule for ICE servers, the bound on remote candidates and on the restart offers that R accepts, the reuse of credentials up to 600 s, and the count of pending accepts in `connect()`. Not tested either: the relay path, which needs a manual test on devices. The P3 Worker lacks its server side (P3 spec, "Code that must still follow").

Status on 2026-12-10: commit `345bb04` built the client side of D9 to D12 and of the delegated decisions of 2026-12-09, and the server side of the P3 Worker (Pre-4); each of criteria 56 to 69 is named by at least one test under `web/src/online/transport/`. The owner's decisions of 2026-12-10 change no code of this phase: R1 sets the committed relay mode of the service to `ws`, which the client reads from `hello`, and R7 lets the game layer send a move while a session is `interrupted`, which `send` already allows ([Interruptions and ICE restarts](#interruptions-and-ice-restarts)). Manual tests M1 to M7 have not run. The preconditions from other phases:

| # | Precondition | Owner | State on 2026-12-09 |
|---|---|---|---|
| Pre-1 | `web/src/online/crypto/index.ts` exports `newSessionId()` and `newProbe()`, as the [P1 spec](2026-12-06-online-crypto.spec.md), "Session and probe values", defines them | P1 builder | done: `index.ts` exports both, and `web/src/online/transport/ids.ts` only re-exports `newProbe` |
| Pre-2 | The crypto module has the restore functions of the P2 spec, section "Restoring stored pairing state" | P2 builder (a change inside `web/src/online/crypto/`) | done: `index.ts` exports `restoreInviterState`, `restorePendingPairing` and `restoreComparison` |
| Pre-3 | The Worker in `signal/` follows the P3 spec as revised on 2026-12-08: dropped connections, the idle timeout, the delete with `capA` only, the empty committed `ALLOWED_ORIGINS` | whoever next changes `signal/` | done in commit `b7b8d5d`; on 2026-12-09, `devenv shell -- npx vitest run` in `signal/` passed 639 of 639 tests |
| Pre-4 | The Worker follows the P3 spec as revised on 2026-12-09: `relay` and `wait` in `hello`, close codes 4002 to 4005, the credential window with `turn_busy`, the revoke, `room.open` and `app` | whoever next changes `signal/` | done in commit `345bb04`; on 2026-12-10, `devenv shell -- npx vitest run` in `signal/` passed 800 of 800 tests. The committed `RELAY_MODE` reads `ws` since commit `04b4e2f` of 2026-12-10 (P3 spec, "Code that must still follow") |

## Terms

- **ADR 0006, ADR 0007:** [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md) (crypto suite, protocols, threat model) and [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md) (consent, privacy notice, user controls). This spec uses the terms of ADR 0006, section "Terms", without repeating them: A, B, I, R, contact, pending pairing, activation, mailbox, slot, capability, presence token, padding token, connection ID, probe, seen-set, glare, ICE restart, DataChannel.
- **Abbreviations:** architecture decision record (ADR); Internet Protocol (IP); Interactive Connectivity Establishment (ICE); network address translation (NAT); Session Traversal Utilities for NAT (STUN); Traversal Using Relays around NAT (TURN); Datagram Transport Layer Security (DTLS); Session Description Protocol (SDP); User Datagram Protocol (UDP); Coordinated Universal Time (UTC); Quick Response code (QR); short authentication string (SAS); Content Security Policy (CSP); Domain Name System (DNS), and multicast DNS (mDNS); World Wide Web Consortium (W3C); Web Hypertext Application Technology Working Group (WHATWG); Request for Comments (RFC), a numbered IETF standard; Open Source Vulnerabilities database (OSV); 1,000 bytes (KB). IDs that start with W-, such as W-RELAY-BUSY, and the rows S1 to S18 name texts and rows of ADR 0007. "Rule C1" to "rule C7" of the P3 spec are its client rules ([Constraints](#constraints)); they are not the SAS screen texts C1 to C11 of ADR 0006.
- **P1 spec, P2 spec, P3 spec:** [online crypto module](2026-12-06-online-crypto.spec.md), [online contacts](2026-12-08-online-contacts.spec.md), [signalling Worker](2026-12-06-signal-worker.spec.md). "P3 criterion n" names criterion n of the P3 spec; the same holds for P1 and P2.
- **Phases:** P5 is the game integration (remote seat, challenge, `sync`), P6 the user interface with its texts, P7 the provisioning on Cloudflare (ADR 0006, "Terms").
- **Owner's decisions of 2026-12-08:** the owner's answers D1 to D7 to the questions of the security argument ([`docs/online-signalling-security-argument.md`](../online-signalling-security-argument.md)); the P3 spec, section "Changes of 2026-12-08", records them. D7 gives the client rules C1 and C2 of the P3 spec, section "Rules for the client". D8, of the same day, is the owner's decision on activation: "Offline is the default, and only an explicit extra click enables online at every app start." The consent stays a stored, versioned record but never switches the online mode on by itself; there is no "remember my choice" for going online. [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), "Owner decisions this ADR builds on", row 7, records it.
- **Activation of a tab:** the user's click that takes one tab online after one page load, and the states of [Activation per page load and per tab](#activation-per-page-load-and-per-tab). A tab is *activated* while its activation state is `online`. This spec says "activation" alone only for a tab; the activation of a contact in ADR 0006's sense is always called "the activation of a contact".
- **Online instance:** the object that `createOnline` returns in one browser tab ([Public API](#public-api)). It exists only while its tab is activated.
- **Leader tab, follower tab:** the leader tab holds the Web Lock `marble-lantern-online` and is the only tab that opens a WebSocket (ADR 0006, "Presence confirmation", "One connection per installation"). A follower tab is an activated tab that does not hold the lock. A tab that is not activated is neither: it holds no lock request and listens on no channel of P4.
- **Need:** a reason to hold the signalling connection. The kinds are `presence` (tab activated and "Show me online only in the lobby" off), `lobby`, `game`, `pairing` and `mailbox` ([Needs](#needs-when-the-client-holds-a-connection)).
- **Billed frame:** as the P3 spec, "Terms", defines it: every client frame except the exact string `{"t":"ping"}`.
- **Session:** one signalling session of ADR 0006 with its `sessionId`, its `RTCPeerConnection` and DataChannel or its room of the WebSocket relay, its handshake and its record channel.
- **Owner's decisions of 2026-12-09:** D9 to D12, recorded in the P3 spec, section "Changes of 2026-12-09". D9 bounds TURN credentials with a window of 10 per 600 s and a revoke. D10 makes a connect delay with a waiting step a fixed part of every connect. D11 ends connections with too much traffic or a long idle time, and makes reconnect "a fixed element of the UI (a manual button; automatic reconnect only inside a running session as D8 allows)". D12 adds the WebSocket relay and the relay mode.
- **Delegated decisions of 2026-12-09:** choices that the owner left to the developers on 2026-12-09, decided by delegation 2026-12-09, revisit after the first tests (P3 spec, "Terms", first tests). They are the rule for ICE servers, the 30 s clock of R, the 32 remote candidates per generation, the 3 restart offers, the reuse of credentials within their 600 s, the count of pending accepts in `connect()`, and the rows for `signal/` in `docs/supply-chain.md`.
- **Relay mode, WebSocket relay, room, `app` frame, connect delay:** as the P3 spec, "Terms", defines them. The relay mode is the value of `relay` in `hello`: `turn`, `ws` or `both`. The service runs in mode `ws` unless the operator changes the setting (owner decision R1 of 2026-12-10).
- **Owner's decisions of 2026-12-10:** R1, "the relay mode default is ws (the WebSocket relay through the signalling Durable Object)", which [ADR 0008](../adr/0008-relay-mode-websocket-default.md) records; and R7, "a move is allowed during an ICE restart", which the [P5 spec](2026-12-10-online-game.spec.md) records with the other game decisions of that day.
- **Path:** `direct` when the session's data travel on a WebRTC candidate pair of which neither candidate has the type `relay`; `relay` when one of them has that type (TURN); `ws` when the session's data travel as `app` frames of the WebSocket relay.
- **Relay-only mode:** the mode of a session while "Hide my IP address" applies to it, globally or for this contact (ADR 0007, "Controls"). It is a mode of one side: the peer may play the same session in the direct-first mode. In relay mode `turn` the side's peer connection then uses `iceTransportPolicy: 'relay'`; in relay mode `ws` or `both` the side creates no peer connection at all, and a peer that does not hide its IP address follows it into the room ([Path](#path-direct-first-relay-fallback-relay-only)).
- **Generation:** the ICE candidates that belong to one offer and answer. The first exchange (`0x01` and `0x02`) is generation 0, and each ICE restart (`0x06` and `0x07`) starts the next one.
- **Signal URL:** the WebSocket URL of the Worker, `wss://<signal host>/v2/ws`. The build reads it from the variable `VITE_ML_SIGNAL_URL` at build time. P7 sets it; this repository holds no value ([Decided](#decided), row "Signal URL").
- **Current consent:** defined in [Consent rule](#consent-rule).
- **Fake:** a test double written from this spec, from the P3 spec or from the W3C semantics of a browser API, never from the code under test.
- **Seen red:** a test is seen red when it fails against a copy of the code in which the check it covers is removed or inverted, in a scratch worktree (skill `testing`).
- **Proposal:** a value that this spec derived and the owner has not confirmed, marked *(proposal)*. Tests treat it like any other value.
- **Measurement build:** a `vite build` with `--sourcemap --manifest` into a scratch directory, as P1 criterion 46 describes; eager chunks are the entry chunk of each HTML entry and every chunk that `.vite/manifest.json` lists under its `imports`, transitively.

## Intent

The crypto module (P1) holds every key and byte layout but does no I/O. The signalling Worker (P3) relays opaque frames and cannot check what clients do. P4 connects the two. It must turn the protocol of ADR 0006 into network traffic without adding a leak. It sends no request before consent, none in a tab that the user has not taken online since its page load, and logs no IP address. It takes no direct path while the player hides the IP address, and its traffic stays within the service's limits. It must also stay usable on phones that lose the network, suspend tabs and change addresses. Every bound and every failure therefore has a number and a defined state, so that P6 can show it and a test can check it.

## Goals

1. A consent gate with an activation per page load and per tab: each tab starts offline, and only the user's click takes it online; without a current consent record, the factory refuses and no network constructor runs; the transport code loads only through one dynamic `import()`.
2. A signalling client for wire protocol version 2 of the P3 spec: claim, subscriptions with padding, presence, relay, serialised mailbox requests, TURN credentials, pacing, reconnect with a bounded backoff, every close code and error reply, ping.
3. One connection per installation across tabs, with mailbox requests of follower tabs forwarded to the leader tab.
4. Presence confirmed by an encrypted ping and pong.
5. The stateful acceptance rules of signalling blobs that the P1 spec leaves to P4.
6. A peer session per game: direct path first, relay fallback after 8 s or on failure, relay-only mode, the handshake with the DTLS fingerprints bound, encrypted records, ICE restarts, close, and a new session after a drop.
7. An opaque message channel for P5 (`innerType 0x01`) and the signalling app messages `0x10` to `0x1F`.
8. Observable states and causes for P6.
9. A bound for every wait, queue and retry, and no log line.
10. The implementation of the `MailboxPort` of the shared contract, which the pairing flow of P2 uses.
11. The connect delay of `hello` as an observable waiting step with its remaining time (D10).
12. Reconnect on its own only where D8 and D11 allow it, and otherwise only through the user's "Reconnect" (D11).
13. A session over the WebSocket relay in relay mode `ws` or `both`, with the same handshake and record channel as on the DataChannel (D12).
14. A monitor that bounds the traffic of a relayed path (D11). Bounds on what a peer or the service can make the client do with ICE: pinned ICE server hosts, 32 remote candidates per generation, 3 restart offers (delegated decisions of 2026-12-09).

## Non-goals

- The game protocol: the content of app messages, the challenge and its acceptance, `sync`, move validation and resignation. That is P5. P4 carries bytes and strings that P5 defines.
- User interface and texts: screens, dialogs, the wording of W-RELAY, W-RELAY-BUSY and every other text. That is P6. P4 reports states and causes.
- The three-player mode (`pskMode 0x02`, co-players who are not contacts). v1 has two players (ADR 0006, "When to revisit").
- The pairing state machine, the IndexedDB store, invites and QR codes. That is P2. P4 provides the mailbox transport that P2's runner uses.
- Cryptography: P4 calls only the package API of `web/src/online/crypto/index.ts`.
- The server, its limits and its deployment (P3, P7).
- WebRTC media (audio, video) and file transfer.
- A fallback to plain DTLS, to another protocol version or to an unencrypted mode (ADR 0006, "Errors").

## Constraints

| Rule | Source |
|---|---|
| No network request of any kind (WebSocket, peer connection, STUN, TURN, `fetch`) before current consent, in a tab before the user's activation click of its current page load, after the user leaves the online mode, and after the user turns the online mode off | ADR 0007, "What the app never does", items 1 and 13; "Controls", rows "Online mode" and "Go online, Go offline"; owner decision D8 |
| Nothing stored records that a tab was online or should go online: no flag, timestamp or "remember my choice" in IndexedDB, `localStorage`, `sessionStorage`, a cookie, the URL or the history state | owner decision D8 |
| The online chunks load only through a dynamic `import()`; a build without a signal URL contains no online code | review plan of 2026-12-07, "Key code changes"; ADR 0006, "Key storage", Limits ("a build served from `<account>.github.io` MUST NOT contain the online mode") |
| Every random value of the protocol comes from the crypto module, the probe from `newProbe()` included; P4 calls `crypto.getRandomValues` itself only for the reconnect jitter and the tab ID | ADR 0006, "Randomness" (D14), which covers protocol values; the jitter and the tab ID are no protocol values |
| At most one signalling connection per installation | ADR 0006, D13 |
| Every ICE server that the client passes to the browser has URLs with the scheme `stun:`, `turn:` or `turns:` only, and only hosts of a list fixed at build time: `stun.cloudflare.com` and `turn.cloudflare.com`, the hosts of Cloudflare's credential answer (Cloudflare docs, "Generate Credentials", example answer, read 2026-12-09). It never accepts a loopback, private or link-local host, and at most 4 `RTCIceServer` entries with 16 URLs in total per list *(proposal for the counts)* ([TURN credentials](#turn-credentials)) | delegated decision of 2026-12-09; abuse argument, finding B-NF-1 and question 4 |
| The client rules C1 to C7 of the P3 spec | P3 spec, "Rules for the client"; owner's decisions of 2026-12-08, D7, and of 2026-12-09, D10 to D12 |
| No log of any kind: no `console` call, no telemetry, no error report | ADR 0007, "What the app never does", item 10; P3 spec, "Privacy constraints" |
| New npm packages only under `docs/supply-chain.md`: exact pins, lock file, 14 days of age | `docs/supply-chain.md` |
| Tests follow the skill `testing`: seen red, expected values from a source, never from the code under test, no hook for tests in production code | the owner's standing rule; ADR 0006, "Test plan" |

## Interface contract between P2 and P4

This section is the one contract that the P2 spec and this spec share. Both specs refer here. A change to it is a change to both specs.

### Files

| File | Holds | Created by |
|---|---|---|
| `web/src/online/contract.ts` | the types and constants below, and nothing that runs: no I/O, no import except type imports from `crypto/index.ts` | the first builder of step 1 of the [work order](#work-order-of-p2-and-p4) |
| `web/src/online/consent.ts` | `CONSENT_VERSION` (1), `TEXT_REVISION` (0), `isCurrentConsent()` and `class ConsentRequiredError extends Error` (constant message, no cause). P6 adds the hash of the consent texts and the dates that ADR 0007, "Consent record and versioning", names | step 1; P6 extends it |
| `web/src/online/gate.ts` | the activation state of the tab, `openOnline()` and `leaveOnline()`; the only place that imports `transport/` ([Consent gate](#consent-gate), [Activation](#activation-per-page-load-and-per-tab)) | P4 |

### Consent rule

```ts
// web/src/online/consent.ts
export const CONSENT_VERSION = 1;   // whole number; raised by a material change (ADR 0007)
export const TEXT_REVISION = 0;     // whole number per consent version
export function isCurrentConsent(record: ConsentRecord | null, settings: OnlineSettings | null): boolean;
```

`isCurrentConsent` returns `true` exactly when `settings.onlineMode` is `true`, `record` exists, `record.withdrawnAt` is `null`, and `record.consentVersion === CONSENT_VERSION`. When `settings.onlineMode` is `true` and the record is missing or holds a higher consent version, P2's store sets `onlineMode` to `false` (ADR 0007, "Consent record and versioning").

A current consent is a precondition of activation, never its cause: `settings.onlineMode` says that the user consented and has not withdrawn, not that the app should connect (owner decision D8). No code reads `isCurrentConsent`, `onlineMode` or any other stored value as a reason to call `openOnline()`.

### Types

```ts
// web/src/online/contract.ts (types and constants only)
import type { Identity } from './crypto/index.ts';
export type Bytes = Uint8Array;
export type Slot = 'offer' | 'answer' | 'confirm' | 'sasOkB' | 'sasOkA'; // equals SLOTS of signal/src/protocol.ts

export interface ConsentRecord {
  consentVersion: number;        // whole number >= 1
  textRevision: number;          // whole number >= 0
  language: 'en' | 'de';
  acceptedAt: number;            // Unix ms (UTC)
  withdrawnAt: number | null;    // Unix ms when the user turned the online mode off
}
export interface OnlineSettings {
  onlineMode: boolean;           // ADR 0007, control "Online mode": consent given and not withdrawn; never starts a connection (D8)
  hideIp: boolean;               // "Hide my IP address from other players (all games)"
  lobbyOnly: boolean;            // "Show me online only in the lobby"
  relayNoticeShown: boolean;     // ADR 0007, row S9
}
export interface ContactRecord {
  id: string;                    // base64url(fp), 43 characters
  fp: Bytes;                     // 32
  bundle: Bytes;                 // 2,651
  pairSecret: Bytes;             // 32
  name: string;                  // typed by the user, not empty
  createdAt: number;             // Unix ms of the activation
  hidePresence: boolean;         // "Hide my presence from this contact"
  ipChoice: 'direct' | 'hidden' | null; // ADR 0007, row S7; null: no choice stored
}
export type StoreChange = 'consent' | 'settings' | 'identity' | 'contacts' | 'pairings' | 'deleted';
export type OfferDecision = 'accepted' | 'replay' | 'limit';

/** P2 provides it (P2 spec, "Store API"); P4 uses it. */
export interface StorePort {
  consent(): Promise<{ record: ConsentRecord | null; settings: OnlineSettings | null }>;
  identity(): Promise<Identity>;              // loadIdentity of the stored bytes
  contacts(): Promise<ContactRecord[]>;
  settings(): Promise<OnlineSettings>;
  /** One transaction: drops seen entries older than 15 min, then accepts the offer only if
   *  the session ID is not seen and fewer than 50 offers of this contact count for `day`. */
  acceptOffer(sessionId: Bytes, contactId: string, day: number, now: number): Promise<OfferDecision>;
  setRelayNoticeShown(): Promise<void>;
  /** Fires for changes in this tab and, through P2's store channel, in other tabs. */
  onChange(listener: (what: StoreChange) => void): () => void;
}

export type WriteAuth = { verifier: Bytes } | { cap: Bytes };
export type WriteOutcome =
  | { kind: 'accepted' }                                         // ok, or the slot holds these bytes
  | { kind: 'final'; reason: 'taken' | 'gone' | 'bad-capability' }
  | { kind: 'retry'; notBefore: number };                        // every other refusal or no reply
export type ReadOutcome =
  | { kind: 'slots'; slots: Record<Slot, Bytes | null> }
  | { kind: 'gone' }
  | { kind: 'retry'; notBefore: number };
export type DeleteOutcome = { kind: 'deleted' } | { kind: 'gone' } | { kind: 'refused' } | { kind: 'unknown' };

/** P4 provides it; P2's pairing runner uses it (P2 spec, "Pairing runner"). */
export interface MailboxPort {
  write(mailboxId: Bytes, slot: Slot, blob: Bytes, auth: WriteAuth): Promise<WriteOutcome>;
  read(mailboxId: Bytes): Promise<ReadOutcome>;
  /** Sends at most one mailbox.delete and never retries it (ADR 0006, "Abort", item 1). */
  deleteOnce(mailboxId: Bytes, capA: Bytes): Promise<DeleteOutcome>;
  /** Holds a connection while a pairing screen is visible; returns the release function. */
  needPairing(): () => void;
  /** Fires when a signalling connection has been claimed and can carry mailbox requests. */
  onAvailable(listener: () => void): () => void;
}

export interface Clock {
  now(): number;                                   // Unix ms
  setTimer(ms: number, run: () => void): () => void; // returns the cancel function
}

export const CONNECTION_LOCK = 'marble-lantern-online';          // ADR 0006, "Presence confirmation"
export const PAIRING_LOCK_PREFIX = 'marble-lantern-pairing-';    // + base64url(mailboxId); ADR 0006, "Stored state across tabs"
export const TRANSPORT_CHANNEL = 'marble-lantern-online';        // BroadcastChannel of P4
export const STORE_CHANNEL = 'marble-lantern-online-store';      // BroadcastChannel of P2
export const MAX_ACTIVE_PAIRINGS_AND_CONTACTS = 96;              // ADR 0006, "Contact limit"
```

### Rules of the contract

| # | Rule |
|---|---|
| K1 | P2's code imports nothing from `web/src/online/transport/`, and P4's code imports nothing from `contacts/` except types. The online instance exposes its `MailboxPort` as `online.mailbox`, and P6 passes it to P2's runner. P2 runs without any network, with a fake `MailboxPort` in its tests |
| K2 | `MailboxPort.write` returns `accepted` also when the server answers `slot_taken` and a following read shows the same bytes in that slot. It returns `final` only in the three cases of ADR 0006, "Writes and retries": the slot holds other bytes (`taken`), the mailbox is gone (`gone`), the capability does not match (`bad-capability`). Every other refusal, a missing reply and a closed connection give `retry` |
| K3 | `retry.notBefore` is the earliest time at which the server allows a new attempt: `now + retryAfter × 1,000` after `rate_limited`, otherwise `now`. The caller chooses its own backoff on top |
| K4 | A `MailboxPort` call while no connection is open and no need is held resolves at once with `retry` (`notBefore = now`), or `unknown` for `deleteOnce`; it opens no connection. `onAvailable` tells the caller when to try again. While a need is held, the call waits for the connection, at most 20 s |
| K5 | `StorePort.acceptOffer` stores the session ID only when it returns `accepted`, so a dropped offer changes no stored state (ADR 0006, "Signalling blobs": "A dropped blob never changes state") |
| K6 | Every function of both ports resolves or rejects within 30 s; a timeout gives `retry` or `unknown`. No port function throws a value that contains key bytes, a capability, a token, an invite or SDP text |
| K7 | A follower tab's `MailboxPort` forwards each call to the leader tab and returns the leader's outcome ([One connection per installation](#one-connection-per-installation)) |
| K8 | P2 broadcasts every committed store change on `STORE_CHANNEL`; P4 recomputes its subscription set and re-checks consent on each `StoreChange` |

Origin: the task of wave 2 (computed task of 2026-12-08), which asks for one shared contract; ADR 0006, "Writes and retries", "Abort", "Stored state across tabs", "Presence confirmation"; the P1 spec, "Non-goals" (the split of work between P2 and P4); ADR 0007, "Consent record and versioning"; owner decision D8 (a current consent is a precondition of activation, never its cause). The type names and the rules K1 to K8 are this spec.
Rationale: the pairing flow must survive closed pages and lost replies, and it must be testable without a network. An outcome type that already says "final" or "retry" keeps the reading of P3's error codes in one place, P4, which also speaks the wire protocol. One type file gives both phases the same names before either is built.
Limits: TypeScript checks the shapes, not the rules K1 to K8; the criteria of both specs check them. A change of the P3 error codes changes K2 and K3.

## Module layout

```mermaid
flowchart LR
  app["app shell (eager)"] -.->|"dynamic import, only in a build with a signal URL"| gate["online/gate.ts"]
  gate -->|"dynamic import"| tidx["transport/index.ts"]
  gate -->|"dynamic import"| store["contacts/store.ts (P2)"]
  tidx --> sig["signalling-client.ts"]
  tidx --> lead["leader.ts (Web Lock, BroadcastChannel)"]
  tidx --> pres["presence.ts"]
  tidx --> acc["acceptance.ts"]
  tidx --> sess["session.ts (RTCPeerConnection)"]
  tidx --> mbx["mailbox-port.ts"]
  sig --> proto["signal/src/protocol.ts (types, b64url, limits)"]
  sess --> crypto["crypto/index.ts (P1)"]
  pres --> crypto
  acc --> crypto
  runner["contacts/pairing-runner.ts (P2)"] -.->|"MailboxPort, passed in by P6"| mbx
```

| File | Role | May reference |
|---|---|---|
| `transport/index.ts` | `createOnline`, wiring of the parts, the production ports | `WebSocket` and `RTCPeerConnection` only to build the default factories |
| `transport/signalling-client.ts` | one WebSocket: frames, requests and replies, pacing, close codes, backoff, ping | the `WebSocketLike` port |
| `transport/leader.ts` | the Web Lock, the BroadcastChannel, forwarding of mailbox requests, take-over | `navigator.locks`, `BroadcastChannel` |
| `transport/mailbox-port.ts` | `MailboxPort` over the signalling client | — |
| `transport/presence.ts` | token table, subscriptions, probes | — |
| `transport/acceptance.ts` | the stateful rules of [Signalling acceptance](#signalling-acceptance) | — |
| `transport/session.ts` | peer connection, DataChannel, handshake, records, restarts, the monitor of the relayed path | the `PeerConnectionLike` port |
| `transport/room.ts` | the WebSocket relay of a session: `room.open`, `app` frames, the room's remaining time and bytes | the signalling client |
| `transport/states.ts` | the state types of [States and causes](#states-and-causes-for-p6) | — |

Names inside the directory may change; the roles, the public API and the rule of the last column may not. No file outside `transport/index.ts` constructs a `WebSocket` or an `RTCPeerConnection`. No file under `web/src/online/` calls `fetch`, `XMLHttpRequest`, `EventSource` or `navigator.sendBeacon`.

### Public API

```ts
// web/src/online/transport/index.ts
export { ConsentRequiredError } from '../consent.ts';   // defined in the shared file
export function createOnline(deps: {
  store: StorePort; signalUrl: string; clock?: Clock;
  sockets?: (url: string) => WebSocketLike;                      // default: new WebSocket(url)
  peers?: (config: RTCConfiguration) => PeerConnectionLike;      // default: new RTCPeerConnection(config)
}): Promise<Online>;

export interface Online {
  readonly mailbox: MailboxPort;                                  // for P2's pairing runner
  state(): OnlineState;  subscribe(listener: (s: OnlineState) => void): () => void;
  need(kind: 'lobby' | 'game'): () => void;                       // returns the release
  probe(contactId: string): Promise<'online' | 'offline'>;        // P5 calls it before a challenge
  sendAppSignal(contactId: string, type: number /*0x10..0x1F*/, sessionId: Bytes, payload: string): Promise<SendOutcome>;
  onAppSignal(listener: (contactId: string, m: { type: number; sessionId: Bytes; sentAt: number; payload: string }) => void): () => void;
  expectOffer(contactId: string, sessionId: Bytes, acceptedAt: number, opts?: { directOnce?: boolean }): void; // R's player accepted a challenge
  allowReconnect(contactId: string, allowed: boolean): void;      // a game with this contact runs
  connect(contactId: string, sessionId: Bytes, opts?: { directOnce?: boolean }): Promise<PeerSession>; // I
  onIncomingSession(listener: (s: PeerSession) => void): () => void;                                  // R
  retryNow(): void;            // the "Reconnect" button: leaves `unreachable` and `ended`, shortens a `waiting`; only from a click handler
  takeOver(): Promise<void>;   // makes this tab the leader tab; only from a click handler in this tab (D8)
  shutdown(): void;            // synchronous: closes every socket and peer connection of this tab; leaveOnline() calls it
}
export interface PeerSession {
  readonly contactId: string; readonly role: 'initiator' | 'responder'; readonly sessionId: Bytes;
  state(): SessionState;  onState(listener: (s: SessionState) => void): () => void;
  send(body: Uint8Array): Promise<void>;             // one app message, innerType 0x01, 0 to 16,365 bytes
  onMessage(listener: (body: Uint8Array) => void): () => void;
  close(reason: 'normal' | 'player-left'): Promise<void>;
}
export type SendOutcome = 'sent' | 'offline' | 'hidden' | 'not-connected';
```

`WebSocketLike` and `PeerConnectionLike` are the subsets of the W3C interfaces that P4 uses. The factories are constructor parameters that production fills with the browser classes; they are seams for fakes, not switches that only tests use (skill `testable-architecture`).

## Consent gate

```ts
// web/src/online/gate.ts
export type Activation =
  | { kind: 'offline-default'; leaderGone: boolean }   // after every page load; leaderGone: see "One connection per installation"
  | { kind: 'activating' } | { kind: 'online' } | { kind: 'leaving' };
export function activation(): Activation;                               // in memory only
export function onActivation(listener: (a: Activation) => void): () => void;
export async function openOnline(): Promise<                            // the activation; called only from a click handler
  { kind: 'not-configured' } | { kind: 'consent-required' } | { kind: 'ready'; online: Online; store: ContactsStore }>;
export function leaveOnline(): void;                                    // "Go offline": synchronous
```

P6 then creates P2's pairing API with `createPairing({ store, mailbox: online.mailbox })` (P2 spec, "Pairing API for P6"), so neither directory imports the other's runtime code.

The app shell imports `gate.ts` dynamically, and only inside a branch `if (import.meta.env.VITE_ML_SIGNAL_URL)`. At build time, Vite replaces that expression with the value of the variable. When the variable is not set, Vite replaces it with `undefined` (Vite guide 8.3.5, "Env Variables and Modes", read on 2026-12-08). In a build without a signal URL, or with an empty one, the bundler therefore removes the branch and emits no chunk for `gate.ts`. Code outside `web/src/online/` imports a module of that directory, `consent.ts` included, only inside such a branch. A type-only import does not count, because TypeScript erases it. Criterion 4 checks the result. So the `not-configured` result of step 1 covers a build whose signal URL is set but not valid.

`openOnline` runs these steps, in this order, only when P6 calls it from the handler of the user's activation click ([Activation per page load and per tab](#activation-per-page-load-and-per-tab)):

1. `openOnline` reads the signal URL from `import.meta.env.VITE_ML_SIGNAL_URL`. If the value is not a valid signal URL, `openOnline` returns `not-configured` and imports nothing. A valid signal URL meets three conditions:
   - `new URL()` parses it.
   - It holds no user name and no password.
   - Its scheme is `wss:`, or its scheme is `ws:` and its host is `localhost` or `127.0.0.1`.

   Every other value is not valid. Examples: an empty string, an `http:` URL, a `ws:` URL with another host, a URL with a user name or a password.
2. It imports `contacts/store.ts` dynamically and reads the consent through the store's probe, which creates no database when none exists (P2 spec, "Before consent").
3. If `isCurrentConsent` is `false`, it returns `consent-required`. It has imported nothing under `transport/`.
4. Otherwise it imports `transport/index.ts` dynamically and calls `createOnline`.

`createOnline` reads the consent again through `StorePort.consent()`. If the consent is not current, it throws `ConsentRequiredError` before it calls any factory. Each later step that opens a connection re-reads the consent; on each `StoreChange` `consent`, `settings` or `deleted`, the instance re-reads it and calls `shutdown()` when it is no longer current. `shutdown()` does four things in the same task:

1. It closes every WebSocket with code 1000 and every peer connection.
2. It cancels every timer and every queued request.
3. It calls `destroy()` on every handshake and record channel, which overwrites their keys.
4. It makes every later call fail with `ConsentRequiredError`, without a network call.

The leader tab also releases the Web Lock, and a follower tab withdraws its waiting lock request. Every call of `shutdown()`, for whatever reason, moves the tab's activation through `leaving` to `offline-default` ([Activation per page load and per tab](#activation-per-page-load-and-per-tab)).

Origin: ADR 0007, "What the app never does", item 1, and "Controls", row "Online mode" ("off: the app closes every connection at once and sends no further request"); review plan of 2026-12-07, "Key code changes" (`openOnlineMode` and the dynamic import); ADR 0006, "Key storage", Limits (no online mode in a build at `<account>.github.io`). The build-time branch in the app shell, the second consent check inside `createOnline`, the URL rule and the shape of `openOnline` are this spec.
Rationale: the dynamic import keeps the network code out of every page that has no consent, and the second check stops a caller that skips the gate. A build without a signal URL then cannot ship online code by mistake.
Limits: the gate cannot stop code of the same origin that calls `WebSocket` itself; ADR 0006 trusts the code that `<app origin>` serves. The URL rule allows `ws:` on the loopback host for the tests; a production build passes `wss:`.

## Activation per page load and per tab

Every tab starts offline after each page load, a reload and a newly opened tab included. It goes online only when the user clicks in that tab. The click is "Go online" in the lobby or on the "Online privacy" page, or the consent button of layer 1 (ADR 0007, rows S1, S3, S3b and S13). It activates this tab for this page load only.

```mermaid
stateDiagram-v2
  [*] --> OfflineDefault: page load, reload or new tab
  OfflineDefault --> Activating: the user's click; P6 calls openOnline()
  Activating --> OfflineDefault: not-configured or consent-required
  Activating --> Online: openOnline() returns ready
  Online --> Online: a dropped connection reconnects with the backoff
  Online --> Leaving: Go offline, consent ended, store deleted, or the leader of a follower tab ended
  Leaving --> OfflineDefault: shutdown() has returned
```

| State (`Activation.kind`) | Entered when | Network | Left when |
|---|---|---|---|
| `offline-default` | every page load; the end of `leaving` | none: no network constructor, no request to the service, no lock request, no listener on `TRANSPORT_CHANNEL`. A tab that has not been activated since its page load has loaded no module under `transport/` | the user's click, whose handler calls `openOnline()` |
| `activating` | `openOnline()` runs | none before `createOnline` has re-read a current consent | `openOnline()` returns: `ready` gives `online`; `not-configured` and `consent-required` give `offline-default`, with nothing constructed |
| `online` | `openOnline()` returned `ready` | as [Signalling client](#signalling-client) and [Peer session](#peer-session) say. After a drop, the client reconnects by itself with the backoff of [Close codes and reconnect](#close-codes-and-reconnect), without a click, except after the closes that the service chose on purpose (4000 and 4002 to 4005) | `leaveOnline()`; a `StoreChange` after which the consent is not current, or `deleted`; in a follower tab, the end of the leader tab ([One connection per installation](#one-connection-per-installation)) |
| `leaving` | `shutdown()` of the instance runs | nothing opens; every socket closes with code 1000, and every peer connection closes | `shutdown()` returns, in the same task |

1. Only the handler of a user's click calls `openOnline()`, `retryNow()` and `takeOver()`; P6 owns these handlers. No other code calls them. In particular, none of these calls them: the loading of a module, the start of the app, a `load`, `pageshow`, `visibilitychange`, `focus` or `online` event, a timer, a `StoreChange`, a BroadcastChannel message, a granted Web Lock, a message of the service worker.
2. The activation state lives in the memory of its tab. Nothing that a later page load could read records it ([Constraints](#constraints), second row). `settings.onlineMode` and the consent record are preconditions that `openOnline()` checks ([Consent rule](#consent-rule)), never a reason to call it.
3. A tab in `offline-default` takes no part in P4. The activation, opt-in or connection state of another tab changes nothing in it, and its own activation activates no other tab.
4. Inside `online`, the instance reconnects after a drop by itself, within the bounds of [Close codes and reconnect](#close-codes-and-reconnect). After 10 attempts without `hello` it stops in `unreachable` until `retryNow()`; after close 4000 it stays `replaced` until `takeOver()`; after close 4002, 4003 or 4005, and after 4004 unless a live session needs the service, it stops in `ended` until `retryNow()` (owner decision D11). After `leaving`, and after any page load, only a new click connects.
5. If the consent is not current when the user clicks "Go online", `openOnline()` returns `consent-required`, and P6 shows layer 1 or W-CHANGE (ADR 0007, rows S1 and S4). The tap on "Turn on online mode" or "Keep online mode on" is then the activation click of this page load: its handler calls `optIn` and then `openOnline()`.
6. The join page is a page load like any other. It starts in `offline-default` and reaches the network only after the user's click there, as rule 5 says.

`leaveOnline()` is the "Go offline" action. In `online` it calls `shutdown()` of the instance and returns when `shutdown()` has returned. In `activating` it makes the running `openOnline()` end in `offline-default`; an instance that `createOnline` returns after that shuts down at once. In `offline-default` it does nothing. `onActivation` listeners receive each state change.

Origin: owner decision D8 of 2026-12-08: "offline is the default, and only an explicit extra click enables online at every app start"; at every page load and in every new tab the app starts offline; "within one running session a dropped connection may reconnect by itself (bounded backoff)"; leaving the online mode or reloading returns to offline; there is no "remember my choice". The four states, the names `activation`, `onActivation` and `leaveOnline`, and rules 1 to 6 are this spec.
Rationale: going online sends the player's IP address to Cloudflare (ADR 0007, row D2), so the user decides it again at each page load; the stored consent records only what the user agreed to. State in memory makes a reload or a new tab fall back to offline; a stored flag would bring back the start without a click that D8 removes.
Limits: the rules bind the code of this origin; a script of the same origin can still call `openOnline()` (ADR 0006 trusts the code that `<app origin>` serves). A browser that discards a background tab and reloads it, as phones do, starts that tab offline, so a running game needs a click to continue (inference; not measured). An open tab in `online` keeps reconnecting after network changes until the user leaves the online mode or closes the tab.

## Signalling client

### Lifecycle

This machine runs in the leader tab, and only while that tab's activation state is `online` ([Activation per page load and per tab](#activation-per-page-load-and-per-tab)). Its start is the creation of the instance at activation; `Off` is reached through `shutdown()`, which every state allows and which the diagram shows for four of them.

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Connecting: a need exists and consent is current
  Connecting --> Delayed: hello v2 within 10 s
  Connecting --> Waiting: closed or no hello within 10 s
  Delayed --> Claiming: the connect delay of hello has passed
  Delayed --> Waiting: socket closed
  Claiming --> Online: ok to claim within 15 s
  Claiming --> Waiting: error or no reply
  Online --> Waiting: socket closed (1000, 1001, 1006, 1011, other), pong missing, reply missing
  Online --> Replaced: close 4000
  Online --> Idle: no need for 30 s and no token held
  Online --> Dormant: close 4001
  Online --> Ended: close 4002, 4003, 4004 or 4005
  Dormant --> Connecting: a token to subscribe or a mailbox request waits
  Dormant --> Idle: the last need ends
  Ended --> Connecting: retryNow(), on the user's click; after 4004 also a live session that must send a signalling blob
  Waiting --> Connecting: backoff timer runs out, or retryNow() shortens it
  Waiting --> Unreachable: 10 attempts in a row without hello
  Replaced --> Connecting: takeOver(), on the user's click
  Unreachable --> Connecting: retryNow(), on the user's click
  Online --> Off: shutdown()
  Waiting --> Off: shutdown()
  Dormant --> Off: shutdown()
  Ended --> Off: shutdown()
  Off --> [*]
```

- **Open.** The leader tab opens `new WebSocket(signalUrl)`. The browser sends the page origin in the `Origin` header; the Worker accepts it only if it equals an entry of `ALLOWED_ORIGINS` (P3 spec, "Origin policy").
- **Hello.** The first frame must be `hello` with `v: 2`, a `stun` list that passes the rule for ICE servers ([TURN credentials](#turn-credentials)) with at most 1 entry and no credential, `limits`, `relay` equal to `"turn"`, `"ws"` or `"both"`, and `wait`, an integer from 3,000 to 60,000. Another `v`, a malformed `hello` or another first frame closes the socket with code 1000 and gives the cause `protocol`. The client keeps the `stun` list and the relay mode for the sessions of this connection.
- **Connect delay.** After `hello` the client enters the state Delayed and reports `{ kind: 'delayed', attempt, readyAt }`, where `readyAt` is the arrival time of `hello` on the device clock plus `wait`. P6 shows the waiting step with the remaining time `readyAt − now` (ADR 0007, row S17). The client sends no billed frame before `readyAt` (P3 rule C5); the exact ping may go out. Requests that arrive meanwhile wait in the queues of [Pacing](#pacing). The wait counts in the backoff only as time: a connection that reached `hello` counts as an attempt with `hello`.
- **Claim.** The first request after the connect delay is `claim {id, connId}`, with `connId = base64url(connectionId(installSecret, utcDay(now)))`. The client sends no other request before the `ok` of the claim. A connection keeps its claim across 00:00 UTC; a reconnect after midnight claims the ID of the new day (ADR 0006, "Presence confirmation").
- **Requests.** Every request carries an `id` from 0 to 2,147,483,647, counted per connection. A request without a reply within 15 s *(proposal)* closes the socket with code 1000; its outcome is `retry` (mailbox) or a failure of its operation.
- **Frames.** Every client frame is a text frame of at most 32,768 UTF-8 bytes. A larger frame is a programming error: the client throws `RangeError` and does not send it. The largest frame that the protocol needs is a `relay` with a blob of 16,384 bytes, about 22,000 bytes (P3 spec, "Field formats": at most 21,846 base64url characters).
- **Server frames.** The client parses each server frame as a JSON object with a string `t`. A frame with an unknown `t` is ignored; unknown fields are ignored (P3 spec, "Transport", row "Unknown fields"). A frame of a known `t` whose fields break the P3 spec, "Server to client", or a frame of more than 131,072 UTF-16 code units, closes the socket with code 1000 and gives the cause `protocol`. The bound covers the largest server frame, a `mailbox` reply of about 110,000 bytes (P3 spec, "Transport", row "Frame size").

### Needs: when the client holds a connection

| Need | Raised by | Tokens subscribed |
|---|---|---|
| `presence` | the instance, from the activation of its tab until `leaving`, while "Show me online only in the lobby" is off | the full set |
| `lobby` | P6, while the lobby is open | the full set |
| `game` | P5, while a game with a contact runs | the full set |
| `pairing` | P2's runner through `MailboxPort.needPairing()`, while an invite screen or an SAS screen is visible | none, unless another need asks for them |
| `mailbox` | the client itself, while a mailbox request waits that a held need issued | none, unless another need asks for them |

The full set is the result of `subscriptionSet(identity, contacts, now, false)` of the crypto module, where `contacts` are the activated contacts whose `hidePresence` is `false`, each with its `pairSecret` and `pairContext(ownFp, contact.fp)`. When no need holds and the connection holds no token, the client closes the socket with code 1000 30 s *(proposal)* after the last need ended, before the server's idle timeout of 60 s (P3 spec, "Connections"). A need whose full set is empty still opens a connection, for example `presence` before the first contact. P2's runner then reads its stored pairings at `onAvailable` (P2 spec, "Pairing runner", item "Reads"). After 60 s without a frame, the server closes such a connection with 4001. The client then enters the state Dormant of the [Lifecycle](#lifecycle) and reports `idle`. From Dormant it connects only when a token is to be subscribed or a mailbox request waits (P3 rule C4). It returns to Idle when the last need ends. A `game` need subscribes the full set, not only the opponent's token, so the server does not learn whom the player plays.

Origin: ADR 0007, "Controls", rows "Online mode" and "Show me online only in the lobby" (a pairing screen needs the connection for the mailbox); ADR 0006, "Pair keys and presence tokens"; P3 spec, rule C4. The `game` row and the 30 s are this spec.
Rationale: a need per screen or game ties the connection to what the player does, so "Show me online only in the lobby" holds and a pairing goes on only while its screen is open.
Limits: the leader tab holds the needs of every tab; a follower tab sends its needs to the leader. A game that runs in a follower tab is not possible: sessions run in the leader tab ([One connection per installation](#one-connection-per-installation)).

### Subscriptions

- The client computes the full set whenever a need that subscribes starts, the contacts or their `hidePresence` change, and at 23:50:00.000 and 00:10:00.000 UTC (ADR 0006, "Subscription").
- To replace a held set by a new one, it first sends `unsubscribe` with the tokens to drop, then `subscribe` with the tokens to add, so it never holds more than 200 tokens. An empty difference sends nothing. Each message carries 1 to 200 tokens.
- After `token_full`, the client splits the tokens of that `subscribe` in halves and subscribes each half, recursively, at most 16 `subscribe` frames for one change. A token that stays full is left out, and its contact shows the presence state `unavailable`. The server already applies nothing of a refused `subscribe` (P3 spec, "Presence, relay and the 200-token limit").
- After `too_many_tokens` the client stops subscribing on this connection and reports the cause `protocol`: the contact limit of 96 makes it impossible (ADR 0006, "Contact limit").

### Mailbox requests

- A mailbox request is a `mailbox.write`, `mailbox.get` or `mailbox.delete`. The leader tab keeps one queue of them for the connection and sends the next request only after the reply to the previous one (`ok`, `mailbox` or `error` with that `id`) or after the socket has closed (P3 spec, rule C1).
- `write` sends `verifier` for the slots `offer` and `answer` and `cap` for the other slots. On `slot_taken` it sends one `mailbox.get` and compares the slot with the written bytes, byte for byte. The outcome follows rule K2.
- `deleteOnce` sends one `mailbox.delete` with `cap` and returns `deleted` on `ok`, `gone` on `mailbox_gone`, `refused` on `bad_capability`, and `unknown` on any other reply, no reply or no connection. It never sends the delete a second time.
- A request that the queue holds when the socket closes resolves with `retry` (`unknown` for a delete). The client does not resend it on the next connection; the caller decides.
- Every write and delete counts against `RL_MAILBOX`, 10 per 60 s per IP pseudonym (P3 spec, "Rate limits"). The client does not track it; it reads `rate_limited` and `retryAfter`.

### Pacing

- The client sends billed frames through a token bucket of capacity 10 that refills 1 token per second *(proposal; the numbers are those of P3 rule C2)*. Over any interval of t seconds it sends at most 10 + t billed frames on a connection.
- Frames wait in two queues. The first holds `claim`, `subscribe`, `unsubscribe`, mailbox requests, `turn`, `room.open`, and every relay and every `app` frame of a live session. The second holds presence pings and pongs. The first queue goes first. The second queue holds at most one ping per contact and at most one pong per contact; a newer entry replaces an older one of the same contact and kind.
- After `error` with `rate_limited`, the client sends no billed frame on that connection until `retryAfter` seconds have passed (P3 rule C2).
- The exact string `{"t":"ping"}` takes no token ([Ping](#ping)).

Origin: P3 spec, rules C1 and C2 (owner's decision of 2026-12-08, D7); the two queues are this spec.
Rationale: the service bills and limits frames per connection and per IP pseudonym; a client that paces itself never meets the abuse close (1008) and leaves half of the shared bucket to a second installation behind the same address (P3 spec, "Rules for the client", Rationale). Session setup goes first, so a burst of probes cannot delay a game.
Limits: three or more installations behind one address can still meet `rate_limited` together; they then wait. Whether the setup of a game fits into the burst of 10 is measured by criterion 38; if not, the owner changes the numbers of C2.

### Error replies

| Code | For | Client action |
|---|---|---|
| `bad_request`, `unknown_type`, `too_large` | any request | a programming error; mailbox: `retry` (K2); other requests: the operation fails with the cause `protocol` |
| `not_claimed` | any request | a programming error; close with code 1000 and reconnect with the backoff |
| `too_many_tokens` | `subscribe` | stop subscribing on this connection, cause `protocol` |
| `token_full` | `subscribe` | split as [Subscriptions](#subscriptions) says |
| `not_subscribed` | `relay`, `turn`, `room.open`, `app` | `relay`: the contact is `offline` for this send (`SendOutcome` `offline`); `turn` and `room.open`: line D; `app`: the session ends with `lost` |
| `no_peer` | `relay`, `turn`, `room.open`, `app` | `relay`: the contact is `offline`; `turn` and `room.open`: line C; `app`: the session ends with `lost` |
| `mailbox_full`, `out_of_order`, `server_error` | mailbox | `retry` |
| `mailbox_gone` | mailbox | `final` `gone` (`gone` for a read and a delete) |
| `slot_taken` | `mailbox.write` | read and compare (K2) |
| `bad_capability` | `mailbox.write`, `mailbox.delete` | `final` `bad-capability`; `refused` for a delete |
| `rate_limited` | any | pause billed frames until `retryAfter` (C2); mailbox: `retry` with `notBefore`; `turn`: line B |
| `turn_unavailable` | `turn` | line A |
| `turn_busy` | `turn` | line B |
| `room_unavailable` | `room.open` | in relay mode `both`: the session uses TURN instead, as in relay mode `turn`; otherwise line E |
| `no_room` | `app` | a programming error: the session fails with the cause `failed` |

The column gives the `relayLine` of a failed `turn` or `room.open` request. A `turn` or `room.open` request that a session sends to set up its relayed path fails the session when it fails ([Path](#path-direct-first-relay-fallback-relay-only)). The cause is `relay-unavailable` in relay-only mode and `no-path` in the fallback of the direct-first mode. A failed renewal of credentials does not end the session ([TURN credentials](#turn-credentials)). The lines A to E are the first lines of W-RELAY-BUSY (ADR 0007, "W-RELAY and W-RELAY-BUSY"); `no_peer` and `rate_limited` of a `room.open` give lines C and B as for `turn`. Source of the codes: P3 spec, "Error codes".

### Close codes and reconnect

| Close | Meaning (P3 spec, "Close codes") | Client action | Cause |
|---|---|---|---|
| 1000, 1001, 1006, 1011, any other code, or a socket that closed before `hello` | normal close, server going away, network loss, server error; a refused upgrade (403, 404, 426, 429, 500) also appears to a browser as a close before `hello`, because a browser shows no status code | reconnect with the backoff while a need exists | `network` (before `hello`: `unreachable` after 10 attempts) |
| 1003 | the client sent a binary frame | reconnect, first delay at least 60 s | `protocol` |
| 1008 | more than 100 `rate_limited` replies, or more than 10 within 10,000 ms (since 2026-12-16) | reconnect, first delay at least 60 s | `rate-limited` |
| 1009 | the client sent a frame above 32,768 bytes | reconnect, first delay at least 60 s | `protocol` |
| 4000 | a newer connection claimed the same connection ID | no reconnect on its own (P3 rule C3); state `replaced` until the user's click calls `takeOver()`, or until the user leaves the online mode | `replaced` |
| 4001 | idle timeout: no token, no frame for 60 s | state Dormant, reported as `idle`, also while a need is held; reconnect only when a token is to be subscribed or a mailbox request is to be sent (P3 rule C4) | none |
| 4002 | the client sent a billed frame before the connect delay had passed | no reconnect on its own (P3 rule C6); state `ended` until `retryNow()` | `ended`, cause `delay` |
| 4003 | more than 1,000,000 bytes of frames other than `app` frames in 600 s | no reconnect on its own (P3 rule C6); state `ended` until `retryNow()` | `ended`, cause `traffic` |
| 4004 | long idle timeout: tokens held, no billed frame for 30 minutes | state `ended`. While a live session needs to send a signalling blob (a `0x06`, a `0x08`, a `turn` of a renewal or a fallback, or a `room.open`), the client reconnects on its own with attempt 1 of the backoff and sends it; otherwise only `retryNow()` connects (P3 rule C6) | `ended`, cause `idle` |
| 4005 | an `app` frame reached a room that had expired or whose budget it would exceed | no reconnect on its own (P3 rule C6); state `ended` until `retryNow()`; the WebSocket relay session of that room ends ([WebSocket relay](#websocket-relay)) | `ended`, cause `relay-limit` |

**Reconnect.** The client reconnects on its own only inside the activation state `online` of its tab (owner decision D8), and only in the cases of the table above: after a close that the service did not choose on purpose, with the backoff below, after 4001 as rule C4 says, and after 4004 for a live session. In every other case the user's "Reconnect" is the way back: P6 shows it as a fixed element in the states `waiting`, `unreachable` and `ended` (ADR 0007, row S18), and its click handler calls `retryNow()`. In `unreachable` and `ended`, `retryNow()` starts attempt 1 of the backoff. In `waiting`, it shortens the running wait to 1 s, as an `online` event does: at most once per 10 s, and never below the 60 s after 1003, 1008 or 1009. This reads D11's "automatic reconnect only inside a running session as D8 allows" as the reconnect inside one activation that D8 allows, narrowed by the closes that the service chose on purpose; a live game session is the one case after 4004 in which the client reconnects on its own.

**Backoff.** The delays before attempts 1, 2, 3 and so on are 1, 2, 4, 8, 16, 32 and then 60 s for every further attempt, each multiplied by a factor drawn uniformly from 0.8 to 1.2 *(proposal)*. The count starts again at 1 after a connection that reached `hello` and stayed open for at least 60 s. After 10 attempts in a row that end before `hello`, the client stops in the state `unreachable`. It tries again only on `retryNow()`, which only a click handler calls (rule 1 of [Activation per page load and per tab](#activation-per-page-load-and-per-tab)). A need that starts while the client is `unreachable`, for example `lobby` when the lobby opens, starts no attempt. The reason: needs also start without a click, when a screen becomes visible, when P5 starts a game, or when a mailbox request waits. After a page load the tab is offline, and only a new activation click connects ([Activation per page load and per tab](#activation-per-page-load-and-per-tab)). Inside the activation state `online`, a browser `online` event or a page that becomes visible shortens a running backoff wait to 1 s without resetting the count, at most once per 10 s, so that a tab that the user switches to and fro cannot exceed the limit of criterion 14. After close 1003, 1008 or 1009, the first wait still ends no earlier than 60 s after the close, as the table above demands. These events never start a connection in a tab that is not activated.

Origin: owner decision D8 (reconnect by itself only inside one running session, with a bounded backoff); owner decision D11 of 2026-12-09 (reconnect as a manual button; the closes 4003 and 4004) and D10 (4002); D12 (4005); P3 spec, "Close codes" and rules C3, C4 and C6; HTTP refusals before the upgrade: P3 spec, "HTTP responses before the upgrade"; that a browser shows no HTTP status for a failed WebSocket upgrade: W3C/WHATWG WebSockets standard, which reports only `error` and `close` (general knowledge, not re-read for this spec). The delays, the jitter, the limit of 10 and the 60 s after 1003, 1008 and 1009 are this spec.
Rationale: the sum of the first six delays is at least 50 s, so an installation makes at most 7 upgrades in its first 60 s, below `RL_CONNECT` (20 per 60 s per IP pseudonym, P3 spec, "Rate limits"). The jitter spreads the reconnects after a restart of the Durable Object, which closes every socket at once (P3 spec, "Failure modes"). The stop after 10 attempts bounds the refused upgrades of a misconfigured deployment, which the Worker cannot limit (P3 spec, "Security goals", table (a), row "Worker requests").
Limits: the client cannot tell a refused origin from a network failure. Several installations behind one address share `RL_CONNECT`.

### Ping

While a connection is open, the leader tab sends the exact string `{"t":"ping"}` every 25 s *(proposal)*. If no `{"t":"pong"}` arrives within 10 s *(proposal)*, it closes the socket with code 1000 and reconnects with the backoff. The ping takes no token of the pacing bucket.

Origin: P3 spec, "Decided", row "Ping" (the platform answers the exact string without waking the Durable Object). The interval and the timeout are this spec.
Rationale: the server sends no keep-alive, so only the client can find a half-open socket. The claim of the next connection then replaces the old one on the server (P3 spec, "Connection ID").
Limits: the P3 quota arithmetic counts the exact ping as free; [check P7-2](2026-12-06-signal-worker.spec.md#checks-for-phase-p7) confirms or refutes that. If the platform bills it, one installation sends 3,456 pings a day, billed as about 173 Durable Object requests. A ping does not reset the server's idle timer, because it never reaches the Durable Object.

### One connection per installation

- At activation, and only then, a tab requests the Web Lock `marble-lantern-online` with `navigator.locks.request(CONNECTION_LOCK, …)`. If it gets the lock at once, it is the leader tab. Otherwise its request waits, and the tab is a follower tab. Only the leader opens a WebSocket, holds the needs of all activated tabs, runs presence and runs every session. A tab in `offline-default` requests no lock.
- A follower tab opens no WebSocket. It sends each `MailboxPort` call, its needs and its `probe` calls to the leader as messages on the BroadcastChannel `marble-lantern-online`, and gets the outcome back on the same channel. Each message carries the sender's tab ID (16 random bytes from `crypto.getRandomValues`, hex) and a request number. A forwarded call without an answer within 20 s resolves with `retry` (`unknown` for a delete).
- The leader sends its `OnlineState` on the channel after each change, so follower tabs can show it.
- When the leader tab closes or leaves the online mode, a follower tab does not go online by itself. Its waiting lock request is granted; the follower releases the lock in the same task without opening a socket, shuts its instance down through `leaving`, and ends in `{ kind: 'offline-default', leaderGone: true }`. P6 then asks the user whether to go online in this tab (ADR 0007, row S15). Only that click calls `openOnline()` again, and the tab becomes the leader if the lock is free, otherwise a follower. A follower that has released the lock does not request it again before that click, so each waiting follower gets the grant once and the lock comes to rest.
- `takeOver()` runs only on the user's click in the tab that is to hold the connection; no event, timer or message calls it. Its effect depends on whether this tab holds the lock:
  - In a follower tab (ADR 0007, row S16), it requests the lock with `{ steal: true }`. The former leader sees its lock request rejected, closes its WebSocket and its peer connections with code 1000 in the same task, and becomes a follower; it stays activated, because its user activated it. The new leader's claim also replaces a socket of the old leader that is still open on the server (code 4000).
  - In the leader tab in the state `replaced`, it requests no lock, because this tab already holds it. Only a second device or a copied profile with the same connection ID closes a leader tab with 4000 ([Failure modes](#failure-modes)). The lock keeps every other tab of this browser profile from opening a socket. The client leaves `replaced` and opens a socket with attempt 1 of the backoff (Lifecycle: `Replaced --> Connecting`). Its claim replaces the connection of the other device or profile, which receives close 4000 in turn.
  - In the leader tab in any other state, it does nothing.

Origin: ADR 0006, D13 and "Presence confirmation", paragraph "One connection per installation"; the lock name is ADR 0006's. Owner decision D8: a tab goes online only on the user's click, so a follower asks before it connects, and `takeOver()` is a user action. The forwarding format, the 20 s, the broadcast of the state, the release of the granted lock, `takeOver()` with `steal` in a follower tab and without a lock request in the state `replaced` are this spec.
Rationale: one connection per installation keeps two tabs from answering the same challenge and from starting record counters twice (ADR 0006, "Presence confirmation", Rationale). The take-over lets a player move the online mode to the tab in front of them. Releasing a lock that was granted without a click lets every waiting follower learn that the leader has gone, without any of them connecting.
Limits: when the leader closes during a game, the game stops until the user clicks in another tab; P5 then starts a new session. The Web Locks API sets the oldest supported browsers: Chrome 69, Edge 79, Firefox 96, Safari 15.4 (ADR 0006, "Browser and Worker support"). Whether every one of these versions supports `steal` was not checked for this spec. Sessions run only in the leader tab; a game in a follower tab needs `takeOver()` first, which ends the leader's sessions.

## Presence

```mermaid
stateDiagram-v2
  [*] --> Offline
  Offline --> Probing: presence on for the contact's token, or an accepted ping from the contact
  Probing --> Online: a valid pong within 30 s
  Probing --> Offline: no valid pong within 30 s
  Online --> Probing: P5 calls probe() before a challenge
  Online --> Offline: presence off for the contact's token
  Offline --> Unavailable: the contact's token stays full
```

- **Token table.** For incoming frames, the client maps a token to a contact through a table of `token(d − 1)`, `token(d)` and `token(d + 1)` of every activated contact, d being the current UTC day of the device clock (ADR 0006, "Incoming blobs"). It rebuilds the table on each contact change and at 00:00:00.000 UTC. A token that maps to no contact, padding tokens included, is ignored.
- **Probe.** To probe contact C, the client draws a probe with `newProbe()` (Pre-1). It seals a type `0x09` with the probe in the `sessionId` field and `seq` 0, and relays it on `token(d)` of C. It accepts a type `0x0A` from C only if its 16 bytes equal a probe sent to C at most 30,000 ms ago that no earlier pong answered. A pong at 30,001 ms is dropped. At most one probe per contact is outstanding; `probe()` during an outstanding probe waits for it.
- **Answer.** On an accepted ping from C, the client queues a pong with the same 16 bytes. If C is not shown online, it also probes C (ADR 0006, "Presence confirmation", step 1).
- **Offline.** C counts as offline when the server reports `off` for every token of C that the client holds, when a probe gets no valid pong within 30 s, or when a `relay` to C gets `no_peer`.
- **Sending to a contact.** The client sends every blob to C on `token(d)`, d being its own current UTC day.

Origin: ADR 0006, "Presence confirmation" (D13) and "Pair keys and presence tokens". The state `unavailable`, the one outstanding probe and `no_peer` as a sign of offline are this spec.
Rationale: co-presence on a token proves nothing; only a holder of the pair secret can answer a probe under the peer's direction key (ADR 0006, D13).
Limits: if the two devices' clocks differ by more than 10 minutes, the contacts lose each other around midnight for up to that difference, because each holds a neighbouring day's token only within 10 minutes of midnight. While a stale connection holds C's token, the server sends no `off` when C leaves; C then stays online until the next probe fails (ADR 0006, "Presence confirmation", step 4).

## Signalling acceptance

The crypto module's `openSignal` runs the stateless checks: decryption under the peer's direction key, the skew of `sentAt` (at most 300,000 ms), the known types, the payload rules and `seq` 0 for types `0x09` and `0x0A` (P1 spec, "Signalling"). P4 adds the rules that need state. A blob that fails any rule is dropped: no reply, no state change, no log (ADR 0006, "Signalling blobs").

| Type | Accepted only if, in addition | Source |
|---|---|---|
| all except `0x09`, `0x0A` | `seq` is greater than the last accepted `seq` of this sender and `sessionId`. The client keeps that number in memory for 15 minutes after the last accepted blob of the session | ADR 0006, "Signalling blobs"; the 15 minutes: this spec |
| `0x01` | the `sessionId` belongs to no live session; the contact's `hidePresence` is `false`; P5 called `expectOffer(contact, sessionId, t)` with `now − t ≤ 60,000`, or `allowReconnect(contact, true)` holds and no session with this contact is open; the previous accepted `0x01` of this contact is at least 2,000 ms old; then `StorePort.acceptOffer(sessionId, contact, utcDay(now), now)` returns `accepted` (it returns `replay` for a session ID seen within 15 minutes and `limit` for the 51st offer of the UTC day) | ADR 0006, "Signalling blobs", type table and "Seen-set"; "Session handshake", Checks (2 s) |
| `0x01` while this side has its own `0x01` to the same contact without a `0x02` (glare) | The side with the smaller fingerprint stays initiator and drops the peer's `0x01`. The other side yields: it checks the peer's `0x01` by the rules of the row above with two exceptions. Its own pending `0x01` replaces the condition on `expectOffer` or `allowReconnect`. Its own attempt does not count against [Sessions at a time](#sessions-at-a-time). If `acceptOffer` returns `accepted`, the side ends its own attempt: it closes that peer connection, sends no `0x05` and stores nothing for it. It then answers as R under the peer's `sessionId`. Its `connect` promise resolves, or has already resolved, with the session of its own attempt. That session ends with the reason `glare`. The new session reaches P5 through `onIncomingSession`. If a rule drops the peer's `0x01`, the own attempt goes on unchanged; without an answer it ends 30,000 ms after its `0x01` went out | ADR 0006, "Roles and glare"; the exceptions, the order and the reason `glare`: this spec |
| `0x02` | this side sent the `0x01` of this session and has no answer yet | ADR 0006 |
| `0x03`, `0x04`, `0x05` | the session is live | ADR 0006 |
| `0x06` | the session is live, this side is R in it, no restart is pending, and `dtlsFingerprintSet` of its SDP equals `dtls_I` (a different set ends the session) | ADR 0006, "ICE restart", "DTLS fingerprints" |
| `0x07` | the session is live, this side sent a `0x06` without an answer, and its SDP gives `dtls_R` (a different set ends the session) | ADR 0006 |
| `0x08` | the session is live and this side is I in it | ADR 0006 |
| `0x09` | no further condition | ADR 0006 |
| `0x0A` | the rules of [Presence](#presence) | ADR 0006, "Presence confirmation", step 3 |
| `0x10` to `0x1F` | the general rules above; then the client passes `type`, `sessionId`, `sentAt` and `payload` to P5's listener | ADR 0006, type table (defined by P5) |

A session is live for a side from the `0x01` that it sends or accepts until a hang-up, a close, a failure, or 30 s without an answer to its `0x01` (ADR 0006).

Origin: ADR 0006, "Signalling blobs"; the P1 spec, "Non-goals", which leaves these rules to P4. The check order and the 15 minutes of the `seq` table are this spec.
Rationale: every check that costs no storage comes first; `acceptOffer` stores the session ID only for an offer that it accepts (rule K5), so a dropped `0x01` changes no stored state.
Limits: the `seq` table lives in memory, so after a reload a replayed app message of types `0x10` to `0x1F` with a `sentAt` within 300 s passes again; P5 must tolerate a repeated challenge. A replayed `0x01` stays dropped, because the seen-set is stored.

## Peer session

### Setup

```mermaid
sequenceDiagram
  participant P5I as P5 (I)
  participant I as P4 (I)
  participant S as Worker (relay)
  participant R as P4 (R)
  participant P5R as P5 (R)
  P5R->>R: expectOffer(contact, sessionId, acceptedAt)
  P5I->>I: connect(contact, sessionId)
  Note over I: relay-only: turn request first
  I->>I: new RTCPeerConnection, DataChannel id 0, createOffer
  I->>S: relay 0x01 (SDP offer)
  S->>R: relay 0x01
  Note over R: acceptance rules, acceptOffer; relay-only: turn request first
  R->>R: new RTCPeerConnection, setRemoteDescription, createAnswer
  R->>S: relay 0x02 (SDP answer), then 0x03 candidates, 0x04
  S->>I: relay 0x02, 0x03, 0x04
  Note over I: start the 8 s timer of the direct attempt
  I->>R: 0x03 candidates, 0x04 (through the Worker)
  Note over I,R: DataChannel opens
  I->>R: HELLO_I
  R->>I: HELLO_R, not before 300 ms after HELLO_I arrived
  I->>R: FINISH_I, not before 300 ms after HELLO_R arrived
  Note over I,R: records in both directions
```

- **Peer connection.** Each side creates one `RTCPeerConnection` per session with `bundlePolicy: 'max-bundle'` and one DataChannel with `negotiated: true`, `id: 0`, `ordered: true` and no `maxRetransmits` or `maxPacketLifeTime` (ADR 0006, "Session handshake": reliable and ordered). The `iceServers` follow [Path](#path-direct-first-relay-fallback-relay-only).
- **SDP.** I sends the SDP text of `createOffer` in the `0x01` and passes the same text to `setLocalDescription`; R does the same with `createAnswer` and the `0x02`. Each side passes the received text unchanged to `setRemoteDescription`, so the browser checks the peer's DTLS certificate against the same `a=fingerprint` lines that the handshake binds (ADR 0006, "DTLS fingerprints").
- **Candidates.** Each side sends each local candidate as a `0x03` with the payload `JSON.stringify(candidate.toJSON())` and sends a `0x04` when gathering ends. The receiver parses the payload as a JSON object with a string `candidate` of at most 1,024 characters and passes it to `addIceCandidate`; any other payload drops the blob. The receiver passes at most 32 remote candidates of one generation to the browser *(proposal)*. The `a=candidate` lines of the SDP text of that generation count toward the 32; a `0x03` beyond them is dropped, and an SDP text with more than 32 such lines fails the session. A candidate whose address is implausible for a peer is dropped, and an SDP text with such a line fails the session: a loopback, unspecified, link-local, multicast or broadcast address, or a host name that is not an mDNS name of the form `<name>.local`. Private addresses (RFC 1918, unique-local IPv6) stay, because two players on one network may need them.
- **Hang-up.** When the local player or P5 cancels a session before the handshake has finished, the side sends one `0x05` and closes its peer connection. A failure sends no `0x05` and nothing else (ADR 0006, "Errors", item 3).
- **Responder clock.** In the direct-first mode, if R's DataChannel has not opened 30,000 ms after R sent its `0x02`, then R ends the session with the cause `timeout`. A restart that R asks for with a `0x08` gets its own 30,000 ms ([Interruptions](#interruptions-and-ice-restarts)).

### Path: direct first, relay fallback, relay only

The relay mode of `hello` decides which relay a session uses: TURN in mode `turn`, the WebSocket relay in modes `ws` and `both`. In mode `both`, a session whose `room.open` gets `room_unavailable` uses TURN instead, as in mode `turn`. In the committed mode `ws` the order is therefore: the direct path first, then the WebSocket relay; TURN takes no part (owner decision R1 of 2026-12-10). Each side picks its row from its own setting, because it learns the peer's setting only from the peer's `0x01` or `0x02`. A side that hides its IP address for this session takes a row "Relay only", every other side the row "Direct first". Bullet "Only one side hides" below says when a side changes its row.

| Mode of the side | Relay mode | `iceServers` at creation | `iceTransportPolicy` | Relay | Fallback |
|---|---|---|---|---|---|
| Direct first (this side does not hide its IP address for this session) | any | the `stun` list of `hello`, no TURN | `all` | I asks for it only for the fallback; R never asks | If I's path has not reached `connected` 8,000 ms after I accepted the `0x02`, or its ICE state becomes `failed` earlier, I starts the fallback. In mode `turn`, I sends one `turn {token}`, adds the returned `iceServers` with `setConfiguration`, calls `restartIce()` and sends the new offer as a `0x06`. In modes `ws` and `both`, I sends one `room.open {token}` and moves the session to the room ([WebSocket relay](#websocket-relay)) |
| Relay only (this side hides its IP address) | `turn` | the `iceServers` of `turn` | `relay` | this side asks for TURN credentials before it sends its `0x01` (I) or `0x02` (R) | none: a restart keeps the policy, and no peer connection of this session uses the policy `all` |
| Relay only (this side hides its IP address, or it follows a peer that does) | `ws` or `both` | no peer connection | — | this side sends `room.open` before it sends its `0x01` (I) or `0x02` (R) | none: this side never creates a peer connection, or closes the one it had before it followed |

- **Only one side hides.** In relay mode `turn`, and in mode `both` after a hiding side got `room_unavailable`, both sides keep their rows: the hiding side sends SDP text and only relay candidates, and I's fallback works as the row "Direct first" says. In relay modes `ws` and `both`, a hiding side sends the transport descriptor instead of SDP text ([WebSocket relay](#websocket-relay), bullet "Descriptor instead of SDP"), and the side that does not hide follows it into the room:
  - *R hides, I does not.* I sends an SDP `0x01` and starts its direct attempt. R accepts it, creates no peer connection, sends `room.open`, answers with the descriptor in its `0x02` and drops I's `0x03` and `0x04`. When I accepts a `0x02` that carries the descriptor, I starts no 8 s timer, closes its peer connection, sends `room.open` and takes the row "Relay only" with the WebSocket relay.
  - *I hides, R does not.* R accepts a `0x01` that carries the descriptor, creates no peer connection, sends `room.open`, answers with the descriptor in its `0x02` and takes the row "Relay only" with the WebSocket relay.

  A side that follows its peer fails its session with the cause `no-path`, not `relay-unavailable`, because its own player does not hide the IP address. The events are those of bullet "Relay unavailable": its `room.open` fails, or the handshake has not finished 15,000 ms after its room was ready. `relayLine` names the line as in that bullet; in mode `both`, `room_unavailable` gives line E, because the hiding peer has no peer connection for TURN. In relay mode `turn`, a `0x01` or `0x02` that carries the descriptor fails the session with the cause `failed`.
- In relay-only mode with TURN, the side sends no `0x03` whose candidate type is not `relay`, also if the browser reports one. With the WebSocket relay it sends no `0x03` at all.
- **Relay unavailable.** In relay-only mode, two events fail the session with the cause `relay-unavailable`. First, the `turn` or `room.open` request fails. Second, with TURN, the relayed path is not `connected` 15,000 ms after the credentials arrived; with the WebSocket relay, the handshake has not finished 15,000 ms after the room was ready. The state names the line of W-RELAY-BUSY that matches: A `turn_unavailable`, B `rate_limited` or `turn_busy`, C `no_peer`, D any other error or the failed relayed connection, E `room_unavailable` in mode `ws` (ADR 0007, row S10). The client then starts nothing else. When the player chooses "Play directly this time" (ADR 0007, "W-RELAY-BUSY"), P5 starts a new session in the direct-first mode: on I's side with `connect(contact, sessionId, { directOnce: true })`, on R's side with `expectOffer(contact, sessionId, acceptedAt, { directOnce: true })`. The option applies to that one session and leaves the stored settings unchanged.
- **Fallback failed.** In the direct-first mode, two events fail the session with the cause `no-path`. First, the `turn` or `room.open` request of the fallback fails. The session then fails at once, and the direct attempt stops. `relayLine` names the line of the error code, A to E as in relay-only mode. Second, the relayed path is not `connected`, or the handshake over the room has not finished, 15,000 ms after the credentials or the room arrived; `relayLine` is then D. W-RELAY-BUSY is the text of relay-only mode (ADR 0007, row S10). In the direct-first mode, `relayLine` is a detail that P6 may use.
- **Which side relays.** In the fallback only I asks for the relay, so one relay pass serves the session. A session in which R hides its IP address uses R's relay; with TURN, I adds its own credentials only for its fallback.

Origin: ADR 0006, "ICE restart" (the plan's fallback "after a timeout (about 8 s) or a failure"), "Relay-only mode"; ADR 0007, "Design rules", rule 7, "Controls", rows S9 and S10, and W-RELAY-BUSY; ADR 0007, "Terms", "Relay fallback", which left to P4 which side asks; since 2026-12-08 it names the initiator, as this section decides (decided by delegation 2026-12-08, revisit after the first tests). That only I asks, the rows per side, the following of a hiding peer, the candidate filter and the 15 s of the fallback are this spec; the 15 s of relay-only mode are ADR 0007's. The WebSocket relay and the relay mode: owner decision D12 of 2026-12-09; the use of TURN after `room_unavailable` in mode `both` is this spec. The WebSocket relay as the normal relay: owner decision R1 of 2026-12-10.
Rationale: every relay pass costs one credential of the daily budget of 200, or one room open (P3 spec, "TURN credentials" and "Relay mode and the WebSocket relay"), so one side asking keeps a fallback at one pass. The candidate filter keeps a hidden address out of the blob even if a browser reported a host candidate despite the policy. Relay only over the WebSocket relay creates no peer connection, so the browser gathers no candidate and contacts no STUN or TURN server, and the peer learns no address of the player. A side that does not hide follows a hiding peer into the room, because the hiding side has no peer connection to meet it on. Without that rule, "Hide my IP address" would break every game with a player who does not hide.
Limits: if R's network lets no UDP out except to the relay, a fallback that only I relays over TURN can fail; the manual test M1 checks it. The WebSocket relay needs no UDP. Two players behind one address get `no_peer` from `turn` and `room.open` (P3 spec, "TURN credentials", Limits); they usually reach each other directly.

### WebSocket relay

In relay modes `ws` and `both`, a session can run over the room of its contact's token instead of a DataChannel.

- **Room.** The side sends `room.open {id, token}` with `token(d)` of the contact (P3 spec, rule C7). The reply `room {token, ms, bytes}` makes the room ready for this side. Both sides open the same room: the second `room.open` gets the room of the first. The side keeps `ms` and `bytes` as the room's remaining time and bytes, counted from the arrival of the reply.
- **Descriptor instead of SDP.** A side on the row "Relay only" with the WebSocket relay sends a transport descriptor instead of SDP text in its `0x01` or `0x02`: the line `marble-lantern-ws-relay/1` and one line `a=fingerprint:sha-256 ` followed by the SHA-256 digest of the ASCII text `marble-lantern/online/v1/ws-relay`, written as 32 bytes in upper-case hex, separated by colons. A side recognises the descriptor by its first line. `dtls_I` is `dtlsFingerprintSet` of the text that the `0x01` carries, and `dtls_R` that of the `0x02` (ADR 0006, "DTLS fingerprints"). So both come from the descriptor when I hides, as ADR 0006, "WebSocket relay", defines; both come from the SDP texts in the fallback; and when only R hides, `dtls_I` comes from I's SDP text and `dtls_R` from the descriptor.
- **Switch in the fallback.** I sends `room.open`, closes its peer connection and starts the handshake over the room. R accepts an `app` frame on the contact's token only for its live session with this contact that has not opened a DataChannel. When the first such frame arrives, R closes its peer connection, sends `room.open` and runs the handshake as R over the room. An `app` frame on a token without such a session is dropped.
- **Handshake and records.** Each handshake message and each record travels as the blob of one `app` frame: HELLO_I, HELLO_R, FINISH_I and then the records of [Records and the message channel for P5](#records-and-the-message-channel-for-p5), in send order. The time at which the side's room is ready takes the place of the DataChannel's `open` event: `params.openedAt` and the 15,000 ms of the handshake count from it. I starts the handshake when its room is ready and it has accepted the `0x02`; R creates its handshake when its room is ready. Received `app` frames go to the handshake or the record channel in arrival order.
- **Backpressure.** While the signalling WebSocket's `bufferedAmount` exceeds 1,048,576 bytes, `send` waits, as for a DataChannel. `app` frames take tokens of the pacing bucket like every billed frame and wait in the first queue of [Pacing](#pacing).
- **Budget.** The side counts the decoded bytes of every `app` frame that it sends or receives in the room. Before it sends one that would exceed the remaining bytes, and when the room's remaining time has run out, it ends the session with the cause `relay-limit` and does not send the frame, so that the service does not close the connection with 4005 (P3 spec, "Relay mode and the WebSocket relay"). If the service closes with 4005 anyway, the session ends with the same cause.
- **End.** The session ends with the reason `lost` when the signalling connection closes, because the service stores and forwards nothing and a lost record fails the next one. A new session after that needs a new room open only if the room has expired; otherwise the next `room.open` names the same room.
- **No ICE.** A session on the path `ws` sends no `0x03`, `0x04`, `0x06`, `0x07` or `0x08`, and drops such blobs of the peer.

Origin: owner decision D12 of 2026-12-09 ("the app messages (the same end-to-end encrypted session records) travel as sealed blobs over the signalling connection between the two holders of a token"). The descriptor, the switch, the budget check on the client side and the end on a closed connection are this spec.
Rationale: the same handshake and the same records as on the DataChannel keep the end-to-end encryption of ADR 0006 unchanged; the descriptor lets `dtlsFingerprintSet` and the transcript `T0` stay as they are and binds the transport into the transcript, so that a side on the DataChannel and a side on the room cannot finish one handshake. Counting on the client side keeps an honest session from losing its whole connection at the budget.
Limits: the room adds the way through the Durable Object to every message: one Cloudflare location for both players, which can lie far from both; this latency was not measured. All sessions and the presence of the installation share one TCP connection, so a lost packet delays them all (head-of-line blocking). A blob holds at most 16,384 bytes, the same bound as a DataChannel message (ADR 0006), and the pacing bucket allows 10 + t billed frames in t seconds. A restart of the Durable Object ends every session on the path `ws`.

### Monitor of the relayed path

- **TURN.** While the selected candidate pair of a session has a local or remote candidate of the type `relay`, the side reads `getStats()` every 10,000 ms *(proposal)* and adds `bytesSent` and `bytesReceived` of that pair. If the bytes of the last 60,000 ms exceed 1,500,000 *(proposal)*, an average of 25,000 bytes a second, the side ends the session with the cause `traffic`: it destroys the channel, closes the peer connection and sends nothing more, as for a failure.
- **WebSocket relay.** The service counts the bytes of each room and closes at its budget; the side counts too, as [WebSocket relay](#websocket-relay), bullet "Budget", says.

Origin: owner decision D11 of 2026-12-09 ("connections with noticeable network traffic beyond what a game needs … are ended"); the computed task of 2026-12-09 names `getStats` for TURN and the service's count for the WebSocket relay. The numbers are this spec.
Rationale: 25,000 bytes a second is five times the 5,000 bytes a second that ADR 0005 assumes for both directions of a relayed game, protocol overhead included (ADR 0005, "TURN traffic and its cost", assumption 1), so a game stays far below it. A contact that pushes volume through the player's relay allocation on the owner's TURN account ends its own session (abuse argument, question 6).
Limits: the monitor bounds only what an honest client relays; an abuser with its own credentials does not run it. Within one interval of 10 s a session can move more than the bound before the next reading.

### TURN credentials

- The client sends `turn {id, token}` with `token(d)` of the session's contact. The reply holds `iceServers` and `ttl: 600`. The client never caches credentials across sessions.
- **Rule for ICE servers.** The client accepts the `stun` list of `hello` and the `iceServers` of a `turn` reply only if every URL has the scheme `stun:`, `turn:` or `turns:` and a host of the list fixed at build time, `stun.cloudflare.com` and `turn.cloudflare.com`. A loopback, private, link-local, unique-local or unspecified host, a host name of the forms `localhost`, `*.local` and `*.internal`, and every other host fail the rule. A list holds at most 4 `RTCIceServer` entries and 16 URLs in total *(proposal for the counts)*. A `hello` that breaks the rule closes the socket with cause `protocol`; a `turn` reply that breaks it counts as a failed `turn` with line D.
- **Renewal.** While the selected candidate pair of a session uses a relay candidate of this side, the client requests new credentials 540 s *(proposal)* after the current ones arrived, adds them with `setConfiguration` and triggers an ICE restart: I sends a `0x06`, R sends a `0x08`. If the request fails, the session goes on until its path fails.
- **Reuse.** An ICE restart reuses the session's credentials while they are younger than 600,000 ms, their lifetime, and while the client has seen no sign that the service revoked them since they arrived. Such a sign is a `presence` `off` for the session's token, or a close of the client's own signalling connection, because then the token lost a holder and the service revokes (P3 spec, "TURN credentials"). Otherwise the restart sends one `turn` first. A renewal in flight counts as current credentials.

Origin: P3 spec, "TURN credentials" ("The client asks again before it expires (client side, phase P4)"); ADR 0005, "TURN traffic and its cost", assumption 5 (4 credentials for a 30-minute game). The 540 s and the restart are this spec. The rule for ICE servers and the reuse within 600 s: delegated decisions of 2026-12-09, revisit after the first tests (abuse argument, finding B-NF-1 and question 4; findings R3-1 and A-NF-2 for the reuse). The sign of a revoke: owner decision D9 of 2026-12-09.
Rationale: a TURN allocation is refreshed with its credentials, so credentials that expire end the relayed path. The fixed hosts keep a compromised or malicious service from routing a client's relayed traffic to a host of its choice, the case that finding B-NF-1 describes; they are fixed at build time like the `connect-src` of the Content Security Policy. A restart that reuses credentials draws no credential of the daily budget and the window, so a peer cannot make restarts cost credentials.
Limits: whether a browser uses new credentials of `setConfiguration` without an ICE restart, and whether a Cloudflare allocation outlives its credentials, was not checked; the manual test M3 shows whether a relayed game outlasts 20 minutes. A switch of the TURN backend, for example to coturn at IONOS (ADR 0005, option 3), now needs a new build of the client with the new host. The scheme `stuns:`, which the `hello` check of commit `fed2a73` accepts, is no longer allowed. A restart with credentials that the service revoked and whose sign the client missed fails its relayed path; the restart bound of [Interruptions](#interruptions-and-ice-restarts) then ends the session.

### Handshake

- I starts `InitiatorHandshake.start(params)` when its DataChannel opens, or on the path `ws` when its room is ready ([WebSocket relay](#websocket-relay)), and sends HELLO_I. R creates `ResponderHandshake.create(params)` at the same event on its side. `params.openedAt` is the time of the DataChannel's `open` event or of the room's readiness; `dtlsI` and `dtlsR` come from `dtlsFingerprintSet` of the `0x01` and `0x02` texts; `peerBundle` and `pairSecret` come from the stored contact.
- Each side passes the arrival time of each handshake message as `now` and waits until `sendNotBefore` before it sends the reply (P1 spec, "Session handshake"; ADR 0006, "Minimum reply delay").
- If the handshake has not finished 15,000 ms after the DataChannel opened, the session fails (ADR 0006, `HANDSHAKE_TIMEOUT_MS`).
- Before the handshake has finished, a DataChannel message that is not the next handshake message, or one above 16,384 bytes, fails the session.
- I may send records right after FINISH_I; R sends records only after `onFinishI` succeeded (ADR 0006, "Checks").

### Records and the message channel for P5

- `PeerSession.send(body)` seals one record with `innerType 0x01` and sends it as one DataChannel message, or on the path `ws` as one `app` frame. Bodies of 0 to 16,365 bytes are allowed; a larger body is a `RangeError` (ADR 0006, "Records, limits and close"). Calls send in call order.
- Each received record is opened in arrival order; an app body goes to `onMessage` listeners, the empty body included.
- **Backpressure.** While the DataChannel's `bufferedAmount` exceeds 1,048,576 bytes *(proposal)*, `send` waits for the `bufferedamountlow` event at a threshold of 262,144 bytes.
- **Record limit.** When `dataRecordsLeft` reaches 0, the side sends `sealClose(1)` and the session ends with the reason `record-limit`.
- **Lifetime.** 86,400,000 ms after the DataChannel opened, the side sends `sealClose(2)` and the session ends with the reason `lifetime`. When both apply, the record limit goes first (P1 spec, "Record channel").
- **Close.** `close('normal')` sends `sealClose(0)`, `close('player-left')` sends `sealClose(3)`. After sending a close record, the side sends nothing more and closes the peer connection within 1,000 ms; on the path `ws` it has no peer connection to close. After receiving one, it destroys the channel and closes the peer connection; the reason goes to `onState`.
- **Lost.** A DataChannel or peer connection that closes without a close record ends the session with the reason `lost`, never `player-left` (ADR 0006, "Close").
- **New session.** After any end, a new session needs a new `sessionId`, a new peer connection and a new handshake; P4 never reuses a key, nonce or counter. P5 starts it with `connect`, and R accepts it through `expectOffer` or `allowReconnect` (ADR 0006, "Reconnect").
- **Failures.** Any failure of the handshake or a record destroys the handshake or channel, closes the DataChannel and the peer connection, sends nothing more, and ends the session with the cause `failed` (ADR 0006, "Errors").

### Interruptions and ICE restarts

- If a session's ICE connection state stays `disconnected` for 5,000 ms *(proposal)* or becomes `failed`, I starts an ICE restart (a `0x06`, with TURN credentials if the session already uses or needs the relay; [TURN credentials](#turn-credentials), bullet "Reuse"), and R sends a `0x08`. A session on the path `ws` has no ICE and no restarts. The session state is `interrupted` meanwhile.
- An unanswered `0x06` ends the session after 30,000 ms (ADR 0006). After 3 restarts in a row that do not reach `connected` *(proposal)*, the session ends with the reason `lost`. R accepts at most 3 restart offers (`0x06`) of a session without its ICE state reaching `connected` between them; a fourth ends the session with the reason `lost`, or fails it with `timeout` before the session opened.
- A restart keeps the peer connection, the DTLS association, the DataChannel, the handshake keys and the record counters (ADR 0006, "ICE restart"). Restarts do not count toward the 50 offers a day.
- **Sending during a restart.** While the session is `interrupted`, `PeerSession.send` seals and sends as in `open`: the DataChannel stays open, and the browser holds the message until the new path carries it. P5 therefore lets the player move during a restart (owner decision R7 of 2026-12-10). If the restart fails and the session ends with `lost`, the message is lost with the session, and the next session of P5 repairs the game with its `sync`.
- The browser's ICE consent checks (RFC 7675) are the keep-alive of the peer path. P4 sends no keep-alive record, because a record of `innerType 0x01` belongs to P5's format.

Origin: ADR 0006, "ICE restart", "Records, limits and close", "Errors"; RFC 7675 (consent freshness of ICE, general knowledge, not re-read for this spec). The 5 s, the 3 restarts and the backpressure numbers are this spec. The 3 restart offers that R accepts, the 32 remote candidates per generation with the implausible addresses, and R's 30,000 ms: delegated decisions of 2026-12-09, revisit after the first tests (abuse argument, finding A-NF-1 and questions 3 and 22; findings R2-3 and R3-2).
Rationale: a phone that changes from Wi-Fi to mobile data loses its path; a restart finds a new one without a new handshake. A bound on restarts ends a session that cannot recover, so P5 can start a new one.
Limits: a side whose path broke while its peer's state still reads `connected` waits until the peer's browser declares `disconnected`; how long a browser takes was not measured.

### Sessions at a time

At most one session per contact is live or open, and at most 3 sessions in total *(proposal)*. Both counts include the offers whose `acceptOffer` has not returned yet: an offer that waits for the store holds a place until it returns. A `connect` beyond that rejects with `RangeError`; a `0x01` beyond it is dropped before `acceptOffer` runs, so it changes no stored state. In glare, the yielding side does not count its own attempt, because an accepted `0x01` of the peer replaces it ([Signalling acceptance](#signalling-acceptance)).

Origin: the 3 sessions: this spec of 2026-12-08. That `connect()` counts the pending offers: delegated decision of 2026-12-09, revisit after the first tests; it fixes finding OT-1 of the abuse argument, whose red test is in `web/src/online/transport/proof-obligations.test.ts`.
Rationale: the acceptance rules already let a pending offer hold a place (fix of finding B-NF-4); without the same count, a `connect()` during that wait made a fourth live session.
Limits: a pending offer that the store then refuses gives its place back only when `acceptOffer` returns.

## States and causes for P6

```ts
export type ConnectionState =
  | { kind: 'not-configured' }                 // no signal URL in this build
  | { kind: 'off' }                            // no current consent, or shutdown()
  | { kind: 'idle' }                           // consent, but no need holds, or Dormant after close 4001
  | { kind: 'follower' }                       // another tab is the leader; its state is mirrored
  | { kind: 'connecting'; attempt: number }
  | { kind: 'delayed'; attempt: number; readyAt: number } // connect delay of hello (D10); P6 shows readyAt - now
  | { kind: 'online' }
  | { kind: 'waiting'; cause: 'network' | 'protocol' | 'rate-limited'; retryAt: number }
  | { kind: 'replaced' }                       // close 4000
  | { kind: 'unreachable' }                    // 10 attempts without hello
  | { kind: 'ended'; cause: 'delay' | 'traffic' | 'idle' | 'relay-limit' }; // close 4002, 4003, 4004, 4005 (D11)
export type PresenceState = 'offline' | 'probing' | 'online' | 'unavailable' | 'hidden';
export type SessionState =
  | { kind: 'signalling' }                     // 0x01 or 0x02 sent, no DataChannel or room yet
  | { kind: 'connecting'; path: 'direct' | 'relay' | 'ws' }
  | { kind: 'handshake' }
  | { kind: 'open'; path: 'direct' | 'relay' | 'ws' }
  | { kind: 'interrupted' }
  | { kind: 'closed'; reason: 'normal' | 'player-left' | 'record-limit' | 'lifetime' | 'lost' | 'glare' }
  | { kind: 'failed'; cause: 'no-path' | 'relay-unavailable' | 'failed' | 'timeout' | 'peer-offline' | 'hidden' | 'traffic' | 'relay-limit';
      relayLine?: 'A' | 'B' | 'C' | 'D' | 'E' };
export interface OnlineState {
  connection: ConnectionState;
  contacts: Record<string, PresenceState>;     // by contact id
  sessions: { contactId: string; role: 'initiator' | 'responder'; state: SessionState }[];
}
```

The path of an `open` session is `ws` when it runs over the WebSocket relay. Otherwise it is `relay` when the local or the remote candidate of the selected pair (`RTCPeerConnection.getStats()`, type `candidate-pair`, `state: 'succeeded'`, `nominated`) has the type `relay`. P6 uses `relay` and `ws` for the relay indicator and W-RELAY (ADR 0007, row S9). P6 shows `delayed` as the waiting step with the remaining time (ADR 0007, row S17), and `ended` with its cause and the "Reconnect" button (row S18). A state never carries a token, a connection ID, a mailbox ID, a capability, SDP text, a candidate, an IP address or key bytes.

Origin: ADR 0006, "Errors" (one generic message for every session failure); ADR 0007, rows S9, S10, S17 and S18 and W-RELAY-BUSY; owner decisions D10 and D11 of 2026-12-09 for `delayed` and `ended`. The state names are this spec.
Rationale: P6 can map each state to one text, and no state carries data that a screen or a screenshot must not show.
Limits: `failed` deliberately hides which check failed (ADR 0006, "Errors").

## Timeouts and bounds

| Item | Value | Source |
|---|---|---|
| `hello` after the socket opens | 10 s | this spec *(proposal)* |
| Reply to a request | 15 s, then close and reconnect | this spec *(proposal)* |
| Backoff | 1, 2, 4, 8, 16, 32, then 60 s, × 0.8 to 1.2; `unreachable` after 10 attempts | this spec *(proposal)* |
| First delay after 1003, 1008, 1009 | at least 60 s | this spec |
| Ping interval, pong timeout | 25 s, 10 s | this spec *(proposal)* |
| Close of a connection without need and token | 30 s after the last need ended | this spec *(proposal)*; P3 idle timeout 60 s |
| Pacing | bucket of 10, refill 1 per s | P3 rule C2 *(proposal there)* |
| Forwarded call of a follower tab | 20 s | this spec |
| Port call (`StorePort`, `MailboxPort`) | 30 s | rule K6 |
| `subscribe` frames for one change after `token_full` | at most 16 | this spec |
| Presence probe | 30,000 ms | ADR 0006 |
| Challenge window for a `0x01` | 60,000 ms | ADR 0006 |
| Spacing of accepted `0x01` per contact | 2,000 ms | ADR 0006 |
| Offers per contact and UTC day | 50 | ADR 0006 |
| Seen-set | 15 minutes | ADR 0006 |
| `seq` table in memory | 15 minutes after a session's last blob | this spec |
| Unanswered `0x01`, unanswered `0x06` | 30,000 ms | ADR 0006 |
| Direct attempt before the fallback | 8,000 ms after I accepted the `0x02` | ADR 0006 |
| Relayed path after the credentials arrived | 15,000 ms | ADR 0007, row S10 (relay only); this spec (fallback) |
| Handshake | 15,000 ms after the DataChannel opened | ADR 0006 |
| Minimum reply delay | `REPLY_DELAY_MS` (300 ms) | ADR 0006; P1 spec |
| `disconnected` before a restart | 5,000 ms | this spec *(proposal)* |
| Restarts in a row without `connected` | 3 | this spec *(proposal)* |
| TURN renewal | 540 s after the credentials arrived | this spec *(proposal)* |
| Close after a sent close record | at most 1,000 ms | ADR 0006 |
| Session lifetime | 86,400,000 ms | ADR 0006 |
| Records per direction | 2^24, the last one a close | ADR 0006 |
| DataChannel message | at most 16,384 bytes | ADR 0006 |
| `bufferedAmount` | wait above 1,048,576 bytes until 262,144 | this spec *(proposal)* |
| Client frame | at most 32,768 UTF-8 bytes | P3 spec |
| Server frame | at most 131,072 UTF-16 code units | this spec |
| Candidate payload | at most 1,024 characters of `candidate` | this spec |
| Sessions | 1 per contact, 3 in total, pending offers included | this spec *(proposal)*; the pending offers: delegated decision of 2026-12-09 |
| Queue of the pacing bucket | 1 ping and 1 pong per contact; mailbox requests at most 1 in flight plus 1 per pending pairing operation | this spec |
| Connect delay | `wait` of `hello`, accepted from 3,000 to 60,000 ms | P3 spec, "Connect delay"; owner decision D10 |
| ICE server list (`hello`, `turn` reply) | hosts `stun.cloudflare.com` and `turn.cloudflare.com`; schemes `stun:`, `turn:`, `turns:`; at most 4 entries and 16 URLs | delegated decision of 2026-12-09; the counts *(proposal)* |
| Remote candidates per generation | 32, `a=candidate` lines included | delegated decision of 2026-12-09 *(proposal)* |
| Restart offers that R accepts without `connected` | 3 | delegated decision of 2026-12-09 |
| R's DataChannel after its `0x02`, direct first | 30,000 ms | delegated decision of 2026-12-09 |
| Reuse of credentials in a restart | while younger than 600,000 ms and no sign of a revoke | delegated decision of 2026-12-09; owner decision D9 |
| Monitor of a TURN path | reading every 10,000 ms; at most 1,500,000 bytes in 60,000 ms | owner decision D11; the numbers: this spec *(proposal)* |
| Handshake over the WebSocket relay | 15,000 ms after the room was ready | ADR 0006 (`HANDSHAKE_TIMEOUT_MS`); this spec |
| Room of the WebSocket relay | the `ms` and `bytes` of the `room` reply; on the service 7,200,000 ms and 4,000,000 bytes, 16,000,000 bytes a day per pair | P3 spec, "Relay mode and the WebSocket relay" *(proposal there)* |

## Logging

No file under `web/src/online/` calls `console`, and no code of P4 sends a log, a metric or an error report anywhere. Errors reach callers as states and as error objects with constant messages. No state, error message or BroadcastChannel message contains any of these:

- a token, a connection ID, a mailbox ID, a capability or a verifier;
- an invite string, SDP text, a candidate or an IP address;
- key bytes.

The one exception is a forwarded `MailboxPort` call and its reply on the BroadcastChannel (rule K7). The call carries its arguments: the mailbox ID, the slot, the blob bytes, and the verifier or capability of `write` or the capability `capA` of `deleteOnce`. The reply of a `read` carries the slot bytes. The leader cannot send the request without these values, and the channel delivers them only to pages of the same origin.

Origin: ADR 0007, "What the app never does", item 10 (no analytics or tracking); P3 spec, "Privacy constraints" (no log of an IP address); ADR 0006, "Errors" (no reason to the peer); the task of wave 2 ("nothing with secrets or addresses"). The scope "no `console` at all" is this spec.
Rationale: a log in the browser ends up in screenshots, bug reports and remote debugging sessions. SDP and candidates carry IP addresses (ADR 0006, residual risk 2).
Limits: the browser's own `about:webrtc` and `chrome://webrtc-internals` pages show candidates and SDP; P4 cannot hide them.

## Failure modes

| Event | Behaviour |
|---|---|
| The network drops | the socket closes; `waiting`, backoff; sessions go `interrupted` and restart or end as [Interruptions](#interruptions-and-ice-restarts) says |
| The Durable Object restarts | every socket closes; reconnect with the backoff and jitter, claim, resubscribe (P3 spec, "Failure modes") |
| A second device or a copied profile claims the same connection ID | close 4000, `replaced`, no reconnect loop (P3 rule C3) |
| The tab goes to the background on a phone and the socket dies | while the tab is activated: on `visibilitychange` to visible, a wait shortens to 1 s; a socket without pong is closed after 10 s. If the browser discarded the tab, the tab reloads and starts offline |
| The origin is not in `ALLOWED_ORIGINS`, or the Worker is down | closes before `hello`; `unreachable` after 10 attempts |
| The server sends malformed or unknown frames | malformed: close, `waiting` with `protocol`; unknown `t`: ignored |
| A contact's token is held by 4 other connections | `token_full`; the contact shows `unavailable`, the others stay subscribed |
| The daily TURN budget is used up | `turn_unavailable`; a relay-only session fails with `relay-unavailable`, line A; a direct-first session that needs the fallback fails with `no-path`, line A; a direct-first session whose direct path connects asks for no credentials and goes on |
| The credential window of the service is full (10 credentials in 600 s) | `turn_busy`; as above, with line B |
| The service is busy and announces a long connect delay | the state `delayed` shows the remaining time, up to 60 s; nothing billed goes out before it ends |
| The service ends the connection after 30 minutes without a billed frame (4004) | `ended` with cause `idle`; a live direct game goes on browser to browser, and the client connects again on its own only when that session must send a signalling blob; otherwise the user taps "Reconnect" |
| The service ends the connection for traffic (4003) or for an early frame (4002) | `ended` with its cause; no reconnect on its own; every session on the path `ws` ends with `lost` |
| A room of the WebSocket relay reaches its expiry or budget | the session ends with `relay-limit` before the service closes; if the service closes with 4005 first, the connection is `ended` with cause `relay-limit` |
| The service revokes the credentials of a session (its token lost a holder) | the next restart or renewal fetches new credentials ([TURN credentials](#turn-credentials), bullet "Reuse"); whether a running relayed path stops at once is check P7-5 of the P3 spec |
| The user turns the online mode off in any tab | the store change reaches every tab; each instance calls `shutdown()` |
| The leader tab closes during a game | the game's session ends with the reason `lost`; no tab reconnects by itself; each follower tab ends in `offline-default` with `leaderGone: true`; after the user's click in one of them, that tab becomes the leader and P5 starts a new session |
| The user leaves the online mode in the leader tab | the leader shuts down; its follower tabs end as after a closed leader tab |
| The page reloads, or the user opens a new tab | that tab starts in `offline-default`, constructs nothing and connects only after the user's click; an open game in a reloaded tab ends with `lost` on the peer's side |
| The device clock is wrong by more than 300 s | every blob of the peer fails the skew check; the contact never comes online; the states show `offline` |

## Budgets

| Budget | Value | How it is checked | Source |
|---|---|---|---|
| Code of P2 and P4 together in the lazy online chunks, without the crypto module and `@noble` | at most 30 KB gzip *(proposal)* | the measurement build of criterion 4; the size goes into the build report | this spec |
| Crypto chunk | at most 150 KB gzip | P1 criterion 46 | P1 spec, "Budgets" |
| Eager chunks | no source under `src/online/transport/`, `src/online/contacts/`, `src/online/crypto/` or `@noble/` | criterion 4 | review plan, "Key code changes" |
| Billed frames of one side from `connect` or the accepted `0x01` until the DataChannel opens, direct path | at most 10 | counted in criterion 38 and reported; not a gate | P3 rule C2, Limits ("P4 measures whether the setup of a game fits into the burst of 10") |
| Time from `need('lobby')` to `online` against the local service | measured and reported, not a gate | criterion 35 | this spec |
| Handshake CPU | as the P1 spec measures; P4 adds no cryptography | — | P1 spec |

Origin: as in the column "Source". Rationale: the sizes protect the start time of the offline app, which never loads the online code. Limits: 30 KB is a ceiling chosen before any measurement; if the build exceeds it, the builder records the number in the build report and the owner decides.

## Testing strategy

| Level | What | Where | Runs |
|---|---|---|---|
| Unit | every rule of this spec, with fakes: a fake signalling server written from the P3 spec's tables (frames, error codes, close codes, buckets, the mailbox table), a fake peer connection pair written from the W3C WebRTC states, a fake clock, `fake-indexeddb` for P2's store (P2 spec, "Supply chain"), Node's own `navigator.locks` and `BroadcastChannel` | `web/src/online/transport/*.test.ts` | `npm test` in `web/`, Node 24, no network |
| Integration with the real local service | the signalling client, the `MailboxPort` and P2's runner against `wrangler dev --local` from `signal/` | `web/src/online/transport/*.integration.test.ts` | its own Vitest command; skipped with a clear message when the service cannot start |
| Browser, two contexts | pairing, presence and a direct session between two Playwright browser contexts, against the local service | `web/e2e/online-*.spec.ts`, with a harness page under `web/e2e/harness/` | Playwright: Chromium and Firefox are gates, WebKit informative, as in `web/playwright.config.ts` |
| Manual, real devices | the relay path, which needs real networks: the WebSocket relay of the committed mode `ws`, and TURN before any switch to `turn` or `both` | the owner, on iPhones and a second device | before the online mode goes public |

**The fake server is checked against the real one.** The integration suite runs the same contract cases as the unit suite: one set of cases, two servers. A case that passes on the fake and fails on the local service shows a wrong fake, and the builder corrects the fake from the P3 spec.

**Integration suite.** It runs from `web/` and starts the service itself:

1. If `signal/node_modules/.bin/wrangler` does not exist, the suite is skipped with the message "local signalling service not available: run `devenv shell -- npm ci --ignore-scripts` in signal/".
2. It starts `wrangler dev --local --ip 127.0.0.1 --port <free port> --persist-to <new temporary directory> --var ALLOWED_ORIGINS:http://127.0.0.1:5173 --var RL_PEPPER:<64 random hex digits> --var STUN_URLS:` in `signal/`, without `--var RELAY_MODE`, so the committed mode `ws` applies (ADR 0008); a suite that needs a fixed mode adds `--var RELAY_MODE:<mode>`: `signalling-client.integration.test.ts` (criterion 42) runs in mode `turn`, `relay.integration.test.ts` (criterion 69) in mode `ws`, with `WRANGLER_SEND_METRICS=false` in the environment. `--var` sets the values that the committed `signal/wrangler.jsonc` leaves empty (P3 spec, "Decided", row "Committed defaults"); no file with a secret is written.
3. It waits at most 60 s until `GET /v2/ws` without an upgrade answers `426`. If the process exits or the time runs out, the suite is skipped with the message "local signalling service did not start" and the last 20 lines of its stderr.
4. The clients use Node's built-in `WebSocket` with the option `headers: { Origin: 'http://127.0.0.1:5173' }`. Node 24.21.0 sends that header (measured on 2026-12-08 with a local `node:http` server, which printed `origin header: "http://127.0.0.1:5173"` for that value).
5. `afterAll` stops the process group and deletes the temporary directory.

The local service has no TURN secrets, so `turn` answers `turn_unavailable` (P3 spec, "Failure modes"). Its rate limits are real; the suite keeps each test file below 20 upgrades per 60 s or starts a fresh service.

**Browser suite.** It has a Playwright configuration of its own (for example `web/playwright.online.config.ts`), because the existing `web/playwright.config.ts` serves only the offline build through `vite preview`. That configuration starts the local service as the integration suite does, the Vite development server for the harness, and `vite preview` of a build with `VITE_ML_SIGNAL_URL` for the join page tests of the P2 spec. The harness page `web/e2e/harness/online.html` loads the online modules from the Vite development server; it is no build input and never ships. Each browser context is one installation with its own storage. The test drives both pages through `page.evaluate`, plays both people of the SAS comparison by reading the shown code in one page and typing it in the other, and records constructor calls through `page.addInitScript` wrappers of `WebSocket` and `RTCPeerConnection`. Chromium hides host candidates behind mDNS names (multicast DNS). If two contexts on one machine cannot connect for that reason, the test turns the hiding off: Chromium with the feature `WebRtcHideLocalIpsWithMdns` disabled, Firefox with the preference `media.peerconnection.ice.obfuscate_host_addresses` set to `false`. Both names come from general knowledge and were not checked for this spec; the builder records which one it needed. The `hello` of the local service sends an empty STUN list, so no test contacts a server outside the machine.

**Manual tests on real devices.** The owner runs them on the deployment of P7 before the online mode goes public; the owner tests iPhones on real devices, never in a simulator.

| # | Test | Pass |
|---|---|---|
| M1 | Relay fallback: one device on a network that blocks the direct path (for example a mobile network with a symmetric NAT, or a firewall rule that blocks UDP between the two devices), neither hides its IP address | the game starts after the 8 s attempt; the status shows the relay |
| M2 | "Hide my IP address" on an iPhone: a full game | the status shows the relay from the start; the peer's `chrome://webrtc-internals` or `about:webrtc` shows no host or server-reflexive candidate of the iPhone |
| M3 | A relayed game of more than 20 minutes | the game goes on past 600 s and 1,200 s; record whether the path changed at the renewals |
| M4 | Wi-Fi to mobile data during a game on an iPhone | the session returns to `open` through an ICE restart, or ends with `lost` and P5's new session resumes the game |
| M5 | An activated iPhone tab in the background for 2 minutes, then in front again | the signalling connection is `online` again within 10 s without a tap; if iOS reloaded the tab, the app shows offline and connects only after "Go online" (record which case occurred) |
| M6 | A QR code from a desktop, scanned with the iPhone camera | the join page opens at `<app origin>`; this is manual test M1 of the P2 spec |
| M7 | Relay mode `ws`, "Hide my IP address" on an iPhone: a full game on mobile data | the status shows the relay from the start; the peer's `chrome://webrtc-internals` or `about:webrtc` shows no peer connection of this game; the game survives a switch of the screen to the background for 1 minute or ends with `lost` and P5's new session resumes it (record which case occurred) |

M7 is a condition of the first public deploy in mode `ws` ([ADR 0008](../adr/0008-relay-mode-websocket-default.md), rule 3; P3 spec, check P7-6). M1 and M3 were written for TURN; *(proposal of ADR 0008)* the owner also runs them in mode `ws`. In mode `ws`, M3 passes when the game goes on past 1,200 s; a room lasts 7,200,000 ms, and the bullet about renewals does not apply, because the WebSocket relay has no credentials to renew.

Origin: the task of wave 2 (unit tests with fakes from the spec, an integration test against the real local service, two Playwright contexts, the relay as a manual test); the skill `testing`; ADR 0006, "Browser and Worker support" (Node has no `RTCPeerConnection`; P4 tests with a double). The commands of `wrangler dev`: Cloudflare docs, `wrangler dev` (`--var`, `--persist-to`), <https://developers.cloudflare.com/workers/wrangler/commands/> and <https://developers.cloudflare.com/workers/local-development/local-data/>, read on 2026-12-08 through the Context7 index of the current docs, not for wrangler 4.166.0 itself. The rest is this spec.
Rationale: only the local service shows that the client and the Worker agree; only a browser has a real `RTCPeerConnection`; only real devices on real networks show the relay path, through TURN or through the WebSocket relay of the edge.
Limits: the local service runs in workerd, not on the Cloudflare edge (P3 spec, "Checks for phase P7"). Two contexts on one machine use a loopback path, so NAT, mobile networks and the relay stay manual. WebKit in Playwright is not Safari.

## Done looks like

Each criterion is a test in `web/` unless it says otherwise. Expected values come from the named source, never from the output of the code under test. Every negative test is seen red. Boundary tests check both sides. "P1 n" and "P3 n" name criteria of those specs that this phase owns.

### Consent gate, build and boundaries

| # | Criterion | Source |
|---|---|---|
| 1 | `createOnline` throws `ConsentRequiredError` and calls no factory and no global network constructor (spies on `WebSocket`, `RTCPeerConnection`, `fetch`, `XMLHttpRequest`, `EventSource`, `navigator.sendBeacon`) for each of: no record; `onlineMode` false; `withdrawnAt` set; `consentVersion` one lower and one higher than `CONSENT_VERSION`; settings missing | ADR 0007, "What the app never does", item 1; "Consent record and versioning" |
| 2 | After `shutdown()`, every socket and peer connection of the instance is closed in the same task, timers fire later without any frame or constructor call, and each later call rejects with `ConsentRequiredError`; a `StoreChange` `consent` that makes the consent not current has the same effect in a second instance that shares the store channel | ADR 0007, "Controls", row "Online mode" |
| 3 | Static dependency check: no module that `src/main.tsx` or the join entry reaches through static imports lies under `src/online/transport/`, `src/online/contacts/` or `src/online/crypto/`; the only import of `transport/` is a dynamic `import()` in `src/online/gate.ts`; no file under `src/online/contacts/` imports `transport/`; `WebSocket` and `RTCPeerConnection` appear only in `transport/index.ts`; no file under `src/online/` names `fetch`, `XMLHttpRequest`, `EventSource` or `sendBeacon`, or calls `console`; under `src/online/transport/`, `getRandomValues` appears only for the reconnect jitter and the tab ID, so the probe comes from `newProbe()` of the crypto module. Each part is seen red against a planted violation | review plan of 2026-12-07, "Key code changes"; contract rule K1; [Logging](#logging); [Constraints](#constraints), row "Every random value"; P1 spec, "Session and probe values" |
| 4 | Measurement build with `VITE_ML_SIGNAL_URL=ws://127.0.0.1:8787/v2/ws`: the source maps of the eager chunks list no source of criterion 3's three directories and no `@noble/` source; the gzip size of the online chunks without the crypto chunk goes into the build report. A build without `VITE_ML_SIGNAL_URL` emits no chunk with a source under `src/online/` | ADR 0006, "Key storage", Limits; P1 criterion 46 (method); [Budgets](#budgets) |
| 5 | `openOnline` returns `not-configured` for an empty URL, `http:`, `ws://example.test/`, and `wss:` with credentials in the URL; it accepts `wss://` and `ws://127.0.0.1` | [Consent gate](#consent-gate) |
| 6 | P3 26: `web/` type-checks an import of `signal/src/protocol.ts`; the client uses its `SLOTS`, `LIMITS` and base64url helpers instead of copies | P3 spec, criterion 26 |

### Activation per page load and per tab

The criteria of this block get the numbers after 46, so that the numbers that tests already cite stay valid. "Network spies" means spies on `WebSocket`, `RTCPeerConnection`, `fetch`, `XMLHttpRequest`, `EventSource`, `navigator.sendBeacon`, the two factories of `createOnline` and `navigator.locks.request`.

| # | Criterion | Source |
|---|---|---|
| 47 | A stored consent does not activate: with a fake store that holds a current consent record and `onlineMode: true`, for each of the 8 combinations of `hideIp`, `lobbyOnly` and `relayNoticeShown`, loading `gate.ts`, reading `activation()` and then emitting each `StoreChange` kind on the store channel leaves `activation()` at `{ kind: 'offline-default', leaderGone: false }`, and the network spies record no call. Seen red against a mutation that calls `openOnline()` when `gate.ts` loads with a current consent, and against one that calls it on a `StoreChange` `consent` | owner decision D8; ADR 0007, rows S3 and S3b |
| 48 | The states: with a current consent, `openOnline()` makes `onActivation` report `activating`, then `online`, in this order; with no consent, `activating`, then `offline-default`, with no network spy call; `leaveOnline()` in `online` reports `leaving`, then `offline-default`, and closes every socket with code 1000 and every peer connection before it returns; `leaveOnline()` during `activating` ends in `offline-default`, and an instance created after it has no open socket | [Activation per page load and per tab](#activation-per-page-load-and-per-tab); owner decision D8 |
| 49 | After leaving, only a click connects: after `leaveOnline()`, over 10 minutes of fake time in which the fake server accepts every socket, the network spies record no call, also when the test fires `visibilitychange` to visible, `focus`, `online` and each `StoreChange` kind; a new `openOnline()` then opens one socket | owner decision D8 ("leaving the online mode or reloading returns to offline") |
| 50 | Inside one running session, a drop reconnects without a click: in `online`, after close 1006 the client opens a new socket with the delays of criterion 14 and no call of `openOnline()`, `retryNow()` or `takeOver()`; after the 10th attempt without `hello`, no socket opens within 10 minutes until `retryNow()`, also when a `lobby`, `game` or `pairing` need starts in these 10 minutes. Seen red against a mutation that stops reconnecting after the first drop, and against the code of commit `8743127`, which starts new attempts from `unreachable` when such a need starts | owner decision D8 ("a dropped connection may reconnect by itself (bounded backoff)"); [Close codes and reconnect](#close-codes-and-reconnect) |
| 51 | Tabs, unit, with Node's `navigator.locks` and `BroadcastChannel`: leader L and follower F, both activated, and tab T in `offline-default`. When L calls `leaveOnline()`, and in a second run when L's lock is released without a shutdown (a closed tab), F opens no socket within 10 minutes of fake time and ends in `{ kind: 'offline-default', leaderGone: true }`; after that, F holds no lock and no waiting lock request. After `openOnline()` in F, F holds the lock and opens one socket. T makes no lock request, opens no socket and posts nothing on `TRANSPORT_CHANNEL` at any point. Seen red against a mutation that connects on the lock grant | owner decision D8 ("the follower tab does not go online by itself"); ADR 0006, D13 |
| 52 | `takeOver()` is a user action: in the setup of criterion 51, `visibilitychange` to visible, `focus` and `online` in F, a state broadcast of L, and the close of L each lead to no lock request with `steal: true` (spy); only a call of `takeOver()` in F steals the lock, after which L is a follower and still activated | owner decision D8 ("takeOver is an explicit user action in the new tab") |
| 53 | Nothing stored records an activation: in the setup of criterion 38, after opt-in and a first `leaveOnline()`, the test takes snapshot A of the `meta` object store, `localStorage`, `sessionStorage`, `document.cookie`, the URL and `history.state`. It then runs `openOnline()`, a pairing, presence and `leaveOnline()` without changing a setting, and takes snapshot B. B equals A in every part; IndexedDB differs only in the object stores `contacts`, `pairings`, `seen` and `offerCounts` of the P2 spec, "Database and object stores". The `settings` record in B holds exactly the four fields of `OnlineSettings` | owner decision D8 ("there is no 'remember my choice' for going online"); [Constraints](#constraints) |
| 54 | Browser, harness page with a "Go online" and a "Go offline" button, Chromium and Firefox, one context whose consent was given in an earlier page load: (a) after the page load, for 30 s, and after the test fires `visibilitychange`, `focus` and `online`, the init-script wrappers count no `WebSocket` and no `RTCPeerConnection`, and Playwright's request log has no request to the service's origin; (b) a click on "Go online" opens one WebSocket; (c) after `page.reload()`, (a) holds again; (d) a second page of the same context, opened while the first is online, holds (a) and shows `offline-default`; (e) after a click on "Go offline", the request log has no request to the service for 30 s, and only a new click connects | owner decision D8; ADR 0007, "What the app never does", items 1 and 13 |
| 55 | Browser, two pages of one context, both activated, the first one the leader: after the first page closes, the second constructs no WebSocket for 30 s and shows `leaderGone`; after a click on its "Go online" it connects within 5 s | owner decision D8; ADR 0006, "One connection per installation" |

### Signalling client (unit, fake server)

| # | Criterion | Source |
|---|---|---|
| 7 | The client sends nothing before `hello`; `claim` is its first request, with `connId` equal to `connectionId(installSecret, d)` of the two days of the layer C vector file `web/src/online/crypto/vectors/protocol-v1.json`; no other request goes out before the claim's `ok`. A `hello` with `v: 3` closes the socket and sends no claim | P3 spec, "Transport", rows "Version" and "Claim"; layer C vectors |
| 8 | Subscriptions: with the synthetic contacts and `installSecret` of the vector file's case n = 8, the client holds exactly the vector's sorted set at each of the six instants; the change at 23:50:00.000 subscribes and the change at 00:10:00.000 unsubscribes; nothing is sent at 00:00:00.000; no frame holds more than 200 tokens, and the held set never exceeds 200 | ADR 0006, "Pair keys and presence tokens"; layer C vectors |
| 9 | A contact with `hidePresence` has no token in the set; with `lobbyOnly` and only a `pairing` need, no `subscribe` is sent; with a `lobby` or `game` need, the full set is sent | ADR 0007, "Controls"; ADR 0006, "Subscription" |
| 10 | P3 50, C1: with a fake server that answers mailbox requests after 0 to 2,000 ms, during 200 random mailbox calls from the leader and two follower tabs, no two mailbox requests are without reply on one connection; every request carries an `id` | P3 spec, rule C1 and criterion 50 |
| 11 | P3 50, C2: when 96 contacts come online at once, in every interval of t seconds of the recorded send times the client sends at most 10 + t billed frames, and a fake server with the P3 buckets (connection: 20, refill 5 per s; pseudonym: 40, refill 2 per s) sends no `rate_limited`. After `rate_limited` with `retryAfter` 3, no billed frame leaves within 2,999 ms and one may leave at 3,000 ms | P3 spec, rule C2, "Rate limits" and criterion 50 |
| 12 | P3 50, C3: after close 4000 no socket opens within 10 minutes of fake time, the state is `replaced`, and `takeOver()` opens one without a lock request (spy on `navigator.locks.request`) | P3 spec, rule C3 |
| 13 | P3 50, C4: with a `presence` need held and no contact, after close 4001 no socket opens within 10 minutes and the state is `idle`; a mailbox call under the held need opens one, and so does the activation of a first contact, which gives the full set a token | P3 spec, rule C4 |
| 14 | Backoff: after 1006 the delays lie within 0.8 and 1.2 times 1, 2, 4, 8, 16, 32, 60, 60 s; after a connection that stayed open 60 s the next delay is within 0.8 to 1.2 s, and after one that stayed 59 s it is not reset; after the 10th attempt without `hello` no 11th follows until `retryNow()`; in no window of 60 s are there more than 20 attempts; after 1003, 1008 and 1009 the first delay is at least 60 s, also when an `online` event arrives 1 s after the close; during a backoff wait of more than 10 s after 1006, an `online` event starts the next attempt within 1 s, and a second event 5 s later shortens nothing | [Close codes and reconnect](#close-codes-and-reconnect); P3 spec, `RL_CONNECT` |
| 15 | Each error code of the P3 spec, "Error codes", leads to the action of [Error replies](#error-replies), for each request kind that can receive it | P3 spec, "Error codes" |
| 16 | Ping: the exact string `{"t":"ping"}` leaves every 25 s and takes no token of the bucket; without a pong for 10,000 ms the socket closes; a pong at 9,999 ms keeps it | [Ping](#ping) |
| 17 | Server frames: a `presence` without `off`, a `mailbox` with four slots and a `turn` without `ttl` each close the socket with cause `protocol`; a frame with `t: "news"` and a known frame with an extra field are handled without a close; a frame of 131,073 code units closes it | P3 spec, "Server to client"; [Lifecycle](#lifecycle) |
| 18 | No client frame exceeds 32,768 UTF-8 bytes, and no frame is binary; a forced oversize call throws `RangeError` and sends nothing | P3 spec, "Transport", row "Frame size" |
| 19 | Idle: with no need and no token, the client closes its socket 30,000 ms after the last need ended and not at 29,999 ms | [Needs](#needs-when-the-client-holds-a-connection) |
| 20 | `token_full` for one token of 16: the client isolates it with at most 16 `subscribe` frames, holds the other 15, and shows that contact `unavailable` | [Subscriptions](#subscriptions) |

### Mailbox port and tabs

| # | Criterion | Source |
|---|---|---|
| 21 | Classification (rule K2, K3): `ok` gives `accepted`; `slot_taken` and a read with the same bytes gives `accepted`; with other bytes, `final taken`; with a read that answers `mailbox_gone`, `final gone`; `mailbox_gone` gives `final gone`; `bad_capability` gives `final bad-capability`; `rate_limited` with `retryAfter` 7 gives `retry` with `notBefore = now + 7,000`; every other code, no reply within 15 s, and a closed socket give `retry`. `deleteOnce` sends exactly one `mailbox.delete` in each case | ADR 0006, "Writes and retries", "Abort"; P3 spec, "Error codes" |
| 22 | Rule K4: a call without a connection and without a need resolves at once with `retry` and opens no socket; with `needPairing()` held, it waits for the connection and resolves within 20 s | contract rule K4 |
| 23 | Tabs: with one leader and one follower, the follower opens no socket; its mailbox calls reach the fake server through the leader and their outcomes come back; when the leader's instance shuts down and releases the lock, the follower opens no socket and ends in `offline-default` with `leaderGone: true` (criterion 51). `takeOver()` in the follower closes the leader's socket and sessions in the same task | ADR 0006, "One connection per installation"; ADR 0006, "Negative tests", "Presence", last item |

### Presence and acceptance

| # | Criterion | Source |
|---|---|---|
| 24 | P1 34: a contact shows online only after a valid pong; a pong with an unknown probe, a pong at 30,001 ms and a second pong for one probe are dropped, a pong at 30,000 ms is accepted; a ping from the own installation (sealed under the own direction) gets no pong and shows nobody online; while a third connection holds the token, a contact that subscribes and pings is shown online on both sides after one probe in each direction | ADR 0006, "Presence confirmation"; "Negative tests", "Presence"; P1 criterion 34 |
| 25 | `off` for a contact's token, a failed probe and `no_peer` on a relay each show the contact offline | ADR 0006, "Presence confirmation", step 4 |
| 26 | P1 31: `seq` not increasing is dropped; a replayed `0x01` within 15 minutes is dropped, also after a simulated reload (a new instance on the same store); the challenge window accepts at 60,000 ms and drops at 60,001 ms; the 50th `0x01` of a contact on one UTC day is accepted and the 51st dropped, also after a reload; a `0x01` 1,999 ms after the previous accepted one is dropped and one at 2,000 ms accepted; each ICE restart case of ADR 0006, "Negative tests", "Signalling", is dropped, and the positive restart case is accepted with `T0` unchanged | ADR 0006, "Signalling blobs", "Negative tests"; P1 criterion 31 |
| 27 | A dropped blob of each rule changes no stored state (the store's contents before and after are equal), sends no frame, and changes no state that `subscribe` reports | ADR 0006, "Signalling blobs"; contract rule K5 |
| 28 | Glare: both sides send a `0x01` at the same time; the side with the smaller fingerprint stays initiator, the other closes its own peer connection, its own session ends with the reason `glare`, the peer's session reaches its `onIncomingSession` listener, and one session opens | ADR 0006, "Roles and glare" |
| 29 | P1 57 (P4 part): with a pending pairing stored and no contact, the subscription set holds no token of that pair, and a `0x01` sealed under the pending pair secret is dropped | ADR 0006, D15; P1 criterion 57 |

### Peer session (unit, fake peer connection)

| # | Criterion | Source |
|---|---|---|
| 30 | Direct first: the first configuration holds the `stun` list of `hello` and no TURN URL, with `iceTransportPolicy: 'all'`; at 7,999 ms after I accepted the `0x02` without `connected` nothing happens, at 8,000 ms I sends one `turn`, calls `setConfiguration` with the returned servers and `restartIce()`, and sends a `0x06`; on `failed` before 8,000 ms the same happens at once; R sends no `turn`; when that `turn` gets `turn_unavailable`, the session fails at once with `no-path` and `relayLine` A and sends no `0x06` | ADR 0006, "ICE restart" |
| 31 | Relay only, for `hideIp` and for `ipChoice: 'hidden'`: every configuration of the session has `iceTransportPolicy: 'relay'`; the `turn` request precedes the `0x01` (I) and the `0x02` (R); a fake that reports a host candidate leads to no `0x03` with it; each `turn` error gives the cause `relay-unavailable` with lines A, B, C, D as [Path](#path-direct-first-relay-fallback-relay-only) maps them; a relayed path that is not `connected` at 15,000 ms gives line D, and none of these sessions creates a peer connection with the policy `all`. `connect(…, { directOnce: true })` uses `all` for that session, and the stored settings are unchanged afterwards | ADR 0006, "Relay-only mode"; ADR 0007, rule 7, row S10, W-RELAY-BUSY |
| 32 | DTLS: `dtlsI` and `dtlsR` come from the texts of the `0x01` and `0x02`; `setRemoteDescription` receives exactly the received text; a `0x06` and a `0x07` whose fingerprint set differs end the session | ADR 0006, "DTLS fingerprints" |
| 33 | P1 36: with a fake clock, no HELLO_R at `REPLY_DELAY_MS − 1` ms after HELLO_I arrived and HELLO_R at `REPLY_DELAY_MS`; the same for FINISH_I after HELLO_R; no FINISH_I within 15,000 ms after the DataChannel opened ends the session | P1 criterion 36 |
| 34 | P1 39: after each handshake and record failure (a flipped byte in each handshake message, a replayed record, a skipped record), a spy on the DataChannel shows nothing more sent, the session ends with `failed`, and the peer connection is closed | ADR 0006, "Errors"; P1 criterion 39 |
| 35 | Records: 100 bodies in each direction arrive in order and byte-identical, the empty body included; a body of 16,365 bytes is sent and one of 16,366 throws `RangeError`. In a unit test of `session.ts` with a fake record channel written from the P1 spec, section "Record channel", whose `dataRecordsLeft` starts at 1, the side sends one app record and then `sealClose(1)`; after 86,400,000 ms it sends `sealClose(2)`. A received close gives `closed` with its reason; a transport close without close record gives `lost`. (The crypto module's factory `recordChannelAt` is not available here: P1 criterion 40 forbids its use outside `web/src/online/crypto/`.) | ADR 0006, "Records, limits and close"; P1 criterion 40 |
| 36 | A new session after `lost`: new `sessionId`, new peer connection, a new call of `InitiatorHandshake.start`, and a record of the old session fails on the new channel | ADR 0006, "Reconnect" |
| 37 | Interruptions: `disconnected` for 4,999 ms starts nothing, for 5,000 ms I sends a `0x06` and R a `0x08`; an unanswered `0x06` ends the session at 30,000 ms; 3 restarts without `connected` end it with `lost`. On a relayed path, at 540 s after the credentials arrived, one `turn` and one restart follow | [Interruptions](#interruptions-and-ice-restarts); [TURN credentials](#turn-credentials) |

### Integration and browser

| # | Criterion | Source |
|---|---|---|
| 38 | Browser, two contexts, local service: A invites, B joins, both type the other's code, both show the contact; both show each other online; A connects; the session opens on the direct path; 20 app messages travel each way in order; `close('normal')` ends both sides with `normal`. The test reports the billed frames of each side from `connect` until the DataChannel opened (budget: 10). Gate in Chromium and Firefox | ADR 0006; P3 rule C2, Limits; review plan, "How we will know it works" |
| 39 | Browser: a second tab of A, activated by its own click, opens no WebSocket (constructor count through the init script), and its mailbox read succeeds through the leader; the behaviour after the leader tab closes is criterion 55 | ADR 0006, "One connection per installation"; owner decision D8 |
| 40 | Browser: a page without consent constructs no WebSocket and no `RTCPeerConnection` and sends no request to the service's origin; after the user turns the online mode off in one tab, every tab of that context has closed its sockets and peer connections within 1 s, and no request to the service follows for 30 s | ADR 0007, "What the app never does", item 1; "Controls" |
| 41 | Browser, relay only on A's side, under the committed relay mode `ws` (ADR 0008): A's session and B's session, which follows A into the room, open on the path `ws` and carry one body each way; A's page and B's page construct no `RTCPeerConnection` for it, and B's page received no candidate from A. (Until 2026-12-16 this row named relay mode `turn`, where the local service without TURN secrets fails the session with `relay-unavailable`, line A, and every `RTCPeerConnection` of A has `iceTransportPolicy: 'relay'`. The committed mode is `ws` since ADR 0008, so the browser test no longer runs that case; criteria 31 and 65 cover it against the fake server, and criterion 42 covers `turn_unavailable` against the local service.) | ADR 0007, rule 7 and row S10; ADR 0008; this spec, criteria 65 and 66 |
| 42 | Integration, local service: the contract cases of criteria 7, 10, 15, 21 and 23 pass against `wrangler dev --local` as against the fake; a replacement by a third client that claims the same connection ID closes the first with 4000 and the first does not reconnect; `turn` answers `turn_unavailable` | P3 spec; [Testing strategy](#testing-strategy) |
| 43 | Integration, local service, through P2's runner on two `fake-indexeddb` stores: a full pairing with the five slots; the delete with `capA` after a mismatch; the lost acknowledgement of `sasOkA` (the test drops the `ok` of A's `sasOkA` write) ends with a contact on both sides (P1 60); stored blobs and a reload at each of the five writes (P1 59, with the P2 spec) | ADR 0006, "Writes and retries", step 8; P1 criteria 59 and 60 |
| 44 | Privacy of states: over the run of criterion 38, every `OnlineState` that was emitted, every BroadcastChannel message other than a forwarded `MailboxPort` call and its reply, and every error message contain none of: the base64url form of any token, connection ID or mailbox ID; the hex or base64url form of any capability or pair secret; the strings `a=fingerprint`, `candidate:` and `127.0.0.1` | [Logging](#logging) |
| 45 | P1 62 (P4 part): while an SAS screen is watched, the runner's reads reach the server every 5 s; at each activation of the tab, one read per open invite and pending pairing reaches the server, and none before the activation; with `lobbyOnly` on, those reads wait until the next connection | ADR 0006, "Pairing states", with "at each app start" read as "at each activation" under owner decision D8; P1 criterion 62 |
| 46 | Manual tests M1 to M5 are done by the owner on real devices; the results go into this spec's build report with the device models and dates | [Testing strategy](#testing-strategy) |

### Decisions of 2026-12-09

These criteria check the owner's decisions D9 to D12 and the delegated decisions of 2026-12-09. Each is seen red against the code of commit `fed2a73` where that code breaks it, otherwise against a mutation in a scratch worktree. The fake server gets the additions of the P3 spec of 2026-12-09, written from its tables.

| # | Criterion | Source |
|---|---|---|
| 56 | Connect delay: after a `hello` with `wait: 3000` that arrives at t0, no billed frame leaves before t0 + 3,000 ms and the `claim` leaves at t0 + 3,000 ms (fake clock); in between the state is `{ kind: 'delayed', attempt: 1, readyAt: t0 + 3000 }`, and an exact ping may leave. A `hello` with `wait` 2,999, 60,001, 3,000.5, the string `"3000"`, or without `wait`, and one with `relay` missing or `"tcp"`, closes the socket with cause `protocol` and sends no claim | P3 spec, "Connect delay" and rule C5; owner decision D10 |
| 57 | Ended: after close 4002, 4003 and 4005, the state is `ended` with the cause `delay`, `traffic` and `relay-limit`. No socket opens within 10 minutes of fake time, also when `online`, `visibilitychange` to visible and a new `lobby` need occur; `retryNow()` then opens one. After 4004 with no live session the same holds with the cause `idle`. After 4004 with an open session whose ICE state stays `disconnected` for 5,000 ms, the client opens a socket on its own, and the restart's `0x06` (I) or `0x08` (R) leaves after the connect delay and the claim | P3 spec, rule C6; owner decision D11 |
| 58 | "Reconnect" in `waiting`: during a backoff wait of 32 s after 1006, `retryNow()` starts the next attempt within 1 s, and a second call 5 s later shortens nothing; 1 s after a close 1008, `retryNow()` starts no attempt before 60 s after the close | [Close codes and reconnect](#close-codes-and-reconnect); owner decision D11 |
| 59 | Rule for ICE servers, for the `stun` list of `hello` and for the `iceServers` of a `turn` reply: accepted are `stun:stun.cloudflare.com:3478`, the example answer of Cloudflare's "Generate Credentials" page (read 2026-12-09: 2 entries, 7 URLs on `stun.cloudflare.com` and `turn.cloudflare.com`, user name and credential on the second entry) as a `turn` reply, and `turns:turn.cloudflare.com:443?transport=tcp`. Refused are `stuns:stun.cloudflare.com:5349`, `turn:turn.example.test:3478`, `turn:127.0.0.1:3478`, `stun:10.0.0.1:3478`, `stun:[fe80::1]:3478`, `https://turn.cloudflare.com`, a list of 5 entries, and a list of 17 URLs. A refused `hello` closes the socket with cause `protocol` and sends no claim; a refused `turn` reply fails the session with line D, and no `setConfiguration` and no constructor receives its servers | delegated decision of 2026-12-09; abuse argument, finding B-NF-1 |
| 60 | Remote candidates: in generation 0, 32 valid `0x03` reach `addIceCandidate` and the 33rd is dropped; after a restart (`0x06` and `0x07`), 32 more pass. A `0x03` whose address is `127.0.0.1`, `0.0.0.0`, `169.254.1.1`, `fe80::1`, `224.0.0.1`, `255.255.255.255` or the host name `host.example.test` is dropped; `192.168.1.10` and a name `<uuid>.local` pass. A `0x02` whose SDP has 33 `a=candidate` lines, or one line with `127.0.0.1`, fails the session | delegated decision of 2026-12-09; abuse argument, finding A-NF-1 |
| 61 | Restart offers at R: R answers 3 `0x06` of one open session whose ICE state does not reach `connected` between them; the fourth ends the session with `lost` and sends no `0x07`. After `connected` between two offers the count starts again at 0 | delegated decision of 2026-12-09; abuse argument, question 3 (e) |
| 62 | R's clock: in the direct-first mode, with R's DataChannel not open, R's session is live 29,999 ms after R sent its `0x02` and fails with `timeout` at 30,000 ms | delegated decision of 2026-12-09; abuse argument, findings R2-3 and R3-2 |
| 63 | Reuse of credentials: after a failed renewal, a restart 599,999 ms after the credentials arrived sends no `turn`, and one at 600,000 ms sends one. After a `presence` `off` for the session's token, and in a second run after the client's own socket closed and reconnected, the next restart sends one `turn` although the credentials are 100 s old | delegated decision of 2026-12-09; owner decision D9 |
| 64 | Sessions: the red test of finding OT-1 in `web/src/online/transport/proof-obligations.test.ts` passes. With 2 live sessions and one offer whose `acceptOffer` has not returned, `connect()` rejects with `RangeError`; after that `acceptOffer` returns `replay`, `connect()` succeeds | [Sessions at a time](#sessions-at-a-time); abuse argument, finding OT-1 |
| 65 | Relay mode: in the direct-first fallback, with `relay: "turn"` I sends one `turn` and no `room.open`; with `"ws"` one `room.open` and no `turn`; with `"both"` one `room.open`, and after `room_unavailable` one `turn`. In relay-only mode with `"ws"`, no `RTCPeerConnection` is constructed, `room.open` precedes the `0x01` (I) and the `0x02` (R), and their payload is the descriptor; with `"turn"` criterion 31 holds. Only one side hides, with `"ws"`: when only R hides, R constructs no `RTCPeerConnection` and answers an SDP `0x01` with the descriptor after its `room.open`, and I then closes its peer connection, sends one `room.open`, sends no `turn` and no `0x06`, and reaches `open` with path `ws`, `dtlsI` from its SDP text and `dtlsR` from the descriptor; when only I hides, R constructs no `RTCPeerConnection` and answers the descriptor `0x01` with the descriptor after its `room.open`; a following side whose `room.open` gets `no_peer` fails with `no-path` and line C. With `"turn"`, a descriptor `0x01` fails R's session with `failed` | owner decision D12; [Path](#path-direct-first-relay-fallback-relay-only) |
| 66 | WebSocket relay session against the fake server: in relay-only mode with `"ws"`, the handshake runs over `app` frames and 100 bodies travel each way in order and byte-identical, the empty body included. `dtlsI` and `dtlsR` equal `dtlsFingerprintSet` of the descriptor, whose digest the test takes as a constant computed outside the code under test (`printf %s 'marble-lantern/online/v1/ws-relay' \| openssl dgst -sha256`). No `0x03`, `0x04`, `0x06`, `0x07` or `0x08` is sent, and an `app` frame on a token without a live session is dropped. In the direct-first fallback with `"ws"`, I sends `room.open` at 8,000 ms and closes its peer connection, R switches at the first `app` frame and closes its own, and both sides reach `open` with path `ws` | owner decision D12; [WebSocket relay](#websocket-relay); ADR 0006, "WebSocket relay" |
| 67 | Budget on the client: with a `room` reply of `bytes: 1000`, bodies whose `app` frames add up to at most 1,000 decoded bytes go out, and the body whose frame would exceed it ends the session with `relay-limit` and is not sent. When the reply's `ms` have passed, the next `send` ends the session the same way. A close 4005 gives the connection `ended` with cause `relay-limit` and ends the session with `relay-limit` | [WebSocket relay](#websocket-relay); P3 spec, "Relay mode and the WebSocket relay" |
| 68 | Monitor of a TURN path, with a fake `getStats`: 1,500,000 bytes in 60,000 ms keep the session open; 1,500,001 bytes end it with `traffic` at the next reading, nothing is sent after that, and the peer connection is closed. The same bytes on a direct path end nothing | [Monitor of the relayed path](#monitor-of-the-relayed-path); owner decision D11 |
| 69 | Integration, local service in the committed relay mode `ws` (needs Pre-4; the suite still passes `--var RELAY_MODE:ws`, so that it keeps its mode if the committed default changes): two clients in relay-only mode open a session on the path `ws`, 20 app messages travel each way in order, and the first billed frame of each connection leaves no earlier than `wait` after its `hello` | P3 spec; owner decisions D10 and D12 |
| 70 | Manual test M7 is done by the owner on real devices; the result goes into this spec's build report | [Testing strategy](#testing-strategy) |

## Decided

| Item | Value |
|---|---|
| Location | `web/src/online/transport/`; tests next to the code; integration tests as `*.integration.test.ts`; browser tests in `web/e2e/online-*.spec.ts` and the harness in `web/e2e/harness/` |
| Shared contract | [Interface contract between P2 and P4](#interface-contract-between-p2-and-p4); files `web/src/online/contract.ts`, `consent.ts`, `gate.ts` |
| Signal URL | the build variable `VITE_ML_SIGNAL_URL`; empty means no online code in the build. P7 sets it in its build; the repository holds no value |
| Wire protocol | version 2 of the P3 spec, `/v2/ws`; types and helpers from `signal/src/protocol.ts` |
| Lock and channel names | `marble-lantern-online` (lock and P4 channel), `marble-lantern-pairing-<mailboxId>` (P2), `marble-lantern-online-store` (P2 channel) |
| DataChannel | one, `negotiated: true`, `id: 0`, ordered and reliable |
| Fallback | only I asks for the relay, TURN credentials or a room; relay-only sides ask for their own before `0x01` or `0x02` |
| Relay mode | read from `relay` in `hello`; `turn`: TURN; `ws`: the WebSocket relay; `both`: the WebSocket relay, TURN after `room_unavailable` (owner decision D12). The service's committed mode is `ws` (owner decision R1 of 2026-12-10); the client has no default of its own |
| ICE server hosts | `stun.cloudflare.com` and `turn.cloudflare.com`, fixed at build time; a switch of the TURN backend needs a new build (delegated decision of 2026-12-09) |
| Transport descriptor | the text of [WebSocket relay](#websocket-relay), bullet "Descriptor instead of SDP", sent by every side on the row "Relay only" with the WebSocket relay, including a side that follows a hiding peer |
| Keep-alive of the peer path | the browser's ICE consent checks; no keep-alive record |
| Logging | none |
| Activation | per page load and per tab, in memory only; only a click activates; no "remember my choice"; a follower asks before it connects (owner decision D8) |
| No new runtime dependency | P4 adds no npm package to `dependencies`; its test needs (`fake-indexeddb`) are those of the P2 spec |

Origin: ADR 0006, ADR 0007 and the P3 spec where the rows cite them; the rest is this spec. Rationale: P5, P6 and P7 need these names before they are built. Limits: the values marked *(proposal)* in [Timeouts and bounds](#timeouts-and-bounds) wait for the owner.

## Left to the builder

- File names inside `web/src/online/transport/` and internal helpers, within [Module layout](#module-layout).
- Whether the state machines are classes, closures or reducers, as long as the public API and the criteria hold.
- The tab ID format and the message shapes on the BroadcastChannel, within the rules of [One connection per installation](#one-connection-per-installation).
- How the fake server and the fake peer connection are built, as long as each is written from the P3 spec or the W3C semantics and the integration suite runs the same cases against the local service.
- The exact Playwright launch options for WebRTC between two contexts, recorded in the build report.
- How the monitor of the relayed path keeps the readings of the last 60,000 ms, and how the room counts of the WebSocket relay are kept, as long as the criteria of [Decisions of 2026-12-09](#decisions-of-2026-12-09) hold.

## Work order of P2 and P4

This section is the work order for both phases; the P2 spec refers here.

```mermaid
flowchart TD
  S1["1. contract.ts and consent.ts (shared)"] --> S2["2. P2: store, restore functions in crypto, invite, QR, share, join page"]
  S1 --> S3["3. P4: signalling client and fake server, presence, acceptance, peer session with fakes"]
  PRE1["Pre-1: newSessionId, newProbe in crypto (P1)"] --> S3
  S2 --> S2b["2b. P2: pairing machine and runner with a fake MailboxPort"]
  S3 --> S4["4. P4: MailboxPort, tabs, integration against wrangler dev"]
  PRE3["Pre-3: Worker follows the P3 revision of 2026-12-08"] --> S4
  S2b --> S4
  S4 --> S5["5. Gate with the activation, static dependency check, measurement build"]
  S5 --> S6["6. Browser tests with two contexts"]
  S6 --> S7["7. Build reports; manual tests M1 to M6 wait for P7"]
  S7 --> S8["8. Decisions of 2026-12-09: criteria 56 to 69, M7"]
  PRE4["Pre-4: Worker follows the P3 revision of 2026-12-09"] --> S8
```

1. **Shared files.** One builder creates `web/src/online/contract.ts` and `web/src/online/consent.ts` exactly as [Interface contract](#interface-contract-between-p2-and-p4) defines them, and nothing else.
2. **P2, without network.** The store, the restore functions inside the crypto module (P2 spec, "Restoring stored pairing state"), invites, the paste field, the join page, the QR encoder, sharing; then (2b) the pairing machine and its runner against a fake `MailboxPort`.
3. **P4, without network.** In parallel with step 2: the signalling client against the fake server, pacing, backoff, presence, the acceptance rules, the peer session against the fake peer connection. It needs Pre-1.
4. **Joining both.** The `MailboxPort`, the leader and follower tabs, and the integration suite against `wrangler dev --local`, which runs P2's runner over the real service. It needs Pre-3 and step 2b.
5. **Boundaries.** The gate with the activation of [Activation per page load and per tab](#activation-per-page-load-and-per-tab) and criteria 47 to 53, the static dependency check and the measurement build. Criteria 54 and 55 belong to step 6.
6. **Browsers.** The Playwright suite with two contexts.
7. **Reports.** Each phase writes its build report (P2: `docs/plans/2026-12-08-online-contacts.report.md`; P4: `docs/plans/2026-12-08-online-transport.report.md`) with the test counts per suite, the sizes, the skipped suites with their messages, and the open manual tests.
8. **Decisions of 2026-12-09.** The client side of D9 to D12 and the delegated decisions, with criteria 56 to 68 against the fake server; criterion 69 after Pre-4 against the local service; M7 after phase P7.

Origin: the task of wave 2 asks for the ordering of P2 and P4 work; the review plan of 2026-12-07, "How it gets built" (wave 2: contacts and connection). The steps are this spec.
Rationale: the contract file first lets both phases build in parallel without a network; the real service and the browsers come last, because they need both halves.
Limits: step 4 cannot start before the Worker follows the P3 revision of 2026-12-08; until then the integration suite is blocked, not failed.

## Other documents that must follow

- **P1 spec:** done on 2026-12-08: "Package API" lists the restore functions, and section "Session and probe values" defines `newSessionId()` and `newProbe()` (Pre-1).
- **P3 spec:** criteria 26, 50 and 65 name P4 as the phase that checks them; this spec's criteria 6, 10 to 13 and 56 to 69 do. Done on 2026-12-09: its section "Code that must still follow" records commit `b7b8d5d` and lists the server side of D9 to D12 (Pre-4).
- **ADR 0006, "Consequences", bullet P4:** done on 2026-12-08: the 5-second reads are issued by P2's runner and carried by P4, and the read "at each app start" is a read at each activation.
- **ADR 0006, "Pairing states" and "Deadline and lifetimes":** done on 2026-12-09: the mailbox reads happen at each activation of a tab (owner decision D8); the deadline check at app start reads only local state and stays.
- **ADR 0006, "WebSocket relay", threat model and residual risk 11:** done on 2026-12-09 for the owner's decisions D9 and D12. Open: "Relay-only mode" and "WebSocket relay" describe only a session in which both `0x01` and `0x02` carry the descriptor. They must add the case of [Path](#path-direct-first-relay-fallback-relay-only), bullet "Only one side hides": the side that does not hide follows into the room, and when only R hides, `dtls_I` comes from I's SDP text and `dtls_R` from the descriptor.
- **ADR 0007:** done on 2026-12-08: owner decision D8 is in its rows S3, S3b and S13 to S16, its "Controls", "What the app never does" and the draft texts, among them W-TAB; its Terms, "Relay fallback", name the initiator as the side that asks. Done on 2026-12-09: rows S17 and S18 with the texts W-WAIT and W-ENDED, line E of W-RELAY-BUSY, and the relay modes in its Terms and Data inventory. Done on 2026-12-10: the mode `ws` as the service's default in its Terms, Data inventory, Controls and W-DETAILS (owner decision R1), and row S16, under which the games of the other tab stop and stay resumable.
- **ADR 0005:** done on 2026-12-09: the residual risk of D9, the spending limits as a brake, and the recommendation for the relay mode.
- **ADR 0008:** done on 2026-12-10: the owner's decision R1 makes `ws` the relay mode of the service; the P3 spec, its check P7-6 and ADR 0007 follow it.
- **P5 spec:** done on 2026-12-10: it lets the player move while a session is `interrupted` (owner decision R7) and relies on [Interruptions and ICE restarts](#interruptions-and-ice-restarts), bullet "Sending during a restart".
- **P6:** it builds the buttons "Go online" and "Go offline", the prompt of `leaderGone`, the control of `takeOver()`, the waiting step of `delayed` with its remaining time and the "Reconnect" button of `waiting`, `unreachable` and `ended`, with the texts of ADR 0007, and repeats criterion 54 on the real app shell once its screens exist.
- **`docs/supply-chain.md`:** the dev dependencies that the P2 spec adds. Done on 2026-12-09: the rows for `signal/` (delegated decision of 2026-12-09).
