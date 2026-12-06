# Spec: online crypto module (`web/src/online/crypto/`, plan phase P1)

**TL;DR:** `web/src/online/crypto/` implements protocol version 1 of [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md) as pure TypeScript. It covers the identity, bundle and fingerprint, the invite string, the composite KEM and signature, `seal`, the four pairing steps and the presence tokens. It also covers the signalling blob codec, the session handshake as two state machines, and the record channel with implicit counters. It does no I/O. It has no DOM dependency, reads no clock and draws randomness only in its production wrappers. Every random input is a named parameter of a derandomized function; there is no injectable random source. Every failure that peer or server data causes throws one opaque error class, `OnlineCryptoError`, and leaves the object that threw it dead. The tests use three layers of outside vectors (NIST ACVP, Wycheproof and RFCs; the composite vectors; an independent protocol generator) and the negative-test list of the ADR. The noble packages enter `web/` exactly pinned, under `docs/supply-chain.md`.

## Terms

- **ADR:** [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), status "proposed" on 2026-12-06. Its section "Terms" defines A, B, I, R, AEAD, KEM, bundle, fingerprint (fp), invite secret, mailbox, capability, pair secret, installation secret, presence token, probe, SAS, transcript, `‖` and the UTC day number. This spec uses those terms without repeating them. `PREFIX`, `H`, `KDF`, `Info`, `MAC`, `AEAD`, `seal`, `u8` to `u64` and `be64` are defined in the ADR, section "Conventions".
- **Abbreviations:** ADR, architecture decision record; KEM, key encapsulation mechanism; AEAD, authenticated encryption with associated data, and AAD, its associated data; MAC, message authentication code; SAS, short authentication string; ML-KEM and ML-DSA, the module-lattice KEM and digital signature algorithm of FIPS 203 and FIPS 204; NIST, the US National Institute of Standards and Technology; ACVP, its Automated Cryptographic Validation Protocol; RFC, an IETF Request for Comments; DTLS, Datagram TLS; SDP, Session Description Protocol; ICE, Interactive Connectivity Establishment; DOM, the browser's Document Object Model; XSS, cross-site scripting; QR, the QR code; UTC, Coordinated Universal Time; OSV, the Open Source Vulnerabilities database; PEP 723, Python's inline script metadata; CI, continuous integration; KB and MB, 10^3 and 10^6 bytes; MIT, the MIT licence. "MUST" is an absolute requirement, as in the ADR.
- **Derandomized function:** a function that takes every random value it needs as a named parameter (ADR, "Randomness"). Its name ends in `Derand`.
- **Production wrapper:** the function without the suffix. It draws each random value with `crypto.getRandomValues` and calls the derandomized function.
- **Network input:** bytes or text that come from the peer, the signalling server, the mailbox or a link. Everything else is local input: values that the app itself created or stored.
- **Dead object:** a handshake or record channel after a failure. Every later call on it throws `OnlineCryptoError`, and it has overwritten its secret keys with zeros.
- **Fail closed:** on any failure the function returns no partial result and changes no state that a later call could use.
- **Layer A, B, C:** the three test layers of the ADR, section "Test plan".
- **Builder:** the agent run that implements this spec. **Generator author:** a different agent run that writes the layer C generator from the ADR alone.

## Intent

The online mode needs cryptography that a stranger can review against one document. ADR 0006 is that document. This module turns it into code with a small typed surface, so that the contacts store (P2), the transport (P4) and the game layer (P5) never touch a key schedule, a nonce or a byte offset. Keeping the module pure has two reasons: the same code then runs in Node.js (tests), in every browser and in a Worker, and every expected test value can come from a source outside the code.

## Goals

1. An identity per installation: generate, store as one byte string, load with an integrity check, compute the fingerprint.
2. Bundle encoding and strict parsing; fingerprint pinning.
3. The invite string `v1.<86 characters>`, its strict parser and the mailbox ID.
4. Composite ML-KEM (`id-MLKEM1024-X448-SHA3-256`, draft-24) and Composite ML-DSA (`id-MLDSA87-Ed448-SHAKE256`, RFC 10073), assembled from noble parts as the ADR says.
5. The pairing exchange of the ADR in four pure steps, with state objects that P2 can store in IndexedDB as they are.
6. Presence: pair context, daily tokens, padding tokens, connection IDs and the full sorted subscription set at any instant.
7. The signalling blob codec with direction keys, the stateless checks and the DTLS fingerprint set.
8. The session handshake as an initiator and a responder state machine that produce and check HELLO_I, HELLO_R and FINISH_I and report the earliest send time of each reply.
9. A record channel with keys per direction, implicit counters, the record limit, the lifetime and close records.
10. One opaque error class for every failure that network input causes.
11. Tests of layers A, B and C, the negative tests that belong to this module, and the static checks on randomness.

## Non-goals

- IndexedDB, the contacts store, the stored seen-set and pending-invite storage. That is P2; this module returns plain data that P2 stores.
- The `join/` page, the inline script that removes the fragment, QR encoding, Web Share and the paste field. That is P2.
- The WebSocket client, mailbox requests, retries, capabilities on the wire and the Web Lock. That is P4 (client) and P3 (server).
- `RTCPeerConnection`, the DataChannel, timers, the 300 ms reply delay as real waiting, the 15 s handshake timer, ICE restarts and glare. That is P4. This module computes the times; P4 waits for them.
- The acceptance rules of signalling that need state. P4 builds them on top of the codec of this module:
  - the seen-set and the live-session table;
  - `seq` monotony per sender and session;
  - the 60 s challenge window and the 50 offers per contact and UTC day;
  - the 2 s spacing between handshakes;
  - presence probe tracking (30 s window, one pong per probe).
- App messages (`innerType 0x01`, signalling types `0x10` to `0x1F`), the challenge and `sync`. That is P5.
- User-visible text and its German and English versions. That is P6. This module returns outcomes, never text.
- The three-player mode (`pskMode 0x02`). v1 rejects it.
- WebCrypto ML-KEM and ML-DSA (ADR, D7), a passphrase, key export, rotation and revocation (ADR, D8).

## Module boundaries

