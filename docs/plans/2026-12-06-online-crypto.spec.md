# Spec: online crypto module (`web/src/online/crypto/`, phase P1)

**TL;DR:** `web/src/online/crypto/` implements protocol version 1 of [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md) as pure TypeScript: the identity, the invite, the pairing with its required code comparison (SAS), the presence tokens, the signalling codec, the session handshake and the record channel. It does no I/O, reads no clock, has no DOM dependency and draws randomness only in its production wrappers. Every failure that network input causes throws one opaque error class, `OnlineCryptoError` ([Errors](#errors)). The code follows this spec, except two functions that do not exist yet, `newSessionId` and `newProbe` ([Status](#status)).

## Status

Status on 2026-12-08. These commits on the branch `feat/online-mode` built the module:

- `136c042` (`feat(online): hybrid post-quantum crypto module (P1)`) added it, from an earlier version of this spec, before the owner made the SAS comparison required (ADR, D15) and before the attack reviews of 2026-12-06 (ADR, section "Decision log", findings R16 to R28).
- `6c267be` (`feat(online): required SAS comparison in the pairing of the crypto module (P1)`) brought the pairing to [Pairing](#pairing), with the SAS functions.
- `b67574a` (`test(online): generator of independent protocol vectors`) and `fad36a2` (`test(online): protocol vectors v1 and the test that compares the module with them`) added layer C. `b67574a` added the generator `scripts/online/gen-protocol-vectors.py` with its lock file `gen-protocol-vectors.py.lock`; `fad36a2` added the vector file `web/src/online/crypto/vectors/protocol-v1.json` and the test `web/src/online/crypto/protocol-vectors.test.ts`.
- `1b32c74` (`feat(online-crypto): restore stored pairing state`) added the three restore functions of the [P2 spec](2026-12-08-online-contacts.spec.md), section "Restoring stored pairing state".

The state of the parts:

- **Done and kept:** `web/package.json` pins `@noble/post-quantum` 0.7.1, `@noble/curves` 2.4.0 and `@noble/hashes` 2.4.0 exactly (supply chain step 3). The layer A and B vectors sit in `web/src/online/crypto/vectors/`, with `MANIFEST.json` and `README.md`. The static check is `web/src/online/crypto/static.test.ts`; the bench script is `web/bench/online-crypto.ts`.
- **Done:** layer C. `web/src/online/crypto/protocol-vectors.test.ts` checks criteria 19 to 21 against `protocol-v1.json` and holds no `it.todo`. On 2026-12-08, `npx vitest run src/online/crypto/protocol-vectors.test.ts` in `web/` passed 73 of 73 tests.
- **Open:** `newSessionId()` and `newProbe()` of [Session and probe values](#session-and-probe-values). Neither exists under `web/src/online/crypto/` on 2026-12-08: `grep -rn newSessionId web/src/online/crypto` finds nothing, and `index.ts` exports neither. The transport (P4) needs both ([P4 spec](2026-12-08-online-transport.spec.md), "Status", precondition Pre-1).
- **For the builder of the two functions:** criteria 64 and 65 come first and are seen red against the code without the functions. The change adds no package, so no [Supply chain](#supply-chain) step applies. Every other criterion of [Done looks like](#done-looks-like) still passes afterwards.

## Terms

- **ADR:** [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), accepted on 2026-12-06. Its section "Terms" defines A, B, I, R, AEAD, KEM, bundle, fingerprint (fp), invite secret, mailbox, capability, pair secret, installation secret, presence token, probe, SAS, SAS comparison, SAS confirmation, SAS screen, pairing name, pending pairing, activation, pairing deadline, transcript, `‖` and the UTC day number. This spec uses those terms without repeating them. `PREFIX`, `H`, `KDF`, `Info`, `MAC`, `AEAD`, `seal`, `u8` to `u64` and `be64` are defined in the ADR, section "Conventions". Field and parameter names in this spec drop the ADR's underscores: `nA` is the ADR's `n_A`, `cA` is `c_A`, `fpA` is `fp_A`, and the field `tp` holds the pairing transcript hash `TP`. Glare is the case in which both sides send an SDP offer `0x01` at the same time (ADR, "Signalling blobs", "Roles and glare").
- **Abbreviations:** ADR, architecture decision record; KEM, key encapsulation mechanism; AEAD, authenticated encryption with associated data, and AAD, its associated data; MAC, message authentication code; SAS, short authentication string; ML-KEM and ML-DSA, the module-lattice KEM and digital signature algorithm of FIPS 203 and FIPS 204; NIST, the US National Institute of Standards and Technology; ACVP, its Automated Cryptographic Validation Protocol; RFC, an IETF Request for Comments; DTLS, Datagram TLS; SDP, Session Description Protocol; ICE, Interactive Connectivity Establishment; DOM, the browser's Document Object Model; XSS, cross-site scripting; QR, the QR code; UTC, Coordinated Universal Time; OSV, the Open Source Vulnerabilities database; PEP 723, Python's inline script metadata; CI, continuous integration; ASCII, the American Standard Code for Information Interchange; CAVP, NIST's Cryptographic Algorithm Validation Program; KB and MB, 10^3 and 10^6 bytes; MIT, the MIT licence. "MUST" is an absolute requirement, as in the ADR.
- **Derandomized function:** a function that takes every random value it needs as a named parameter (ADR, "Randomness"). Its name ends in `Derand`.
- **Production wrapper:** the function without the suffix. It draws each random value with `random(n)` of `random.ts`, which calls `crypto.getRandomValues`, and calls the derandomized function.
- **Network input:** bytes or text that come from the peer, the signalling server, the mailbox or a link. Everything else is local input: values that the app itself created or stored.
- **Dead object:** a handshake or record channel after a failure that kills it ([Session handshake](#session-handshake), [Record channel](#record-channel)). Every later call on it throws `OnlineCryptoError`, and it has overwritten its secret keys with zeros. Stateless functions, `InviterState` and `PendingPairing` have no dead form. For `SasComparison` the ended comparison (next item) is the equivalent; a later call with it throws `RangeError`.
- **Comparison:** the plain-data state `SasComparison` of one pending pairing on one side, from the end of step 3 (A) or step 4 (B) until activation or abort ([Pairing](#pairing)). An *ended* comparison has `ended` set to `true`; its secret fields `ss`, `tp`, `pendingPairSecret` and `sasOkKey` hold only zero bytes, and `sasShown` and `sasExpected` are the empty string `""`. Every later call with it throws `RangeError`. `mailboxId` and `cap` keep their values, because P4 needs them on the inviter's side for the delete of the mailbox on abort; the server accepts a delete only with the inviter's `capA` (ADR, "Pairing over the mailbox"; [Pairing](#pairing)).
- **Fail closed:** on any failure the function returns no partial result and changes no state that a later call could use.
- **Layer A, B, C:** the three test layers of the ADR, section "Test plan".
- **Owner:** the project owner, who takes the decisions that the ADR records (sections "Decided items" and "Decision log"). The builder reaches the owner through the build report, which the orchestrator shows to the owner.
- **devenv:** the project's development environment (`devenv.nix` at the repository root; `devenv shell` enters it). On 2026-12-06 its npm was 11.19.0 (`devenv shell -- npm --version`).
- **Builder:** the agent run that implements this spec. **Generator author:** a different agent run that writes the layer C generator from the ADR alone. **Orchestrator:** the run that starts both and commits their results.
- **Phases:** the online mode is built in phases. P1 is this module. P2 is the contacts store and the invite page (`web/src/online/contacts/`). P3 is the signalling server (`signal/`). P4 is the client transport (`web/src/online/transport/`). P5 is the game layer: the remote seat (a seat on the board that a contact plays over the network), the challenge (ADR, "Terms") and the `sync` message, which restores the game state after a reconnect (ADR, "Records, limits and close", "Reconnect"). P6 is the user interface with its German and English texts, including the SAS screen. P7 provisions the servers and the web origin. P8 writes the user documentation.
- **Online-mode plan:** the owner's plan that defines the phases. It is not stored in this repository (ADR, "References"). Its requirement "Opt-in" says: without the user's consent the app sends no network request, and the online code loads lazily through a dynamic `import()`.
- **Task brief of P1:** the work order that started the first P1 build. It is not stored in this repository; where this spec cites it, the citation names the rule that the brief contributed.
- **Build report:** the file `docs/plans/2026-12-06-online-crypto.report.md`. The builder creates it and writes into it the bench medians with the load average (criterion 47), the gzip size of the crypto chunk and the result of the scan of the build output (criteria 40 and 46), the outputs of supply chain steps 1, 2, 4 and 5, and the licences of step 6 (criterion 51). The orchestrator copies the licences into the commit message.
- **`<app origin>`:** placeholder for the web origin from which the online mode is served. P7 chooses it (ADR, "Decided items", item 1).
- **Decided by delegation 2026-12-06, revisit after the first tests:** the label of an item that the owner left to the ADR author on 2026-12-06 (ADR, "Status" and "Decided items"). The owner reviews these items after the first tests.
- **Seen red:** a negative test is seen red when the builder changes or removes the check it covers in the code, runs the test, sees it fail, and restores the check.

## Intent

The online mode needs cryptography that a stranger can review against one document. ADR 0006 is that document. This module turns it into code with a small typed surface, so that the contacts store (P2), the transport (P4) and the game layer (P5) never touch a key schedule, a nonce or a byte offset. Keeping the module pure has two reasons: the same code then runs in Node.js (tests), in every browser and in a Web Worker, and every expected test value can come from a source outside the code.

## Goals

1. An identity per installation: generate, store as one byte string, load with an integrity check, compute the fingerprint.
2. Bundle encoding and strict parsing; fingerprint pinning.
3. The invite string `v1.<86 characters>`, its strict parser and the mailbox ID.
4. Composite ML-KEM (`id-MLKEM1024-X448-SHA3-256`, IETF draft `draft-ietf-lamps-pq-composite-kem-24`, "draft-24" below) and Composite ML-DSA (`id-MLDSA87-Ed448-SHAKE256`, RFC 10073), assembled from noble parts as the ADR says.
5. The pairing exchange of the ADR: the four mailbox steps and the required SAS comparison (ADR, D15), as pure functions with state objects that P2 can store in IndexedDB as they are. The only function that returns a usable contact is `activateContact`, and it succeeds only after the own code check, the own sealed SAS confirmation and a verified SAS confirmation of the peer.
6. Presence: pair context, daily tokens, padding tokens, connection IDs and the full sorted subscription set at any instant.
7. The signalling blob codec with direction keys, the stateless checks and the DTLS fingerprint set.
8. The session handshake as an initiator and a responder state machine that produce and check HELLO_I, HELLO_R and FINISH_I and report the earliest send time of each reply.
9. A record channel with keys per direction, implicit counters, the record limit, the lifetime and close records.
10. One opaque error class for every failure that network input causes.
11. Tests of layers A, B and C, the negative tests that belong to this module, and the static checks on randomness.

## Non-goals

- IndexedDB, the contacts store, the stored seen-set, pending-invite storage and the storage of pending pairings, with the Web Lock per pairing and the rule that the stored state only moves forward (ADR, "SAS comparison", "Stored state across tabs"). That is P2; this module returns plain data that P2 stores.
- The `join/` page, the inline script that removes the fragment, QR encoding, Web Share and the paste field. That is P2.
- The WebSocket client, mailbox requests, reading the mailbox for the SAS confirmations, retries with the stored blobs, capabilities on the wire, the delete on abort, the timer of the pairing deadline and the Web Lock of the signalling connection. That is P4 (client) and P3 (server).
- `RTCPeerConnection`, the DataChannel, timers, the 300 ms reply delay as real waiting, the 15 s handshake timer, ICE restarts and glare. That is P4. This module computes the times; P4 waits for them.
- The acceptance rules of signalling that need state. P4 builds them on top of the codec of this module:
  - the seen-set and the live-session table;
  - `seq` monotony per sender and session;
  - the 60 s challenge window and the 50 offers per contact and UTC day;
  - the 2 s spacing between handshakes;
  - presence probe tracking (30 s window, one pong per probe).
- App messages (`innerType 0x01`, signalling types `0x10` to `0x1F`), the challenge (a game invitation, ADR, "Terms") and the `sync` message. That is P5 ([Terms](#terms), "Phases").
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
    pres["presence"] --> kdf["kdf, mac, aead"]
    id --> hash["hash: SHA-2, SHA-3, SHAKE"]
    pair --> hash
    hs --> hash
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
  hash --> noble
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
| Runtimes | Node.js 24 (Vitest, `environment: 'node'`) and current Chrome, Edge, Firefox and Safari, on the main thread and in a Web Worker. ES2022. P1's automated tests run only in Node.js (criterion 45); in P1 the module runs in a browser only on the phone bench page of criterion 48. The end-to-end tests of P4 and P6 are the first automated tests in browsers. The signalling server (a Cloudflare Worker) does not run this module; it needs only SHA-256 (ADR, "Browser and Worker support") |
| Time | no module reads `Date.now()` or `performance.now()`. Every function that depends on time takes `now` (Unix milliseconds, a safe integer ≥ 0) as a parameter |
| Randomness | only `random.ts` calls `crypto.getRandomValues`. Only production wrappers call `random.ts` |
| Package API | `index.ts` exports the production API of the table in [Public API](#public-api). It does not export a `Derand` function, `sealDerand`, a raw primitive or a test factory |
| Module API | the files behind `index.ts` export `Derand` functions and the primitives for the tests and for each other. Code under `web/src/` outside the module imports only `index.ts`; the static check of criterion 40 scans `web/src/` and enforces that. The bench files under `web/bench/` are the one exception: they may also import `compSign` from `compsig.ts`, because the package API exports no signing function and the benches measure production ML-DSA-87 signing. `web/bench/online-crypto.ts` does so today; the phone bench page of criterion 48 does the same. Vite builds only `web/index.html` and what it imports, so no bench file reaches the app bundle |
| Side effects | none at import time. No module keeps global mutable state |
| Bundle placement | the module is reachable only through a dynamic `import()` of the online code. No eager chunk of the app contains it |

Origin: the task brief of P1 (pure functions, no DOM, runs in Node.js and in a Worker; this spec reads "Worker" as a Web Worker, because the Cloudflare Worker does not use the module); ADR, "Randomness" (D14), "Conventions" and "Browser and Worker support"; the requirement "Opt-in" of the online-mode plan (lazy loading, see [Terms](#terms)). The time rule is this spec.
Rationale: a module without I/O, clock or hidden randomness has one output for one input, so every expected value can come from a vector. A small barrel keeps the dangerous forms (fixed salts, fixed KEM randomness) out of reach of P2 to P6.
Limits: the build target is ES2022 (`web/vite.config.ts`); the module needs no newer syntax. The constant `__ONLINE__` in `vite.config.ts` refers to the Vaadin Hilla build of the web UI, which the Gradle module `app` serves and whose game engines run on the server (`docs/architecture.md`, module table, row `app`); `docs/web-ui.md` also calls that build "online mode". It is not the peer-to-peer online mode of this spec; the module neither reads nor changes the constant.

## Public API

Types are TypeScript. `Bytes` is `Uint8Array`. A function with the return type `Promise<…>` is asynchronous and resolves to the object that the column "Behaviour" describes; the caller awaits it. A function without a return type in the table returns that object directly. A length in a comment is exact; any other length is an error as [Errors](#errors) defines. All state objects are plain data (`Uint8Array`, `number`, `string`, nested plain objects), so IndexedDB stores them by structured clone without a converter. Names may gain a prefix or move between files; the behaviour, the parameters and the error contract may not change without a change to this spec.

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
| Pairing | `createInvite(id: Identity, now: number, name: string): Promise<…>` | step 1; resolves to `{ invite, mailboxId, offer /*9,138*/, offerVerifier /*32*/, state: InviterState }`; `invite` is the string `v1.<86 characters>` of `encodeInvite`; `offer` is the same bytes as `state.offer`; `offerVerifier` is `capVerifier(capA)`, which P4 sends with the offer |
| | `answerOffer(id: Identity, invite: ParsedInvite, offer: Bytes, now: number, name: string): Promise<…>` | step 2; resolves to `{ answer /*9,082*/, answerVerifier /*32*/, pending: PendingPairing }`; `answer` is the same bytes as `pending.answer`; `answerVerifier` is `capVerifier(capB)`, which P4 sends with the answer |
| | `confirmAnswer(id: Identity, state: InviterState, answer: Bytes, now: number): Promise<…>` | step 3; resolves to `{ confirm /*146*/, comparison: SasComparison }` with role `'inviter'`; `confirm` is the same bytes as `comparison.confirmBlob`; no contact |
| | `finishPairing(pending: PendingPairing, confirm: Bytes, now: number): Promise<…>` | step 4; resolves to `{ comparison: SasComparison }` with role `'invitee'`; no contact |
| | `confirmSas(c: SasComparison, typed: string, now: number)` | step 5; synchronous, because it calls no WebCrypto function; checks the code the user typed; returns `{ result: 'match' \| 'own' \| 'collision' \| 'wrong' \| 'format' \| 'mismatch' \| 'expired'; triesLeft: 0 \| 1 \| 2 \| 3; comparison: SasComparison }` |
| | `sealSasOk(c: SasComparison, now: number): Promise<…>` | steps 6 and 7; resolves to `{ blob /*114*/, comparison: SasComparison }`, the own SAS confirmation (`sasOkB` for the invitee, `sasOkA` for the inviter); `blob` is the same bytes as `comparison.ownOkBlob`. A second call returns the stored bytes |
| | `openSasOk(c: SasComparison, blob: Bytes, now: number): Promise<SasComparison>` | steps 7 and 8; verifies the peer's SAS confirmation; resolves to the updated `SasComparison` |
| | `activateContact(c: SasComparison, now: number): NewContact` | steps 7 and 8; synchronous; the only function that returns a usable contact |
| | `restoreInviterState(value: unknown): InviterState`, `restorePendingPairing(value: unknown): PendingPairing`, `restoreComparison(value: unknown): SasComparison` | synchronous; validate a state that P2 read from IndexedDB and return it, or throw `OnlineCryptoError`; defined in the [P2 spec](2026-12-08-online-contacts.spec.md), section "Restoring stored pairing state", and tested by its criteria 34 to 37 |
| | `interface SasComparison` | see [Pairing](#pairing) |
| | `interface NewContact { fp: Bytes; bundle: Bytes; pairSecret: Bytes /*32*/; name: string }` | `name` is the pairing name, the default name of the contact |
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
| | `newSessionId(): Bytes` | synchronous; a new 16-byte `sessionId` from `random(16)`, drawn by the initiator for each session; see [Session and probe values](#session-and-probe-values) |
| | `newProbe(): Bytes` | synchronous; a new 16-byte `probe` from `random(16)`, drawn for each presence ping; see [Session and probe values](#session-and-probe-values) |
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
| derandomized forms | `generateIdentityDerand`, `createInviteDerand`, `answerOfferDerand`, `confirmAnswerDerand`, `sealSasOkDerand`, `sealSignalDerand(keys, msg, salt32)`, the `Derand` steps of both handshakes | tests, the production wrappers |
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
  A->>A: createInvite(idA, now, name)
  A->>M: write offer + offerVerifier (P4)
  A-->>B: QR code or link: invite
  B->>B: parseInvite(value)
  B->>M: read offer (P4)
  B->>B: answerOffer(idB, invite, offer, now, name)
  B->>M: write answer + answerVerifier (P4)
  A->>M: read answer (P4)
  A->>A: confirmAnswer(idA, state, answer, now) → comparison, no contact
  A->>M: write confirm with capA (P4)
  B->>M: read confirm (P4)
  B->>B: finishPairing(pending, confirm, now) → comparison, no contact
  Note over A,B: each device shows sasShown. Over a call or in person,<br/>each user types the other device's code
  B->>B: confirmSas(c, typed, now) → match
  B->>B: sealSasOk(c, now) → sasOkB
  B->>M: write sasOkB with capB (P4)
  A->>A: confirmSas(c, typed, now) → match
  A->>M: read sasOkB (P4)
  A->>A: openSasOk(c, sasOkB, now)
  A->>A: sealSasOk(c, now) → sasOkA
  A->>M: write sasOkA with capA (P4)
  A->>A: server accepted, or the slot holds A's own sasOkA: activateContact(c, now) → contact B
  B->>M: read sasOkA (P4)
  B->>B: openSasOk(c, sasOkA, now), activateContact(c, now) → contact A
  Note over B,M: no delete on success: the mailbox expires (ADR, step 8)
```

Each step runs the checks of the ADR, sections "Pairing over the mailbox" and "SAS comparison", in the order the ADR gives, and throws `OnlineCryptoError` at the first failed check. A step that throws returns no blob, no secret and no contact. The two users may type in either order; the diagram shows one of them. In the diagram, P2 stores each returned state before P4 sends the blob in it.

| Step | Random inputs of the `Derand` form (ADR, "Randomness") | State it returns |
|---|---|---|
| `createInvite` | `inviteSecret` 32, `inviteKemSeed` 120, `nA` 32, `capA` 32, offer `rnd` 32, offer `salt` 32 | `InviterState { name, fpA, inviteSecret, inviteKemSeed, nA, capA, mailboxId, createdAt, expiresAt, offer }` |
| `answerOffer` | `capB` 32, `m` 32, `e` 56, answer `rnd` 32, answer `salt` 32 | `PendingPairing { name, fpA, bundleA, mailboxId, expiresAt, ss, tp, cA, pendingPairSecret, confirmKey, sasOkKey, capB, answer }` |
| `confirmAnswer` | confirm `salt` 32 | `SasComparison` (inviter) with `confirmBlob`; the caller stores it and deletes `InviterState` in one transaction, as the ADR says |
| `finishPairing` | none | `SasComparison` (invitee); the caller replaces `PendingPairing` with it |
| `confirmSas` | none | the updated `SasComparison` |
| `sealSasOk` | `salt` 32, drawn only by the first call | the updated `SasComparison` with `ownOkBlob` |
| `openSasOk` | none | the updated `SasComparison` |
| `activateContact` | none | `NewContact`; the comparison has ended |

```ts
interface SasComparison {        // plain data; P2 stores it as the pending pairing
  role: 'inviter' | 'invitee';
  name: string;                  // the pairing name; local, never sent
  fpPeer: Bytes;                 // 32
  bundlePeer: Bytes;             // 2,651
  mailboxId: Bytes;              // 32
  deadline: number;              // expiresAt + 86,400,000
  ss: Bytes;                     // 32
  tp: Bytes;                     // 64
  pendingPairSecret: Bytes;      // 32; becomes NewContact.pairSecret at activation
  sasOkKey: Bytes;               // 64
  cap: Bytes;                    // 32: capA or capB
  sasShown: string;              // six digits: sas_A for the inviter, sas_B for the invitee
  sasExpected: string;           // six digits: the other code
  wrongEntries: 0 | 1 | 2 | 3;
  sasMatched: boolean;
  confirmBlob: Bytes | null;     // inviter: the 146-byte confirmation of step 3; invitee: null
  ownOkBlob: Bytes | null;       // the own 114-byte SAS confirmation once sealed; null before
  peerOkVerified: boolean;
  ended: boolean;
}
```

The stored state only moves forward (ADR, "Stored state across tabs"): `wrongEntries` never decreases, `sasMatched` and `peerOkVerified` never go from `true` to `false`, `confirmBlob` and `ownOkBlob` never change once set, and an ended comparison is never stored again. "Sealed" below means `ownOkBlob !== null`.

- `createdAt` is the `now` passed to `createInvite`, and `expiresAt = createdAt + 86,400,000`. `answerOffer` fails when `now > expiresAt + 300,000` or `expiresAt > now + 86,700,000` (24 hours plus 300 s). `expiresAt` is decoded with `BigInt`; a value above `Number.MAX_SAFE_INTEGER` fails.
- The two codes are strings of exactly six decimal digits with leading zeros: `s = MAC(nA, PREFIX ‖ "sas" ‖ TP)`, `sas_A = be64(s[0..8)) mod 1,000,000`, `sas_B = be64(s[8..16)) mod 1,000,000`, computed with `BigInt`. Grouping them as `123 456` is P6. Of the fields of a comparison, P6 shows only `name` and `sasShown`. P4 sends only `mailboxId`, `cap`, `confirmBlob` and `ownOkBlob` to the signalling server, as the ADR, "Pairing over the mailbox", defines. `sasExpected`, `ss`, `tp`, `pendingPairSecret` and `sasOkKey` never reach a screen, a log or the network, and no field of a comparison reaches a log.
- `PendingPairing` and `SasComparison` hold the pair secret as `pendingPairSecret`, not as `pairSecret`, and have no `pairCtx`. So a pending pairing does not fit the parameter types of `subscriptionSet`, `sealSignal`, `openSignal` or `SessionParams`, and TypeScript rejects it there.
- `confirmAnswer` and `finishPairing` fail when `now ≥ expiresAt + 86,400,000`, the pairing deadline.
- `name` in `createInvite` and `answerOffer` is the pairing name (ADR, "Terms"): local input; an empty string throws `RangeError`. The module sets no maximum length, because the ADR leaves it to P6. The module copies it into `InviterState`, `PendingPairing`, `SasComparison` and `NewContact`. It never enters a blob, a key derivation or a log.
- **Blobs in the state.** Each step that creates a mailbox blob puts it into the state that it returns: `InviterState.offer`, `PendingPairing.answer`, `SasComparison.confirmBlob` and `SasComparison.ownOkBlob`. P2 MUST store that state, in one IndexedDB transaction, before P4 sends the blob. P4 sends only stored blobs, retries a failed write with the same bytes until the pairing deadline, and after a reload writes each stored blob of the current state again. When the deadline passes, P4 stops retrying, and the invite or the pairing ends as the ADR, "SAS comparison", "Abort" and "Deadline and lifetimes", defines. P4 counts a refusal because the slot holds these bytes as accepted (ADR, "Pairing over the mailbox", "Writes and retries").
- **One comparison per entry, under a lock.** P2 runs `answerOffer`, `confirmAnswer`, `finishPairing`, `confirmSas`, `sealSasOk`, `openSasOk` and `activateContact` (steps 2 to 8 of the ADR) under the Web Lock whose name is `marble-lantern-pairing-` followed by the `mailboxId` in base64url. Under that lock, P2 reads the stored state from IndexedDB, passes it to the function and stores the result. For `answerOffer`, P2 stores the returned `PendingPairing` only if no pending pairing with this `mailboxId` exists; otherwise it stores nothing and discards the result (ADR, step 2). It refuses to store a state that moves backwards (ADR, "Stored state across tabs"). P2 passes a typed entry to the one comparison whose SAS screen is open, never to several.
- The code check protects only while both people run the app from `<app origin>` (ADR, residual risk 9). The module cannot see the origin; P2 and P6 name it in the share text and on the SAS screen (criterion 63).
- The inviter's comparison starts with the confirmation not yet accepted. P6 shows its code and accepts entries only after P4 has seen the confirmation accepted, in the current run of the app (ADR, step 3). The module cannot see that.
- `confirmSas(c, typed, now)` follows the ADR, "SAS comparison", step 5. It removes every U+0020 space. At `now ≥ deadline` it returns `expired` before it looks at the entry (check order below). Otherwise it checks the entry in this order. Anything but exactly six ASCII digits returns `format` and counts nothing. Digits equal to `sasShown` are the own code and count nothing. They return `own` if `sasExpected` differs from `sasShown`. If both codes are equal (about 10^-6), the comparison cannot pass, so they return `collision` (ADR, "SAS comparison", step 5, item 2). Digits equal to `sasExpected` return `match` and set `sasMatched`. Other digits return `wrong` and add 1 to `wrongEntries`; the third wrong entry returns `mismatch`. `triesLeft` is `3 − wrongEntries`. `mismatch`, `collision` and `expired` end the comparison.
- `sealSasOk(c, now)` seals the own SAS confirmation of the ADR, kind `0x44` for the invitee and `0x45` for the inviter, and stores it in `ownOkBlob`. The invitee may call it once `sasMatched` holds; the inviter once `sasMatched` and `peerOkVerified` hold. A call on a sealed comparison returns `ownOkBlob` unchanged and draws no salt.
- `openSasOk(c, blob, now)` opens the peer's SAS confirmation (kind `0x45` for the invitee, `0x44` for the inviter), checks it as the ADR says (AEAD, body length 64, MAC with `macVerify`) and sets `peerOkVerified`. The invitee may call it only on a sealed comparison. Any failed check throws `OnlineCryptoError` and ends the comparison.
- `activateContact(c, now)` requires `sasMatched`, a sealed comparison and `peerOkVerified`. It returns `{ fp: fpPeer, bundle: bundlePeer, pairSecret, name }`, with `pairSecret` a copy of `pendingPairSecret`, and then ends the comparison; the zeroing does not touch the returned contact. The inviter's caller MUST call it only after the server has accepted `sasOkA` or refused it because the slot holds `ownOkBlob` (P4); the module cannot see that. The invitee's caller does not delete the mailbox (ADR, step 8).
- Each SAS function (`confirmSas`, `sealSasOk`, `openSasOk`, `activateContact`) checks in this order, and the first check that fails decides:
  1. An ended comparison throws `RangeError`.
  2. At `now ≥ deadline`, `confirmSas` returns `expired`; `sealSasOk`, `openSasOk` and `activateContact` throw `OnlineCryptoError`. Either outcome ends the comparison. This applies also to a second `sealSasOk` on a sealed comparison; P4 resends a stored blob from the stored state, not through `sealSasOk`.
  3. A call in the wrong state throws `RangeError`, because it is a caller error: `confirmSas` after `match`; `sealSasOk` or `activateContact` before their conditions hold; `openSasOk` a second time, or by the invitee on a comparison that is not sealed.
  4. The checks of the function itself, described above.
- A `RangeError` leaves the comparison unchanged. An outcome that ends the comparison (`mismatch`, `collision`, `expired`, an `OnlineCryptoError`, a successful `activateContact`) ends the comparison object that the caller passed in, in place, as [Terms](#terms), "Comparison", defines, also when the function throws. A later call with that object therefore throws `RangeError`.
- The step that failed tells the caller which message P6 shows (ADR, "What the SAS screen says"). A failure in `parseInvite` or `answerOffer` maps to "invalid or expired invite". A failure in `confirmAnswer`, `finishPairing` or `openSasOk`, the results `expired` and `collision`, and a deadline failure map to "pairing failed" (text C11). `own` maps to text C6, `wrong` to text C7 with `triesLeft`, `mismatch` to text C8; `format` asks again. After `mismatch` and every "pairing failed", P2 discards the stored state, and on the inviter's side P4 deletes the mailbox with `capA` (ADR, "SAS comparison", "Abort"); the invitee sends no delete, because the server accepts a delete only with `capA`. After a failed `confirmAnswer`, P4 uses `InviterState.capA` and P2 discards the `InviterState`; after a failed `finishPairing`, P2 discards the `PendingPairing`; in every later case P2 discards the comparison, and on the inviter's side P4 uses `SasComparison.cap`, which holds `capA`. The module itself returns no text.
- The SAS commitment check `H(PREFIX ‖ "sas commit" ‖ nA) = cA` and the fingerprint checks compare public values and may use a JavaScript byte comparison. The confirmation MAC and the MAC of an SAS confirmation use `macVerify`. `confirmSas` compares a typed string with a local value and may use `===` (ADR, "SAS comparison", step 5).

### Presence

The functions implement the ADR, section "Pair keys and presence tokens", without change. `subscriptionSet` returns the empty list when `contacts` is empty or `appearOffline` is true. Otherwise it uses `T = 8 × ceil(n / 8)` slots, where n is `contacts.length`, adds the token of day d + 1 from 23:50:00.000 UTC and the token of day d − 1 before 00:10:00.000 UTC, and sorts bytewise ascending. Duplicates cannot occur except by a collision of a 128-bit output; the function does not remove them.

### Signalling

`sealSignal` builds the body `u8(type) ‖ sessionId ‖ u64(sentAt) ‖ u32(seq) ‖ UTF-8(payload)` and calls `seal` with `root = pairSecret`, `label` = the sender's direction, `ctx = pairContext(fpSelf, fpPeer)`, header `01 51` and an empty `extraAad`. A type without payload has `payload === ''`, which encodes to zero bytes. It throws `RangeError` on caller errors: an unknown type, a non-empty payload where the type requires none, a non-zero `seq` for types `0x09` and `0x0A`, or a blob above 16,384 bytes.

`openSignal` throws `OnlineCryptoError`, and changes nothing, when any of these holds:

| Check | Source |
|---|---|
| the blob is shorter than 79 bytes or longer than 16,384, or the header is not `01 51` | ADR, "Signalling blobs", "Sizes at a glance" |
| AEAD fails under the key of the **peer's** direction | ADR, direction keys |
| the type is not `0x01` to `0x0A` or `0x10` to `0x1F` | ADR, type table |
| a type `0x04`, `0x05`, `0x08`, `0x09` or `0x0A` carries a payload; a type `0x09` or `0x0A` has `seq ≠ 0` | ADR, body table |
| the payload is not valid UTF-8 (fatal decoding) | this spec |
| `\|now − sentAt\| > 300,000` | ADR, "Signalling blobs" |

The rules that need state (seen-set, live session, `seq` monotony, challenge window, daily offer limit, probe tracking, glare) belong to P4 ([Non-goals](#non-goals)).

`dtlsFingerprintSet` reads every `a=fingerprint:` line of the SDP text, session and media level (RFC 8122 syntax), lowercases the hash name, decodes the colon-separated hex digest case-insensitively, removes duplicates, sorts the entries bytewise ascending and encodes `u8(n) ‖ entry_1 ‖ … ‖ entry_n`. It throws `OnlineCryptoError` if n = 0, if a hash name is not `sha-256`, `sha-384` or `sha-512`, or if a digest has the wrong length (32, 48, 64 bytes).

Origin: the ADR for the codec and checks. Case-insensitive hex is this spec: both sides read the same SDP text, so the rule only has to be deterministic. The ADR, section "Consequences", gives the DTLS fingerprint extraction to P4; this spec moves the pure parser to P1, because `T0` and the layer C vectors depend on it, and P4 calls it.
Rationale: the codec holds every key and every byte layout, so P4 never handles a key. The stateful rules need storage and timers, which this module does not have.
Limits: `openSignal` does not prove freshness beyond the 300 s window; P4's seen-set and `seq` rules do.

### Session and probe values

```ts
export function newSessionId(): Bytes;   // 16 bytes, new on each call
export function newProbe(): Bytes;       // 16 bytes, new on each call
```

| | `newSessionId()` | `newProbe()` |
|---|---|---|
| Returns | a new `Uint8Array` of exactly 16 bytes that owns its buffer: `byteOffset` 0, `buffer.byteLength` 16 | the same |
| Source | one call of `random(16)` of `random.ts`; the function returns that array unchanged. `random.ts` calls `crypto.getRandomValues` (ADR, D14) | the same |
| Caller | the initiator I of a session, once per session. P5 draws it before it calls `connect(contactId, sessionId)` of P4, for each game connection and for each reconnect, because a reconnect is a new session (ADR, "Records, limits and close", "Reconnect"). R never draws one; it takes the `sessionId` of the `0x01` that it accepted. An ICE restart keeps the session and draws none | P4, once per presence ping, for each probe of a contact (ADR, "Presence confirmation", step 1) |
| Where the value goes | `SignalMessage.sessionId` of every blob of the session, and `SessionParams.sessionId` of both handshakes, so that it enters `T0` | `SignalMessage.sessionId` of the ping, type `0x09`, with `seq` 0. The pong, type `0x0A`, carries the same 16 bytes back |
| What depends on it | P4's seen-set and `seq` table use it as key (ADR, "Signalling blobs"); a repeated value would let a recorded `0x01` pass as new | P4 accepts a pong only for a probe that it sent at most 30 s ago and that no earlier pong answered (ADR, "Presence confirmation", step 3); a value that nobody can predict keeps a recorded or prepared pong from counting |

- Both functions take no argument, keep no state, cache nothing and never return the same array twice.
- Neither has a `Derand` form. A test that needs a fixed value passes it as `SignalMessage.sessionId` or `SessionParams.sessionId` ([Randomness](#randomness)).
- The file that defines them is a production wrapper in the sense of criterion 40: it may import `random.ts`, and the list of such files in `web/src/online/crypto/static.test.ts` (`RANDOM_CALLERS`) gains it.
- Code outside this module draws neither value itself. P4's stopgap `web/src/online/transport/ids.ts` becomes a re-export of `newProbe` from `index.ts` once the function exists ([P4 spec](2026-12-08-online-transport.spec.md), "Status", precondition Pre-1).

Origin: the ADR, "Randomness" (D14), table rows `sessionId` (16 bytes, "each session (I)") and `probe` (16 bytes, "each presence ping"); the ADR, "Signalling blobs", body row 1 ("`sessionId`, chosen with `random(16)` by the initiator; for types `0x09` and `0x0A` the probe"); the ADR, "Presence confirmation", steps 1 and 3. The two names, the owned buffer and the rule that the functions keep no state are this spec.
Rationale: P4 and P5 must take every protocol value from this module (ADR, D14) and have no other source; the two functions give them one without a hook that replaces the random source. Two names state the purpose at each call site, although both bodies are `random(16)`. An array that owns its buffer can go through structured clone and byte-wise comparison without a copy, and no other caller shares its memory.
Limits: 16 random bytes make a repeated value unlikely, not impossible: by the birthday bound a repeat becomes likely only after about 2^64 values. The seen-set catches a repeated `0x01` only within 15 minutes. The functions cannot check that a caller draws a new value for each session; P4 criteria 26 and 36 check that.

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
- Every method that takes `now` (`onHelloR`, `onHelloI`, `onFinishI`) first checks `now ≤ openedAt + 15,000`; after that it fails and kills the object. `InitiatorHandshake.start` and `ResponderHandshake.create` take no `now`: P4 calls them when the DataChannel opens, at `openedAt`.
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
- `seal` throws `RangeError` when the next send `seq` is 2^24 − 1, because that record must be `sealClose(1)`; `dataRecordsLeft` lets P4 see it coming. A body above 16,365 bytes throws `RangeError`. Both are caller errors: the channel stays usable, so P4 can still send `sealClose(1)`. At send `seq` 2^24 − 1, `sealClose` with a reason other than 1 throws `RangeError`. The limit takes precedence over the lifetime: when both apply, P4 sends `sealClose(1)`, not `sealClose(2)`.
- `open` fails on each of these:
  - a record above 16,384 bytes or below 19;
  - a header other than `01 17`;
  - AEAD failure at the expected `seq`;
  - an inner type other than `0x01` or `0x02`;
  - a close body that is not exactly one byte from `0x00` to `0x03`;
  - at `seq` 2^24 − 1, any record except a close with reason `0x01`;
  - any record after a close.
- Lifetime, when `now > openedAt + 86,400,000`: `seal` throws `OnlineCryptoError` and leaves the channel usable; `sealClose` still works, so that P4 can send the close with reason `0x02` that the ADR requires ("Records, limits and close", Lifetime); `open` fails and kills the channel. P4 then opens a new session (ADR: no rekeying).
- After sending or receiving a close, every call except `destroy()` throws `OnlineCryptoError`; a call of `open` also kills the channel.
- A failed `open` kills the channel, so a replayed, skipped, reordered or reflected record ends the session (ADR, "Errors"). On the send side, only an exception of WebCrypto during the encryption kills the channel; the `RangeError` cases and the lifetime failure of `seal` do not.

## Errors

| Cause | Thrown | Detail visible to the caller |
|---|---|---|
| Network input fails any check: length, version, type, suite, base64url form, AEAD, MAC, signature, KEM, fingerprint, expiry, skew, state, timeout, counter limit on receive. Also these cases, although they can follow from local input: `loadIdentity` on damaged stored bytes ([Stored identity](#stored-identity)), every call on a dead object, the deadline failures of the SAS functions, and the record channel's `seal` after the lifetime and any call after a close | `OnlineCryptoError` | none |
| An exception from a noble function or WebCrypto during the processing of network input | `OnlineCryptoError`, the original is discarded | none |
| A caller error with local input, except the cases of the first row: a wrong length of a local secret, a `seal` or `sealClose` that the record limit forbids, a payload that the type forbids, an `appUrl` without `/`, an invite link above 300 bytes, an empty pairing name, an SAS function called in the wrong state or with an ended comparison | `RangeError` or `TypeError` | a message for the developer, never secret bytes |

`OnlineCryptoError` has the constant message `"online crypto failure"`, no `cause`, and no own enumerable property. Two instances from different checks are indistinguishable except by stack trace. A caller MUST treat every thrown value from this module as a failure of the whole operation; the module guarantees only that failures due to network input are `OnlineCryptoError`. There is no fallback: no retry with another version or suite, no unencrypted mode.

Origin: the ADR, section "Errors" (uniform failure, no reason to the peer, no fallback); the task brief of P1 (one opaque error class for authentication failures). The split between network input and caller errors is this spec.
Rationale: a reason code is an oracle; if it reached the peer or a log, it would tell an attacker which check its forgery passed. The caller knows which step it called, and that is enough to pick the user message.
Limits: the order of the checks inside a step is not observable through the error. Tests check it through spies on the primitives (for example, no `Decaps` call after an outer AEAD failure).

## Randomness

The ADR, section "Randomness" (D14), applies to this module without change. Every random value of the ADR's table is a named parameter of a `Derand` function; the production wrapper draws it with `random(n)` and passes it. Two values of the table, `sessionId` and `probe`, are already parameters of the package API (`SignalMessage.sessionId`, `SessionParams.sessionId`), so tests pass them directly; production code draws them with `newSessionId()` and `newProbe()`, which call `random(16)` ([Session and probe values](#session-and-probe-values)). These two functions have no `Derand` form, and P4 calls no random source of its own for a protocol value. Production code passes noble's random inputs itself (`extraEntropy` for ML-DSA, the message `m` of `encapsulate`, the X448 secret) and never lets a library draw them. No code assigns to `crypto.getRandomValues` or `globalThis.crypto`, passes a random source to noble, or exports a setter for randomness.

Origin: the ADR, D14 and the review finding R7 of 2026-12-06 (ADR, section "Decision log").
Rationale: the task brief of P1 asks for "an injectable random source for tests". ADR 0006 rejects exactly that (Alternatives, "An injectable random source for tests"). Such a hook ships in the bundle. Once a leftover flag or an XSS reaches it, every key, salt and nonce becomes predictable. The `Derand` functions give tests the same control without such a hook. Where the brief and the ADR differ, this spec follows the ADR, because the ADR is the accepted decision (status "accepted", 2026-12-06).
Limits: the browser's own randomness in WebRTC is outside this rule.

## Budgets

| Budget | Value | How it is checked | Source |
|---|---|---|---|
| Message sizes | bundle 2,651; stored identity 2,773; invite value 89 characters; link from a 55-character app URL 152 bytes; offer 9,138; answer 9,082; confirm 146; SAS confirmation 114; ping and pong 79; HELLO_I 1,675; HELLO_R 6,464; FINISH_I 4,808; record overhead 19 | unit tests, exact | ADR, "Sizes at a glance"; this spec for the stored identity |
| CPU per handshake side, Node.js 24 on a desktop | median ≤ 30 ms over 50 handshakes | the bench script `web/bench/online-crypto.ts`, run by hand; not a CI gate | ADR "Cost" measured 21.6 ms; the 40 % headroom is this spec |
| ML-DSA-87 signing on phones | at least 1,000 signing times on each of the two phones of criterion 48; if the largest time on the slower phone exceeds 150 ms, both minimum reply delays become twice that largest time, in the ADR and in `REPLY_DELAY_MS` ([Run the phone bench](#run-the-phone-bench) says who changes them) | the phone bench page of criterion 48, which the owner opens in Safari on an iPhone and in Chrome on an Android phone; results recorded in the ADR | ADR, "Session handshake", "Minimum reply delay" |
| Code size | the crypto chunk adds at most 150 KB gzip to the lazy online chunk; the eager chunks contain no `@noble` module | the measurement build of criterion 46; the measured size goes into the build report | the gzip ceiling is this spec and not measured; the lazy rule is the requirement "Opt-in" of the online-mode plan ([Terms](#terms)) |
| Vector fixtures | at most 5 MB in total under `web/src/online/crypto/vectors/` | a test sums the file sizes | this spec |

Origin: as in the column "Source".
Rationale: the sizes are part of the wire format, so they are exact. CPU numbers vary with machine load and between runs (`docs/search-and-evaluation.md`, section "Round 2 yardstick": on identical code a benchmark ratio moved between 0.980 and 1.005 between runs), so they inform a decision and do not gate CI.
Limits: 150 KB gzip is a ceiling chosen before any measurement, and 30 ms is a headroom, not a requirement. If a measured size or median exceeds its value, the builder records the number in the build report and does not change the code to meet it; the owner decides.

## Supply chain

Steps for the new dependencies, in this order. The rules come from `docs/supply-chain.md`; the versions from the ADR, D6.

1. On the day of the install, and again on the day of each revision, read the npm registry entries (`npm view <pkg> time versions`) of `@noble/post-quantum`, `@noble/curves`, `@noble/hashes` and `@noble/ciphers`. Confirm that `@noble/post-quantum` 0.7.1 and the 2.4.0 versions of the other three are older than 14 days. The ADR records 2026-08-27 as the release date of `@noble/post-quantum` 0.7.1, `@noble/curves` 2.4.0 and `@noble/hashes` 2.4.0 (section "Libraries and audit status", checked 2026-12-06); it gives no date for `@noble/ciphers` 2.4.0, so read that one from the registry. Query the GitHub security advisories and OSV for each package and version, for example `gh api '/advisories?ecosystem=npm&affects=@noble/curves@2.4.0'` and `curl -s -X POST https://api.osv.dev/v1/query -d '{"package":{"name":"@noble/curves","ecosystem":"npm"},"version":"2.4.0"}'` (on 2026-12-06 both returned no entry for `@noble/curves` 2.4.0: an empty list and `{}`). If any advisory affects a pinned version, stop and report it to the owner. This holds whether a fixed version exists or not and however old it is, because D6 pins the versions and a change of version changes the ADR.
2. Inside `devenv shell` ([Terms](#terms)), check that the npm in use honours the cooldown: `npm config get min-release-age` in `web/` prints `14`. If it prints anything else, stop and report it to the owner. An npm older than 11.10 ignores `min-release-age` silently (`docs/supply-chain.md`, "What the policy covers", Limits).
3. In `web/`: `npm install --save-exact @noble/post-quantum@0.7.1 @noble/curves@2.4.0 @noble/hashes@2.4.0`, as `dependencies`. `ignore-scripts=true` from `web/.npmrc` applies. `@noble/ciphers` 2.4.0 is not installed directly: it comes in as a dependency of `@noble/post-quantum` and stays unused (ADR, D6). This step is done ([Status](#status)).
4. Check the lock file: `npm ls @noble/hashes @noble/curves @noble/ciphers` shows one copy of each at 2.4.0; the only packages that the noble install added are the three direct ones and `@noble/ciphers` (on a revision, compare the lock file of the install commit with its parent: `git diff 136c042^ 136c042 -- web/package-lock.json`, plus any later change to the lock file); every entry has an `integrity` hash; no entry of the four noble packages in `web/package-lock.json` has `"hasInstallScript": true`, the field by which the lock file marks an `install`, `preinstall` or `postinstall` script (on 2026-12-06 the only such entry is `fsevents`, an earlier development dependency, which this check ignores).
5. Run `npm audit signatures` in `web/` and record its result (registry signatures and provenance attestations). If it reports an invalid or missing signature for a noble package, stop and report it to the owner.
6. Record the licence of each package (the noble READMEs name MIT) in the build report; the orchestrator copies it into the commit message.
7. Check that `web/package.json` has no `overrides` entry and that the three noble entries are exact versions: no range, no `latest`.
8. The layer C generator `scripts/online/gen-protocol-vectors.py`: a PEP 723 header with exact versions, `exclude-newer` under `[tool.uv]` set to an absolute date at least 14 days in the past, and `gen-protocol-vectors.py.lock` from `uv lock --script`, both committed. It needs OpenSSL 3.5 or later for ML-KEM and ML-DSA. The system `openssl` on the development machine is LibreSSL 3.3.6 (measured 2026-12-06), so the generator takes OpenSSL from Nix, for example through `nix shell nixpkgs#openssl_3_5` (version 3.5.9, read with `nix eval nixpkgs#openssl_3_5.version` on 2026-12-06), and writes the `openssl version` output into the vector file.
9. Vector extracts: the extract script `scripts/online/extract-vectors.py` records, per fixture, the source URL, the commit and the SHA-256 of the original file in `web/src/online/crypto/vectors/MANIFEST.json`. Before adding an extract, the builder checks the licence of its source repository and records it in `web/src/online/crypto/vectors/README.md`, section "Sources, commits and licences", which lists each repository with its URL and pinned commit (on 2026-12-06: `github.com/usnistgov/ACVP-Server`, `github.com/C2SP/wycheproof`, `github.com/lamps-wg/draft-composite-sigs`, `github.com/lamps-wg/draft-composite-kem`).
10. If a sandbox blocks a download, the builder reports it as a blocker and does not work around it.

## Done looks like

Each criterion is a test in `web/` unless it says otherwise. Expected values come from the named source, never from the output of the code under test. Boundary tests check both sides. Each negative test must be seen red ([Terms](#terms)). In the column "Phase", P1 rows belong to this module's builder. Rows of P2 to P6 are tests that the ADR lists and that the named phase writes; this spec lists them so that no test of the ADR is lost. "Owner" names the person who runs a manual task.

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
| 9 | AES-256-GCM through `aeadSeal` and `aeadOpen`: 96-bit nonces, 128-bit tags, tag failures | ACVP-Server `ACVP-AES-GCM-1.0`; NIST CAVP `gcmtestvectors.zip` (download URL in `web/src/online/crypto/vectors/MANIFEST.json`, key `originals`); Wycheproof `aes_gcm_test.json` |

### Layer B: composites and worked examples

| # | Criterion | Source |
|---|---|---|
| 10 | `compSigKeyFromSk(sk)` gives the vector's `pk`; `compVerify` accepts `s` and `sWithContext`; a one-bit change of the message fails | RFC 10073 vectors, `lamps-wg/draft-composite-sigs`, `src/testvectors.json`, entry `id-MLDSA87-Ed448-SHAKE256` |
| 11 | `compKemKeyGen` from the vector's `dk` gives `ek`; `compDecaps(dk, c)` gives `k` | draft-24 vectors, `lamps-wg/draft-composite-kem`, `src/testvectors.json`, entry `id-MLKEM1024-X448-SHA3-256` |
| 12 | `info("presence", c, 16)` with a 68-byte `c` is `00 10 ‖ 21 ‖ "marble-lantern/online/v1/presence" ‖ 44 ‖ c`, 105 bytes | ADR, "Conventions", worked example |
| 13 | A MAC whose bytes 0 to 7 are `FF` gives `sas_A` = `551615`; a MAC whose bytes 8 to 15 are `FF` gives `sas_B` = `551615` | ADR, "SAS", worked example |
| 14 | `utcDay` of 2026-12-06T00:00:00.000Z is 20,793; of 2026-12-05T23:59:59.999Z, 20,792 | ADR, "Terms" |
| 15 | Every size of the row "Message sizes" in [Budgets](#budgets) | ADR, "Sizes at a glance" |
| 16 | `inviteLink` with a 55-character app URL ending in `/` gives 152 bytes; an app URL without `/` gives `RangeError`; an app URL that makes the link 300 bytes long works, and one that makes it 301 bytes long gives `RangeError` | ADR, "Invite link" |

### Layer C: protocol vectors

The orchestrator starts the generator author as a separate run, in parallel with the builder. The generator author receives the ADR, criteria 17 and 18 and supply chain step 8, and nothing of the TypeScript code. It defines the JSON schema of `protocol-v1.json` and documents it in the generator's header comment. The generator and `protocol-v1.json` exist since commit `fad36a2`, and `protocol-vectors.test.ts` checks criteria 19 to 21 against the file ([Status](#status)).

| # | Criterion | Source |
|---|---|---|
| 17 | `scripts/online/gen-protocol-vectors.py` exists, written by the generator author from the ADR alone, and writes `web/src/online/crypto/vectors/protocol-v1.json` with the inputs and outputs the ADR lists (section "Layer C") | ADR, "Layer C"; supply chain step 8 |
| 18 | The generator's hand-written HKDF passes the Wycheproof `hkdf_sha512` vectors before it writes any output | ADR, "Layer C" |
| 19 | The `Derand` functions reproduce every pairing output byte for byte: bundle, fingerprint, invite, mailbox ID, `cA`, the five blobs (offer, answer, confirm, `sasOkB`, `sasOkA`), `kBody`, `TP`, pair secret, confirm key, `sasOkKey`, `sas_A` and `sas_B`, for both pairing cases (the second with both 8-byte slices of the SAS MAC at least 2^53) | `protocol-v1.json` |
| 20 | The presence functions reproduce the tokens at the six instants of the ADR, section "Layer C" (23:49:59.999, 23:50:00.000 and 23:59:59.999 UTC on 2026-12-06, and 00:00:00.000, 00:09:59.999 and 00:10:00.000 UTC on 2026-12-07), the subscription sets for n = 8 and n = 100 at the same instants, and the connection IDs of two days | `protocol-v1.json`; the dates: ADR, "Layer C", decided on 2026-12-08 |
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
| 28 | Pairing outcomes that need storage or the server: a confirmation write refused for another reason than A's own blob in the slot ends the pairing; an answer to a slot that holds another blob shows "invite already used"; an existing contact stays unchanged after a failed `finishPairing` and after every abort of the SAS comparison | P2, P4 | ADR, "Negative tests" |
| 29 | Mailbox server rules (capabilities, the order of the five slots, no verifier in a read, the 48-hour lifetime) | P3 | ADR, "Negative tests" |
| 30 | `openSignal` rejects: an own blob reflected back (own direction key); `sentAt` at ±300,001 ms (and accepts ±300,000); a blob of another pair; an unknown type; a payload on a type that forbids it; a non-zero `seq` on `0x09` or `0x0A` | P1 | ADR, "Negative tests"; ADR, "Signalling blobs" |
| 31 | Signalling rules with state: `seq` not increasing; a replayed `0x01` within 15 minutes, also after a reload; the challenge window at 60,000 and 60,001 ms; the 50th and 51st offer of a day; every ICE restart case of the ADR list; the positive restart case | P4 | ADR, "Negative tests" |
| 32 | `dtlsFingerprintSet` rejects an SDP without `a=fingerprint`, with `sha-1`, and with a digest of the wrong length; it gives the same bytes for lines in another order or with duplicates | P1 | ADR, "DTLS fingerprints"; RFC 8122 |
| 33 | Presence: equal tokens on both sides (role independence); different tokens for other days and other pairs; subscription sets for n = 8 and n = 100 are multiples of 8 and equal at 23:59:59.999 and 00:00:00.000; empty for n = 0 and for "appear offline" | P1 | ADR, "Negative tests" and "Pair keys and presence tokens" |
| 34 | Presence with state: a ping from the own installation gets no pong; a pong with an unknown probe, after 30,001 ms, or a second time is dropped; a contact shows online only after a valid pong; a second tab opens no WebSocket | P4 | ADR, "Negative tests" |
| 35 | Handshake rejects: version 2; suite 2; every message 1 byte short and 1 byte long; a wrong `sessionId`; a DTLS set that differs from the session's; `sig_R` from another contact's key; a wrong `fin_R` or `fin_I`; a HELLO_R from another session; FINISH_I before HELLO_R; a second HELLO_I; `pskMode 0x02`; a call at `openedAt + 15,001`. `sendNotBefore` is exactly arrival + `REPLY_DELAY_MS` (300 unless the phone bench raises it, criterion 48) for HELLO_R and FINISH_I | P1 | ADR, "Negative tests" |
| 36 | Handshake timing on the wire: no HELLO_R at `REPLY_DELAY_MS` − 1 ms, HELLO_R at `REPLY_DELAY_MS` (299 ms and 300 ms while the constant is 300), the same for FINISH_I; no FINISH_I within 15 s ends the session | P4 | ADR, "Negative tests" |
| 37 | Record channel rejects: a record sent twice; a skipped record; two records swapped; a record reflected to its sender; a changed header byte; 16,385 bytes; a data record at `seq` 2^24 − 1; any record at `seq` 2^24; any record after a close. It accepts a close with reason `0x01` at `seq` 2^24 − 1. `seal` at the data limit throws `RangeError`, and the same channel then seals `sealClose(1)`. After `openedAt + 86,400,000`: `seal` throws `OnlineCryptoError`, the same channel then seals `sealClose(2)`, and `open` fails and kills the channel. After a close was sent or received, `seal`, `sealClose` and `open` throw `OnlineCryptoError` | P1 | ADR, "Negative tests" and "Records, limits and close" |
| 38 | Uniform failure in this module, for each failure of the named criteria. Stateless functions (criteria 23, 25, 26, 30, 32): the call throws `OnlineCryptoError`, or returns `false` for `compVerify`, and returns no bytes. Pairing steps 1 to 4 (criterion 27): the step throws `OnlineCryptoError`, returns no blob, secret or contact, and leaves the passed `InviterState` or `PendingPairing` unchanged; P2 discards it (ADR, "Abort"). Handshake (criterion 35) and record channel (each failure of `open` in criterion 37): the object is dead, and the next call throws `OnlineCryptoError`. SAS functions (each `OnlineCryptoError` of criteria 54 and 55): the comparison object that was passed in has ended, the next call with it throws `RangeError`, and the call returned no bytes; a `RangeError` of criterion 54 leaves the comparison unchanged. Two errors from different checks have equal `message`, no `cause` and no own enumerable keys | P1 | ADR, "Errors"; this spec |
| 39 | Uniform failure on the wire: after each failure, a spy on the DataChannel shows nothing more was sent | P4 | ADR, "Negative tests" |

### Randomness, static checks and boundaries

| # | Criterion | Source |
|---|---|---|
| 40 | A static check, a Vitest test that scans the sources under `web/src/`, fails in each of these cases. (a) Code outside `web/src/online/crypto/` calls a `Derand` function, `sealDerand` or `recordChannelAt`, or imports a file of `web/src/online/crypto/` other than `index.ts`. (b) Any code assigns to `crypto.getRandomValues` or `globalThis.crypto`, directly, through `Object.defineProperty` or through `vi.stubGlobal`. (c) A file that imports `@noble/` passes a random source to noble: an identifier `randomBytes`, `rng` or `randFn`, or, in a file that is not a test, an `extraEntropy` value other than the parameter `rnd32`. Test files may pass fixed values, such as 32 zero bytes for the deterministic signing of layer A; production code never passes `false`, because ML-DSA-87 signing MUST be hedged in production (ADR, "Primitives"). (d) A file under `web/src/online/crypto/` that is not a test imports `hybrid.js` or a `node:` module, or uses a forbidden global of [Module boundaries](#module-boundaries), `Date.now`, `performance.now` or `Math.random`. Each part is seen red once against a planted violation. The builder also runs part (b) on the output of the measurement build of criterion 46, which contains the crypto chunk, and records the result in the build report; the other parts look for names that minification renames, so they run on the sources only | ADR, "Negative tests" (randomness); this spec (globals, clock) |
| 41 | Two `seal` calls with equal arguments give different salts and ciphertexts (red against a constant-salt mutation); two production `compEncaps` calls to one `ek` give different `ct`; two production `compSign` calls give different signatures | ADR, "Negative tests" |
| 42 | A spy on `crypto.subtle.verify` sees one call per MAC check in `finishPairing`, `openSasOk`, `onHelloR` and `onFinishI`; no MAC is compared in JavaScript | ADR, "Conventions" (`MAC`) |
| 43 | `loadIdentity(serialiseIdentity(id))` gives an identity with the same `fp`, `sk` and `installSecret`; a flipped byte in `sk` or in the bundle, a wrong length or a version other than `0x01` throws `OnlineCryptoError` | this spec, "Stored identity" |
| 44 | `parseBundle` rejects 2,650 and 2,652 bytes, version `0x02` and suite `0x02`; `pinBundle` rejects a valid bundle with another fingerprint | ADR, "Identity bundle and fingerprint" |
| 45 | The module's tests pass in Vitest with `environment: 'node'` and without jsdom; `npm run typecheck` passes | this spec, "Module boundaries" |
| 46 | No app code imports `web/src/online/` before P6, so a plain `vite build` contains no crypto chunk at all. The builder therefore makes a measurement build: it adds the line `void import('./online/crypto/index.ts');` at the top level of `web/src/main.tsx`, runs `npx vite build --sourcemap --manifest --outDir <scratch directory> --emptyOutDir` in `web/`, and removes the line again; the line is never committed. The eager chunks are the entry chunk of `index.html` and every chunk that `.vite/manifest.json` lists under `imports` of it, transitively. In the measurement build, the source maps of the eager chunks list no source under `@noble/` or `src/online/`; the source maps of the crypto chunk list at least one `@noble/` source, and the builder records that count, which shows that the scan saw the crypto code. The gzip size of the crypto chunk goes into the build report | the requirement "Opt-in" of the online-mode plan ([Terms](#terms)); this spec, "Budgets" |

### Manual tasks of P1

| # | Task | Phase | Source |
|---|---|---|---|
| 47 | Bench script: 50 handshakes per side in Node.js 24; the medians go into the build report. The machine's load average is recorded with them | P1 | ADR, "Cost"; this spec, "Budgets" |
| 48 | Phone bench page: the builder adds `web/bench/online-crypto-phone.html`, which signs at least 1,000 times with production ML-DSA-87 (`compSign`, see [Module boundaries](#module-boundaries)) and shows each time and the largest one. The page uses no `crypto.subtle`, because a plain `http://` address on the local network is not a secure context and browsers offer `crypto.subtle` only there (general knowledge, not re-read for this spec). P1 is done when the page runs in a desktop browser; the phone measurement does not block it. The owner then measures as [Run the phone bench](#run-the-phone-bench) describes | Owner (runs it, acts on the result), P1 (builds the page) | ADR, "Session handshake", "Minimum reply delay" |
| 49 | Check whether the default backups of macOS, iOS, Android and Windows include the browser's IndexedDB; record the result and its sources in the ADR, section "Key storage" | P1 | ADR, "Key storage"; ADR, "When to revisit" ("P1 finds IndexedDB in the default backups") |
| 50 | Check whether `draft-ietf-lamps-pq-composite-kem` has an RFC number and whether anything changed against draft-24; record it in the ADR | P1 | ADR, "Key agreement", "When to revisit" |
| 51 | Supply chain steps 1 to 7, 9 and 10 done by the builder, with the outputs of steps 1, 2, 4 and 5 and the licences of step 6 in the build report; a revision runs the steps that [Status](#status) names. Step 8 belongs to the generator author, and the orchestrator checks it together with criterion 17 | P1 | `docs/supply-chain.md`; this spec, "Supply chain" |

### Required SAS comparison

The owner made the SAS comparison required on 2026-12-06 (ADR, D15). Its criteria follow number 51, so that the criterion numbers that test files already cite stay valid.

| # | Criterion | Phase | Source |
|---|---|---|---|
| 52 | No usable contact before both confirmations: `confirmAnswer` and `finishPairing` return no `NewContact` and no field named `pairSecret`. `activateContact` throws `RangeError` for each missing condition: no match; a match without a verified peer confirmation; a match and a verified peer confirmation without an own sealed confirmation. An honest run of both sides gives two `NewContact` values with equal `pairSecret` and swapped fingerprints | P1 | ADR, D15 |
| 53 | Mismatch and retry limit, on each side: the first and second wrong entries return `wrong` with `triesLeft` 2 and 1; the third returns `mismatch`, after which every call with the comparison throws `RangeError`, `ss`, `tp`, `pendingPairSecret` and `sasOkKey` hold only zero bytes, `sasShown` and `sasExpected` are `""`, and `mailboxId` and `cap` are unchanged. The `sasShown` of a comparison, typed into the same comparison, returns `own` and leaves `triesLeft` unchanged. In a hand-built comparison whose `sasShown` equals its `sasExpected`, that entry returns `collision`, leaves `triesLeft` unchanged and ends the comparison as `mismatch` does. `123 456` and `123456` give the same result; 5 digits, 7 digits, a letter and full-width digits return `format` and leave `triesLeft` unchanged. A `match` after one `wrong` sets `sasMatched` | P1 | ADR, "SAS comparison", step 5 |
| 54 | `openSasOk` throws `OnlineCryptoError` and ends the comparison on: a flipped tag; a body of 63 or 65 bytes; the wrong kind byte; an SAS confirmation of another pairing (other `TP`); the opener's own confirmation reflected back. The invitee's `openSasOk` before its own `sealSasOk` throws `RangeError`. `sealSasOk` throws `RangeError` for the invitee before `match`, and for the inviter before `match` or before a verified `sasOkB`. A second `sealSasOk` returns byte-identical bytes, draws no salt (a spy on `random.ts`) and leaves `ownOkBlob` unchanged. `createInvite`, `answerOffer`, `confirmAnswer` and `sealSasOk` return a blob that equals the blob field of their returned state byte for byte | P1 | ADR, "SAS comparison", steps 6 to 8; ADR, "Writes and retries" |
| 55 | Pairing deadline: at `deadline − 1` ms, on a comparison whose other preconditions hold, `confirmSas` returns a result other than `expired`, and `sealSasOk`, `openSasOk` and `activateContact` succeed; at `deadline`, `confirmSas` returns `expired` and `sealSasOk`, `openSasOk` and `activateContact` throw `OnlineCryptoError`; `confirmAnswer` and `finishPairing` fail at `deadline` | P1 | ADR, "SAS comparison", "Deadline and lifetimes" |
| 56 | No presence token before activation, at the type level: a type test with `@ts-expect-error` shows that a `PendingPairing` or a `SasComparison` is rejected as a contact of `subscriptionSet`, as `PairKeys` of `sealSignal` and `openSignal`, and as `SessionParams`; `npm run typecheck` passes | P1 | ADR, D15; this spec, "Pairing" |
| 57 | No activation, presence or session on the wire before both confirmations: with a pending pairing stored, the subscription set holds no token of that pair, and an SDP offer from that peer is dropped. B writes `sasOkB` only after `match`; A writes `sasOkA` only after `match` and a verified `sasOkB`, and stores the contact only after the server accepted `sasOkA` or refused it because the slot holds A's own `sasOkA`; B activates on a verified `sasOkA` and does not delete the mailbox. Mismatch path: both users make three wrong entries; the inviter deletes the mailbox with `capA`, the invitee sends no delete, neither sends anything else, neither stores a contact, and both show text C8. One-sided abort: when the inviter ends the pairing, the invitee finds the mailbox gone, ends the same way and shows "pairing failed" (text C11); when the invitee ends it, the inviter keeps its pending pairing until it ends it for a reason of its own: a cancel, its third wrong entry or the pairing deadline. A pending pairing loaded after its deadline is discarded | P2, P4 | ADR, "SAS comparison", "Abort" and "Negative tests" |
| 58 | The SAS screen shows the pairing name, `sasShown` and a field for the peer's code on both devices for every pairing, with the texts C1 to C11 of the ADR in German and English. No DOM node, attribute or log line contains `sasExpected`. The screen has no copy, share or send control for `sasShown`; `sasShown` is not selectable and not a link; the entry field has `type="text"`, `inputmode="numeric"`, `autocomplete="off"` and no pre-filled value; the test fails on any other `autocomplete` value. Texts C2 and C3 are visible without a tap. The screen shows no "verified" badge on any contact | P6 | ADR, "What the SAS screen says" |
| 59 | Stored blobs: at each of the five writes (offer, answer, confirmation, `sasOkB`, `sasOkA`), a simulated reload between the store of the state and the acknowledgement leads to a retry with byte-identical bytes, a refusal with those bytes in the slot counts as accepted, and the pairing completes on both sides | P2, P4 | ADR, "Writes and retries" |
| 60 | Lost acknowledgement: the server stores `sasOkA`, A gets no acknowledgement; B reads `sasOkA`, activates and sends no delete; A writes again, finds its own blob and activates. Both sides end with a contact, also when both users had agreed to replace an existing contact | P4 | ADR, "SAS comparison", step 8 and residual risk 10 |
| 61 | Two tabs: both load a comparison with `wrongEntries` 0; two wrong entries in each tab end the pairing at the third entry overall. A tab with a stale copy cannot store a lower `wrongEntries`, clear `sasMatched` or `peerOkVerified`, change `confirmBlob` or `ownOkBlob`, or store an ended comparison again. A typed entry changes only the comparison of the open SAS screen | P2 | ADR, "Stored state across tabs" |
| 62 | Both typing orders: with both SAS screens open, A types first in one run and B types first in another; both runs end with text C10 on both devices without a further user action. While the SAS screen is visible, P2's runner reads the mailbox every 5 s through P4; at each activation of a tab it reads the mailbox of every pending pairing once, and before the activation it reads nothing | P4, P6 | ADR, "Pairing states", with "at each app start" read as "at each activation" under owner decision D8 of 2026-12-08 ([P4 spec](2026-12-08-online-transport.spec.md), "Activation per page load and per tab"); text C9 |
| 63 | Web address: A's SAS screen names `<app origin>` and shows text C3; B's SAS screen shows text C4 in a browser tab and not in the installed app (`display-mode: standalone`); the share text of a link names `<app origin>` and the paste field. A reviewer reads the German and English wording against the ADR texts once before release | P2, P6 | ADR, "What the SAS screen says", "Invite link", residual risk 9 |

### Session ID and probe functions

These criteria belong to P1. They follow number 63, so that the criterion numbers that test files already cite stay valid.

| # | Criterion | Source |
|---|---|---|
| 64 | `newSessionId` and `newProbe`, each with `random.ts` mocked by a call-through spy as in `web/src/online/crypto/wrappers.test.ts`: one call makes exactly one `random` call, with the argument 16, and returns the very array that `random` returned (`toBe`), with length 16, `byteOffset` 0 and `buffer.byteLength` 16. Two calls make two `random` calls and return two different arrays with different bytes. Seen red against three mutations: a constant `new Uint8Array(16)`, `random(32).subarray(0, 16)`, and a value cached across calls | ADR, "Randomness" (D14), rows `sessionId` and `probe`; [Session and probe values](#session-and-probe-values) |
| 65 | `index.ts` exports both functions. A type test with `@ts-expect-error` shows that neither accepts an argument, and `npm run typecheck` passes. Criterion 40 passes with the file that defines them in `RANDOM_CALLERS`, and its part "random.ts imported outside the production wrappers" is seen red when that file is taken out of the list | ADR, D14; [Session and probe values](#session-and-probe-values) |

## Run the phone bench

The owner measures ML-DSA-87 signing on two phones once the builder has added the page of criterion 48.

1. In `web/`, inside `devenv shell`, start `npm run dev -- --host`.
2. Take an iPhone and an Android phone, each a model released at least four years before the day of the measurement (ADR, "Cost"). A newer phone signs faster and would give a reply delay that is too short for older phones. On the iPhone in Safari and on the Android phone in Chrome, both on the same network as the computer, open the network URL that Vite prints, followed by `bench/online-crypto-phone.html`.
3. Record the two phone models and their release years in the ADR, section "Cost". Record the number of signing times and the largest time of each phone in the ADR, section "Session handshake", "Minimum reply delay".
4. If the largest time on the slower phone exceeds 150 ms, set both minimum reply delays to twice that time: `REPLY_DELAY_MS` in `web/src/online/crypto/handshake.ts` and the value in the ADR. Change both in one commit, or start a run that does it. Criteria 35 and 36 follow the constant.

The ADR says that P1 raises the delays. Step 4 is still part of phase P1; this spec names the owner as the actor, because the measurement needs the owner's phones and comes after the builder has finished.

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
| SAS comparison | required for every pairing; `confirmSas`, `sealSasOk`, `openSasOk`, `activateContact`; the pair secret of a pending pairing is `pendingPairSecret`; every outgoing blob is a field of the returned state; `sealSasOk` returns the stored blob on a second call; the own code returns `own`, or `collision` and ends the comparison when both codes are equal (ADR, D15 and the revision after the attack reviews of 2026-12-06) |

Origin:

- The table in general: the ADR, the task brief of P1 and the existing layout of `web/` (tests next to the code, `web/bench/`).
- The SAS comparison: the owner's decision of 2026-12-06 (ADR, D15).
- The blobs in the state, the own-code result `own`, the two separate results `mismatch` and `expired` (an earlier draft of this spec had one result for both), and the pairing name: the attack reviews of 2026-12-06 (ADR, findings R16 to R28). These are decided by delegation 2026-12-06, revisit after the first tests ([Terms](#terms)).
- The result `collision`, which ends the comparison when both codes are equal: decided by delegation 2026-12-06, revisit after the first tests. Source: the ADR's revision after the second review for readers outside the project ("an abort when both codes are equal"; ADR, "Decision log"). An earlier draft of this spec returned `own` in that case and left the pairing open until the deadline. The name `collision` is this spec's choice; the ADR names no result.

Rationale: P2 and P4 run in parallel with P1 or after it, so the names they import must be fixed first.
Limits: ML-DSA-87 and draft-24 are decided by delegation 2026-12-06, revisit after the first tests (ADR, "Decided items", items 4 and 5). If a revisit changes either, the sizes, the vectors and this spec change first.

## Left to the builder

- The file layout inside `web/src/online/crypto/` and internal helper names, within the export rules above.
- Whether the handshake state machines are classes or closures, as long as the methods and their contract stay.
- The fixture format of the layer A and B extracts and the extract script, within the 5 MB budget.
- Whether the bench script and the phone bench page share code.
- How zeroisation is done; it is best effort (ADR, "Conventions").
- Whether a SAS function that returns normally updates the comparison in place or returns an updated copy. Either way, the object it returns is the state that P2 stores, and P2 runs it on the record that it reads under the lock of [Pairing](#pairing). An outcome that ends the comparison always ends the passed-in object in place ([Pairing](#pairing)).

## Other documents that must follow

- The P3 spec [`2026-12-06-signal-worker.spec.md`](2026-12-06-signal-worker.spec.md) follows this module since its revision of 2026-12-07: 16-byte tokens, 32-byte mailbox IDs and five write-once slots with capability verifiers (ADR, "Consequences"). The Worker in `signal/` follows it since commit `ddefa94`.
- The ADR was accepted on 2026-12-06. This spec follows its text of that day, including D15 and the revision after the attack reviews of the same day. A change by the owner to D1 to D15 changes this spec first.
- The P1 code follows D15 since commit `6c267be` ([Status](#status)). [Public API](#public-api) is the full contract. The one difference from the code of 2026-12-08: `newSessionId` and `newProbe` are missing ([Session and probe values](#session-and-probe-values)). The revision after the attack reviews changed no byte layout, label or derivation (ADR, "Decision log"), so the layer C generator was written from the ADR as it stands.
