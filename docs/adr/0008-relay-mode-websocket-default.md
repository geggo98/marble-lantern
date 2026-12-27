# ADR 0008: Relay mode: the WebSocket relay is the default

- **Status:** accepted on 2026-12-10. This architecture decision record (ADR) settles the relay mode that [ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md) left open in its section [Relay mode: WebSocket relay or TURN][adr5-relay]. ADR 0005 keeps its research on TURN and on the WebSocket relay; this ADR does not repeat or replace it.
- **Date:** 2026-12-10
- **Decided by:** the project owner, decision R1 of 2026-12-10: "the relay mode default is ws (the WebSocket relay through the signalling Durable Object)".
- **Code:** the Worker in `signal/` and the client in `web/src/online/transport/` implement all three relay modes since commit `345bb04` of 2026-12-10. The decision changes the committed value of `RELAY_MODE` in `signal/wrangler.jsonc` from `turn` to `ws`; section [Documents and code that must follow](#documents-and-code-that-must-follow) lists that change and the others.
- **Correction of 2026-12-17:** until 2026-12-16 this ADR gave about 1.30 USD a day as the worst case of mode `ws` on Workers Paid. That figure counted only the frames that the token buckets accept; Cloudflare also bills every refused frame, and no code bounds the frames of a dropped connection whose client never answers the Close frame. Sections [The worst abuse](#the-worst-abuse) and [Cloudflare's spending limits](#cloudflares-spending-limits-a-brake-not-a-cap) give the corrected bound, and rule 5 *(proposal)* makes check P7-3 of the P3 spec a precondition of Workers Paid. The decision for `ws` stands: the correction changes the cost of every mode that uses the signalling Durable Object, the plain `relay` request included, not the comparison with TURN.
- **Correction of 2026-12-27:** until 2026-12-26 this ADR said that in mode `ws` the other player sees no address, "not even a Cloudflare one". That was wrong: the other player's browser holds its own connection to Cloudflare's server and therefore knows an address of Cloudflare. It still does not get the address of the player who hides it, so the decision for `ws` stands.

**TL;DR:** When two players find no direct network path, or when one of them hides the Internet Protocol (IP) address, their game needs a relay. The service can relay in two ways: through Cloudflare's TURN service (Traversal Using Relays around NAT, mode `turn`), or through its own Durable Object, which passes the end-to-end encrypted game records between the two players' signalling connections (mode `ws`). The owner chose `ws` as the default on 2026-12-10. Both modes cost an honest game of 30 minutes nothing that matters. They differ in abuse: in mode `turn` the worst case is about 75 US dollars (USD) a day with no Cloudflare spending limit, and only under two unconfirmed assumptions, and TURN can send traffic from Cloudflare addresses to any host on the internet. In mode `ws` the worst case is 0 USD on the Workers Free plan, where the service stops until 00:00 Coordinated Universal Time (UTC) instead, and on Workers Paid about 1.95 USD a day for the frames of open connections, which Cloudflare's spending limit for Durable Objects brakes. The spending limit is a brake, not a cap, and the frames of a dropped connection whose client never answers the Close frame have no bound in the code (correction of 2026-12-17). Mode `ws` sends nothing to third parties. It costs some latency, it lets one lost packet delay every game of an installation, and a restart of the Durable Object ends every relayed game, which the game layer then resumes. Before the first public deploy, the owner runs the manual test M7 of the transport spec on real devices and networks. Section [When to switch back](#when-to-switch-back) names what flips the decision back to `turn` or `both`.

## Terms

- **Relay, relayed game:** a relay carries the traffic of a game when the two browsers do not talk directly. A relayed game is a game that uses one. This ADR keeps the terms of [ADR 0005, Terms][adr5-terms]: signalling, Durable Object (DO), TURN, IP pseudonym, kill switch, spending limit, Workers Free plan and Workers Paid, and the units MB, GB and GB-s.
- **Relay mode:** the service setting `RELAY_MODE` of the signalling Worker, `turn`, `ws` or `both`. The Worker announces it in the field `relay` of its first message `hello`, and every client follows it ([P3 spec][p3-relay], "Relay mode and the WebSocket relay"). In every mode a game tries the direct path first, unless a player hides the IP address; the mode decides only what carries a relayed game.
- **Mode `turn`:** the Worker issues short-lived credentials for Cloudflare's TURN service, and the browsers relay their WebRTC DataChannel through it.
- **Mode `ws`, WebSocket relay:** the Worker issues no TURN credential. The two players of a pair each send `room.open` for their pair's presence token, and then send their handshake messages and records as `app` frames on their existing signalling connections. The Durable Object passes each frame to the other holder of the token, unchanged and in order, and stores none ([P3 spec][p3-relay]; [P4 spec][p4-ws], "WebSocket relay").
- **Mode `both`:** the client uses the WebSocket relay first and TURN after the reply `room_unavailable` ([P4 spec][p4-path], "Path: direct first, relay fallback, relay only").
- **Room:** the record of one pair's WebSocket relay in the Durable Object. A room lives at most 2 hours and carries at most 4,000,000 bytes; a pair's token carries at most 16,000,000 bytes a UTC day. All three numbers are proposals of the P3 spec that the owner has not confirmed.
- **Record:** one end-to-end encrypted message of a game session, sealed with the keys of the session handshake ([ADR 0006][adr6], "Records, limits and close"). The relay can read neither a record nor a move.
- **M7:** the manual test M7 of the [P4 spec][p4-tests], "Testing strategy": relay mode `ws`, "Hide my IP address" on an iPhone, a full game on mobile data.
- **Public deploy:** the first deployment of phase P7 that serves players, as opposed to the test deployments of the P3 spec, "Checks for phase P7".

## Context

On 2026-12-09 the owner's decision D12 added the WebSocket relay as an alternative to TURN, chosen by the service setting `RELAY_MODE`, and kept `turn` as the committed default until the owner decided ([ADR 0005, Decided items][adr5-decided], item 8). ADR 0005 compared the two modes and recommended `ws` ([ADR 0005, Relay mode][adr5-relay], paragraph "Recommendation"). The owner accepted that recommendation on 2026-12-10 (decision R1).

Commit `345bb04` of 2026-12-10 built the three modes into the Worker and the client. So the decision changes one configuration value and the test that checks it; it needs no new code.

## The numbers

Every number in this section comes from [ADR 0005, Relay mode][adr5-relay] and the [P3 spec][p3-relay], which read the Cloudflare pages on 2026-12-09, unless a line says otherwise. They are inferred from published limits and prices; nobody has measured them on the Cloudflare edge.

### One honest relayed game of 30 minutes

| | `turn` | `ws` |
|---|---|---|
| Relay passes | 4 credentials, out of 200 a day and 10 in any 600 s for the whole service (one relaying player; [ADR 0005, TURN traffic and its cost][adr5-turn-cost], assumption 5) | 1 room per pair |
| Bytes | about 9 MB of TURN egress, under the assumption of 20 kbit/s each way | under 100,000 bytes (estimate: a handshake of 12,947 bytes and 360 records of at most 200 bytes; not measured) |
| Charge per byte | 0 USD inside Cloudflare's free 1,000 GB of TURN a month; beyond, about 0.00045 USD a game | none: Workers have "no additional charges for data transfer (egress) or throughput (bandwidth)", and "There is no charge for outgoing WebSocket messages" ([Workers pricing][cf-workers-pricing], read again 2026-12-10) |
| Requests | about 6 DO requests of signalling | the same 6, plus about 365 incoming messages billed at 20 messages to 1 request: about 25 DO requests together, 0.025 % of the free 100,000 a day, or about 0.000004 USD on Workers Paid at 0.15 USD per million |

Both modes cost an honest game nothing that matters. They differ in how many relayed games the service can carry for free. In mode `turn` the daily budget of 200 credentials carries about 50 relayed games a day, about 1 game around the clock ([ADR 0005, TURN traffic and its cost][adr5-turn-cost]). In mode `ws` no credential budget applies. If every game were relayed and nothing else used the free quota, the 100,000 DO requests a day would carry about 100,000 / 25 = 4,000 relayed games a day, about 83 games around the clock at 48 games per slot and day (inference from the numbers above). Presence connections and page loads use the same quota, so the real figure is lower.

### The worst abuse

The bounds below assume the controls of the P3 spec of 2026-12-09, which commit `345bb04` implements.

- **`turn`:** at most 10 credentials live at once and at most 200 a day. A credential moves at most 7.5 GB, so the service moves at most 1,500 GB a day: about 75 USD a day once the free 1,000 GB of the month are used, and about 2,200 USD for 30 days of steady abuse. This bound holds only under two unconfirmed assumptions: each credential serves one TURN client, and Cloudflare throttles a single client at about 100 Mbit/s ([ADR 0005, Facts that matter][adr5-cf-limits], bullet "TURN has no spending limit"). If either fails, the bill has no confirmed upper bound. No Cloudflare spending limit covers TURN; only the budget alert and the kill switch of [ADR 0005, Requirements for P7][adr5-p7], condition 2, stop it.
- **`ws`, Workers Free plan:** 0 USD. An abuser uses up the 100,000 DO requests of the day, and the service refuses requests until 00:00 UTC. This is a denial of service, not a bill; the same flood is already possible today without the relay ([P3 spec][p3-rate], "Rate limits").
- **`ws`, Workers Paid** (corrected on 2026-12-17): Cloudflare bills every frame that reaches the Durable Object, also one that the Worker refuses with `rate_limited`. The token buckets accept at most 2 frames a second per IP pseudonym. Since commit `483bdc1` of 2026-12-16 the Worker closes a connection with code 1008 after more than 10 refusals within 10,000 ms, so an open connection sends at most about 1 refused frame a second on average. With the cap of 1,000 connections, each from another pseudonym, that is at most about 3,000 messages a second: 259.2 million a day, billed as 12.96 million requests, about 1.95 USD a day or about 58 USD in 30 days. The reconnect after the close at the 101st refusal adds a few percent (inference from the P3 spec, "Rate limits"; not measured). Until 2026-12-16 this bullet counted only the accepted frames and gave about 1.30 USD a day; before commit `483bdc1` the refused frames of a connection had no rate bound. Cloudflare's soft limit of 1,000 requests a second for one Durable Object may lower these figures; whether WebSocket messages count toward it is unconfirmed. A Durable Object that never sleeps uses about 331,776 GB-s in 30 days, within the 400,000 GB-s that Workers Paid includes. The plain `relay` request of the service already allows the same rate, so the WebSocket relay adds no new worst case.
- **What no code bounds.** A connection that the Worker has dropped keeps its socket until the platform ends it, and a client that never answers the Close frame can go on sending. The Worker ignores these frames, but the platform delivers and bills them, and nothing in the code limits their rate ([P3 spec][p3-rate], "Rate limits"; security argument, finding G2-1). One such socket at 1,000 frames a second costs about 0.65 USD a day, and the connection cap lets up to 1,000 dropped sockets exist at once (inference). Check P7-3 of the P3 spec measures whether and when the platform ends such a socket; rule 5 waits for it.

### Harm to third parties

In mode `turn`, TURN relays to any public address that the holder of a credential names. An abuser can therefore send UDP traffic from Cloudflare addresses to hosts of its choice, up to 10 allocations of about 50 to 100 Mbit/s each and up to 1,500 GB a day ([abuse argument][abuse], finding A-NF-3). Cloudflare bills only bytes to the TURN client, so this traffic may never show on the owner's bill.

In mode `ws` this risk is gone. The Durable Object sends an `app` frame only to the other sockets that hold the pair's token, so the traffic stays between connections of the service ([abuse argument][abuse], lemmas A-L12 and A-L14). No analysis run has yet argued these two lemmas against the code of commit `345bb04`; the abuse argument lists them as open. If the operator also leaves the TURN secrets unset, as the P3 spec allows in mode `ws`, the service cannot issue a TURN credential at all.

### What mode `ws` loses

- **Latency.** Every message goes through the one Durable Object, which runs in one Cloudflare location for both players. That location can lie far from both. Nobody has measured the delay.
- **Head-of-line blocking.** All relayed games and the presence of an installation share one TCP (Transmission Control Protocol) connection, so one lost packet delays all of them.
- **A restart of the Durable Object ends every relayed game.** A deploy, a platform incident or a memory overflow restarts it and closes every socket. Each relayed session then ends with the reason `lost`, and the game layer starts a new session and resumes the game from both histories ([P5 spec][p5], "Sessions and reconnect"). A direct game goes on.
- **No store and forward.** A frame that reaches the Durable Object while the other player is reconnecting is lost, and the receiver's record layer ends the session; the game layer resumes as above.
- **Room limits.** A room ends after 2 hours or 4,000,000 bytes (proposals). A relayed game that runs longer ends its session with the cause `relay-limit`, and the player sees the line "relay limit" of W-ENDED ([ADR 0007][adr7-relay], "W-WAIT and W-ENDED").
- **What the operator's service sees.** The Worker sees the size and timing of every relayed record. In mode `turn`, Cloudflare's TURN service sees the same, so the change moves this view inside Cloudflare from TURN to the Worker; neither can read a record ([ADR 0006][adr6], "Who learns what").

What mode `ws` gains for privacy: a player who hides the IP address creates no peer connection at all, so the other player does not get that address. The other player's browser talks only to Cloudflare's server and sees only an address of Cloudflare, as in mode `turn`. The hiding player's browser contacts no STUN server (Session Traversal Utilities for NAT) or TURN server for that game ([P4 spec][p4-path]). The relay needs no UDP (User Datagram Protocol), so it works on every network on which the signalling connection works.

### Cloudflare's spending limits: a brake, not a cap

On Workers Paid, Cloudflare offers a spending limit for Workers and one for Durable Objects, each for the whole account and the billing period ([spending limits][cf-spend], read 2026-12-09). The page for Durable Objects, read again on 2026-12-10, states three facts that matter here ([DO spending limits][cf-do-spend]):

- At the limit, Cloudflare rejects new requests through a Durable Object stub, SQL reads and writes, and new alarms.
- "Messages on WebSocket connections that are already open are not blocked by the limit."
- "a limit does not guarantee a maximum invoice amount", because usage reporting and enforcement take time.

So the limit stops new connections, and with them new relayed games, but not a relay that already runs. On open sockets, the token buckets bound an abuser's accepted frames, at 2 a second per IP pseudonym, and the abuse close bounds its refused frames, at 10 within 10,000 ms per connection, until the platform or a restart of the Durable Object ends the connections. The frames of a dropped socket whose client ignores the Close frame have no bound in the code ([The worst abuse](#the-worst-abuse)). The check of each room at every relayed message bounds one honest pair, not an attacker, because any client can open a room on a fresh token ([P3 spec][p3-relay], Limits). ADR 0005 proposes 10 USD a month for each limit ([Requirements for P7][adr5-p7], condition 6); the worst case of about 1.95 USD a day for open connections reaches it in about 5 days (until 2026-12-16 this paragraph said about 8 days, from the uncorrected 1.30 USD). On the Workers Free plan the limits do not apply, because the plan fails closed instead (inference of ADR 0005; whether the dashboard offers the limits on the free plan was not checked).

## Decision

> In the context of an online mode whose games need a relay when no direct path works or when a player hides the IP address,
> facing a TURN relay whose abuse costs up to about 75 USD a day without a spending limit, under two unconfirmed assumptions, and can aim traffic at third parties, and a WebSocket relay that costs 0 USD on the free plan and about 1.30 USD a day on Workers Paid, braked but not capped by a spending limit (corrected on 2026-12-17: about 1.95 USD a day for open connections; the frames of dropped connections have no code bound in any mode),
>
> we decided for relay mode `ws`, the WebSocket relay through the signalling Durable Object, as the default of the service,
> and against `turn` as the default and against `both` as the default,
>
> to achieve a relay that sends nothing to third parties, carries far more honest relayed games for free, and makes every relayed byte countable at the Worker,
> accepting latency through one Durable Object, head-of-line blocking on one TCP connection per installation, and relayed games that end when the Durable Object restarts and that the game layer then resumes.

The rules that follow from the decision:

1. **The service runs in mode `ws`.** Phase P7 deploys `RELAY_MODE` as `ws`, and the committed `signal/wrangler.jsonc` sets `ws`.
2. **No TURN key in mode `ws`.** Phase P7 sets neither `TURN_KEY_ID` nor `TURN_KEY_API_TOKEN` and creates no Cloudflare TURN key while the mode is `ws`. The P3 spec allows the secrets to stay unset in mode `ws`. STUN stays: the `hello` frame still names `stun.cloudflare.com`, which needs no key.
3. **M7 before the first public deploy.** The first public deploy in mode `ws` waits until the owner has run M7 on real devices and networks and has recorded the result in the build report of the P4 spec (criterion 70 of that spec). M7 runs on a test deployment of P7 in mode `ws`. *(Proposal:)* the owner also runs M1 (relay fallback when the direct path is blocked) and M3 (a relayed game of more than 20 minutes) in mode `ws`, because the P4 spec wrote both for TURN.
4. **Spending limits on Workers Paid.** When the owner moves the account to Workers Paid, P7 sets the spending limits for Workers and for Durable Objects, with an e-mail alert below each, as [ADR 0005, Requirements for P7][adr5-p7], condition 6, says. The runbook states that a limit is a brake, not a cap.
5. **Check P7-3 before Workers Paid** *(proposal of 2026-12-17)*. The owner moves the account to Workers Paid only after check P7-3 of the P3 spec has shown that the platform ends a dropped socket whose client never answers the Close frame, and has recorded within what time. The P7 runbook names a stop for the case in which the billing alert fires and the DO request usage keeps rising: deploy the Worker again, which restarts the Durable Object and closes every socket, and if the usage still rises, move the Worker to a Durable Object of a new name, which starts empty and so loses every stored mailbox.

- **Origin:** the owner's decision R1 of 2026-12-10, on the recommendation of [ADR 0005, Relay mode][adr5-relay], paragraph "Recommendation", which already named M7 as its precondition. Rule 2 follows the P3 spec, row `RELAY_MODE` of section "Decided": "In mode `ws` the TURN secrets may stay unset". Rule 4 is condition 6 of ADR 0005. The extension of rule 3 to M1 and M3 is a proposal of this ADR. Rule 5 is a proposal of the correction of 2026-12-17, from the review finding of 2026-12-16 that refused frames are billed, which asked to make check P7-3 a precondition of Workers Paid; the owner has not decided it.
- **Rationale:** rule 2 removes the TURN bill and the third-party risk at the source: without a key, no credential can exist, so neither an abuser nor a bug can draw one. Rule 3 exists because the WebSocket relay has never carried a game over a mobile network; local tests and the integration test of criterion 69 run on one machine. Rule 4 brakes the one remaining cost. Rule 5 exists because the spending limit does not block messages on open sockets, and the frames of a dropped socket are the one cost that no code bounds; on the Workers Free plan the same frames only stop the service until 00:00 UTC.
- **Limits:** rule 2 holds only while the mode is `ws`; a switch back to `turn` or `both` needs the key, the secrets and the TURN conditions of ADR 0005 again. M7 tests one iPhone on one network on one day; it shows that the relay works, not how fast it is everywhere.

## Consequences

- **Cost.** An honest relayed game costs about 25 DO requests. On the Workers Free plan the worst abuse costs nothing and stops the service until 00:00 UTC; on Workers Paid the frames of open connections cost about 1.95 USD a day, braked by the spending limit, and the frames of a dropped connection whose client ignores the Close frame have no code bound until check P7-3 shows how long the platform keeps such a socket (corrected on 2026-12-17). TURN costs nothing, because without a key it is not used.
- **ADR 0005, Requirements for P7.** Condition 2 (the TURN cost alarm and the kill switch) and condition 3 (the TURN bounds in the deployed Worker) protect against a TURN bill. With rule 2 of this ADR there is no TURN key, so the kill switch has nothing to stop; the budget alert on the whole bill stays useful. Conditions 1, 4, 5 and 6 apply unchanged. Check P7-5 of the P3 spec (does a revoke end a running TURN allocation) is needed only before a switch back to `turn` or `both`.
- **Daily TURN budget.** The budget of 200 credentials and the window of 10 credentials per 600 s stay in the code, but in mode `ws` no request reaches them: the Worker answers `turn` with `turn_unavailable` before it counts ([P3 spec][p3-turn], "TURN credentials", check 1).
- **Players.** A player who hides the IP address now plays without any peer connection; the other player sees only an address of Cloudflare. The UI texts call the relay "a Cloudflare server" in both modes, so no text for players has to change. The layer 2 text that names the relay ([ADR 0007][adr7-relay], W-DETAILS) now names the game's server as the relay and TURN as the alternative that the operator can switch to.
- **The operator's service carries game traffic.** Until now the Worker carried only setup messages. In mode `ws` it carries the encrypted records of every relayed game: their size, their timing and the bytes per pair and day, in memory only ([ADR 0007][adr7-relay], row D18).
- **Room limits are proposals.** The 2 hours, 4,000,000 bytes and 16,000,000 bytes of the P3 spec now bound every relayed game; the owner has not confirmed them.

## Alternatives

1. **`turn` as the default** (the committed default of D9 until 2026-12-10). Rejected. An honest game costs the same in both modes. But TURN has a bill without a spending limit and without a confirmed upper bound, and it can send traffic from Cloudflare addresses to any host. Its daily budget carries about 1 relayed game around the clock, and two abusing addresses use it up in at least 200 minutes. Its one advantage is the shorter path: TURN runs in the Cloudflare location nearest each player.
2. **`both` as the default.** Rejected: the service then hands out TURN credentials to whoever asks after a `room_unavailable`, so it carries the full TURN risk for the rare case in which the WebSocket relay refuses. It stays the mode for a move between `ws` and `turn`.
3. **No relay.** Not considered: "Hide my IP address" needs a relay, and players without a direct path could not play ([ADR 0007][adr7-relay], "Controls").

## When to switch back

The owner switches the mode back to `turn`, or to `both` while a move is under way, in any of these cases:

- **M7 fails** because of the WebSocket relay itself, for example when relayed games on mobile data are too slow to play or end far more often than direct games, and a TURN test on the same devices passes. A failure that TURN would share, such as iOS closing the connection of a background tab, is no reason to switch.
- **Players report that relayed games end often** after the public deploy, because the Durable Object restarts or the room limits end long games, and a raise of the room limits does not help.
- **Cloudflare changes the prices** so that the WebSocket relay costs more than TURN: a charge for outgoing WebSocket messages, a change of the ratio of 20 incoming messages to 1 request, or the end of the free Durable Object tier.
- **The service needs more than one Durable Object.** The rooms, like every global limit of the P3 spec, rely on the one object `v2` ([P3 spec][p3-decided], row "Sharding"); a sharded service needs a revised spec, and that revision decides the relay again.

A switch back is a configuration change, not a code change. The client follows the `relay` field of `hello` in every mode, and its fixed hosts for ICE (Interactive Connectivity Establishment) already include `turn.cloudflare.com` ([P4 spec][p4-turn], "TURN credentials"). P7 then provisions the TURN key and both secrets and meets conditions 2 and 3 of [ADR 0005, Requirements for P7][adr5-p7] before the switch goes live, and runs check P7-5 of the P3 spec.

## Documents and code that must follow

This decision needs the changes below. When this ADR was written, on 2026-12-10, each of these places named `turn` as the default; each document records in its own history when it followed.

- `signal/wrangler.jsonc`: `"RELAY_MODE": "turn"` becomes `"ws"`, and the test of the committed defaults in `signal/test/pure/committed-defaults.test.ts`, which expected `turn`, expects `ws`.
- [P3 spec][p3-decided]: section "Decided", row `RELAY_MODE`, names `ws`, and check P7-4 expects `ws`.
- [`signal/README.md`](../../signal/README.md): the committed relay mode is `ws`.
- [Abuse argument][abuse], section on the relay mode and question 31: the owner has decided.
- [ADR 0005][adr5-relay]: a status note at the start of its section on the relay mode points here. Its TL;DR, its condition 6 of "Requirements for P7" and its item 8 of "Decided items" still say "`turn` until the owner decides"; the note settles that, and the research stays unchanged.
- [ADR 0007][adr7-relay]: names `ws` as the default since its revision of 2026-12-10, in English and German.

## References

- [ADR 0005][adr5-relay], "Relay mode: WebSocket relay or TURN": the full comparison, the arithmetic behind every number of this ADR, and the research on TURN, its cost, its limits and the third-party risk.
- [ADR 0006][adr6]: the session handshake and the records that the relay carries, and the transport descriptor that binds the relay into the handshake.
- [ADR 0007][adr7-relay]: the texts for players, the data inventory (rows D9 and D18) and the control "Hide my IP address".
- [P3 spec][p3-relay], "Relay mode and the WebSocket relay": the rooms, the check at every relayed message and the spending limits.
- [P4 spec][p4-ws], "WebSocket relay" and "Testing strategy": the client side and the manual tests M1, M3 and M7.
- [P5 spec][p5], "Sessions and reconnect": how a game resumes after a relayed session ended.
- [ADR 0001](0001-browser-mode-without-rows1.md) to [ADR 0003](0003-teavm-default-engine.md): format of this ADR.

[adr5-relay]: 0005-signalling-hosting-cloudflare-vs-ionos.md#relay-mode-websocket-relay-or-turn
[adr5-terms]: 0005-signalling-hosting-cloudflare-vs-ionos.md#terms
[adr5-decided]: 0005-signalling-hosting-cloudflare-vs-ionos.md#decided-items
[adr5-turn-cost]: 0005-signalling-hosting-cloudflare-vs-ionos.md#turn-traffic-and-its-cost
[adr5-cf-limits]: 0005-signalling-hosting-cloudflare-vs-ionos.md#cloudflare-limits-and-prices
[adr5-p7]: 0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7
[adr6]: 0006-online-crypto-suite-and-threat-model.md
[adr7-relay]: 0007-online-consent-and-privacy-notice.md
[p3-relay]: ../plans/2026-12-06-signal-worker.spec.md#relay-mode-and-the-websocket-relay
[p3-rate]: ../plans/2026-12-06-signal-worker.spec.md#rate-limits
[p3-turn]: ../plans/2026-12-06-signal-worker.spec.md#turn-credentials
[p3-decided]: ../plans/2026-12-06-signal-worker.spec.md#decided
[p4-ws]: ../plans/2026-12-08-online-transport.spec.md#websocket-relay
[p4-path]: ../plans/2026-12-08-online-transport.spec.md#path-direct-first-relay-fallback-relay-only
[p4-turn]: ../plans/2026-12-08-online-transport.spec.md#turn-credentials
[p4-tests]: ../plans/2026-12-08-online-transport.spec.md#testing-strategy
[p5]: ../plans/2026-12-10-online-game.spec.md#sessions-and-reconnect
[abuse]: ../online-abuse-and-client-security-argument.md
[cf-workers-pricing]: https://developers.cloudflare.com/workers/platform/pricing/
[cf-spend]: https://developers.cloudflare.com/billing/manage/spend-management/
[cf-do-spend]: https://developers.cloudflare.com/durable-objects/platform/spend-management/