```mermaid
flowchart LR
  subgraph crypto["web/src/online/crypto/"]
    idx["index.ts<br/>package API"]
    id["identity"] --> sig["compsig"]
    pair["pairing"] --> kem["compkem"]
    pair --> sig
    pair --> seal["seal"]
    sigl["signalling"] --> seal
    pres["presence"] --> kdf["kdf, mac, aead, hash"]
    hs["handshake"] --> kem
    hs --> sig
    hs --> rec["record channel"]
    seal --> kdf
    rnd["random.ts<br/>only caller of getRandomValues"]
  end
  noble["@noble/post-quantum 0.7.1<br/>@noble/curves 2.4.0<br/>@noble/hashes 2.4.0"]
  wc["globalThis.crypto<br/>(WebCrypto)"]
  kem --> noble
  sig --> noble
  kdf --> wc
  rnd --> wc
  P2["P2 contacts"] --> idx
  P4["P4 transport"] --> idx
  P5["P5 game"] --> idx
```

| Rule | Value |
|---|---|
| Imports | only `@noble/post-quantum`, `@noble/curves`, `@noble/hashes` and files inside `web/src/online/crypto/`. Never noble's `hybrid.js` (ADR, "Key agreement") |
| Globals | only `globalThis.crypto` (`subtle`, `getRandomValues`), `TextEncoder`, `TextDecoder`, `DataView`, `BigInt`. No `window`, `document`, `navigator`, `self`, `indexedDB`, `localStorage`, `sessionStorage`, `Buffer`, `process`, no `node:` import |
| Runtimes | Node.js 24 (Vitest, `environment: 'node'`), current Chrome, Edge, Firefox and Safari, and workerd. ES2022 |
| Time | no module reads `Date.now()` or `performance.now()`. Every function that depends on time takes `now` (Unix milliseconds, a safe integer ≥ 0) as a parameter |
| Randomness | only `random.ts` calls `crypto.getRandomValues`. Only production wrappers call `random.ts` |
| Package API | `index.ts` exports the production API of the table in [Public API](#public-api). It does not export a `Derand` function, `sealDerand`, a raw primitive or a test factory |
| Module API | the files behind `index.ts` export `Derand` functions and the primitives for the tests and for each other. The static check of criterion 40 keeps them inside the module |
| Side effects | none at import time. No module keeps global mutable state |
| Bundle placement | the module is reachable only through a dynamic `import()` of the online code. No eager chunk of the app contains it |

Origin: the task brief of P1 (pure functions, no DOM, Node and Worker); ADR, "Randomness" (D14), "Conventions" and "Browser and Worker support"; the plan, "Opt-in" (lazy loading). The time rule is this spec.
Rationale: a module without I/O, clock or hidden randomness has one output for one input, so every expected value can come from a vector. A small barrel keeps the dangerous forms (fixed salts, fixed KEM randomness) out of reach of P2 to P6.
Limits: the build target is ES2022 (`web/vite.config.ts`); the module needs no newer syntax. The constant `__ONLINE__` in `vite.config.ts` means the Hilla client, not this online mode; the module neither reads nor changes it.

## Public API

Types are TypeScript. `Bytes` is `Uint8Array`. A length in a comment is exact; any other length is an error as [Errors](#errors) defines. All state objects are plain data (`Uint8Array`, `number`, `string`, nested plain objects), so IndexedDB stores them by structured clone without a converter. Names may gain a prefix or move between files; the behaviour, the parameters and the error contract may not change without a change to this spec.

### Package API (`index.ts`)

| Area | Function or type | Behaviour |
|---|---|---|
| Errors | `class OnlineCryptoError extends Error` | see [Errors](#errors) |
| Identity | `generateIdentity(): Promise<Identity>` | draws `mldsaSeed` (32), `edSK` (57), `installSecret` (32) |
| | `serialiseIdentity(id: Identity): Bytes` | 2,773 bytes, layout in [Stored identity](#stored-identity) |
| | `loadIdentity(bytes: Bytes): Identity` | parses and re-derives the public key from `sk`; throws on any mismatch |
| | `interface Identity { bundle: Bytes /*2,651*/; fp: Bytes /*32*/; sk: Bytes /*89*/; installSecret: Bytes /*32*/ }` | |
| Bundle | `encodeBundle(compSigPk: Bytes /*2,649*/): Bytes` | `01 01 ‖ compSigPk`, 2,651 bytes |
| | `parseBundle(bytes: Bytes): Bundle` | exact length 2,651, version `0x01`, suite `0x01`; `Bundle` is `{ bytes: Bytes; compSigPk: Bytes }` |
| | `fingerprint(bundle: Bytes): Bytes` | `SHA-512/256(PREFIX ‖ "fingerprint" ‖ bundle)`, 32 bytes |
| | `pinBundle(bytes: Bytes, expectedFp: Bytes): Bundle` | `parseBundle`, then throws if `fingerprint(bytes) ≠ expectedFp` |
| Invite | `encodeInvite(fp: Bytes, inviteSecret: Bytes): string` | `"v1." ‖ base64url(fp ‖ inviteSecret)`, 89 characters |
| | `inviteLink(appUrl: string, invite: string): string` | `appUrl + "join/#i=" + invite`; `RangeError` if `appUrl` does not end with `/` or the link exceeds 300 bytes |
| | `parseInvite(value: string): ParsedInvite` | the text after `#i=`; ADR, "Invite link" |
| | `mailboxId(inviteSecret: Bytes): Promise<Bytes>` | `KDF(inviteSecret, "", "mailbox id", "", 32)` |
| | `capVerifier(cap: Bytes): Promise<Bytes>` | `SHA-256(cap)`, the value the server stores |
| Pairing | `createInvite(id: Identity, now: number)` | step 1; returns `{ invite, mailboxId, offer /*9,138*/, offerVerifier /*32*/, state: InviterState }` |
| | `answerOffer(id: Identity, invite: ParsedInvite, offer: Bytes, now: number)` | step 2; returns `{ answer /*9,082*/, answerVerifier /*32*/, pending: PendingPairing }` |
| | `confirmAnswer(id: Identity, state: InviterState, answer: Bytes)` | step 3; returns `{ confirm /*146*/, contact: NewContact, sas: string }` |
| | `finishPairing(pending: PendingPairing, confirm: Bytes)` | step 4; returns `{ contact: NewContact, sas: string }` |
| | `interface NewContact { fp: Bytes; bundle: Bytes; pairSecret: Bytes /*32*/ }` | |
| Presence | `utcDay(now: number): number` | `floor(now / 86,400,000)` |
| | `pairContext(fpA: Bytes, fpB: Bytes): Bytes` | `min ‖ max`, bytewise, 64 bytes |
| | `presenceToken(pairSecret: Bytes, pairCtx: Bytes, day: number): Promise<Bytes>` | 16 bytes |
| | `connectionId(installSecret: Bytes, day: number): Promise<Bytes>` | 16 bytes |
| | `subscriptionSet(self: { installSecret: Bytes }, contacts: { pairSecret: Bytes; pairCtx: Bytes }[], now: number, appearOffline: boolean): Promise<Bytes[]>` | the complete set of the ADR, section "Pair keys and presence tokens", sorted bytewise ascending |
| Signalling | `sealSignal(keys: PairKeys, msg: SignalMessage): Promise<Bytes>` | a `seal` blob with header `01 51`, under the sender's direction key |
| | `openSignal(keys: PairKeys, blob: Bytes, now: number): Promise<SignalMessage>` | decrypts under the peer's direction key and runs the stateless checks of [Signalling](#signalling) |
| | `interface PairKeys { pairSecret: Bytes; fpSelf: Bytes; fpPeer: Bytes }` | |
| | `interface SignalMessage { type: number; sessionId: Bytes /*16*/; sentAt: number; seq: number; payload: string }` | |
| | `dtlsFingerprintSet(sdp: string): Bytes` | the encoding of the ADR, section "Signalling blobs", "DTLS fingerprints" |
| Session | `InitiatorHandshake`, `ResponderHandshake` | see [Session handshake](#session-handshake) |
| | `RecordChannel` | see [Record channel](#record-channel) |
| Constants | `REPLY_DELAY_MS = 300`, `HANDSHAKE_TIMEOUT_MS = 15_000`, `MAX_SKEW_MS = 300_000`, `SESSION_LIFETIME_MS = 86_400_000`, `MAX_MESSAGE_BYTES = 16_384` | ADR values; P4 imports them instead of copying |

`ParsedInvite` is `{ fp: Bytes /*32*/; inviteSecret: Bytes /*32*/ }`.

### Module API (behind `index.ts`)

| File role | Exports | Users |
|---|---|---|
| composite signature | `compSigKeyFromSk(sk89)`, `compSignDerand(sk, msg, ctx, rnd32)`, `compSign(sk, msg, ctx)`, `compVerify(pk, msg, sig, ctx): boolean` | identity, pairing, handshake, tests |
| composite KEM | `compKemKeyGen(seed120)`, `compEncapsDerand(ek, m32, e56)`, `compEncaps(ek)`, `compDecaps(dk, ct)` | pairing, handshake, tests |
| primitives | `kdf(ikm, salt, label, ctx, L)`, `info(label, ctx, L)`, `hkdfRaw(ikm, salt, info, L)`, `mac(k, m)`, `macVerify(k, mac, m): Promise<boolean>`, `aeadSeal`, `aeadOpen`, `sha512`, `sha512_256`, `sha256` | all files, tests |
| seal | `seal(root, label, ctx, header, extraAad, body)`, `sealDerand(…, salt32)`, `openSealed(root, label, ctx, extraAad, blob)` | pairing, signalling, tests |
| derandomized forms | `generateIdentityDerand`, `createInviteDerand`, `answerOfferDerand`, `confirmAnswerDerand`, the `Derand` steps of both handshakes | tests, the production wrappers |
| test factory | `recordChannelAt(keys, role, sendSeq, recvSeq, openedAt)`, which starts the counters near the limit | tests only |

`compVerify` returns `false` for every malformed input and never throws. A composite signature is valid only if both parts verify (RFC 10073). Signature contexts are `PREFIX ‖ "offer"`, `PREFIX ‖ "answer"`, `PREFIX ‖ "hs-responder"` and `PREFIX ‖ "hs-initiator"` (ADR, "Primitives").

Origin: the task brief of P1 (identity, bundle, invite, KEM, signature, presence token, pairing, handshake state machine, AEAD channel with counters); the ADR for every formula and size. The split into package API and module API is this spec.
Rationale: P2, P4 and P5 need the package API only. The module API exists for the tests and for the crypto files themselves; a fixed salt or KEM randomness outside them would break the nonce rule or the confidentiality of a session.
Limits: TypeScript does not enforce the split. Criterion 40 does.

## Behaviour

### Stored identity

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | format version `0x01` |
| 1 | 89 | `sk = mldsaSeed ‖ edSK` |
| 90 | 32 | `installSecret` |
| 122 | 2,651 | bundle |
| | 2,773 | total |

`loadIdentity` throws `OnlineCryptoError` on another length or version, on an invalid bundle, and when the public key derived from `sk` differs from the key in the bundle. It recomputes `fp`.

Origin: the ADR stores `sk`, the bundle and `installSecret` ("Identity bundle and fingerprint"); the layout is this spec.
Rationale: P2 stores one byte string. A damaged record then fails when the app loads it, not later at the first signature in front of a contact.
Limits: nothing checks `installSecret`; a damaged one changes the padding tokens and the connection ID, which no peer verifies. The check costs one ML-DSA-87 key generation from the seed (2.7 ms median on a desktop, ADR "Cost") per load. The format is local to one installation and needs no protocol version.

### Invite

`parseInvite` accepts exactly the form of the ADR, section "Invite link": the prefix `v1.`, then 86 base64url characters (RFC 4648, section 5) without padding, which decode to 64 bytes and re-encode to the same 86 characters. Anything else, including whitespace and an upper-case `V`, throws `OnlineCryptoError`. The parser does no I/O and keeps nothing; where the parsed invite lives is P2's concern (ADR: memory only).

### Pairing

```mermaid
sequenceDiagram
  participant A as A (inviter)
  participant M as Mailbox (P3)
  participant B as B (invitee)
  A->>A: createInvite(idA, now)
  A->>M: write offer + offerVerifier (P4)
  A-->>B: QR code or link: invite
  B->>B: parseInvite(value)
  B->>M: read offer (P4)
  B->>B: answerOffer(idB, invite, offer, now)
  B->>M: write answer + answerVerifier (P4)
  A->>M: read answer (P4)
  A->>A: confirmAnswer(idA, state, answer)
  A->>M: write confirm with capA (P4)
  B->>M: read confirm (P4)
  B->>B: finishPairing(pending, confirm)
```

Each step runs the checks of the ADR, section "Pairing over the mailbox", in the order the ADR gives, and throws `OnlineCryptoError` at the first failed check. A step that throws returns no blob, no secret and no contact.

| Step | Random inputs of the `Derand` form (ADR, "Randomness") | State it returns |
|---|---|---|
| `createInvite` | `inviteSecret` 32, `inviteKemSeed` 120, `nA` 32, `capA` 32, offer `rnd` 32, offer `salt` 32 | `InviterState { fpA, inviteSecret, inviteKemSeed, nA, capA, mailboxId, createdAt, expiresAt }` |
| `answerOffer` | `capB` 32, `m` 32, `e` 56, answer `rnd` 32, answer `salt` 32 | `PendingPairing { fpA, bundleA, mailboxId, ss, tp, cA, pairSecret, confirmKey, capB }` |
| `confirmAnswer` | confirm `salt` 32 | none; the caller deletes `InviterState` as the ADR says |
| `finishPairing` | none | none |

- `expiresAt = createdAt + 86,400,000`. `answerOffer` fails when `now > expiresAt + 300,000` or `expiresAt > now + 86,700,000` (24 hours plus 300 s). `expiresAt` is decoded with `BigInt`; a value above `Number.MAX_SAFE_INTEGER` fails.
- The SAS is a string of exactly six decimal digits with leading zeros, `be64(MAC(nA, PREFIX ‖ "sas" ‖ TP)[0..8)) mod 1,000,000`, computed with `BigInt`. Grouping it as `123 456` is P6.
- The step that failed tells the caller which message P6 shows. A failure in `parseInvite` or `answerOffer` maps to "invalid or expired invite"; a failure in `confirmAnswer` or `finishPairing` maps to "pairing failed" (ADR, "Errors"). The module itself returns no text.
- The SAS commitment check `H(PREFIX ‖ "sas commit" ‖ nA) = cA` and the fingerprint checks compare public values and may use a JavaScript byte comparison. The confirmation MAC uses `macVerify`.

### Presence

The functions implement the ADR, section "Pair keys and presence tokens", without change. `subscriptionSet` returns the empty list when `contacts` is empty or `appearOffline` is true. Otherwise it uses `T = 8 × ceil(n / 8)` slots, adds the token of day d + 1 from 23:50:00.000 UTC and the token of day d − 1 before 00:10:00.000 UTC, and sorts bytewise ascending. Duplicates cannot occur except by a collision of a 128-bit output; the function does not remove them.

### Signalling

`sealSignal` builds the body `u8(type) ‖ sessionId ‖ u64(sentAt) ‖ u32(seq) ‖ UTF-8(payload)` and calls `seal` with `root = pairSecret`, `label` = the sender's direction, `ctx = pairContext(fpSelf, fpPeer)`, header `01 51` and an empty `extraAad`. It throws `RangeError` on caller errors: an unknown type, a payload where the type requires none, a non-zero `seq` for types `0x09` and `0x0A`, or a blob above 16,384 bytes.

`openSignal` throws `OnlineCryptoError`, and changes nothing, when any of these holds:

| Check | Source |
|---|---|
| the blob is shorter than 79 bytes or longer than 16,384, or the header is not `01 51` | ADR, "Signalling blobs", "Sizes at a glance" |
| AEAD fails under the key of the **peer's** direction | ADR, direction keys |
| the type is not `0x01` to `0x0A` or `0x10` to `0x1F` | ADR, type table |
| a type `0x04`, `0x05`, `0x08`, `0x09` or `0x0A` carries a payload; a type `0x09` or `0x0A` has `seq ≠ 0` | ADR, body table |
| the payload is not valid UTF-8 (fatal decoding) | this spec |
| `|now − sentAt| > 300,000` | ADR, "Signalling blobs" |

The rules that need state (seen-set, live session, `seq` monotony, challenge window, daily offer limit, probe tracking, glare) belong to P4 ([Non-goals](#non-goals)).

`dtlsFingerprintSet` reads every `a=fingerprint:` line of the SDP text, session and media level (RFC 8122 syntax), lowercases the hash name, decodes the colon-separated hex digest case-insensitively, removes duplicates, sorts the entries bytewise ascending and encodes `u8(n) ‖ entry_1 ‖ … ‖ entry_n`. It throws `OnlineCryptoError` if n = 0, if a hash name is not `sha-256`, `sha-384` or `sha-512`, or if a digest has the wrong length (32, 48, 64 bytes).

Origin: the ADR for the codec and checks. Case-insensitive hex is this spec: both sides read the same SDP text, so the rule only has to be deterministic. The ADR, section "Consequences", gives the DTLS fingerprint extraction to P4; this spec moves the pure parser to P1, because `T0` and the layer C vectors depend on it, and P4 calls it.
Rationale: the codec holds every key and every byte layout, so P4 never handles a key. The stateful rules need storage and timers, which this module does not have.
Limits: `openSignal` does not prove freshness beyond the 300 s window; P4's seen-set and `seq` rules do.

### Session handshake

```mermaid
stateDiagram-v2
  direction LR
  state "Initiator" as I {
    [*] --> AwaitHelloR: start → HELLO_I
    AwaitHelloR --> Established: onHelloR ok → FINISH_I, RecordChannel
    AwaitHelloR --> Dead: any failure or now > openedAt + 15 s
  }
  state "Responder" as R {
    [*] --> AwaitHelloI: create
    AwaitHelloI --> AwaitFinish: onHelloI ok → HELLO_R
    AwaitFinish --> Established2: onFinishI ok → RecordChannel
    AwaitHelloI --> Dead2: any failure or timeout
    AwaitFinish --> Dead2: any failure or timeout
  }
```

```ts
interface SessionParams {
  sessionId: Bytes;      // 16, from the signalled 0x01
  self: Identity;
  peerBundle: Bytes;     // pinned: the contact's stored bundle
  pairSecret: Bytes;     // 32
  dtlsI: Bytes;          // dtlsFingerprintSet of the 0x01 SDP
  dtlsR: Bytes;          // dtlsFingerprintSet of the 0x02 SDP
  openedAt: number;      // when the DataChannel opened
}
InitiatorHandshake.start(p): Promise<{ hs: InitiatorHandshake; helloI: Bytes /*1,675*/ }>
hs.onHelloR(msg: Bytes, now: number): Promise<{ finishI: Bytes /*4,808*/; sendNotBefore: number; channel: RecordChannel }>
ResponderHandshake.create(p): ResponderHandshake
hs.onHelloI(msg: Bytes, now: number): Promise<{ helloR: Bytes /*6,464*/; sendNotBefore: number }>
hs.onFinishI(msg: Bytes, now: number): Promise<RecordChannel>
hs.expired(now: number): boolean   // now > openedAt + 15,000
hs.destroy(): void                 // zeroise, then dead
```

- The message layouts, `T0` with `pskMode 0x01`, the key schedule `TH1` to `TH5`, the signature contexts and the finished MACs are those of the ADR, section "Session handshake". `psk = KDF(pairSecret, "", "session psk", pairCtx, 64)`.
- `sendNotBefore = now + REPLY_DELAY_MS`, where `now` is the arrival time that the caller passes. P4 must not send the reply earlier.
- Every method first checks `now ≤ openedAt + 15,000`; after that it fails.
- The initiator runs every check of HELLO_R (length, header, `Decaps`, `fin_R`, `sig_R` against `peerBundle`) and decides only after all of them; it returns no partial result. The responder checks FINISH_I the same way.
- A method called in the wrong state (a second HELLO_I, FINISH_I before HELLO_R, any call after `Established`) fails and kills the object.
- After a failure or `destroy()` the object is dead. On success it overwrites `ss`, the finished keys and its ephemeral KEM secrets with zeros, as far as JavaScript allows.
- The `Derand` forms take `{ ekSeed /*120*/, nonceI /*32*/ }` (start), `{ m, e, nonceR, rnd }` (onHelloI) and `{ rnd }` (onHelloR).

### Record channel

```ts
class RecordChannel {
  readonly role: 'initiator' | 'responder';
  seal(body: Bytes, now: number): Promise<Bytes>;           // innerType 0x01
  sealClose(reason: 0 | 1 | 2 | 3, now: number): Promise<Bytes>;
  open(record: Bytes, now: number): Promise<{ kind: 'app'; body: Bytes } | { kind: 'close'; reason: 0 | 1 | 2 | 3 }>;
  readonly dataRecordsLeft: number;                       // until the send limit
  destroy(): void;
}
```

- Record format, nonce `u8(dir) ‖ 00 00 00 ‖ u64(seq)`, the AAD `record[0..2)` and the keys `key_IR`, `key_RI` follow the ADR, section "Records, limits and close".
- Each call reserves its `seq` before its first `await`, so concurrent calls get distinct counters in call order. `open` must be called in arrival order.
- `seal` throws `RangeError` when the next send `seq` is 2^24 − 1, because that record must be `sealClose(1)`; `dataRecordsLeft` lets P4 see it coming. A body above 16,365 bytes throws `RangeError`.
- `open` fails on each of these:
  - a record above 16,384 bytes or below 19;
  - a header other than `01 17`;
  - AEAD failure at the expected `seq`;
  - an inner type other than `0x01` or `0x02`;
  - a close body that is not exactly one byte from `0x00` to `0x03`;
  - at `seq` 2^24 − 1, any record except a close with reason `0x01`;
  - any record after a close.
- Both `seal` and `open` fail when `now > openedAt + 86,400,000`; P4 then opens a new session (ADR: no rekeying).
- After sending or receiving a close, the channel accepts no further call except `destroy()`.
- A failed `open` kills the channel, so a replayed, skipped, reordered or reflected record ends the session (ADR, "Errors").

## Errors

| Cause | Thrown | Detail visible to the caller |
|---|---|---|
| Network input fails any check: length, version, type, suite, base64url form, AEAD, MAC, signature, KEM, fingerprint, expiry, skew, state, timeout, counter limit on receive | `OnlineCryptoError` | none |
| An exception from a noble function or WebCrypto during the processing of network input | `OnlineCryptoError`, the original is discarded | none |
| A caller error with local input: a wrong length of a local secret, a `seal` at the data limit, a payload that the type forbids, an `appUrl` without `/` | `RangeError` or `TypeError` | a message for the developer, never secret bytes |

`OnlineCryptoError` has the constant message `"online crypto failure"`, no `cause`, and no own enumerable property. Two instances from different checks are indistinguishable except by stack trace. A caller MUST treat every thrown value from this module as a failure of the whole operation; the module guarantees only that failures due to network input are `OnlineCryptoError`. There is no fallback: no retry with another version or suite, no unencrypted mode.

Origin: the ADR, section "Errors" (uniform failure, no reason to the peer, no fallback); the task brief of P1 (one opaque error class for authentication failures). The split between network input and caller errors is this spec.
Rationale: a reason code is an oracle; if it reached the peer or a log, it would tell an attacker which check its forgery passed. The caller knows which step it called, and that is enough to pick the user message.
Limits: the order of the checks inside a step is not observable through the error. Tests check it through spies on the primitives (for example, no `Decaps` call after an outer AEAD failure).

## Randomness

The ADR, section "Randomness" (D14), applies to this module without change. Every random value of the ADR's table is a named parameter of a `Derand` function; the production wrapper draws it with `random(n)` and passes it. Production code passes noble's random inputs itself (`extraEntropy` for ML-DSA, the message `m` of `encapsulate`, the X448 secret) and never lets a library draw them. No code assigns to `crypto.getRandomValues` or `globalThis.crypto`, passes a random source to noble, or exports a setter for randomness.

Origin: the ADR, D14 and the review finding R7 of 2026-12-06.
Rationale: the task brief of P1 asks for "an injectable random source for tests". ADR 0006 rejects exactly that (Alternatives, "An injectable random source for tests"). Such a hook ships in the bundle. Once a leftover flag or an XSS reaches it, every key, salt and nonce becomes predictable. The `Derand` functions give tests the same control without such a hook. This spec follows the ADR, because the brief itself calls the ADR final.
Limits: the browser's own randomness in WebRTC is outside this rule.

## Budgets

| Budget | Value | How it is checked | Source |
|---|---|---|---|
| Message sizes | bundle 2,651; stored identity 2,773; invite value 89 characters; link from a 55-character app URL 152 bytes; offer 9,138; answer 9,082; confirm 146; ping and pong 79; HELLO_I 1,675; HELLO_R 6,464; FINISH_I 4,808; record overhead 19 | unit tests, exact | ADR, "Sizes at a glance"; this spec for the stored identity |
| CPU per handshake side, Node.js 24 on a desktop | median ≤ 30 ms over 50 handshakes | a bench script in `web/bench/`, run by hand; not a CI gate | ADR "Cost" measured 21.6 ms; the 40 % headroom is this spec |
| ML-DSA-87 signing on phones | at least 1,000 signing times on the slowest phone the owner has; if the largest exceeds 150 ms, the reply delay becomes twice that value in the ADR and in `REPLY_DELAY_MS` | a bench page that the owner opens in Safari on an iPhone and in Chrome on an Android phone; results recorded in the ADR | ADR, "Session handshake", "Reply deadline" |
| Code size | the crypto chunk adds at most 150 KB gzip to the lazy online chunk; the eager chunks contain no `@noble` module | `vite build` output; the measured size is recorded in the build report of the plan | the gzip ceiling is this spec and not measured; the lazy rule is the plan, "Opt-in" |
| Vector fixtures | at most 5 MB in total under `web/src/online/crypto/vectors/` | a test sums the file sizes | this spec |

Origin: as in the column "Source".
Rationale: the sizes are part of the wire format, so they are exact. CPU numbers vary with machine load (the project measured throttling before), so they inform a decision and do not gate CI.
Limits: 150 KB gzip is a ceiling chosen before any measurement; if the measured size exceeds it, the builder reports the number instead of changing the code to meet it.

## Supply chain

Steps for the new dependencies, in this order. The rules come from `docs/supply-chain.md`; the versions from the ADR, D6.

1. On the day of the install, read the npm registry entries (`npm view <pkg> time versions`) of `@noble/post-quantum`, `@noble/curves`, `@noble/hashes` and `@noble/ciphers`. Confirm that 0.7.1, 2.4.0, 2.4.0 and 2.4.0 are older than 14 days (the ADR read 2026-08-27). Read the GitHub security advisories and OSV for each package and version. If a newer version that is older than 14 days fixes a security issue, stop and report it to the owner: D6 pins the versions, and changing them changes the ADR.
2. Check that the npm in use honours the cooldown: `npm config get min-release-age` in `web/` prints `14`. Use the npm of devenv (11.19.0), not one from outside.
3. In `web/`: `npm install --save-exact @noble/post-quantum@0.7.1 @noble/curves@2.4.0 @noble/hashes@2.4.0`, as `dependencies`. `ignore-scripts=true` from `web/.npmrc` applies.
4. Check the lock file: `npm ls @noble/hashes @noble/curves @noble/ciphers` shows one copy of each at 2.4.0; the only new packages are the four noble packages; every entry has an `integrity` hash; no package has an `install`, `preinstall` or `postinstall` script.
5. Run `npm audit signatures` in `web/` and record its result (registry signatures and provenance attestations).
6. Record the licence of each package (the noble READMEs name MIT) in the commit message.
7. No `overrides` entry, no range, no `latest`.
8. The layer C generator `scripts/online/gen-protocol-vectors.py`: a PEP 723 header with exact versions, `exclude-newer` under `[tool.uv]` set to an absolute date at least 14 days in the past, and `gen-protocol-vectors.py.lock` from `uv lock --script`, both committed. It needs OpenSSL 3.5 or later for ML-KEM and ML-DSA. The system `openssl` on the development machine is LibreSSL 3.3.6 (measured 2026-12-06), so the generator takes OpenSSL from Nix and writes the `openssl version` output into the vector file.
9. Vector extracts: the extract script records, per fixture, the source URL, the commit and the SHA-256 of the original file. Before committing an extract, the builder checks the licence of its source repository (ACVP-Server, Wycheproof, `lamps-wg/draft-composite-sigs`, `lamps-wg/draft-composite-kem`) and records it next to the fixture.
10. If a sandbox blocks a download, the builder reports it as a blocker and does not work around it.

## Done looks like

Each criterion is a test in `web/` unless it says otherwise. Expected values come from the named source, never from the output of the code under test. Boundary tests check both sides. Each negative test must be seen red against a mutation of the check it covers (skill `testing`). "Owner" in the column "Phase" means the row is a manual task for the project owner; "P2" or "P4" means the ADR lists the test, and that phase writes it.

### Layer A: primitives

| # | Criterion | Source |
|---|---|---|
| 1 | ML-KEM-1024 key generation from seed, encapsulation with fixed `m` and decapsulation, including implicit rejection, give the expected bytes; invalid encapsulation keys are rejected | ACVP-Server `ML-KEM-keyGen-FIPS203`, `ML-KEM-encapDecap-FIPS203`; Wycheproof `mlkem_1024_test.json`, `mlkem_1024_encaps_test.json`, `mlkem_1024_keygen_seed_test.json`, `mlkem_1024_semi_expanded_decaps_test.json` |
| 2 | ML-DSA-87 key generation from seed, deterministic signing with context and verification, including malformed signatures, give the expected results, through the same noble options (`context`, `extraEntropy`) that the module uses | ACVP-Server `ML-DSA-keyGen-FIPS204`, `ML-DSA-sigGen-FIPS204`, `ML-DSA-sigVer-FIPS204`; Wycheproof `mldsa_87_sign_seed_test.json`, `mldsa_87_sign_noseed_test.json`, `mldsa_87_verify_test.json` |
| 3 | X448 function vectors (1 and 1,000 iterations) and the Diffie-Hellman example; low-order and non-canonical inputs | RFC 7748, sections 5.2 and 6.2; Wycheproof `x448_test.json` |
| 4 | Ed448, pure mode, including the vector with context `foo`; malleability and wrong lengths | RFC 8032, section 7.4; Wycheproof `ed448_test.json` |
| 5 | SHA-512, SHA-512/256 (the `sha512`, `sha512_256` helpers) | ACVP-Server `SHA2-512-1.0`, `SHA2-512-256-1.0` |
| 6 | SHA3-256, SHAKE256 | ACVP-Server `SHA3-256-2.0`, `SHAKE-256-FIPS202` |
| 7 | HMAC-SHA-512 through `mac` and `macVerify` (valid and invalid tags) | RFC 4231; ACVP-Server `HMAC-SHA2-512-2.0`; Wycheproof `hmac_sha512_test.json` |
| 8 | HKDF-SHA-512 through `hkdfRaw`, including an empty salt | Wycheproof `hkdf_sha512_test.json` (RFC 5869 has no SHA-512 case) |
| 9 | AES-256-GCM through `aeadSeal` and `aeadOpen`: 96-bit nonces, 128-bit tags, tag failures | ACVP-Server `ACVP-AES-GCM-1.0`; NIST CAVP `gcmtestvectors.zip`; Wycheproof `aes_gcm_test.json` |

### Layer B: composites and worked examples

| # | Criterion | Source |
|---|---|---|
| 10 | `compSigKeyFromSk(sk)` gives the vector's `pk`; `compVerify` accepts `s` and `sWithContext`; a one-bit change of the message fails | RFC 10073 vectors, `lamps-wg/draft-composite-sigs`, `src/testvectors.json`, entry `id-MLDSA87-Ed448-SHAKE256` |
| 11 | `compKemKeyGen` from the vector's `dk` gives `ek`; `compDecaps(dk, c)` gives `k` | draft-24 vectors, `lamps-wg/draft-composite-kem`, `src/testvectors.json`, entry `id-MLKEM1024-X448-SHA3-256` |
| 12 | `info("presence", c, 16)` with a 68-byte `c` is `00 10 ‖ 21 ‖ "marble-lantern/online/v1/presence" ‖ 44 ‖ c`, 105 bytes | ADR, "Conventions", worked example |
| 13 | A MAC whose first 8 bytes are `FF` gives the SAS `551615` | ADR, "SAS", worked example |
| 14 | `utcDay` of 2026-12-06T00:00:00.000Z is 20,793; of 2026-12-05T23:59:59.999Z, 20,792 | ADR, "Terms" |
| 15 | Every size of the row "Message sizes" in [Budgets](#budgets) | ADR, "Sizes at a glance" |
| 16 | `inviteLink` with a 55-character app URL ending in `/` gives 152 bytes; an app URL without `/` gives `RangeError` | ADR, "Invite link" |

### Layer C: protocol vectors

| # | Criterion | Source |
|---|---|---|
| 17 | `scripts/online/gen-protocol-vectors.py` exists, written by the generator author from the ADR alone, and writes `web/src/online/crypto/vectors/protocol-v1.json` with the inputs and outputs the ADR lists (section "Layer C") | ADR, "Layer C"; supply chain step 8 |
| 18 | The generator's hand-written HKDF passes the Wycheproof `hkdf_sha512` vectors before it writes any output | ADR, "Layer C" |
| 19 | The `Derand` functions reproduce every pairing output byte for byte: bundle, fingerprint, invite, mailbox ID, `cA`, the three blobs, `kBody`, `TP`, pair secret, confirm key and SAS, for both pairing cases (the second with a MAC prefix of at least 2^53) | `protocol-v1.json` |
| 20 | The presence functions reproduce the tokens at the six instants, the subscription sets for n = 8 and n = 100 at the same instants, and the connection IDs of two days | `protocol-v1.json` |
| 21 | The session functions reproduce one signalling blob of each type `0x01` to `0x0A`, `T0`, the three handshake messages, `TH1` to `TH5`, both finished MACs, both data keys and the first three records in each direction | `protocol-v1.json` |
| 22 | The builder never edits `protocol-v1.json` or the generator. A mismatch is resolved against the ADR text; if the ADR is ambiguous, the owner amends it and both sides follow | ADR, "Limits" of the test plan; this spec |

### Negative tests

| # | Criterion | Phase | Source |
|---|---|---|---|
| 23 | Invite parser rejects: missing `v1.`; `v2.`; 63 and 65 decoded bytes; a character outside base64url; padding `=`; a non-canonical last character; an empty payload; whitespace | P1 | ADR, "Negative tests" |
| 24 | Invite page: the service worker sends `join/` to the network; the fragment leaves `location.href` and the history entry; no storage write holds the invite | P2 | ADR, "Negative tests" |
| 25 | Composite signature rejects: a valid ML-DSA part with an invalid Ed448 part, and the reverse; swapped parts; 1 byte short; the wrong context (an offer signature checked as an answer); a plain ML-DSA-87 signature of `M` without the composite prefix | P1 | ADR, "Negative tests" |
| 26 | Composite KEM rejects each low-order X448 point of Wycheproof in `ek_I` and in `ct_R`, and an ML-KEM key with a coefficient ≥ 3,329; a modified `ct_R` gives another `ss`, so `fin_R` fails | P1 | ADR, "Negative tests"; FIPS 203, section 7.2 |
| 27 | Pairing rejects: a flipped tag in each blob kind and in the inner answer layer; a bundle whose fingerprint differs from the link; an invalid `sig_A` or `sig_B`; an offer for another mailbox; `expiresAt` at `now − 300,000` (accepted) and 1 ms past it (rejected); the own fingerprint; a valid outer answer with a garbage inner layer; a wrong confirmation MAC; an `nA` that does not match `cA` with a correct MAC; a confirmation under a key from another `ss` | P1 | ADR, "Negative tests" |
| 28 | Pairing outcomes that need storage or the server: a refused confirmation write stores no contact; an answer to a taken slot shows "invite already used"; an existing contact stays unchanged after a failed `finishPairing` | P2, P4 | ADR, "Negative tests" |
| 29 | Mailbox server rules (capabilities, order of slots, no verifier in a read) | P3 | ADR, "Negative tests" |
| 30 | `openSignal` rejects: an own blob reflected back (own direction key); `sentAt` at ±300,001 ms (and accepts ±300,000); a blob of another pair; an unknown type; a payload on a type that forbids it; a non-zero `seq` on `0x09` or `0x0A` | P1 | ADR, "Negative tests"; ADR, "Signalling blobs" |
| 31 | Signalling rules with state: `seq` not increasing; a replayed `0x01` within 15 minutes, also after a reload; the challenge window at 60,000 and 60,001 ms; the 50th and 51st offer of a day; every ICE restart case of the ADR list; the positive restart case | P4 | ADR, "Negative tests" |
| 32 | `dtlsFingerprintSet` rejects an SDP without `a=fingerprint`, with `sha-1`, and with a digest of the wrong length; it gives the same bytes for lines in another order or with duplicates | P1 | ADR, "DTLS fingerprints"; RFC 8122 |
| 33 | Presence: equal tokens on both sides (role independence); different tokens for other days and other pairs; subscription sets for n = 8 and n = 100 are multiples of 8 and equal at 23:59:59.999 and 00:00:00.000; empty for n = 0 and for "appear offline" | P1 | ADR, "Negative tests" and "Pair keys and presence tokens" |
| 34 | Presence with state: a ping from the own installation gets no pong; a pong with an unknown probe, after 30,001 ms, or a second time is dropped; a contact shows online only after a valid pong; a second tab opens no WebSocket | P4 | ADR, "Negative tests" |
| 35 | Handshake rejects: version 2; suite 2; every message 1 byte short and 1 byte long; a wrong `sessionId`; a DTLS set that differs from the session's; `sig_R` from another contact's key; a wrong `fin_R` or `fin_I`; a HELLO_R from another session; FINISH_I before HELLO_R; a second HELLO_I; `pskMode 0x02`; a call at `openedAt + 15,001`. `sendNotBefore` is exactly arrival + 300 for HELLO_R and FINISH_I | P1 | ADR, "Negative tests" |
| 36 | Handshake timing on the wire: no HELLO_R at 299 ms, HELLO_R at 300 ms, the same for FINISH_I; no FINISH_I within 15 s ends the session | P4 | ADR, "Negative tests" |
| 37 | Record channel rejects: a record sent twice; a skipped record; two records swapped; a record reflected to its sender; a changed header byte; 16,385 bytes; a data record at `seq` 2^24 − 1; any record at `seq` 2^24; any record after a close. It accepts a close with reason `0x01` at `seq` 2^24 − 1. `seal` at the data limit throws `RangeError`. A call after `openedAt + 86,400,000` fails | P1 | ADR, "Negative tests" and "Records, limits and close" |
| 38 | Uniform failure in this module: after each failure of criteria 23, 25 to 27, 30, 32, 35 and 37, the object is dead, the next call throws `OnlineCryptoError`, and the call returned no bytes. Two errors from different checks have equal `message`, no `cause` and no own enumerable keys | P1 | ADR, "Errors"; this spec |
| 39 | Uniform failure on the wire: after each failure, a spy on the DataChannel shows nothing more was sent | P4 | ADR, "Negative tests" |

### Randomness, static checks and boundaries

| # | Criterion | Source |
|---|---|---|
| 40 | A static check (a Vitest test that scans the sources, plus the same scan on the `vite build` output) fails if code under `web/src/` outside `web/src/online/crypto/` and its tests calls a `Derand` function, `sealDerand` or `recordChannelAt`; if any code assigns to `crypto.getRandomValues` or `globalThis.crypto`; if any code passes a random source to a noble function; if a file under `web/src/online/crypto/` imports `hybrid.js`, a `node:` module, or uses a forbidden global of [Module boundaries](#module-boundaries) or `Date.now`, `performance.now` or `Math.random`. Each part is seen red once against a planted violation | ADR, "Negative tests" (randomness); this spec (globals, clock) |
| 41 | Two `seal` calls with equal arguments give different salts and ciphertexts (red against a constant-salt mutation); two production `compEncaps` calls to one `ek` give different `ct`; two production `compSign` calls give different signatures | ADR, "Negative tests" |
| 42 | A spy on `crypto.subtle.verify` sees one call per MAC check in `finishPairing`, `onHelloR` and `onFinishI`; no MAC is compared in JavaScript | ADR, "Conventions" (`MAC`) |
| 43 | `loadIdentity(serialiseIdentity(id))` gives an identity with the same `fp`, `sk` and `installSecret`; a flipped byte in `sk` or in the bundle, a wrong length or a version other than `0x01` throws `OnlineCryptoError` | this spec, "Stored identity" |
| 44 | `parseBundle` rejects 2,650 and 2,652 bytes, version `0x02` and suite `0x02`; `pinBundle` rejects a valid bundle with another fingerprint | ADR, "Identity bundle and fingerprint" |
| 45 | The module's tests pass in Vitest with `environment: 'node'` and without jsdom; `npm run typecheck` passes | this spec, "Module boundaries" |
| 46 | `vite build` produces no eager chunk that contains a `@noble` module or a file of `web/src/online/`; the gzip size of the crypto chunk is reported | plan, "Opt-in"; this spec, "Budgets" |

### Manual tasks of P1

| # | Task | Phase | Source |
|---|---|---|---|
| 47 | Bench script: 50 handshakes per side in Node.js 24; the medians go into the build report. The machine's load average is recorded with them | P1 | ADR, "Cost"; this spec, "Budgets" |
| 48 | Phone bench page: at least 1,000 ML-DSA-87 signing times in Safari on an iPhone and in Chrome on an Android phone; the result and any change of `REPLY_DELAY_MS` go into the ADR | Owner (runs it), P1 (builds the page) | ADR, "Reply deadline" |
| 49 | Check whether the default backups of macOS, iOS, Android and Windows include the browser's IndexedDB; record the result in the ADR, section "Key storage" | Owner or P1 research | ADR, "Key storage" |
| 50 | Check whether `draft-ietf-lamps-pq-composite-kem` has an RFC number and whether anything changed against draft-24; record it in the ADR | P1 | ADR, "Key agreement", "When to revisit" |
| 51 | Supply chain steps 1 to 9 done, with the outputs of steps 1, 4 and 5 in the build report | P1 | `docs/supply-chain.md`; this spec, "Supply chain" |

## Decided

| Item | Value |
|---|---|
| Location | `web/src/online/crypto/`; tests next to the code as `*.test.ts`; vectors in `web/src/online/crypto/vectors/`; generator and extract scripts in `scripts/online/` |
| Libraries | `@noble/post-quantum` 0.7.1, `@noble/curves` 2.4.0, `@noble/hashes` 2.4.0, exact pins (ADR, D6) |
| Randomness | `Derand` functions plus production wrappers; no injectable source (ADR, D14) |
| Time | an explicit `now` parameter; no clock in the module |
| Error contract | `OnlineCryptoError` for network input, `RangeError` or `TypeError` for caller errors |
| State objects | plain data, structured-clone-able |
| Constants | exported from `index.ts`; P4 imports them |
| DTLS fingerprint parser | in P1, called by P4 (departure from the ADR's phase list, see [Signalling](#signalling)) |

Origin: the ADR, the task brief of P1 and the existing layout of `web/` (tests next to the code, `web/bench/`).
Rationale: P2 and P4 run in parallel with P1 or after it, so the names they import must be fixed first.
Limits: if the owner answers the ADR's open question 4 with ML-DSA-65, or question 5 with another draft, the sizes, the vectors and this spec change before the build.

## Left to the builder

- The file layout inside `web/src/online/crypto/` and internal helper names, within the export rules above.
- Whether the handshake state machines are classes or closures, as long as the methods and their contract stay.
- How the tests reach the order of checks inside a step (spies on primitives, or a module-internal hook that the static check confines to tests).
- The fixture format of the layer A and B extracts and the extract script, within the 5 MB budget.
- Whether the bench script and the phone bench page share code.
- How zeroisation is done; it is best effort (ADR, "Conventions").

## Other documents that must follow

- The P3 spec [`2026-12-06-signal-worker.spec.md`](2026-12-06-signal-worker.spec.md) defines 32-byte tokens and an append-only mailbox. This module produces 16-byte tokens, 32-byte mailbox IDs and three write-once slots with capability verifiers (ADR, "Consequences"). P3 must change before P4 connects the two.
- The ADR is still "proposed". This spec follows its text of 2026-12-06. A change by the owner to D1 to D14 changes this spec first.
