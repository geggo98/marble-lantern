# ADR 0006: Crypto suite, protocols and threat model of the online mode

- **Status:** proposed, revised after two reviews; the project owner decides. The open questions are listed in [Open questions for the owner](#open-questions-for-the-owner).
- **Date:** 2026-12-06 (first draft and revision; see [Decision log](#decision-log))
- **Decided by:** proposed by design step P0c of the online-mode plan; not yet accepted by the project owner
- **Code:** none yet. Planned: `web/src/online/crypto/` (phase P1), `web/src/online/contacts/` (P2), `signal/` (P3), `web/src/online/transport/` (P4)

**TL;DR:** The online mode adds its own end-to-end layer, because WebRTC's DTLS is not post-quantum. The layer uses two published hybrid constructions instead of home-made combiners. Identity is one Composite ML-DSA key per installation (ML-DSA-87 + Ed448, RFC 10073). Key agreement is Composite ML-KEM (ML-KEM-1024 + X448, `draft-ietf-lamps-pq-composite-kem-24`). An HKDF-SHA-512 key schedule binds the KEM secret, a pairwise secret and the full transcript; AES-256-GCM encrypts. Confidentiality holds while ML-KEM-1024 or X448 holds; authentication holds while ML-DSA-87 or Ed448 holds. A QR code or link carries 64 bytes: the inviter's fingerprint and a one-time invite secret. The key bundles travel through an encrypted mailbox on the signalling server; the invitee's bundle is encrypted under the KEM secret, so a holder of the link cannot read it. A 6-digit code (SAS) that the inviter commits to before the answer is the only defence against someone who replaces the link in transit. Contacts see each other's presence through a 16-byte token per pair that changes every UTC day; a contact counts as online only after an encrypted ping and pong. Games run over a three-message handshake inside the DataChannel that is signed by both identities and bound to the DTLS fingerprints. All public-key code is `@noble` (pure JavaScript), in every browser. Every random input is an explicit parameter, so tests need no hook into the random number generator. Measured in Node.js on a desktop, one handshake costs about 21 ms of CPU per side and 12,947 bytes; phones are unmeasured. This ADR departs from the plan in ten places ([list](#where-this-adr-departs-from-the-plan)). Two of them matter most. The identity has no static KEM key. And the app must move to an origin of its own before the online mode ships, because every GitHub Pages site of an account shares one origin and so one IndexedDB. Two reviews of 2026-12-06 changed the pairing, presence, signalling and randomness rules: [Decision log](#decision-log) lists the changes, [Reviewed and rejected](#reviewed-and-rejected) the findings that did not lead to a change.

## Contents

- [Terms](#terms)
- [Context](#context)
- [Threat model](#threat-model)
- [Decision](#decision)
- [Why this suite](#why-this-suite)
- [Key storage](#key-storage)
- [Where this ADR departs from the plan](#where-this-adr-departs-from-the-plan)
- [Specification](#specification)
- [Test plan](#test-plan)
- [Browser and Worker support](#browser-and-worker-support)
- [Consequences](#consequences)
- [Alternatives](#alternatives)
- [Open questions for the owner](#open-questions-for-the-owner)
- [When to revisit](#when-to-revisit)
- [Decision log](#decision-log)
- [Reviewed and rejected](#reviewed-and-rejected)
- [References](#references)

## Terms

- **A, B:** in pairing, A is the inviter (shows the QR code) and B the invitee (scans it).
- **I, R:** in a session, I is the initiator (sends the WebRTC offer) and R the responder.
- **AEAD:** authenticated encryption with associated data. Here always AES-256-GCM (Galois/Counter Mode) with a 96-bit nonce and a 128-bit tag.
- **AAD:** the associated data of an AEAD call: bytes that are authenticated but not encrypted.
- **KEM:** key encapsulation mechanism. The receiver publishes an encapsulation key `ek`; the sender runs `Encaps(ek)` and gets a ciphertext `ct` and a shared secret `ss`; the receiver runs `Decaps(dk, ct)` with its decapsulation key `dk` and gets the same `ss`.
- **ML-KEM-1024, ML-DSA-87:** the post-quantum KEM of FIPS 203 and the post-quantum signature of FIPS 204, each at NIST security category 5, the highest category.
- **X448, Ed448:** Diffie-Hellman on Curve448 (RFC 7748) and the Edwards-curve signature on Edwards448 (RFC 8032). Both have a 448-bit field and about 224 bits of classical security.
- **Composite ML-DSA:** the hybrid signature of RFC 10073. Its variant `id-MLDSA87-Ed448-SHAKE256` signs one message with ML-DSA-87 and with Ed448; a signature is valid only if both parts verify.
- **Composite ML-KEM:** the hybrid KEM of `draft-ietf-lamps-pq-composite-kem`. Its variant `id-MLKEM1024-X448-SHA3-256` runs ML-KEM-1024 and X448 and hashes both shared secrets with SHA3-256 into one 32-byte secret.
- **IND-CCA:** indistinguishability under chosen-ciphertext attack, the standard security goal of a KEM.
- **X-Wing, QSF, C2PRI:** X-Wing is the hybrid KEM ML-KEM-768 + X25519 of `draft-connolly-cfrg-xwing-kem`. The composite KEM draft calls its X-Wing style combiner "QSF". The combiner needs ML-KEM to be C2PRI (ciphertext second-preimage resistant): no attacker finds a second ciphertext that decapsulates to the same secret.
- **HKDF:** the HMAC-based key derivation function of RFC 5869, here always with SHA-512. HMAC is the keyed hash of RFC 2104.
- **SHA-512/256:** the SHA-512 variant with its own initial value and 256-bit output (FIPS 180-4).
- **Transcript:** the bytes of all handshake messages so far, plus a fixed context. A transcript hash is SHA-512 over them.
- **PSK:** pre-shared key; here a key that both contacts derive from their pairwise secret.
- **Finished MAC:** an HMAC over the transcript hash under a key from the key schedule. It proves that the sender derived the same keys. MAC means message authentication code.
- **SAS:** short authentication string. Two people compare a 6-digit code that both devices compute from the pairing transcript.
- **Commitment:** a hash of a secret value that a party publishes first and opens later by revealing the value. The receiver checks that the revealed value hashes to the commitment, so the party cannot change its choice in between.
- **Bundle:** the public part of an identity: version, suite and the composite signature public key (2,651 bytes).
- **Fingerprint (fp):** SHA-512/256 over a label and the bundle, 32 bytes. It identifies a contact.
- **Invite secret:** 32 random bytes that only the QR code or link carries.
- **Mailbox:** server-side storage for the pairing blobs, addressed by an ID derived from the invite secret. It has three write-once slots. The server deletes it on request or 24 hours after the first write.
- **Capability (cap):** 32 random bytes that authorise a mailbox write or delete. The server stores only `SHA-256(cap)` and compares a presented value against it.
- **Pair secret:** a 32-byte secret that two contacts share after pairing.
- **Installation secret:** 32 random bytes per installation, created at opt-in. Padding tokens and the daily connection ID derive from it.
- **Presence token:** a 16-byte value that a client subscribes to on the signalling server. Both contacts of a pair compute the same token for a given UTC day.
- **Presence probe (ping, pong):** a pair of encrypted signalling blobs that proves that the contact itself, and not some other connection, holds the token.
- **Signalling server, Worker, DO:** the Cloudflare Worker with a Durable Object (DO, a single-instance actor with storage) that relays blobs between connections and issues TURN credentials. It never sees keys.
- **WebRTC, SDP, ICE, STUN, TURN:** WebRTC is the browser API for peer-to-peer connections. SDP (Session Description Protocol) text describes a connection. ICE (Interactive Connectivity Establishment) finds a path; STUN finds the public address; TURN relays traffic when no direct path works.
- **ICE restart, JSEP:** an ICE restart searches a new path inside an existing peer connection through a new SDP offer and answer; the DTLS association and the DataChannel stay. JSEP (JavaScript Session Establishment Protocol, RFC 9429) lets either side send that offer; this protocol allows only the initiator to send it.
- **Web Locks API, BroadcastChannel:** browser APIs that let the tabs of one origin hold an exclusive named lock (`navigator.locks`) and send each other messages.
- **DataChannel, DTLS, SCTP:** a WebRTC DataChannel carries messages over SCTP (Stream Control Transmission Protocol) inside DTLS (Datagram TLS). The browser checks the peer's DTLS certificate against the `a=fingerprint` line of the peer's SDP.
- **CRQC:** cryptographically relevant quantum computer, a quantum computer that can break X448 and Ed448 with Shor's algorithm.
- **Harvest now, decrypt later (HNDL):** an attacker records ciphertext today and decrypts it once a CRQC exists.
- **KAT:** known-answer test: fixed inputs with expected outputs from a source outside the code under test.
- **Derandomized function:** a function that takes every random value it needs as a named parameter, so the same inputs always give the same bytes. The production wrapper of such a function draws those values and passes them ([Randomness](#randomness)).
- **ACVP:** NIST's Automated Cryptographic Validation Protocol; its server repository publishes test vectors as JSON. CAVP is NIST's older Cryptographic Algorithm Validation Program; NIST SP means a NIST Special Publication.
- **CNSA 2.0:** the Commercial National Security Algorithm Suite 2.0 of the US National Security Agency (NSA).
- **WICG, MDN:** WICG is the Web Platform Incubator Community Group of the W3C, where new web APIs start. MDN is MDN Web Docs, the web reference that includes browser compatibility tables.
- **PEP 723:** the Python standard for dependency metadata inside a script, which `uv` reads.
- **Wycheproof:** a project of test vectors for known attacks and edge cases, now at `github.com/C2SP/wycheproof`.
- **Origin:** scheme, host and port of a URL. Browsers isolate storage (IndexedDB, `localStorage`) and service workers per origin.
- **XSS:** cross-site scripting: foreign script that runs inside the app's origin.
- **PWA:** progressive web app; on iOS a site added to the Home Screen.
- **UTC day number d:** `floor(unixMillis / 86,400,000)`. 2026-12-06 is day 20,793 (`0x00005139`).
- **`‖`:** byte concatenation. **`x[a..b)`:** bytes a to b-1 of x.

## Context

The browser app plays only locally. The online mode plan (P0 to P8) lets two people, later three, play each other directly over WebRTC. A Cloudflare Worker only sets up the session. There are no accounts. Contacts exchange keys out of band, and a user sees the presence of contacts only.

The owner asked for hybrid post-quantum cryptography: ML-KEM and ML-DSA plus elliptic curves above 256 bits. The plan named ML-KEM-1024 + X448 and ML-DSA-87 + Ed448, `@noble/post-quantum` and `@noble/curves`, and WebCrypto for AES-GCM, HKDF and random numbers.

Four facts shape the design:

- WebRTC encrypts the DataChannel with DTLS. No source found for this ADR (2026-12-06) shows a browser whose DTLS key exchange is post-quantum, so a recording is exposed to HNDL. The plan therefore adds its own layer inside the DataChannel.
- Browsers ship no X448 or Ed448 in WebCrypto; no source found for this ADR shows otherwise. Chrome tests ML-KEM and ML-DSA in an origin trial, Chrome 151 to 154 on desktop and Android (blink-dev "Intent to Experiment", 2026-06-17). Safari has neither. The public-key operations therefore run in JavaScript.
- The app is a static site on GitHub Pages. Pages cannot set HTTP headers, and the app lives at a path under the shared `<account>.github.io` origin.
- The signalling server runs on the Cloudflare free plan: 10 ms CPU per request and 16 KB per relayed blob in the plan. The server must stay small and must not handle keys.

## Threat model

### Assets

| Asset | Where it lives | Why it matters |
|---|---|---|
| Identity private key (89 bytes: ML-DSA-87 seed and Ed448 secret key) | IndexedDB of the installation | Whoever holds it can act as that player to every contact |
| Pair secret per contact | IndexedDB | Gives presence, signalling and session PSK of that pair |
| Contact list (fingerprints, names, bundles) | IndexedDB | The player's social graph |
| Presence | only in transit, the server's memory and the peer's UI | When a person is online, and with whom at the same time |
| IP addresses | SDP and ICE candidates, connection metadata | Location and network of the player |
| Game moves | DataChannel | Low secrecy value; integrity matters, because a forged move changes a game |
| Invite secret | QR code, link, every channel, history and clipboard the link passed through, the inviter's IndexedDB until the invite ends | Whoever has it can pair in place of the invitee and can read the offer |
| Mailbox capabilities `capA`, `capB` | the inviter's and the invitee's IndexedDB until the pairing ends | Whoever has `capA` can write the confirmation; either one deletes the mailbox |
| Installation secret | IndexedDB | Links the padding tokens and connection IDs of one installation |

### Actors and trust assumptions

- **The player's device, browser and the app code are trusted.** The app is fetched from GitHub Pages and cached by its service worker. Whoever can change that code controls all keys. This includes the GitHub account, the build pipeline, the npm supply chain, and every other Pages site of the same account (see [Key storage](#key-storage)).
- **The signalling server is untrusted for confidentiality, integrity and privacy, and trusted only for availability.** This covers Cloudflare and anyone who controls the Worker or its account.
- **Contacts are trusted only to be who they paired as.** A contact may be malicious inside the game.
- **The randomness source is trusted:** `crypto.getRandomValues`. The handshake nonces limit the damage of a weak source; they do not remove it. No code replaces this source, not even in tests ([Randomness](#randomness)).
- **The cryptographic assumptions:** at least one of ML-KEM-1024 and X448 is IND-CCA secure in the composite. At least one of ML-DSA-87 and Ed448 is unforgeable. SHA-2, SHA-3, HMAC and AES-256 keep their usual security margins.

### Threats and how the design answers them

| Attacker | Capability | What the design does | What remains |
|---|---|---|---|
| Passive network attacker (Wi-Fi, ISP) | Reads all packets | TLS to the Worker; AES-256-GCM inside the mailbox, the signalling blobs and the DataChannel, under the DTLS layer | IP addresses, timing and sizes; the Worker's host name in TLS SNI (Server Name Indication) |
| Active network attacker | Changes, drops or injects packets | Composite signatures and finished MACs over a transcript that contains both fingerprints and both DTLS fingerprints; the browser checks the DTLS certificate against the authenticated SDP | Denial of service |
| Malicious signalling server operator | Sees every blob and connection, can drop, delay, replay, reorder, reflect and inject, can fake presence, can log | Blobs are AEAD with keys the server never sees. Replay is caught by session IDs, timestamps, sequence numbers and a set of seen session IDs that survives a page reload; reflection by keys per direction. A contact counts as online only after an encrypted ping and pong, so faked co-presence shows no contact online. Bundles are pinned by the fingerprint from the QR code. The invite secret never reaches the server | IP addresses, timing, sizes, which connections share a token (the co-presence graph), denial of service |
| Malicious contact | Holds a valid pairing; can send any bytes on the DataChannel and any signalling blob | Strict parsers with exact lengths, fail-closed handling, moves validated by `GameController.play()`. The responder answers an SDP offer, and so signs, only after its player accepted a challenge or to reconnect a running game; at most one handshake per contact every 2 s and 50 per contact and UTC day; handshake replies leave no earlier than 300 ms after the message that triggers them, which hides the signing time | Learns the player's presence and, on a direct path, the IP address; can leave or resign; can use an engine; gets a few timing samples of signing ([residual risk 4](#residual-risks)) |
| Malicious stranger who learns a fingerprint | Knows a fingerprint, for example from a photo of an expired QR code | Presence needs the pair secret; pairing needs a live invite secret. A fingerprint alone gives nothing | None known |
| Malicious stranger who learns a presence token | Knows one token, for example from a leaked server log | Can subscribe. The server then reports a second connection on the token to both contacts, but they show each other online only after an encrypted pong, which the stranger cannot produce. Cannot decrypt or inject (blobs fail AEAD) | Co-presence of one pair for one day (plus the 10-minute window); TURN credentials within the per-IP limit |
| Anyone who picks a token | Opens two connections on a self-chosen 16-byte value | Co-presence on a token proves nothing, and this ADR does not count it as a gate for TURN credentials. The TURN bill rests on the per-IP rate limit and the 1-hour credential lifetime of P3 | TURN traffic up to what the per-IP limit allows ([residual risk 11](#residual-risks)) |
| Holder of a leaked invite secret | Saw the QR code or the link before or after B used it | Reads the offer. Can redeem the invite before B; B then sees "invite already used" (the answer slot is write-once). After B answered, sees only the KEM ciphertext: `bundle_B`, `sig_B` and the confirmation are encrypted under keys from the KEM secret. Cannot write the confirmation (needs `capA`). A cannot be impersonated to B, because B pins A's fingerprint | If the holder redeems first: A has a fake contact until the two people compare the SAS |
| Invite channel that can modify the link | A mail or SMS provider, a messenger without end-to-end encryption, or a person who forwards the link; replaces A's link with a link of its own | Only the SAS. The inviter commits to its SAS secret in the offer, so a man in the middle who runs one pairing with A and one with B gets equal codes with a probability of 10^-6 | A full man in the middle between A and B until the two people compare the SAS ([residual risk 9](#residual-risks), [open question 2](#open-questions-for-the-owner)) |
| Thief of an unlocked device | Runs the app as the user | None in v1 (no app lock, see [Key storage](#key-storage)) | Everything of that installation: impersonation to all contacts, presence, past and future presence tokens |
| Holder of a device backup or a copied browser profile | Reads the IndexedDB files of the installation, for example from an operating-system backup, a cloud device backup or a managed endpoint backup | None in v1. P1 checks on each platform whether the default backups include the browser's IndexedDB; the consent or settings text names the risk; resetting the online identity is the remedy ([Key storage](#key-storage)) | Impersonation to every contact and the presence tokens of every day, for as long as the backup exists; nobody can notice it, and v1 has no revocation |
| HNDL attacker with a future CRQC | Records everything now, breaks X448, Ed448 and classical TLS or DTLS later | Pair secrets, session keys, `bundle_B` and the confirmation depend on ML-KEM-1024. The invite secret stays off every network only when it travels as a QR code; a link sent over a classical channel exposes it | Recorded metadata; the classical DTLS layer exposes the handshake messages, which hold only ephemeral public keys and signatures. If the link travelled over a classical channel: the offer, that is `bundle_A` and `fp_A`, and the fact that someone answered |
| Presence enumeration | Subscribes to guessed tokens | Tokens are 128-bit outputs of HKDF over the pair secret; guessing is infeasible. Rate limits on the server (plan, P3) | None known |
| Linking across days | Wants to follow a pair over many days | Tokens change every UTC day and cannot be computed without the pair secret. Padding tokens follow the same midnight window as real tokens, so nothing changes at 00:00 | Whoever sees IP addresses or connection identity links days anyway. Clients online across midnight hold tokens of two days in one connection during the 20-minute window |

### Who learns what

| Party | Learns | Does not learn |
|---|---|---|
| Signalling server | IP and TLS metadata per connection; the padded set of presence tokens per connection; which tokens two connections share; one connection ID per installation and UTC day; mailbox IDs, slots, blob sizes, times, the capability verifiers and a capability when a client presents it; TURN credential requests; the timing of presence probes | Fingerprints, bundles, names, pair secrets, SDP, ICE candidates, moves |
| TURN relay (Cloudflare) | IP addresses of both peers on a relayed path, volume, timing | Content (DTLS and the inner layer) |
| Contact | Presence, fingerprint and bundle, IP address on a direct path, moves | The player's other contacts. Colluding contacts can see that they know the same fingerprint |
| Invitee B before pairing completes | A's bundle (from the offer) | A's other contacts |
| Holder of a leaked invite secret | The offer: `bundle_A`, `ek_inv`, `expiresAt`, the SAS commitment; whether and when someone answered, and the answer's KEM ciphertext; the right to answer if it is first | `bundle_B`, `sig_B`, the confirmation, the pair secret |
| Man in the middle on the invite channel | Everything that A and B exchange through the pairings it runs, until they compare the SAS | Nothing more once the codes have been compared and found different |
| Stranger with a fingerprint | Nothing | |
| HNDL attacker | Metadata and the DTLS-protected handshake messages. If it also recorded a classical channel that carried the link: the offer, that is `bundle_A` and `fp_A`, and the answer's KEM ciphertext | Pair secrets, session keys, SDP, moves, `bundle_B` (all inside AES-256 under keys from ML-KEM-1024) |

### Non-goals

- Anonymity or unlinkability against the signalling operator, Cloudflare or the TURN relay. They see IP addresses.
- Hiding the contact graph from the operator. Two connections on one token reveal a contact pair that is online at the same time.
- Protection against a compromised or unlocked device, a malicious browser extension, or a malicious update of the app code.
- Deniability. A composite signature over a transcript proves to third parties that the key took part.
- Hiding message sizes and timing.
- Several devices per identity, backup and restore, and key rotation.
- Availability against a malicious server or network.
- Fair play beyond the rules. The app validates moves but cannot detect a human who uses an engine.

### Residual risks

1. The server and Cloudflare see IP addresses and can build the co-presence graph for every day. Token rotation does not help against linking by IP address.
2. Signalling blobs, which carry SDP and ICE candidates with IP addresses, are encrypted under keys from the pair secret and have no forward secrecy. Whoever later steals a device and holds a recording of the relay traffic learns the IP addresses of past sessions. Game content keeps forward secrecy through the ephemeral handshake. A ratchet of the pair secret was considered and rejected for v1 ([Alternatives](#alternatives)).
3. Keys lie unwrapped in IndexedDB. Any script in the same origin can read them; on `<account>.github.io` that origin includes every Pages site of the account (decision D12). Device backups and copied browser profiles hold the same bytes, often for years and often in a cloud ([Key storage](#key-storage)).
4. Neither noble library runs in constant time. `@noble/post-quantum` has had no independent audit; its README says it is self-audited at 0.6.1 and does not claim constant-time execution, and ML-DSA signing takes secret-dependent time. The `@noble/curves` README says: "Field operations are not constant-time", which covers the Ed448 and X448 halves. A contact who triggers handshakes, and the TURN relay on a relayed path, can measure message timing. Four rules limit what they see. The responder signs only after its player accepted a challenge, or to reconnect a running game. A contact gets at most 50 handshakes per UTC day. Handshake replies leave no earlier than 300 ms after the message that triggers them. Each pairing gives only one sample. Before a CRQC, a leaked ML-DSA key alone does not allow forgery, because Ed448 must also verify. After a CRQC, Ed448 adds nothing and the ML-DSA key is the only authentication. Identities never rotate in v1, so an ML-DSA key leaked through timing today would allow impersonation after a CRQC. A future ADR on identity rotation must close this ([When to revisit](#when-to-revisit)).
5. Composite ML-KEM is still a draft (draft-24 of 2026-12-04, in the RFC Editor queue). The final RFC may change details; v1 stays pinned to draft-24.
6. Every store that an invite link passes through holds the invite secret: a channel that keeps messages, the browser history and its sync, and a clipboard history or a synced clipboard. Examples of the last are the Windows clipboard history with its cloud sync and the clipboard of a keyboard app. A link sent over a channel without post-quantum key agreement also exposes the secret to an HNDL recorder of that channel. The invite page removes the fragment from the address bar and the session history before any other script runs ([Invite link](#invite-link)). Whether a browser's global or synced history keeps the original URL was not checked. One redemption, 24-hour expiry, the encryption of the answer and confirmation under the KEM secret, and the SAS limit the damage. The QR code is the only path that keeps the invite secret off every network.
7. Browsers may evict IndexedDB. Safari deletes all script-writable storage of a site after seven days of Safari use without interaction with that site (WebKit, March 2020); Home Screen web apps have their own counter. A lost identity means pairing again with every contact.
8. A thief of the pair secret can compute the presence tokens of every past and future day. This harms only together with server logs, which the plan turns off.
9. A link that an attacker can modify in transit allows a full man in the middle between A and B. The SAS is the only defence, and in v1 comparing it is optional ([open question 2](#open-questions-for-the-owner)).
10. If B does not read the confirmation before the mailbox expires, A keeps a contact that B does not have. A then sees that contact as never online and can delete it.
11. Token co-presence is no proof of a peer, so the condition "TURN only when both peers are present" of the plan stops only accidental requests. What one client can cost on TURN is bounded by the per-IP rate limit and the 1-hour credential lifetime alone. ADR 0005 counts the co-presence condition among the limits on the TURN bill; that statement is too strong.

## Decision

> In the context of an opt-in online mode in which browsers play over WebRTC, set up by a signalling server that must learn as little as possible, with identities that exist only as keys exchanged out of band,
> facing harvest-now-decrypt-later attackers, an untrusted signalling server, a DTLS layer that is not post-quantum, and browsers without X448 and Ed448 (and, in Safari, without ML-KEM and ML-DSA) in WebCrypto,
>
> we decided for an end-to-end layer of our own from two IETF composites, HKDF-SHA-512 and AES-256-GCM, implemented with `@noble` in every browser, as the decisions D1 to D14 in the table below define it,
> and against plain DTLS, home-made hybrid combiners, P-521 or X25519/Ed25519 as the classical half, ML-DSA-65, WebCrypto ML-KEM/ML-DSA where present, static KEM keys in the identity, passphrase-wrapped keys in v1, a ratchet of the pair secret, and token co-presence as proof of a peer,
>
> to achieve confidentiality that holds while ML-KEM-1024 or X448 holds, authentication that holds while ML-DSA-87 or Ed448 holds, a server that sees only pseudonymous tokens and ciphertext, and external test vectors for every primitive and both composites,
> accepting about 21 ms of CPU per handshake side on a desktop (phones unmeasured), 12,947 bytes per handshake, 300 ms of added delay per handshake reply, libraries without an independent audit of the pinned versions and without constant-time execution, keys that same-origin code and device backups can read, an SAS that people may skip, and a server that still sees IP addresses and the co-presence graph.

| # | Decision | Section |
|---|---|---|
| D1 | Hybrid signature: Composite ML-DSA `id-MLDSA87-Ed448-SHAKE256` (RFC 10073) with pure Ed448, hedged ML-DSA signing with the 32 random bytes passed in, application context per purpose | [Signatures](#signatures-composite-ml-dsa-87--ed448) |
| D2 | Hybrid KEM: Composite ML-KEM `id-MLKEM1024-X448-SHA3-256` (draft-24), assembled from noble's ML-KEM-1024, X448 and SHA3-256, not from noble's `hybrid.js`; its 32-byte secret enters an HKDF-SHA-512 key schedule with a PSK and the full transcript | [Key agreement](#key-agreement-composite-ml-kem-1024--x448-inside-an-hkdf-key-schedule) |
| D3 | AEAD: AES-256-GCM from WebCrypto. Sessions use keys per direction with counter nonces; asynchronous blobs use a fresh key per blob, from a random 256-bit salt or from a fresh KEM secret, and an all-zero nonce. Blobs are sealed only through one function that draws the salt itself | [AEAD, hash, fingerprint](#aead-hash-fingerprint), [Conventions](#conventions) |
| D4 | Hash: SHA-512 for transcripts and HKDF; fingerprint: SHA-512/256, 32 bytes | [AEAD, hash, fingerprint](#aead-hash-fingerprint) |
| D5 | The identity is the composite signature key only; every KEM key is ephemeral or lives for one invite; the fingerprint is the ID | [No long-term KEM key](#no-long-term-kem-key-no-separate-id) |
| D6 | Libraries, pinned exactly: `@noble/post-quantum` 0.7.1, `@noble/curves` 2.4.0, `@noble/hashes` 2.4.0 (`@noble/ciphers` 2.4.0 comes in as a dependency and stays unused) | [Libraries](#libraries-and-audit-status) |
| D7 | `@noble` in every browser; WebCrypto ML-KEM/ML-DSA is not used in v1 | [WebCrypto ML-KEM and ML-DSA](#webcrypto-ml-kem-and-ml-dsa-not-in-v1) |
| D8 | Keys unwrapped in IndexedDB, no app lock, `navigator.storage.persist()` requested at opt-in; identity per installation, no export | [Key storage](#key-storage) |
| D9 | Invite link `<app>join/#i=v1.` with fingerprint and invite secret, removed from the address bar before any other script runs and kept only in memory until consent. Pairing through the mailbox with a KEM key per invite; the invitee's bundle and the confirmation encrypted under keys from the KEM secret; write capabilities for the confirmation slot and for deletion; a confirmation MAC; an SAS whose secret the inviter commits to in the offer | [Invite link](#invite-link), [Pairing](#pairing-over-the-mailbox) |
| D10 | Presence: one 16-byte token per pair and UTC day; tokens of the neighbouring day only within 10 minutes of midnight; the set padded to a multiple of 8 with padding slots that follow the same midnight rule | [Pair keys and presence tokens](#pair-keys-and-presence-tokens) |
| D11 | Session: an SDP offer only after an accepted challenge or for a reconnect; ICE restarts with message types of their own, sent only by the initiator; three handshake messages inside the DataChannel with a 300 ms reply deadline; records with implicit counters, hard limits, fail closed, every reconnect is a new handshake | [Signalling blobs](#signalling-blobs), [Session handshake](#session-handshake), [Records](#records-limits-and-close) |
| D12 | The online mode ships only from an origin that serves nothing else, not from the shared `<account>.github.io` | [Key storage](#key-storage) |
| D13 | A contact counts as online only after an encrypted ping and pong; co-presence on a token proves nothing and is no gate for TURN; at most one signalling connection per installation | [Presence confirmation](#presence-confirmation) |
| D14 | Every random input is a named parameter of a derandomized function; production wrappers draw it with `crypto.getRandomValues`; nothing replaces that source, not even in tests | [Randomness](#randomness) |

## Why this suite

### Security level: what "more than 256 bits" buys

The owner asked for curves above 256 bits. The classical half of a hybrid has one job: it protects if ML-KEM or ML-DSA, or their young JavaScript implementation, turns out to be broken. A CRQC breaks every curve, whatever its size, so a larger curve adds nothing against quantum attackers. Against classical attackers, X25519 and Ed25519 (about 128-bit security) are already out of reach. The mainstream choice would therefore be ML-KEM-768 + X25519 (X-Wing), which Chrome's guidance recommends.

The owner's choice still has a real, if small, value: Curve448 gives a margin against unexpected classical progress on elliptic curves, and the cost is low. Measured: X448 and Ed448 add about 5 ms per handshake side in Node.js. RFC 10073 and the composite KEM draft both define exactly the pairs ML-DSA-87 + Ed448 and ML-KEM-1024 + X448. This ADR keeps the owner's levels.

"Above 256 bits" refers to the curve size. X448 and Ed448 give about 224-bit classical security (RFC 7748, section 1). Only P-521 reaches about 256 bits; see [Alternatives](#alternatives) for why it is not chosen.

ML-KEM-1024 and ML-DSA-87 are category 5. Category 3 (ML-KEM-768, ML-DSA-65) is what NIST recommends as the default, and it would be enough here. The extra cost is about 500 bytes per KEM message and, measured, 36 % more signing time (12.3 against 9.0 ms median). This ADR keeps category 5, for three reasons. The owner asked for it. NSA's CNSA 2.0 suite pairs exactly ML-KEM-1024 with ML-DSA-87. And the margin protects against further progress in lattice cryptanalysis, which matters for HNDL data. Signatures need no HNDL margin for past sessions: a future forgery cannot reach back into a finished session. Future sessions are a different matter, because identities do not rotate: after a CRQC the ML-DSA key is the only authentication ([residual risk 4](#residual-risks)). ML-DSA-87 is kept for consistency, not for necessity.

### Signatures: Composite ML-DSA-87 + Ed448

D1 uses RFC 10073 (October 2026) exactly:

- `M' = Prefix ‖ Label ‖ len(ctx) ‖ ctx ‖ SHAKE256(M, 64 bytes)`, where `Prefix` is ASCII `CompositeAlgorithmSignatures2025` and `Label` is ASCII `COMPSIG-MLDSA87-Ed448-SHAKE256`.
- `mldsaSig = ML-DSA-87.Sign(sk, M', ctx = Label)` and `tradSig = Ed448.Sign(sk, M')`, where Ed448 is pure Ed448 (RFC 8032, section 5.2) with `phflag` 0 and an empty context, never Ed448ph (`phflag` 1, which signs a SHAKE256 hash of the message).
- Signature `mldsaSig ‖ tradSig` (4,627 + 114 = 4,741 bytes), public key `mldsaPK ‖ edPK` (2,592 + 57 = 2,649 bytes), private key `mldsaSeed ‖ edSK` (32 + 57 = 89 bytes).
- A signature is valid only if both parts verify.

A home-made "sign twice, concatenate" would work too. RFC 10073 adds what a home-made version would likely miss: the prefix and the label make a stripped part useless as a stand-alone signature (weak non-separability, RFC 10073 security considerations). The RFC also publishes test vectors. This ADR checked the RFC's vector `id-MLDSA87-Ed448-SHAKE256` with the pinned noble versions on 2026-12-06. Key derivation from the 89-byte private key matched; both the plain signature and the signature with context verified in both parts; a one-bit change of `M'` failed in both parts.

ML-DSA signing stays hedged: 32 fresh random bytes `rnd` per signature, as in noble's default. Hedged signing resists fault and timing attacks better than deterministic signing, and the protocol needs no reproducible signatures. The production code draws `rnd` itself and passes it to noble as `extraEntropy`; tests pass fixed values ([Randomness](#randomness)).

### Key agreement: Composite ML-KEM-1024 + X448 inside an HKDF key schedule

D2 uses `id-MLKEM1024-X448-SHA3-256` of `draft-ietf-lamps-pq-composite-kem-24` as the KEM:

- `ek = mlkemEK ‖ x448PK` (1,568 + 56 = 1,624 bytes); `dk = mlkemSeed ‖ x448SK` (64 + 56 = 120 bytes).
- `Encaps`: ML-KEM-1024 encapsulation to `mlkemEK` with the 32-byte message `m` of FIPS 203; a fresh X448 key pair `(e, E)` from a 56-byte secret `e`; `tradSS = X448(e, x448PK)`; `ct = mlkemCT ‖ E` (1,568 + 56 = 1,624 bytes).
- `ss = SHA3-256(mlkemSS ‖ tradSS ‖ E ‖ x448PK ‖ "MLKEM1024-X448")`, 32 bytes.

P1 assembles this from noble's `ml_kem1024`, `x448` and `sha3_256`. It MUST NOT use noble's `hybrid.js`. Its `QSF` export has the same combiner (`ss0 ‖ ss1 ‖ ct1 ‖ pk1 ‖ label`), but its key generation expands a 32-byte seed with SHAKE256 (`combineKEMS(32, …, expandSeedXof(xof), …)` in `@noble/post-quantum` 0.7.1). The draft's private key is the 120-byte `mlkemSeed ‖ x448SK`, so a `QSF` key would fail the draft's vector.

This is the X-Wing style combiner ("QSF" in the draft), applied to ML-KEM-1024 and X448. It relies on the C2PRI property of ML-KEM for not hashing the ML-KEM ciphertext; the draft gives the analysis. The protocol's key schedule then binds more than the combiner needs. HKDF-SHA-512 takes `ss` as input keying material and the PSK as salt, and every derived key carries a SHA-512 hash of the full transcript in its info string. That transcript holds both complete composite public keys and ciphertexts, both fingerprints, both DTLS fingerprints and both nonces. So the plan's requirement, "a KDF over both shared secrets and the full transcript", holds in two steps: SHA3-256 over both secrets, then HKDF over that output and the transcript.

The alternative is TLS style: feed `mlkemSS ‖ tradSS` directly into HKDF. It is as strong under the usual assumptions. The composite wins on testability: the draft publishes vectors, so the hybrid KEM is tested against an outside source before the key schedule is. This ADR checked the draft's vector `id-MLKEM1024-X448-SHA3-256` with noble on 2026-12-06: `ek` from the seed matched, and the decapsulated and combined secret matched `k`. Draft-24 is in the RFC Editor queue; P1 checks whether an RFC number exists and whether anything changed (see [When to revisit](#when-to-revisit)).

### AEAD, hash, fingerprint

- **AES-256-GCM** (D3) is the only AEAD in WebCrypto in all three browser engines. WebCrypto runs it in native, constant-time code. With 256-bit keys, Grover's algorithm leaves about 128 bits. ChaCha20-Poly1305 is not in WebCrypto outside the origin trial. AES-GCM-SIV (RFC 8452, a mode that tolerates nonce reuse) is not in WebCrypto. The nonce rules of [Records](#records-limits-and-close) and [Conventions](#conventions) rule out reuse by construction instead.
- **SHA-512 and HKDF-SHA-512** (D4) come from WebCrypto in every engine and match category 5.
- **Fingerprint SHA-512/256** (D4), 32 bytes. Its job is second-preimage resistance: a server that wants to substitute a bundle must find another bundle with the same fingerprint. That costs about 2^256 classically and about 2^128 Grover evaluations, the same as an AES-256 key search, which defines category 5. Collision resistance (2^128) does not matter: only the owner of a bundle controls its content, and two bundles of one owner with the same fingerprint give that owner nothing. SHA-512/256 is a standard function with its own initial value, so there is no truncation rule to get wrong, and NIST ACVP publishes vectors for it (`SHA2-512-256-1.0`). WebCrypto lacks it; `@noble/hashes` provides `sha512_256`. A 64-byte fingerprint would fit the QR budget as well but would add nothing that the threat model needs.

### No long-term KEM key, no separate ID

The plan gave each installation an ML-KEM-1024 + X448 key pair besides the signature key, and a random 128-bit ID. D5 drops both:

- Every key agreement in this protocol is interactive (the session) or bound to one invite (pairing). Pairing uses a KEM key that lives only as long as the invite. No message is ever encrypted to a long-term KEM key, so such a key would only be a long-lived decryption key to steal. Dropping it also shrinks the bundle from about 4.3 KB to 2,651 bytes.
- The fingerprint already identifies the bundle uniquely. A second identifier could disagree with the keys and would need its own binding.

### Libraries and audit status

Checked on 2026-12-06 in the READMEs of the npm packages, in the npm registry and, for Patch the Planet, on OpenAI's announcement page:

| Package | Version (release date) | Independent audit | Notes |
|---|---|---|---|
| `@noble/post-quantum` | 0.7.1 (2026-08-27) | **none**: "The library has not been independently audited yet." Self-audit at 0.6.1, April 2026 | No constant-time claim. Its dependencies are pinned exactly: curves, hashes and ciphers 2.4.0 |
| `@noble/curves` | 2.4.0 (2026-08-27) | No published independent audit of the 2.x line. At 2.3.0 (August 2026) the README lists a review "by Trail of Bits, in collaboration with OpenAI", "during 'Patch the Planet' initiative", scope "everything"; it links no report and, unlike the other entries, does not say "independently". Patch the Planet pairs AI-assisted vulnerability research (Codex Security, GPT-5.5-Cyber) with review by Trail of Bits engineers (OpenAI announcement). The last published independent audit that covers `ed448` and `montgomery` (X448) is Cure53 at 1.6.0, September 2024. Earlier: Kudelski 2023, Trail of Bits 2023 | "We're targetting algorithmic constant time"; JIT and garbage collector prevent stronger claims. Also: "Field operations are not constant-time" |
| `@noble/hashes` | 2.4.0 (2026-08-27) | Cure53 at 1.0.0, January 2022; `argon2` and `sha3-addons` excluded from the audit | 2.5.0 appeared on 2026-12-06 and is excluded by the 14-day rule of `docs/supply-chain.md` |

All three releases are older than the 14 days that `docs/supply-chain.md` requires. They were installed with `min-release-age=14` and `ignore-scripts=true` into a scratch directory, not into the repository.

What this implies:

- The post-quantum half rests on an unaudited JavaScript library. The classical half rests on `@noble/curves`, whose last published independent audit of `ed448` and `montgomery` is two major lines older than the pinned 2.4.0. The hybrid limits the damage: a bug that breaks ML-KEM or ML-DSA in noble leaves X448 or Ed448 standing, and the reverse also holds. A bug in both halves breaks the hybrid. This is still the strongest practical argument for the hybrid in this project.
- Correctness therefore rests on outside vectors (ACVP, Wycheproof, the RFCs, the composite vectors) and on OpenSSL 3.5.9, an independent implementation. This ADR compared OpenSSL 3.5.9 and noble with fixed seeds: deterministic ML-DSA-87 signatures with context and ML-KEM-1024 encapsulations were byte-identical. Vectors and cross-checks show correct outputs; they say nothing about side channels.
- Timing side channels are not ruled out, in either half. See residual risk 4.

### Cost

Measured on 2026-12-06 in Node.js 24.21.0 on an Apple M3 Max shared with other jobs (load average 3.6 to 6.1). Median of n runs after a warm-up, single-threaded, with the pinned versions. **These are desktop numbers, not phone numbers.** A phone CPU is slower by a factor that this ADR did not measure. P1 must measure in Safari on an iPhone and in Chrome on an Android phone.

| Operation | Median (ms) | n | Note |
|---|---|---|---|
| ML-KEM-1024 keygen / encaps / decaps | 0.41 / 0.48 / 0.47 | 200 each | |
| ML-DSA-87 keygen from seed | 2.70 | 100 | once per app start |
| ML-DSA-87 sign (hedged) | 12.26 | 200 | min 5.9, max 69.5 (rejection sampling) |
| ML-DSA-87 verify | 3.09 | 200 | |
| ML-DSA-65 sign / verify | 9.02 / 2.01 | 200 each | for comparison only |
| Ed448 sign / verify | 0.73 / 2.15 | 200 each | |
| X448 keygen / shared secret | 0.50 / 1.98 | 200 each | |
| SHA-512/256 of 2,667 bytes (noble) | 0.026 | 500 | |
| WebCrypto HKDF-SHA-512, 32 bytes out | 0.017 | 200 | |
| WebCrypto AES-256-GCM, 256 bytes | 0.015 | 500 | |
| WebCrypto PBKDF2-SHA-512, 210,000 iterations | 40.6 | 5 | only for the rejected passphrase option |
| noble argon2id, 19 MiB, t = 2 | 104 | 3 | only for the rejected passphrase option |
| noble argon2id, 64 MiB, t = 3 | 542 | 3 | only for the rejected passphrase option |

Sum per handshake side, from these medians: initiator about 21.6 ms (KEM keygen, decaps, one composite verify, one composite sign); responder about 21.2 ms (encaps, one sign, one verify). ML-DSA-87 signing is more than half of it. Pairing costs A about 14 ms for the offer and about 8 ms for the answer. It costs B about 21 ms. The noble README gives figures for an Apple M4 that are of the same order (ML-DSA-65: 294 signatures per second).

The measurement script was a throwaway file outside the repository. It called each operation in a loop with `performance.now()` and printed min, median and max.

### WebCrypto ML-KEM and ML-DSA: not in v1

D7 uses noble everywhere and does not prefer WebCrypto ML-KEM/ML-DSA where a browser has it. The reasons:

- X448 and Ed448 are not in browser WebCrypto, so noble and secret bytes in JavaScript are needed anyway.
- Safari has no ML-KEM or ML-DSA in WebCrypto; Chrome has them in an origin trial only, and an origin trial ends. The Chrome thread says that Firefox "is shipping anyway", without a version; this ADR found no Firefox release that confirms it. Two code paths would double the test matrix for a gain on some browsers.
- noble is fast enough ([Cost](#cost)).

Mixing implementations would be safe: FIPS 203 and FIPS 204 fix every byte of keys, ciphertexts and signatures, so a noble peer and a WebCrypto peer interoperate. Equality would be shown by running the same ACVP and composite vectors against both back ends. Revisit when all three browser engines ship ML-DSA in stable versions (see [When to revisit](#when-to-revisit)). A composite signature needs both halves, so one non-extractable half is enough. A script that copies the identity's bytes then lacks the ML-DSA key and cannot forge signatures later, even after a CRQC breaks Ed448. Ed448 need not move into WebCrypto for this. Two limits stay: a same-origin script can still *use* the key while it runs, and a copied browser profile still holds the bytes of a non-extractable key ([Key storage](#key-storage)).

The Worker does no protocol cryptography; it relays opaque blobs and compares the SHA-256 of a presented mailbox capability with a stored value, which is access control, not end-to-end cryptography. Its WebCrypto flag `webcrypto_modern_algorithms` (Cloudflare changelog of 2026-09-28) is therefore irrelevant to this ADR.

## Key storage

**Decision D8.** The identity private key (89 bytes), the pair secrets and the pending invite state are stored as plain bytes in IndexedDB. There is no passphrase and no app lock in v1. At opt-in the app calls `navigator.storage.persist()`. The identity belongs to one installation: no export, no backup, no sync between devices.

**Decision D12.** The online mode ships only from an origin that serves nothing else, for example a custom domain for this repository's Pages site. Until then it stays disabled.

Why the keys cannot be protected better:

- The keys are noble keys, that is, byte arrays in JavaScript. WebCrypto can make only its own keys non-extractable. No browser offers Ed448, and Safari offers no ML-DSA, as a WebCrypto key.
- Wrapping the bytes with a non-extractable WebCrypto AES key would protect almost nothing. Script in the origin can call `decrypt` with the stored `CryptoKey`. Malware that reads the browser profile finds both the wrapped bytes and the serialised `CryptoKey` in the same IndexedDB files.
- A passphrase would protect against a stolen unlocked device and a copied profile. One unlock with PBKDF2-SHA-512 and 210,000 iterations takes 41 ms (Node.js, desktop). noble argon2id takes 104 ms with 19 MiB and t = 2, and 542 ms with 64 MiB and t = 3. Phones are slower. The player would type the passphrase at every app start that goes online. For a casual game identity this cost outweighs the gain. Revisit if identities gain value, for example through ratings.

**The shared origin is the larger risk.** The app is deployed at `https://<account>.github.io/marble-lantern/`. That origin also serves the account's user site and every other project site of the account. They all share IndexedDB and `localStorage`. A service worker registered by one of them with scope `/` can intercept requests of all the others. Any page on any of those sites, or an XSS in one of them, could therefore read or use the keys. D12 removes this. It also changes the URL of the offline app, so `localStorage` settings stay behind at the old origin (open question 1).

**What the player loses on clearing site data:** the identity, all contacts and pair secrets, and pending invites. Contacts then see the old identity as never online. Pairing again creates a new identity with a new fingerprint. The same person on a phone and a laptop has two identities, and a contact sees two entries.

**Backups and copied profiles.** Operating-system backups, such as macOS Time Machine, iOS and Android device backups and managed endpoint backups, may include the browser's IndexedDB files. The 89-byte identity key and every pair secret then sit in the backup as plain bytes for as long as the backup is kept, often years and often in a cloud. Whoever obtains such a backup can act as the player to every contact and compute every pair's presence tokens; v1 can neither detect nor revoke this. P1 checks on each target platform whether the default backups include the browser's IndexedDB and records the result in this ADR. The consent or settings text names the risk (P6). The remedy is "reset online identity". The app deletes the identity, the pair secrets and the contacts, and the player pairs again. Because v1 has no revocation, the player must also ask each contact to delete the old entry. The plan's withdrawal of consent already deletes keys and contacts, so P6 can offer the reset as that function. Only a passphrase would protect a backup ([When to revisit](#when-to-revisit)).

**Eviction.** Browsers may evict IndexedDB under storage pressure. Safari also deletes all script-writable storage of a site after seven days of Safari use without interaction with that site. Home Screen web apps keep their own counter (WebKit blog, "Full Third-Party Cookie Blocking and More", 2020-03-24). WebKit grants `persist()` by heuristics, for example when the site runs as a Home Screen web app (WebKit blog, "Updates to Storage Policy", 2023-08-10). On iOS the online mode should therefore suggest installing the app to the Home Screen. Whether the 2020 rule still holds in current iOS was not re-verified.

**Origin:** the owner's requirement of hybrid post-quantum keys; the plan (IndexedDB, identity per installation); measurements of 2026-12-06 in this ADR; the GitHub Pages deployment named in `docs/web-ui.md`; the backup paragraph: review of 2026-12-06 ([Decision log](#decision-log)).
**Rationale:** without an origin of its own, all other protection is moot. A passphrase costs every online start of a game. Naming the backup risk and offering a reset is the most v1 can do without a passphrase.
**Limits:** applies to v1. A passphrase option, export, several devices and revocation need a new ADR. D12 does not apply to the offline mode, which stores no secrets.

## Where this ADR departs from the plan

1. **No static KEM key in the identity** ([D5](#no-long-term-kem-key-no-separate-id)). The plan had one; nothing needs it.
2. **No separate 128-bit ID.** The fingerprint is the ID. The invite carries no ID; the mailbox ID is derived from the invite secret.
3. **IETF composites instead of own combiners** (D1, D2). The plan described the combiners in its own words; the composites give the same properties plus outside test vectors.
4. **Presence at midnight.** "Accept yesterday, today and tomorrow" is right for incoming relayed blobs. If a client also subscribed to all three tokens all day, consecutive days would share two tokens per contact, and anyone who sees only tokens could chain all days. Subscriptions therefore hold the neighbouring day's token only within 10 minutes of midnight (D10).
5. **What rotation achieves.** The plan says rotation "limits linkability". It does so only against an observer who sees tokens without IP addresses or connection identity. The server operator sees IP addresses, so rotation does not protect against the operator (residual risk 1).
6. **Signalling without forward secrecy.** The plan encrypts SDP and ICE end to end, which this ADR keeps. These blobs use keys from the pair secret, so they have no forward secrecy (residual risk 2). Moving the handshake before the SDP exchange would fix this, at the cost of more and larger relayed messages; a ratchet of the pair secret would limit it, at the cost of state that can fall out of step. See [Alternatives](#alternatives).
7. **Own origin** (D12). The plan did not cover the shared `github.io` origin.
8. **Invite path.** The plan put the invite into the fragment of the app URL (`#i=v1.`). This ADR keeps the fragment but moves it under its own path, `<app>join/#i=v1.…`. A service worker of an older build serves the cached app shell for the app URL, and that shell would neither parse nor remove the invite ([Invite link](#invite-link)).
9. **TURN gate.** The plan issues TURN credentials "only when both peers are present on the token". Co-presence on a token proves nothing: the second connection can be a stale socket, another tab or a stranger. This ADR does not count it as protection of the TURN bill (D13, residual risk 11).
10. **Presence needs a proof.** The plan shows a contact as online when both are on the token. This ADR requires an encrypted ping and pong first, and at most one signalling connection per installation (D13).

Two further findings affect later phases:

- **iOS storage separation.** On iOS a Home Screen web app does not share storage with Safari (not re-verified for this ADR). A QR code scanned with the camera opens Safari, not the installed app. The installed app therefore needs a field to paste an invite (P2, P6).
- **Test vectors.** RFC 5869 has no HKDF-SHA-512 test cases, only SHA-256 and SHA-1. The plan's list of official vectors is extended accordingly ([Test plan](#test-plan)).

## Specification

This chapter is normative for protocol version 1. "MUST" and "MUST NOT" are absolute requirements; "SHOULD" is a requirement that an implementation may skip only for a stated reason. Every failure named here is handled as [Errors](#errors) defines.

### Conventions

- Integers are unsigned and big-endian. `u8`, `u16`, `u32`, `u64` encode an integer into 1, 2, 4 and 8 bytes.
- `be64(x)` decodes 8 bytes `x` as an unsigned big-endian integer in the range 0 to 2^64 − 1. JavaScript MUST compute it without loss, with `BigInt`: `new DataView(x.buffer, x.byteOffset, 8).getBigUint64(0)`. A `Number` loses precision above 2^53.
- Strings are ASCII unless stated otherwise. `PREFIX` is the 25-byte ASCII string `marble-lantern/online/v1/`.
- `base64url` is RFC 4648, section 5, without padding.
- `H(x)` is SHA-512 (64 bytes).
- `random(n)` is n bytes from `crypto.getRandomValues`. Only the production wrappers of [Randomness](#randomness) call it.
- Times are Unix milliseconds (`u64`) from the device clock.
- `KDF(ikm, salt, label, ctx, L)` is HKDF-SHA-512 (RFC 5869) with input keying material `ikm`, salt `salt`, output length `L` bytes and `info = Info(label, ctx, L)`. An empty salt is the empty byte string; RFC 5869 treats it as 64 zero bytes, and HMAC gives the same result for both.
- `Info(label, ctx, L) = u16(L) ‖ u8(25 + len(label)) ‖ PREFIX ‖ label ‖ u8(len(ctx)) ‖ ctx`. `len(label)` MUST be at most 230 and `len(ctx)` at most 255.
  Example, derived by hand: `Info("presence", c, 16)` with a 68-byte `c` is `00 10 ‖ 21 ‖ "marble-lantern/online/v1/presence" ‖ 44 ‖ c`, 105 bytes.
- `MAC(k, m)` is HMAC-SHA-512 (64 bytes). A MAC check MUST call `crypto.subtle.verify("HMAC", key, mac, m)` and MUST NOT compare bytes in JavaScript. JavaScript cannot promise a constant-time loop; `verify` moves the comparison into the browser's native code. Whether every engine compares in constant time was not checked for this ADR.
- `AEAD(k, n, p, a)` is AES-256-GCM with a 32-byte key, 12-byte nonce, plaintext p and AAD a; the output is the ciphertext followed by the 16-byte tag.
- **Nonce rule.** A key used with more than one nonce MUST use the counter construction of [Records](#records-limits-and-close). Every other AES-GCM key MUST be fresh for exactly one message and is used with the all-zero nonce `00 × 12`. It is fresh because its KDF input holds a 32-byte random salt drawn for this message, or a KEM secret `ss` that encrypts nothing else under the same label.
- `seal(root, label, ctx, header, extraAad, body)` is the only production function that encrypts a blob under a salted key. It draws `salt = random(32)` itself, derives `k = KDF(root, salt, label, ctx, 32)` and returns the blob `header ‖ salt ‖ AEAD(k, 00 × 12, body, header ‖ salt ‖ extraAad)`. It accepts no salt and no key, and it caches no key. Its derandomized form `sealDerand(…, salt)` is for tests and the generator only ([Randomness](#randomness)). The mailbox and signalling blobs below are `seal` outputs with a 2-byte header.
- Secret byte arrays SHOULD be overwritten with zeros after use. JavaScript gives no guarantee; this is best effort.

### Primitives

| Name | Definition | Sizes (bytes) |
|---|---|---|
| `CompSig` | Composite ML-DSA `id-MLDSA87-Ed448-SHAKE256`, RFC 10073. `SignDerand(sk, M, ctx, rnd32)` and `Verify(pk, M, sig, ctx)` with an application context `ctx`; the production wrapper is `Sign(sk, M, ctx) = SignDerand(sk, M, ctx, random(32))` | pk 2,649; sk 89; sig 4,741 |
| `CompKEM` | Composite ML-KEM `id-MLKEM1024-X448-SHA3-256`, draft-ietf-lamps-pq-composite-kem-24. `KeyGen(seed120)`, `EncapsDerand(ek, m32, e56)`, `Decaps(dk, ct)`; the production wrapper is `Encaps(ek) = EncapsDerand(ek, random(32), random(56))` | ek 1,624; dk 120 (seed form); ct 1,624; ss 32 |
| `FP(bundle)` | `SHA-512/256(PREFIX ‖ "fingerprint" ‖ bundle)` | 32 |

Requirements on the primitives:

- `CompKEM.Encaps` MUST reject an ML-KEM encapsulation key that fails the modulus check of FIPS 203, section 7.2. noble 0.7.1 does: a test of this ADR with a coefficient of 4,095 threw "wrong publicKey modulus".
- X448 MUST reject low-order inputs and an all-zero shared secret. noble 2.4.0 checks low-order points before the scalar multiplication and throws. Any exception from a primitive is a protocol failure.
- ML-DSA-87 signing MUST be hedged in production: `rnd32` is a fresh `random(32)`, passed to noble as `extraEntropy`. In `EncapsDerand`, `m32` is the message `m` of FIPS 203 (noble: the `msg` argument of `ml_kem1024.encapsulate`) and `e56` is the X448 ephemeral secret key, from which `E = X448(e56, 5)`. Production code MUST pass every random input itself and MUST NOT let a library draw it.
- Signature contexts (`ctx` of `CompSig`) are ASCII: `PREFIX ‖ "offer"`, `PREFIX ‖ "answer"`, `PREFIX ‖ "hs-responder"`, `PREFIX ‖ "hs-initiator"`.

### Randomness

**Decision D14.** Every value that the protocol draws at random is a named parameter of a derandomized function. Tests and the layer C generator call only these functions, with the values that `protocol-v1.json` lists by name and call. The production wrappers call `random(n)` for each value and pass it. No code replaces `crypto.getRandomValues`, `globalThis.crypto` or a library's random source, in production or in tests, and no module exports a setter for randomness.

| Name | Bytes | Drawn for |
|---|---|---|
| `mldsaSeed`, `edSK` | 32, 57 | the identity, once at opt-in |
| `installSecret` | 32 | the installation, once at opt-in |
| `inviteSecret`, `inviteKemSeed`, `n_A`, `capA` | 32, 120, 32, 32 | each invite (A) |
| `capB` | 32 | each answer (B) |
| `m`, `e` | 32, 56 | each `CompKEM.Encaps`: the pairing answer and HELLO_R |
| `rnd` | 32 | each `CompSig.Sign`: offer, answer, HELLO_R, FINISH_I |
| `salt` | 32 | each `seal` call |
| `sessionId` | 16 | each session (I) |
| `probe` | 16 | each presence ping |
| `ekSeed_I`, `nonce_I` | 120, 32 | each HELLO_I |
| `nonce_R` | 32 | each HELLO_R |

The order in which a wrapper draws its values is not specified, because no test depends on it: the vector file names each value.

**Origin:** review of 2026-12-06 ([Decision log](#decision-log)). It replaces the earlier seam, a constructor parameter that defaulted to `crypto.getRandomValues`.
**Rationale:** an independent generator can reproduce a message byte for byte only if every random input has a name and a place. A hook that replaces the random source "for tests" could ship in the bundle; if a leftover flag or an XSS reached it, every key, salt and nonce would become predictable.
**Limits:** applies to all code under `web/src/online/` and to the generator. It does not cover the browser's own randomness in WebRTC (ICE credentials, DTLS keys).

### Identity bundle and fingerprint

An installation generates its identity once, at opt-in: `sk = mldsaSeed ‖ edSK` with `mldsaSeed = random(32)` and the Ed448 secret key `edSK = random(57)`, the RFC 10073 private key format. It also draws `installSecret = random(32)`. It stores `sk`, the bundle and `installSecret`.

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | bundle version `0x01` |
| 1 | 1 | suite `0x01` (= `CompSig` + `CompKEM` + HKDF-SHA-512 + AES-256-GCM + SHA-512) |
| 2 | 2,649 | `CompSig` public key: ML-DSA-87 public key (2,592) ‖ Ed448 public key (57) |
| | 2,651 | total |

`fp = FP(bundle)`. A receiver MUST reject a bundle with another length, version or suite.

### Invite link

A creates an invite with `inviteSecret = random(32)` and shows the link `<app URL>join/#i=v1.<base64url(fp_A ‖ inviteSecret)>`, where `<app URL>` ends with `/`. The payload is 64 bytes, 86 characters; `join/#i=v1.` plus the payload is 97 characters. With an app URL of at most 55 characters, the whole link is at most 152 bytes, which is what a QR code of version 8 at error correction level M holds in byte mode. The budget of 300 bytes leaves room for a longer host name.

The parser MUST accept only this form: the exact prefix `v1.`, then 86 base64url characters without padding that decode to 64 bytes. The encoding MUST be canonical: encoding the 64 bytes again gives the same 86 characters, so a last character with unused bits set is rejected. Everything else is "invalid invite". The app parses the link before consent and sends nothing until the user has opted in.

**The invite page.** `join/` is a page of its own (`join/index.html`), not the app shell at the scope root. A service worker of an older build sends a navigation to a path that it does not know to the network: `routeRequest` in `web/src/pwa/sw-core.ts` serves the cached shell only for the scope root and `index.html`. So no older build can load a shell that ignores the invite. The service worker of the online build MUST also send `join/` to the network. The first script of the page, inline in `<head>` and allowed by its hash in the CSP, MUST copy `location.hash` into a variable and remove it with `history.replaceState(null, "", location.pathname)` before any other script or resource loads. Browsers never send the fragment to a server or in a `Referer` header.

A parsed invite stays in memory only, until the user has opted in and the pairing has ended. The app MUST NOT write it to IndexedDB, `localStorage`, `sessionStorage` or a URL. If the user leaves the page before that, the invite is gone and the user opens the link again. An invite pasted into the paste field of the installed iOS app (P2, P6) follows the same rules.

Derived values (both A and B):

- `mailboxId = KDF(inviteSecret, "", "mailbox id", "", 32)`, sent to the server as base64url (43 characters).
- `expiresAt = createdAt + 86,400,000` (24 hours), chosen by A.

### Pairing over the mailbox

The mailbox has three write-once slots per `mailboxId`: `offer`, `answer` and `confirm`. The server enforces these rules and never parses a blob:

| Request | Accepted only if | Effect |
|---|---|---|
| Write `offer`, with `vA = SHA-256(capA)` | the slot is empty | stores the blob and `vA` |
| Write `answer`, with `vB = SHA-256(capB)` | an offer exists and the slot is empty | stores the blob and `vB` |
| Write `confirm`, with `capA` | an answer exists, the slot is empty and `SHA-256(capA) = vA` | stores the blob |
| Delete, with `capA` or `capB` | `SHA-256(cap)` equals `vA` or `vB` | deletes the whole mailbox |
| Read | always | returns the blobs present, never `vA` or `vB` |

The server deletes a mailbox on request or 24 hours after the first write. SHA-256 suffices for the verifiers: each capability is 32 random bytes, so finding it from its hash is a preimage search. A client keeps each blob it writes until the write is acknowledged and retries with the same bytes. If the server refuses a write because the slot is filled, the client reads the slot: if it holds the client's own blob byte for byte, an earlier attempt succeeded and its acknowledgement was lost.

Each blob is a `seal` output ([Conventions](#conventions)) with `header = u8(0x01) ‖ u8(kind)` and `extraAad = mailboxId`:

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | version `0x01` |
| 1 | 1 | kind: `0x41` offer, `0x42` answer, `0x43` confirm |
| 2 | 32 | `salt` |
| 34 | n + 16 | `AEAD(k, 00 × 12, body, blob[0..34) ‖ mailboxId)` |

| Kind | Key `k` |
|---|---|
| offer | `KDF(inviteSecret, salt, "offer key", mailboxId, 32)` |
| answer | `KDF(inviteSecret, salt, "answer key", mailboxId, 32)` |
| confirm | `KDF(ss, salt, "confirm key", mailboxId ‖ TP, 32)` |

Only the offer and the outer layer of the answer use keys from the invite secret. The invitee's bundle, its signature and the confirmation use keys from the KEM secret `ss`, which a holder of the link cannot compute.

**Step 1, A (offer).** A draws `inviteKemSeed = random(120)`, `n_A = random(32)` and `capA = random(32)`, runs `(ek_inv, dk_inv) = CompKEM.KeyGen(inviteKemSeed)` and computes the SAS commitment `c_A = H(PREFIX ‖ "sas commit" ‖ n_A)`. A stores `inviteSecret`, `inviteKemSeed`, `n_A`, `capA` and `expiresAt`, and writes the offer with `SHA-256(capA)`. A shows the QR code or link only after the server has accepted the offer.

| Offset | Size | Offer body field |
|---|---|---|
| 0 | 2,651 | `bundle_A` |
| 2,651 | 1,624 | `ek_inv` |
| 4,275 | 8 | `expiresAt` (`u64`) |
| 4,283 | 64 | `c_A` |
| 4,347 | 4,741 | `sig_A = CompSig.Sign(sk_A, mailboxId ‖ body[0..4347), PREFIX ‖ "offer")` |
| | 9,088 | total; blob 9,138 |

**Step 2, B (answer).** B reads the offer and MUST, in this order, fail on: AEAD failure; a body length other than 9,088; an invalid `bundle_A` ([Identity bundle and fingerprint](#identity-bundle-and-fingerprint)); `FP(bundle_A) ≠ fp_A` from the link; `fp_A = fp_B` (own invite); `now > expiresAt + 300,000` or `expiresAt > now + 86,400,000 + 300,000`; `sig_A` invalid. Then B draws `capB = random(32)` and computes:

- `(ct_B, ss) = CompKEM.Encaps(ek_inv)`
- `TP = H(PREFIX ‖ "pair transcript" ‖ mailboxId ‖ bundle_A ‖ ek_inv ‖ u64(expiresAt) ‖ c_A ‖ bundle_B ‖ ct_B)`
- `sig_B = CompSig.Sign(sk_B, TP, PREFIX ‖ "answer")`
- `kBody = KDF(ss, inviteSecret, "answer body", mailboxId ‖ H(ct_B), 32)`
- `pairSecret = KDF(ss, inviteSecret, "pair secret", TP, 32)`
- `confirmKey = KDF(ss, inviteSecret, "pair confirm", TP, 64)`

The answer body has two layers. The outer layer, under the `answer` key from the invite secret, carries `ct_B`. The inner layer, under `kBody` from `ss`, carries the bundle and the signature. `kBody` encrypts exactly one message, so it uses the all-zero nonce ([Conventions](#conventions), nonce rule).

| Offset | Size | Answer body field |
|---|---|---|
| 0 | 1,624 | `ct_B` |
| 1,624 | 7,408 | `AEAD(kBody, 00 × 12, bundle_B ‖ sig_B, "")`: 2,651 + 4,741 bytes and the 16-byte tag; the AAD is empty |
| | 9,032 | total; blob 9,082 |

B writes the answer with `SHA-256(capB)`. If the slot holds another blob, B shows "invite already used" and deletes its state. Otherwise B stores a *pending* pairing with `fp_A`, `ss`, `TP`, `c_A`, `pairSecret`, `confirmKey` and `capB`. A pending pairing gets no presence and no sessions. If B already has a contact with `fp_A`, that contact stays unchanged until step 4 succeeds.

**Step 3, A (confirm).** A reads the answer and MUST, in this order, fail on: AEAD failure of the outer layer; a body length other than 9,032; an exception from `ss = CompKEM.Decaps(dk_inv, ct_B)`; AEAD failure of the inner layer under `kBody`; an invalid `bundle_B`; `fp_B = fp_A`; `sig_B` invalid over the `TP` that A computes. Then A derives `pairSecret` and `confirmKey` as B did and writes the confirmation with `capA`:

| Offset | Size | Confirm body field |
|---|---|---|
| 0 | 32 | `n_A` |
| 32 | 64 | `MAC(confirmKey, TP ‖ n_A)` |
| | 96 | total; blob 146 |

A stores contact B (state *confirmed*, *unverified*) only after the server has accepted the confirmation. If the write fails, A retries it until `expiresAt`. If the server refuses it for another reason than A's own blob in the slot, or the mailbox is gone, A stores no contact and shows "pairing failed". Any failure in step 3 has the same result, and A also deletes the mailbox with `capA`. In every case A then deletes `inviteSecret`, `inviteKemSeed`, `capA` and `ss`; it keeps `n_A` and `TP` only until the SAS has been shown. If an existing contact has `fp_B`, A replaces its pair secret only after the user agrees.

**Step 4, B (finish).** B reads the confirmation, derives its key from the stored `ss` and `TP`, and MUST, in this order, fail on: AEAD failure; a body length other than 96; a failed MAC check; `H(PREFIX ‖ "sas commit" ‖ n_A) ≠ c_A`. Success: the pairing becomes contact A, state *confirmed*, *unverified*; an existing contact with `fp_A` is replaced only after the user agrees. Failure: B discards the pending pairing, leaves an existing contact A unchanged and shows "pairing failed". In both cases B then deletes the mailbox with `capB` and deletes `ss` and `capB`. If no confirmation arrives before the mailbox is gone, B discards the pending pairing and shows "pairing failed".

**SAS.** Both sides compute `sas = be64(MAC(n_A, PREFIX ‖ "sas" ‖ TP)[0..8)) mod 1,000,000`, shown as six digits with leading zeros, grouped `123 456`. Example, derived by hand from the definition: if the first 8 bytes of the MAC are `FF FF FF FF FF FF FF FF`, `be64` gives 18,446,744,073,709,551,615 and the code is `551 615`. If the users compare the codes and confirm equality, both mark the contact *verified*.

The SAS is the only defence against someone who replaces the link in transit. Such an attacker E runs one pairing with A, as the answerer, and one with B, as the inviter of a link of its own. Two facts keep both codes out of E's control. E must write its answer to A before A reveals `n_A`, and `c_A` hides `n_A`. As the inviter, E must commit to its own `n_E` in its offer before B's answer, with B's fresh `ct_B`, fixes the transcript. The two codes are therefore equal with a probability of about 10^-6. Each slot is write-once, so E cannot try again without a new invite, which the people would notice. Without the commitment, an inviter could pick `n_A` after the answer and try about 10^6 values in under a second until the codes match.

**What a holder of the link can do.** It can read the offer and, if it writes first, answer it; even a garbage answer uses up the invite (A then shows "pairing failed", B "invite already used"). It cannot read an answer or a confirmation, cannot write the confirmation and cannot delete the mailbox.

Expiry: A deletes the invite state at `expiresAt`. The server deletes the mailbox on request or 24 hours after the first write.

### Pair keys and presence tokens

`pairCtx = min(fp_A, fp_B) ‖ max(fp_A, fp_B)`, compared byte by byte, 64 bytes. Both sides compute the same value whatever their role.

| Key | Derivation |
|---|---|
| Presence token of day d | `token(d) = KDF(pairSecret, "", "presence", pairCtx ‖ u32(d), 16)` |
| Signalling key of one blob | `KDF(pairSecret, salt, dir, pairCtx, 32)`, inside `seal`, where `dir` is `"signal low-high"` if the sender's fingerprint is `min(fp_A, fp_B)`, else `"signal high-low"`. The sender uses its own direction; the receiver decrypts with the peer's direction |
| Session PSK | `psk = KDF(pairSecret, "", "session psk", pairCtx, 64)` |
| Padding token of slot j and day d | `pad_j(d) = KDF(installSecret, "", "presence padding", u32(d) ‖ u16(j), 16)` |
| Connection ID of day d | `connId(d) = KDF(installSecret, "", "connection id", u32(d), 16)` |

**Subscription.** Let d be the current UTC day, t the time of day in UTC, and n the number of contacts that should see the player online.

- If n = 0, or if the player chose "appear offline", the client subscribes to no token.
- Otherwise the client uses `T = 8 × ceil(n / 8)` slots: one per contact and `k = T − n` padding slots `j = 0, …, k − 1`; k is 0 when n is a multiple of 8. A padding slot acts as a virtual contact whose token of day d is `pad_j(d)`.
- For every slot the client subscribes to the slot's token of day d. If t ≥ 23:50:00.000, it also subscribes to the slot's token of day d + 1; if t < 00:10:00.000, also to that of day d − 1. Example: at 23:49:59.999 only day d; at 23:50:00.000 days d and d + 1; at 00:09:59.999 days d and d − 1; at 00:10:00.000 only day d.
- Nothing changes at 00:00:00.000: days d and d + 1 of the old day are days d − 1 and d of the new day. Real and padding tokens appear and disappear at the same instants, so the changes do not show which tokens are real.
- Examples: n = 8 gives T = 8 and k = 0, so 8 tokens, 16 within the midnight window. n = 100 gives T = 104 and k = 4, so 104 tokens, 208 within the window; that needs the limit of 400 tokens per connection ([Consequences](#consequences)).
- The client sorts the set bytewise and replaces its subscription when the set changes.

**Incoming blobs.** The client maps a token to a contact through a table of `token(d - 1)`, `token(d)` and `token(d + 1)` of every contact. The blob's decryption, not the token, decides whether the blob is accepted.

### Presence confirmation

**Decision D13.** The server tells a client when another connection holds one of its tokens. That is no proof of the contact. The other connection can be a stale socket of the same installation, another tab, or a stranger who knows or picks the token. A client therefore shows a contact C as online only after a presence probe:

1. When the server reports another connection on C's token, the client draws `probe = random(16)` and sends a ping, signalling type `0x09`, with `probe` in the `sessionId` field.
2. A client that accepts a ping from C ([Signalling blobs](#signalling-blobs)) answers with a pong, type `0x0A`, that carries the same 16 bytes.
3. The pinging client accepts a pong only if its 16 bytes equal a probe that the client sent to C at most 30 s ago and that no earlier pong answered. Then it shows C online.
4. C counts as offline again when the server reports no other connection on C's token, or when a new probe gets no valid pong within 30 s. A client sends a new probe before each challenge.

The direction keys separate the parties. The client's own other connection encrypts with the client's direction key, so its blobs fail to decrypt under the peer's direction key. It can neither answer a ping nor count as the contact. A stranger has no key at all. A pong that the server replays carries an old probe and is dropped.

**One connection per installation.** An installation MUST hold at most one signalling connection. The tab that holds an exclusive Web Lock (`navigator.locks.request("marble-lantern-online", …)`) opens the WebSocket. Other tabs of the installation do not connect; they may show the state that the lock holder sends over a BroadcastChannel. At connect the client sends `connId(d)`, and the server SHOULD close an older connection with the same ID (P3). The server learns nothing new from the ID, because the token set of a connection already links its reconnects within a day. A connection opened before midnight carries the previous day's ID and is not replaced; it ends when the server's keep-alive fails.

**TURN.** Co-presence on a token is no gate for TURN credentials. The plan's condition "only when both peers are present on the token" (P3) MAY stay as a filter against accidental requests. What one client can cost on TURN is bounded by the per-IP rate limit and the 1-hour credential lifetime alone (residual risk 11).

**Origin:** review of 2026-12-06 ([Decision log](#decision-log)).
**Rationale:** only a holder of the pair secret can produce a pong that decrypts under the peer's direction key, so a pong proves that the contact itself holds the token now. One connection per installation removes the case of two tabs that both answer a challenge and both start counters at 0.
**Limits:** a pong proves the pair secret, not a device or an IP address: a copy of the pair secret on another device also answers. The probe adds two relayed blobs per contact and side each time a contact appears.

### Signalling blobs

SDP offers and answers, ICE candidates, presence probes and session control travel as relayed blobs on the pair's token. The server limits a blob to 16,384 bytes. A blob is a `seal` output with `root = pairSecret`, `label = dir`, `ctx = pairCtx`, `header = u8(0x01) ‖ u8(0x51)` and an empty `extraAad`:

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | version `0x01` |
| 1 | 1 | kind `0x51` |
| 2 | 32 | `salt` |
| 34 | n + 16 | `AEAD(signalling key, 00 × 12, body, blob[0..34))` |

| Offset | Size | Body field |
|---|---|---|
| 0 | 1 | type, see the next table |
| 1 | 16 | `sessionId`, chosen with `random(16)` by the initiator; for types `0x09` and `0x0A` the probe |
| 17 | 8 | `sentAt` (`u64`) |
| 25 | 4 | `seq` (`u32`), per sender and session, starting at 0; 0 for types `0x09` and `0x0A` |
| 29 | ≤ 16,305 | payload, UTF-8: SDP text or the candidate as JSON; empty for types `0x04`, `0x05`, `0x08`, `0x09` and `0x0A` |

| Type | Meaning | Sender | Accepted only if, in addition to the general rules |
|---|---|---|---|
| `0x01` | SDP offer | I | The `sessionId` belongs to no live session and is not in the seen-set. R's player accepted a challenge with this `sessionId` at most 60 s ago, or a game with this contact is running and has lost its connection. Fewer than 50 offers of this contact were accepted on this UTC day |
| `0x02` | SDP answer | R | This side sent the `0x01` of this session and has no answer yet |
| `0x03` | ICE candidate | I or R | The session is live |
| `0x04` | end of candidates | I or R | The session is live |
| `0x05` | hang up | I or R | The session is live |
| `0x06` | ICE restart offer | I | The session is live, this side is R in it, and no restart is pending |
| `0x07` | ICE restart answer | R | The session is live and this side sent a `0x06` that has no answer yet |
| `0x08` | ICE restart request | R | The session is live and this side is I in it |
| `0x09` | presence ping | either | no further condition |
| `0x0A` | presence pong | either | The rules of [Presence confirmation](#presence-confirmation), step 3 |
| `0x10` to `0x1F` | app messages before the DataChannel, among them the challenge and its acceptance | defined by P5 | defined by P5 |

A session is live for a side from the `0x01` that it sends or accepts until a hang-up, a close, a failure or 30 s without an answer to its `0x01`. Any other type value is dropped.

The receiver MUST drop a blob, without any reply, in each of these cases:

- Decryption with the key for the peer's direction fails.
- `|now - sentAt| > 300,000`.
- `seq` is not greater than the last accepted `seq` of this sender and session (all types except `0x09` and `0x0A`).
- The condition of its type in the table above fails.

A dropped blob never changes state.

**Seen-set.** Every accepted `0x01` enters the seen-set with the time of acceptance. The seen-set lives in IndexedDB, so all tabs share it and a page reload keeps it. The client writes the entry before it acts on the offer and removes entries older than 15 minutes. An offer that the server captured therefore stays dropped after a reload: 15 minutes cover the 300 s of skew in both directions.

**Roles and glare.** The initiator is the side that starts a game, by a challenge (P5) or by a reconnect. If a side has its own `0x01` pending and receives a `0x01` from the same contact, the side with the smaller fingerprint stays initiator; the other side drops its own attempt and answers. An unanswered `0x01` ends after 30 s.

**ICE restart.** Only I sends restart offers. I sends a `0x06` when the first path attempt fails or times out (the plan's TURN fallback after about 8 s), or when it receives a `0x08`. When R notices that the path has failed, R sends a `0x08`; it never starts a restart itself. R answers a `0x06` with a `0x07`. An unanswered `0x06` ends the session after 30 s. A restart keeps the peer connection, the DTLS association, the DataChannel and, once it has run, the handshake and its keys. Restarts do not count toward the daily limit of offers.

**DTLS fingerprints.** Each side takes the fingerprints from the SDP text as carried in the blob: `dtls_I` from the `0x01` offer, `dtls_R` from the `0x02` answer. Both sides therefore read identical text, and these two sets stay fixed for the whole session. Encoding: `u8(n) ‖ entry_1 ‖ … ‖ entry_n`, entries sorted bytewise ascending, duplicates removed, `entry = u8(len(alg)) ‖ alg ‖ u8(len(digest)) ‖ digest`. `alg` is the hash name in lower case; `digest` is the decoded hex. Every `a=fingerprint:` line counts, at session level and media level (syntax of RFC 8122). The side MUST fail if n = 0 or if any `alg` is not `sha-256` (32 bytes), `sha-384` (48) or `sha-512` (64). Every `0x06` MUST carry the set `dtls_I` and every `0x07` the set `dtls_R`; a different set ends the session.

### Session handshake

The DataChannel is reliable and ordered (browser defaults: no `maxRetransmits`, no `maxPacketLifeTime`). Each DataChannel message is one protocol message of at most 16,384 bytes.

**Context.** Both sides know the session ID, both fingerprints and both DTLS fingerprint sets from signalling, and the PSK from the pair:

`T0 = PREFIX ‖ "handshake" ‖ u8(version) ‖ u8(suite) ‖ u8(pskMode) ‖ sessionId ‖ fp_I ‖ fp_R ‖ dtls_I ‖ dtls_R`, with version `0x01` and suite `0x01`

`pskMode` is `0x01` (pair PSK). `0x02` is reserved for the three-player mode, which a later ADR defines; v1 MUST reject it.

**HELLO_I** (I to R, 1,675 bytes). I runs `(ek_I, dk_I) = CompKEM.KeyGen(random(120))`.

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | version `0x01` |
| 1 | 1 | type `0x01` |
| 2 | 1 | suite `0x01` |
| 3 | 16 | `sessionId` |
| 19 | 32 | `nonce_I = random(32)` |
| 51 | 1,624 | `ek_I` |

R MUST fail on: wrong length, version, type or suite; `sessionId` different from the signalled one; a second HELLO_I; an `Encaps` error.

**HELLO_R** (R to I, 6,464 bytes). R runs `(ct_R, ss) = CompKEM.Encaps(ek_I)`.

| Offset | Size | Field |
|---|---|---|
| 0 | 3 | version `0x01`, type `0x02`, suite `0x01` |
| 3 | 32 | `nonce_R = random(32)` |
| 35 | 1,624 | `ct_R` |
| 1,659 | 4,741 | `sig_R` |
| 6,400 | 64 | `fin_R` |

**FINISH_I** (I to R, 4,808 bytes).

| Offset | Size | Field |
|---|---|---|
| 0 | 3 | version `0x01`, type `0x03`, suite `0x01` |
| 3 | 4,741 | `sig_I` |
| 4,744 | 64 | `fin_I` |

**Key schedule.** `KS(label, th, L) = KDF(ss, psk, label, th, L)`.

| Step | Value |
|---|---|
| 1 | `TH1 = H(T0 ‖ HELLO_I ‖ HELLO_R[0..1659))` |
| 2 | `sig_R = CompSig.Sign(sk_R, TH1, PREFIX ‖ "hs-responder")` |
| 3 | `TH2 = H(T0 ‖ HELLO_I ‖ HELLO_R[0..6400))` |
| 4 | `fin_R = MAC(KS("fin responder", TH1, 64), TH2)` |
| 5 | `TH3 = H(T0 ‖ HELLO_I ‖ HELLO_R)` |
| 6 | `sig_I = CompSig.Sign(sk_I, TH3, PREFIX ‖ "hs-initiator")` |
| 7 | `TH4 = H(T0 ‖ HELLO_I ‖ HELLO_R ‖ FINISH_I[0..4744))` |
| 8 | `fin_I = MAC(KS("fin initiator", TH1, 64), TH4)` |
| 9 | `TH5 = H(T0 ‖ HELLO_I ‖ HELLO_R ‖ FINISH_I)` |
| 10 | `key_IR = KS("data i2r", TH5, 32)`, `key_RI = KS("data r2i", TH5, 32)` |

**Checks.** On HELLO_R, I MUST check length, version, type and suite, run `Decaps`, and verify both `fin_R` and `sig_R` (with the pinned public key of `fp_R`), and only then decide. On FINISH_I, R MUST check the header and length and verify both `sig_I` (pinned key of `fp_I`) and `fin_I`. Each side derives `key_IR` and `key_RI` once it knows `TH5`: I after building FINISH_I, R after verifying it. Then it deletes `ss`, the finished keys and its ephemeral KEM secrets (`dk_I` on I's side, the encapsulation randomness on R's side). I may send records directly after FINISH_I. R sends records only after FINISH_I has verified. The whole handshake MUST finish within 15 s after the DataChannel opens. R accepts at most one new handshake per contact every 2 s, and runs a handshake only in a session whose `0x01` it accepted ([Signalling blobs](#signalling-blobs)). So R signs only after its player accepted a challenge or to reconnect a running game.

**Reply deadline.** R MUST NOT send HELLO_R earlier than 300 ms after HELLO_I arrived, and I MUST NOT send FINISH_I earlier than 300 ms after HELLO_R arrived. A remote observer then sees the deadline instead of the signing time, as long as signing finishes before it. P1 measures signing on phones. If the largest of at least 1,000 signing times on the slowest measured phone exceeds 150 ms, P1 raises both deadlines to twice that value and records it here.

### Records, limits and close

After the handshake every DataChannel message is a record:

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | version `0x01` |
| 1 | 1 | type `0x17` (sealed) |
| 2 | n + 16 | `AEAD(key_dir, nonce(dir, seq), inner, record[0..2))` |

- `inner = u8(innerType) ‖ body`. `innerType` `0x01`: app message (format defined by P5). `0x02`: close; the body is one reason byte: `0x00` normal, `0x01` record limit, `0x02` lifetime, `0x03` player left.
- `nonce(dir, seq) = u8(dir) ‖ 00 00 00 ‖ u64(seq)`, with `dir` `0x01` for I to R and `0x02` for R to I. This is the deterministic construction of NIST SP 800-38D, section 8.2.1: a 32-bit fixed field and a 64-bit counter. The direction byte keeps the two directions apart even if a bug made both keys equal.
- `seq` is implicit: it is not sent. It starts at 0 in each direction and increases by 1 per record. Because the channel is reliable and ordered, the receiver expects exactly the next `seq`. A replayed, dropped or reordered record fails to decrypt.
- A record is at most 16,384 bytes, so `body` is at most 16,365 bytes.
- **Limit.** `seq` runs from 0 to 2^24 − 1 in each direction, so a session carries at most 2^24 records per direction. The record with `seq` 2^24 − 1 MUST be a close record with reason `0x01`. A receiver MUST fail on any record after it. RFC 8446, section 5.5, allows 2^24.5 records of 2^14 bytes per AES-GCM key at a margin of about 2^-57; this limit stays below that. A game sends a few hundred records.
- **Lifetime.** A session lasts at most 24 hours; then the side that notices first sends close with reason `0x02`.
- **No rekeying inside a session.** A limit or a lifetime end leads to a new session.
- **Close.** After sending close, a side sends nothing more and closes the peer connection after at most 1 s. After receiving close, a side deletes its keys and closes. A transport close without a close record means "connection lost", never "player left"; the game layer MUST NOT treat it as resignation.
- **Reconnect.** Every reconnect is a new signalling session with a new `sessionId`, a new peer connection and a new handshake. No key, nonce or counter of an old session is reused. The game state comes back through the `sync` message of P5. An ICE restart is no reconnect: it keeps the peer connection and the session ([Signalling blobs](#signalling-blobs)).

### Errors

A session failure is any of these: a parse error; a wrong length, version, type or suite; a failed signature, MAC, AEAD or KEM operation; an exception from a primitive; a timeout; a message in the wrong state. Every session failure has the same effect:

1. Delete the session keys and handshake secrets.
2. Close the DataChannel and the peer connection.
3. Send no error message, alert or reason to the peer.
4. Show the player one generic message ("connection failed") and offer a retry; the retry is a new session.

There is no fallback: no retry with another version or suite, no unencrypted mode, no plain DTLS. Version and suite are in every handshake message and in `T0`. v1 has exactly one suite, so nothing can be negotiated down. A later version MUST first add an authenticated statement of the versions that both sides support, before it may allow any fallback.

In pairing and signalling, a failure drops the blob or ends the pairing with one message per case ("invalid or expired invite", "invite already used", "pairing failed"). AEAD failure, unknown mailbox and expiry of the offer give the same message, "invalid or expired invite". Every failure after B has written its answer, on either side, gives "pairing failed"; no message claims that someone else answered, because neither side can know it.

### Sizes at a glance

| Item | Bytes |
|---|---|
| Bundle | 2,651 |
| Invite payload (characters of `join/#i=v1.` and payload) | 64 (97) |
| Offer / answer / confirm blob | 9,138 / 9,082 / 146; total 18,366 |
| Signalling blob | 79 + payload, at most 16,384; a presence ping or pong is 79 |
| HELLO_I / HELLO_R / FINISH_I | 1,675 / 6,464 / 4,808; total 12,947 |
| Record overhead | 19 (2 header, 1 inner type, 16 tag) |
| Stored identity | 89 (private key) + 2,651 (bundle) |

### Origin, rationale and limits of this specification

**Origin:** the owner's requirements and the plan; the design and its choices: this ADR, 2026-12-06; the changes from the two reviews of the same day: [Decision log](#decision-log). The constants (300 s skew, 15 min, 15 s, 30 s, 60 s, 2 s, 50 offers per contact and day, 300 ms reply deadline, 10 min, 2^24 records, 24 h) are choices of this ADR, not measurements.
**Rationale:** each field and check closes a threat of [Threats and how the design answers them](#threats-and-how-the-design-answers-them); the reasons for the suite are in [Why this suite](#why-this-suite). The rejected review findings and their reasons are in [Reviewed and rejected](#reviewed-and-rejected).
**Limits:** protocol version 1 with two players. The three-player mode (`pskMode 0x02`) and the app messages (`innerType 0x01`, signal types `0x10` to `0x1F`) need their own specification. A change to any byte layout or label needs a new version byte.

## Test plan

Every expected value comes from a source outside the code under test (skill `testing`). There are three layers.

### Layer A: official vectors for the primitives

| Primitive | Source | What it covers |
|---|---|---|
| ML-KEM-1024 | NIST ACVP-Server, `gen-val/json-files/ML-KEM-keyGen-FIPS203` and `ML-KEM-encapDecap-FIPS203` (files `prompt.json`, `expectedResults.json`; parameter set ML-KEM-1024); Wycheproof `testvectors_v1/mlkem_1024_test.json`, `mlkem_1024_encaps_test.json`, `mlkem_1024_keygen_seed_test.json`, `mlkem_1024_semi_expanded_decaps_test.json` | keygen from seed, encapsulation with fixed randomness, decapsulation including implicit rejection, invalid encapsulation keys |
| ML-DSA-87 | ACVP-Server `ML-DSA-keyGen-FIPS204`, `ML-DSA-sigGen-FIPS204`, `ML-DSA-sigVer-FIPS204`; Wycheproof `mldsa_87_sign_seed_test.json`, `mldsa_87_sign_noseed_test.json`, `mldsa_87_verify_test.json` | keygen from seed, deterministic signing with context, verification including malformed signatures |
| X448 | RFC 7748, section 5.2 (function vectors, 1 and 1,000 iterations) and section 6.2 (Diffie-Hellman); Wycheproof `x448_test.json` | low-order points, non-canonical inputs |
| Ed448 | RFC 8032, section 7.4, including the vector with context `foo`; Wycheproof `ed448_test.json` | malleability, wrong lengths |
| SHA-512, SHA-512/256 | ACVP-Server `SHA2-512-1.0`, `SHA2-512-256-1.0` | |
| SHA3-256, SHAKE256 | ACVP-Server `SHA3-256-2.0`, `SHAKE-256-FIPS202` | both are used inside the composites |
| HMAC-SHA-512 | RFC 4231; ACVP-Server `HMAC-SHA2-512-2.0`; Wycheproof `hmac_sha512_test.json` | |
| HKDF-SHA-512 | Wycheproof `hkdf_sha512_test.json`. RFC 5869 has SHA-256 and SHA-1 cases only. ACVP-Server `KDA-HKDF-Sp800-56Cr2` uses the SP 800-56C framing and needs a mapping | |
| AES-256-GCM | ACVP-Server `ACVP-AES-GCM-1.0`; NIST CAVP `gcmtestvectors.zip`; Wycheproof `aes_gcm_test.json` | 96-bit nonces, 128-bit tags, tag failures |

Source repositories: `github.com/usnistgov/ACVP-Server` and `github.com/C2SP/wycheproof`. This ADR checked on 2026-12-06 that the named directories and files exist. A script extracts only the needed parameter sets into small fixture files; each fixture records the source URL, the commit and the SHA-256 of the original file. P1 checks the licence of each source before committing extracts.

### Layer B: vectors for the composites

- RFC 10073: `src/testvectors.json` in `github.com/lamps-wg/draft-composite-sigs`, entry `id-MLDSA87-Ed448-SHAKE256` (fields `pk`, `sk`, `s`, `sWithContext`, and the shared `m` and `ctx`). Signing is hedged, so the vector checks key derivation and verification. Deterministic composite signing is covered by layer C.
- Composite ML-KEM draft-24: `src/testvectors.json` in `github.com/lamps-wg/draft-composite-kem`, entry `id-MLKEM1024-X448-SHA3-256` (fields `ek`, `dk`, `c`, `k`).

Both vectors verified with noble on 2026-12-06 ([Signatures](#signatures-composite-ml-dsa-87--ed448), [Key agreement](#key-agreement-composite-ml-kem-1024--x448-inside-an-hkdf-key-schedule)).

Composite encapsulation has no outside vector: the draft's vector covers key generation (`ek` from `dk`) and decapsulation (`k` from `c`) only, and the draft defines no derandomized `Encaps`. Its parts have vectors: ML-KEM-1024 encapsulation with a fixed `m` (ACVP `ML-KEM-encapDecap-FIPS203`) and X448 (RFC 7748). The assembly of `EncapsDerand` is checked by layer C alone.

### Layer C: protocol vectors from an independent implementation

Labels, encodings, transcripts and the key schedule exist only in this ADR, so no outside vector exists. A generator script, written from this ADR without reading the TypeScript code, produces them:

- `scripts/online/gen-protocol-vectors.py`, a Python script with a PEP 723 header, a lock file and `exclude-newer` as `docs/supply-chain.md` requires.
- SHA-512, SHA3-256, SHAKE256 and HMAC-SHA-512 from the Python standard library (`hashlib`, `hmac`). The standard library has no HKDF. The generator therefore implements HKDF-SHA-512 by hand after RFC 5869 on top of `hmac`, and first checks it against the Wycheproof `hkdf_sha512` vectors of layer A. AES-256-GCM, X448 and Ed448 come from `pyca/cryptography`; ML-KEM-1024 and ML-DSA-87 from the OpenSSL 3.5 or later command line (`openssl genpkey -pkeyopt hexseed:…`, `openssl pkeyutl -encap -pkeyopt hexikme:…`, `openssl pkeyutl -sign -rawin -pkeyopt hexcontext-string:… -pkeyopt deterministic:1`). This ADR confirmed with OpenSSL 3.5.9 that these produce bytes identical to noble.
- Output: the planned file `web/src/online/crypto/vectors/protocol-v1.json`.
  - Fixed inputs: every value of the table in [Randomness](#randomness), by name and by the call that uses it (for example `answer.m`, `answer.e`, `answer.rnd`, `offer.salt`, `helloR.rnd`), plus times and SDP fingerprint lines. Every signature uses `rnd` = 32 zero bytes, the deterministic mode of FIPS 204 that the OpenSSL option `deterministic:1` produces; production stays hedged.
  - Pairing outputs: bundle, fingerprint, invite string, mailbox ID, `c_A`, the three mailbox blobs, `kBody`, `TP`, pair secret, confirm key and SAS. A second pairing case uses an `n_A` that the generator picks so that the first 8 MAC bytes of the SAS decode to at least 2^53; Python's integers compute its expected SAS without loss.
  - Presence outputs: the tokens of one pair at 23:49:59.999, 23:50:00.000, 23:59:59.999, 00:00:00.000, 00:09:59.999 and 00:10:00.000 UTC; the complete sorted subscription sets for n = 8 (k = 0) and n = 100 (k = 4) at the same six times, with pair secrets that the generator draws from its fixed inputs; the connection IDs of two days.
  - Session outputs: one signalling blob of each type `0x01` to `0x0A`, `T0`, the three handshake messages, `TH1` to `TH5`, both finished MACs, both data keys, and the first three records in each direction.

Node.js's WebCrypto and pyca both use OpenSSL for AES-GCM, so layer C does not test AES-GCM independently; layer A does. The generator's HKDF is written by hand, so the HKDF construction is independent; its HMAC-SHA-512 core may come from OpenSSL on both sides. Layer C tests the composition: labels, field order, lengths, the transcript and composite encapsulation.

### Negative tests

Each case MUST fail closed as [Errors](#errors) defines, and each must be seen red against a mutation of the check it covers (skill `testing`).

- **Invite parser:** missing `v1.`; `v2.`; 63 and 65 decoded bytes; a character outside base64url; padding `=`; a non-canonical last character; empty payload; whitespace.
- **Invite page:** with the service worker of the current offline build installed, a navigation to `join/#i=v1.…` goes to the network, not to the cached shell; after the page's first script, neither `location.href` nor the session history entry holds the fragment (Playwright, P2); a spy on IndexedDB, `localStorage` and `sessionStorage` sees no write that holds the invite.
- **Composite signature:** valid ML-DSA part with an invalid Ed448 part, and the reverse; parts swapped; truncated by 1 byte; wrong application context (an offer signature checked as an answer); a plain ML-DSA-87 signature of `M` without the composite prefix.
- **Composite KEM:** each low-order X448 point of Wycheproof in `ek_I` and in `ct_R`; an ML-KEM key with a coefficient of at least q = 3,329; a modified `ct_R` (implicit rejection gives a different `ss`, so `fin_R` fails).
- **Pairing:** a flipped AEAD tag in each blob kind and in the inner layer of the answer; a bundle whose fingerprint differs from the link; an invalid `sig_A` or `sig_B`; an offer for another mailbox (AAD); `expiresAt` at exactly now − 300,000 ms (accepted) and 1 ms past it (rejected); own fingerprint; an answer with a valid outer layer and a garbage inner layer (A shows "pairing failed" and stores no contact); a wrong confirmation MAC; an `n_A` that does not match `c_A`, with a correct MAC (B shows "pairing failed"; an existing contact A stays unchanged); a confirmation under a key from another `ss`; a refused confirmation write (A stores no contact); an answer write to a taken slot (B shows "invite already used").
- **Mailbox server (P3):** a confirmation write without `capA` or with a wrong one is refused; an answer before an offer is refused; a delete with a wrong capability is refused; a read never returns `vA` or `vB`.
- **Signalling:** an own blob reflected back; `sentAt` at ±300,000 ms (accepted) and ±300,001 ms (rejected); `seq` not increasing; a blob of another pair; a replayed `0x01` within 15 minutes, also after a simulated page reload; a `0x01` without an accepted challenge and without a running game; a `0x01` at 60,000 ms after the acceptance (accepted) and at 60,001 ms (rejected); the 50th `0x01` of a contact on one UTC day (accepted) and the 51st (rejected); a `0x06` from R; a `0x06` for an unknown session; a `0x06` whose `seq` is not above the last; a `0x07` without a pending `0x06`; a `0x08` from I; a `0x06` whose DTLS set differs from `dtls_I` (ends the session). Positive case: a `0x06` and `0x07` in a live session are accepted, and `T0` still holds `dtls_I` and `dtls_R` of the first exchange.
- **Presence:** the six times of the vector file; equal tokens on both sides of a pair (role independence); different tokens for other days and other pairs; the subscription sets for n = 8 and n = 100 are multiples of 8 and equal at 23:59:59.999 and 00:00:00.000; a ping from the own installation, encrypted under the own direction, gets no pong and shows no contact online; a pong with an unknown probe, a pong 30,001 ms after its ping and a second pong for one probe are dropped; a contact shows online only after a valid pong; while one tab holds the Web Lock, a second tab opens no WebSocket.
- **Handshake:** version 2; suite 2; every message 1 byte short and 1 byte long; wrong `sessionId`; a DTLS fingerprint set that differs from the SDP of the session; `sig_R` from another contact's key; a wrong `fin_R` or `fin_I`; a HELLO_R replayed from another session; FINISH_I before HELLO_R; a second HELLO_I; `pskMode` `0x02`; no FINISH_I within 15 s; with a fake clock, no HELLO_R 299 ms after HELLO_I and HELLO_R at 300 ms, and the same for FINISH_I after HELLO_R.
- **Records:** a record before the handshake ends; a record sent twice; a record skipped; two records swapped; a record reflected to its sender; a changed header byte; 16,385 bytes; a close record at `seq` 2^24 − 1 (accepted) and any record at `seq` 2^24 (rejected); a data record at `seq` 2^24 − 1 (rejected).
- **Randomness and MAC checks:** two `seal` calls with equal arguments give different salts and different ciphertexts, seen red against a mutation that makes the salt constant; two production `Encaps` calls to the same `ek` give different `ct`; two production `Sign` calls on the same message give different signatures; a spy shows that every MAC check calls `crypto.subtle.verify`. A static check fails if code under `web/src/` assigns to `crypto.getRandomValues` or `globalThis.crypto`, passes a random source to a noble constructor, or calls `sealDerand`, `EncapsDerand` or `SignDerand` outside `web/src/online/crypto/` and the tests; the same check runs on the production bundle.
- **Uniform failure:** after each failure above, a spy on the DataChannel shows that nothing more was sent.

### Origin, rationale and limits of the test plan

**Origin:** the owner's rule that expected values come from a source, never from the code under test (skill `testing`, global rule `testing.md`); the plan's list of NIST and RFC vectors; the tests for derandomized functions, `seal`, presence probes, restarts and the reply deadline: review of 2026-12-06 ([Decision log](#decision-log)).
**Rationale:** primitive vectors catch a wrong library or use; composite vectors catch a wrong combination; independent protocol vectors catch a wrong label, field order or length, which no outside source can know.
**Limits:** layer C is only as independent as its author's distance from the TypeScript code. A different agent run than the P1 implementer should write it. Composite encapsulation has no outside vector; layer C is its only byte-exact check.

## Browser and Worker support

| Need | Used for | Chrome, Edge | Firefox | Safari (macOS, iOS) | Node.js 24 (tests) | Cloudflare Worker |
|---|---|---|---|---|---|---|
| `crypto.subtle` (secure context) with SHA-512, HMAC, HKDF, AES-GCM; `getRandomValues` | transcripts, KDF, MACs, AEAD, all randomness | yes | yes | yes | yes | SHA-256 only, for the mailbox capability check |
| `BigInt` and ES2020 modules | noble curves, `be64` | yes | yes | yes | yes | — |
| IndexedDB | keys, contacts, seen-set | yes | yes | yes; eviction rules differ ([Key storage](#key-storage)) | fake in tests | — |
| Web Locks API, BroadcastChannel | one signalling connection per installation | yes | yes | yes | not needed; P4 tests with a double | — |
| `RTCPeerConnection`, DataChannel | session | yes | yes | yes | not available; P4 tests with a loopback double | — |
| WebCrypto ML-KEM, ML-DSA | not used in v1 | origin trial (Chrome 151 to 154); stable not confirmed | not confirmed | no | not checked | behind flag `webcrypto_modern_algorithms` |
| WebCrypto X448, Ed448 | not used | no evidence of support | no evidence | no evidence | yes | not checked |

The "yes" entries for long-standing APIs come from general knowledge of MDN's compatibility data and were not re-checked version by version for this ADR; the local "Can I use" data has no entry for the Web Locks API. The app already needs WebAssembly and a Web Worker, which are newer than these APIs. The fallback story is simple: noble is pure JavaScript, so every browser that runs the app runs the same code path. There is no second path to fail.

## Consequences

- **New dependencies:** three noble packages in `web/`, pinned exactly, under `docs/supply-chain.md`. The signalling Worker gets none of them.
- **CPU:** about 21 ms per handshake side and about 3 ms at app start (identity keys from seed) on a desktop. The phone figures are open; P1 measures them. ML-DSA signing has a long tail (69 ms maximum in 200 runs on a desktop).
- **Latency:** the two reply deadlines add at least 600 ms to every handshake.
- **Traffic:** 12,947 bytes per handshake, 18,366 bytes per pairing, 19 bytes overhead per record, and four relayed blobs of 79 bytes (two pings, two pongs) each time a contact appears.
- **Server work stays trivial:** the Worker relays opaque blobs of at most 16,384 bytes, enforces three write-once mailbox slots with one SHA-256 comparison per capability check, deletes a mailbox on request, and may close an older connection with the same connection ID. It never parses a payload.
- **Phases:** P1 implements [Specification](#specification) and [Test plan](#test-plan) layers A to C, including the derandomized functions and the static check on randomness; P1 also measures signing on phones and checks whether device backups include IndexedDB. P2 implements the `join/` page, the invite parser, the invite kept in memory, and the paste field for iOS. P3 implements the write-once slots with capability verifiers and deletion, the 24-hour TTL, token subscriptions and the connection ID; it does not count co-presence as protection of the TURN bill. During the midnight window each slot needs two tokens, so the plan's limit of 200 tokens per connection allows only 96 contacts; a limit of 400 allows 200 contacts. P4 implements the DTLS fingerprint extraction, the signalling types with the seen-set in IndexedDB, ICE restarts, presence probes, the Web Lock, the reply deadline and the record layer. P5 defines the app messages, among them the challenge and its acceptance before the SDP offer. P6 shows the SAS and asks the inviter to compare it after a pairing by link, shows the states *pending*, *confirmed* and *verified* and the message "pairing failed", names the backup risk, offers "reset online identity", and recommends the QR code or a messenger with end-to-end post-quantum key agreement for sharing an invite.
- **Other documents must follow:** the P3 spec `docs/plans/2026-12-06-signal-worker.spec.md` describes an append-only mailbox of up to 4 blobs without capabilities or deletion, 32-byte tokens, and TURN only when a peer is present on the token. ADR 0005 counts the co-presence condition among the limits on the TURN bill. Both need to match this ADR before P3 is built.
- **Origin move (D12)** before the online mode ships.

## Alternatives

| Alternative | Outcome and reason |
|---|---|
| WebRTC DTLS alone | Rejected: classical key exchange, exposed to HNDL |
| ML-KEM-768 + X25519 (X-Wing) and ML-DSA-65 + Ed25519 | Defensible and the mainstream choice; X25519 and Ed25519 are in WebCrypto in all engines. Rejected because the owner asked for category 5 and curves above 256 bits ([Security level](#security-level-what-more-than-256-bits-buys)) |
| P-521 (ECDH and ECDSA) as the classical half | Viable: about 256-bit security and a native WebCrypto key in every engine today. A composite needs both halves, so a non-extractable P-521 key would stop later use of an exfiltrated identity today, until a CRQC breaks P-521; a non-extractable ML-DSA key would do the same and also after a CRQC ([D7](#webcrypto-ml-kem-and-ml-dsa-not-in-v1)). Rejected for v1: the same-origin script could still *use* the key, and a copied profile still holds its bytes; one library family keeps one code path; Ed448 signing is deterministic and X448 needs no point validation beyond the low-order check. Revisit together with D7 |
| Own combiners (concatenate both secrets into HKDF, sign twice) | Equal security under the usual assumptions; rejected because the composites bring outside test vectors and a published analysis |
| noble's `hybrid.js` (`QSF`) for the composite KEM | Rejected: it expands a 32-byte seed with SHAKE256 instead of the draft's 120-byte private key, so it cannot pass the draft's vector ([Key agreement](#key-agreement-composite-ml-kem-1024--x448-inside-an-hkdf-key-schedule)) |
| ML-DSA-65 | Enough for authentication, 1,318 bytes shorter per signature, measured 26 % faster signing. Rejected for consistency with category 5; see open question 4 |
| SLH-DSA (hash-based) | The most conservative assumption. Rejected: about 49 KB per signature at category 5 exceeds the 16 KB relay limit |
| Static KEM key in the identity | Rejected ([D5](#no-long-term-kem-key-no-separate-id)) |
| Handshake over the relay before the SDP exchange | Would give forward secrecy to SDP and ICE (residual risk 2). Rejected for v1: three more relayed messages of up to 6.5 KB each, more Worker requests on the free plan, and the keys would still need binding to DTLS |
| Ratchet of the pair secret after each completed session | Would limit what a stolen pair secret reveals to the signalling blobs and tokens since the last session, and would heal after the next one. Rejected for v1 ([Reviewed and rejected](#reviewed-and-rejected)) |
| Noise or PQXDH-style protocols | Rejected: no audited JavaScript implementation with this suite; the chosen handshake follows the SIGMA and TLS 1.3 pattern instead |
| Non-extractable WebCrypto key that wraps the noble keys | Rejected: no protection against same-origin script or a copied profile |
| Passphrase with PBKDF2-SHA-512 or argon2id | Rejected for v1 ([Key storage](#key-storage)) |
| WebCrypto ML-KEM/ML-DSA where present | Rejected for v1 ([D7](#webcrypto-ml-kem-and-ml-dsa-not-in-v1)) |
| Subscribing to the tokens of d − 1, d and d + 1 all day | Rejected: it chains all days for an observer who sees only tokens |
| Padding tokens that change at 00:00 while real tokens follow the window | Rejected: the server would see exactly the padding tokens change at midnight, and so the number of contacts |
| Token co-presence as proof of a peer and as the TURN gate | Rejected: a stale socket, another tab or a stranger on the token looks the same to the server (D13) |
| Mailbox blobs encrypted only under the invite secret | Rejected: every holder of the link could read `bundle_B`, `sig_B` and the confirmation, and take the confirmation slot |
| Invite in the fragment of the app root (`<app>#i=v1.…`) | Rejected: the service worker of an older build serves its cached shell there, which neither parses nor removes the invite |
| An injectable random source for tests | Rejected (D14): a hook that ships in the bundle makes every secret predictable once something reaches it |
| SAS secret chosen at the confirmation, without a commitment | Rejected: the inviter could try about 10^6 values until its code matches |
| No SAS | Rejected: it is the only defence against a link changed in transit, and the only way A learns that someone else used a leaked invite |

## Open questions for the owner

- [ ] 1. **Own origin (D12).** Which origin serves the app with the online mode: a custom domain for this repository's Pages site, or another host? Is losing the offline app's `localStorage` settings at the old URL acceptable?
- [ ] 2. **SAS.** The SAS is the only defence against a link that someone changes in transit (residual risk 9). This ADR proposes: optional, with a "verified" badge, and a prompt to compare after every pairing that A started by sharing a link (Web Share or copy). A knows how it shared; B cannot tell a scanned QR code from a tapped link. Should the comparison instead be required for every pairing by link, or for every pairing?
- [ ] 3. **No app lock in v1 (D8).** Accepted?
- [ ] 4. **ML-DSA-87 or ML-DSA-65.** Category 5 costs 1,318 bytes per signature and about 3 ms of signing on a desktop. Keep 87?
- [ ] 5. **Composite ML-KEM pinned to draft-24.** Accepted, with a check for the RFC in P1?
- [ ] 6. **Libraries without a published independent audit of the pinned versions.** `@noble/post-quantum` has none. `@noble/curves` 2.4.0 has an AI-assisted review at 2.3.0 without a published report; its last published independent audit of Ed448 and X448 is at 1.6.0. Neither library runs in constant time. Accepted, given the hybrid, the outside vectors and the timing limits of residual risk 4?
- [ ] 7. **Padding the token set to multiples of 8.** Accepted? It hides the exact number of contacts from the server, not the matches.
- [ ] 8. **iOS.** Recommend the Home Screen install for the online mode, and accept the risk of losing the identity in a Safari tab?
- [ ] 9. **TURN bill.** Co-presence on a token is no proof of a peer. Accept that the per-IP limit of P3 (5 credential requests per 60 s) and the 1-hour credential lifetime are the only bounds on TURN cost per client (residual risk 11)?
- [ ] 10. **Backups.** Accept that v1 does not protect keys in device backups, and answer with a notice in the consent text and a "reset online identity" function ([Key storage](#key-storage))?

## When to revisit

- **Composite ML-KEM becomes an RFC:** compare it with draft-24. If the combiner, the label or the encodings changed, define protocol version 2; v1 stays as is.
- **All three browser engines ship WebCrypto ML-DSA in stable versions:** reconsider D7, to make the ML-DSA half of the identity key non-extractable. That alone stops forgery with exfiltrated bytes, also after a CRQC. Reconsider P-521 at the same time.
- **`@noble/post-quantum` gets an independent audit, or `@noble/curves` a published one of the 2.x line:** update [Libraries](#libraries-and-audit-status); upgrade only under `docs/supply-chain.md`.
- **P1 measures phones:** if a handshake side takes more than 300 ms of CPU on a mid-range phone, reconsider ML-DSA-65 and the noble WebAssembly branch. Adjust the reply deadline as [Session handshake](#session-handshake) says.
- **P1 finds IndexedDB in the default backups of a main platform:** reconsider the passphrase option for v1.
- **Identity rotation and revocation:** a new ADR on rotating identities closes the post-CRQC part of residual risk 4 and the backup risk; it should also reconsider a ratchet of the pair secret.
- **Three-player mode (P5):** a new ADR defines `pskMode 0x02` and the introduction of players who are not contacts.
- **Identities gain value (ratings, accounts):** reconsider the passphrase and export.

## Decision log

| Date | Change | Source |
|---|---|---|
| 2026-12-06 | First draft: D1 to D12, threat model, specification of protocol version 1, test plan | design step P0c of the plan |
| 2026-12-06 | Revision after two independent reviews with 15 findings (5 important, 10 minor). 14 accepted, 3 of them in part; 1 rejected. New decisions D13 and D14; D1, D2, D3, D9, D10 and D11 changed; three new departures from the plan (8 to 10); the offer, answer and confirmation layouts and the sizes changed. Protocol version 1 has not been implemented, so the version byte stays `0x01` | the table below |

| # | Finding (severity) | Outcome | Where the ADR changed |
|---|---|---|---|
| R1 | The inviter picks `n_A` after the answer and can grind the SAS; no threat row for a link changed in transit (important) | accepted; a fresh `n_B` rejected | SAS commitment `c_A` in the offer and in `TP`, the check in step 4; threat rows; "Who learns what"; residual risk 9; open question 2 |
| R2 | Every link holder can read the answer and the confirmation and can take the confirmation slot; B's failure message is false; A's behaviour on a failed write is undefined (important) | accepted | two-layer answer, confirmation under a key from `ss`, capabilities `capA` and `capB`, deletion, both sides' behaviour on failure, an existing contact stays unchanged; threat and HNDL rows; [Errors](#errors) |
| R3 | The ICE restart offer is dropped as a replay; R may also restart; the seen-set is lost on reload (important) | accepted | types `0x06` to `0x08`, restarts only by I, DTLS sets fixed from the first exchange, seen-set in IndexedDB, positive and negative tests |
| R4 | Co-presence on a token is no proof of the contact; own tabs and stale sockets look online; co-presence is a weak TURN gate (important) | accepted; the plan's gate may stay as a filter | D13 and [Presence confirmation](#presence-confirmation): ping and pong, one connection per installation, connection ID; departures 9 and 10; residual risk 11 |
| R5 | Padding tokens change at 00:00 while real tokens stay; the padding rule is ambiguous (minor) | accepted | padding slots as virtual contacts, `T = 8 × ceil(n / 8)`, examples n = 8 and n = 100, vectors and tests |
| R6 | An older service worker serves a shell that keeps the invite in the address bar and history; where a parsed invite waits is unspecified; clipboard history missing (minor) | accepted; the `#i=v1.` prefix kept | `join/` page with an inline first script, invite in memory only, departure 8, residual risk 6, tests |
| R7 | Only ML-DSA has a randomness seam; composite `Encaps` has no named inputs; a global RNG hook would be tempting (important) | accepted; a fixed draw order rejected | D14 and [Randomness](#randomness); `SignDerand`, `EncapsDerand`, `sealDerand`; named inputs in the vector file; tests and a static check |
| R8 | Ed448 is also not constant-time; post-CRQC impersonation; 43,200 signatures a day; unattended signing oracle; JavaScript cannot compare MACs in constant time (minor) | accepted | SDP offer only after an accepted challenge, 50 offers per contact and day, 300 ms reply deadline, `crypto.subtle.verify`, residual risk 4 rewritten, revisit trigger for rotation |
| R9 | The `@noble/curves` audit row overstates the 2.3.0 review and omits "Field operations are not constant-time" (minor) | accepted, checked against the README of 2.4.0 and OpenAI's announcement | [Libraries](#libraries-and-audit-status) row and conclusions; open question 6 |
| R10 | "Holds only if Ed448 also moves into WebCrypto" is wrong and contradicts the P-521 row (minor) | accepted | [WebCrypto](#webcrypto-ml-kem-and-ml-dsa-not-in-v1) paragraph, P-521 row, revisit trigger |
| R11 | The invite secret travels with every shared link; the HNDL rows are wrong (minor) | accepted | HNDL threat row, "Who learns what", residual risk 6, P6 recommendation |
| R12 | No threat row for device backups and copied profiles (minor) | accepted | threat row, [Key storage](#key-storage) paragraph, residual risk 3, open question 10, revisit triggers |
| R13 | All asynchronous blobs use the zero nonce; nothing keeps a later optimisation from reusing a key (minor) | accepted | `seal` as the only production function for salted blobs, nonce rule, `seal` test with a constant-salt mutation |
| R14 | Byte-level ambiguities: decoding with `u64`, noble's `QSF`, Ed448ph, the label symbol `L`, HKDF in Python (minor) | accepted | `be64` with `BigInt` and a worked example; assembly from `ml_kem1024`, `x448`, `sha3_256` without `hybrid.js`; pure Ed448; key table per blob kind; hand-written HKDF in the generator |
| R15 | No ratchet of the pair secret for signalling and tokens (minor) | rejected | Alternatives row; [Reviewed and rejected](#reviewed-and-rejected) |

## Reviewed and rejected

Review findings of 2026-12-06 that led to no change, and the parts of accepted findings that this ADR did not take over:

| # | Proposal | Why not |
|---|---|---|
| R15 | Ratchet the pair secret after each completed session: `pairSecret_{n+1} = KDF(ss, pairSecret_n, "pair ratchet", TH5, 32)`, keeping the previous generation until the peer uses the new one | Rejected for v1. The ratchet helps against someone who holds a device copy and a recording of the relay traffic, in practice the server operator. That operator already sees the IP address of every connection (residual risk 1), so hiding past ICE candidates gains little, and past tokens matter only together with logs, which the plan turns off (residual risk 8). The same device copy holds the identity key, which allows impersonation anyway. The ratchet would add state that can fall out of step: a crash between one side's commit and the other side's first use leaves the contacts unable to see each other unless both generations stay subscribed. That doubles the tokens per contact during a transition and complicates the midnight window, the padding and the three-player mode. Revisit with identity rotation ([When to revisit](#when-to-revisit)) |
| R1, in part | Add a fresh `n_B` to the answer and compute the SAS over `n_A`, `n_B` and `TP` | Not needed: `TP` already holds B's fresh `ct_B`, which an attacker cannot predict when it commits to its own SAS secret. A further field would add bytes and close no attack |
| R4, in part | Remove the co-presence condition for TURN credentials | This ADR no longer counts the condition as protection and says so (residual risk 11). P3 may keep it as a filter against accidental requests, because it costs nothing and replaces no other limit |
| R6, in part | Drop the `i=` key: `<app>/join/#v1.…` | The separate path is adopted. The fragment keeps the plan's `#i=v1.`: the two characters fit the QR budget, and the prefix keeps the plan and P2's parser consistent |
| R7, in part | Fix the order in which production wrappers draw random values | The vector file names every random value by name and call, so no test depends on the order; a fixed order would constrain the code and check nothing |

## References

- Plan of the online mode (outside the repository): phases P0 to P8, owner decisions of 2026-12-06.
- RFC 10073, Composite ML-DSA for use in X.509 public key infrastructure, October 2026; test vectors in `github.com/lamps-wg/draft-composite-sigs`, `src/testvectors.json`.
- draft-ietf-lamps-pq-composite-kem-24, Composite ML-KEM, 2026-12-04, in the RFC Editor queue (<https://datatracker.ietf.org/doc/draft-ietf-lamps-pq-composite-kem/>); test vectors in `github.com/lamps-wg/draft-composite-kem`, `src/testvectors.json`.
- FIPS 203 (ML-KEM), FIPS 204 (ML-DSA), FIPS 180-4 (SHA-2 incl. SHA-512/256), FIPS 202 (SHA-3, SHAKE).
- RFC 7748 (X448), RFC 8032 (Ed448), RFC 5869 (HKDF), RFC 2104 and RFC 4231 (HMAC), RFC 4648 (base64url), RFC 8122 (SDP fingerprint attribute), RFC 8446, section 5.5 (AES-GCM limits in TLS 1.3).
- NIST SP 800-38D, section 8.2.1 (deterministic GCM nonces).
- NSA, Commercial National Security Algorithm Suite 2.0 (ML-KEM-1024, ML-DSA-87).
- NIST ACVP-Server, `gen-val/json-files` (<https://github.com/usnistgov/ACVP-Server>); Wycheproof, `testvectors_v1` (<https://github.com/C2SP/wycheproof>).
- noble READMEs in the npm packages `@noble/post-quantum` 0.7.1, `@noble/curves` 2.4.0, `@noble/hashes` 2.4.0, sections "Security" and "Speed"; in the `@noble/curves` README also the field section ("Field operations are not constant-time"). Source files of `@noble/post-quantum` 0.7.1: `hybrid.js` (`QSF`, `combineKEMS`, `expandSeedXof`), `ml-kem.js` (`encapsulate(publicKey, msg)`), `ml-dsa.js` (options `extraEntropy` and `context`).
- OpenAI, "Patch the Planet: a Daybreak initiative to support open source maintainers" (<https://openai.com/index/patch-the-planet>), read 2026-12-06.
- RFC 9429, JavaScript Session Establishment Protocol (JSEP): offers, answers and ICE restarts.
- W3C Web Locks API (<https://w3c.github.io/web-locks/>); WHATWG HTML, BroadcastChannel (<https://html.spec.whatwg.org/multipage/comms.html#broadcasting-to-other-browsing-contexts>).
- `web/src/pwa/sw-core.ts`, function `routeRequest`: which navigations the service worker answers from its cache.
- Chromium blink-dev, "Intent to Experiment: Algorithm Updates in WebCrypto" (<https://groups.google.com/a/chromium.org/g/blink-dev/c/TF8y175J3YU>); WICG, Modern Algorithms in the Web Cryptography API (<https://wicg.github.io/webcrypto-modern-algos>); Cloudflare changelog, WebCrypto modern algorithms, 2026-09-28 (<https://developers.cloudflare.com/changelog/post/2026-09-28-webcrypto-modern-algorithms/>).
- WebKit blog, "Full Third-Party Cookie Blocking and More", 2020-03-24; WebKit blog, "Updates to Storage Policy", 2023-08-10 (<https://webkit.org/?p=14403>).
- QR code byte-mode capacities: Thonky, character capacities table (<https://www.thonky.com/qr-code-tutorial/character-capacities>).
- `docs/supply-chain.md`: cooldown, exact pins, lock files.
- `docs/web-ui.md`: the deployed site and the offline mode.
