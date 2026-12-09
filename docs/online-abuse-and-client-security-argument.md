# Abuse bounds and client security of the online mode

**TL;DR:** This document argues two claims about the online mode and records what the analysis of 2026-12-09 found. Claim A: the online mode sends traffic to people who are not players, and costs the owner money and quota, only within bounds that depend on the size of the attack. Claim B: the browser client runs no code that an attacker chose and spends no more memory, CPU, storage or traffic than explicit bounds allow, and the offline mode and the two reset controls always work. The result:

- The service itself never sends anything to a third party, and an honest client opens WebSockets only to the signalling URL fixed at build time. These parts of claim A hold as far as the argument reaches.
- Two paths to third parties stay open. A paired contact can make a player's browser send small connectivity checks (Interactive Connectivity Establishment, ICE) to any address it names (A-NF-1). Anyone with two Internet Protocol (IP) addresses can draw the service's relay credentials (Traversal Using Relays around NAT, TURN) and relay its own traffic from Cloudflare addresses to any public host (A-NF-3). Only the browsers and Cloudflare bound these, and the second one may not appear on the owner's bill. Both need an owner decision.
- The client takes the ICE servers of a `turn` reply in any number and form (B-NF-1). Only a compromised or malicious service can use this. It needs an owner decision too.
- 20 findings are fixed, each after a test that failed first. One new red test shows that a `connect()` and an incoming offer together can open 4 sessions instead of 3 (OT-1); it is not fixed.
- The app page now carries a Content Security Policy in a `<meta>` element. A meta policy cannot forbid framing, does not reach the engine workers or the service worker, and probably does not cover WebRTC.
- The suites ran on 2026-12-09: `signal/` 639 of 639 tests passed; `web/` 5,023 passed, 25 skipped, and the one red test of OT-1 failed as intended. The CSP browser test passed in Chromium, Firefox and WebKit.
- Before phase P7 deploys the online mode, the owner decides the [questions for the owner](#questions-for-the-owner) and sets up GitHub and the Domain Name System (DNS) as [The trust anchor of the served JavaScript](#the-trust-anchor-of-the-served-javascript) lists.

**Status:** informal argument, written 2026-12-09. It is no proof ([What this argument is and is not](#what-this-argument-is-and-is-not)).
**Readers:** the project owner, and maintainers who change `web/src/online/`, `signal/`, the build of `web/` or the workflows in `.github/`, or who deploy the online mode in phase P7.
**Code state:** branch `feat/online-mode` on 2026-12-09: commit `5d9118c` plus the uncommitted changes of this wave. The writer of this document checked every line reference against that state. If the code changes, line numbers can go stale ([Keeping this argument current](#keeping-this-argument-current)).
**Sources:** the specs [`2026-12-06-signal-worker.spec.md`](plans/2026-12-06-signal-worker.spec.md) ("the signal spec"), [`2026-12-08-online-transport.spec.md`](plans/2026-12-08-online-transport.spec.md) ("the transport spec") and [`2026-12-08-online-contacts.spec.md`](plans/2026-12-08-online-contacts.spec.md) ("the contacts spec"); ADRs [0005](adr/0005-signalling-hosting-cloudflare-vs-ionos.md), [0006](adr/0006-online-crypto-suite-and-threat-model.md) and [0007](adr/0007-online-consent-and-privacy-notice.md); the review plan [`2026-12-07-online-mode-next-waves.review.md`](plans/2026-12-07-online-mode-next-waves.review.md); and the earlier [security argument for the signalling service](online-signalling-security-argument.md) ("the service argument"), which covers `signal/` against its goals (a) to (e). The analysis records, probe scripts and logs are not stored in this repository; this document states their results.

## Contents

- [Terms](#terms)
- [Scope and the owner's proportionality rule](#scope-and-the-owners-proportionality-rule)
- [How the argument was made](#how-the-argument-was-made)
- [Claim A: third parties and the owner's cost](#claim-a-third-parties-and-the-owners-cost)
- [Claim B: the client of the online mode](#claim-b-the-client-of-the-online-mode)
- [Findings that were fixed](#findings-that-were-fixed)
- [Open findings and owner actions](#open-findings-and-owner-actions)
- [The Content Security Policy of the app](#the-content-security-policy-of-the-app)
- [The trust anchor of the served JavaScript](#the-trust-anchor-of-the-served-javascript)
- [What is not claimed](#what-is-not-claimed)
- [Evidence](#evidence)
- [Questions for the owner](#questions-for-the-owner)
- [What this argument is and is not](#what-this-argument-is-and-is-not)
- [Keeping this argument current](#keeping-this-argument-current)
- [References](#references)

## Terms

The signal spec ("Terms") defines Worker, Durable Object (DO), IP pseudonym, presence token, relay and mailbox. The transport spec defines the session roles I (initiator) and R (responder) and the signalling blob types `0x01` to `0x1F`. This document adds:

- **Third party:** any network address that is neither a fixed platform endpoint nor an address that a player's browser uses for this session. The fixed platform endpoints are the Worker origin in the build variable `VITE_ML_SIGNAL_URL`, the STUN URLs that the owner sets in `STUN_URLS`, the TURN servers of the provider's answer, and `https://rtc.live.cloudflare.com`.
- **Outsider input:** every byte that comes neither from the owner's configuration nor from the TURN provider: frames of any WebSocket client, signalling blobs of a contact, invite links.
- **Paired contact:** a device whose user compared the short authentication string (SAS) with the victim, so that it holds a pair secret and can seal any signalling blob to the victim.
- **Attacker budget (k, D, V, T):** k is the number of IP pseudonyms (one per IPv4 address or IPv6 `/64`, `signal/src/ip.ts:59-67`); D the number of the attacker's devices paired with honest users; V the number of honest installations with a live session to such a device; T the time.
- **Live session:** a session that a side has started or accepted and that has not ended (transport spec, line 532). A victim's session with an attacker's device becomes live only if the victim accepted a challenge (`expectOffer`, valid 60 s), runs a game with it (`allowReconnect`), or started the session itself.
- **Peer connection (PC):** one `RTCPeerConnection`. **ICE:** the connection set-up of WebRTC, which tests candidate address pairs with STUN Binding requests (connectivity checks). **Candidate:** an address and port that one side offers for ICE, sent in a `0x03` blob or as an `a=candidate` line of the Session Description Protocol (SDP) text.
- **Credential:** one successful `turn` reply of the Worker: a TURN user name and password valid for 600 s (`signal/src/protocol.ts:14`).
- **Billed frame:** a client frame that reaches the DO, that is, every frame except the exact `{"t":"ping"}`. Cloudflare bills 20 of them as one DO request (signal spec, "Rate limits").
- **c:** the pace at which a browser sends connectivity checks on one PC, measured at about 16 to 18 STUN packets of 100 bytes per second ([AS-A5](#assumptions-of-claim-a)).
- **Lemma:** a small claim that the argument needs. It is **discharged** when a reading of the code found no gap and no run contradicted it. That is no proof. It is **not discharged** when the code cannot support it or a run broke it. The analysis gave each status; a fix made after the analysis does not change it ([How the argument was made](#how-the-argument-was-made)).
- **Red test:** a test whose expected value comes from a spec, an ADR or the owner's goal, and which fails against the current code on purpose until the code is fixed.
- **Characterised test:** a test that pins today's behaviour without a source for the expected value, marked "characterised, not derived".
- **Mutant:** a copy of the code with one small deliberate change. A test suite **kills** it when at least one test fails.
- **D8, D12:** owner decisions recorded in ADR 0006 and ADR 0007. D8: every page load starts offline, and only an explicit click goes online. D12: the online mode runs only on an origin of its own; a build served from `<account>.github.io` must not contain it (ADR 0006, line 364).
- **Assumption IDs:** `AS-A` numbers the assumptions of claim A, `AS-B` those of claim B.
- **Abbreviations:**
  - architecture decision record (ADR); Content Security Policy (CSP); continuous integration (CI); Datagram Transport Layer Security (DTLS);
  - Traversal Using Relays around NAT (TURN) and Session Traversal Utilities for NAT (STUN); network address translation (NAT); Transmission Control Protocol (TCP); local area network (LAN);
  - Coordinated Universal Time (UTC); Web Application Firewall (WAF); HTTP Strict Transport Security (HSTS); Request for Comments (RFC), the Internet standards series; Secure Hash Algorithm (SHA); JavaScript XML (JSX), the markup syntax of React; frequently asked questions (FAQ); MDN Web Docs (MDN), Mozilla's web reference;
  - megabyte and gigabyte (MB, GB): 10⁶ and 10⁹ bytes; Mbit/s and Gbit/s: 10⁶ and 10⁹ bits per second.

## Scope and the owner's proportionality rule

The argument covers:

| Part | Files |
|---|---|
| Client of the online mode: activation gate, signalling client, message layer, acceptance rules, sessions, store, join page | `web/src/online/`, `web/src/join-main.ts`, `web/join/index.html` |
| The Worker, only where claim A needs it: the outbound TURN call, the TURN budget, the frame limits | `signal/src/` |
| The CSP of the app page and the join page | `web/tooling/csp.ts`, `web/vite.config.ts`, `web/join/index.html` |
| The pipeline that builds and serves the app | `.github/workflows/pages.yml`, `.github/workflows/ci.yml`, `.github/dependabot.yml`, `docs/supply-chain.md` |

It does not cover: the game layer of phase P5 and the online screens of phase P6, which do not exist yet; the offline engines; Cloudflare, the browsers and the TURN provider as attackers; the owner's Cloudflare and GitHub accounts; and the configuration that phase P7 sets in the owner's infrastructure repository.

The owner set this rule for weighing findings on 2026-12-08:

1. A finding is weighed first by harm to third parties (traffic or data aimed at someone who is not a player), then by cost to the owner (money, quota, availability of the service), then by the privacy promises of ADR 0007.
2. Exotic attacks on a user's own local data weigh less: the browser already protects that data, the application stores little worth protecting, and a user can reset the online identity or stay offline.
3. A finding needs a concrete input or scenario and a source for the expected behaviour: a spec, an ADR, platform documentation with URL and date, or the owner's goal. Without such a source it is a question for the owner, not a bug.

Origin: the owner's proportionality note of 2026-12-08, given to every step of this analysis.
Rationale: the browser already protects a user's local data, and a user who suspects a problem can reset the online identity or stay offline. Harm to people outside the game and the owner's bill are risks that such a reset cannot undo. A source for the expected value keeps a reviewer's taste from turning into a bug report.
Limits: the rule weighs findings; it does not exempt them. A local finding with a source is still a bug, only a lower one. Severities in this document follow the rule and are judgements.

## How the argument was made

The analysis of 2026-12-09 ran after three review rounds of this wave. Those rounds found and fixed G-1 to G-7, R2-1 to R2-5 and R3-1 to R3-3, each after a test that failed first. Then:

1. Two informal proofs, one per claim, split each claim into lemmas, argued each lemma from the code, and tried to break it. Claim A used scratch tests in a copy of the working tree and browser measurements with Playwright. Claim B used scratch tests with the repository's fakes (fake clock, fake peer connection, fake signalling server). New findings of claim A carry the IDs `A-NF-`, those of claim B `B-NF-`.
2. A fix step fixed A-NF-2 and B-NF-2 to B-NF-5, each after a test that failed first.
3. A CSP step wrote the policy of the app page (G-6) and a browser listener that fails a test on any CSP violation.
4. A test step turned the proofs' testable obligations into tests and ran a manual mutation check. It found OT-1.
5. This document collects the result. Its writer did not take part in the analysis. The writer re-ran the unit suites, the type checks and the CSP browser test, and checked every code reference.

The proofs read the code before the fixes of step 2. For those lemmas this document rests on the regression tests and on a re-reading by the writer, not on a second analysis; their status stays as the analysis gave it.

## Claim A: third parties and the owner's cost

**Claim examined:** under an attacker budget (k, D, V, T):

- (A1) the Worker and the honest clients send traffic to a third party only within an explicit function of the budget;
- (A2) the owner's cost per UTC day is bounded by an explicit function of the budget;
- (A3) no outsider input chooses a destination other than the fixed platform endpoints and the players' own peers.

**Result:** A1 and A2 hold only in the weakened form of the [bound table](#the-bound-in-numbers). Several rows of that table depend on platform facts that were not measured on the edge. A3 does not hold for ICE connectivity checks (A-NF-1). The bytes that TURN relays for an attacker are bounded only by the platform, and probably not on the owner's bill (A-NF-3). The per-session credential bound of the transport spec broke under a timed `0x08` (A-NF-2); that is fixed.

### Adversary of claim A

A remote attacker with k IP pseudonyms, each sending at the highest rate the limits allow; any number of WebSocket connections within the caps (8 per pseudonym, 1,000 in total); its own uplink bandwidth B_att; and time T. It has D devices paired with honest users, so it can seal any signalling blob to those victims, complete or refuse WebRTC sessions, open a DataChannel and trickle candidates. It can time messages to about 100 ms of events it can predict, such as the 540 s renewal clock. It cannot break TLS, cannot spoof a source address over TCP, and controls neither the owner's Cloudflare account, the TURN provider nor the code served at the app origin (ADR 0006, "Actors and trust assumptions"). A stranger without a pair secret is the case D = 0. That the hello or `turn` reply of the service could aim clients at a third party is an assumption ([AS-A10](#assumptions-of-claim-a)), not a capability of this attacker.

### Assumptions of claim A

Kinds: **platform** (Cloudflare or browser behaviour), **config** (what P7 deploys), **spec** (a statement of a spec or an open finding taken as given), **environment** (the state of the code or the test set-up). When the platform changes a limit, a price or a behaviour, re-check every row of the [bound table](#the-bound-in-numbers) in the column "Used by".

| ID | Kind | Statement | Source, date, certainty | Used by |
|---|---|---|---|---|
| AS-A1 | platform | Cloudflare Realtime TURN refuses `CreatePermission` and `ChannelBind` toward private, loopback, link-local, multicast and BYOIP ranges, so TURN relays only to public addresses. | <https://developers.cloudflare.com/realtime/turn/faq/>, read 2026-12-09 | rows 4, 5 |
| AS-A2 | platform | Each TURN allocation is limited to about 5 new peer IP addresses per second, 5 to 10 kpps and 50 to 100 Mbit/s, with higher bursts; above that, packets are dropped. The limits apply per allocation, not per account. | <https://developers.cloudflare.com/realtime/turn/>, section "Limits", read 2026-12-09 | rows 4, 5, 6 |
| AS-A3 | platform | Cloudflare bills TURN at 0.05 USD per GB, for bytes outbound from Cloudflare to the TURN client; the first 1,000 GB a month are free. Bytes that the relay sends to a peer are not named as billed. | <https://developers.cloudflare.com/realtime/turn/>, read 2026-12-09; ADR 0005, "Cloudflare: limits and prices" | rows 5, 6 |
| AS-A4 | platform | One credential creates one allocation, which ends shortly after the 600 s credential expires; a refresh needs a valid credential. Whether one credential can create several allocations is unconfirmed. | ADR 0005, bullet "TURN has no spending limit" (unconfirmed there); TURN FAQ, read 2026-12-09; service argument AS-25 | rows 5, 6 |
| AS-A5 | platform | Chromium (HeadlessChrome 156.0.8078.4) and WebKit (Playwright 1.64.1 builds) accept every remote candidate (500 added, loopback included) and send only 100-byte STUN Binding requests, about 16 to 18 per second per PC whatever the number of candidates. They check an unanswered pair for at most about 15 s: 241 packets (Chromium) or 275 (WebKit) to a single candidate. Firefox sent nothing to loopback targets; public targets were not measured. A hostname candidate `localhost` produced no packet in Chromium; whether a DNS query left was not observed. | measured 2026-12-09 on macOS loopback, probe scripts not stored | row 4 |
| AS-A6 | platform | A browser sends DataChannel and DTLS data only on a candidate pair that passed an ICE check with the right credentials, and stops when consent freshness fails (RFC 8445, RFC 7675). A third party that does not speak ICE gets STUN checks only. | transport spec, "Interruptions and ICE restarts"; RFCs not re-read; consistent with the measurement of AS-A5 | row 4 |
| AS-A7 | platform | Every Worker response and frame returns over a TCP/TLS connection that the requester opened, so a spoofed source address cannot aim the Worker at a third party. | general knowledge of TCP; not re-read 2026-12-09 | row 1 |
| AS-A8 | platform | Cloudflare bills incoming WebSocket messages 20 to 1 as DO requests; the exact ping answered by the auto-response is free; the `ratelimit` bindings count approximately and per location. | signal spec, "Rate limits" and "Decided" (Cloudflare docs read 2026-12-06) | rows 7, 8 |
| AS-A9 | spec | Exactly one DO instance, named `v2`, serves all connections, so the TURN budget, the caps and the shared buckets are global. | signal spec, "Decided", row "Sharding"; `signal/src/rendezvous.ts`, `rendezvousStub` | rows 5, 6, 7 |
| AS-A10 | config | The owner sets the hello STUN list (`STUN_URLS`, phase P7), Cloudflare sets the TURN servers, and neither the Worker, the owner's account nor the provider is compromised. The client accepts the ICE servers of a `turn` reply in any number and form (`web/src/online/transport/signalling-client.ts:94-100` and `:542-544`); Chromium 156 accepted 2,000 ICE servers in the constructor and in `setConfiguration` (measured 2026-12-09). | signal spec, "TURN credentials" and "Decided"; ADR 0006, trust assumptions | row 3 |
| AS-A11 | platform | A dropped connection whose client never answers the Close frame keeps sending billed frames until the platform ends it (service argument, finding G2-1; check P7-3). These frames are outside every bound below. | signal spec, "Rate limits" and "Checks for phase P7", 2026-12-08 | row 9 |
| AS-A12 | config | Refused upgrades (429 from `RL_CONNECT` or a cap) have no bound in code; the WAF rule of phase P7 bounds them. | signal spec, "Security goals", (a), row "Worker requests" | row 8 |
| AS-A13 | environment | The deployed Worker equals `signal/src/`. Open finding R3-4 (supply-chain entries for `signal/` incomplete) is taken as no drift of the build. | finding R3-4, 2026-12-09 | all rows |
| AS-A14 | spec | A victim's session with an attacker's device can become live only as [Live session](#terms) says. R accepts at most 50 offers per contact and UTC day, at least 2 s apart. | transport spec, "Signalling acceptance" and "Timeouts and bounds"; `web/src/online/transport/acceptance.ts:120-148`, `web/src/online/contacts/store.ts:25` | row 4 |

### The bound in numbers

Notation: k, D, V as in [Terms](#terms); D_v is the number of attacker devices with a live session to victim v; c ≈ 16 to 18 packets per second (AS-A5).

| Row | Quantity | Bound | Bounded by | Used by (re-check when it changes) |
|---|---|---|---|---|
| 1 | Bytes from the Worker to a third party | 0. The only outbound request goes to `https://rtc.live.cloudflare.com/v1/turn/keys/<TURN_KEY_ID>/credentials/generate-ice-servers` with `redirect: "manual"`. Frames go only to sockets that the DO accepted. | code: lemmas A-L1, A-L2 | AS-A7 |
| 2 | WebSocket traffic of an honest client to a third party | 0. The URL is fixed at build time. | code: A-L3 | — |
| 3 | STUN and TURN server traffic of an honest client | Only to the hello STUN list (at most 1 entry, at most 16 `stun:` or `stuns:` URLs, no credential, public hosts only since the fix of B-NF-2) and to the servers of the `turn` reply. | code for the hello list; for the `turn` reply only AS-A10 (B-NF-1) | AS-A10 |
| 4 | Connectivity checks of an honest browser to addresses that a paired contact names (A-NF-1) | At most c × min(3, D_v) packets per second per victim. A session is live during set-up (at most 30 s plus 15 s) and for at most 86,400 s after the DataChannel opens; a victim accepts at most 50 new sessions per attacker device per day. Per victim, attacker device and day: about 16 × 86,400 ≈ 1.4 × 10⁶ packets ≈ 138 MB. Toward one target T over all victims: c × Σ_v min(3, D_v) packets per second, for example about 1,600 packets per second ≈ 1.3 Mbit/s with V = 100 and one device each. One relay frame of about 290 bytes draws up to 241 (Chromium) or 275 (WebKit) packets of 100 bytes to one address, a byte ratio of about 83 to 95; the per-PC pace c binds before that ratio matters. Targets include loopback and LAN addresses in Chromium and WebKit; in relay-only mode only public addresses, at most 5 new ones per second per allocation. | code: 3 PCs per installation, 1 per contact, 50 offers a day, 24 h lifetime, 1,024 characters per candidate. Platform: the pace c and the 15 s per pair. Nothing bounds the number of candidates or their addresses. | AS-A1, AS-A2, AS-A5, AS-A6, AS-A14 |
| 5 | Bytes that the attacker relays through the service's TURN credentials to a third party (A-NF-3) | N_cred × min(B_att, about 100 Mbit/s) × (600 s + L_alloc), where N_cred ≤ min(5 × k per minute, 200 − used) per UTC day and L_alloc, the time an allocation outlives its credential, is unknown. About 1,500 GB a day at 100 Mbit/s and L_alloc ≈ 0, or about 20 Gbit/s for 10 minutes if all 200 run at once. With k = 2 and no pairing, the attacker gets the day's 200 credentials in 20 minutes; with k ≥ 40, in one minute. No amplification: TURN forwards only what the attacker sends, but the target sees Cloudflare addresses, not the attacker's. | code: the count of 200 (tested: 300 concurrent requests gave 200 credentials and 200 provider calls), the 600 s, the peer rule. Platform: everything else. | AS-A1, AS-A2, AS-A3, AS-A4, AS-A9 |
| 6 | Owner's money per day on Workers Free | Only TURN bytes to TURN clients cost money: at most 200 × about 7.5 GB = 1,500 GB ≈ 75 USD a day once the free 1,000 GB of the month are used. Holds only under the unconfirmed AS-A2 and AS-A4. Relay traffic aimed at third parties (row 5) probably does not appear on this bill (AS-A3). | code: 200 a day; platform: the rest | AS-A2, AS-A3, AS-A4, AS-A9 |
| 7 | DO requests (quota, not money) | About 8,648 a day for an address that keeps its connections and about 203,000 for one that reconnects. | code: A-L6; platform: billing 20 to 1 | AS-A8, AS-A9 |
| 8 | Worker requests (quota) | 28,800 accepted upgrades per address and day (`RL_CONNECT` 20 per 60 s), plus refused upgrades without a code bound. | code and the WAF rule of P7 | AS-A8, AS-A12 |
| 9 | Frames of dropped connections (quota) | No bound in code. | platform only | AS-A11 |
| 10 | Billed frames and upgrades of an honest client | At most 10 + t billed frames in any t seconds on one connection; at most 7 upgrades in its first 60 s, then about 1 per 10 s when nudged and otherwise 1 per 60 s; no further attempt after 10 attempts in a row without a hello. | code: A-L7 | — |
| 11 | TURN credentials per relayed session | 1 at the start plus 1 per 540 s, also when a contact times a `0x08` against the renewal (since the fix of A-NF-2). The 200 a day and `RL_TURN` at 5 per minute per victim pseudonym cap the total in any case. | code: A-L9 after the fix | AS-A9 |
| 12 | Cost on Workers Paid | Not converted into money; the signal spec does not convert it either. | — | — |

### Lemmas of claim A

| ID | Statement | Argument and code | Status |
|---|---|---|---|
| A-L1 | The Worker makes exactly one kind of outbound request, to the fixed TURN API origin; no client value enters its URL, headers or body, and it never follows a redirect. | The only `fetch` in `signal/src/` is `signal/src/rendezvous.ts:713`; `signal/src/index.ts:60` calls the DO stub, which is not outbound. The URL uses the constant `TURN_API_ORIGIN` (`signal/src/turn.ts:22`) and the secret key ID through `encodeURIComponent` (`:65`); the headers carry the secret token and a fixed content type, the body `{ttl: 600}` (`:67-68`); `redirect: "manual"` (`:69`) and a non-2xx answer gives `null` (`:72`). The call runs only after the checks `not_subscribed`, `no_peer`, `RL_TURN` and the budget (`signal/src/rendezvous.ts:697-712`). A search for `fetch`, `connect(` and `cloudflare:sockets` found nothing else. | discharged |
| A-L2 | Every frame of the DO goes to a socket that the DO accepted: the requester, or another holder of a token that the requester holds. | `send()` (`signal/src/rendezvous.ts:286`) is called for the requester, for holders of a held token (`:413`), and for the last holder on release or subscribe (`:374`, `:396-397`). The holder table holds only accepted sockets (`:142-155`). Every socket was opened by its own client over TCP/TLS (AS-A7). | discharged |
| A-L3 | An honest client opens WebSockets only to the build-time `VITE_ML_SIGNAL_URL`, which must be `wss:`, or `ws:` on loopback, without credentials. | `web/src/online/gate.ts:121-122` reads only `import.meta.env.VITE_ML_SIGNAL_URL` and checks it with `isValidSignalUrl` (`:23-34`); `:141` passes it on; `web/src/online/transport/index.ts:102` and `:135-137` give it to the signalling client, whose only socket call is `this.#d.sockets(this.#d.url)` (`web/src/online/transport/signalling-client.ts:359`). No frame, invite or stored value changes the URL; an invite carries a fingerprint and a secret only. | discharged |
| A-L4 | The ICE servers of every PC come only from the hello STUN list and the `turn` reply of the current connection. | `#config` (`web/src/online/transport/session.ts:264-266`) gets either the hello list or the credentials (`:277-283`, `:302-308`); `#applyCredentials` (`:358-362`) merges both. The hello list is checked by `isStunList` (`signalling-client.ts:126-134`, with the host check of `:107-124`); the `turn` reply only by `isIceServers` (`:94-100`, `:542-544`), which accepts any count, scheme and host. The Worker copies the provider's answer through `cleanIceServer` (`signal/src/turn.ts:27-43`), bounded to 65,536 characters (`:74`). | discharged only under AS-A10 |
| A-L5 | No UTC day sees more than 200 credentials, whatever k is, and the provider is called at most 200 times a day for credentials that are handed out. | The check `used + turnInFlight >= 200` (`signal/src/rendezvous.ts:712`) and the increment (`:714`) run with no await between them, so concurrent requests see each other. A credential is handed out only after `countTurnCredential` (`:687-693`, `:722-726`), which takes the day key at count time. A failed provider call counts nothing (`:718-721`). One DO holds the counter (AS-A9). The bound is per UTC day: 200 at 23:59 and 200 at 00:00 is allowed. Failed provider calls are bounded only by `RL_TURN`. | discharged |
| A-L6 | Per pseudonym, the request quota used per day is bounded by the constants. | `signal/src/limits.ts:3-38` and the `ratelimits` of `signal/wrangler.jsonc:18-21`; bucket order at `signal/src/rendezvous.ts:762-765`, abuse close at `:299-305`, caps at `:194`. A frame of a dropped connection takes no token (`:746`; AS-A11). The service argument and its tests cover the arithmetic. | discharged |
| A-L7 | An honest installation sends at most 10 + t billed frames in any t seconds on one connection, opens upgrades only at the paced rate, and stops after 10 attempts without a hello. | The bucket refills 1 per ms up to 10,000 milli-tokens (`signalling-client.ts:678-682`); `#pump` waits while it is below 1,000 or while a `rate_limited` pause runs (`:688-711`) and spends 1,000 per frame (`:720`). Each connect refills the bucket (`:339`). Backoff with a factor of 0.8 to 1.2 (`:465-473`), `MAX_ATTEMPTS` (`:62`), `nudge` at most once per 10 s and never below the floor after 1003, 1008 or 1009 (`:241-250`). `retryAfter` outside 1 to 60 closes the socket (`:547`, fix of R2-4). | discharged |
| A-L8 | Every address that an honest PC checks is an address of the contact's own peer (A3 for the peer path). | `#onCandidate` (`session.ts:420-438`) accepts any JSON object with a string `candidate` of at most 1,024 characters and passes it to `addIceCandidate` without an address check. Offer, answer and restart SDP go unchanged to `setRemoteDescription` (`:309`, `:414`, `:515`, `:527`). Acceptance passes every `0x03` of a live session with a rising sequence number, with no count limit (`acceptance.ts:92-96`). Scratch test: 2,000 forged candidates (127.0.0.1, 10.0.0.1, 192.168.1.1, 198.51.100.7:53, 203.0.113.9:123, a host name) all reached `addIceCandidate`; a forged `0x02` with 150 `a=candidate` lines reached `setRemoteDescription` unchanged. This is A-NF-1. | not discharged |
| A-L9 | A relayed session draws at most one credential per 540 s plus the first (transport spec, line 592). | Broken by the analysis: a restart that began while the renewal's `turn` request was in flight saw the old credentials and fetched again. With a 200 ms round trip and a `0x08` 100 ms after each renewal timer, 13 windows over 2 h gave 26 `turn` calls instead of at most 13 (A-NF-2). Fixed after the analysis: a renewal in flight counts as young (`session.ts:483`, `:573-579`). | not discharged; fixed, not argued again |
| A-L10 | The bytes that the service's TURN credentials carry to a third party are bounded. | The code bounds only the number of credentials (A-L5), their lifetime of 600 s and the peer rule (`signal/src/rendezvous.ts:699`). TURN relays to any public address the holder names (AS-A1); bytes, allocations per credential and allocation lifetime are platform facts (AS-A2, AS-A4). The cost alarm and kill switch of ADR 0005, "Requirements for P7", condition 2, may not see this use (AS-A3). This is A-NF-3. | not discharged |
| A-L11 | Without a pair secret, an outsider cannot make an honest client contact a new destination; with a known presence token it can only make the client send paced frames to the Worker. | `Hub.onRelay` drops blobs on unknown tokens (`web/src/online/transport/hub.ts:330-333`); `openSignal` needs the pair key (`:343-348`); a presence change starts at most one outstanding probe per contact, whose ping goes through the paced client (A-L7). | discharged |

### Attempts to break claim A

| Idea | Input | Result |
|---|---|---|
| How many packets does an honest browser send to a forged candidate that never answers? | Chromium, two PCs, the answer's own candidates removed, 1 forged host candidate on a local UDP listener, 45 s | 241 STUN packets, 24,100 bytes, all within 15 s, then silence |
| Do many candidates multiply the traffic? | 50 and 500 forged loopback candidates, 60 s each | All accepted. 290 packets in about 18 s for 50; 739 packets in about 46 s for 500, every target reached. The pace stayed at about 16 per second per PC. |
| Does a connected session still check candidates trickled later? | Two connected PCs, then 60 forged candidates at 2 per second | The session stayed connected; 524 packets reached all 60 targets, each for at most 15 s. A contact can keep feeding targets for the whole session. |
| Other engines | Firefox and WebKit, 1 and 200 candidates, 50 s | WebKit: 275 packets for 1 candidate, 475 for 200 in 26 s. Firefox: 0 packets to loopback; public targets not measured. |
| A host name chosen by the contact | candidate host `localhost`, Chromium, 30 s | Accepted; 0 packets reached 127.0.0.1; DNS not observed |
| A huge ICE server list from the service | 1 to 2,000 `stun:` and `turn:` servers on 127.0.0.x in the constructor and `setConfiguration`, nothing sent | Chromium 156 accepted all; recorded as AS-A10, not as a finding |
| Forged candidates in a live session (scratch test) | 2,000 `0x03` blobs with loopback, private, public and host-name addresses | All reached `addIceCandidate`; the session stayed open (A-NF-1) |
| Forged SDP candidates (scratch test) | a `0x02` with 150 `a=candidate` lines, under 16,384 bytes | All 150 reached `setRemoteDescription` |
| `0x08` storm on a relayed session, `turn` answering at once | 2 h simulated, a `0x08` at each 540 s renewal instant | 14 `turn` calls for 13 windows: held |
| `0x08` while the renewal's `turn` request is in flight | `turn` answers after 200 ms; a `0x08` 100 ms after each renewal timer, 13 windows | 26 calls instead of at most 13: broken (A-NF-2, now fixed) |
| Break the global budget with many addresses | 60 address pairs on distinct `/64`s, 5 concurrent `turn` requests each, `RL_TURN` always yes, provider answering after 20 ms | 200 granted, 200 provider calls, the rest `turn_unavailable`: held |
| Another outbound path of the Worker | search for `fetch`, `connect(`, `cloudflare:sockets`, `new Request` in `signal/src/` | Only the TURN call and the DO stub: A-L1 holds |
| Can an invite, a frame or the store change the signalling URL? | search for `WebSocket`, `fetch`, `sendBeacon`, `EventSource`, `location` in `web/src/` (tests excluded) | The URL comes only from `import.meta.env`: A-L3 holds |

## Claim B: the client of the online mode

**Claim examined:**

- (B1) no string from an attacker (a peer, the signalling service, an invite link or a stored record) is interpreted as markup or code;
- (B2) no inbound channel lets a peer or the service make the client use more than an explicit bound of memory, CPU, storage or outbound traffic per unit of time;
- (B3) the offline mode, "Delete all online data" and "Reset online identity" work whatever the activation and connection state.

The inbound channels are: (1) frames of the service on the WebSocket, (2) relayed blobs routed by `Hub.onRelay`, (3) DataChannel messages, (4) mailbox slots, (5) the join-page fragment and pasted invite text, (6) records read from IndexedDB, and (7) `BroadcastChannel` messages of tabs of the same origin, which are trusted.

**Result:** B1 holds for the code that exists; P5 and P6, which will render names and payloads, do not exist yet. B2 holds for each inbound item, which costs work in proportion to its size; it does not hold per unit of time, because the client has no inbound rate limit, and it does not hold for the ICE servers of a `turn` reply (B-NF-1). B3 holds for the offline mode and for "Delete all online data"; for "Reset online identity" it depends on how P6 offers the control. The analysis broke four further bounds (B-NF-2 to B-NF-5); they are fixed. The test step found a fifth (OT-1); it is open.

### Adversaries of claim B

Two adversaries, taken separately:

- **A malicious contact.** It holds a valid pair secret and can send any sealed signalling blob of any type, sequence number and session ID, at the relay rate the service grants a sender (signal spec, rule C2 and "Rate limits"). It can send any SDP and candidate inside blobs of up to 16,384 bytes, and any DataChannel message once a session is open. It cannot forge blobs of other contacts.
- **A malicious or compromised signalling service,** or a network position that can only delay its TCP stream. It can send any text frame up to the client's bound of 131,072 UTF-16 units, at any rate the network carries; delay or withhold replies up to the reply timeout of 15 s; and replay any relayed blob within the 300 s skew window. It cannot decrypt or forge sealed blobs.

Not in the model: the code of the app origin (ADR 0006 trusts it), tabs of the same origin, a local attacker with access to IndexedDB, and the browser itself.

### Assumptions of claim B

| ID | Kind | Statement | Source, date, certainty |
|---|---|---|---|
| AS-B1 | platform | `JSON.parse` creates an own property for a `__proto__` key and never changes a prototype. | ECMAScript, `JSON.parse`; not re-read 2026-12-09 |
| AS-B2 | environment | P5 and P6 do not exist; no online string is rendered anywhere. Nothing outside `web/src/online/` imports it, except one dynamic `import()` in `web/src/join-main.ts:17`. | search of `web/src/`, 2026-12-09 |
| AS-B3 | config | The app page carries the CSP of [The Content Security Policy of the app](#the-content-security-policy-of-the-app), without `'unsafe-eval'` and `'unsafe-inline'`. It backs up B1. | `web/tooling/csp.ts`; browser test `web/e2e/csp.spec.ts`, run 2026-12-09 |
| AS-B4 | spec | An honest service limits the relay rate of each sender, so the service, not the client, bounds the rate of a contact's relayed blobs. | signal spec, rule C2 and "Rate limits" |
| AS-B5 | environment | Opening a forged 16,384-byte blob with a valid header costs about 0.06 ms (about 274 MB/s) in Node on the analysis machine. A phone is slower by an unmeasured factor. Without the bench self-ratio check this is an order of magnitude only. | measured 2026-12-09 in a scratch test |
| AS-B6 | platform | CSP `connect-src` does not govern WebRTC ICE traffic. | comment in `web/tooling/csp.ts:18-20`; not verified |
| AS-B7 | platform | How browsers treat a configuration with hundreds of TURN or STUN servers was not measured. | not measured, 2026-12-09 |
| AS-B8 | platform | An IndexedDB read-write transaction completes in later tasks than the one that opened it, so code that awaits `acceptOffer` yields to other promise chains. | W3C Indexed Database API 3.0, transaction lifecycle; general knowledge |
| AS-B9 | environment | The fakes in `web/src/online/transport/testing/` model the specs, not the browser. | headers of `fake-server.ts`, `fake-peer.ts`, `session-rig.ts`, read 2026-12-09 |

### Bounds of claim B

Bounds that the code states and that held in the analysis:

| Quantity | Bound | Code |
|---|---|---|
| Frame of the service | 131,072 UTF-16 units, checked before `JSON.parse` | `web/src/online/transport/signalling-client.ts:70`, `:495` |
| Relay blob, mailbox slot | 16,384 bytes | `signal/src/protocol.ts:9`; `signalling-client.ts:135` |
| Hello STUN list | 1 entry, 16 `stun:`/`stuns:` URLs, no credential, no loopback, private, link-local, unique-local or local host name | `signalling-client.ts:102-134` |
| Billed frames sent | 10 + t in any t seconds per connection | `signalling-client.ts:678-720` |
| Presence queue | 1 ping and 1 pong per contact | `signalling-client.ts:666-676` |
| Mailbox requests in flight | 1 | `signalling-client.ts:691-694` |
| Subscribe frames per change | 16 | `signalling-client.ts:72` |
| DataChannel message | 16,384 bytes, checked before queueing | `web/src/online/transport/session.ts:71`, `:654` |
| Records per direction, session lifetime | 2²⁴; 86,400,000 ms | `web/src/online/crypto/record.ts:23-24`; `session.ts:624` |
| Restarts in a row | 3 | `session.ts:65`, `:400`, `:560` |
| TURN credentials per session | 1 at the start plus 1 per 540 s | `session.ts:478-508`, `:570-587` |
| Sessions | 1 per contact and 3 in total; not held for `connect()` against a pending offer (OT-1) | `acceptance.ts:18`, `:130-134`; `web/src/online/transport/index.ts:60`, `:382` |
| Sequence table | entries of the last 15 minutes plus a sweep interval of 1 minute | `acceptance.ts:113-118` |
| Stored seen-set | 50 offers per contact and UTC day | `web/src/online/contacts/store.ts:25`, `:497` |
| Pairings and contacts | 96 | `store.ts:318` |

Bounds that do not exist:

- inbound frames, relay blobs and DataChannel messages per unit of time; memory is bounded by bandwidth times processing cost (AS-B4, AS-B5);
- the number and hosts of the servers of a `turn` reply (B-NF-1);
- the number and addresses of remote candidates over a session (A-NF-1); the transport spec asks to pass each valid candidate on;
- the entries of the message layer's outgoing sequence table `#seqOut` (`hub.ts:66`, `:364-366`), which is never swept.

### Lemmas of claim B

| ID | Statement | Argument and code | Status |
|---|---|---|---|
| B-L1 | No string from an inbound channel reaches a markup or code sink. | The sinks in `web/src/` outside tests receive constants only: `web/src/ui/primitives.tsx:8` (`SPRITE_DEFS`) and `web/src/bench/page.ts:22`, `:52` (local engine IDs). `web/src/online/` writes no DOM; its `import()` calls take literal paths. The join page's one DOM write is `setAttribute('data-join', state.kind)` (`web/src/join-main.ts:21`), where `kind` is one of three literals (`:10`). Contact names are local input. App payloads leave as strings and bytes; no consumer exists yet (AS-B2). The CSP backs this up (AS-B3). | discharged |
| B-L2 | Every attacker string is parsed strictly, and a failure is a drop or a close, never a partial interpretation. | Invite: anchored regex of fixed length (`web/src/online/crypto/invite.ts:18`). Frame of the service: size before `JSON.parse`, then per-type field checks (`signalling-client.ts:493-548`). Relay blob: size, header, AEAD open, skew of at most 300 s (`web/src/online/crypto/signalling.ts:81-97`). Candidate: a fresh object built from four typed keys (`session.ts:420-435`). Stored records: `validContact` and `validPairing` return clean copies and never throw (`web/src/online/contacts/records.ts:28`, `:47`). | discharged |
| B-L3 | The work and memory of one inbound item are bounded by its size, and no inbound item causes an unbounded number of outbound frames. | Per item: one parse, one pass over presence arrays, one decode, one acceptance check; an IndexedDB transaction only for an offer that passed every in-memory rule (`acceptance.ts:120-148`). Outbound per inbound item: at most one pong per contact, one `0x07` per `0x06`, one restart per `0x08` up to 3 in a row, one answer per accepted `0x01`; all paced (B-L4). Per unit of time not discharged: the chains of `Hub.onRelay` (`hub.ts:334-337`) and the DataChannel receive chain (`session.ts:655`) hold every item that has arrived until it is processed. | not discharged |
| B-L4 | Over any t seconds the client sends at most 10 + t billed frames per connection, whatever the peer or the service sends. | as A-L7 | discharged |
| B-L5 | The hello STUN servers are bounded in number, scheme and credentials, and name no loopback, private or link-local host. | Broken by the analysis: `stun:127.0.0.1:22`, `stun:192.168.0.1:80`, `stun:10.0.0.1:445`, `stun:[::1]:631` and `stun:169.254.169.254:80` passed (B-NF-2). Fixed after the analysis by `isPublicStunHost` (`signalling-client.ts:107-124`). | not discharged; fixed, not argued again |
| B-L6 | The ICE servers of a `turn` reply are bounded in number, scheme and host before they reach the browser. | `isIceServers` (`signalling-client.ts:94-100`) checks only that `urls` are strings. Scratch test: a reply with 1,500 `turn:` servers on third-party hosts was accepted and reached the first configuration of a relay-only session (B-NF-1). | not discharged |
| B-L7 | A contact cannot make a session fetch credentials faster than 1 plus 1 per 540 s. | Fallback guarded by `#fallbackStarted` (`session.ts:452-453`); restarts reuse credentials younger than 540 s (`:483`); renewal once per 540 s while the local selected candidate is a relay (`:570-587`); at most 3 restarts in a row (`:397-403`). | discharged (the timing case of A-L9 was found by claim A) |
| B-L8 | At most one live session per contact and at most 3 in total (transport spec, "Sessions at a time", line 631). | Broken by the analysis: offers of two contacts run on two message chains, both read the same session count, and both passed while `acceptOffer` was pending (B-NF-4). Fixed after the analysis: a pending accept holds a slot (`acceptance.ts:54`, `:134-144`). The test step then found that `connect()` does not see pending accepts (`index.ts:381-382`): OT-1, open. | not discharged |
| B-L9 | Every session ends within a bounded time when the peer or the path disappears, and no set-up timer ends a session that has opened. | Broken by the analysis twice. A reply of the service to the own `0x01` or `0x02` that arrived after the DataChannel opened armed the 30 s clock afterwards and failed the open session (B-NF-3). A fallback `turn` request that could not be made escaped as an unhandled rejection, and the session failed later with the wrong cause (B-NF-5). Fixed after the analysis: `late` at `session.ts:290`, `:317`, and the `catch` at `:334-340`. | not discharged; fixed, not argued again |
| B-L10 | A DataChannel message above 16,384 bytes, of the wrong type, or out of handshake order ends the session. | Type and size before queueing (`session.ts:647-655`); each handshake message goes to exactly the next step, whose failure ends the session (`:664-686`); after open, the record layer enforces counters (`:688-696`). | discharged |
| B-L11 | Maps keyed by attacker-chosen values stay bounded. | The acceptance sequence table is swept once a minute (`acceptance.ts:113-118`, fix of G-7); other maps are keyed by contact (at most 96). Not discharged: `#seqOut` in `hub.ts:66` gets one entry per contact and session ID that this side sends on and is never deleted; its growth depends on whether P5 answers under session IDs that a peer chose. | not discharged |
| B-L12 | No inbound channel makes the client store more than an explicit bound. | Only an offer that passed every in-memory rule reaches `acceptOffer`, which writes one seen row and one count row, refuses the 51st per contact and day, and deletes rows older than 15 minutes (`store.ts:497`); contacts and pairings at most 96. | discharged |
| B-L13 | The offline mode does not depend on any online state. | No module outside `web/src/online/` imports it statically; the join page loads it with one dynamic import (`join-main.ts:17`). Activation lives in module memory and starts offline at each load (`gate.ts:53`). P6 has not wired the gate yet, so this needs a re-check then. | discharged |
| B-L14 | "Delete all online data" works in every activation and connection state and leaves every tab offline. | `deleteAllOnlineData` (`store.ts:256`) needs no consent and no network; it broadcasts, closes the stores of the tab and deletes the database. Each online instance then reads a closed store and shuts down (`index.ts:302-314`); the gate maps that to `offline-default` (`gate.ts:154-161`). A running `openOnline` cannot recreate the database (`store.ts:103-113`, fix of G-4). | discharged |
| B-L15 | "Reset online identity" works in every activation state and, in an online leader, drops the connection that claimed the old ID before the new tokens are subscribed. | In an online leader, a changed installation secret calls `renewClaim` before the new token set (`index.ts:294-295`; `signalling-client.ts:223-232`; fix of R2-1). Not discharged: the reset of the pairing runner needs a mailbox port that exists only in an activated instance, so whether P6 can offer the reset without going online is open; and live sessions with deleted contacts keep running. | not discharged |

### Attempts to break claim B

| Idea | Input | Result |
|---|---|---|
| Private hosts in the hello STUN list | the five hosts of B-L5 | Accepted (B-NF-2, now fixed) |
| A huge `turn` reply | 1,500 `turn:` servers with credentials on third-party hosts, under the frame bound | Accepted; reached the first configuration (B-NF-1) |
| A late reply to the own `0x01` or `0x02` | the service delivers the blob at once and its reply 10 s later; the peers connect | The open session failed 30 s after the reply; with a late `not-connected` at once (B-NF-3, now fixed) |
| Two contacts' offers at once with 2 sessions live | `acceptOffer` completing in a later task | Both passed: 4 sessions (B-NF-4, now fixed) |
| Flood of forged relay blobs | 2,000 random 16,384-byte blobs with a valid header | All dropped, about 0.06 ms each in Node; no explicit inbound bound |
| Fallback `turn` request that cannot be made | contact deleted during set-up, `turn()` rejects | One unhandled rejection; the session failed after 30 s with `failed` instead of at once with `no-path` (B-NF-5, now fixed) |
| The fixes of the review rounds | reading the fixed paths of R2-4, G-2, R3-1, G-7, R2-3, R3-2, G-3, G-1, R2-1 | No break found by reading |
| Markup sinks and prototype pollution | search for every sink; `__proto__` keys in frames and candidates | Only constants reach sinks; parsed objects are read by fixed keys |
| Presence toggling and ping replay by the service | alternating `on` and `off`; replay of one ping within 300 s | Each event costs one seal and at most one queued frame per contact, paced |

## Findings that were fixed

Each finding got a test whose expected value comes from a spec, an ADR or the owner's goal, and the step that fixed it reported that the test failed before the fix ("seen red"). Harm follows the [proportionality rule](#scope-and-the-owners-proportionality-rule). Paths are relative to `web/` unless they start with another directory.

| ID | Severity | Harm to | What was wrong | Test that failed first |
|---|---|---|---|---|
| G-1 | important | privacy promise | A tab that was online during "Reset online identity" kept the old identity and installation secret until reload | `src/online/transport/index.test.ts`, "a reconnect after the reset claims the connection ID of the new installation secret, never the old one" |
| G-2 | important | owner cost | A `0x08` from the contact started a restart with a fresh TURN credential each time, without the bound of 3 restarts | `src/online/transport/session.test.ts`, "a peer that sends a 0x08 again and again gets 3 restarts and no further turn request, then the session ends with lost" |
| G-3 | important | user | A restart after the relay fallback cancelled the 15 s clock of the relayed path and never re-armed it, so a session could stay live for ever | `src/online/transport/session.test.ts`, "a restart during the setup after the fallback re-arms the clock ..." |
| G-4 | minor | privacy promise | "Delete all online data" racing with `openStore()` recreated an empty database without consent | `src/online/contacts/store.test.ts`, "a deletion that lands between the consent check and the versioned open leaves no database and openStore rejects" |
| G-5 | minor | privacy promise | A second invite reached by a fragment navigation on an open join page was neither read nor removed from the address bar and history | `src/online/contacts/join-build.test.ts`, "a second invite reached by a same-document fragment navigation is removed from the address bar, handed over, and announced"; browser test in `e2e/online-contacts.spec.ts` |
| G-6 | minor | privacy promise | The app page of the online build carried no CSP, although ADR 0005 plans one with `connect-src` fixed at build time. No spec criterion owns it; a spec change is needed | `src/online/contacts/join-build.test.ts`, "the online build carries a Content Security Policy meta whose connect-src names the signalling origin and self, before any script"; `e2e/csp.spec.ts` |
| G-7 | minor | user | The sequence table of the acceptance rules never deleted an entry, so a contact could grow the victim's memory without bound | `src/online/transport/acceptance.test.ts`, "holds no entry older than 15 minutes plus a sweep interval ..." |
| R2-1 | important | privacy promise | Reset while online kept the socket that claimed the old connection ID and subscribed the new tokens on it (G-1 incomplete) | `src/online/transport/index.test.ts`, "the reset closes the connection that claimed the old ID; the new identity claims and subscribes on a new connection" |
| R2-2 | minor | third party | The hello STUN list was accepted in any form (TURN URLs with credentials, thousands of entries) and went into every direct-first session | `src/online/transport/signalling-client.test.ts`, "a hello whose stun list holds %s closes with 1000, gives the cause protocol and sends no claim" |
| R2-3 | minor | user | R's session never ended when I vanished during direct-first set-up. A spec change is needed | `src/online/transport/session.test.ts`, "R in setup whose ICE fails and whose 0x08 stays unanswered ends the session at 30,000 ms, not at 29,999 ms" |
| R2-4 | minor | user | A `rate_limited` error with `retryAfter` outside 1 to 60 was accepted; a large value turned the pacing pump into a busy loop | `src/online/transport/signalling-client.test.ts`, "rate_limited with retryAfter %s closes the socket with cause protocol and arms no pause" |
| R2-5 | minor | user | A second invite that arrived before the invite chunk loaded left the join page in state `none` (G-5 incomplete) | `src/join-main.test.ts`, "keeps the invite when a second read, started before the first finished, finds the handoff empty" |
| R3-1 | important | owner cost | Every restart of I fetched a fresh credential, and the restart bound reset at each `connected`, so a contact could draw one credential per restart (G-2 incomplete) | `src/online/transport/session.test.ts`, "restarts that connect again between them draw no new credentials within 540 s ..." |
| R3-2 | minor | user | R in direct-first set-up whose I vanished before any remote candidate stayed `connecting` for ever and held a session slot (R2-3 incomplete). A spec change is needed | `src/online/transport/session.test.ts`, "R in direct-first setup whose I sends nothing more ends the session at 30,000 ms after its 0x02, not at 29,999 ms" |
| R3-3 | minor | other: integrity of builds | The Gradle wrapper distribution restored from the CI cache ran without checksum verification, so code planted there once would persist into later builds and deploys | `web/tooling/workflow-cache.test.ts`, "... does not cache the Gradle wrapper distribution" |
| A-NF-2 | minor | owner cost | A restart that began while the renewal's `turn` request was in flight drew a second credential (R3-1 incomplete) | `src/online/transport/session.test.ts`, "a 0x08 that arrives while the turn request of a renewal is in flight draws no second turn request" |
| B-NF-2 | minor | third party | The hello STUN list still accepted loopback, private and link-local hosts (R2-2 incomplete) | `src/online/transport/signalling-client.test.ts`, the R2-2 test with the host cases |
| B-NF-3 | minor | user | A late reply to the own `0x01` or `0x02` ended a session that had already opened | `src/online/transport/session.test.ts`, "a send reply that arrives late, after the session opened, does not start the 30 s answer clock of the initiator" and its responder twin |
| B-NF-4 | minor | user | Offers of two contacts checked at the same time both passed the limit of 3 sessions | `src/online/transport/acceptance.test.ts`, "two offers of two contacts checked at the same time pass the limit of 3 sessions only once; the dropped one stores nothing" |
| B-NF-5 | minor | user | A fallback `turn` request that could not be made escaped as an unhandled rejection instead of failing the session at once with `no-path` | `src/online/transport/session.test.ts`, "when the fallback turn request rejects (contact deleted during setup) the session fails at once with no-path and nothing is left unhandled" |

The fixes of G-6, R2-3 and R3-2 go beyond the current spec text ([question 22](#questions-for-the-owner)).

## Open findings and owner actions

| ID | Severity | Harm to | What | Owner action |
|---|---|---|---|---|
| A-NF-1 | minor | third party | A paired contact with a live session names any address, loopback and LAN included, as a remote candidate or `a=candidate` line, and the victim's browser sends STUN checks there ([row 4](#the-bound-in-numbers)). No spec row bounds the count or the address range; the only bound is 1,024 characters per candidate. The comment in `web/tooling/csp.ts:19-20` says "The peer-to-peer traffic is bounded by the transport code", which this finding contradicts. | Decide a bound or accept it ([question 3](#questions-for-the-owner)); then correct the comment in `csp.ts` |
| A-NF-3 | minor | third party | Any two pseudonyms on one self-chosen token get up to 200 credentials a day and can relay their own traffic from Cloudflare addresses to any public host ([row 5](#the-bound-in-numbers)). Cloudflare's billing text names only bytes to the TURN client, so the cost alarm may never see this use. Cloudflare's credential guide advises issuing credentials only to signed-in users; the online mode has no accounts on purpose. | Accept and document, or add a control ([questions 1 and 2](#questions-for-the-owner)) |
| B-NF-1 | minor | third party | The ICE servers of a `turn` reply are accepted in any number, scheme and host and reach `setConfiguration` and the `RTCPeerConnection` constructor. Needs a compromised or malicious service. The R2-2 check of the hello list does not carry over as is, because a genuine reply carries `turn:` URLs with credentials. | Decide a bound ([question 4](#questions-for-the-owner)) |
| OT-1 | minor | user | With 2 live sessions, an offer that waits for the store and a `connect()` in the meantime lead to 4 live sessions; the transport spec allows 3 ("Sessions at a time", line 631). `connect()` counts only registered sessions (`web/src/online/transport/index.ts:381-382`), while the pending accept is known only inside `Acceptance` (`acceptance.ts:54`). Red test: `web/src/online/transport/proof-obligations.test.ts`, "with 2 live sessions, an offer that waits for the store and a connect() in the meantime never leave 4 live sessions". | Approve the fix: let `connect()` count the pending accepts |
| R3-4 | minor | other: supply chain | `signal/` was changed without the supply-chain entries that the repository requires. Done: the Dependabot entry for `/signal` with a cooldown of 14 days, guarded by `web/tooling/dependabot-signal.test.ts`. Not done: the rows for `signal/` in `docs/supply-chain.md`, table "What the policy covers"; the sentence and open-work item in `signal/README.md`; the mention in the signal spec. | Approve the three text edits; an Opus-class writer makes them with a test that the table names `signal/` |
| R3-3 text | minor | other: documentation | The fix of R3-3 removed `~/.gradle/wrapper/dists` from the cached paths, but `docs/supply-chain.md:204` still lists it, and `:209` still says every restored artifact is checked. | Approve the text edit |
| B-L11 | observation | user | `#seqOut` of the message layer is never swept. | Obligation for P5: sweep it like the acceptance table, or never answer under a session ID that a peer chose |

## The Content Security Policy of the app

Every build of the app page carries a CSP in a `<meta http-equiv="Content-Security-Policy">` element, straight after the charset element and before every script. The build plugin `marble-lantern-app-page-csp` in `web/vite.config.ts` computes it with `buildPolicy` and inserts it with `insertPolicyMeta` (`web/tooling/csp.ts:51-68`, `:86-93`).

| Directive | Sources | Why |
|---|---|---|
| `default-src` | `'none'` | Denies everything that no directive below names |
| `script-src` | `'self'`, `'wasm-unsafe-eval'`, one SHA-256 hash per inline script | Scripts of the site and its own inline scripts only; `'wasm-unsafe-eval'` lets the page compile WebAssembly and allows no `eval` or `Function` |
| `worker-src` | `'self'` | The engine workers and the service worker |
| `style-src` | `'self'` | The bundled stylesheet; React sets styles through the CSSOM, which a policy does not block |
| `img-src`, `manifest-src` | `'self'` | Images and the web app manifest of the site |
| `connect-src` | `'self'`; in the online build also the origin of `VITE_ML_SIGNAL_URL` | Engines, models and tables come from the site; the online build may also reach the signalling service, as ADR 0005, "Switching the backend", requires |
| `object-src`, `base-uri` | `'none'` | No plugins; no `<base>` that redirects relative URLs |
| `form-action` | `'self'` | The app has no form that posts elsewhere |

The offline build gets the same policy with `connect-src 'self'` only. The signal URL must yield an origin of the form scheme, host and optional port, or the build fails (`csp.ts:29`, `:39-48`), so no value outside that form can reach the policy text.

The join page keeps its own, narrower meta policy: `script-src 'self'` plus one hash, `object-src 'none'`, `base-uri 'none'` (`web/join/index.html:8`). It has no `default-src` and no `connect-src`, so it is less strict than the app page. ADR 0005 says the meta policy "must list the same origin in `connect-src`"; whether that covers the join page is [question 16](#questions-for-the-owner).

What a meta element cannot do (CSP3, <https://www.w3.org/TR/CSP3/#meta-element>):

- It ignores `frame-ancestors`, `report-uri`, `report-to` and `sandbox`. Any site can frame the app and the join page, and violations reach no report endpoint. GitHub Pages cannot send headers that would do this. No frame-busting script was added: it needs another inline hash, runs only after the framing page has shown the app, and an iframe's `sandbox` attribute can disable it.
- It reaches the document, not code inside a dedicated worker loaded from a URL; such a worker takes the policy of its own response, and GitHub Pages sends none. Measured in Chromium on 2026-12-09: `new Function` works inside a worker under the page policy (`web/e2e/csp.spec.ts`, test "limit"). So `connect-src` does not confine the engine workers, and `'wasm-unsafe-eval'` matters only for WebAssembly that the page compiles itself. The engines compile theirs in workers; the directive stays because the owner required it, and a test compiles WebAssembly on the page to prove it is needed and sufficient.
- The service worker's own fetches follow the policy of the service worker's script response, which has none.
- WebRTC traffic is, as far as the writer of `csp.ts` knew, not governed by `connect-src` (AS-B6, not verified). ICE checks and TURN traffic are bounded only by the transport code and the browser ([claim A](#claim-a-third-parties-and-the-owners-cost)).

A listener in the browser tests (`web/e2e/csp-guard.ts`) records every `securitypolicyviolation` event of the document and every console line that reports a violation. `watchPageErrors().expectNone()` in `web/e2e/helpers.ts` fails a test on any violation, so every browser test that calls it now also checks the policy ([Evidence](#evidence)).

Origin: finding G-6 of 2026-12-09 and ADR 0005, "Switching the backend" (a meta CSP with `connect-src` fixed at build time). The directive list is the CSP step's proposal after a candidate policy ran without a violation in Chromium, Firefox and WebKit; `'wasm-unsafe-eval'` is the owner's requirement.
Rationale: the CSP backs up claim B1. If a later change lets an attacker string reach a sink, the browser still refuses inline script and `eval`, and the policy limits where the page can connect.
Limits: it binds only the document of the app page; workers, the service worker, WebRTC and framing are outside it. Until a spec criterion owns the directives, `web/src/online/contacts/join-build.test.ts`, `web/src/online/csp-obligations.test.ts` and `web/tooling/csp.test.ts` pin them.

## The trust anchor of the served JavaScript

ADR 0006 trusts the code that the app origin serves ("Actors and trust assumptions"). Whoever controls that code, or the host or DNS of the origin, controls every key of every installation that loads it (ADR 0006, residual risk 12). This section records what the pipeline analysis of 2026-12-09 found about that anchor.

Pipeline findings:

- **The Gradle wrapper cache (R3-3, fixed).** CI restored `~/.gradle/wrapper/dists` from the cache with restore keys, and Gradle verifies the distribution's checksum only on download. A planted distribution would have run in every later build and deploy on `main`. Both workflows now cache only `~/.gradle/caches/modules-2`, whose artifacts dependency verification checks; `docs/supply-chain.md` still describes the old paths (open finding "R3-3 text").
- **Deploy trigger.** `.github/workflows/pages.yml` runs on push to `main` and on `workflow_dispatch` (`:6-9`). Whether the `github-pages` environment allows deployments only from `main`, and whether `main` requires a pull request with checks, is set in the repository settings, which the analysis could not see ([question 21](#questions-for-the-owner)).
- **D12 holds by omission.** The Pages build sets no `VITE_ML_SIGNAL_URL`, so it contains no online chunk and the app page gets `connect-src 'self'` only. No check fails the build when the Pages artifact contains `join/` or an online chunk; `web/src/online/contacts/join-build.test.ts` checks this on a scratch build only ([question 20](#questions-for-the-owner)).
- **Reproducibility.** Two local Vite builds were byte-identical. The engine builds (TeaVM, WebAssembly) were not reproduced, and the pipeline records no build provenance.
- **Update path.** `sw.js` has no `skipWaiting`, so a fixed release reaches an open tab only after "New version" or after all controlled tabs close, and GitHub Pages cannot send `Clear-Site-Data` ([question 19](#questions-for-the-owner)).
- **Public repository.** The repository will become public. Several files name a GitHub account handle (in `README.md`, `docs/web-ui.md`, `web/playwright.config.ts`, `web/src/ui/Chrome.tsx` and a test), and the git history carries the author's name and e-mail address ([question 25](#questions-for-the-owner)).

What the owner sets up before the online mode goes live:

| Where | Setting | Why |
|---|---|---|
| GitHub, environment `github-pages` | deployments from `main` only | A run of `workflow_dispatch` on another branch must not publish |
| GitHub, branch `main` | protected: pull request and green checks required, no direct push | The pipeline builds what `main` holds |
| GitHub, account or organisation | the custom domain of the app origin verified | GitHub documents takeover of unverified Pages domains ("Verifying your custom domain for GitHub Pages", read 2026-12-09) |
| GitHub, Pages | "Enforce HTTPS" on | No plain-HTTP delivery of the code |
| DNS of the app origin | a CAA record for the certificate authorities in use; two-factor authentication on the DNS account; remove the DNS record before Pages is switched off for the domain | Each of these closes a way for someone else to serve code at the origin |
| DNS of the signalling host | the same as for the app origin | A takeover would send users' IP addresses to a third party, against ADR 0007 |
| HSTS | only through preloading, since Pages sends no headers ([question 23](#questions-for-the-owner)) | A first visit over plain HTTP could otherwise be redirected |

Pinning: every GitHub Action in the workflows is pinned by commit SHA (`docs/supply-chain.md`, checked by pinact in `scripts/ci/security.zsh`); npm dependencies use exact versions and a cooldown ([`docs/supply-chain.md`](supply-chain.md)); Gradle dependencies are verified against `gradle/verification-metadata.xml`; the Gradle distribution against `distributionSha256Sum`. Not pinned or checked: `gradle/wrapper/gradle-wrapper.jar` against the published wrapper checksums, and the `min-release-age` of transitive packages in lock files that Dependabot writes ([question 26](#questions-for-the-owner)).

Origin: ADR 0006, "Actors and trust assumptions" and residual risk 12; ADR 0006, line 364 (D12); the pipeline analysis of 2026-12-09.
Rationale: the end-to-end encryption protects nothing against the code that performs it. The settings above are the controls that keep that code what this repository's `main` holds.
Limits: the settings live outside this repository, so no test of this repository can check them. Phase P7 checks them once before go-live; they do not protect against a compromised GitHub or DNS account of the owner.

## What is not claimed

- Nothing about P5 and P6. B1 holds only for today's code; P6 must render names, payloads, SAS digits and states as text (React children), and B-L13 must be checked again once P6 wires the gate.
- No bound on the bytes that TURN relays under an issued credential, and no bound on owner cost that does not rest on unconfirmed Cloudflare facts (AS-A2 to AS-A4).
- No bound on the number or the addresses of remote candidates (A-NF-1), nor on the servers of a `turn` reply (B-NF-1).
- No inbound rate limit of the client for frames, relayed blobs or DataChannel messages; memory is bounded only by bandwidth times processing cost.
- No measurement against the Cloudflare edge, and no measurement of real Safari on iOS, Chrome on Android, or Firefox toward public addresses.
- Nothing about a compromised service, owner account or TURN provider beyond what AS-A10 and B-NF-1 say.
- Nothing about the cost on Workers Paid.
- Nothing about refused upgrades and the frames of dropped connections; only the platform and the WAF rule of P7 bound them (AS-A11, AS-A12).
- The tab layer (`web/src/online/transport/leader.ts`) and `BroadcastChannel` inputs were treated as trusted and only skimmed.

## Evidence

**Unit suites, run by the writer of this document on 2026-12-09** on macOS with Vitest 5.0.5:

| Suite | Command | Files | Tests | Result |
|---|---|---|---|---|
| `signal/` | `npx vitest run` | 33 | 639 | all passed, 108 s, exit code 0 |
| `web/` | `npx vitest run` | 250 (1 skipped) | 5,049 | 5,023 passed, 25 skipped, 1 failed, exit code 1 |

The one failure in `web/` is the red test of OT-1, as intended. Before this wave's test step, `signal/` had 632 tests in 31 files and `web/` 4,916 passed tests. `npm run typecheck` exited with 0 in both packages. The output of `signal/` contains "uncaught exception ... boom" lines; a test throws them on purpose (service argument, "Evidence").

**Browser tests.** The writer ran `npx playwright test e2e/csp.spec.ts` with Playwright 1.64.1 against the dist built by the CSP step: 19 passed and 2 skipped in Chromium, Firefox and WebKit. The skipped test is the worker "limit" test, which runs in Chromium only. The suite includes three negative controls: an injected inline script is blocked and the listener records it; a script of the site cannot use `eval` or `new Function`; the offline page cannot open a WebSocket or `fetch` to a service. The CSP step reported these runs of other specs with the listener on, after the policy was added; the writer did not repeat them:

| Run | Result |
|---|---|
| Chromium: flow, variants, start-dialog, language-toggle, pwa, csp | 49 passed, 2 skipped (Tab-order tests on phone projects, skipped before) |
| Chromium: engines, net-engines, net-ui, rows5 | 30 passed |
| Firefox: csp, flow | 14 passed, 1 skipped (a Chromium-only worker test) |
| Online harness, Chromium | 16 passed, one of them the existing expected failure of criterion 45 |
| `csp.spec.ts` against a dist without a policy | 4 of 5 tests failed on the missing policy or on the injected script running; the positive control passed |

Not run under the policy: WebKit beyond `csp.spec.ts`, the WebGPU network specs, the about, guide and mobile specs, and the rest of Firefox.

**Browser measurements of claim A** (2026-12-09, macOS loopback, HeadlessChrome 156.0.8078.4 and the WebKit and Firefox builds of Playwright 1.64.1): the attempts in [Attempts to break claim A](#attempts-to-break-claim-a). The probe scripts are not stored. To repeat a measurement of AS-A5, write a Node script that loads `playwright-core` from `web/` and does these steps:

1. Open N UDP sockets on 127.0.0.1 with Node's `dgram`, each on its own port. Each socket counts the packets and bytes it receives. It also records when the first and the last packet came.
2. Serve an empty HTML page over HTTP on 127.0.0.1. Open it, headless, in the Playwright build of the browser under test (`chromium`, `webkit` or `firefox`).
3. In the page, create two `RTCPeerConnection`s, pc1 and pc2, each with `iceServers: []` and a negotiated DataChannel with id 0. Give pc1's offer to pc2. Give pc2's answer to pc1 without its `a=candidate` and `a=end-of-candidates` lines, so that pc1 knows no real candidate of pc2.
4. For each socket, call `pc1.addIceCandidate` with a forged host candidate, for example `candidate:1 1 udp 2122260223 127.0.0.1 <port> typ host generation 0` with `sdpMid: '0'`. Count the calls that the browser refuses.
5. Wait as long as the matching row of the attempts table states, then close the browser. The rows state 45 s for one candidate and 60 s for 50 or 500.
6. Read the counts. The pace c is the total number of packets divided by the time from the first to the last packet over all sockets. The time per pair is the longest time from the first to the last packet at one socket. Compare both with AS-A5.

To repeat the row "Does a connected session still check candidates trickled later?", change steps 3 and 4. Exchange the real candidates of pc1 and pc2, and wait until pc1 is `connected`. Then add the forged candidates at 2 per second. For a public target in Firefox, run the socket on a host with a public address that the maintainer controls. Put that address into the candidate. Never use an address of someone else: the checks are then traffic to a third party.

**Mutation check.** Manual mutation, one change per run, in scratch copies of the working tree, never in the repository tree:

- Code of this wave (decisions D1 to D8 in the client, W1 to W6 in the Worker), about 210 mutants. Every mutant that is not equivalent was killed, some only after the test step added tests. Survivors triaged as equivalent: `scheme accepts turn:` and `localhost allowed` in the hello host check (other rules refuse the same input); `late = answered only`; and the young-credentials check moved by 1 ms (`<` to `<=`), equivalent in the fake clock because the renewal timer fires first at that millisecond. With a real clock two events in the same millisecond could reorder; that was not tested. One kill in the store (`every first upgrade refused`) is no verdict, because the mutant broke the test set-up.
- The CSP generator: 29 mutants; 27 killed at once, 2 killed after new tests (an `ftp:` scheme and an IPv6 host). The report also names one surviving mutant, the start anchor removed from the `ORIGIN` pattern, as equivalent: the origin of a parsed URL is canonical. The report does not say whether it is one of the 29. Three build-level mutants against the real dist: `style-src 'none'` and `worker-src 'none'` were killed; dropping `'wasm-unsafe-eval'` first survived and was killed after a test that compiles WebAssembly on the page.

**Coverage** was not measured in this wave.

**Tests of the proofs' obligations.** The test step added seven files:

- `signal/test/workers/proof-obligations.test.ts` and `signal/test/pure/proof-obligations.test.ts`;
- `web/src/online/transport/proof-obligations.test.ts` and `web/src/online/transport/proof-obligations-hub.test.ts`;
- `web/src/online/activation-delete.test.ts`, `web/src/online/csp-obligations.test.ts` and `web/src/online/contacts/join-page-obligations.test.ts`.

They cover:

- the single outbound request of the Worker (a property test, seed 20261208), and the daily budget under 300 concurrent requests and at midnight;
- the fixed signal URL, the hello bounds at each range edge, and the pacing under a contact that pings every 100 ms and under nudges every 100 ms;
- the credential draw of A-NF-2, forged blobs, late replies, and the DataChannel size at 16,384 and 16,385 bytes;
- the reset on the wire, "Delete all online data" in 41 positions of the activation, and the size of the sequence table.

Not written: a bound on the `turn` reply and on remote candidates (no bound exists until the owner sets one), the browser guard for forged candidates, and the P5 obligation on `#seqOut`. Some hello host rules beyond R2-2 and the 1 s default pause are pinned by characterised tests; they await [question 5](#questions-for-the-owner).

## Questions for the owner

The review steps asked many questions, several more than once. They are merged here. Each names what the owner decides; where a fix already answered part of it, the question says so.

1. **TURN credentials as an anonymous relay (A-NF-3).** Accept and record the residual risk in ADR 0005, ADR 0006 and the signal spec, including that Cloudflare may act against the account or the TURN key after abuse? Or add one of these controls:
   - (a) a service-wide cap per rolling window, for example 10 to 20 per 600 s; an honest relayed game of 30 minutes needs about 4;
   - (b) a share per pseudonym, or `RL_TURN` keyed on a `/48` or `/56`;
   - (c) a shorter lifetime;
   - (d) user names of live credentials kept in DO memory, so that the kill switch can revoke them through Cloudflare's revoke API;
   - (e) a credential only for a token that has carried a presence probe and pong.

   Do you confirm the deliberate deviation from Cloudflare's advice to issue credentials only to signed-in users, so that ADR 0005 can cite it? Who answers an abuse report about the TURN key, and does it trigger the kill switch?
2. **Is the cost alarm blind to relay traffic toward third parties (AS-A3)?** Should P7 measure which direction Cloudflare bills and what the TURN analytics show per key? Should ADR 0005 say that the alarm cannot see third-party abuse, correct its assumption that relay-to-peer bytes are billed, and add a security goal "no harm to third parties"? Should the kill-switch procedure prefer removing the secret `TURN_KEY_API_TOKEN`, which makes no outbound call, to deleting the key, after which every request still calls the provider?
3. **Remote ICE candidates (A-NF-1).** Which rule, if any?
   - (a) at most N remote candidates per session and per restart, `a=candidate` lines included; the proposals were 20 and 32;
   - (b) drop loopback, link-local, unspecified and multicast addresses;
   - (c) drop TCP passive candidates;
   - (d) also drop RFC 1918 addresses, which may break two players on one LAN without multicast DNS;
   - (e) bound the `0x06` restarts that R accepts per session or minute;
   - (f) forbid `a=candidate` lines in `0x01`, `0x02` and `0x06`.

   Or accept it as normal WebRTC behaviour, which any web page can cause too, and correct the comment in `web/tooling/csp.ts`?
4. **The `turn` reply (B-NF-1).** Should the client accept at most M servers, only `turn:`, `turns:` and `stun:` URLs, only the provider's hosts (fixed at build time like `connect-src`), and no loopback or private hosts? Without such a rule the client cannot tell a genuine reply from one that routes relayed traffic to a host the service chooses. ADR 0006, row "Malicious signalling server operator", does not list this.
5. **Scope of the hello host check.** Besides loopback, RFC 1918, link-local and unique-local hosts (B-NF-2), the client also refuses `0.0.0.0/8`, `100.64.0.0/10`, multicast, `*.local`, `*.internal`, `*.localhost`, host names without a dot and names of digits only. Keep these extras, or restrict the rule? Should ports other than 3478 and 5349 be refused?
6. **Inbound volume.** Should the client cap inbound DataChannel records per second, or bound its receive queue, before P5? Should it advertise `a=max-message-size` of 16,384 in its own SDP, so that a peer cannot send larger messages that the browser buffers in full before the size check? A relayed contact can push large volumes through the victim's allocation on the owner's TURN account within the 24 h lifetime.
7. **Live sessions after "Delete contact" or "Reset online identity".** A scratch test showed a session staying open after the reset and still delivering the peer's messages under the old keys. ADR 0007 says the reset keeps "the stored games". Should such sessions end?
8. **Reset and linkability.** Since R2-1 the reset closes the connection and claims again. A new connection from the same IP pseudonym right after the old one closes is still linkable by timing at Cloudflare. Is that enough for ADR 0007's "cannot be linked", or should the client wait before reconnecting? Should P6 offer the reset without going online, which needs a mailbox port outside an activated instance (B-L15)?
9. **Back-forward cache and D8.** Does a page restored from the back-forward cache count as a new page load, which must start offline, or as the same activation? The code would resume online and reconnect by itself. Which browsers keep such a tab in the cache was not checked.
10. **`raddr` in relay candidates (ADR 0007).** In relay-only mode the candidate filter (`web/src/online/transport/session.ts:368`) passes every `typ relay` candidate unchanged, including its `raddr`, which a browser may fill with the user's public address. May `raddr` reach the peer, or should the filter zero it?
11. **End of candidates.** Should the receiver of a `0x04` pass end-of-candidates to the browser (`addIceCandidate` with an empty candidate)? Per MDN, `RTCIceTransport.state` (read 2026-12-09), a conformant browser reports ICE `failed` only after that, and the early fallback and the restart bound rely on `failed`.
12. **Who closes the store that `openOnline()` returns?** Today nobody does, so each activation leaks one IndexedDB connection and one `BroadcastChannel`. The gate in `leaveOnline()` and on its error paths, or P6?
13. **IndexedDB full.** When `acceptOffer` hits `QuotaExceededError`, incoming challenges are dropped without a state P6 could show. Should the store failure surface as a state or cause?
14. **Durations from the server.** Besides `retryAfter` (R2-4), should every duration from the server be clamped before it reaches a timer, including the `notBefore` that the mailbox port hands to the pairing runner?
15. **Trusted Types.** Should the app adopt `require-trusted-types-for 'script'` with one named policy? That needs `SPRITE_DEFS` rewritten as JSX or wrapped, and `createScriptURL` for `new Worker(...)` and the service-worker registration.
16. **The join page's CSP and its owner.** ADR 0005 says the meta policy "must list the same origin in `connect-src`", the contacts spec fixes a join-page policy without `connect-src`, and the join page may reach the network after a click once P6 runs the pairing there. Which document is authoritative? Should the join page get `default-src 'none'`, `connect-src` and `form-action 'none'` from the same generator? Should a spec criterion own both pages' directives? Should the app page use `form-action 'none'` instead of `'self'`?
17. **Framing.** Any site can frame the app and the join page. A tricked consent tap plus "Go online" in a partitioned frame would create a fresh identity and send the user's IP address to the signalling service, bypassing the informed click of D8. Should P7 choose a host for the own origin (D12) that sends headers (`frame-ancestors 'none'`, the CSP as a header, HSTS), or should the online entry points refuse to act when `window.top !== window.self`?
18. **Fragment navigation on the join page.** After the fixes of G-5 and R2-5 the latest fragment wins, also an invalid one, one set by a cross-origin opener, and a future in-page anchor such as `#main`. Once a pairing has started from an invite, should a later fragment replace it, be ignored, or ask the user? Should the paste field accept a percent-encoded `%23i%3Dv1.` (mail gateways rewrite links this way) or trailing punctuation, which the spec rejects today?
19. **Recovery after a bad deploy.** Is there a maximum time within which a fixed release of online code must reach users? If so, should the Worker refuse clients below a minimum build version, or should "Go online" be refused while a new service worker waits?
20. **D12 as a red build.** Should `scripts/web/build.zsh` or `pages.yml` fail when the Pages artifact contains `join/index.html` or an online chunk (marker `marble-lantern/online/v1/`), or should the code refuse a signal URL in a project-path build or refuse activation on `*.github.io`?
21. **Repository settings and the deploy job.** Does the `github-pages` environment allow deployments from `main` only, and is `main` protected? If not, should `pages.yml` drop `workflow_dispatch` or guard the deploy job with `if: github.ref == 'refs/heads/main'`? Should building and uploading run in a job without Playwright, the bench and other development dependencies?
22. **Spec changes for three fixes.** G-6 (no criterion owns the CSP), R2-3 and R3-2 (R ends 30,000 ms after its `0x02` without connectivity, or 30,000 ms after an unanswered `0x08`) go beyond the spec text. Confirm the values, so the specs can follow? An alternative proposed for R was 8,000 + 15,000 ms to mirror I.
23. **Custom domain and DNS for P7.** Add the settings of [The trust anchor of the served JavaScript](#the-trust-anchor-of-the-served-javascript) to the P7 checklist and to ADR 0005, "Requirements for P7"? HSTS needs a preload because Pages sends no headers.
24. **Provenance.** Will P7 build the online variant with this repository's `pages.yml`, devenv and caches, or with its own pipeline? Should the deployed origin record the source commit and an artifact digest (for example a build provenance attestation)?
25. **Public repository.** Keep the GitHub account handle in the files named in the trust-anchor section (the Pages URL shows it anyway), or replace it with a placeholder or the later custom domain? Rewrite commits to a no-reply address before the first push?
26. **Supply chain.** Should CI validate `gradle/wrapper/gradle-wrapper.jar` against the published wrapper checksums? Must lock files written by Dependabot honour `min-release-age` for transitive packages, and should the policy say so?
27. **Cross-site drain of the Worker request quota.** A page on any other origin can make its visitors' browsers send requests to the signalling host; the Worker answers them itself, so each counts against the 100,000 free Worker requests a day, and a per-address WAF limit does not stop many visitors. May P7 add a WAF custom rule that lets only `GET /v2/ws` with `Upgrade: websocket` and the app's `Origin` reach the Worker? P7 would first check whether a request that the WAF blocks still counts.
28. **Pseudo IPv4.** Should check P7-4 require the zone setting "Pseudo IPv4" to stay "Off"? In "Overwrite Headers" mode `CF-Connecting-IP` carries an address hashed from the IPv6 address, which can defeat the `/64` normalisation of every limit and of the TURN peer rule.
29. **WebSocket compression.** The platform inflates permessage-deflate frames before the 32,768-byte check (about 1,028 to 1 locally). Should P7 check whether the compatibility flag `no_web_socket_compression` turns compression off on the edge (locally in wrangler 4.166.0 it did not), and whether a few compressed frames of 32 MiB can push the DO past 128 MB? This adds to question 5 and finding D-1 of the service argument.
30. **Relay and mailbox as a general channel.** Non-browser clients can use relay and mailbox as an anonymous message channel or a 48-hour blob store; the limits bound the volume, but nothing ties the use to a game. Malware using the domain as a command channel would bring abuse reports to the owner. In scope?

## What this argument is and is not

This argument is a structured way to find bugs. It split each claim into lemmas, tied each lemma to code lines, and attacked each lemma with scratch tests and browser measurements. It found 5 bugs that were then fixed (A-NF-2, B-NF-2 to B-NF-5); the test step built on it found one more (OT-1). It also located the paths that stay open (A-NF-1, A-NF-3, B-NF-1). It is not a proof: no tool checked any step, and "discharged" means only that a careful reading found no gap and that the runs did not contradict it.

The assumptions stay assumptions. Several rows of the bound table rest on Cloudflare pages read on 2026-12-09 and on browser measurements on one machine over loopback; none was measured on the Cloudflare edge or on a phone. A bound that rests on an assumption fails when the assumption fails, and [Keeping this argument current](#keeping-this-argument-current) says what to re-check.

Tests show the absence of the bugs they look for, not of all bugs. The fakes model the specs, not the browsers (AS-B9). Killed mutants show that the tests notice small changes of the kinds tried; coverage was not measured. The fixes came after the analysis and rest on their regression tests and one reading, not on a second analysis.

The analysts and the writer belong to one model family, and models tend to accept their own reasoning. Some defects survive every such review.

## Keeping this argument current

- When Cloudflare changes a TURN limit, a TURN price, its billing direction or its rules for private ranges, re-check the rows of the [bound table](#the-bound-in-numbers) that the changed assumption lists in "Used by", and put the new date and source into the assumption.
- When a browser used by the e2e suite gets a new major version, measure the pace c and the 15 s per pair again (AS-A5), in Chromium and WebKit, and for the first time toward a public target in Firefox. The steps are under "Browser measurements of claim A" in [Evidence](#evidence).
- When a change touches `web/src/online/`, `signal/src/`, `web/tooling/csp.ts` or the workflows, re-check the code references of every lemma whose lines moved, and run the suites. A lemma whose argument no longer matches the code counts as not discharged until someone argues it again.
- When P5 or P6 lands, argue B1, B-L11, B-L13 and B-L15 again.

Origin: the review plan of 2026-12-07, section "Risks" ("Platform limits and prices can change. The security argument gives the date and source of each one it relies on."), and the task of 2026-12-09 to show what to re-check when Cloudflare changes a limit or a price.
Rationale: a bound that cites a moved line or a changed limit looks valid and is not. The column "Used by" turns a changed limit into a short list of rows to re-check.
Limits: these rules cover this document only. They do not replace a new analysis after a large change; the service argument has its own rules for `signal/`.

## References

Pages read on 2026-12-09:

- Cloudflare Realtime TURN: <https://developers.cloudflare.com/realtime/turn/>
- Cloudflare Realtime TURN FAQ: <https://developers.cloudflare.com/realtime/turn/faq/>
- Content Security Policy Level 3, meta element: <https://www.w3.org/TR/CSP3/#meta-element>
- GitHub Docs, "Verifying your custom domain for GitHub Pages" (the analysis named the title; the writer did not record its URL)
- MDN, `RTCIceTransport.state`: <https://developer.mozilla.org/en-US/docs/Web/API/RTCIceTransport/state>

Standards cited without re-reading: RFC 8445 (ICE), RFC 7675 (consent freshness), RFC 1918 (private addresses), the W3C Indexed Database API 3.0 and ECMAScript `JSON.parse`.
