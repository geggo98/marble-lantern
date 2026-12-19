# ADR 0006: Crypto suite, protocols and threat model of the online mode

- **Status:** accepted on 2026-12-06. The project owner answered the open questions of the first draft of this ADR in one message; [Decided items](#decided-items) records every answer in full. Items that the owner left to this ADR carry the label "decided by delegation 2026-12-06, revisit after the first tests".
- **Date:** 2026-12-06 (first draft, revision after two reviews, owner decisions, revision after two attack reviews of the code comparison); revised on 2026-12-08 for owner decisions on the mailbox delete and the TURN budget and for ten readings that the independent vector generator needed; revised on 2026-12-09 for the owner's decisions D9 and D12 on TURN credentials and the WebSocket relay; revised on 2026-12-10 for the owner's decisions R4 and R8 on where game moves live ([Decision log](#decision-log)); revised on 2026-12-18 for the owner's decision R16 on the age of an invite ("Deadline and lifetimes")
- **Decided by:** the project owner, on the proposal of phase P0c of [the plan](#terms), the design step that produced this ADR
- **Code:** `web/src/online/crypto/` (phase P1, built before the owner decisions; it must follow [D15](#sas-comparison)). `web/src/online/contacts/` (P2) exists since commit `4ce424c` of 2026-12-08, and `web/src/online/transport/` (P4) since commit `ecea199` of the same day. The signalling Worker in `signal/` (P3) follows its spec as revised on 2026-12-08 since commit `b7b8d5d`; the revision of 2026-12-09 is still open there ([Consequences](#consequences)).

**TL;DR:** The online mode adds its own end-to-end layer inside the WebRTC DataChannel, because WebRTC's DTLS is not post-quantum. The layer uses two published hybrid constructions: Composite ML-DSA (ML-DSA-87 + Ed448, RFC 10073) as the identity of each installation and Composite ML-KEM (ML-KEM-1024 + X448, draft-24) for key agreement, with HKDF-SHA-512 and AES-256-GCM; all public-key code is `@noble` (pure JavaScript), in every browser ([Decision](#decision)). Pairing runs by QR code or link through an encrypted mailbox on the signalling server, and every pairing requires a comparison of typed 6-digit codes (SAS): a contact exists only after both devices have checked the code ([D15](#sas-comparison)). Before the online mode ships, the app moves to a web origin of its own, `<app origin>` ([D12](#key-storage)). Measured on a desktop, a handshake costs about 21 ms of CPU per side and 12,947 bytes; phones are unmeasured ([Cost](#cost)). [Threat model](#threat-model) says what the design protects, and [Residual risks](#residual-risks) what it does not, among them a copy of the app at another web address, which defeats the code check. This ADR departs from the plan in eleven places ([list](#where-this-adr-departs-from-the-plan)); the history of its reviews is in [Decision log](#decision-log).

## Contents

- [Terms](#terms)
- [Context](#context)
- [Threat model](#threat-model)
- [Decision](#decision)
- [Why this suite](#why-this-suite)
- [Key storage](#key-storage)
- [Where this ADR departs from the plan](#where-this-adr-departs-from-the-plan)
- [Specification](#specification)
- [Why the SAS comparison works this way](#why-the-sas-comparison-works-this-way)
- [Test plan](#test-plan)
- [Browser and Worker support](#browser-and-worker-support)
- [Consequences](#consequences)
- [Alternatives](#alternatives)
- [Decided items](#decided-items)
- [When to revisit](#when-to-revisit)
- [Decision log](#decision-log)
- [Reviewed and rejected](#reviewed-and-rejected)
- [References](#references)

## Terms

- **ADR:** architecture decision record, a short document that records one decision with its context, alternatives and consequences.
- **The plan:** the owner's planning document for the online mode, approved on 2026-12-06. It lies outside the repository, so a reader cannot open it. This ADR quotes every passage of the plan that it relies on, at the place where it relies on it.
- **Phases P0c to P8:** the build steps of the plan. P0c is the design step that produced this ADR (P0a and P0b produced [ADR 0004](0004-signalling-worker-language.md) and [ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md)). P1 is the crypto module in `web/src/online/crypto/` ([P1 spec](../plans/2026-12-06-online-crypto.spec.md)). P2 is the contact store, the invite link or QR code and the invite page, planned in `web/src/online/contacts/`. P3 is the signalling Worker in `signal/` ([P3 spec](../plans/2026-12-06-signal-worker.spec.md)). P4 is the WebRTC transport, planned in `web/src/online/transport/`. P5 is the game integration: the remote seat (a player seat in `GameController`, `web/src/game/game.ts`, whose moves arrive over the network), the app messages between the two apps and `sync` (a P5 message that carries the game's full move history after a reconnect). P6 is the user interface of the online mode: consent, settings, contacts, invites, the SAS screen, the lobby and the connection status. P7 provisions the Worker with its custom domain and DNS record, the WAF rate-limiting rule and the TURN key on Cloudflare, and the web origin of [D12](#key-storage), from an infrastructure repository of the owner outside this repository. P8 writes the user documentation, including the privacy notice.
- **Attack review:** a review whose reviewers tried to break a part of the design on paper, without running code against it. The two attack reviews of 2026-12-06 targeted the SAS comparison.
- **`<app origin>`, `<app URL>`:** placeholders for the origin of [D12](#key-storage), the host name of a Cloudflare Worker that the owner chose on 2026-12-19, and for the URL of the app at that origin, which ends with `/`, for example `https://<app origin>/`.
- **MUST, MUST NOT, SHOULD, MAY:** written in capitals, these words have the meaning of BCP 14 (RFC 2119 and RFC 8174).
- **RFC, IETF:** an RFC (Request for Comments) is a numbered, published standard of the IETF (Internet Engineering Task Force). An IETF draft is a document that is not yet final; its number after the last hyphen counts the revisions.
- **NIST, FIPS:** NIST is the US National Institute of Standards and Technology. FIPS (Federal Information Processing Standards) are its numbered standards.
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
- **HKDF:** the HMAC-based key derivation function of RFC 5869, here always with SHA-512. KDF means key derivation function. HMAC is the keyed hash of RFC 2104.
- **SHA-3, SHAKE256:** SHA-3 is the hash family of FIPS 202. SHAKE256 is its extendable-output function: it gives as many output bytes as the caller asks for.
- **SHA-512/256:** the SHA-512 variant with its own initial value and 256-bit output (FIPS 180-4).
- **Transcript:** the bytes of all handshake messages so far, plus a fixed context. A transcript hash is SHA-512 over them.
- **PSK:** pre-shared key; here a key that both contacts derive from their pairwise secret.
- **Finished MAC:** an HMAC over the transcript hash under a key from the key schedule. It proves that the sender derived the same keys. MAC means message authentication code.
- **SAS:** short authentication string. Here two 6-digit codes, `sas_A` and `sas_B`, that both devices compute from the pairing transcript. A shows `sas_A` and asks its user to type `sas_B`; B shows `sas_B` and asks for `sas_A`. Each person gets the other device's code from the other person, in person, by a voice or video call, or in a chat of another app than the one that carried the invite. The codes are not secret.
- **SAS screen:** the screen of P6 that shows the own code, the name of the pairing and the field for the other device's code ([What the SAS screen says](#what-the-sas-screen-says)).
- **Pairing name:** a name that the user types for a pairing: A for whom the invite is, B for whom the inviter is. A's user types it before A creates the invite (step 1); B's user types it after consent and before B computes its answer (step 2). The name MUST NOT be empty, and the app offers no default; P6 sets its maximum length. It stays on the device, labels the SAS screen and becomes the default name of the contact.
- **SAS comparison:** the required step in which each user types the code of the other device and the device checks it ([SAS comparison](#sas-comparison)).
- **SAS confirmation:** a mailbox blob that tells the peer that this device's user has typed the peer's code correctly: `sasOk_B` from B, then `sasOk_A` from A.
- **Pending pairing:** the state of a pairing from the moment B has computed its answer (on B's side) or A has checked it (on A's side) until activation or abort. It is not a contact: it has no presence token, no signalling key in use and no session.
- **Activation:** the event that turns a pending pairing into a contact. A device activates only after its own user typed the right code, the peer's SAS confirmation verified and, if it already has a contact with the peer's fingerprint, its user agreed to replace that contact (step 5). A activates in step 7, and only after the server has accepted `sasOkA`; B activates in step 8 ([SAS comparison](#sas-comparison)).
- **Pairing deadline:** `expiresAt + 86,400,000` ms, 48 hours after A created the invite. A pairing that has not been activated at the deadline ends.
- **Commitment:** a hash of a secret value that a party publishes first and opens later by revealing the value. The receiver checks that the revealed value hashes to the commitment, so the party cannot change its choice in between.
- **Bundle:** the public part of an identity: version, suite and the composite signature public key (2,651 bytes).
- **Fingerprint (fp):** SHA-512/256 over a label and the bundle, 32 bytes. It identifies a contact.
- **Invite secret:** 32 random bytes that only the QR code or link carries.
- **Mailbox:** server-side storage for the pairing blobs, addressed by an ID derived from the invite secret. This ADR requires five write-once slots and a delete on request with `capA` ([Pairing over the mailbox](#pairing-over-the-mailbox)); the P3 spec has both since 2026-12-07 ([Consequences](#consequences)). Without a delete, the server stops serving the mailbox 48 hours after the first write and deletes it from storage at most 1 hour later ([P3 spec](../plans/2026-12-06-signal-worker.spec.md), "Invite mailbox" and "Non-goals").
- **Capability (cap):** 32 random bytes that authorise a mailbox write; the inviter's `capA` also authorises the delete. The server stores only `SHA-256(cap)` and compares a presented value against it.
- **Pair secret:** a 32-byte secret that two contacts share after pairing.
- **Installation secret:** 32 random bytes per installation, created at opt-in. Padding tokens and the daily connection ID derive from it.
- **Presence token:** a 16-byte value that a client subscribes to on the signalling server. Both contacts of a pair compute the same token for a given UTC day.
- **Presence probe (ping, pong):** a pair of encrypted signalling blobs that proves that the contact itself, and not some other connection, holds the token.
- **Signalling server, Worker, DO:** the Cloudflare Worker with a Durable Object (DO, a single-instance actor with storage) that relays blobs between connections and issues TURN credentials. It never sees keys.
- **Relay mode, WebSocket relay:** the relay mode is a setting of the signalling server, `turn`, `ws` or `both`, which it announces to every client ([P3 spec](../plans/2026-12-06-signal-worker.spec.md), "Relay mode and the WebSocket relay"). In mode `turn` a relayed game uses TURN. In modes `ws` and `both` the two holders of a token can relay their handshake messages and records through the DO instead, as `app` frames of the signalling connection ([WebSocket relay](#signalling-blobs)).
- **WebRTC, SDP, ICE, STUN, TURN:** WebRTC is the browser API for peer-to-peer connections. SDP (Session Description Protocol) text describes a connection. ICE (Interactive Connectivity Establishment) finds a path; STUN finds the public address; TURN relays traffic when no direct path works.
- **ICE restart, JSEP:** an ICE restart searches a new path inside an existing peer connection through a new SDP offer and answer; the DTLS association and the DataChannel stay. JSEP (JavaScript Session Establishment Protocol, RFC 9429) lets either side send that offer; this protocol allows only the initiator to send it.
- **Web Locks API, BroadcastChannel:** browser APIs that let the tabs of one origin hold an exclusive named lock (`navigator.locks`) and send each other messages.
- **DataChannel, DTLS, SCTP:** a WebRTC DataChannel carries messages over SCTP (Stream Control Transmission Protocol) inside DTLS (Datagram TLS). The browser checks the peer's DTLS certificate against the `a=fingerprint` line of the peer's SDP.
- **CRQC:** cryptographically relevant quantum computer, a quantum computer that can break X448 and Ed448 with Shor's algorithm.
- **Grover's algorithm:** a quantum search algorithm. Against a symmetric cipher or a hash it halves the effective bit length: a 256-bit key gives about 128 bits of security against a quantum attacker.
- **Challenge:** a game invitation from one player to a contact, an app message that P5 defines (signalling types `0x10` to `0x1F`); the contact's player accepts or declines it. It is not a cryptographic challenge-response.
- **IP pseudonym:** the value that the signalling Worker uses for rate limits instead of the client's IP address: `HMAC-SHA-256(RL_PEPPER, normalised IP)`, truncated to 16 bytes, with a secret `RL_PEPPER` ([P3 spec](../plans/2026-12-06-signal-worker.spec.md), "Terms").
- **Harvest now, decrypt later (HNDL):** an attacker records ciphertext today and decrypts it once a CRQC exists.
- **KAT:** known-answer test: fixed inputs with expected outputs from a source outside the code under test.
- **Derandomized function:** a function that takes every random value it needs as a named parameter, so the same inputs always give the same bytes. The production wrapper of such a function draws those values and passes them ([Randomness](#randomness)).
- **ACVP:** NIST's Automated Cryptographic Validation Protocol; its server repository publishes test vectors as JSON. CAVP is NIST's older Cryptographic Algorithm Validation Program; NIST SP means a NIST Special Publication.
- **CNSA 2.0:** the Commercial National Security Algorithm Suite 2.0 of the US National Security Agency (NSA).
- **WICG, MDN:** WICG is the Web Platform Incubator Community Group of the W3C, where new web APIs start. MDN is MDN Web Docs, the web reference that includes browser compatibility tables. WHATWG is the Web Hypertext Application Technology Working Group, which maintains the HTML standard.
- **PEP 723:** the Python standard for dependency metadata inside a script, which `uv` reads.
- **Wycheproof:** a project of test vectors for known attacks and edge cases, now at `github.com/C2SP/wycheproof`.
- **Origin:** scheme, host and port of a URL. Browsers isolate storage (IndexedDB, `localStorage`) and service workers per origin.
- **XSS:** cross-site scripting: foreign script that runs inside the app's origin.
- **CSP:** Content Security Policy, the rules that tell the browser which scripts and resources a page may load and run.
- **PWA:** progressive web app; on iOS a site added to the Home Screen.
- **UTC day number d:** `floor(unixMillis / 86,400,000)`. 2026-12-06 is day 20,793 (`0x00005139`).
- **`‖`:** byte concatenation. **`x[a..b)`:** bytes a to b-1 of x.
- **KB, MiB:** KB is 1,000 bytes; MiB is 1,048,576 bytes. Exact limits are given in bytes.

## Context

The browser app plays only locally. The online mode of [the plan](#terms), built in phases P1 to P8, lets two people, later three, play each other directly over WebRTC. A Cloudflare Worker only sets up the session. There are no accounts. Contacts exchange keys out of band, and a user sees the presence of contacts only.

The owner asked for hybrid post-quantum cryptography: ML-KEM and ML-DSA plus elliptic curves above 256 bits. The plan named ML-KEM-1024 + X448 and ML-DSA-87 + Ed448, `@noble/post-quantum` and `@noble/curves`, and WebCrypto for AES-GCM, HKDF and random numbers.

Four facts shape the design:

- WebRTC encrypts the DataChannel with DTLS. No source found for this ADR (2026-12-06) shows a browser whose DTLS key exchange is post-quantum, so a recording is exposed to HNDL. The plan therefore adds its own layer inside the DataChannel.
- Browsers ship no X448 or Ed448 in WebCrypto; no source found for this ADR shows otherwise. Chrome tests ML-KEM and ML-DSA in an origin trial, Chrome 151 to 154 on desktop and Android (blink-dev "Intent to Experiment", 2026-06-17). Safari has neither in WebCrypto (from general knowledge; this ADR found no Safari source that announces them). The public-key operations therefore run in JavaScript.
- Today the app is a static site on GitHub Pages, at a path under the shared `<account>.github.io` origin, and Pages cannot set HTTP headers. [D12](#key-storage) moves the network build, the build with the online mode, to an origin of its own. The owner decided its host on 2026-12-19: a Cloudflare Worker with static assets at `<app origin>` ([runbook](../online-deploy-runbook.md#the-network-build-origin-and-app-worker)).
- The signalling server runs on the Cloudflare Workers Free plan, which allows 10 ms of CPU per invocation ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md), "Cloudflare: limits and prices", from Cloudflare's Workers pricing page). The plan limits a relayed blob to 16 KB (`relay(token, blob≤16 KB)`); the P3 spec sets that limit to 16,384 bytes. The server must stay small and must not handle keys.

## Threat model

### Assets

| Asset | Where it lives | Why it matters |
|---|---|---|
| Identity private key (89 bytes: ML-DSA-87 seed and Ed448 secret key) | IndexedDB of the installation | Whoever holds it can act as that player to every contact |
| Pair secret per contact | IndexedDB | Gives presence, signalling and session PSK of that pair |
| Contact list (fingerprints, names, bundles) | IndexedDB | The player's social graph |
| Presence | only in transit, the server's memory and the peer's UI | When a person is online, and with whom at the same time |
| IP addresses | SDP and ICE candidates, connection metadata | Location and network of the player |
| Game moves | the session (DataChannel or WebSocket relay); on each player's device also the game URL, the browser history and the online database, which keeps finished games with all moves for a while (the owner's decisions of 2026-12-10 on the game URL and on saved games, [Decision log](#decision-log); [P5 spec](../plans/2026-12-10-online-game.spec.md), "Game URL and continuing a position" and "Storage") | Low secrecy value; integrity matters, because a forged move changes a game. A game URL holds only moves and the variant, never a key, an identity or an address |
| Invite secret | QR code, link, every channel, history and clipboard the link passed through, the inviter's IndexedDB until the invite ends | Whoever has it can pair in place of the invitee and can read the offer |
| Mailbox capabilities `capA`, `capB` | the inviter's and the invitee's IndexedDB until the pairing ends | Whoever has `capA` can write the confirmation and A's SAS confirmation and can delete the mailbox; whoever has `capB` can write B's SAS confirmation |
| Pending pairing: the KEM secret `ss`, the pairing transcript hash `TP`, the pair secret, the key of the SAS confirmations `sasOkKey`, both codes ([Pairing](#pairing-over-the-mailbox), step 2) | the IndexedDB of each side from its answer or confirmation until activation or abort. A device ends the pairing at the deadline only when it runs, so a device that is not opened after the deadline keeps these values until its next app start ([Deadline and lifetimes](#sas-comparison)) | Whoever reads it can finish the pairing in place of the user: it holds the expected code and the key of the SAS confirmation |
| Installation secret | IndexedDB | Links the padding tokens and connection IDs of one installation |

### Actors and trust assumptions

- **The player's device, browser and the app code are trusted.** Only the app served from `<app origin>` is trusted. A copy served from another origin is attacker code, even if its files are identical; the repository is public, so anyone can serve such a copy (threat row "Invite channel attacker that points the link to another origin"). Whoever can change the code that `<app origin>` serves controls all keys. This includes the GitHub account that holds the source, the owner's computer that builds the network build, the npm supply chain, and whoever controls the host, the DNS records or the TLS certificate of `<app origin>`. Since the owner's decision of 2026-12-19, a Cloudflare Worker in the owner's account hosts `<app origin>`, and the zone of its DNS lies in the same account. That account is therefore part of this trusted code path (threat row "Controller of the host or DNS of `<app origin>`", [residual risk 12](#residual-risks)).
- **The signalling server is untrusted for confidentiality, integrity and privacy, and trusted only for availability.** This covers the Worker, its Durable Object, the TURN relay and anyone who controls them. It does not cover control of the host or DNS of `<app origin>`, which the previous item trusts.
- **Contacts are trusted only to be who they paired as.** A contact may be malicious inside the game.
- **The randomness source is trusted:** `crypto.getRandomValues`. The handshake nonces limit the damage of a weak source; they do not remove it. No code replaces this source, not even in tests ([Randomness](#randomness)).
- **The cryptographic assumptions:** at least one of ML-KEM-1024 and X448 is IND-CCA secure in the composite. At least one of ML-DSA-87 and Ed448 is unforgeable. SHA-2, SHA-3, HMAC and AES-256 keep their usual security margins.

### Threats and how the design answers them

| Attacker | Capability | What the design does | What remains |
|---|---|---|---|
| Passive network attacker (Wi-Fi, ISP) | Reads all packets | TLS to the Worker; AES-256-GCM inside the mailbox, the signalling blobs and the DataChannel, under the DTLS layer | IP addresses, timing and sizes; the Worker's host name in TLS SNI (Server Name Indication) |
| Active network attacker | Changes, drops or injects packets | Composite signatures and finished MACs over a transcript that contains both fingerprints and both DTLS fingerprints; the browser checks the DTLS certificate against the authenticated SDP | Denial of service |
| Malicious signalling server operator | Sees every blob and connection, can drop, delay, replay, reorder, reflect and inject, can fake presence, can log | Blobs are AEAD with keys the server never sees. Replay is caught by session IDs, timestamps, sequence numbers and a set of seen session IDs that survives a page reload; reflection by keys per direction. A contact counts as online only after an encrypted ping and pong, so faked co-presence shows no contact online. Bundles are pinned by the fingerprint from the QR code. The invite secret never reaches the server. On the WebSocket relay it carries the handshake messages and the records of relayed games; the transcript binds both fingerprints and the transport descriptor, and the records are AEAD under keys from the handshake, so it can neither read nor change a move. The client accepts ICE servers only from two hosts fixed at build time, so the server cannot route a relayed path to a host of its choice ([P4 spec](../plans/2026-12-08-online-transport.spec.md), "TURN credentials") | IP addresses, timing, sizes, which connections share a token (the co-presence graph), the volume and timing of every game on the WebSocket relay, the choice of the relay mode, denial of service |
| Malicious contact | Holds a valid pairing; can send any bytes on the DataChannel and any signalling blob | Strict parsers with exact lengths, fail-closed handling, moves validated by `GameController.play()` in `web/src/game/game.ts`. The responder answers an SDP offer, and so signs, only after its player accepted a challenge or to reconnect a running game; at most one handshake per contact every 2 s and 50 per contact and UTC day; handshake replies leave no earlier than 300 ms after the message that triggers them, which hides the signing time | Learns the player's presence and the IP address, from the ICE candidates of every session, unless the player turned on "Hide my IP address" ([ADR 0007](0007-online-consent-and-privacy-notice.md), "Controls"); can leave or resign; can use an engine; gets a few timing samples of signing ([residual risk 4](#residual-risks)) |
| Malicious stranger who learns a fingerprint | Knows a fingerprint, for example from a photo of an expired QR code | Presence needs the pair secret; pairing needs a live invite secret. A fingerprint alone gives nothing | None known |
| Malicious stranger who learns a presence token | Knows one token, for example from a leaked server log | Can subscribe and so hold the token as one more connection. The contacts show each other online only after an encrypted pong, which the stranger cannot produce. A contact that arrives while the stranger holds the token still pings, and a ping starts a probe in the other direction ([Presence confirmation](#presence-confirmation)), so the stranger cannot hide the contact. Cannot decrypt or inject (blobs fail AEAD) | Co-presence of one pair for one day, plus 10 minutes before and 10 minutes after that day; TURN credentials within the per-IP limit |
| Anyone who picks a token | Opens two connections on a self-chosen 16-byte value | Co-presence on a token proves nothing, and this ADR does not count it as a gate for TURN credentials. The limits of P3 bound the number of TURN credentials, not their cost: 5 credential requests per IP pseudonym and 60 s, a credential lifetime of 600 s, at most 10 new credentials in any 600 s and a daily budget of 200 credentials for the whole service ([decided item 9](#decided-items)). The server revokes a credential when its token no longer has two holders with different IP pseudonyms. The cost alarm and the kill switch of P7 stop the cost ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), condition 2). In relay mode `ws` the server issues no TURN credential; the pair can relay through the DO only to each other, within the token buckets and the byte budgets of its room | In relay mode `turn` or `both`: a TURN bill with no confirmed upper bound, and relayed traffic from Cloudflare addresses to any public host, until the owner uses the kill switch and the credentials already issued expire, at most 600 s later ([residual risk 11](#residual-risks)). In relay mode `ws`: messages through the DO at the rate of the token buckets, which the plain `relay` request allows already |
| Holder of a leaked invite secret | Saw the QR code or the link before or after B used it | Reads the offer. Can redeem the invite before B; B then sees "invite already used" (the answer slot is write-once). After B answered, sees only the KEM ciphertext: `bundle_B`, `sig_B`, the confirmation and the SAS confirmations are encrypted under keys from the KEM secret. Cannot write the confirmation or A's SAS confirmation, and cannot delete the mailbox (all three need `capA`). A cannot be impersonated to B, because B pins A's fingerprint. If the holder redeems first, A gets no contact: A's user would have to type the code that the holder's device shows, and the person A talks to, B, has no such code | A pending pairing on A's side that ends at the cancel or the pairing deadline; the invite is used up |
| Invite channel that can modify the link | A mail or SMS provider, a messenger without end-to-end encryption, or a person who forwards the link; replaces A's link with a link of its own | The required SAS comparison. The inviter commits to its SAS secret in the offer, so a man in the middle who runs one pairing with A and one with B cannot steer the codes. Each device checks a code typed from the other device, so the attacker passes one side's check with a probability of at most about 3 × 10^-6 per invite (three distinct typed values), either side's with at most about 6 × 10^-6, and both sides' with at most about 10^-11 ([Security of the code check](#security-of-the-code-check)). These figures hold only while both people run the app from `<app origin>` (next two rows) | With a probability of at most about 3 × 10^-6 per invite and side, a fake contact on that side ([residual risk 9](#residual-risks)) |
| Invite channel attacker that also carries the code comparison | Changes the link and also the messages in which the people pass their codes, for example both as text messages | None. The attacker knows the codes of both pairings it runs and can pass each person the code that this person's device expects. The SAS screen tells the people to compare in person, by a voice or video call, or in a chat of another app, and never in the chat that carried the invite ([What the SAS screen says](#what-the-sas-screen-says)) | A full man in the middle between A and B ([residual risk 9](#residual-risks)) |
| Invite channel attacker that points the link to another origin | Rewrites the whole link, origin included, so that it opens a copy of the app that the attacker serves from an origin of its own. The repository is public, so the copy can be exact. The attacker answers A's genuine invite itself | No cryptographic defence: the copy runs as B's app on B's own device, shows B the code that A's device expects and reports success. A's SAS screen asks A to have B read out the web address in B's browser, which must be `<app origin>`; the share text names `<app origin>`; an invitee who has the installed app pastes the invite there; a QR code shown in person avoids the case ([What the SAS screen says](#what-the-sas-screen-says), [Invite link](#invite-link)) | If B does not read out the address, or a host name that sounds the same passes: with a probability of about 1, a contact on A's side with the attacker. The attacker sees all that B does in the copy, B's IP address included ([residual risk 9](#residual-risks)) |
| Thief of an unlocked device | Runs the app as the user | None in v1 (no app lock, see [Key storage](#key-storage)) | Everything of that installation: impersonation to all contacts, presence, past and future presence tokens |
| Holder of a device backup or a copied browser profile | Reads the IndexedDB files of the installation, for example from an operating-system backup, a cloud device backup or a managed endpoint backup | None in v1 ([decided item 10](#decided-items)). P1 checks whether the default backups of Windows, macOS, iOS and Android include the browser's IndexedDB (browsers and backups: [Key storage](#key-storage), "Backups and copied profiles"); the consent text of [ADR 0007](0007-online-consent-and-privacy-notice.md) names the risk; resetting the online identity is the remedy ([Key storage](#key-storage)) | Impersonation to every contact and the presence tokens of every day, for as long as the backup exists; nobody can notice it, and v1 has no revocation |
| HNDL attacker with a future CRQC | Records everything now, breaks X448, Ed448 and classical TLS or DTLS later | Pair secrets, session keys, `bundle_B`, the confirmation and the SAS confirmations depend on ML-KEM-1024. The invite secret stays off every network only when it travels as a QR code; a link sent over a classical channel exposes it | Recorded metadata; the classical DTLS layer exposes the handshake messages, which hold only ephemeral public keys and signatures. If the link travelled over a classical channel: the offer, that is `bundle_A` and `fp_A`, and the fact that someone answered |
| Presence enumeration | Subscribes to guessed tokens | Tokens are 128-bit outputs of HKDF over the pair secret; guessing is infeasible. The rate limits of P3 limit the attempts ([P3 spec](../plans/2026-12-06-signal-worker.spec.md), "Rate limits") | None known |
| Linking across days | Wants to follow a pair over many days | Tokens change every UTC day and cannot be computed without the pair secret. Padding tokens follow the same midnight window as real tokens, so nothing changes at 00:00 | Whoever sees IP addresses or connection identity links days anyway. Clients online across midnight hold tokens of two days in one connection during the midnight window (23:50 to 00:10 UTC, D10) |
| Controller of the host or DNS of `<app origin>` | Serves other code at `<app origin>`, for example through the owner's GitHub or Cloudflare account, a changed DNS record or a wrongly issued TLS certificate | None: this ADR trusts the code that `<app origin>` serves ([Actors and trust assumptions](#actors-and-trust-assumptions)) | All keys of every installation that loads that code ([residual risk 12](#residual-risks)) |

### Who learns what

| Party | Learns | Does not learn |
|---|---|---|
| Signalling server | IP and TLS metadata per connection; the padded set of presence tokens per connection; which tokens two connections share; one connection ID per installation and UTC day; mailbox IDs, slots, blob sizes, times, the capability verifiers and a capability when a client presents it; TURN credential requests and the user names of the credentials it issued; the timing of presence probes; on the WebSocket relay, the size and timing of every handshake message and record of a relayed game | Fingerprints, bundles, names, pair secrets, SDP, ICE candidates, moves |
| TURN relay (Cloudflare) | IP addresses of both peers on a relayed path, volume, timing; nothing on the WebSocket relay, which bypasses TURN | Content (DTLS and the inner layer) |
| Contact | Presence, fingerprint and bundle, moves; the IP address from the ICE candidates of every session, unless the player turned on "Hide my IP address" ([ADR 0007](0007-online-consent-and-privacy-notice.md), "Controls") | The player's other contacts. Colluding contacts can see that they know the same fingerprint |
| Invitee B before pairing completes | A's bundle (from the offer) | A's other contacts |
| Holder of a leaked invite secret | The offer: `bundle_A`, `ek_inv`, `expiresAt`, the SAS commitment; whether and when someone answered, and the answer's KEM ciphertext; which slots are filled, and so how far the pairing has got; the right to answer if it is first | `bundle_B`, `sig_B`, the confirmation, the SAS confirmations, the codes, the pair secret |
| Man in the middle on the invite channel | Both bundles, the codes of the two pairings it runs, and whether each person typed the right code. With a probability of at most about 3 × 10^-6 per invite and side, that side activates a contact with the attacker; then it learns what that side sends to that contact. If its link points to a copy of the app at another origin: everything B does in the copy, and, unless the people check the web address, a contact on A's side | Presence or games of A and B, unless a code check passes or B runs the copy |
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
4. Neither noble library runs in constant time. `@noble/post-quantum` has had no independent audit; its README says it is self-audited at 0.6.1 and does not claim constant-time execution, and ML-DSA signing takes secret-dependent time. The `@noble/curves` README says: "Field operations are not constant-time", which covers the Ed448 and X448 halves. The owner accepted this audit status on 2026-12-06 ([decided item 6](#decided-items)). A contact who triggers handshakes, and the TURN relay on a relayed path, can measure message timing. Four rules limit what they see. The responder signs only after its player accepted a challenge, or to reconnect a running game. A contact gets at most 50 handshakes per UTC day. Handshake replies leave no earlier than 300 ms after the message that triggers them. Each pairing gives only one sample. Before a CRQC, a leaked ML-DSA key alone does not allow forgery, because Ed448 must also verify. After a CRQC, Ed448 adds nothing and the ML-DSA key is the only authentication. Identities never rotate in v1, so an ML-DSA key leaked through timing today would allow impersonation after a CRQC. A future ADR on identity rotation must close this ([When to revisit](#when-to-revisit)).
5. Composite ML-KEM is still a draft (draft-24 of 2026-12-04, in the RFC Editor queue). The final RFC may change details. Protocol version 1 implements draft-24, and P1 checks whether an RFC exists. If an RFC changes the combiner, the label or the encodings before the first release of protocol version 1, version 1 follows the RFC and keeps the version byte `0x01`. After that release, such a change needs protocol version 2, and version 1 stays on draft-24 ([decided item 5](#decided-items), [When to revisit](#when-to-revisit)).
6. Every store that an invite link passes through holds the invite secret: a channel that keeps messages, the browser history and its sync, and a clipboard history or a synced clipboard. Examples of the last are the Windows clipboard history with its cloud sync and the clipboard of a keyboard app. A link sent over a channel without post-quantum key agreement also exposes the secret to an HNDL recorder of that channel. The invite page removes the fragment from the address bar and the session history before any other script runs ([Invite link](#invite-link)). Whether a browser's global or synced history keeps the original URL was not checked. One redemption, 24-hour expiry, the encryption of the answer and confirmation under the KEM secret, and the required SAS comparison limit the damage. The QR code is the only path that keeps the invite secret off every network.
7. Browsers may evict IndexedDB. Safari deletes all script-writable storage of a site after seven days of Safari use without interaction with that site (WebKit, March 2020); Home Screen web apps have their own counter. A lost identity means pairing again with every contact. On iOS the app therefore recommends the Home Screen install and warns in a Safari tab ([decided item 8](#decided-items)).
8. A thief of the pair secret can compute the presence tokens of every past and future day. This harms only together with server logs. The plan says that the server "does not keep logs (observability off)", and the [P3 spec](../plans/2026-12-06-signal-worker.spec.md), "Privacy constraints", forbids logging a client IP address.
9. A link that an attacker can modify in transit lets the attacker run one pairing with A and one with B. The required SAS comparison is the only defence ([D15](#sas-comparison)). It fails in three cases. First, by chance: per invite and side, with a probability of at most about 3 × 10^-6 (three distinct typed values), the attacker passes that side's code check, and that side activates a contact with the attacker. Second, the people pass their codes over a channel that the same attacker can change, for example as text messages over the channel that carried the link. Then the attacker is a full man in the middle. The SAS screen asks for a comparison in person, by a voice or video call, or in a chat of another app. The app cannot check which channel the people use. Third, the attacker points the link to a copy of the app that it serves from another origin. The copy runs as B's app on B's own device, so no cryptographic check can catch it: the copy shows B the code that A's device expects. A then activates a contact with the attacker with a probability of about 1, and the attacker sees everything B does in the copy, B's IP address included. The only defence is the people's check of the web address: A's SAS screen asks A to have B read out the address in B's browser ([What the SAS screen says](#what-the-sas-screen-says)). A B who does not look, or a host name that sounds the same when read aloud, defeats it. A QR code shown in person, or the paste field of an installed app, avoids the case. The Bluetooth "method confusion" attack is of the same class: the check values are sound, and the attacker works on the path through the user interface. In it, "the attacker must negotiate an NC procedure with one device and a PE procedure with the other" (Numeric Comparison and Passkey Entry; CERT/CC Vulnerability Note VU#534195 of 2020-05-18, read on 2026-12-06).
10. A contact can exist on one side only, in two cases. (a) A has activated, and B ends before it reads `sasOkA`: B's user cancels in the state *waiting*, or B does not open the app again before the pairing deadline. A then sees that contact as never online and can delete it. The waiting text of the SAS screen asks both people to keep the screen open until both devices show "Contact added", which closes the common case. (b) A's write of `sasOkA` lands, but A ends the pairing before it sees the write accepted: the acknowledgement is lost, and A's user cancels or the pairing deadline passes before A writes again. B may then have read `sasOkA` and activated. A write again finds A's own blob in the slot and lets A activate, because B does not delete the mailbox on success (step 8). So case (b) needs a lost acknowledgement and an A that does not try again before it ends.
11. Token co-presence is no proof of a peer, so the plan's condition, TURN "only when both peers are present on the token", stops only accidental requests. In relay mode `turn` or `both`, the limits of P3 bound the number of TURN credentials, not their cost. They are 5 credential requests per IP pseudonym and 60 s, a credential lifetime of 600 s, at most 10 new credentials in any 600 s for the whole service, and a budget of 200 credentials per UTC day ([decided item 9](#decided-items); the window: the owner's decision D9 of 2026-12-09). The server revokes a credential when its token loses its second holder, but an abuser that keeps both connections open is never revoked. Neither P3 nor this ADR limits the bandwidth of one credential; Cloudflare limits each allocation to about 50 to 100 Mbit/s, and whether one credential can open several allocations is unconfirmed. So the TURN bill has no confirmed upper bound. Only under two unconfirmed assumptions is it at most about 75 US dollars a day ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md#cloudflare-limits-and-prices), bullet "TURN has no spending limit"). The assumptions are that each credential serves one TURN client and that Cloudflare's throttle of a single client holds. TURN relays to any public address that the holder of a credential names, so an abuser can send traffic from Cloudflare addresses to third parties, which the bill may not show. The cost alarm and the kill switch of P7 stop the cost ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), condition 2). The alarm tells the owner, and the owner's kill switch stops new credentials. Credentials already issued expire at most 600 s later. In relay mode `ws` the server issues no credential, and this risk does not exist; the DO's request quota and, on Workers Paid, Cloudflare's spending limit for Durable Objects bound the relay instead ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md), "Relay mode: WebSocket relay or TURN").
12. Whoever controls the host, the DNS records or the TLS certificate of `<app origin>` can serve app code that reads every key. If P7 puts the DNS or the hosting of `<app origin>` into the owner's Cloudflare account, the account of the signalling operator is in the trusted code path too, and "trusted only for availability" then holds for the Worker and the TURN relay, not for that account.

## Decision

> In the context of an opt-in online mode in which browsers play over WebRTC, set up by a signalling server that must learn as little as possible, with identities that exist only as keys exchanged out of band,
> facing harvest-now-decrypt-later attackers, an untrusted signalling server, a DTLS layer that is not post-quantum, and browsers without X448 and Ed448 (and, in Safari, without ML-KEM and ML-DSA) in WebCrypto,
>
> we decided for an end-to-end layer of our own from two IETF composites, HKDF-SHA-512 and AES-256-GCM, implemented with `@noble` in every browser, as the decisions D1 to D15 in the table below define it,
> and against plain DTLS, home-made hybrid combiners, P-521 or X25519/Ed25519 as the classical half, ML-DSA-65, WebCrypto ML-KEM/ML-DSA where present, static KEM keys in the identity, passphrase-wrapped keys in v1, a ratchet of the pair secret, token co-presence as proof of a peer, and an optional SAS or a yes/no code comparison,
>
> to achieve confidentiality that holds while ML-KEM-1024 or X448 holds, authentication that holds while ML-DSA-87 or Ed448 holds, contacts that exist only after both people have compared codes, a server that sees only pseudonymous tokens and ciphertext, and outside test vectors for every primitive, for composite signature key derivation and verification, and for composite KEM key generation and decapsulation,
> accepting about 21 ms of CPU per handshake side on a desktop (phones unmeasured), 12,947 bytes per handshake, 300 ms of added delay per handshake reply, libraries without an independent audit of the pinned versions and without constant-time execution, keys that same-origin code and device backups can read, six typed digits per person and, for every pairing, a contact in person, by a voice or video call or in a chat of another app, a code check that a copy of the app at another origin defeats unless the people check the web address, and a server that still sees IP addresses and the co-presence graph.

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
| D9 | Invite link `<app URL>join/#i=v1.` with fingerprint and invite secret, removed from the address bar before any other script runs. On B's side the parsed invite stays only in memory until B has stored its pending pairing with the answer blob (step 2), and B never writes it to IndexedDB, `localStorage`, `sessionStorage` or a URL. Pairing through the mailbox with a KEM key per invite; the invitee's bundle and the confirmation encrypted under keys from the KEM secret; write capabilities for the confirmation, the SAS confirmations and deletion; a confirmation MAC; an SAS secret that the inviter commits to in the offer; five write-once slots; the mailbox lives 48 hours after its first write | [Invite link](#invite-link), [Pairing](#pairing-over-the-mailbox) |
| D10 | Presence: one 16-byte token per pair and UTC day; tokens of the neighbouring day only within 10 minutes of midnight; the set padded to a multiple of 8 with padding slots that follow the same midnight rule | [Pair keys and presence tokens](#pair-keys-and-presence-tokens) |
| D11 | Session: an SDP offer only after an accepted challenge or for a reconnect; ICE restarts with message types of their own, sent only by the initiator; three handshake messages inside the DataChannel, each reply sent no earlier than 300 ms after the message it answers (the minimum reply delay); records with implicit counters, hard limits, fail closed, every reconnect is a new handshake | [Signalling blobs](#signalling-blobs), [Session handshake](#session-handshake), [Records](#records-limits-and-close) |
| D12 | The online mode ships only from an origin that serves nothing else, not from the shared `<account>.github.io` | [Key storage](#key-storage) |
| D13 | A contact counts as online only after an encrypted ping and pong; co-presence on a token proves nothing and is no gate for TURN; at most one signalling connection per installation | [Presence confirmation](#presence-confirmation) |
| D14 | Every random input is a named parameter of a derandomized function; production wrappers draw it with `crypto.getRandomValues`; nothing replaces that source, not even in tests | [Randomness](#randomness) |
| D15 | Every pairing requires the SAS comparison. Each device shows one 6-digit code and asks its user to type the other device's code; the own code never passes and does not count, three wrong entries end the pairing. A's SAS screen asks for a check of B's web address. The SAS confirmations travel through the mailbox, B's first, then A's; each device stores every blob before it sends it, and B leaves the mailbox to expire after success. A device activates the contact only after its own code check and the peer's SAS confirmation; before that it subscribes no presence token, uses no signalling key and accepts no session for that peer. The pairing ends at the pairing deadline. Contacts carry no "verified" badge, because every contact has passed the comparison | [SAS comparison](#sas-comparison) |

## Why this suite

### Security level: what "more than 256 bits" buys

The owner asked for curves above 256 bits. The classical half of a hybrid has one job: it protects if ML-KEM or ML-DSA, or their young JavaScript implementation, turns out to be broken. A CRQC breaks every curve, whatever its size, so a larger curve adds nothing against quantum attackers. Against classical attackers, X25519 and Ed25519 (about 128-bit security) are already out of reach. The mainstream choice would therefore be ML-KEM-768 + X25519 (X-Wing), which Chrome's guidance recommends (from general knowledge; no Chrome source was re-read for this ADR).

The owner's choice still has a real, if small, value: Curve448 gives a margin against unexpected classical progress on elliptic curves, and the cost is low. Measured: X448 and Ed448 add about 5 ms per handshake side in Node.js. RFC 10073 and the composite KEM draft both define exactly the pairs ML-DSA-87 + Ed448 and ML-KEM-1024 + X448. This ADR keeps the owner's levels.

"Above 256 bits" refers to the curve size. X448 and Ed448 give about 224-bit classical security (RFC 7748, section 1). Only P-521 reaches about 256 bits; see [Alternatives](#alternatives) for why it is not chosen.

ML-KEM-1024 and ML-DSA-87 are category 5. Category 3 (ML-KEM-768, ML-DSA-65) would be enough here; NIST recommends ML-KEM-768 as the default parameter set of ML-KEM (FIPS 203, section 8; from general knowledge, not re-read for this ADR). The extra cost is about 500 bytes per KEM message and, measured, 36 % more signing time (12.3 against 9.0 ms median). This ADR keeps category 5, for three reasons. The owner asked for it. NSA's CNSA 2.0 suite pairs exactly ML-KEM-1024 with ML-DSA-87. And the margin protects against further progress in lattice cryptanalysis, which matters for HNDL data. Signatures need no HNDL margin for past sessions: a future forgery cannot reach back into a finished session. Future sessions are a different matter, because identities do not rotate: after a CRQC the ML-DSA key is the only authentication ([residual risk 4](#residual-risks)). ML-DSA-87 is kept for consistency, not for necessity.

### Signatures: Composite ML-DSA-87 + Ed448

D1 uses RFC 10073 (November 2026) exactly:

- `M' = Prefix ‖ Label ‖ len(ctx) ‖ ctx ‖ SHAKE256(M, 64 bytes)`, where `Prefix` is ASCII `CompositeAlgorithmSignatures2025` and `Label` is ASCII `COMPSIG-MLDSA87-Ed448-SHAKE256`. `ctx` is the application context of [Primitives](#primitives), and `len(ctx)` is its length as one unsigned byte. RFC 10073, section 3.2, step 2, says: "As in FIPS 204, len(ctx) is encoded as a single unsigned byte."
- `mldsaSig = ML-DSA-87.Sign(sk, M', ctx = Label)` and `tradSig = Ed448.Sign(sk, M')`, where Ed448 is pure Ed448 (RFC 8032, section 5.2) with `phflag` 0 and an empty context, never Ed448ph (`phflag` 1, which signs a SHAKE256 hash of the message). ML-DSA-87 receives `Label` as its context, never the application context, which enters only `M'`; RFC 10073, section 3.2, step 4, writes `ML-DSA.Sign( mldsaSK, M', mldsa_ctx=Label )`.
- Signature `mldsaSig ‖ tradSig` (4,627 + 114 = 4,741 bytes), public key `mldsaPK ‖ edPK` (2,592 + 57 = 2,649 bytes), private key `mldsaSeed ‖ edSK` (32 + 57 = 89 bytes).
- A signature is valid only if both parts verify.

A home-made "sign twice, concatenate" would work too. RFC 10073 adds what a home-made version would likely miss: the prefix and the label make a stripped part useless as a stand-alone signature (weak non-separability, RFC 10073 security considerations). The RFC also publishes test vectors. This ADR checked the RFC's vector `id-MLDSA87-Ed448-SHAKE256` with the pinned noble versions on 2026-12-06; its signature with context uses a context of 71 bytes (`web/src/online/crypto/vectors/composite.json`, field `ctx`, decoded on 2026-12-08), so its verification confirms the one-byte `len(ctx)`. Key derivation from the 89-byte private key matched; both the plain signature and the signature with context verified in both parts; a one-bit change of `M'` failed in both parts.

ML-DSA signing stays hedged: 32 fresh random bytes `rnd` per signature, as in noble's default. Hedged signing resists fault and timing attacks better than deterministic signing, and the protocol needs no reproducible signatures. The production code draws `rnd` itself and passes it to noble as `extraEntropy`; tests pass fixed values ([Randomness](#randomness)).

### Key agreement: Composite ML-KEM-1024 + X448 inside an HKDF key schedule

D2 uses `id-MLKEM1024-X448-SHA3-256` of `draft-ietf-lamps-pq-composite-kem-24` as the KEM:

- `ek = mlkemEK ‖ x448PK` (1,568 + 56 = 1,624 bytes); `dk = mlkemSeed ‖ x448SK` (64 + 56 = 120 bytes), the 64-byte ML-KEM seed `d ‖ z` first, as draft-24, section 4.2, serialises the private key ("output mlkemSeed || tradSK").
- `Encaps`: ML-KEM-1024 encapsulation to `mlkemEK` with the 32-byte message `m` of FIPS 203 (`ML-KEM.Encaps_internal(ek, m)`); a fresh X448 key pair `(e, E)` from a 56-byte secret `e`; `tradSS = X448(e, x448PK)`; `ct = mlkemCT ‖ E` (1,568 + 56 = 1,624 bytes). Draft-24, section 3.2, calls `ML-KEM.Encaps(mlkemPK)` and defines no derandomized form, so this ADR fixes that `m` is the only random input of the ML-KEM half. The OpenSSL option `hexikme` of `openssl pkeyutl -encap` takes this `m` for ML-KEM: with the same 32 bytes it gave ciphertexts byte-identical to noble's `ml_kem1024.encapsulate(publicKey, msg)` ([Layer C](#layer-c-protocol-vectors-from-an-independent-implementation)).
- `ss = SHA3-256(mlkemSS ‖ tradSS ‖ E ‖ x448PK ‖ "MLKEM1024-X448")`, 32 bytes.

P1 assembles this from noble's `ml_kem1024`, `x448` and `sha3_256`. It MUST NOT use noble's `hybrid.js`. Its `QSF` export has the same combiner (`ss0 ‖ ss1 ‖ ct1 ‖ pk1 ‖ label`), but its key generation expands a 32-byte seed with SHAKE256 (`combineKEMS(32, …, expandSeedXof(xof), …)` in `@noble/post-quantum` 0.7.1). The draft's private key is the 120-byte `mlkemSeed ‖ x448SK`, so a `QSF` key would fail the draft's vector.

This is the X-Wing style combiner ("QSF" in the draft), applied to ML-KEM-1024 and X448. It relies on the C2PRI property of ML-KEM for not hashing the ML-KEM ciphertext; the draft gives the analysis. The protocol's key schedule then binds more than the combiner needs. HKDF-SHA-512 takes `ss` as input keying material and the PSK as salt, and every derived key carries a SHA-512 hash of the full transcript in its info string. That transcript holds both complete composite public keys and ciphertexts, both fingerprints, both DTLS fingerprints and both nonces. So the plan's requirement, a "KDF over both shared secrets plus the transcript", holds in two steps: SHA3-256 over both secrets, then HKDF over that output and the transcript.

The alternative is TLS style: feed `mlkemSS ‖ tradSS` directly into HKDF. It is as strong under the usual assumptions. The composite wins on testability: the draft publishes vectors, so the hybrid KEM is tested against an outside source before the key schedule is. This ADR checked the draft's vector `id-MLKEM1024-X448-SHA3-256` with noble on 2026-12-06: `ek` from the seed matched, and the decapsulated and combined secret matched `k`. Draft-24 is in the RFC Editor queue; P1 checks whether an RFC number exists and whether anything changed (see [When to revisit](#when-to-revisit)).

### AEAD, hash, fingerprint

- **AES-256-GCM** (D3) is the only AEAD in WebCrypto in all three browser engines. WebCrypto runs it in native, constant-time code. With 256-bit keys, Grover's algorithm ([Terms](#terms)) leaves about 128 bits. ChaCha20-Poly1305 is defined only in the WICG draft of modern WebCrypto algorithms ([References](#references)), not in the W3C Web Cryptography API. These three statements come from general knowledge; no browser version was checked for this ADR. AES-GCM-SIV (RFC 8452, a mode that tolerates nonce reuse) is not in WebCrypto. The nonce rules of [Records](#records-limits-and-close) and [Conventions](#conventions) rule out reuse by construction instead.
- **SHA-512 and HKDF-SHA-512** (D4) come from WebCrypto in every engine and match category 5.
- **Fingerprint SHA-512/256** (D4), 32 bytes. Its job is second-preimage resistance: a server that wants to substitute a bundle must find another bundle with the same fingerprint. That costs about 2^256 classically and about 2^128 Grover evaluations, the same as an AES-256 key search, which defines category 5. Collision resistance (2^128) does not matter: only the owner of a bundle controls its content, and two bundles of one owner with the same fingerprint give that owner nothing. SHA-512/256 is a standard function with its own initial value, so there is no truncation rule to get wrong, and NIST ACVP publishes vectors for it (`SHA2-512-256-1.0`). WebCrypto lacks it; `@noble/hashes` provides `sha512_256`. A 64-byte fingerprint would fit the 300-byte link budget of [Invite link](#invite-link) as well but would add nothing that the threat model needs.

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

- The post-quantum half rests on an unaudited JavaScript library. The classical half rests on `@noble/curves`, whose last published independent audit of `ed448` and `montgomery` is one major line older than the pinned 2.4.0 (1.6.0, September 2024). The hybrid limits the damage: a bug that breaks ML-KEM or ML-DSA in noble leaves X448 or Ed448 standing, and the reverse also holds. A bug in both halves breaks the hybrid. This is still the strongest practical argument for the hybrid in this project.
- Correctness therefore rests on outside vectors (ACVP, Wycheproof, the RFCs, the composite vectors) and on OpenSSL 3.5.9, an independent implementation. This ADR compared OpenSSL 3.5.9 and noble with fixed seeds: deterministic ML-DSA-87 signatures with context and ML-KEM-1024 encapsulations were byte-identical. Vectors and cross-checks show correct outputs; they say nothing about side channels.
- Timing side channels are not ruled out, in either half. See residual risk 4.

### Cost

Measured on 2026-12-06 in Node.js 24.21.0 on an Apple M3 Max shared with other jobs (load average 3.6 to 6.1). Median of n runs after a warm-up, single-threaded, with the pinned versions. **These are desktop numbers, not phone numbers.** A phone CPU is slower by a factor that this ADR did not measure. P1 must measure in Safari on an iPhone and in Chrome on an Android phone, each a model released at least four years before the measurement, and record the models here; "the slowest measured phone" below means the slower of the two. The choice of models is decided by delegation 2026-12-06, revisit after the first tests.

| Operation | Median (ms) | n | Note |
|---|---|---|---|
| ML-KEM-1024 keygen / encaps / decaps | 0.41 / 0.48 / 0.47 | 200 each | |
| ML-DSA-87 keygen from seed | 2.70 | 100 | once per app start |
| ML-DSA-87 sign (hedged) | 12.26 | 200 | min 5.9, max 69.5 (rejection sampling: the signer discards a candidate signature that would leak key bits and tries again, so the time varies) |
| ML-DSA-87 verify | 3.09 | 200 | |
| ML-DSA-65 sign / verify | 9.02 / 2.01 | 200 each | for comparison only |
| Ed448 sign / verify | 0.73 / 2.15 | 200 each | |
| X448 keygen / shared secret | 0.50 / 1.98 | 200 each | |
| SHA-512/256 of 2,667 bytes (noble) | 0.026 | 500 | measured on an input of 2,667 bytes; the fingerprint input `PREFIX ‖ "fingerprint" ‖ bundle` has 2,687 bytes (25 + 11 + 2,651), which changes the time by about 1 % (inference, not measured) |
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
- Safari has no ML-KEM or ML-DSA in WebCrypto; Chrome has them in an origin trial only, and an origin trial ends. The blink-dev thread "Intent to Experiment: Algorithm Updates in WebCrypto" ([References](#references)) says that Firefox "is shipping anyway", without a version; this ADR found no Firefox release that confirms it. Two code paths would double the test matrix for a gain on some browsers.
- noble is fast enough ([Cost](#cost)).

Mixing implementations would be safe: FIPS 203 and FIPS 204 fix every byte of keys, ciphertexts and signatures, so a noble peer and a WebCrypto peer interoperate. Equality would be shown by running the same ACVP and composite vectors against both back ends. Revisit when all three browser engines ship ML-DSA in stable versions (see [When to revisit](#when-to-revisit)). A composite signature needs both halves, so one non-extractable half is enough. A script that copies the identity's bytes then lacks the ML-DSA key and cannot forge signatures later, even after a CRQC breaks Ed448. Ed448 need not move into WebCrypto for this. Two limits stay: a same-origin script can still *use* the key while it runs, and a copied browser profile still holds the bytes of a non-extractable key ([Key storage](#key-storage)).

The Worker does no protocol cryptography; it relays opaque blobs and compares the SHA-256 of a presented mailbox capability with a stored value, which is access control, not end-to-end cryptography. Its WebCrypto flag `webcrypto_modern_algorithms` (Cloudflare changelog of 2026-09-28) is therefore irrelevant to this ADR.

## Key storage

**Decision D8.** The identity private key (89 bytes), the pair secrets, the pending invite state and the pending pairings are stored as plain bytes in IndexedDB. There is no passphrase and no app lock in v1 ([decided item 3](#decided-items)). At opt-in the app calls `navigator.storage.persist()`. The identity belongs to one installation: no export, no backup, no sync between devices.

**Decision D12.** The online mode ships only from an origin that serves nothing else. The owner accepted this on 2026-12-06 ([decided item 1](#decided-items)). The concrete origin, written `<app origin>` in this repository, is chosen when P7 provisions it. Until then the online mode stays disabled.

Why the keys cannot be protected better:

- The keys are noble keys, that is, byte arrays in JavaScript. WebCrypto can make only its own keys non-extractable. No browser offers Ed448, and Safari offers no ML-DSA, as a WebCrypto key.
- Wrapping the bytes with a non-extractable WebCrypto AES key would protect almost nothing. Script in the origin can call `decrypt` with the stored `CryptoKey`. Malware that reads the browser profile finds both the wrapped bytes and the serialised `CryptoKey` in the same IndexedDB files.
- A passphrase would protect against a stolen unlocked device and a copied profile. One unlock with PBKDF2-SHA-512 and 210,000 iterations takes 41 ms (Node.js, desktop). noble argon2id takes 104 ms with 19 MiB and t = 2, and 542 ms with 64 MiB and t = 3. Phones are slower. The player would type the passphrase at every app start that goes online. For a casual game identity this cost outweighs the gain. Revisit if identities gain value, for example through ratings.

**The shared origin is the larger risk.** The app is deployed at `https://<account>.github.io/marble-lantern/`. That origin also serves the account's user site and every other project site of the account. They all share IndexedDB and `localStorage`. A service worker registered by one of them with scope `/` can intercept requests of all the others. Any page on any of those sites, or an XSS in one of them, could therefore read or use the keys. D12 removes this. It also changes the URL of the offline app, so `localStorage` settings stay behind at the old origin; the owner accepted that loss for the demo ([decided item 1](#decided-items)).

**What the player loses on clearing site data:** the identity, all contacts and pair secrets, pending invites and pending pairings. Contacts then see the old identity as never online. Pairing again creates a new identity with a new fingerprint. The same person on a phone and a laptop has two identities, and a contact sees two entries.

**Backups and copied profiles.** Operating-system backups, such as macOS Time Machine, iOS and Android device backups and managed endpoint backups, may include the browser's IndexedDB files. The 89-byte identity key and every pair secret then sit in the backup as plain bytes for as long as the backup is kept, often years and often in a cloud. Whoever obtains such a backup can act as the player to every contact and compute every pair's presence tokens; v1 can neither detect nor revoke this. P1 checks whether these backups include the browser's IndexedDB, and records the result in this ADR: on Windows, Chrome and Edge with Windows Backup to OneDrive; on macOS, Safari and Chrome with Time Machine; on iOS, Safari and the Home Screen app with iCloud Backup; on Android, Chrome with the Google backup of the device. The consent text names the risk; [ADR 0007](0007-online-consent-and-privacy-notice.md), "Consent, privacy notice and user controls of the online mode", specifies it, and P6 shows it ([decided item 10](#decided-items)). The remedy is "reset online identity". It creates a new identity and a new installation secret and deletes the contacts with their pair secrets, the pending invites, the pending pairings and the seen-set; [ADR 0007](0007-online-consent-and-privacy-notice.md), "Controls", row "Reset online identity", lists what it keeps. The player then pairs again. Because v1 has no revocation, the player must also ask each contact to delete the old entry. ADR 0007 specifies the reset as a control of its own, next to "delete all online data"; turning the online mode off keeps the local data unless the player deletes it. Only a passphrase would protect a backup ([When to revisit](#when-to-revisit)).

**Eviction.** Browsers may evict IndexedDB under storage pressure. Safari also deletes all script-writable storage of a site after seven days of Safari use without interaction with that site. Home Screen web apps keep their own counter (WebKit blog, "Full Third-Party Cookie Blocking and More", 2020-03-24). WebKit grants `persist()` by heuristics, for example when the site runs as a Home Screen web app (WebKit blog, "Updates to Storage Policy", 2023-08-10). On iOS the online mode therefore recommends installing the app to the Home Screen. While it runs in a Safari tab, it shows a warning that Safari may delete the online identity and the contacts after seven days without a visit ([decided item 8](#decided-items)). Whether the 2020 rule still holds in current iOS was not re-verified.

**Origin:**

- the owner's requirement of hybrid post-quantum keys;
- the plan (IndexedDB, identity per installation);
- measurements of 2026-12-06 in this ADR;
- the GitHub Pages deployment named in `docs/web-ui.md`;
- the backup paragraph: review of 2026-12-06 ([Decision log](#decision-log));
- own origin, no app lock, the iOS warning and the backup notice: the owner's decisions of 2026-12-06 ([Decided items](#decided-items)).
**Rationale:** without an origin of its own, all other protection is moot. A passphrase costs every online start of a game. Naming the backup risk and offering a reset is the most v1 can do without a passphrase.
**Limits:** applies to v1. A passphrase option, export, several devices and revocation need a new ADR. D12 moves only the network build: a Cloudflare Worker serves it at `<app origin>`. The offline build stays on `<account>.github.io/marble-lantern/`. It stores no secrets, so D12 does not require an origin of its own for it (owner decision of 2026-12-19, [runbook](../online-deploy-runbook.md#open-decisions), item 16). A build served from `<account>.github.io` MUST NOT contain the online mode. Since commit `ba8cde9` of 2026-12-16, `scripts/web/build.zsh` enforces part of this: a build with a signal URL fails unless `BASE_PATH` is exactly `/` and the signal URL is `wss:` (`web/tooling/online-build-check.ts`). The check sees the build's inputs, not the serving host, so a build with `BASE_PATH=/` deployed to the root of `<account>.github.io` still passes. Since commit `e644274` of 2026-12-18, the consent gate covers that case at run time: it refuses to go online on `github.io` hosts ([web UI](../web-ui.md#offline-build)).

## Where this ADR departs from the plan

1. **No static KEM key in the identity** ([D5](#no-long-term-kem-key-no-separate-id)). The plan had one; nothing needs it.
2. **No separate 128-bit ID.** The fingerprint is the ID. The invite carries no ID; the mailbox ID is derived from the invite secret.
3. **IETF composites instead of own combiners** (D1, D2). The plan described the combiners in its own words; the composites give the same properties plus outside test vectors.
4. **Presence at midnight.** The plan rotates the token every UTC day and says nothing about midnight. Accepting the tokens of the previous, the current and the next day is right for incoming relayed blobs ([Pair keys and presence tokens](#pair-keys-and-presence-tokens), "Incoming blobs"). If a client also subscribed to all three tokens all day, consecutive days would share two tokens per contact, and anyone who sees only tokens could chain all days. Subscriptions therefore hold the neighbouring day's token only within 10 minutes of midnight (D10).
5. **What rotation achieves.** The plan says rotation "limits linkability". It does so only against an observer who sees tokens without IP addresses or connection identity. The server operator sees IP addresses, so rotation does not protect against the operator (residual risk 1).
6. **Signalling without forward secrecy.** The plan encrypts SDP and ICE end to end, which this ADR keeps. These blobs use keys from the pair secret, so they have no forward secrecy (residual risk 2). Moving the handshake before the SDP exchange would fix this, at the cost of more and larger relayed messages; a ratchet of the pair secret would limit it, at the cost of state that can fall out of step. See [Alternatives](#alternatives).
7. **Own origin** (D12). The plan did not cover the shared `github.io` origin.
8. **Invite path.** The plan put the invite into the fragment of the app URL (`#i=v1.`). This ADR keeps the fragment but moves it under its own path, `<app URL>join/#i=v1.…`. A service worker of an older build serves the cached app shell for the app URL, and that shell would neither parse nor remove the invite ([Invite link](#invite-link)).
9. **TURN gate.** The plan issues TURN credentials "only when both peers are present on the token". Co-presence on a token proves nothing: the second connection can be a stale socket, another tab or a stranger. This ADR does not count it as protection of the TURN bill (D13, residual risk 11).
10. **Presence needs a proof.** The plan shows a contact as online when both are on the token. This ADR requires an encrypted ping and pong first, and at most one signalling connection per installation (D13).
11. **Required code comparison** (D15). The plan stores a contact when the key exchange ends. This ADR stores it only after both people have typed each other's code, as the owner decided on 2026-12-06. The human step can take hours, so the mailbox lives 48 hours after its first write instead of the plan's 24 hours.

Two further findings affect later phases:

- **iOS storage separation.** On iOS a Home Screen web app does not share storage with Safari (not re-verified for this ADR). A QR code scanned with the camera opens Safari, not the installed app. The installed app therefore needs a field to paste an invite (P2, P6).
- **Test vectors.** The plan lists "NIST ACVP vectors for ML-KEM-1024 and ML-DSA-87, RFC 7748/8032 for X448/Ed448". RFC 5869 has no HKDF-SHA-512 test cases, only SHA-256 and SHA-1, so [Test plan](#test-plan) adds Wycheproof and further ACVP vectors.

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
- `seal(root, label, ctx, header, extraAad, body)` is the only production function that encrypts a blob under a salted key. It draws `salt = random(32)` itself, derives `k = KDF(root, salt, label, ctx, 32)` and returns the blob `header ‖ salt ‖ AEAD(k, 00 × 12, body, header ‖ salt ‖ extraAad)`. It accepts no salt and no key, and it caches no key. Its derandomized form `sealDerand(…, salt)` is for tests and the vector generator of [Layer C](#layer-c-protocol-vectors-from-an-independent-implementation) only ([Randomness](#randomness)). The mailbox and signalling blobs below are `seal` outputs with a 2-byte header.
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

**Decision D14.** Every value that the protocol draws at random is a named parameter of a derandomized function. Tests and the generator of [Layer C](#layer-c-protocol-vectors-from-an-independent-implementation) call only these functions, with the values that the vector file `web/src/online/crypto/vectors/protocol-v1.json` lists by name and call. The production wrappers call `random(n)` for each value and pass it. No code replaces `crypto.getRandomValues`, `globalThis.crypto` or a library's random source, in production or in tests, and no module exports a setter for randomness.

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

A creates an invite with `inviteSecret = random(32)` and shows the link `<app URL>join/#i=v1.<base64url(fp_A ‖ inviteSecret)>`, where `<app URL>` ends with `/`. The payload is 64 bytes, 86 characters; `join/#i=v1.` plus the payload is 97 characters. With an app URL of at most 55 characters, the whole link is at most 152 bytes, which is what a QR code of version 8 at error correction level M holds in byte mode. This ADR caps the link at 300 bytes (its own choice), which allows an app URL of up to 203 characters; a longer link than 152 bytes needs a QR code of a higher version.

The parser MUST accept only this form: the exact prefix `v1.`, then 86 base64url characters without padding that decode to 64 bytes. The encoding MUST be canonical: encoding the 64 bytes again gives the same 86 characters, so a last character with unused bits set is rejected. Everything else is "invalid invite". The app parses the link before consent and sends nothing until the user has opted in.

**Share text (P2).** When A shares a link, the text next to it MUST name `<app origin>` in plain words and MUST say that someone who already has the app pastes the link into the app's paste field. Reference wording: "This invite opens the game at <app origin>. If you already have the app, paste the link into it." The paste field reads only the `#i=v1.…` part of a pasted link, so the installed app runs the pairing whatever origin the link names. Limit: an attacker who can rewrite the link can also rewrite this text. The text helps against an attacker that rewrites only the link, and it tells a careful invitee which address to expect.

**The invite page.** The URL path `join/` under `<app URL>` is a page of its own (`join/index.html` in the built site, planned for P2), not the app shell at the scope root. A service worker of an older build sends a navigation to a path that it does not know to the network: `routeRequest` in `web/src/pwa/sw-core.ts` serves the cached shell only for the scope root and `index.html`. So no older build can load a shell that ignores the invite. The service worker of the online build MUST also send `join/` to the network. The first script of the page, inline in `<head>` and allowed by its hash in the CSP, MUST copy `location.hash` into a variable and remove it with `history.replaceState(null, "", location.pathname)` before any other script or resource loads. Browsers never send the fragment to a server or in a `Referer` header. Later fragment changes: the page acts on a `hashchange` only when the new fragment starts with `#i=`; any other fragment is ignored: the script neither takes it out of the address bar nor announces it, so the shown invite stays, and links to the privacy notice open the app's page in a new tab (commit `a5645eb` of 2026-12-16; [UI spec](../plans/2026-12-15-online-ui.spec.md), flow 5).

A parsed invite stays in memory only, until the user has opted in and B has stored its pending pairing with the answer blob (step 2), or until the pairing has failed before that. The app MUST NOT write it to IndexedDB, `localStorage`, `sessionStorage` or a URL. If the user leaves the page before B has stored its pending pairing, the invite is gone and the user opens the link again. From then on, B's pending pairing in IndexedDB holds everything B needs, including the answer blob for a retry, and it holds no invite secret, so the answer write and the SAS comparison survive a closed page. An invite pasted into the paste field of the installed iOS app (P2, P6) follows the same rules.

Derived values (both A and B):

- `mailboxId = KDF(inviteSecret, "", "mailbox id", "", 32)`, sent to the server as base64url (43 characters).
- `expiresAt = createdAt + 86,400,000` (24 hours), chosen by A, where `createdAt` is the time of A's device clock (Unix milliseconds) when A creates the invite in step 1. B accepts the offer only until then, plus 300 s for clock skew (step 2).
- `deadline = expiresAt + 86,400,000` (48 hours after `createdAt`), the pairing deadline. Each side computes it from `expiresAt` and checks it with its own clock.

### Pairing over the mailbox

The mailbox has five write-once slots per `mailboxId`: `offer`, `answer`, `confirm`, `sasOkB` and `sasOkA`. The server enforces these rules and never parses a blob:

| Request | Accepted only if | Effect |
|---|---|---|
| Write `offer`, with `vA = SHA-256(capA)` | the slot is empty | stores the blob and `vA` |
| Write `answer`, with `vB = SHA-256(capB)` | an offer exists and the slot is empty | stores the blob and `vB` |
| Write `confirm`, with `capA` | an answer exists, the slot is empty and `SHA-256(capA) = vA` | stores the blob |
| Write `sasOkB`, with `capB` | a confirmation exists, the slot is empty and `SHA-256(capB) = vB` | stores the blob |
| Write `sasOkA`, with `capA` | `sasOkB` exists, the slot is empty and `SHA-256(capA) = vA` | stores the blob |
| Delete, with `capA` | `SHA-256(capA) = vA`; a capability that matches `vB` is refused | deletes the whole mailbox |
| Read | always | returns the blobs present, never `vA` or `vB` |

The server deletes a mailbox on a request with `capA`. Only the inviter can delete: whoever writes the answer chooses `vB`, so the server cannot tell the invitee from a holder of the link that answered first, and a delete with `capB` would let such a holder delete the mailbox (owner's decision of 2026-12-08). Otherwise the server stops serving the mailbox 48 hours after the first write, so a read or write then finds it gone, and deletes it from storage at most 1 hour later. SHA-256 suffices for the verifiers: each capability is 32 random bytes, so finding it from its hash is a preimage search.

**Writes and retries.** A device seals each blob that it writes exactly once. Before the first send, it stores the blob in IndexedDB, in the same transaction as the state that the blob belongs to. The offer belongs to A's invite state and the answer to B's pending pairing. The confirmation and each SAS confirmation belong to the pending pairing of their writer. The blob stays part of that state until the state ends. The device retries a failed write with these stored bytes until the pairing deadline. It never seals the same blob again, also not after a reload. It keeps the fact that a write was accepted in memory only. So after a reload it writes each stored blob of the current state again. If the server refuses a write because the slot is filled, the device reads the slot. If the slot holds the device's own blob byte for byte, the write counts as accepted: an earlier attempt succeeded and its acknowledgement was lost. A refusal is *final* in three cases only: the slot holds another blob than the device's own, the mailbox is gone, or the server finds that the presented capability does not match. A final refusal ends the pairing as the steps below say. Every other refusal is a failed write that the device retries with the stored bytes, for example a rate limit of P3, a report of a malformed request, a server error or a lost connection.

Each blob is a `seal` output ([Conventions](#conventions)) with `header = u8(0x01) ‖ u8(kind)` and `extraAad = mailboxId`:

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | version `0x01` |
| 1 | 1 | kind: `0x41` offer, `0x42` answer, `0x43` confirm, `0x44` `sasOkB`, `0x45` `sasOkA` |
| 2 | 32 | `salt` |
| 34 | n + 16 | `AEAD(k, 00 × 12, body, blob[0..34) ‖ mailboxId)` |

| Kind | Key `k` |
|---|---|
| offer | `KDF(inviteSecret, salt, "offer key", mailboxId, 32)` |
| answer | `KDF(inviteSecret, salt, "answer key", mailboxId, 32)` |
| confirm | `KDF(ss, salt, "confirm key", mailboxId ‖ TP, 32)` |
| `sasOkB`, `sasOkA` | `KDF(ss, salt, "sas ok key", mailboxId ‖ TP, 32)`; the kind byte in the AAD separates the two |

Only the offer and the outer layer of the answer use keys from the invite secret. The invitee's bundle, its signature, the confirmation and the two SAS confirmations use keys from the KEM secret `ss`, which a holder of the link cannot compute.

**Step 1, A (offer).** A draws `inviteKemSeed = random(120)`, `n_A = random(32)` and `capA = random(32)`, runs `(ek_inv, dk_inv) = CompKEM.KeyGen(inviteKemSeed)` and computes the SAS commitment `c_A = H(PREFIX ‖ "sas commit" ‖ n_A)`. A stores the pairing name that its user typed for the invite, `inviteSecret`, `inviteKemSeed`, `n_A`, `capA`, `expiresAt` and the offer blob, and then writes the offer with `SHA-256(capA)`. A shows the QR code or link only after the server has accepted the offer.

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
- `sasOkKey = KDF(ss, inviteSecret, "pair sas ok", TP, 64)`

The answer body has two layers. The outer layer, under the `answer` key from the invite secret, carries `ct_B`. The inner layer, under `kBody` from `ss`, carries the bundle and the signature. `kBody` encrypts exactly one message, so it uses the all-zero nonce ([Conventions](#conventions), nonce rule).

| Offset | Size | Answer body field |
|---|---|---|
| 0 | 1,624 | `ct_B` |
| 1,624 | 7,408 | `AEAD(kBody, 00 × 12, bundle_B ‖ sig_B, "")`: 2,651 + 4,741 bytes and the 16-byte tag; the AAD is empty |
| | 9,032 | total; blob 9,082 |

B stores a pending pairing with the pairing name that its user typed for the inviter, `fp_A`, `bundle_A`, `mailboxId`, `expiresAt`, `ss`, `TP`, `c_A`, `pairSecret`, `confirmKey`, `sasOkKey`, `capB` and the answer blob, and forgets the invite. B keys the pending pairing by `mailboxId` and stores it under the Web Lock of that pairing ([Stored state across tabs](#sas-comparison)). If a pending pairing with this `mailboxId` already exists, for example because a second tab or a second open of the same link got there first, B stores nothing, discards its own answer and from then on shows the stored pairing. Then B writes the stored answer with `SHA-256(capB)`. If the slot holds another blob than B's own, B shows "invite already used" and deletes its pending pairing. If the mailbox is gone, B deletes its pending pairing and shows "invalid or expired invite". B retries every other refusal as "Writes and retries" says. A pending pairing is not a contact ([D15](#sas-comparison)). If B already has a contact with `fp_A`, that contact stays unchanged unless B activates the new pairing (step 8).

**Step 3, A (confirm).** A reads the answer and MUST, in this order, fail on: AEAD failure of the outer layer; a body length other than 9,032; an exception from `ss = CompKEM.Decaps(dk_inv, ct_B)`; AEAD failure of the inner layer under `kBody`; an invalid `bundle_B`; `fp_B = fp_A`; `sig_B` invalid over the `TP` that A computes. Then A derives `pairSecret`, `confirmKey` and `sasOkKey` as B did, seals the confirmation, stores it as the paragraph below the table says, and writes it with `capA`:

| Offset | Size | Confirm body field |
|---|---|---|
| 0 | 32 | `n_A` |
| 32 | 64 | `MAC(confirmKey, TP ‖ n_A)` |
| | 96 | total; blob 146 |

Before the first send, A computes both codes (paragraph "SAS" below). In one IndexedDB transaction it stores a pending pairing with the pairing name, `fp_B`, `bundle_B`, `mailboxId`, the pairing deadline, `ss`, `TP`, `pairSecret`, `sasOkKey`, `capA`, `sas_A`, `sas_B`, a counter of wrong entries at 0 and the confirmation blob. In the same transaction it deletes the invite state with `inviteSecret`, `inviteKemSeed` and `n_A`; it keeps `confirmKey` in memory only and then forgets it. A stores no contact in step 3. A then writes the confirmation with the retry rule of "Writes and retries" above. A enters the state *comparing*, shows its code and accepts entries only when the server has accepted the confirmation, or has refused it because the slot holds A's own blob byte for byte. On a final refusal ("Writes and retries"), A ends the pairing ([Abort](#sas-comparison)). A failed check in step 3 ends the pairing before A stores a pending pairing: A deletes the mailbox with `capA`, deletes the invite state and shows "pairing failed", as [Abort](#sas-comparison) defines.

**Step 4, B (finish).** B reads the confirmation, derives its key from the stored `ss` and `TP`, and MUST, in this order, fail on: AEAD failure; a body length other than 96; a failed MAC check; `H(PREFIX ‖ "sas commit" ‖ n_A) ≠ c_A`. Success: B computes both codes, adds `sas_A`, `sas_B` and a counter of wrong entries at 0 to the pending pairing, deletes `n_A`, `c_A` and `confirmKey`, and starts the SAS comparison. B stores no contact in step 4, keeps the mailbox and no longer needs the answer blob. Failure: B ends the pairing ([Abort](#sas-comparison)). If the pairing deadline passes, or the mailbox is gone, before a valid confirmation arrives, B ends the pairing the same way.

**SAS.** Both sides compute `s = MAC(n_A, PREFIX ‖ "sas" ‖ TP)` and two codes from it: `sas_A = be64(s[0..8)) mod 1,000,000` and `sas_B = be64(s[8..16)) mod 1,000,000`. Each code is shown as six digits with leading zeros, grouped `123 456`. Example, derived by hand from the definition: if bytes 0 to 7 of `s` are `FF FF FF FF FF FF FF FF`, `be64` gives 18,446,744,073,709,551,615 and `sas_A` is `551 615`; the same 8 bytes at offsets 8 to 15 give `sas_B` = `551 615`. A shows `sas_A` and B shows `sas_B` ([SAS comparison](#sas-comparison)).

**What a holder of the link can do.** It can read the offer and, if it writes first, answer it; even a garbage answer uses up the invite. A then shows "pairing failed" and deletes the mailbox. B shows "invite already used" if it writes before A has deleted the mailbox, and "invalid or expired invite" after that. When B has answered, the holder cannot read the answer, the confirmation or an SAS confirmation, and cannot write the confirmation or an SAS confirmation. In no case can it delete the mailbox, because only `capA` deletes. If it answered first, it chose `vB` itself and can write `sasOkB` after A's confirmation; it is then the invitee of that pairing, and the SAS comparison stops it ([D15](#sas-comparison)).

### SAS comparison

**Decision D15.** Every pairing requires the SAS comparison, by QR code as well as by link. A device activates a contact only after its own user has typed the code that the other device shows and the peer's SAS confirmation has verified; steps 5, 7 and 8 add the remaining conditions ([Terms](#terms), "Activation"). Before activation, the pairing is not a contact. The device subscribes no presence token of that pair, decrypts no signalling blob with its pair secret and accepts no session with the peer. Contacts carry no "verified" badge, because every contact has passed the comparison.

Each person needs a channel to the other person that the attacker of the invite channel cannot change: the same room, a voice or video call, or a chat in another app than the one that carried the link. To pass, the attacker must control both the invite channel and this channel. A text message over the channel that carried the link is no such channel ([residual risk 9](#residual-risks)). The SAS screen asks for one of these channels ([What the SAS screen says](#what-the-sas-screen-says)).

```mermaid
sequenceDiagram
  participant A as A (inviter)
  participant M as Mailbox
  participant B as B (invitee)
  A->>M: step 3: write confirm (capA)
  M-->>B: step 4: read confirm, check, compute sas_A, sas_B
  Note over A,B: step 5: A shows sas_A, B shows sas_B.<br/>Over a call or in person, each user types the other device's code
  B->>M: step 6: B's code check passed, write sasOkB (capB)
  M-->>A: step 7: read sasOkB, verify
  A->>M: step 7: A's code check passed and sasOkB verified, write sasOkA (capA)
  Note over A: server accepted sasOkA, or the slot holds A's own sasOkA: A activates contact B
  M-->>B: step 8: read sasOkA, verify
  Note over B: B activates contact A and stops reading
  Note over M: no delete on success: the mailbox expires 48 hours after its first write
```

**Step 5, both sides (code entry).** A shows `sas_A` and asks its user for `sas_B`; B shows `sas_B` and asks for `sas_A`. A device MUST NOT show, log or send the code it asks for, in any state, also not after a wrong entry. The SAS screen of P6 follows [What the SAS screen says](#what-the-sas-screen-says). The two users may type in either order and at any time before the pairing deadline. The device checks each entry against exactly one pending pairing: the one whose SAS screen the user opened. It never checks one entry against several pending pairings. It checks each entry in this order:

1. It removes every space (U+0020). If the rest is not exactly six ASCII digits, the entry is a format error: the device asks again and does not count it.
2. If the six digits equal the code that this device shows, the entry is the own code. If the expected code differs from it, the device shows text C6 of [What the SAS screen says](#what-the-sas-screen-says) and does not count the entry. If both codes of the pairing are equal (a probability of about 10^-6), the pairing cannot pass: the device ends it (Abort, below) and shows text C11, and the people make a new invite.
3. If the six digits equal the expected code, the code check has passed. The device stores that in the pending pairing and accepts no further entry.
4. Otherwise the entry is wrong. The device adds 1 to the counter of wrong entries and stores the counter before it answers the user. At 1 or 2 it shows text C7 with the number of tries left. At 3 it ends the pairing (Abort, below) and shows text C8.

A plain string comparison is enough here: the person who types sees "match" or "no match" anyway, so the timing tells nothing more. When the code check has passed and the device already has a contact with the peer's fingerprint, the device asks its user whether the new pairing replaces that contact. "No" ends the pairing (Abort). The device asks before it writes its SAS confirmation, so a "No" on either side ends the pairing before either side can activate.

**Step 6, B (B's SAS confirmation).** When B's code check has passed, B seals `sasOkB` once, stores it in its pending pairing and writes it with `capB`, with the retry rule of [Writes and retries](#pairing-over-the-mailbox). On a final refusal ([Writes and retries](#pairing-over-the-mailbox)), B ends the pairing (Abort).

**Step 7, A (A's SAS confirmation and activation).** A reads `sasOkB` at any time after step 3 and MUST, in this order, fail on: AEAD failure; a body length other than 64; a failed MAC check against the body defined below. A failure ends the pairing (Abort). When A's code check has passed and `sasOkB` has verified, in either order, A seals `sasOkA` once, stores it in its pending pairing and writes it with `capA`, with the same retry rule as B in step 6. A activates when the server has accepted `sasOkA`, or has refused it because the slot holds A's own blob byte for byte. A then stores contact B with `fp_B`, `bundle_B` and `pairSecret`. It replaces an existing contact B if its user agreed in step 5, and it deletes the rest of the pending pairing.

**Step 8, B (activation).** B reads `sasOkA` only after the server has accepted `sasOkB`. B MUST, in this order, fail on: AEAD failure; a body length other than 64; a failed MAC check. A failure ends the pairing (Abort). On success B activates: it stores contact A with `fp_A`, `bundle_A` and `pairSecret`, replaces an existing contact A if its user agreed in step 5, deletes the rest of the pending pairing and stops reading the mailbox. B MUST NOT delete the mailbox after success. A may still need the slot `sasOkA`: if the acknowledgement of its write was lost, A's next write is refused, and A activates only because it then finds its own blob in the slot. The server's 48-hour lifetime removes the mailbox.

**Stored state across tabs.** Several tabs of one installation can show the same pending pairing. Each step from step 2 to step 8 that stores or changes A's invite state or a pending pairing MUST hold a Web Lock while it works. The lock's name is `marble-lantern-pairing-` followed by the `mailboxId` in base64url. Under the lock, the step reads the stored pending pairing, computes the new state from it and stores that state. A copy that a tab loaded earlier MUST NOT be used. The stored state only moves forward. The counter of wrong entries never decreases. A passed code check and a verified peer confirmation are never undone. A stored blob never changes. A pairing that has ended is never stored again. The store refuses a write that breaks one of these rules. A step calls asynchronous WebCrypto functions, and an IndexedDB transaction cannot stay open across them; the lock can. (The IndexedDB specification ends a transaction that has no pending request; this comes from general knowledge and was not re-read for this ADR.)

**SAS confirmation.** Each SAS confirmation is a mailbox blob of kind `0x44` or `0x45` ([Pairing over the mailbox](#pairing-over-the-mailbox)) with a 64-byte body:

| Kind | Writer | Body (64 bytes) |
|---|---|---|
| `0x44` `sasOkB` | B, with `capB` | `MAC(sasOkKey, PREFIX ‖ "sas ok invitee" ‖ TP ‖ u32(sas_A) ‖ u32(sas_B))` |
| `0x45` `sasOkA` | A, with `capA` | `MAC(sasOkKey, PREFIX ‖ "sas ok inviter" ‖ TP ‖ u32(sas_A) ‖ u32(sas_B))` |

`u32(sas_A)` and `u32(sas_B)` encode the numeric value of each code, an integer from 0 to 999,999, as four bytes ([Conventions](#conventions)), not its six digits: the code shown as `001 845` gives `00 00 07 35`.

The blob is 2 + 32 + 64 + 16 = 114 bytes. The label names the writer's role, so a confirmation reflected to its writer does not verify as the peer's. `TP` binds it to this pairing, and the two codes bind it to the comparison that the user made. A device writes a confirmation only after its own code check has passed. A wrong entry or an abort produces no blob, so no peer and no server can read a "codes differ" message. `sasOkKey` and the blob key come from `ss`, so neither the server nor a holder of the link can write a valid SAS confirmation. A man in the middle holds `ss` of each pairing it runs and can write both. Against that attacker, the SAS confirmations only keep the two sides in step; the typed code check is the defence ([Security of the code check](#security-of-the-code-check)).

**Pairing states.** In every state of this table, the pairing is not a contact. Its only network traffic is mailbox reads, the writes named here and, on an Abort on A's side, one delete. "Accepted" in this table includes a refusal because the slot holds the device's own blob byte for byte. P4 reads the mailbox of an open invite (A) or a pending pairing (A or B) every 5 s while the invite screen (QR code or link) or the SAS screen of it is visible, and once at each activation of a tab for every open invite and every pending pairing (owner decision D8 of 2026-12-08: the app starts offline and goes online only on the user's tap); while "Show me online only in the lobby" of [ADR 0007](0007-online-consent-and-privacy-notice.md) is on, it makes that read when the app next connects. On each read A checks an open invite against `expiresAt` and the pairing deadline ("Deadline and lifetimes" below). Other reads, and the interval between retries of a failed write, are P4's choice, within the rate limits of P3.

| Side | State | Entered when | Writes | Leaves when |
|---|---|---|---|---|
| A | invite open | the server accepted the offer (step 1) | the confirmation, after a valid answer (step 3) | a valid answer and an accepted confirmation: *comparing*; a failure, a cancel by A's user, or no answer as described in "Deadline and lifetimes": discarded |
| A | comparing | the server accepted the confirmation (step 3) | `sasOkA`, once A's code check has passed and `sasOkB` has verified | the server accepted `sasOkA`: contact; Abort: discarded |
| B | answered | the server accepted the answer (step 2) | none | a valid confirmation: *comparing*; Abort: discarded |
| B | comparing | step 4 succeeded | `sasOkB`, once B's code check has passed | the server accepted `sasOkB`: *waiting*; Abort: discarded |
| B | waiting | the server accepted `sasOkB` | none | a valid `sasOkA`: contact; B does not delete the mailbox. Abort: discarded |

**Abort.** A device ends a pairing that has passed step 2 in each of these cases. On A's side, a pairing has passed step 2 as soon as A reads an answer in the mailbox.

- a failed check in steps 3 to 8, A's failed check of the answer in step 3 included;
- the third wrong entry, or an entry of the own code in a pairing whose two codes are equal (step 5);
- its user cancels, or declines to replace an existing contact;
- the pairing deadline passes;
- the mailbox is gone when the device reads or writes it;
- another final refusal of a write: the slot holds another blob, or the capability does not match ([Writes and retries](#pairing-over-the-mailbox)).

Abort has the same effect in every case:

1. A sends one delete of the mailbox with `capA`. If that request fails, the server's 48-hour lifetime removes the mailbox. B sends no delete, because the server accepts a delete only with `capA` ([Pairing over the mailbox](#pairing-over-the-mailbox)).
2. It deletes the pending pairing, or on A's side in step 3 the invite state, with every secret, both codes and its capability, and stores no contact. An existing contact with the peer's fingerprint stays unchanged.
3. It sends nothing else: no reason, no error code and no message to the peer.
4. After the third wrong entry it MUST show text C8 ("The codes did not match …"), because its own user made the entries. In every other case it shows "pairing failed" (text C11).

B learns of A's abort only because the mailbox has gone; B then ends its own pairing the same way. A does not learn of B's abort: A's pairing ends when A's user cancels, at A's third wrong entry, or at the pairing deadline. The people are in contact during the comparison (text C2), so B's person can tell A's person. A mailbox is gone only when A has deleted it, or at the end of its 48-hour lifetime, because no side deletes it on success. So both sides discard everything, and neither learns why the other ended. The design fails closed: no path through the state table leads to a contact without both a passed code check and a verified SAS confirmation of the peer. A contact on one side only remains possible in the two cases of residual risk 10.

**Deadline and lifetimes.**

- A keeps the invite state until it has processed an answer. A discards the invite and deletes the mailbox with `capA` in three cases: the open invite is older than 24 hours by A's clock; the pairing deadline has passed when A checks it at app start or at a read; or A's user cancels the open invite.
- **Invite age (owner decision R16 of 2026-12-18).** From `now > expiresAt` on, A ends an open invite whenever it checks it: when it loads the invite, at a read of the mailbox and when its timer fires. A ends it also when an answer waits in the mailbox, and does not process that answer. At `now = expiresAt` the invite still lives, and A processes a waiting answer. If A is offline, A deletes the mailbox at its next connection. A shows the state "Invite expired" with "Make a new invite" ([P6 spec](../plans/2026-12-15-online-ui.spec.md#states-the-gallery-does-not-draw)). Before R16, A ended an open invite only when a read after `expiresAt + 300,000` found no answer, and it took an answer that arrived later.
- B keeps its window of 300 s for clock skew (step 2). An answer that B writes after A's `expiresAt` is therefore never processed. A has ended the invite, or ends it at its next check, and deletes the mailbox; B then finds the mailbox gone and ends its pending pairing.
- Each side ends a pending pairing at the pairing deadline (Abort). It checks the deadline whenever it loads or uses the pending pairing, also at app start, so a closed app does not keep a pairing alive.
- The server stops serving the mailbox 48 hours after its first write. A writes the offer after `createdAt`, so the mailbox lives at least until the pairing deadline as A's clock counts it. B's clock may be up to 300 s off; if the server deletes the mailbox before B's deadline, B finds it gone and ends the pairing.
- A processes an answer only until `expiresAt`, so at least 24 hours lie between the last answer that A takes and the deadline. The code comparison gets that time, less the time until A reads the answer and writes the confirmation. The people can therefore arrange a call hours later. The last device to finish must still be opened before the deadline; the waiting text of the SAS screen asks both people to keep the screen open until both devices show "Contact added".

**Why the code check works.** Each device decides on a code that came through the people, so a man in the middle passes one side only by chance; [Why the SAS comparison works this way](#why-the-sas-comparison-works-this-way) gives the argument, the bound and the choice of typed codes over a yes/no button.

**Origin:** the owner's decision of 2026-12-06: the SAS is required for every pairing, with no skipping and no "verified" badge, and the design shall resist a rubber-stamp click. The commitment `c_A`: review finding R1 of 2026-12-06. Two typed codes, three tries, the two SAS confirmations, their order, the five slots, the 48-hour mailbox lifetime and the pairing deadline: this ADR, 2026-12-06, decided by delegation 2026-12-06, revisit after the first tests. The attack reviews of 2026-12-06 (findings R16 to R28, [Decision log](#decision-log)) gave the own-code answer, the bound of three distinct values, the stored blobs, the lock across tabs, one pending pairing per entry and no delete on success. Their fixes were decided by delegation 2026-12-06, revisit after the first tests. That only A deletes the mailbox on an abort is the owner's decision of 2026-12-08 (only `capA` deletes). That A refuses an invite older than 24 hours is the owner's decision R16 of 2026-12-18: "server sollte sie irgendwann aufräumen, ausstellender client nach mehr als 24h ablehnen" (the server should clean them up eventually; the issuing client rejects after more than 24 h). The boundary `now > expiresAt` on A's clock is a proposal of the help spec, "Other documents that must follow"; commit `a43920f` built it. The studies: the SOUPS 2009 and SOUPS 2010 papers on pairing methods ([References](#references)).
**Rationale:** each device decides on evidence that came through the people, not through the network, so a man in the middle must win a draw of at most about three in a million per side. A device that never shows the code it asks for, and never accepts its own code, cannot be passed by a click or by copying its own screen. The SAS confirmations make both sides activate together, so neither side shows a contact that the other side has refused. Stored blobs and a mailbox that stays after success let a device finish after a lost acknowledgement or a reload. A mailbox that lives 48 hours lets the people arrange a call.
**Limits:** the code check protects only if the people pass codes over a channel that the attacker of the link cannot change; the app asks for that but cannot check it. If the people know each other only through the person who passed the link, no channel between them is independent of that person. A user who takes the code from the wrong person, or an attacker who controls the call, defeats the check. So does a copy of the app at another origin, unless the people check the web address ([residual risk 9](#residual-risks)). An honest pairing in which both codes are equal (about 10^-6) cannot pass and must be repeated. The rule covers two-player pairing in protocol version 1; the three-player mode introduces players who are not contacts and needs its own rule ([When to revisit](#when-to-revisit)).

### What the SAS screen says

P6 builds the SAS screen to these rules. They apply to every pairing on both devices. The English texts are reference wording; P6 writes the German and English texts with the same content. `<name>` is the pairing name, and `<app origin>` the origin of [D12](#key-storage).

**Content.**

| # | When | Device | Reference wording | Rule |
|---|---|---|---|---|
| C1 | the SAS screen opens | both | "Compare codes with <name>." Then the own code, grouped `123 456`, with the label "Your code: read it to <name> digit by digit." Then the field with the label "Code on <name>'s device:" | MUST |
| C2 | the SAS screen opens | both | "Do this in person, on a voice or video call, or in a chat in another app than the one that carried the invite. Never in that same chat." | MUST be visible without a tap |
| C3 | the SAS screen opens | A | "Ask <name> to read out the web address at the top of their browser, letter by letter. It must be <app origin>. If it is different, cancel." It adds: "If <name> opened the invite in the installed app, there is no address to read." | MUST be visible without a tap |
| C4 | the SAS screen opens in a browser tab, not in the installed app | B | "This page must come from <app origin>. Check the address at the top of your browser." | MUST |
| C5 | the SAS screen opens | both | "The codes are not secret. Anyone may hear them." | MUST; may sit behind a "Why?" disclosure, together with the reason for the comparison |
| C6 | an entry of the own code | both | "That is the code on your screen. Type the code that <name>'s device shows." | MUST; the entry does not count |
| C7 | a wrong entry, 1 or 2 | both | "This code does not match. Ask <name> to read their code again, digit by digit, and type it once more. If you typed exactly what you heard and it still does not match, someone may have changed the invite. <n> tries left." | MUST |
| C8 | the third wrong entry | both | "The codes did not match, so no contact was added. Someone may have changed the invite. Make a new invite and show it as a QR code in person, or send it in another app than before." | MUST, instead of "pairing failed" |
| C9 | the own code check has passed, and the device has not activated | both | "Code correct. Waiting for <name>'s device. Stay in contact with <name> and keep this screen open until both devices show Contact added." | MUST |
| C10 | the device has activated | both | "Contact added." | MUST |
| C11 | any other abort | both | "Pairing failed." | MUST ([Errors](#errors)) |

**Controls and markup.**

- The screen offers no copy, share or send control for the own code. The own code is not selectable text (`user-select: none`), not a link, and the page sets `<meta name="format-detection" content="telephone=no">`, so the browser does not turn the code into a phone link.
- The entry field is `type="text"` with `inputmode="numeric"` and `autocomplete="off"`, never `autocomplete="one-time-code"`. The app never pre-fills it. The field does not block paste, for accessibility, and the screen does not suggest it.
- The own code is shown unmasked and has no timeout until the pairing ends. The screen never says that the code is secret or must not be shared.
- The screen shows the pairing name next to the codes. It belongs to exactly one pending pairing; an entry is checked against that pairing only (step 5).
- A device detects the installed app with the media query `(display-mode: standalone)`; C4 appears only without it.

**Origin:** findings R16, R23, R24, R25, R26 and R27 of the attack reviews of 2026-12-06 ([Decision log](#decision-log)). RFC 6189 (ZRTP, a key agreement for encrypted voice and video calls with a spoken SAS), read on 2026-12-06: its example alert in section 4.3.2 says about the code, "If it doesn't match, it indicates the presence of a wiretapper". Its section 7 says that the verbal comparison "can only be done with a real live human at the remote endpoint". The SOUPS 2009 paper for the labels of the two codes. The wording: this ADR, decided by delegation 2026-12-06, revisit after the first tests.
**Rationale:** the code check fails mostly through the path from one screen to the other person, not through the codes. A share control or a one-time-code field makes the unsafe channel the easy one. A message that explains a mismatch turns the one signal of an attack into an action. Only A's device is known to be genuine when the link may have been rewritten, so the address check must come from A's screen.
**Limits:** reading an address aloud does not catch a host name that sounds the same, and a person may skip the check. An attacker who can rewrite the link can also rewrite the share text. A determined user can still type the code into the invite chat; the app can only advise against it. The wording is untested; the first tests show whether people follow it without feeling overwhelmed.

### Pair keys and presence tokens

`pairCtx = min(fp_A, fp_B) ‖ max(fp_A, fp_B)`, compared byte by byte, 64 bytes. Both sides compute the same value whatever their role.

| Key | Derivation |
|---|---|
| Presence token of day d | `token(d) = KDF(pairSecret, "", "presence", pairCtx ‖ u32(d), 16)` |
| Signalling key of one blob | `KDF(pairSecret, salt, dir, pairCtx, 32)`, inside `seal`, where `dir` is `"signal low-high"` if the sender's fingerprint is `min(fp_A, fp_B)`, else `"signal high-low"`. The sender uses its own direction; the receiver decrypts with the peer's direction |
| Session PSK | `psk = KDF(pairSecret, "", "session psk", pairCtx, 64)` |
| Padding token of slot j and day d | `pad_j(d) = KDF(installSecret, "", "presence padding", u32(d) ‖ u16(j), 16)` |
| Connection ID of day d | `connId(d) = KDF(installSecret, "", "connection id", u32(d), 16)` |

**Subscription.** Let d be the current UTC day, t the time of day in UTC, and n the number of activated contacts whose tokens the client subscribes: every contact except those for which the player turned on "Hide my presence from this contact" ([ADR 0007](0007-online-consent-and-privacy-notice.md), "Controls"). A pending pairing has no token ([D15](#sas-comparison)). A contact left out of n has no subscribed token, so neither side sees the other online, and no blob that this contact relays on the pair's token reaches the player, a challenge included. The control "Show me online only in the lobby" of ADR 0007 does not change n; it decides when the app holds a signalling connection at all.

- If n = 0, the client subscribes to no token.
- Otherwise the client uses `T = 8 × ceil(n / 8)` slots: one per contact and `k = T − n` padding slots `j = 0, …, k − 1`; k is 0 when n is a multiple of 8. A padding slot acts as a virtual contact whose token of day d is `pad_j(d)`.
- For every slot the client subscribes to the slot's token of day d. If t ≥ 23:50:00.000, it also subscribes to the slot's token of day d + 1; if t < 00:10:00.000, also to that of day d − 1. Example: at 23:49:59.999 only day d; at 23:50:00.000 days d and d + 1; at 00:09:59.999 days d and d − 1; at 00:10:00.000 only day d.
- Nothing changes at 00:00:00.000: days d and d + 1 of the old day are days d − 1 and d of the new day. Real and padding tokens appear and disappear at the same instants, so the changes do not show which tokens are real.
- Examples: n = 8 gives T = 8 and k = 0, so 8 tokens, 16 within the midnight window. n = 100 gives T = 104 and k = 4, so 104 tokens, 208 within the window. The n = 100 case serves only as a test vector of the function, because v1 never subscribes that many tokens (next item).
- **Contact limit.** P3 allows at most 200 tokens per connection ([P3 spec](../plans/2026-12-06-signal-worker.spec.md), "Presence, relay and the 200-token limit"). Within the midnight window each slot needs two tokens, so 2T ≤ 200; T is a multiple of 8, so T ≤ 96, and an installation holds at most 96 contacts in v1. Open invites and pending pairings count toward the 96, because each can become a contact. At 96 the app creates no invite and answers no invite; it tells the user to delete a contact first, with a text that P6 writes.
- The client sorts the set bytewise and replaces its subscription when the set changes.

**Incoming blobs.** The client maps a token to a contact through a table of `token(d - 1)`, `token(d)` and `token(d + 1)` of every contact. The blob's decryption, not the token, decides whether the blob is accepted.

**Origin:** the plan (one token per pair and UTC day); the midnight window and the padding rule: review of 2026-12-06 ([Decision log](#decision-log), R5); padding to multiples of 8 and the contact limit of 96: decided by delegation 2026-12-06, revisit after the first tests ([decided item 7](#decided-items)).
**Rationale:** a token that only the two contacts can compute shows presence to contacts only; the midnight window keeps consecutive days from sharing tokens all day; padding hides the exact number of contacts; the limit of 96 keeps the set within the 200 tokens that P3 allows per connection.
**Limits:** the server still sees which tokens share one connection (residual risk 1). The rules cover two-player contacts in protocol version 1.

### Presence confirmation

**Decision D13.** The server tells a client when another connection holds one of its tokens. That is no proof of the contact. The other connection can be a stale socket of the same installation, another tab, or a stranger who knows or picks the token. A client therefore shows a contact C as online only after a presence probe:

1. The client probes C in two cases: when a `presence` frame of the server lists C's token under `on`, the reply to its own `subscribe` included; and when it accepts a ping from C while it does not show C online. To probe, it draws `probe = random(16)` and sends a ping, signalling type `0x09`, with `probe` in the `sessionId` field. The P3 server reports `on` only when a token gains its second holder ([P3 spec](../plans/2026-12-06-signal-worker.spec.md), "Server to client", frame `presence`). If a stale socket or a stranger already holds C's token, C's arrival produces no frame for the client; C itself gets `on` in its subscribe reply and pings, and that ping starts the client's probe.
2. A client that accepts a ping from C ([Signalling blobs](#signalling-blobs)) answers with a pong, type `0x0A`, that carries the same 16 bytes.
3. The pinging client accepts a pong only if its 16 bytes equal a probe that the client sent to C at most 30 s ago and that no earlier pong answered. Then it shows C online.
4. C counts as offline again when the server reports `off` for C's token, or when a new probe gets no valid pong within 30 s. A client sends a new probe before each challenge. While another connection keeps holding C's token, the server sends no `off` when C leaves, so C stays online on the client's screen until the next probe fails.

The direction keys separate the parties. The client's own other connection encrypts with the client's direction key, so its blobs fail to decrypt under the peer's direction key. It can neither answer a ping nor count as the contact. A stranger has no key at all. A pong that the server replays carries an old probe and is dropped.

**One connection per installation.** An installation MUST hold at most one signalling connection. The tab that holds an exclusive Web Lock (`navigator.locks.request("marble-lantern-online", …)`) opens the WebSocket, and only that tab sends requests to the server. Another tab of the installation does not connect. It sends each mailbox read or write to the lock holder over a BroadcastChannel and gets the server's reply back the same way; it still runs its pairing step under the Web Lock of that pairing ([SAS comparison](#sas-comparison), "Stored state across tabs"). It may also show the state that the lock holder sends. When the lock holder closes, another tab gets the lock and connects. The lock holder connects whenever the installation needs the server, also with 0 contacts, for example for the mailbox of an open invite or a pending pairing; it then subscribes no token. At connect the client sends `connId(d)`, and the server SHOULD close an older connection with the same ID (P3). The server learns nothing new from the ID, because the token set of a connection already links its reconnects within a day. A connection opened before midnight carries the previous day's ID and is not replaced. It ends when its WebSocket closes. P3 has no server keep-alive and closes an idle connection only when it holds no token ([P3 spec](../plans/2026-12-06-signal-worker.spec.md), "Connections"), so this ADR gives no bound for a half-open old connection that holds tokens.

**TURN.** Co-presence on a token is no gate for TURN credentials. The plan's condition "only when both peers are present on the token" (P3) MAY stay as a filter against accidental requests; P3 keeps it in the stricter form "a peer with another IP pseudonym". The limits of P3 bound the number of TURN credentials, not their cost. These limits are the per-IP rate limit, the 600-s credential lifetime and the daily budget of 200 credentials ([decided item 9](#decided-items)). The cost alarm and the kill switch of P7 stop the cost ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), condition 2; residual risk 11).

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
| 17 | 8 | `sentAt` (`u64`), the sender's clock when it seals the blob, for every type, pings and pongs included; the receiver checks it as the rules below say |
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

**Roles and glare.** Glare is the case in which both sides send an SDP offer at the same time. The initiator is the side that starts a game, by a challenge (P5) or by a reconnect. If a side has its own `0x01` pending and receives a `0x01` from the same contact, the side with the smaller fingerprint stays initiator; the other side drops its own attempt and answers. An unanswered `0x01` ends after 30 s.

**ICE restart.** Only I sends restart offers. I sends a `0x06` when the first path attempt fails or has not connected 8 s after I accepted the `0x02` (the plan's TURN fallback: "Only after a timeout (about 8 s) or a failure: fetch TURN credentials and run an ICE restart with TURN"), or when it receives a `0x08`. When R notices that the path has failed, R sends a `0x08`; it never starts a restart itself. R answers a `0x06` with a `0x07`. An unanswered `0x06` ends the session after 30 s. A restart keeps the peer connection, the DTLS association, the DataChannel and, once it has run, the handshake and its keys. Restarts do not count toward the daily limit of offers.

**Relay-only mode.** A side whose player turned on "Hide my IP address" ([ADR 0007](0007-online-consent-and-privacy-notice.md), "Controls") creates its peer connection with `iceTransportPolicy: 'relay'` and fetches TURN credentials before it sends its `0x01` or `0x02`. Its candidates then carry only relay addresses, and a restart keeps that policy, so it never tries a direct path. In relay mode `ws` or `both` it creates no peer connection at all and uses the WebSocket relay below.

**WebSocket relay.** In relay mode `ws` or `both`, a session can run over the room of its pair's token instead of a DataChannel ([P4 spec](../plans/2026-12-08-online-transport.spec.md), "WebSocket relay"). Each handshake message and each record then travels as the blob of one `app` frame, in send order; the DO forwards the frames of one sender in the order received and stores none ([P3 spec](../plans/2026-12-06-signal-worker.spec.md), "Relay mode and the WebSocket relay"). The handshake, its transcript and the records stay exactly as this section and the next two define them. A relay-only session on the WebSocket relay has no SDP: its `0x01` and `0x02` carry the *transport descriptor*, the line `marble-lantern-ws-relay/1` followed by the line `a=fingerprint:sha-256 ` and the SHA-256 digest of the ASCII text `marble-lantern/online/v1/ws-relay`, written as 32 bytes in upper-case hex separated by colons. `dtls_I` and `dtls_R` are then the encoding of that one line, by the rule of DTLS fingerprints below. A session that moves to the room in the fallback keeps the sets of its SDP texts. A session on the WebSocket relay sends no `0x03`, `0x04`, `0x06`, `0x07` or `0x08`. Because the descriptor enters `T0`, a side on a DataChannel and a side on the room cannot finish one handshake. The WebSocket relay needs no DTLS; the records are AEAD under the keys of the handshake, so the DO, like a TURN relay, sees only sizes and timing.

**DTLS fingerprints.** Each side takes the fingerprints from the SDP text as carried in the blob: `dtls_I` from the `0x01` offer, `dtls_R` from the `0x02` answer. Both sides therefore read identical text, and these two sets stay fixed for the whole session. Encoding: `u8(n) ‖ entry_1 ‖ … ‖ entry_n`, `entry = u8(len(alg)) ‖ alg ‖ u8(len(digest)) ‖ digest`, duplicates removed. The entries are sorted ascending by comparing their complete encodings byte by byte as unsigned values; for the three allowed names, which all have 7 bytes, this is the order by name and then by digest. `alg` is the hash name of the line, converted to lower case; the line may write the name in any letter case. The strings of the grammar of RFC 8122 in Augmented Backus-Naur Form (ABNF), such as `"sha-256"`, match without regard to case (RFC 5234, section 2.3: "ABNF strings are case insensitive"). `digest` is the decoded hex, upper or lower case. Every `a=fingerprint:` line counts, at session level and media level (syntax of RFC 8122). The side MUST fail if n = 0 or if any `alg` is not `sha-256` (32 bytes), `sha-384` (48) or `sha-512` (64). Every `0x06` MUST carry the set `dtls_I` and every `0x07` the set `dtls_R`; a different set ends the session.

### Session handshake

The DataChannel is reliable and ordered (browser defaults: no `maxRetransmits`, no `maxPacketLifeTime`). Each DataChannel message is one protocol message of at most 16,384 bytes. On the WebSocket relay, the blob of each `app` frame is one protocol message of at most 16,384 bytes; the frames of one side arrive in order, and a frame lost at a closed connection ends the session ([Signalling blobs](#signalling-blobs), "WebSocket relay").

**Context.** Both sides know the session ID, both fingerprints and both DTLS fingerprint sets from signalling, and the PSK from the pair:

`T0 = PREFIX ‖ "handshake" ‖ u8(version) ‖ u8(suite) ‖ u8(pskMode) ‖ sessionId ‖ fp_I ‖ fp_R ‖ dtls_I ‖ dtls_R`, with version `0x01` and suite `0x01`

`pskMode` is a local parameter of the handshake functions on both sides, not a message field: it enters only `T0`. In v1 it is `0x01` (pair PSK). A call with any other value MUST fail before the side sends a message. `0x02` is reserved for the three-player mode, which a later ADR defines.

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

**Minimum reply delay.** R MUST NOT send HELLO_R earlier than 300 ms after HELLO_I arrived, and I MUST NOT send FINISH_I earlier than 300 ms after HELLO_R arrived. This is a lower bound on the send time, not a timeout; the timeout of the whole handshake is the 15 s above. A remote observer then sees the delay instead of the signing time, as long as signing finishes within it. P1 measures signing on phones. If the largest of at least 1,000 signing times on the slowest measured phone ([Cost](#cost)) exceeds 150 ms, P1 raises both delays to twice that largest signing time and records it here.

### Records, limits and close

After the handshake every DataChannel message, or every `app` blob on the WebSocket relay, is a record:

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | version `0x01` |
| 1 | 1 | type `0x17` (sealed) |
| 2 | n + 16 | `AEAD(key_dir, nonce(dir, seq), inner, record[0..2))` |

- `key_dir` is `key_IR` for records from I to R and `key_RI` for records from R to I ([Key schedule](#session-handshake), step 10).
- `inner = u8(innerType) ‖ body`. `innerType` `0x01`: app message (format defined by P5); its body has 0 to 16,365 bytes, and the record layer passes an empty body on to P5 like any other. `0x02`: close; the body is exactly one reason byte: `0x00` normal, `0x01` record limit, `0x02` lifetime, `0x03` player left. A close record with another body length is a failure.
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

In signalling, a failure drops the blob. In pairing, a failure ends the pairing, and the device shows exactly one message, chosen by this table:

| Stage | Failure | Message |
|---|---|---|
| B, from reading the offer until the server has accepted B's answer (step 2) | the offer fails a check of step 2; there is no offer; the mailbox is gone | "invalid or expired invite" |
| B, step 2 | the answer slot holds another blob than B's own | "invite already used" |
| A from reading an answer (step 3), B after the server has accepted its answer | the third wrong entry | text C8 |
| as above | every other failure: a failed check of steps 3 to 8, a final refusal, the mailbox gone, the pairing deadline, a cancel, a declined replacement, an own-code entry when both codes are equal | "pairing failed" (text C11) |

No message claims that someone else answered, because neither side can know it. A wrong code entry in the SAS comparison is no failure until the third: the device shows text C7 with the tries left ([What the SAS screen says](#what-the-sas-screen-says)). An entry of the own code is no failure and does not count (text C6), unless both codes are equal. Every abort of the SAS comparison follows [Abort](#sas-comparison): on A's side one delete of the mailbox, on B's side none, and nothing sent to the peer.

### Sizes at a glance

| Item | Bytes |
|---|---|
| Bundle | 2,651 |
| Invite payload (characters of `join/#i=v1.` and payload) | 64 (97) |
| Offer / answer / confirm / `sasOkB` / `sasOkA` blob | 9,138 / 9,082 / 146 / 114 / 114; total 18,594 |
| Signalling blob | 79 + payload, at most 16,384; a presence ping or pong is 79 |
| HELLO_I / HELLO_R / FINISH_I | 1,675 / 6,464 / 4,808; total 12,947 |
| Record overhead | 19 (2 header, 1 inner type, 16 tag) |
| Stored identity | 89 (private key) + 2,651 (bundle) |

### Origin, rationale and limits of this specification

**Origin:** the owner's requirements and the plan; the design and its choices: this ADR, 2026-12-06; the changes from the two reviews and from the owner's decisions of the same day: [Decision log](#decision-log). The constants (300 s skew, 15 min, 15 s, 30 s, 60 s, 2 s, 8 s until the ICE restart, 50 offers per contact and day, 300 ms minimum reply delay, 10 min, 2^24 records, 24 h, 48 h, 6 digits, 3 tries, 96 contacts) are choices of this ADR, not measurements.
**Rationale:** each field and check closes a threat of [Threats and how the design answers them](#threats-and-how-the-design-answers-them); the reasons for the suite are in [Why this suite](#why-this-suite). The rejected review findings and their reasons are in [Reviewed and rejected](#reviewed-and-rejected).
**Limits:** protocol version 1 with two players. The three-player mode (`pskMode 0x02`) and the app messages (`innerType 0x01`, signal types `0x10` to `0x1F`) need their own specification. Once version 1 has been released, a change to any byte layout or label needs a new version byte. Before the first release, a change keeps `0x01` and is recorded in the [Decision log](#decision-log).

## Why the SAS comparison works this way

This chapter explains the rules of [SAS comparison](#sas-comparison) and [What the SAS screen says](#what-the-sas-screen-says). It adds no rule of its own.

### Security of the code check

This section assumes that both people run the app from `<app origin>`. A link that points to a copy at another origin defeats the check ([residual risk 9](#residual-risks)). An attacker E who replaces the link runs pairing 1 with A, as the answerer, and pairing 2 with B, as the inviter of a link of its own. A's device expects `sas_B` of pairing 1; B's user reads `sas_B` of pairing 2 from B's device. So an entry on A's device passes only if it equals `sas_B` of pairing 1, which no person sees. In the same way, B's device expects `sas_A` of pairing 2, while A's user reads `sas_A` of pairing 1.

- E cannot steer the codes of pairing 1: E writes its answer, which fixes `TP`, before A reveals `n_A`, and `c_A` hides `n_A`.
- E cannot steer the codes of pairing 2: E commits to its own `n_E` in its offer before B's answer, with B's fresh `ct_B`, fixes `TP`.
- Each slot is write-once, so E gets one answer per invite; another attempt needs a new invite, which the people would notice.
- Grinding: without the commitment, an inviter could pick `n_A` after the answer and try about 10^6 values in under a second until a code matches. The commitment `c_A` rules that out.

Each distinct value typed on a device therefore matches with a probability of about 10^-6. The codes are 64-bit slices of HMAC-SHA-512 outputs that E cannot predict, and the reduction modulo 10^6 adds a relative bias of about 5 × 10^-14 (2^64 is 18,446,744,073,709 × 10^6 + 551,616). A device checks at most three values that are not its own code: two wrong ones, and a third that either passes or ends the pairing. People who correct a misheard digit type a new value each time. So one side's check passes with a probability of at most about 3 × 10^-6 per invite. It is about 10^-6 if the people type the same digits each time. Either side passes with at most about 6 × 10^-6. The two pairings have independent codes, so both sides pass with at most about 9 × 10^-12, about 10^-11. One passed check gives E a contact on that side only ([residual risk 9](#residual-risks)). An entry of the own code never passes ([SAS comparison](#sas-comparison), step 5) and adds no chance. Text C7 asks the people to read the code again rather than to try variations.

Online guessing: the only way to try a code is to type it into a device. A person who guesses instead of asking passes with a probability of at most about 3 × 10^-6, the same bound.

Rubber-stamping: a device never shows the code it asks for. It answers an entry of its own code with text C6, and in the rare pairing in which both codes are equal it ends the pairing instead. Typing the code from the own screen therefore never passes, and no button skips the step.

### Why typed codes and not a yes/no button

The owner asked for a design that resists a rubber-stamp click. Options:

| Option | Outcome |
|---|---|
| Both devices show one code; each user taps "codes match" (compare and confirm) | Rejected. One tap passes without a look. A study of pairing methods says that compare and confirm "is susceptible to security failures as users are not, in any way, obliged to make an effort and compare fingerprints accurately" (SOUPS 2010 paper, section 2; [References](#references)) |
| One device shows a code, the other user types it, and the showing device has a "done" button | Rejected. The device with the button gets no evidence of its own, and a man in the middle holds the keys of that pairing, so it can send that device a valid SAS confirmation |
| Each device shows one code and asks for the other device's code (copy and enter in both directions) | Chosen. Each device decides on its own typed evidence. The same paper: copy and enter "is not susceptible to security failures as the comparison of fingerprints is carried out by devices rather than humans" |
| Scan a QR code from the other screen | Rejected for v1: it needs both devices in one place and a camera scanner in the app, and P2 has none |
| Words or emoji instead of digits | Rejected for v1: harder to type, and it needs a German and an English word list; digits read the same in both languages |

The price is time and typing errors. The authors of that paper had measured both methods in an earlier lab study (SOUPS 2009 paper, read on 2026-12-06). The study used 6-digit numeric values, shown in two blocks of three digits (section 3.4). Numeric compare and confirm took 6 s on average, with no security failure and 3.3 % non-security failures (tables 2 and 3). Numeric copy and enter took 17 s on average, with 13 % non-security failures (section 4.1.3, table 6). Non-security failures "only result in a failure to successfully pair the two devices" (section 3.1). The paper explains most of these errors: "75% of numeric errors were as a result of the confusion between copying the displayed digit and typing a four digit PIN for the payment transaction" (section 4.1.3). So most errors came from a second number in the task, not from mistyped digits. The SAS screen has the same hazard: it shows one 6-digit code and asks for another one. That is why an entry of the own code gets its own answer and does not count (step 5), and why the screen labels the two codes clearly. The three tries answer the remaining typing and hearing errors. Whether the figures hold for 6 digits passed over a phone call is unknown; the first tests show it ([When to revisit](#when-to-revisit)). German number words name the units before the tens ("einundzwanzig" for 21), which invites swapped digits; that is why texts C1 and C7 ask people to read the code digit by digit (inference; the first tests show whether it helps).

## Test plan

Every expected value comes from a source outside the code under test: an official vector, an RFC, or an independent implementation. No expected value is copied from an output of the code under test. There are three layers.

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

Labels, encodings, transcripts and the key schedule exist only in this ADR, so no outside vector exists. The generator script `scripts/online/gen-protocol-vectors.py` produces them. It was written from this ADR on 2026-12-07 without reading the TypeScript code, and commit `b67574a` of 2026-12-08 added it; commit `fad36a2` of the same day added its output:

- The script is a Python script with a PEP 723 header, the lock file `scripts/online/gen-protocol-vectors.py.lock` and `exclude-newer` as `docs/supply-chain.md` requires.
- SHA-512, SHA3-256, SHAKE256 and HMAC-SHA-512 from the Python standard library (`hashlib`, `hmac`). The standard library has no HKDF. The generator therefore implements HKDF-SHA-512 by hand after RFC 5869 on top of `hmac`, and first checks it against the Wycheproof `hkdf_sha512` vectors of layer A. AES-256-GCM, X448 and Ed448 come from `pyca/cryptography`; ML-KEM-1024 and ML-DSA-87 from the OpenSSL 3.5 or later command line (`openssl genpkey -pkeyopt hexseed:…`, `openssl pkeyutl -encap -pkeyopt hexikme:…`, `openssl pkeyutl -sign -rawin -pkeyopt hexcontext-string:… -pkeyopt deterministic:1`). This ADR confirmed with OpenSSL 3.5.9 that these produce bytes identical to noble.
- Output: the file `web/src/online/crypto/vectors/protocol-v1.json`, generated on 2026-12-07.
  - Fixed inputs: every value of the table in [Randomness](#randomness), by name and by the call that uses it (for example `answer.m`, `answer.e`, `answer.rnd`, `offer.salt`, `helloR.rnd`), plus times and SDP fingerprint lines. Every signature uses `rnd` = 32 zero bytes, the deterministic mode of FIPS 204 that the OpenSSL option `deterministic:1` produces; production stays hedged.
  - Pairing outputs: bundle, fingerprint, invite string, mailbox ID, `c_A`, the five mailbox blobs (offer, answer, confirm, `sasOkB`, `sasOkA`), `kBody`, `TP`, pair secret, confirm key, `sasOkKey`, `sas_A` and `sas_B`. A second pairing case uses an `n_A` that the generator picks so that both 8-byte slices of the SAS MAC decode to at least 2^53; Python's integers compute its expected codes without loss.
  - Presence outputs: the tokens of one pair, identities A and B with the pair secret of the first pairing case, at six instants around one midnight: 2026-12-06T23:49:59.999Z, 23:50:00.000Z and 23:59:59.999Z of UTC day 20,793, and 2026-12-07T00:00:00.000Z, 00:09:59.999Z and 00:10:00.000Z of day 20,794. Only instants that straddle one midnight in this order make the subscription sets at 23:59:59.999 and 00:00:00.000 equal ([Pair keys and presence tokens](#pair-keys-and-presence-tokens)). The complete sorted subscription sets for n = 8 (k = 0) and n = 100 (k = 4) at the same six instants. For these sets the own installation is identity A, with A's `installSecret`. The contacts are synthetic: each has a pair secret and a pair context that are fixed inputs of the vector file, not results of a pairing, because the set depends only on `installSecret`, the pair secrets, the pair contexts and the time. The connection IDs of two days.
  - Session outputs: one signalling blob of each type `0x01` to `0x0A`, `T0`, the three handshake messages, `TH1` to `TH5`, both finished MACs, both data keys, and the first three records in each direction. I is identity A and R is identity B, with the pair secret of the first pairing case; the times and the SDP texts are fixed inputs. The SDP offer names `sha-384` before `sha-256` at session level and repeats a `sha-256` line at media level, so that the vectors cover sorting and the removal of duplicates ([Signalling blobs](#signalling-blobs), "DTLS fingerprints").

Node.js's WebCrypto and pyca both use OpenSSL for AES-GCM, so layer C does not test AES-GCM independently; layer A does. The generator's HKDF is written by hand, so the HKDF construction is independent; its HMAC-SHA-512 core may come from OpenSSL on both sides. Layer C tests the composition: labels, field order, lengths, the transcript and composite encapsulation.

### Negative tests

Each case MUST fail closed as [Errors](#errors) defines. Each test must also be seen red: run it once against a copy of the code in which the check it covers is removed or inverted, and confirm that the test fails there.

- **Invite parser:** missing `v1.`; `v2.`; 63 and 65 decoded bytes; a character outside base64url; padding `=`; a non-canonical last character; empty payload; whitespace.
- **Invite page:** with the service worker of the current offline build installed, a navigation to `join/#i=v1.…` goes to the network, not to the cached shell; after the page's first script, neither `location.href` nor the session history entry holds the fragment (Playwright, P2); a spy on IndexedDB, `localStorage` and `sessionStorage` sees no write that holds the invite.
- **Composite signature:** valid ML-DSA part with an invalid Ed448 part, and the reverse; parts swapped; truncated by 1 byte; wrong application context (an offer signature checked as an answer); a plain ML-DSA-87 signature of `M` without the composite prefix.
- **Composite KEM:** each low-order X448 point of Wycheproof in `ek_I` and in `ct_R`; an ML-KEM key with a coefficient of at least q = 3,329; a modified `ct_R` (implicit rejection: ML-KEM decapsulation of an invalid ciphertext returns a pseudo-random secret instead of an error, so `ss` differs and `fin_R` fails).
- **Pairing:** a flipped AEAD tag in each blob kind and in the inner layer of the answer; a bundle whose fingerprint differs from the link; an invalid `sig_A` or `sig_B`; an offer for another mailbox (AAD); `expiresAt` at exactly now − 300,000 ms (accepted) and 1 ms past it (rejected); own fingerprint; an answer with a valid outer layer and a garbage inner layer (A shows "pairing failed" and stores no contact); a wrong confirmation MAC; an `n_A` that does not match `c_A`, with a correct MAC (B shows "pairing failed"; an existing contact A stays unchanged); a confirmation under a key from another `ss`; a confirmation write refused because the slot holds another blob (A ends the pairing); a write refused with a rate limit, at each of the five writes, is retried with byte-identical bytes, and the pairing goes on; an answer write to a slot that holds another blob (B shows "invite already used"); two tabs of B that answer the same invite (the second stores nothing, writes no blob of its own and shows the pairing that the first stored). Each write refused because the slot holds the writer's own blob byte for byte counts as accepted: offer, answer, confirmation, `sasOkB` and `sasOkA`. A reload between the store of a blob and its acknowledgement, at each of the five writes, leads to a retry with byte-identical bytes, and the pairing completes (P2, P4).
- **SAS comparison:** after a successful step 3 or step 4, neither side holds a contact, a presence token of the pair or a session with the peer. On each side, the first and second wrong entries count and leave the pairing open; the third ends it. The code that the device shows, typed into the same device, gives text C6 and does not count; in a hand-built pairing in which both codes are equal, that entry ends the pairing with text C11. `123 456` and `123456` are the same entry. 5 digits, 7 digits, a letter and full-width digits are format errors that do not count. Each of these ends the pairing: an `sasOkB` or `sasOkA` with a flipped tag, a body of 63 or 65 bytes, the wrong kind byte, a `TP` of another pairing, or the writer's own role label (a confirmation reflected to its writer). B writes no `sasOkB` before its code check has passed; A writes no `sasOkA` before its code check has passed and `sasOkB` has verified; neither side activates without both. Mismatch path: A and B each make three wrong entries, both delete their state, neither stores a contact, and nothing but A's delete reaches the server. One-sided abort: when A ends the pairing, B finds the mailbox gone and ends too; when B ends it, B sends no delete, and A keeps its pending pairing until A ends it for a reason of its own: a cancel, A's third wrong entry or the pairing deadline. Deadline: a pending pairing is kept at `deadline − 1` ms and ended at `deadline`. An existing contact with the peer's fingerprint stays unchanged after every abort, and also when the user declines to replace it. Lost acknowledgement (P4): the server stores `sasOkA`, but A gets no acknowledgement. B reads `sasOkA`, activates and does not delete the mailbox. A writes again, finds its own blob and activates, so both sides end with a contact. Two tabs (P2): both load a pending pairing with 0 wrong entries. Two wrong entries in each tab end the pairing at the third entry overall. A stale tab cannot reset a passed check or a stored blob. Both typing orders (P4, P6): with both SAS screens open, A first and B first each end with text C10 on both devices. SAS screen (P6): it has no copy, share or send control for the own code, and the entry field has `autocomplete="off"`. A's screen shows `<app origin>` and text C3. A typed entry changes only the pending pairing of the open screen.
- **Mailbox server (P3):** a confirmation write without `capA` or with a wrong one is refused; an answer before an offer is refused; an `sasOkB` write before the confirmation, or with `capA`, is refused; an `sasOkA` write before `sasOkB`, or with `capB`, is refused; a delete with `capB` or with a wrong capability is refused; a read never returns `vA` or `vB`; the mailbox is still readable 48 hours minus 1 ms after its first write and no longer readable at 48 hours.
- **Signalling:** an own blob reflected back; `sentAt` at ±300,000 ms (accepted) and ±300,001 ms (rejected); `seq` not increasing; a blob of another pair; a replayed `0x01` within 15 minutes, also after a simulated page reload; a `0x01` without an accepted challenge and without a running game; a `0x01` at 60,000 ms after the acceptance (accepted) and at 60,001 ms (rejected); the 50th `0x01` of a contact on one UTC day (accepted) and the 51st (rejected); a `0x06` from R; a `0x06` for an unknown session; a `0x06` whose `seq` is not above the last; a `0x07` without a pending `0x06`; a `0x08` from I; a `0x06` whose DTLS set differs from `dtls_I` (ends the session). Positive case: a `0x06` and `0x07` in a live session are accepted, and `T0` still holds `dtls_I` and `dtls_R` of the first exchange.
- **Presence:** the six times of the vector file; equal tokens on both sides of a pair (role independence); different tokens for other days and other pairs; the subscription sets for n = 8 and n = 100 are multiples of 8 and equal at 23:59:59.999 and 00:00:00.000; a ping from the own installation, encrypted under the own direction, gets no pong and shows no contact online; a pong with an unknown probe, a pong 30,001 ms after its ping and a second pong for one probe are dropped; a contact shows online only after a valid pong; while a third connection already holds the pair's token, a contact that subscribes and pings is shown online on both sides after one probe in each direction; while one tab holds the Web Lock, a second tab opens no WebSocket, and its mailbox read and write reach the server through the lock holder.
- **Handshake:** version 2; suite 2; every message 1 byte short and 1 byte long; wrong `sessionId`; a DTLS fingerprint set that differs from the SDP of the session; `sig_R` from another contact's key; a wrong `fin_R` or `fin_I`; a HELLO_R replayed from another session; FINISH_I before HELLO_R; a second HELLO_I; a call of either side's handshake function with `pskMode` `0x00` or `0x02` fails before it sends a message; no FINISH_I within 15 s; with a fake clock, no HELLO_R 299 ms after HELLO_I and HELLO_R at 300 ms, and the same for FINISH_I after HELLO_R.
- **Records:** a record before the handshake ends; a record sent twice; a record skipped; two records swapped; a record reflected to its sender; a changed header byte; 16,385 bytes; a close record at `seq` 2^24 − 1 (accepted) and any record at `seq` 2^24 (rejected); a data record at `seq` 2^24 − 1 (rejected).
- **Randomness and MAC checks:** two `seal` calls with equal arguments give different salts and different ciphertexts, seen red against a mutation that makes the salt constant; two production `Encaps` calls to the same `ek` give different `ct`; two production `Sign` calls on the same message give different signatures; a spy shows that every MAC check calls `crypto.subtle.verify`. A static check fails if code under `web/src/` assigns to `crypto.getRandomValues` or `globalThis.crypto`, passes a random source to a noble constructor, or calls `sealDerand`, `EncapsDerand` or `SignDerand` outside `web/src/online/crypto/` and the tests; the same check runs on the production bundle.
- **Uniform failure:** after each failure above, a spy on the DataChannel shows that nothing more was sent.

### Origin, rationale and limits of the test plan

**Origin:**

- the owner's rule that expected values come from a source, never from the code under test, and that every test is seen red against a mutation of its check (a standing rule of the owner for all projects, kept outside this repository);
- the plan's list of NIST and RFC vectors ([Where this ADR departs from the plan](#where-this-adr-departs-from-the-plan), "Test vectors");
- the tests for derandomized functions, `seal`, presence probes, restarts and the minimum reply delay: review of 2026-12-06 ([Decision log](#decision-log));
- the SAS comparison tests: the owner's decision of 2026-12-06 that the SAS is required;
- the tests for the own code, stored blobs, the lost acknowledgement, two tabs, both typing orders and the SAS screen: the attack reviews of 2026-12-06 ([Decision log](#decision-log)).
**Rationale:** primitive vectors catch a wrong library or use; composite vectors catch a wrong combination; independent protocol vectors catch a wrong label, field order or length, which no outside source can know.
**Limits:** layer C is only as independent as its author's distance from the TypeScript code. A different author than the one who implemented P1, a person or an AI coding session, should write it, without access to the P1 code. Composite encapsulation has no outside vector; layer C is its only byte-exact check.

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

The Web Locks API sets the oldest browser versions that the online mode supports: Chrome 69, Edge 79, Firefox 96 and Safari 15.4 on macOS and iOS. BroadcastChannel arrived in Chrome 54, Firefox 38 and Safari 15.4. Both come from MDN's browser-compat-data (`api/LockManager.json`, `api/BroadcastChannel.json`, commit `2818339` of the main branch, read 2026-12-06). The other "yes" entries come from general knowledge of the same data and were not re-checked version by version for this ADR; the local "Can I use" data has no entry for the Web Locks API. The fallback story is simple: noble is pure JavaScript, so every browser that runs the app runs the same code path. There is no second path to fail.

## Consequences

- **New dependencies:** three noble packages in `web/`, pinned exactly, under `docs/supply-chain.md`. The signalling Worker gets none of them.
- **CPU:** about 21 ms per handshake side and about 3 ms at app start (identity keys from seed) on a desktop. The phone figures are open; P1 measures them. ML-DSA signing has a long tail (69 ms maximum in 200 runs on a desktop).
- **Latency:** the two minimum reply delays add at least 600 ms to every handshake.
- **Traffic:** 12,947 bytes per handshake, 18,594 bytes per pairing, 19 bytes overhead per record, and four relayed blobs of 79 bytes (two pings, two pongs) each time a contact appears.
- **People's time:** every pairing needs a contact in person, by a voice or video call or in a chat of another app. It needs six typed digits per person and, for a link opened in a browser, a check of the web address. A pairing by link can take hours, because the people must arrange that contact; the pairing deadline gives them at least 24 hours minus 300 s after the answer. Both people keep the SAS screen open until both devices show "Contact added".
- **Server work stays trivial:** the Worker relays opaque blobs of at most 16,384 bytes, and on the WebSocket relay the handshake messages and records of relayed games, which it never opens. It enforces five write-once mailbox slots with one SHA-256 comparison per capability check, and it deletes a mailbox on a request with `capA`; otherwise it stops serving it 48 hours after its first write and deletes it at most 1 hour later. It SHOULD close an older connection with the same connection ID. It never parses a payload.
- **Phases:**
  - P1 implements [Specification](#specification) and [Test plan](#test-plan) layers A to C, including the derandomized functions, the SAS comparison functions and the static check on randomness. P1 also measures signing on phones and checks whether the default backups of Windows, macOS, iOS and Android include IndexedDB.
  - P2 implements the `join/` page, the invite parser, the invite kept in memory, the paste field for iOS, the share text with `<app origin>`, the pairing name, the limit of 96 contacts, and the storage of pending pairings, keyed by `mailboxId`, with their deadline, their stored blobs, the Web Lock per pairing and the rule that the stored state only moves forward ([SAS comparison](#sas-comparison), "Stored state across tabs").
  - P3 implements the five write-once slots with capability verifiers and deletion with `capA`, the 48-hour mailbox lifetime, token subscriptions and the connection ID. It does not count co-presence as protection of the TURN bill. It keeps the limit of 200 tokens per connection; this ADR fits the client to that limit with at most 96 contacts ([Pair keys and presence tokens](#pair-keys-and-presence-tokens), "Contact limit").
  - P4 carries the mailbox traffic of the pairing; the pairing runner of P2 issues it and sets its timers ([P2 spec](../plans/2026-12-08-online-contacts.spec.md), "Pairing runner"). The runner writes only stored blobs and retries with the same bytes after every refusal that is not final; P4 counts a refusal with the writer's own blob in the slot as accepted. On A's side the runner deletes the mailbox with `capA` on abort, through P4; it never deletes on success, and B never deletes. P4 sends each mailbox request only after the reply to the previous one (P3 spec, "Rules for the client"). The runner reads the mailbox of an open invite or a pending pairing every 5 s while its invite screen or SAS screen is visible, and once at each activation of a tab. Every page load starts offline under the owner's decision D8 of 2026-12-08, so there is no read at app start ([P4 spec](../plans/2026-12-08-online-transport.spec.md), "Activation per page load and per tab"). P4 also implements the DTLS fingerprint extraction, the signalling types with the seen-set in IndexedDB, ICE restarts, the relay-only mode of "Hide my IP address", presence probes with probes from `newProbe()` of P1, the Web Lock with the forwarding of mailbox requests over the BroadcastChannel, the minimum reply delay and the record layer.
  - P5 defines the app messages, among them the challenge and its acceptance before the SDP offer.
  - P6 builds the SAS screen of [What the SAS screen says](#what-the-sas-screen-says) for every pairing on both devices. It shows the pairing name, the own code, a field for the peer's code and the texts C1 to C11, among them the tries left, the waiting state, "Contact added" and, on A's screen, the check of the web address. It has no copy, share or one-time-code control. It never shows the expected code and shows no "verified" badge.
  - P6 also shows the consent text of [ADR 0007](0007-online-consent-and-privacy-notice.md) with its backup notice and offers "reset online identity". On iOS it recommends the Home Screen install and warns in a Safari tab. For sharing an invite, it recommends the QR code or a messenger with end-to-end post-quantum key agreement.
- **Other documents must follow:** P3 must match this ADR before P4 connects to it. The P3 spec `docs/plans/2026-12-06-signal-worker.spec.md` matches it since its revision of 2026-12-07: five write-once slots with capabilities, 16-byte tokens and the connection ID; its limit of 200 tokens per connection stays. The Worker built from it follows since commit `ddefa94` of 2026-12-08, and the delete with `capA` only, which the owner decided on 2026-12-08, since commit `b7b8d5d`. The P3 spec of 2026-12-09 adds the credential window and the revoke of D9 and the WebSocket relay of D12; its section "Code that must still follow" lists what the Worker still lacks. The P1 code follows D15 since commit `6c267be` of 2026-12-08. The attack reviews of 2026-12-06 changed no rule of the server: the mailbox keeps its five slots, its capabilities, its delete and its 48-hour lifetime; only the clients stopped deleting it on success. ADR 0005 and ADR 0007 state the TURN budget of 200 credentials a day since 2026-12-08.
- **Origin move (D12)** before the online mode ships.

## Alternatives

| Alternative | Outcome and reason |
|---|---|
| WebRTC DTLS alone | Rejected: classical key exchange, exposed to HNDL |
| ML-KEM-768 + X25519 (X-Wing) and ML-DSA-65 + Ed25519 | Defensible and the mainstream choice; X25519 and Ed25519 are in WebCrypto in all engines (X25519 since Chrome 133, Firefox 130 and Safari 17; Ed25519 since Chrome 137, Firefox 129 and Safari 17; MDN browser-compat-data, `api/SubtleCrypto.json`, commit `2818339`, read 2026-12-06). Rejected because the owner asked for category 5 and curves above 256 bits ([Security level](#security-level-what-more-than-256-bits-buys)) |
| P-521 (ECDH and ECDSA) as the classical half | Viable: about 256-bit security and a native WebCrypto key in every engine today (from general knowledge; MDN's data has no entry per curve, and no version was checked for this ADR). A composite needs both halves, so a non-extractable P-521 key would stop later use of an exfiltrated identity today, until a CRQC breaks P-521; a non-extractable ML-DSA key would do the same and also after a CRQC ([D7](#webcrypto-ml-kem-and-ml-dsa-not-in-v1)). Rejected for v1: the same-origin script could still *use* the key, and a copied profile still holds its bytes; one library family keeps one code path; Ed448 signing is deterministic and X448 needs no point validation beyond the low-order check. Revisit together with D7 |
| Own combiners (concatenate both secrets into HKDF, sign twice) | Equal security under the usual assumptions; rejected because the composites bring outside test vectors and a published analysis |
| noble's `hybrid.js` (`QSF`) for the composite KEM | Rejected: it expands a 32-byte seed with SHAKE256 instead of the draft's 120-byte private key, so it cannot pass the draft's vector ([Key agreement](#key-agreement-composite-ml-kem-1024--x448-inside-an-hkdf-key-schedule)) |
| ML-DSA-65 | Enough for authentication, 1,318 bytes shorter per signature, measured 26 % faster signing. Rejected for consistency with category 5 ([decided item 4](#decided-items)) |
| SLH-DSA (hash-based) | The most conservative assumption. Rejected: a signature at category 5 has 29,792 to 49,856 bytes (FIPS 205, from general knowledge, not re-read for this ADR), more than the relay limit of 16,384 bytes |
| Static KEM key in the identity | Rejected ([D5](#no-long-term-kem-key-no-separate-id)) |
| Handshake over the relay before the SDP exchange | Would give forward secrecy to SDP and ICE (residual risk 2). Rejected for v1: three more relayed messages of up to 6.5 KB each, more Worker requests on the free plan, and the keys would still need binding to DTLS |
| Ratchet of the pair secret after each completed session | Would limit what a stolen pair secret reveals to the signalling blobs and tokens since the last session, and would heal after the next one. Rejected for v1 ([Reviewed and rejected](#reviewed-and-rejected)) |
| Protocols of the Noise Protocol Framework (a family of key exchange protocols built from Diffie-Hellman steps) or in the style of PQXDH (Signal's post-quantum key agreement) | Rejected: no audited JavaScript implementation with this suite; the chosen handshake follows the SIGMA pattern ("sign-and-MAC": each side signs the transcript and proves its keys with a MAC) of the TLS 1.3 handshake instead |
| Non-extractable WebCrypto key that wraps the noble keys | Rejected: no protection against same-origin script or a copied profile |
| Passphrase with PBKDF2-SHA-512 or argon2id | Rejected for v1 ([Key storage](#key-storage)) |
| WebCrypto ML-KEM/ML-DSA where present | Rejected for v1 ([D7](#webcrypto-ml-kem-and-ml-dsa-not-in-v1)) |
| Subscribing to the tokens of d − 1, d and d + 1 all day | Rejected: it chains all days for an observer who sees only tokens |
| Padding tokens that change at 00:00 while real tokens follow the window | Rejected: the server would see exactly the padding tokens change at midnight, and so the number of contacts |
| Token co-presence as proof of a peer and as the TURN gate | Rejected: a stale socket, another tab or a stranger on the token looks the same to the server (D13) |
| Mailbox blobs encrypted only under the invite secret | Rejected: every holder of the link could read `bundle_B`, `sig_B` and the confirmation, and take the confirmation slot |
| Invite in the fragment of the app root (`<app URL>#i=v1.…`) | Rejected: the service worker of an older build serves its cached shell there, which neither parses nor removes the invite |
| An injectable random source for tests | Rejected (D14): a hook that ships in the bundle makes every secret predictable once something reaches it |
| SAS secret chosen at the confirmation, without a commitment | Rejected: the inviter could try about 10^6 values until its code matches |
| No SAS, or an optional SAS with a "verified" badge | Rejected: the SAS is the only defence against a link changed in transit, and the only way A learns that someone else used a leaked invite. The owner made it required for every pairing on 2026-12-06 (D15) |
| A yes/no button instead of typed codes | Rejected: one tap passes without a look ([Why typed codes](#why-typed-codes-and-not-a-yesno-button)) |
| SAS confirmations over the relay on a pairing token instead of the mailbox | Rejected: the relay stores nothing, so both apps would have to be open at the same moment, and the client would subscribe a token for a pairing that is not a contact yet |

## Decided items

The owner answered the ten open questions of the first draft of this ADR on 2026-12-06. Items 1, 2 and 6 are the owner's own decisions. For the other items the owner said to make a good guess and to test it in the first versions; they carry the label "decided by delegation 2026-12-06, revisit after the first tests".

| # | Question | Decision | Decided by |
|---|---|---|---|
| 1 | Own origin (D12) | The online mode ships from an origin of its own. The offline app's `localStorage` settings at the old URL are lost, which is acceptable for a demo. The concrete origin, `<app origin>` in this repository, is chosen when P7 provisions it | the owner, 2026-12-06 |
| 2 | SAS | Required for every pairing, by QR code and by link. No skipping, no "verified" badge ([D15](#sas-comparison)) | the owner, 2026-12-06 |
| 3 | App lock and key passphrase (D8) | Neither in v1 | decided by delegation 2026-12-06, revisit after the first tests |
| 4 | ML-DSA-87 or ML-DSA-65 | Keep ML-DSA-87 | decided by delegation 2026-12-06, revisit after the first tests |
| 5 | Composite ML-KEM | Protocol version 1 implements draft-24; P1 checks whether an RFC exists and what changed. An RFC that changes the combiner, the label or the encodings before the first release of protocol version 1 replaces draft-24 in version 1, and the version byte stays `0x01`; after that release, it needs protocol version 2 ([When to revisit](#when-to-revisit)) | decided by delegation 2026-12-06, revisit after the first tests |
| 6 | Libraries without a published independent audit of the pinned versions, and without constant-time execution | Accepted as described in [Libraries](#libraries-and-audit-status) and residual risk 4 | the owner, 2026-12-06 |
| 7 | Padding the token set to multiples of 8 | Accepted. It hides the exact number of contacts from the server, not the matches | decided by delegation 2026-12-06, revisit after the first tests |
| 8 | iOS | The online mode recommends the Home Screen install and shows a warning while it runs in a Safari tab ([Key storage](#key-storage), "Eviction") | decided by delegation 2026-12-06, revisit after the first tests |
| 9 | TURN bill | The bounds of P3 stay: 5 credential requests per IP pseudonym and 60 s, a credential lifetime of 600 s, a daily budget of 200 credentials for the service, and a peer of another IP pseudonym as a filter. P7 adds a usage alert ([ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md), requirements for P7). The budget was 1,000 on 2026-12-06; the owner lowered it to 200 on 2026-12-07, until the cost alarm and the kill switch of P7 exist | decided by delegation 2026-12-06, revisit after the first tests; the budget of 200: the owner, 2026-12-07 |
| 10 | Backups | v1 does not protect keys in device backups. The consent text of [ADR 0007](0007-online-consent-and-privacy-notice.md) names the risk, and the app offers "reset online identity" ([Key storage](#key-storage)) | decided by delegation 2026-12-06, revisit after the first tests |

**Origin:** the owner's message of 2026-12-06 that answered the open questions of ADRs 0004 to 0006; it is not stored in the repository, and this table records its answers for this ADR in full.
**Rationale:** the owner prefers to decide the open trade-offs on the results of the first versions instead of in advance; the label keeps each guess visible until then.
**Limits:** a guess holds until the first tests; the owner may reopen any item, and items 1, 2 and 6 stay until the owner changes them.

## When to revisit

- **After the first tests (owner, 2026-12-06):** review every item marked "decided by delegation 2026-12-06, revisit after the first tests" in [Decided items](#decided-items). For the SAS comparison, review these observations:
  - how long the comparison takes;
  - how many typed entries are wrong or repeat the own code;
  - how many pairings end in an abort;
  - whether people find a channel other than the invite chat;
  - whether they read out the web address;
  - whether the texts C1 to C11 overwhelm them.

  Change the code format, the number of tries or the texts if these observations call for it.

- **Composite ML-KEM becomes an RFC:** compare it with draft-24. If the combiner, the label or the encodings changed, the date of the first release of protocol version 1 decides. Before that release, follow the RFC and keep the version byte `0x01`, as [Origin, rationale and limits of this specification](#origin-rationale-and-limits-of-this-specification) says. After that release, define protocol version 2; v1 stays as is.
- **All three browser engines ship WebCrypto ML-DSA in stable versions:** reconsider D7, to make the ML-DSA half of the identity key non-extractable. That alone stops forgery with exfiltrated bytes, also after a CRQC. Reconsider P-521 at the same time.
- **`@noble/post-quantum` gets an independent audit, or `@noble/curves` a published one of the 2.x line:** update [Libraries](#libraries-and-audit-status); upgrade only under `docs/supply-chain.md`.
- **P1 measures phones:** if a handshake side takes more than 300 ms of CPU on the slowest measured phone ([Cost](#cost)), reconsider ML-DSA-65 and a WebAssembly build of the noble code, if one exists by then. Adjust the minimum reply delay as [Session handshake](#session-handshake) says.
- **P1 finds IndexedDB in the default backup of Windows, macOS, iOS or Android:** reconsider the passphrase option for v1.
- **Identity rotation and revocation:** a new ADR on rotating identities closes the post-CRQC part of residual risk 4 and the backup risk; it should also reconsider a ratchet of the pair secret.
- **Three-player mode (P5):** a new ADR defines `pskMode 0x02` and the introduction of players who are not contacts.
- **Identities gain value (ratings, accounts):** reconsider the passphrase and export.

## Decision log

| Date | Change | Source |
|---|---|---|
| 2026-12-06 | First draft: D1 to D12, threat model, specification of protocol version 1, test plan | phase P0c of the plan |
| 2026-12-06 | Revision after two independent reviews with 15 findings (5 important, 10 minor). 14 accepted, 4 of them in part (R1, R4, R6, R7); 1 rejected. New decisions D13 and D14; D1, D2, D3, D9, D10 and D11 changed; three new departures from the plan (8 to 10); the offer, answer and confirmation layouts and the sizes changed. Protocol version 1 has not been implemented, so the version byte stays `0x01` | the table below |
| 2026-12-06 | Owner decisions: status accepted; the ten open questions became [Decided items](#decided-items). New decision D15: the SAS is required for every pairing (the owner's decision). Decided by delegation 2026-12-06, revisit after the first tests: two typed codes `sas_A` and `sas_B` from one MAC, three tries, the SAS confirmations `sasOkB` and `sasOkA` (kinds `0x44`, `0x45`, labels "pair sas ok", "sas ok key", "sas ok invitee", "sas ok inviter"), five mailbox slots, a mailbox lifetime of 48 hours and the pairing deadline. D8, D9 and D12 changed; departure 11; the invite stays in memory only until B's answer is accepted; the threat rows of the link holder and the invite channel, a new threat row for an attacker who also carries the code comparison, "Who learns what", residual risks 7, 9, 10 and 11, the TURN bounds (now those of P3), the sizes, the layer C outputs, the negative tests and [Consequences](#consequences) changed; the consent text that this ADR relies on is specified in [ADR 0007](0007-online-consent-and-privacy-notice.md). The offer, answer and confirmation layouts did not change. Protocol version 1 exists in the P1 code but has not been released, so the version byte stays `0x01` ([Origin, rationale and limits of this specification](#origin-rationale-and-limits-of-this-specification)) | the owner's message of 2026-12-06 |
| 2026-12-06 | Revision after two independent attack reviews of the required SAS with 13 findings, R16 to R28 in the table below (5 important, 8 minor; three pairs describe the same defect: R17 and R22, R18 and R21, R19 and R28). All 13 accepted, 3 of them in part (R16, R25, R26); for 3 findings (R17, R20, R22) this ADR chose one of two offered fixes. The bound per side is now at most about 3 × 10^-6, and the code check holds only for the app at `<app origin>`: new threat row, residual risks 9 and 10 rewritten, the trust assumption narrowed. New: the share text, "Writes and retries" with stored blobs, the own-code answer, one pending pairing per entry, the pairing name, "Stored state across tabs", no delete on success, reads every 5 s on the SAS screen, and the section [What the SAS screen says](#what-the-sas-screen-says) with texts C1 to C11. The invite now stays in memory until B has stored its pending pairing. Steps 1 to 8, the pairing states, Abort, [Errors](#errors), the negative tests and [Consequences](#consequences) changed. The SOUPS 2009 paper itself was read, and its figures replace those of the slides. No byte layout, label, size or derivation changed, so the layer C vectors and the version byte `0x01` stay | the attack reviews of 2026-12-06; the owner's delegation of 2026-12-06 for every choice among the fixes |
| 2026-12-06 | Revision after a review for readers outside the project. New, decided by delegation 2026-12-06, revisit after the first tests: at most 96 contacts, so P3 keeps 200 tokens per connection; reads of an open invite every 5 s on its screen and at each app start; the cancel of an open invite; pending pairings keyed by `mailboxId`, with the Web Lock from step 2; A's failed check in step 3 as an Abort. The reply deadline is renamed "minimum reply delay". The explanation of the code check moved to [Why the SAS comparison works this way](#why-the-sas-comparison-works-this-way). No byte layout, label, size or derivation changed | review of 2026-12-06; the owner's delegation of 2026-12-06 |
| 2026-12-06 | Revision after a second review for readers outside the project. New, decided by delegation 2026-12-06, revisit after the first tests: final refusals of a mailbox write, all other refusals retried; mailbox requests of other tabs forwarded to the lock holder; a probe after every accepted ping from a contact that is not shown online; the relay-only mode of "Hide my IP address"; the ICE restart after 8 s; an abort when both codes are equal; D12 moves the whole app; the phone models and backups that P1 checks. New threat row and residual risk 12 for the host and DNS of `<app origin>`; the message table of [Errors](#errors). No byte layout, label, size or derivation changed | review of 2026-12-06; the owner's delegation of 2026-12-06 |
| 2026-12-08 | Owner decisions of 2026-12-08. (1) Only `capA` deletes a mailbox, because a holder of a leaked invite link that answered first knows `capB`: the mailbox table, Terms, Assets, the threat row of the link holder, "What a holder of the link can do", Abort (B sends no delete, and A learns of B's abort only at its own cancel, third wrong entry or the pairing deadline), the pairing states, [Errors](#errors), the negative tests and [Consequences](#consequences) changed. (2) The TURN budget of 200 credentials a day, which the owner set on 2026-12-07, now stands in this ADR too: the threat row "Anyone who picks a token", residual risk 11 (about 75 instead of 375 US dollars a day), [Presence confirmation](#presence-confirmation) and decided item 9. (3) Ten places in which the independent generator of layer C had to choose a reading are now decided, each in its section, by the generator's reading. Two follow RFC 10073 (len(ctx) as one byte; ML-DSA context `Label`, application context only in `M'`) and one follows draft-24 (ML-KEM message `m` and the seed order of `dk`); each was checked against the RFC text, read on 2026-12-08. The other seven are rules of this ADR: the numeric value of a code in `u32(sas_A)`; the dates of the six presence instants; the own installation and the synthetic contacts of the sets for n = 8 and n = 100; the roles and the SDP texts of the session vectors; the sort order of the DTLS entries and the case of hash names in SDP; an empty body of an app record; `sentAt` of pings and pongs. Also corrected: RFC 10073 was published in November 2026, not October. The layer C vectors of 2026-12-07 follow every reading, so no byte layout, label, size, derivation or vector changed, and the version byte stays `0x01` | the owner's decisions of 2026-12-08; RFC 10073 and draft-24, read 2026-12-08 ([References](#references)) |
| 2026-12-09 | Owner decisions D9 and D12 of 2026-12-09 and a delegated decision of the same day. (D9) At most 10 new TURN credentials in any 600 s for the whole service, and a revoke through Cloudflare's API when a token loses its second holder: Terms, threat row "Anyone who picks a token", residual risk 11. (D12) The relay mode and the WebSocket relay, with the transport descriptor that keeps the handshake and the records unchanged: Terms, "Relay-only mode", "WebSocket relay", "Session handshake", "Records, limits and close", threat row "Malicious signalling server operator", "Who learns what". Delegated: the client accepts ICE servers only from hosts fixed at build time (finding B-NF-1 of the abuse argument): threat row "Malicious signalling server operator". Also the mailbox reads at each activation of a tab instead of at each app start (owner decision D8 of 2026-12-08): "Pairing states" | the owner's decisions of 2026-12-09; [abuse argument](../online-abuse-and-client-security-argument.md), questions 1 and 4 |
| 2026-12-10 | Owner decisions R4 and R8 of 2026-12-10, as the P5 spec numbers them; they are not the review findings R1 to R28 of the table below. An online game is also written into the game URL, and finished online games keep all moves in the online database for a while. Only the row "Game moves" of [Assets](#assets) changed. The relay mode `ws` of decision R1 ([ADR 0008](0008-relay-mode-websocket-default.md)) changes nothing here, because this ADR names no default mode. No byte layout, label, size or derivation changed | the owner's decisions of 2026-12-10; [P5 spec](../plans/2026-12-10-online-game.spec.md) |
| 2026-12-19 | Owner decision on the host of `<app origin>`: a Cloudflare Worker with static assets serves the network build; the offline build stays on the Pages project path. D12 now moves only the network build; Terms, the trust assumptions and D12 Limits name the host, and D12 Limits names the run-time check of commit `e644274` | the owner's decision of 2026-12-19 ([runbook](../online-deploy-runbook.md#open-decisions), items 1 and 16) |

| # | Finding (severity) | Outcome | Where the ADR changed |
|---|---|---|---|
| R1 | The inviter picks `n_A` after the answer and can grind the SAS; no threat row for a link changed in transit (important) | accepted; a fresh `n_B` rejected | SAS commitment `c_A` in the offer and in `TP`, the check in step 4; threat rows; "Who learns what"; residual risk 9; open question 2 (now [decided item 2](#decided-items)) |
| R2 | Every link holder can read the answer and the confirmation and can take the confirmation slot; B's failure message is false; A's behaviour on a failed write is undefined (important) | accepted | two-layer answer, confirmation under a key from `ss`, capabilities `capA` and `capB`, deletion, both sides' behaviour on failure, an existing contact stays unchanged; threat and HNDL rows; [Errors](#errors) |
| R3 | The ICE restart offer is dropped as a replay; R may also restart; the seen-set is lost on reload (important) | accepted | types `0x06` to `0x08`, restarts only by I, DTLS sets fixed from the first exchange, seen-set in IndexedDB, positive and negative tests |
| R4 | Co-presence on a token is no proof of the contact; own tabs and stale sockets look online; co-presence is a weak TURN gate (important) | accepted; the plan's gate may stay as a filter | D13 and [Presence confirmation](#presence-confirmation): ping and pong, one connection per installation, connection ID; departures 9 and 10; residual risk 11 |
| R5 | Padding tokens change at 00:00 while real tokens stay; the padding rule is ambiguous (minor) | accepted | padding slots as virtual contacts, `T = 8 × ceil(n / 8)`, examples n = 8 and n = 100, vectors and tests |
| R6 | An older service worker serves a shell that keeps the invite in the address bar and history; where a parsed invite waits is unspecified; clipboard history missing (minor) | accepted; the `#i=v1.` prefix kept | `join/` page with an inline first script, invite in memory only, departure 8, residual risk 6, tests |
| R7 | Only ML-DSA has a randomness seam; composite `Encaps` has no named inputs; a global RNG hook would be tempting (important) | accepted; a fixed draw order rejected | D14 and [Randomness](#randomness); `SignDerand`, `EncapsDerand`, `sealDerand`; named inputs in the vector file; tests and a static check |
| R8 | Ed448 is also not constant-time; post-CRQC impersonation; 43,200 signatures a day; unattended signing oracle; JavaScript cannot compare MACs in constant time (minor) | accepted | SDP offer only after an accepted challenge, 50 offers per contact and day, 300 ms minimum reply delay, `crypto.subtle.verify`, residual risk 4 rewritten, revisit trigger for rotation |
| R9 | The `@noble/curves` audit row overstates the 2.3.0 review and omits "Field operations are not constant-time" (minor) | accepted, checked against the README of 2.4.0 and OpenAI's announcement | [Libraries](#libraries-and-audit-status) row and conclusions; open question 6 (now [decided item 6](#decided-items)) |
| R10 | "Holds only if Ed448 also moves into WebCrypto" is wrong and contradicts the P-521 row (minor) | accepted | [WebCrypto](#webcrypto-ml-kem-and-ml-dsa-not-in-v1) paragraph, P-521 row, revisit trigger |
| R11 | The invite secret travels with every shared link; the HNDL rows are wrong (minor) | accepted | HNDL threat row, "Who learns what", residual risk 6, P6 recommendation |
| R12 | No threat row for device backups and copied profiles (minor) | accepted | threat row, [Key storage](#key-storage) paragraph, residual risk 3, open question 10 (now [decided item 10](#decided-items)), revisit triggers |
| R13 | All asynchronous blobs use the zero nonce; nothing keeps a later optimisation from reusing a key (minor) | accepted | `seal` as the only production function for salted blobs, nonce rule, `seal` test with a constant-salt mutation |
| R14 | Byte-level ambiguities: decoding with `u64`, noble's `QSF`, Ed448ph, the label symbol `L`, HKDF in Python (minor) | accepted | `be64` with `BigInt` and a worked example; assembly from `ml_kem1024`, `x448`, `sha3_256` without `hybrid.js`; pure Ed448; key table per blob kind; hand-written HKDF in the generator |
| R15 | No ratchet of the pair secret for signalling and tokens (minor) | rejected | Alternatives row; [Reviewed and rejected](#reviewed-and-rejected) |
| R16 | The bound of 10^-6 assumes the genuine app on both sides; a link rewritten to a copy of the app at another origin fools A with a probability of about 1 (important) | accepted in part: A's screen asks for B's address; a symmetric check of A's address not taken | TL;DR; trust assumption; threat rows and a new row; "Who learns what"; residual risk 9; "Security of the code check"; share text; texts C3 and C4; negative tests; P2 and P6 in [Consequences](#consequences) |
| R17 | B deletes the mailbox on success, so A's retry after a lost acknowledgement of `sasOkA` finds it gone and aborts; residual risk 10 understates this (important) | accepted, without delete on success; a tombstone not chosen | diagram, step 8, pairing states, Abort, residual risk 10, P4 in [Consequences](#consequences), negative tests |
| R18 | The sealed blobs are not part of the stored state; a second call of the P1 function that seals the own SAS confirmation (`sealSasOk`, [P1 spec](../plans/2026-12-06-online-crypto.spec.md)) threw, and a new seal gives new bytes (minor) | accepted, for all five blobs | "Writes and retries", steps 1 to 3, 6 and 7, invite kept in memory until B stores its pending pairing, negative tests |
| R19 | Corrected entries are distinct values, so one side passes with up to 3 × 10^-6, not 10^-6 (minor) | accepted | TL;DR, threat row, "Who learns what", residual risk 9, "Security of the code check", text C7 |
| R20 | Two tabs with stale copies of a pending pairing reset the counter of wrong entries and the flags (minor) | accepted, with a Web Lock per pairing; one IndexedDB transaction per step not chosen | "Stored state across tabs", P2 in [Consequences](#consequences), negative tests |
| R21 | Same defect as R18, with a single phone that suspends the tab during a call, and the confirmation of step 3 (important) | accepted with R18 | as R18 |
| R22 | Same defect as R17, with a phone that loses the response in the background (important) | accepted with R17 | as R17 |
| R23 | A share or copy control next to the code, or `autocomplete="one-time-code"`, makes the invite chat the easy channel for the codes (important) | accepted | [What the SAS screen says](#what-the-sas-screen-says), "Controls and markup"; negative tests |
| R24 | No normative text for a mismatch, the third wrong entry, the channel, and the code not being secret (minor) | accepted, with a chat in another app as an allowed channel | texts C2, C5, C7 and C8; Abort item 4; Terms; threat row; [Errors](#errors) |
| R25 | The own code counts as a wrong entry, although the cited study shows that confusion with another number causes most errors; the study paragraph misread the study (minor) | accepted in part: the own-code answer and the corrected study paragraph; codes that always differ not taken | step 5, text C6, "Rubber-stamping", the study paragraph, [References](#references) |
| R26 | Several open invites without a name; one entry could be matched against several pending pairings (minor) | accepted in part: pairing name and one pending pairing per entry; one open invite at a time not taken | Terms, steps 1, 2 and 5, text C1, "Controls and markup" |
| R27 | Nothing tells the people that the call is not over when their own device says "code correct"; no reads while the screen is open (minor) | accepted | texts C9 and C10, pairing states (reads every 5 s and at app start), "Deadline and lifetimes", residual risk 10 |
| R28 | Same defect as R19, with swapped digits (minor) | accepted with R19 | as R19 |

## Reviewed and rejected

Review findings of 2026-12-06 that led to no change, the parts of accepted findings that this ADR did not take over, and the offered fixes that it did not choose:

| # | Proposal | Why not |
|---|---|---|
| R15 | Ratchet the pair secret after each completed session: `pairSecret_{n+1} = KDF(ss, pairSecret_n, "pair ratchet", TH5, 32)`, keeping the previous generation until the peer uses the new one | Rejected for v1. The ratchet helps against someone who holds a device copy and a recording of the relay traffic, in practice the server operator. That operator already sees the IP address of every connection (residual risk 1), so hiding past ICE candidates gains little, and past tokens matter only together with server logs, which the plan excludes (residual risk 8). The same device copy holds the identity key, which allows impersonation anyway. The ratchet would add state that can fall out of step: a crash between one side's commit and the other side's first use leaves the contacts unable to see each other unless both generations stay subscribed. That doubles the tokens per contact during a transition and complicates the midnight window, the padding and the three-player mode. Revisit with identity rotation ([When to revisit](#when-to-revisit)) |
| R1, in part | Add a fresh `n_B` to the answer and compute the SAS over `n_A`, `n_B` and `TP` | Not needed: `TP` already holds B's fresh `ct_B`, which an attacker cannot predict when it commits to its own SAS secret. A further field would add bytes and close no attack |
| R4, in part | Remove the co-presence condition for TURN credentials | This ADR no longer counts the condition as protection and says so (residual risk 11). P3 may keep it as a filter against accidental requests, because it costs nothing and replaces no other limit |
| R6, in part | Drop the `i=` key: `<app URL>join/#v1.…` | The separate path is adopted. The fragment keeps the plan's `#i=v1.`: the two characters fit the 300-byte link budget, and the prefix keeps the plan and P2's parser consistent |
| R7, in part | Fix the order in which production wrappers draw random values | The vector file names every random value by name and call, so no test depends on the order; a fixed order would constrain the code and check nothing |
| R16, in part | Each SAS screen asks its person to confirm that the other person's browser shows `<app origin>` | Only B's address can be wrong: A created the invite in its own app, and an attacker of the invite channel cannot change that app. A in the installed app also has no address bar to read. So A's screen asks for B's address (text C3), and B's screen names the address only in a browser tab (text C4) |
| R17 and R22, alternative | Keep the delete on success, but leave a tombstone until the 48-hour expiry that holds the SHA-256 of each slot, and answer a matching write with "already stored" | Not chosen: it adds server state and a new answer to P3 for the same effect. Without the delete on success, the existing slot comparison already lets A activate. The mailbox then stays until its 48-hour lifetime ends, which ADR 0007 already states as at most 49 hours |
| R20, alternative | Run every step on the record read inside one IndexedDB `readwrite` transaction | Not chosen: the steps call asynchronous WebCrypto functions, and IndexedDB ends a transaction that has no pending request (from general knowledge of the IndexedDB specification; not re-read for this ADR). The Web Lock per pairing holds across those calls; the store still refuses a write that moves the state backwards |
| R25, in part | Make the two codes always differ: if `sas_B = sas_A`, take `sas_B` from `s[16..24)` | Not taken: the own-code answer of step 5 already keeps the own code from passing, also when both codes are equal, without a new derivation branch and new layer C vectors. The cost is an honest pairing with equal codes (about 10^-6) that cannot pass and must be repeated |
| R26, in part | Allow only one open invite at a time in v1 | Not taken: the pairing name and the rule of one pending pairing per entry prevent the mix-up, and a limit would stop a player from inviting two people on the same evening |

## References

- The plan of the online mode, the owner's planning document of 2026-12-06 (outside the repository; this ADR quotes the passages it relies on): sections "Crypto suite (ADR 0006)", "Presence and privacy", "Signalling Worker", "WebRTC", "Phases" and "Verification".
- [P1 spec](../plans/2026-12-06-online-crypto.spec.md) and [P3 spec](../plans/2026-12-06-signal-worker.spec.md).
- MDN browser-compat-data (<https://github.com/mdn/browser-compat-data>), commit `2818339`: `api/LockManager.json`, `api/BroadcastChannel.json`, `api/SubtleCrypto.json`, read 2026-12-06.
- [ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md): hosting on Cloudflare and the requirements for P7. [ADR 0007](0007-online-consent-and-privacy-notice.md), "Consent, privacy notice and user controls of the online mode".
- "Usability and Security of Out-Of-Band Channels in Secure Device Pairing Protocols", Symposium on Usable Privacy and Security (SOUPS) 2009, DOI 10.1145/1572532.1572546, sections 3.1, 3.4 and 4.1.3, tables 2, 3 and 6, read 2026-12-06 in the PDF of the SOUPS 2009 proceedings. Its link is left out, because the file name holds an author's name. The slides of the talk (<http://www.cs.ox.ac.uk/files/2910/slides.pdf>), read the same day, gave the first figures of this ADR.
- CERT/CC Vulnerability Note VU#534195, "Bluetooth devices supporting LE and specific BR/EDR implementations are vulnerable to method confusion attacks", 2020-05-18, <https://kb.cert.org/vuls/id/534195>, read 2026-12-06.
- RFC 6189, ZRTP: Media Path Key Agreement for Unicast Secure RTP, April 2011, sections 4.3.2 and 7, <https://www.rfc-editor.org/rfc/rfc6189.txt>, read 2026-12-06.
- "Security and Usability of Device Associations in Group Scenarios" (title of the PDF), SOUPS 2010, by the same authors, section 2, read 2026-12-06 in the PDF of the SOUPS 2010 proceedings: compare and confirm against copy and enter. Author names are left out on purpose, because this repository names no third persons.
- RFC 10073, Composite Module-Lattice-Based Digital Signature Algorithm (ML-DSA) for Use in X.509 Public Key Infrastructure, November 2026, <https://www.rfc-editor.org/rfc/rfc10073.html>, sections 2.2 and 3.2 read 2026-12-08; test vectors in `github.com/lamps-wg/draft-composite-sigs`, `src/testvectors.json`.
- draft-ietf-lamps-pq-composite-kem-24, Composite ML-KEM, 2026-12-04, in the RFC Editor queue, still without an RFC number on 2026-12-08 (<https://datatracker.ietf.org/doc/draft-ietf-lamps-pq-composite-kem/>); sections 3.2, 3.4 and 4 read 2026-12-08 at <https://datatracker.ietf.org/doc/html/draft-ietf-lamps-pq-composite-kem-24>; test vectors in `github.com/lamps-wg/draft-composite-kem`, `src/testvectors.json`.
- RFC 5234, Augmented BNF for Syntax Specifications: ABNF, section 2.3, <https://www.rfc-editor.org/rfc/rfc5234.html>, read 2026-12-08.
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
