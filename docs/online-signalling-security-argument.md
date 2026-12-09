# Security argument for the online signalling service

**TL;DR:** This document argues, goal by goal, how far the public signalling service in `signal/` meets the five security goals of the online mode: (a) no unnecessary costs, (b) the service stays available, (c) no remote code execution, (d) only allowed information is passed on, and (e) reliably and on time. The argument is informal: it splits each goal into small claims (lemmas), ties each lemma to code lines, and then tries to break it. The state after the fixes of 2026-12-08:

- Goal (c) holds as far as the argument and its probes reach. Goals (a), (b), (d) and (e) hold only in a weakened form.
- The owner decided seven questions on 2026-12-08 (D1 to D7). After that, the code was changed to fix the critical finding G2-1 and the three smaller findings F-B1 to F-B3. A dropped connection now keeps its place under the connection caps until the platform ends it, and the service ignores its frames without parsing them. One part of G2-1 stays: the platform still bills each frame of a dropped connection whose client never answers the close. Decision D1 accepts that cost, and phase P7 measures it on the edge (check P7-3).
- No lemma changed its status. A lemma that was not discharged stays so, also where a fix changed its code, until a new analysis run argues it again; the owner has not approved that run ([Next analysis run](#next-analysis-run)). The idle timeout that decision D1 added was never analysed (b-L17).
- Two important findings stay open under goal (d). Frame sizes under WebSocket compression leak content (D-1). Deleted mailbox data stay in storage and can be restored for 30 days (D-2); ADR 0007 now says so (decision D4).
- 30 findings are fixed, each after a test that failed first: 26 during the security check, and after it F-B1 to F-B3 and the socket part of G2-1. The suite has 632 tests, and all pass. 470 of the 479 branches of `signal/src/` are covered.
- Before phase P7 deploys the service, the owner decides the open [questions for the owner](#questions-for-the-owner).

**Status:** informal argument, written 2026-12-08 and revised the same day for the fixes after decisions D1 to D3. It is no machine-checked proof ([What this argument is and is not](#what-this-argument-is-and-is-not)).
**Readers:** the project owner, and maintainers who change `signal/` or deploy it in phase P7.
**Code state:** `signal/` on branch `feat/online-mode` on 2026-12-08, with the fixes of decisions D1 to D3. Every line number in this document was checked against that state. If `signal/src/` changes, the line numbers can go stale ([Keeping this argument current](#keeping-this-argument-current)).
**Sources:** the spec [`docs/plans/2026-12-06-signal-worker.spec.md`](plans/2026-12-06-signal-worker.spec.md) (called "the spec" below), ADRs [0004](adr/0004-signalling-worker-language.md) to [0007](adr/0007-online-consent-and-privacy-notice.md), and the review plan [`docs/plans/2026-12-07-online-mode-next-waves.review.md`](plans/2026-12-07-online-mode-next-waves.review.md). The analysis records, probe files and logs of the review are not stored in this repository; this document states their results.
**See also:** [`online-abuse-and-client-security-argument.md`](online-abuse-and-client-security-argument.md) of 2026-12-09. It covers the web client of the online mode and traffic toward third parties, including the bytes that a TURN relay moves under an issued credential. It also covers the Content Security Policy of the app and the trust anchor of the served JavaScript.

## Contents

- [Terms](#terms)
- [Scope](#scope)
- [The five goals in plain words](#the-five-goals-in-plain-words)
- [How the argument was made](#how-the-argument-was-made)
- [Adversaries](#adversaries)
- [Assumptions](#assumptions)
- [Goal (a): no unnecessary costs](#goal-a-no-unnecessary-costs)
- [Goal (b): the service stays available](#goal-b-the-service-stays-available)
- [Goal (c): no remote code execution](#goal-c-no-remote-code-execution)
- [Goal (d): only allowed information is passed on](#goal-d-only-allowed-information-is-passed-on)
- [Goal (e): reliably and on time](#goal-e-reliably-and-on-time)
- [Findings that were fixed](#findings-that-were-fixed)
- [Findings that are still open](#findings-that-are-still-open)
- [Questions for the owner](#questions-for-the-owner)
- [Evidence](#evidence)
- [What this argument is and is not](#what-this-argument-is-and-is-not)
- [Next analysis run](#next-analysis-run)
- [Keeping this argument current](#keeping-this-argument-current)
- [References](#references)

## Terms

The spec, section "Terms", defines Worker, Durable Object (DO), hibernation, workerd, attachment, IP pseudonym, presence token, connection ID, invite ID, mailbox, slot, capability, verifier, `ratelimit` binding and attacker budget. This document adds these terms:

- **Edge:** Cloudflare's production network, where phase P7 deploys the Worker. Nothing in this document was measured there.
- **Local workerd:** the Workers runtime on a developer machine, here workerd 1.20261119.1 with wrangler 4.166.0, Vitest 5.0.5 and `@cloudflare/vitest-plugin` 1.9.0. Every run in this document used it.
- **Eviction, wake-up:** the platform removes an idle DO from memory (eviction) and its WebSockets stay open. The next event builds a new instance (wake-up): the constructor runs and rebuilds the object's in-memory tables (token holders, claimed connection IDs, connection counts) from the attachments of the sockets that `getWebSockets()` lists.
- **Billed frame:** an incoming WebSocket message that the platform bills. Every client frame counts except the exact string `{"t":"ping"}`, which the platform answers by itself. Cloudflare bills 20 billed frames as 1 DO request (assumption AS-1).
- **Dropped connection:** a connection that the server closed with code 1003, 1008, 1009, 4000 or 4001 (`signal/src/rendezvous.ts:341-354`). The DO keeps the dropped mark in memory and in the attachment (`d: true`).
- **Ended connection:** a connection whose close event or error event the DO has handled (`signal/src/rendezvous.ts:330-335`), or whose socket `getWebSockets()` no longer lists after a wake-up (spec, "Terms"). A dropped connection ends when its client answers the Close frame or when the platform gives up on it.
- **Counted connection:** a connection that takes one place under the cap of 8 per IP pseudonym and one under the cap of 1,000 in total (`signal/src/rendezvous.ts:234-248`). Since the fixes of 2026-12-08, a connection counts from its accept until it has ended; a dropped connection still counts.
- **Idle connection:** a connection that holds no token and from which the DO has received no frame for 60,000 ms or more. The next upgrade closes it with code 4001 (spec, "Connections", idle timeout; `signal/src/rendezvous.ts:419-427`).
- **Owner's decisions of 2026-12-08 (D1 to D7):** the owner's answers to questions of this document. The spec records D1, D2, D3, D5 and D7 in its section "Changes of 2026-12-08", ADR 0006 records D2 and D6, and ADR 0007 records D2, D4 and D5. In short: D1 dropped and idle connections; D2 only the inviter's capability `capA` deletes a mailbox; D3 committed defaults that refuse every upgrade; D4 the provider's restore window of 30 days in ADR 0007; D5 200 TURN credentials a day everywhere; D6 the readings of the crypto test vectors in ADR 0006; D7 rules for the client of phase P4.
- **Lemma:** a small claim that the argument for a goal needs. A lemma is **discharged** when reading the code found no gap and no run contradicted it. That is no proof. A lemma is **not discharged** when the code cannot support it, or when a run broke it. A fix alone never changes a status: a lemma that was not discharged stays so until a new analysis argues it again ([Next analysis run](#next-analysis-run)).
- **Red test:** a test whose expected value comes from the spec or a goal and that fails against the current code on purpose. It stays red until the code is fixed. Since the fixes of 2026-12-08 no red test is left.
- **Characterised test:** a test that pins today's behaviour without a source for the expected value, marked "characterised, not derived" in its comment. It waits for an owner decision.
- **Mutant:** a copy of the code with one small deliberate change. A test suite **kills** a mutant when at least one test fails on it.
- **Plateau:** the point in a fuzzing run after which the fuzzer finds no new code path (edge).
- **ON point, OFF point:** in a boundary test, the ON point is the last value that a limit allows, and the OFF point is the nearest value that it refuses. The words are no abbreviations.
- **Abbreviations:**
  - architecture decision record (ADR); Internet Protocol (IP), here mostly an IP address; Coordinated Universal Time (UTC);
  - Traversal Using Relays around NAT (TURN) and Session Traversal Utilities for NAT (STUN), the relay and address-discovery servers of WebRTC (spec, "Terms");
  - Web Application Firewall (WAF) of Cloudflare; Transmission Control Protocol (TCP); network address translation (NAT); cross-origin resource sharing (CORS);
  - hash-based message authentication code (HMAC); short authentication string (SAS), the six-digit codes of a pairing; modified condition/decision coverage (MC/DC);
  - kilobyte, megabyte and gigabyte (KB, MB, GB): 10³, 10⁶ and 10⁹ bytes; kibibyte and mebibyte (KiB, MiB): 2¹⁰ and 2²⁰ bytes; US dollars (USD).

## Scope

The argument covers everything that a request from outside can reach at Cloudflare:

| Part | Files |
|---|---|
| Worker entry: routing, Origin check, connect limit, hand-over to the DO | `signal/src/index.ts` |
| The DO `Rendezvous`: presence, relay, claim, mailbox, TURN credentials, alarm | `signal/src/rendezvous.ts` |
| Parser and wire contract of protocol version 2 | `signal/src/protocol.ts` |
| IP normalisation for the limit keys | `signal/src/ip.ts` |
| Limits and the token bucket | `signal/src/limits.ts` |
| Call to the TURN provider | `signal/src/turn.ts` |
| Deployment configuration in this repository | `signal/wrangler.jsonc` |
| What enters the deployed bundle | `signal/package.json`, `signal/package-lock.json`, `signal/.npmrc`, and the bundle that `wrangler deploy --dry-run` builds |

The argument does not cover:

- the web client of phase P4, which does not exist yet, and the crypto module in `web/src/online/crypto/`;
- the configuration that phase P7 sets in the owner's infrastructure repository: route, WAF rule, secrets, real `ratelimit` namespace IDs, cost alarm, kill switch;
- Cloudflare itself, workerd, the owner's Cloudflare account, and the build tools (wrangler, esbuild, Vitest), whose supply chain [`docs/supply-chain.md`](supply-chain.md) covers;
- the bytes that a TURN relay moves under an issued credential (ADR 0005, "Requirements for P7", condition 2);
- `signal/spike-teavm/`, `signal/test/` and `signal/fuzz/`, which never reach the edge.

## The five goals in plain words

The review plan of 2026-12-07 names the goals ("What you will get"). The spec, section "Security goals a to e: measurable bounds", gives each goal a measurable bound, marked *(proposal)* until the owner confirms it.

- **(a) No unnecessary costs.** On the Workers Free plan the only charge is TURN traffic. Every other use draws on a free daily quota. Per address, an outsider uses no more of each quota than the spec's table allows. No UTC day sees more than 200 TURN credentials, and the Worker calls no host other than the TURN provider.
- **(b) The service stays available.** An attacker stops a function for honest users only with an attack at least as large as the spec's table names, and every function recovers by itself at the time the table names.
- **(c) No remote code execution.** No request can make the service run code, change an SQL statement or the outbound request, or read a secret.
- **(d) Only allowed information is passed on.** Each recipient (a connection, the TURN provider, the rate limiters, storage, logs, another web origin) receives exactly what the spec's table allows, and no client IP address is stored or logged.
- **(e) Reliably and on time.** A relay reaches each other holder of the token once, unchanged and in order. Presence changes go out at once. A stored mailbox slot stays readable until delete or expiry. A TURN request gets an answer within 5 s of provider time.

## How the argument was made

The security check of the review plan ran on 2026-12-08 in four steps:

1. Three review rounds looked at the service once per goal. Each confirmed finding got a test that failed first, then a fix. Finding IDs `G-`, `G2-` and `G3-` come from these rounds.
2. An informal proof per goal split the goal into lemmas, argued each lemma from the code, and tried to break it with probes in local workerd. Its new findings carry the IDs `F-A` (goal a), `NF-` (goal b), `N` (goal c), `D-` (goal d) and `E-` (goal e). Of these, F-A1, F-A3, F-A5, N2 and N3 were then fixed. A review of these fixes found RR-C1 and RR-C2, which were fixed too.
3. Property tests, a stateful model test, guided fuzzing, a coverage measurement and a manual mutation check tested the code. The red tests `F-B1` to `F-B3` come from this step; they pass since the fixes of step 5.
4. This document collects the result. Its writer did not take part in the analysis.
5. After the owner's decisions of 2026-12-08, the spec was revised (D1, D2, D3, D7) and the code was changed to follow it. The change fixed F-B1, F-B2, F-B3 and the socket part of G2-1, limited the delete of a mailbox to `capA` (D2), and emptied the committed origin list (D3). Each new or changed test failed first. A review of that change found three gaps in the tests, which got further tests. This revision of the document records the result. Its writer did not take part in the analysis or in the change.

The analysis of step 2 read the code before the fixes F-A1, F-A3 and F-A5, and before the fixes of step 5. For the lemmas that these fixes touch, the text below rests on the regression tests, which failed before the fix and pass now, and on a re-reading of the fixed code for this document. Nobody repeated the analysis after the fixes. So the fixes of step 5 changed no status: a lemma that was not discharged stays not discharged, and a lemma that was discharged and whose code changed carries the note "re-read after the fixes of 2026-12-08". A new analysis run needs the owner's approval, which this revision did not have; [Next analysis run](#next-analysis-run) lists what that run checks first.

Each goal below has the same parts:

- the claim and its result;
- the adversaries and the assumptions used;
- the lemmas, each with its argument, code references, status and the tests that guard it;
- the attempts to break the argument;
- what the argument does not claim.

## Adversaries

The five analyses share these adversary classes. Each goal names the classes it considers.

| ID | Adversary | Can | Cannot |
|---|---|---|---|
| O | Outsider without any secret | use k addresses (k IPv4 addresses or IPv6 `/64` prefixes; one home line with a `/56` holds 256, a `/48` holds 65,536); use a client outside a browser that sets any `Origin`; send at the highest rate the limits allow; send frames up to the platform maximum of 32 MiB; stay idle so that the DO is evicted; subscribe a token of its own choice so that the idle timeout never closes its connection; time requests around 00:00 UTC; ignore the server's Close frame; stop reading its socket | forge `CF-Connecting-IP` on the edge; read DO memory; control the TURN provider's latency |
| N | Neighbour | everything of O, from the same IPv4 address or `/64` as an honest user, and so with the same IP pseudonym | the same as O |
| C | Malicious contact, or a stranger who learned one presence token | everything of O, plus hold the token with up to 4 connections, send any relay blob to the other holders, ask for TURN with a second address, and read relays slowly or not at all | compute other tokens; decrypt blobs |
| I | Holder of a leaked invite ID | read the mailbox slots; write the offer or answer first, and then `sasOkB` with the capability of its own answer | write the other later slots without a matching capability; delete the mailbox, which only `capA` can do (D2) |
| X | Operator of another web origin | make visitors' browsers open upgrades, which carry the browser's `Origin` and so get `403`; proxy through its own server, which makes it O | change the `Origin` that a browser sends |
| M | Passive observer on a victim's network path | see the sizes and timing of TLS records | read content |
| P | Operator of the service or of the Cloudflare account (goal d only; ADR 0006 trusts it only for availability) | read DO storage and attachments; use platform recovery features | read end-to-end encrypted blobs |
| H | Honest clients under load | reconnect in a loop, retry, run a stale second installation with the same connection ID, hold up to 96 contacts online | — |
| F | Failing dependencies, without an attacker | a `ratelimit` binding outage, a slow or failing TURN provider, a used-up SQLite quota, a failing alarm, an eviction, a deploy | — |

Out of scope for every goal: Cloudflare as an attacker, the owner's account taken over, a bug in workerd, and the TURN provider as an attacker (its strings reach the client).

## Assumptions

Each lemma below rests on some of these assumptions. Kinds: **platform** (Cloudflare or workerd behaviour), **config** (what P7 deploys), **environment** (the test setup), **library** (language or library behaviour), **spec** (a statement of the spec or an open finding that is taken as given). Certainty: **measured** (observed, or read in the original, with date), **reported** (read through a tool that summarises the page, so the original wording was not checked), **unchecked** (nobody read or ran it on 2026-12-08). When Cloudflare changes a limit, a price or a behaviour, re-check every lemma in the column "Used by".

| ID | Kind | Statement | Source, date, certainty | Used by |
|---|---|---|---|---|
| AS-1 | platform | Incoming WebSocket messages are billed 20 to 1 as DO requests. Outgoing messages are free. The exact ping that `setWebSocketAutoResponse` answers is answered without waking the object and costs no duration. An upgrade is 1 Worker request and 1 DO request. Whether the auto-answered ping counts against the request quota is not stated. | DO pricing page (page dated 2026-11-13), 2026-12-08, reported; ADR 0005, "Cloudflare: limits and prices", read 2026-12-06 | a-L1, a-L4, a-L5, a-L6, b-L6 |
| AS-2 | platform | Free plan per day: 100,000 Worker requests, 100,000 DO requests, 13,000 GB-s of DO duration, 5,000,000 rows read, 100,000 rows written, 5 GB stored. Above a limit, further operations of that type fail until 00:00 UTC. | DO pricing and Workers limits pages, 2026-12-08, reported; ADR 0005 | goals a and b throughout |
| AS-3 | platform | Duration is billed at 128 MB for each object that cannot hibernate. Timers, alarms and incoming requests keep it awake. | DO pricing page and "WebSockets best practices" page (dated 2026-11-18), 2026-12-08, reported | a-L2 |
| AS-4 | platform | Each `setAlarm()` is billed as one row written; a delete counts as rows written. Whether an index update adds a row is taken from the spec, not re-read. | DO pricing page, 2026-12-08, reported | a-L9, a-L11 |
| AS-5 | platform | A received WebSocket message can have up to 32 MiB. Storage per object on the Free plan is 1 GB (the limits page also names 10 GB in a table). CPU time is 30 s per invocation. | DO limits page, 2026-12-08, reported; local workerd delivered 33 MiB + 1 byte, measured 2026-12-08 | a-L7, b-L5 |
| AS-6 | platform | An isolate may use up to 128 MB. Above it the runtime starts a new isolate. What then happens to the hibernatable sockets of a DO is not documented. Local workerd enforces no such limit. | Workers limits page, 2026-12-08, reported | b-L5, b-L12, e-L16 |
| AS-7 | platform | One object accepts at most 32,768 hibernatable sockets; `acceptWebSocket` throws beyond that. `getWebSockets()` does not return disconnected sockets, but may still return a socket after `ws.close()`. Local workerd lists a dropped socket whose client has not answered as CLOSING (readyState 2) after a wake-up. | DO state API page (dated 2026-09-30), 2026-12-08, reported; the throw measured in local workerd (`signal/test/workers/abuse.test.ts`, "with 32,768 sockets accepted on the object, the next upgrade gets 429 with Retry-After 60"); the CLOSING state measured with a raw TCP client against `wrangler dev` in the review of the fixes, 2026-12-08 | a-L3, b-L3 |
| AS-8 | platform | Input gate: while the object awaits a storage operation (`sql`, `getAlarm`, `setAlarm`), the platform delivers no other event to it. An await on `fetch`, a `ratelimit` binding or `crypto.subtle` can let other events run. | "Rules of Durable Objects" page, 2026-12-08, reported; held in local workerd runs | a-L3, b-L2, e-L2, e-L8 |
| AS-9 | platform | Output gate: outgoing messages wait until pending storage writes are durable. The page names responses and `fetch`, not WebSocket frames. | "Rules of Durable Objects" page, 2026-12-08, reported; unchecked for WebSocket frames | e-L7 |
| AS-10 | platform | The frames of one socket reach `webSocketMessage` in the order sent, each once, and no message event follows the close event of that socket. | not stated on the pages read; hypothesis from RFC 6455 over TCP; held in local workerd | b-L2, e-L1, e-L2 || AS-11 | platform | A throwing alarm is retried with exponential backoff from 2 s, at most 6 times. An alarm runs at least once. How late it may run is not documented. | DO alarms page, 2026-12-08, reported | a-L11, b-L8, e-L9 |
| AS-12 | platform | After eviction the sockets stay open, memory state is lost, and the constructor runs before the event. The idle time before eviction is "a short period"; goal (a) assumes about 10 s, local workerd showed 30 to 40 s. | "WebSockets best practices" page, 2026-12-08, reported; local observation 2026-12-08 | a-L5, b-L11, b-L17, e-L15 |
| AS-13 | platform | A `ratelimit` binding counts per Cloudflare location, approximately, from a cached count; a refused call adds nothing; bindings with the same `namespace_id` in one account share counters. | rate limit binding page, 2026-12-08, reported; ADR 0005 | a-L1, b-L1, b-L9, d-L11 |
| AS-14 | platform | On the edge, Cloudflare sets `CF-Connecting-IP` and a client cannot forge it. A subrequest from a Worker of another zone carries a fixed address. The page does not say that a client value is overwritten. | HTTP request headers page, 2026-12-08, reported | a-L1, c-L7, d-L2 |
| AS-15 | platform | The DO is reachable only through its namespace binding, so the header `X-Ip-Pseudonym` always comes from `signal/src/index.ts:59`. | Cloudflare DO docs; unchecked on 2026-12-08 | c-L7, d-L2 |
| AS-16 | platform | An exception that leaves the Worker's `fetch` gives a generic error page (Cloudflare error 1101) without the exception text. | unchecked on 2026-12-08 | b-L14, c-L6 |
| AS-17 | platform | An exception that leaves `webSocketMessage` loses only that event; it resets neither the object nor a socket. | measured in local workerd, 2026-12-08; edge undocumented | b-L4, c-L9 |
| AS-18 | platform | At request time the runtime refuses `eval`, `new Function` and WebAssembly compilation from bytes. Defence in depth only: no lemma needs it. In the Vitest isolate `new Function` still worked. | Workers "Web standards" and compatibility flags pages, read through Context7, 2026-12-08; local probe 2026-12-08 | c-L1 |
| AS-19 | platform | `ctx.storage.sql.exec(query, ...bindings)` binds each argument as a value; a binding never becomes SQL text. | SQLite storage API page, 2026-12-08, reported | c-L3 |
| AS-20 | platform | The runtime negotiates permessage-deflate with context takeover when the client offers it. Not forwarding `Sec-WebSocket-Extensions` to the DO does not turn it off. | measured in local workerd, 2026-12-08; edge not measured | d-L13 |
| AS-21 | platform | A SQLite-backed DO can be restored to any point in time of the last 30 days (point-in-time recovery). Not available in local workerd. | SQLite storage API page, read through Context7, 2026-12-08 | d-L14 |
| AS-22 | platform | With compatibility date 2026-11-01 the runtime answers a client's Close frame by itself (`web_socket_auto_reply_to_close`, from compatibility date 2026-04-07). | `signal/wrangler.jsonc:9`; "WebSockets best practices" page, 2026-12-08, reported | b-L2, e-L17 |
| AS-23 | platform | The attachment of a dropped socket, with its mark `d: true`, survives until the platform drops the socket. One page read during the review says "If either side closes the connection, attachments are lost"; if that holds for a server close, the guard of c-L12 loses its input, and after a wake-up the constructor no longer counts the dropped socket under the caps. In local workerd the mark survived an eviction (review of the fixes, raw TCP client, 2026-12-08). | "WebSockets best practices" page, 2026-12-08, reported; check P7-3 of the spec | a-L3, a-L6, b-L3, c-L12, e-L6 |
| AS-24 | platform | A DO subrequest to the TURN provider carries no header of the client; the provider's strings contain neither the key ID nor the API token. | Cloudflare Workers and Realtime TURN docs; unchecked on 2026-12-08 | d-L8 |
| AS-25 | platform | One TURN credential serves one TURN client, and Cloudflare throttles one client at about 100 Mbit/s. | ADR 0005, bullet "TURN has no spending limit", unconfirmed there | goal (a), "Not claimed" |
| AS-26 | config | Phase P7 deploys `signal/wrangler.jsonc` and changes only: one custom-domain route behind the WAF rule, the three secrets, real `ratelimit` namespace IDs that no other Worker of the account uses, `ALLOWED_ORIGINS` with exactly the app origin, a route that fails closed. It adds no compatibility flag. It sets up the TURN cost alarm and the kill switch. No other DO of the account draws on the daily duration quota. | `signal/wrangler.jsonc` of 2026-12-08; ADR 0005, "Requirements for P7"; spec, check P7-4; unchecked, P7 does not exist yet | a-L1, b-L16, c-L11 |
| AS-27 | config | `"observability": {"enabled": false}` alone turns off every log of the Worker, invocation logs and traces included. | ADR 0005, bullet "Workers Logs is on by default": not checked there; unchecked on 2026-12-08 | a-L14, d-L10 |
| AS-28 | environment | Local workerd counts `rowsRead` and `rowsWritten` as the edge bills them, and `evictDurableObject` in tests behaves like an eviction on the edge. | runs of 2026-12-08; unchecked on the edge | a-L8, a-L9 |
| AS-29 | environment | The object's clock `Date.now()` follows real time. The code tolerates a step back (b-L13); a large step forward would expire mailboxes and refill buckets early. | code reading 2026-12-08; hypothesis about the platform clock | b-L13, e-L9 |
| AS-30 | library | `JSON.parse` creates own data properties for `__proto__` and `constructor` and changes no prototype. It does not exhaust the stack on 32,768 opening brackets or 16,000 nested arrays within the frame limit. | ECMA-262, `JSON.parse`; probes in local workerd, 2026-12-08 | b-L4, c-L4 |
| AS-31 | library | The deployed bundle holds only the six files of `signal/src/` and imports only `cloudflare:workers`. | dry-run bundle of 2026-12-08 after the fixes (36.29 KiB, one module, one import, one URL, no `console.`; measured by the writer of this revision); guarded by `signal/test/pure/bundle-and-config.test.ts` | a-L13, c-L2 |
| AS-32 | spec | The frames part of finding G2-1 stays: a dropped connection whose client never answers the Close frame keeps reaching `webSocketMessage` with billed frames, without a limit of this code, until the platform ends the socket. How long the platform waits is unknown. Decision D1 accepts this cost. | finding G2-1; local runs of 2026-12-08; spec, "Rate limits" and check P7-3 ([Findings that are still open](#findings-that-are-still-open)) | a-L6, b-L3, b-L6, d-L15 |
| AS-33 | spec | A connection with 200 tokens needs about 50 KB of memory, so 1,000 connections need about 50 MB. A V8 estimate in Node, not measured in workerd; local workerd showed about 0.18 MB resident memory per socket. | spec, "Connections", Rationale; local measurement 2026-12-08 | b-L5, b-L12 |
| AS-34 | spec | The P4 client follows the spec's rules C1 to C4: one mailbox request at a time on a connection, at most 10 + t billed frames in any t seconds, a wait of `retryAfter` after `rate_limited`, no reconnect of its own after close code 4000, and after close code 4001 a new connection only for a token or a mailbox request. It resubscribes after a DO restart. | spec, "Rules for the client (phase P4)" (decision D7), "Failure modes"; checked by criterion 50 in phase P4, which does not exist yet | b-L15, e-L8, e-L14 |

## Goal (a): no unnecessary costs

**Claim examined:** every cost that an outsider can cause stays inside the bounds of the spec's table (a) and of ADR 0005, under hostile input, with no code path around a bound. The costs are Worker requests, DO requests (incoming WebSocket messages at 20 to 1), duration, SQLite rows read, written and stored, alarms, subrequests to the TURN API, TURN credentials and logs.

**Result:** the claim holds only in a weakened form. Under the assumptions below, and apart from the billed frames of dropped connections (AS-32): the service makes no outbound request except to the TURN provider and writes no log (a-L13, a-L14). Duration stays below the free allowance (a-L2). Stored mailbox content stays at or below about 164 MB, and the alarm runs at most 48 times a day (a-L10, a-L11). No UTC day sees more than 200 TURN credentials (a-L12, after the fix of F-A1). Rows written per address stay below the spec's 72,000 a day plus at most one billed `setAlarm` row per request that finds no alarm (a-L9). DO requests per address stay inside the spec's column "One address that reconnects", about 203,000 a day, for connections that are not dropped (a-L1, a-L3, a-L4). The claim does not cover: the rate of 2 accepted frames per second for an address that keeps its connections (a-L5), frames above 32,768 bytes (a-L7), dropped connections (a-L6), and Worker requests before the upgrade (a-L16). The fixes of 2026-12-08 changed the code of a-L3, a-L4, a-L6 and a-L7 after the analysis; their status did not change ([How the argument was made](#how-the-argument-was-made)).

**Adversaries:** O, C, X, H.

**Assumptions used:** AS-1 to AS-5, AS-7, AS-8, AS-11, AS-12, AS-13, AS-14, AS-23, AS-25 to AS-28, AS-31, AS-32.

### Lemmas

**a-L1. A request reaches the DO only through one gate (discharged).** The Worker answers `404`, `426`, `403` and `500` in this order before it calls a rate limiter or the DO, then asks `RL_CONNECT` (20 per 60 s per IP pseudonym). `checkLimit` refuses when the limiter is missing, throws or says no. The Worker rebuilds the forwarded headers itself, so a client cannot inject `X-Ip-Pseudonym`. So one pseudonym causes at most about 20 DO fetches per 60 s, also when the DO then answers `429` at a cap. Each refused request still costs one Worker request (a-L16). An address that holds 8 connections and keeps sending upgrades costs up to 28,800 more DO requests a day; that is inside the spec's column "reconnects" (203,000), not inside the column "keeps its connections" (8,648). Since the fix of F-A3, an upgrade also runs the re-arm check of the clean-up alarm: at most one `getAlarm` and one row read per 5 minutes.
Code: `signal/src/index.ts:36-60`, `signal/src/rendezvous.ts:60-66`, `signal/src/rendezvous.ts:194-198`, `signal/src/rendezvous.ts:503-515`.
Tests: `signal/test/workers/http.test.ts`, `signal/test/workers/index-forward.test.ts`, `signal/test/workers/cost-bounds.test.ts` (upgrades at the cap), `signal/test/workers/coverage-gaps.test.ts`.

**a-L2. One object, so duration stays below the free allowance (discharged).** `rendezvousStub` is the only place that makes a stub, and it always uses the name `v2`. The only timer is the 5 s timeout of a TURN request, which `finally` clears. So duration is at most 0.128 GB × 86,400 s = 11,059 GB-s a day, below the free 13,000 GB-s, whatever the traffic (under AS-3). That is 85 % of the allowance. A billed frame before each idle period ends (AS-12) keeps the object awake all day, and a second active DO in the account would then exceed the quota (question 15).
Code: `signal/src/rendezvous.ts:69-71`, `signal/src/turn.ts:55-62`, `signal/src/turn.ts:85-89`, `signal/wrangler.jsonc:14-16`.
Tests: `signal/test/pure/bundle-and-config.test.ts` (single instance), `signal/test/workers/http.test.ts` (forwards to the one shard `v2`).

**a-L3. At most 8 counted connections per pseudonym and 1,000 in total (discharged under AS-8; re-read after the fixes of 2026-12-08).** `fetch()` first closes idle connections (b-L17), then checks both caps before it accepts a socket and answers `429` above a cap. `acceptWebSocket` that throws at the platform maximum also gives `429` (first fix of G2-1). Since the fix of the socket part of G2-1, a drop no longer frees the place: `drop()` releases tokens and claim through `releaseAll()`, and only `forget()`, which the close and error events call, uncounts the connection. After a wake-up the constructor counts every listed socket that carries the dropped mark, whatever its readyState, and every other listed socket that is open. The dropped branch comes before the readyState check, and a comment in the code says why. Since the fix of F-A3, `fetch()` awaits `rearmOnTraffic` between the cap check (line 194) and the count (line 210). The awaits inside it are storage operations, so under AS-8 no other upgrade runs in between. Without AS-8, two upgrades could both pass the check (W-1). No test sends concurrent upgrades.
Code: `signal/src/rendezvous.ts:142-155`, `signal/src/rendezvous.ts:188-214`, `signal/src/rendezvous.ts:234-248`, `signal/src/rendezvous.ts:322-354`, `signal/src/limits.ts:22-23`.
Tests: `signal/test/workers/abuse.test.ts` (connection caps; 32,768 sockets give `429`; "a connection dropped by the server frees its slot only when the platform ends it"), `signal/test/workers/closed-and-idle.test.ts` (criterion 44, including a socket listed as CLOSING at a wake-up), `signal/test/workers/cost-bounds.test.ts` (caps after an eviction), `signal/test/workers/protocol-ws.test.ts` (G-2).

**a-L4. Every billed frame of a connection that is not dropped takes a token from both buckets or is refused, and the 101st refusal closes the connection (discharged; re-read after the fixes of 2026-12-08).** Since the fixes, `webSocketMessage` calls `handleMessage` inside `try`. `handleMessage` has no path between the check for an ended or dropped connection and the buckets other than the two drops for binary and oversized frames. On that path it now also records the time of the frame and, for a connection without a token, saves the attachment (b-L17). `error()` counts every `rate_limited` reply, from a bucket or from `RL_MAILBOX` or `RL_TURN`, stores the count in the attachment and drops the connection with 1008 above 100. The count survives a wake-up (fix of G2-2).
Code: `signal/src/rendezvous.ts:734-766`, `signal/src/rendezvous.ts:294-306`, `signal/src/rendezvous.ts:218-231`, `signal/src/limits.ts:30`.
Tests: `signal/test/workers/protocol-ws.test.ts` (criteria 18 and 19), `signal/test/workers/abuse.test.ts` (ping variants, shared bucket), `signal/test/workers/mutation-gaps.test.ts`, `signal/test/pure/limits.test.ts`, `signal/test/pure/limits.property.test.ts`.

**a-L5. An address that keeps its connections gets at most 40 + 2 accepted frames per second (not discharged; finding F-A2, open).** Both buckets live only in memory and start full after every wake-up. An attacker who sends a burst, waits until the object is evicted and repeats gets a full shared bucket each time. A probe accepted 160 frames at one clock value across three evictions. With an eviction after about 10 s of silence (AS-12), the rate doubles to about 4 frames per second, about 17,280 DO requests a day per address against the table's 8,648, while no other traffic keeps the object awake. The spec contradicts itself here: its table assumes the 2 per second, its "Rate limits", Limits, says that the buckets reset on eviction.
Code: `signal/src/rendezvous.ts:250-257`, `signal/src/rendezvous.ts:762-764`, `signal/src/rendezvous.ts:132-156`.
Tests: `signal/test/workers/cost-bounds.test.ts` (characterised: after an eviction, 40 more frames pass).

**a-L6. A dropped connection costs nothing more and takes no action (not discharged; the frames part of G2-1 stays).** Since the fix of F-A5 the guard reads the dropped mark through `conn()`, which restores it from the attachment, so a dropped socket takes no action after a wake-up (under AS-23). Since the fixes of 2026-12-08, the guard is the first statement of `handleMessage` after `conn()`: a frame of a dropped connection, and of an ended one, returns before any parse, token, count or reply (decision D1; criterion 43). That also fixes F-B2: `forget()` sets the mark `ended`, so a message handled after the close event no longer counts the connection again (criterion 45). One gap remains, and the code cannot close it: every later frame of a dropped socket still reaches the handler and is billed, without a limit of this code (AS-32). Decision D1 accepts that cost until check P7-3 has measured it. A second, smaller gap is new: the mark `ended` lives in memory only (S-2 in [Findings that are still open](#findings-that-are-still-open)).
Code: `signal/src/rendezvous.ts:734-759`, `signal/src/rendezvous.ts:330-354`, `signal/src/rendezvous.ts:800-811`.
Tests: `signal/test/workers/abuse.test.ts` (G-1, G3-1, F-A5), `signal/test/workers/cost-bounds.test.ts` (dropped connection after an eviction), `signal/test/workers/closed-and-idle.test.ts` (criterion 43 for the close codes 1003, 1008, 1009, 4000 and 4001, before and after a wake-up, and through the real triggers of 1003, 1008 and 1009; criterion 45), `signal/test/workers/review-findings.test.ts` (F-B2).

**a-L7. Work and memory per billed frame are bounded by the frame limit (not discharged; F-A4 and F-B1 fixed after the analysis).** For frames of at most 32,768 bytes the analysis found that the lemma holds: the size check runs before `JSON.parse`, parsing is linear, no regular expression backtracks, `subscribe` handles at most 200 tokens. For larger frames it did not hold: `frameByteLength` encoded the whole message to UTF-8 before the comparison, up to the platform's 32 MiB (AS-5). Probes closed 1, 8 and 31 MiB frames with 1009 after 5, 24 and 82 ms; the second copy of up to 32 MiB landed in an isolate of 128 MB. Since the fix of F-B1, the handler compares `message.length` with 32,768 first and encodes only a string that passes that check (decision D1). The shortcut decides the same case, because a string's length in UTF-16 code units never exceeds its UTF-8 byte length. The fix removes the second copy, not the first: the platform still hands the handler a string of up to 32 MiB.
Code: `signal/src/rendezvous.ts:753`, `signal/src/protocol.ts:105-110`, `signal/src/protocol.ts:48`, `signal/src/protocol.ts:146-210`, `signal/src/ip.ts:8`, `signal/src/ip.ts:18`.
Tests: `signal/test/workers/protocol-ws.test.ts` (criterion 7), `signal/test/workers/cost-bounds.test.ts` (32,768 and 32,769 bytes), `signal/test/workers/review-findings.test.ts` (F-B1 and criterion 46: 32 MiB closes with 1009 and no string longer than 32,768 code units reaches `TextEncoder.encode`; 16,385 two-byte characters close with 1009; 32,768 ASCII characters get a normal reply), `signal/test/pure/protocol.property.test.ts`.

**a-L8. Claim, subscribe, unsubscribe, relay, ping and refused frames make no storage call (discharged after the fix of F-A3, for an object that is awake).** Before the fix, `dispatch` ran `rearmOnTraffic` for most requests, which read a row once per 5 minutes and after every wake-up. The fix moved that check to the upgrade (a-L1). Now `dispatch` makes no storage call before it hands a request to its handler, and the handlers of these requests use none. A refused frame returns before `dispatch`. `mailbox.write`, `mailbox.delete` and `turn` ask their limiter before any storage call. One gap stays: a frame that wakes the object runs the constructor, whose `ensureSchema` makes 4 `sql.exec` calls and reads 1 row before the frame is handled. No test can see this, because a spy can only be set after the constructor (question 11). Since the fixes of 2026-12-08, every billed frame of a connection without a token, a refused one included, calls `serializeAttachment` to save the time of the frame (b-L17). That is no call of `ctx.storage`, and no source read for this document says whether the edge bills it; the analysis did not see this code.
Code: `signal/src/rendezvous.ts:777-798`, `signal/src/rendezvous.ts:136-140`, `signal/src/rendezvous.ts:159-179`, `signal/src/rendezvous.ts:518-520`, `signal/src/rendezvous.ts:632-634`, `signal/src/rendezvous.ts:701-703`, `signal/src/rendezvous.ts:761`.
Tests: `signal/test/workers/frames.test.ts` (criterion 39 and F-A3), `signal/test/workers/cost-bounds.test.ts` (criterion 39 on a fresh instance; refused frames cost no rows), `signal/test/workers/mutation-gaps.test.ts` (re-arm check once per 5 minutes).

**a-L9. Each accepted mailbox request reads and writes at most 5 rows, apart from deleting expired mailboxes (discharged).** Measured in local workerd on 2026-12-08, as rows read / rows written:

| Request | Rows read / written |
|---|---|
| first offer | 4 / 3 |
| later offer | 3 / 3 |
| offer over an expired mailbox of the same invite ID | 5 / 4 |
| the same after a lost alarm | 6 / 4 (the sixth read is the delete of the expired mailbox, which the spec exempts) |
| `get` | 2 / 0 |
| schema set-up at a wake-up | 1 / 0 |
| two issued TURN credentials, one after the other | 2 / 2, then 3 / 1 |

`mailbox.get` is not behind `RL_MAILBOX` but writes nothing. `setAlarm` adds one billed row that the cursor sums do not show (AS-4, finding F-A6). The TURN figures were measured before the fix of F-A1 changed the delete of old counters; they were not measured again.
Code: `signal/src/rendezvous.ts:517-535`, `signal/src/rendezvous.ts:549-608`, `signal/src/rendezvous.ts:610-652`, `signal/src/rendezvous.ts:463-472`, `signal/src/rendezvous.ts:679-693`.
Tests: `signal/test/workers/mailbox.test.ts` (criterion 33), `signal/test/workers/cost-bounds.test.ts` (offer over an expired mailbox), `signal/test/workers/turn.test.ts` (G3-4: a request without a credential writes no row).

**a-L10. Stored data stays at or below 2,000 mailbox rows of at most 5 × 16,384 + 64 bytes, plus at most 3 counter rows (discharged).** Invariant: the counter `mailbox` is at least the number of rows. It starts as `COUNT(*)`. Every insert, every delete and every purge changes the rows and the counter in one `transactionSync` without an await (fix of G-5). An offer at a counter of 2,000 purges expired rows first and is refused if the counter is still 2,000. The parser caps a blob at 16,384 decoded bytes, and the rows store bytes, not text (fix of G-7). In local workerd 2,000 full mailboxes took 165,228,544 bytes of database, 0.8 % above the spec's 164 MB, which counts blobs and verifiers only (question 10). The argument was made by reading; the stateful model test checks the invariant after every step.
Code: `signal/src/rendezvous.ts:175-177`, `signal/src/rendezvous.ts:463-472`, `signal/src/rendezvous.ts:562-578`, `signal/src/rendezvous.ts:643-647`, `signal/src/rendezvous.ts:687-693`, `signal/src/protocol.ts:135-140`, `signal/src/limits.ts:10`.
Tests: `signal/test/workers/mailbox.test.ts` (criteria 11 and 33, G-5, G-7), `signal/test/workers/model.test.ts`, `signal/test/workers/coverage-gaps.test.ts`, `signal/test/workers/mutation-gaps.test.ts`.

**a-L11. The clean-up alarm runs at most 48 times a day, at most 288 times while storage fails, and at most one alarm is pending (discharged).** `alarm()` sets the next alarm to the earliest remaining expiry plus 30 minutes. Every remaining row expires later than now, so two runs are at least 30 minutes apart. A failed run sets one retry 5 minutes ahead (fix of G-4). `ensureCleanupAlarm` sets an alarm only when `getAlarm()` returns none. If the retry `setAlarm` also throws, the platform retries at most 6 times (AS-11); then the next upgrade or mailbox request arms the alarm again (fixes of G2-5 and G3-3).
Code: `signal/src/rendezvous.ts:658-671`, `signal/src/rendezvous.ts:475-515`, `signal/src/limits.ts:12-16`.
Tests: `signal/test/workers/mailbox.test.ts` (G-4, G2-5, G3-3, criterion 33), `signal/test/workers/cost-bounds.test.ts` (an offer every minute for a day: at most 48 runs; exact retry of 300,000 ms), `signal/test/workers/mutation-gaps.test.ts`.

**a-L12. No UTC day sees more than 200 TURN credentials, whatever the attacker budget (discharged after the fix of F-A1).** After the awaited limiter, the budget read, the comparison `used + turnInFlight >= 200` and the increment of `turnInFlight` run without an await. The credential is counted after the provider answered, under the UTC day of that moment, and the count deletes only counters of earlier days. A request that is in flight across 00:00 UTC is part of `turnInFlight` and so takes a place of the new day. Before the fix, such a late answer deleted the new day's counter; a probe showed 6 credentials issued after midnight while the counter said 1.
Code: `signal/src/rendezvous.ts:675-730`, `signal/src/limits.ts:19`.
Tests: `signal/test/workers/abuse.test.ts` (criterion 32 and F-A1), `signal/test/workers/cost-bounds.test.ts` (5 requests in flight at 199; a request in flight across midnight), `signal/test/workers/model.test.ts`.

**a-L13. The only outbound request goes to the TURN API, with constant content, and at most one per TURN request that passed `RL_TURN` and the budget (discharged).** `requestIceServers` builds the URL from a constant origin and the encoded key ID, and the body from the constant lifetime of 600 s. It sets `redirect: "manual"` (fix of G2-7) and aborts after 5 s. The bundle holds one URL and no other outbound call. A provider failure is not counted. So while the provider fails, each pair of addresses can cause 5 provider calls a minute without end. That happens, for example, after the kill switch deleted the TURN key while the secrets are still set. These subrequests are not billed (question 9).
Code: `signal/src/turn.ts:22`, `signal/src/turn.ts:50-90`, `signal/src/rendezvous.ts:713-721`, `signal/src/index.ts:60`.
Tests: `signal/test/workers/turn.test.ts` (criteria 12 to 14 and 23, G2-7), `signal/test/workers/cost-bounds.test.ts` (outbound requests), `signal/test/pure/turn.test.ts`, `signal/test/pure/turn.property.test.ts`, `signal/test/pure/bundle-and-config.test.ts`.

**a-L14. The Worker writes no log (discharged, under AS-27).** The bundle has no `console.` call. `signal/wrangler.jsonc` sets observability off, `workers_dev` false and `preview_urls` false, and has no tail consumer and no Logpush key.
Code: `signal/wrangler.jsonc:10-13`.
Tests: `signal/test/pure/static.test.ts` (criterion 21), `signal/test/pure/bundle-and-config.test.ts`.

**a-L15. One frame causes a bounded number of outgoing frames (discharged).** A relay reaches at most 3 other holders. A subscribe or a close causes at most 200 presence frames. Outgoing frames are free (AS-1). A `mailbox.get` reply has about 110,000 bytes for a request of about 100 bytes; Workers bill no egress. Goal (b), b-L12, covers the memory of replies that nobody reads.
Code: `signal/src/rendezvous.ts:359-398`, `signal/src/rendezvous.ts:409-415`, `signal/src/limits.ts:7`.
Tests: `signal/test/workers/protocol-ws.test.ts` (criteria 2, 5, 6), `signal/test/workers/delivery.test.ts`.

**a-L16. Worker requests before the upgrade are bounded (not discharged; the spec does not claim it).** Every request to the route costs one Worker request, also a `404`, `426`, `403` or `429`. About 70 a minute from one address use up the free day. The WAF rule of phase P7 is the only layer (AS-26).
Code: `signal/src/index.ts:34-51`.
Tests: none; no code can bound it.

### Attempts to break it

| Attempt | Result |
|---|---|
| A TURN request reads the budget before 00:00 UTC and gets its answer after it | Broke a-L12 before the fix: the new day's counter went from 4 to gone to 1 while 6 credentials were issued (F-A1, fixed) |
| Evictions refill the shared bucket without the clock moving | Broke the table's rate: 160 accepted frames at one clock value across three evictions (F-A2, open) |
| A relay 5 minutes after the last re-arm check | Broke criterion 39 before the fix: 1 storage call and 1 row read (F-A3, fixed) |
| Text frames of 1, 8 and 31 MiB | Each was encoded in full and closed with 1009 after 5, 24 and 82 ms; no crash locally, where no memory limit applies (F-A4; fixed after the analysis as F-B1) |
| After a simulated wake-up, the first frame of a dropped socket | Before the fix of F-A5 the claim of that frame was accepted and the connection counted again (F-A5, fixed) |
| A client that ignores the server's Close, then an eviction | Not reproducible in the Vitest client, which always completes the close. Raw TCP clients against `wrangler dev` showed it (G2-1). After the fixes of 2026-12-08 the frames still reach the handler; the handler ignores them, and the platform still bills them |
| Row counts of mailbox cases outside criterion 33 | Within the bound as worded; the `setAlarm` row is not in the cursor sums (F-A6, open question) |
| Concurrent upgrades or a wake-up to pass the caps | No input found by reading; not run with concurrent upgrades (a-L3) |
| Logs, foreign hosts or dynamic code in the bundle | No break: 34.70 KiB, one import, one URL, no `console`, no `eval` |
| Backtracking or super-linear parsing within 32,768 bytes | No input found by reading; the fuzzing of the parser found none either ([Evidence](#evidence)) |

### Not claimed

- Any bound on the billed frames of a dropped connection whose client never answers the Close (G2-1, frames part). Every per-connection and per-pseudonym bound above excludes them. Decision D1 leaves them to the platform; check P7-3 measures how long the edge keeps such a socket.
- The rate of 2 accepted frames per second across evictions (F-A2).
- A memory bound for frames above 32,768 bytes. The fix of F-B1 removed the second copy; the platform's own string of up to 32 MiB remains (a-L7).
- A bound on Worker requests before the upgrade (a-L16), and on DO requests from upgrades refused at a cap: up to 20 per 60 s per pseudonym.
- The bytes of an issued TURN credential. 200 credentials bound the count, not the traffic. Under AS-25 one credential moves at most 7.5 GB, 200 credentials at most 1,500 GB and about 75 USD a day; without AS-25 there is no bound. The cost alarm and the kill switch of phase P7 are the only stop.
- Anything per address for a holder of a `/56`, `/48` or 6to4 prefix beyond "one budget per `/64`" (question 14). The `ratelimit` bindings count per location and only approximately (AS-13).
- Anything on Workers Paid, where the same use becomes a charge.

## Goal (b): the service stays available

**Claim examined:** an adversary stops or degrades a function for honest users only with an attack at least as large as the row of the spec's table (b). Each function recovers by itself at the time that row names.

**Result:** the claim can be argued for the entry gate, the cap bookkeeping inside the object, the isolation of storage failures, the alarm, the mailbox cap, TURN and the rebuild after an eviction. The analysis could not argue it for four places:

- dropped sockets and their frames (G2-1);
- memory used by client frames of up to 32 MiB before the size check (F-B1);
- memory used by replies that a client never reads;
- an exception of the DO stub call in the Worker.

The fixes of 2026-12-08 changed the first two places. Dropped sockets now count under the caps until the platform ends them, so they no longer pile up outside the caps; their frames are still billed (b-L3, b-L6). The size check now runs before any encoding (b-L5). These lemmas stay not discharged until a new analysis. The idle timeout is new and was not analysed (b-L17).

Two figures of the spec's table are too optimistic. One holder of a `/56` is the "125 addresses" of the total cap. One malicious contact, not two addresses, drains the TURN budget.

**Adversaries:** O, N, C, X, F.

**Assumptions used:** AS-1, AS-2, AS-5 to AS-8, AS-10 to AS-13, AS-16, AS-17, AS-22, AS-23, AS-26, AS-29, AS-30, AS-32 to AS-34.

### Lemmas

**b-L1. Every connection enters through one gate that fails closed, and the client cannot choose its IP pseudonym (discharged).** As a-L1. An outage of `RL_CONNECT` stops new connections for everyone, as the spec wants, and leaves open connections alone.
Code: `signal/src/index.ts:36-60`, `signal/src/rendezvous.ts:60-66`, `signal/src/rendezvous.ts:188-214`, `signal/wrangler.jsonc:18-22`.
Tests: as a-L1.

**b-L2. Inside the object the cap bookkeeping neither leaks a place nor frees one twice (discharged under AS-8 and AS-10; re-read after the fixes of 2026-12-08).** `count` and `uncount` are guarded by the flag `counted`, so a second call does nothing. The connection is counted at the accept, in the constructor for every listed socket that carries the dropped mark or is open, and in `handleMessage` for a socket that is neither dropped nor ended. Since the fixes, only `forget` uncounts it, through the close event or the error event; a drop keeps the place (a-L3). After a wake-up the tables come back from the attachments. The analysis found one gap: if a message event followed the close event of the same socket, the handler counted it again and nothing freed it. The fix of F-B2 closes it inside one instance: `forget` sets the mark `ended`, and the handler returns at once for an ended connection (criterion 45). Two residues are new and were not analysed. The mark `ended` lives in memory only, so after a wake-up between the close event and a late message event the socket could count again (S-2). And after a wake-up the constructor does not count a socket that is listed as CLOSING without the dropped mark; it counts it at its next frame (S-1). Whether the platform ever delivers a message after the close event is AS-10. The await between cap check and count is discussed in a-L3.
Code: `signal/src/rendezvous.ts:132-156`, `signal/src/rendezvous.ts:234-248`, `signal/src/rendezvous.ts:322-354`, `signal/src/rendezvous.ts:742-759`, `signal/src/rendezvous.ts:800-811`.
Tests: `signal/test/workers/abuse.test.ts` (caps), `signal/test/workers/protocol-ws.test.ts` (G-2, G2-3), `signal/test/workers/cost-bounds.test.ts` (caps after an eviction), `signal/test/workers/coverage-gaps.test.ts` (error event), `signal/test/workers/model.test.ts`, `signal/test/workers/review-findings.test.ts` (F-B2), `signal/test/workers/closed-and-idle.test.ts` (criteria 44 and 45).

**b-L3. The caps bound the sockets that the platform holds for the object (not discharged; socket part of G2-1 fixed after the analysis).** The analysis found that a drop freed the place at once, while the platform kept the socket until the client answered the close (AS-32). One address could open 20 connections a minute, get each dropped with one binary frame and never answer: 28,800 sockets a day outside both caps. The platform maximum of 32,768 sockets (AS-7) was then reached by 1 address in about 27 hours or by 2 addresses in about 14 hours (arithmetic, not measured). In a local run with raw clients that never answered the close, 2,200 of 2,200 upgrades from 110 addresses, and 20 of 20 from one address, got `101`; the counted connections stayed at 0. Since the fix of decision D1, a dropped connection keeps its place under both caps until the platform ends it, also across a wake-up (a-L3). The review of the fix repeated the raw-client run against `wrangler dev`: with 8 connections of one address and one of them dropped and never answering, the ninth upgrade got `429`, before and after an eviction. So one address holds at most 8 sockets, and all addresses together at most 1,000 counted ones, as long as the dropped mark survives (AS-23). Three things keep the lemma open. Sockets that the constructor does not count (S-1) can still exist beside the caps. How long the edge keeps a dropped socket is unknown (check P7-3). And the caps now also lock out: a pseudonym whose 8 connections were dropped and never answer gets `429` until the platform ends them, and about 125 addresses, or one `/56`, can fill the total cap in the same way. The idle timeout does not help against that, because a connection that it closes still counts until its client answers (b-L17).
Code: `signal/src/rendezvous.ts:142-155`, `signal/src/rendezvous.ts:192-207`, `signal/src/rendezvous.ts:341-354`, `signal/src/limits.ts:22-23`.
Tests: `signal/test/workers/abuse.test.ts` (32,768 sockets give `429`; a dropped connection frees its place only after the close event), `signal/test/workers/closed-and-idle.test.ts` (criterion 44: `429` after the drop and `101` after the close event, also across an eviction and for a socket listed as CLOSING; a connection replaced with 4000 keeps its place until its close event).

**b-L4. No client frame makes an exception leave a handler (discharged, under AS-17; re-read after the fixes of 2026-12-08).** The dropped, binary and size checks call only `drop()`, whose platform calls sit in `try`. `parseClientMessage` catches `JSON.parse` and otherwise only compares. `dispatch` runs inside `try`, and its `catch` sends `server_error`. The close and error handlers call `forget`, whose platform calls sit in `try`. The analysis found one platform call without a guard: `saveAttachment` inside `error()` for a `rate_limited` reply. Since the fix of F-B3, `error()` calls `trySaveAttachment`, which catches the failure, and `webSocketMessage` wraps the whole handler in a `try` whose `catch` does nothing (decision D1; criterion 47). The second guard makes the first one unobservable: a mutant that calls `saveAttachment` again inside `error()` survives, as an equivalent mutant.
Code: `signal/src/rendezvous.ts:286-319`, `signal/src/rendezvous.ts:734-775`, `signal/src/rendezvous.ts:800-811`, `signal/src/protocol.ts:146-210`.
Tests: `signal/test/workers/frames.test.ts` (criterion 41: 10,000 generated frames), `signal/test/workers/review-findings.test.ts` (F-B3 and criterion 47; exceptions in the dispatch, in the connection bookkeeping and in `webSocketClose`), `signal/test/pure/protocol.property.test.ts`, `signal/test/pure/fuzz-regression.test.ts`.

**b-L5. The work and memory of one client frame are bounded by 32,768 bytes (not discharged; F-B1 fixed after the analysis).** As a-L7. The analysis computed: with the spec's estimate of about 50 MB of state at 1,000 connections (AS-33), one frame of 32 MiB brings the isolate to roughly 114 MB, and two such frames before a garbage collection pass 128 MB (arithmetic, AS-6). That arithmetic was made before the fix and not repeated. Since the fix, the encoded copy is gone; the platform's string of up to 32 MiB per frame remains. Time is small: 3 ms for a 32 MiB frame locally.
Code: `signal/src/rendezvous.ts:753`, `signal/src/protocol.ts:108-110`.
Tests: `signal/test/workers/review-findings.test.ts` (F-B1, criterion 46).

**b-L6. The billed frames of one address are bounded (not discharged; the frames part of G2-1 stays).** For a connection that is not dropped, a-L4 holds. For a dropped connection, the handler returns at its first check, and the platform still bills each frame (AS-32). One dropped socket that sends 1,000 frames a second uses the 100,000 daily DO requests in about 33 minutes (arithmetic). Locally, 200,000 frames from one dropped socket reached the handler in 14.2 s, and during such a flood the relay of an honest pair took up to 39 s instead of about 6 ms; these runs were made before the fixes and not repeated. Decision D1 answered question 1: the spec now names this cost as one that only the platform bounds ("Rate limits"; table (b), row "Every function").
Code: `signal/src/rendezvous.ts:746`.
Tests: none can bound it; check P7-3 measures the edge.

**b-L7. A storage failure or a used-up SQLite quota stops only pairing and TURN (discharged).** The constructor catches `ensureSchema` (fix of G-6). Claim, subscribe, unsubscribe, relay and the upgrade's cap check use no storage, and the upgrade's re-arm check catches every failure. Mailbox handlers answer `server_error`; `turn` answers `turn_unavailable` when the budget read or the count throws. The row statements of a write and the counter change in one transaction, so a throw leaves both as they were (fix of G-5).
Code: `signal/src/rendezvous.ts:136-140`, `signal/src/rendezvous.ts:489-515`, `signal/src/rendezvous.ts:517-535`, `signal/src/rendezvous.ts:706-726`.
Tests: `signal/test/workers/frames.test.ts` (criterion 42), `signal/test/workers/protocol-ws.test.ts` (G-6), `signal/test/workers/mailbox.test.ts` (G-5), `signal/test/workers/cost-bounds.test.ts` (TURN with failing storage).

**b-L8. The clean-up alarm cannot loop or storm, and a lost alarm is armed again by later traffic (discharged).** As a-L11. Since the fix of F-A3 only an upgrade or a mailbox request arms a lost alarm again, not a frame on an open connection (question 11).
Code and tests: as a-L11.

**b-L9. The mailbox cap blocks new invites only while 2,000 live mailboxes exist, and recovers by expiry without the alarm and without the owner (discharged).** The counter is never below the number of rows (a-L10). At the cap an offer purges expired rows first, so the cap applies to live mailboxes even when no alarm ran. No await separates the row read from the write. Filling the cap takes 1 address 200 minutes (`RL_MAILBOX`, 10 per 60 s).
Code: `signal/src/rendezvous.ts:463-472`, `signal/src/rendezvous.ts:517-535`, `signal/src/rendezvous.ts:549-578`, `signal/src/rendezvous.ts:631-652`.
Tests: `signal/test/workers/mailbox.test.ts` (criterion 11), `signal/test/workers/coverage-gaps.test.ts`, `signal/test/workers/mutation-gaps.test.ts` (cap check).

**b-L10. A TURN outage, a missing secret, a used-up budget or a failing `RL_TURN` affects only `turn`, each request for at most 5 s (discharged for the bound of 200 a day; two sharper attacks are questions).** The order in `turn()`: holder check, peer of another pseudonym, `RL_TURN` (fails closed), budget read, in-flight counter, provider call with a 5 s timeout, count after the answer. The day change is a-L12. Two attacks are smaller than the spec's table says. One malicious contact needs only one address, because its honest peer is the "peer of another pseudonym": 5 credentials a minute, so the budget of 200 is gone after 40 minutes. And while writes fail but reads work, every `turn` request calls the provider and discards the credential (question 9).
Code: `signal/src/rendezvous.ts:675-730`, `signal/src/turn.ts:50-90`, `signal/src/limits.ts:19`.
Tests: `signal/test/workers/turn.test.ts`, `signal/test/workers/abuse.test.ts` (peer rule, budget), `signal/test/workers/cost-bounds.test.ts` (TURN under concurrency; characterised: writes failing).

**b-L11. An eviction loses nothing that availability needs (discharged; re-read after the fixes of 2026-12-08).** Tokens, the claim, the cap counts, the dropped mark and the abuse counter come back from the attachments. Since the fixes, the count includes dropped sockets, and the time of the last frame (`f`) comes back too, for the idle timeout. Lost by design: both token buckets (a-L5) and `turnInFlight`, whose requests died with the isolate. Lost since the fixes: the mark `ended` (S-2). An attachment with 200 tokens stays far below 16,384 bytes.
Code: `signal/src/rendezvous.ts:132-156`, `signal/src/rendezvous.ts:218-231`, `signal/src/rendezvous.ts:259-269`.
Tests: `signal/test/workers/protocol-ws.test.ts` (criterion 24, G2-3, G-2), `signal/test/workers/delivery.test.ts`, `signal/test/workers/mutation-gaps.test.ts` (abuse counter and time of last frame in the attachment), `signal/test/workers/cost-bounds.test.ts` (caps after an eviction), `signal/test/workers/closed-and-idle.test.ts` (criteria 44 and 48 across an eviction).

**b-L12. The memory of the object is bounded by the caps (not discharged).** The object's own tables are bounded: every entry belongs to a counted connection or is removed in `forget`. The data that the object hands to `ws.send` is not: `send()` has no bound per receiver and no view of what is still unsent. A client that asks for `mailbox.get` replies of 109,379 bytes at 2 per second and never reads makes the platform hold 219 KB per second per address. Locally, 2 addresses requested 102 MB of replies in 240 s; all were delivered when the clients read again, and the workerd process grew from 84 MB to 114 MB. Whether the edge counts this against the 128 MB of the isolate (AS-6), limits it, or closes the client is not documented.
Code: `signal/src/rendezvous.ts:286-292`, `signal/src/rendezvous.ts:413`, `signal/src/rendezvous.ts:610-629`.
Tests: none; only the edge can show it (question 7).

**b-L13. Clock handling cannot stop a function (discharged).** The object reads only its own clock. The token bucket refills only when the clock moved forward, so a step back neither refills nor throws. The re-arm check runs again after a step back. `setAlarm` never schedules into the past of the real clock. The UTC day of the TURN counter is derived per request.
Code: `signal/src/rendezvous.ts:181-184`, `signal/src/limits.ts:59-64`, `signal/src/rendezvous.ts:503-507`, `signal/src/rendezvous.ts:679-693`.
Tests: `signal/test/pure/limits.property.test.ts` (clock steps back), `signal/test/pure/limits.test.ts`, `signal/test/workers/mutation-gaps.test.ts`, `signal/test/workers/abuse.test.ts` (day change).

**b-L14. The Worker answers every request with a row of the spec's table "HTTP responses before the upgrade" (not discharged).** `signal/src/index.ts:60` returns the stub call without a `catch`. If the object is overloaded, being replaced by a deploy, or the DO quota is used up, the stub throws and the platform answers with its error page (AS-16), which no row of the table names. Every overload case of goal (b) ends on this path (question 8).
Code: `signal/src/index.ts:60`.
Tests: none; the spec names no response yet.

**b-L15. A neighbour, contact or token holder harms only the users the spec names (discharged; one consequence is a question).** A replacement needs the connection ID, which no frame carries. `token_full` needs the token. A relay flood reaches at most 3 other holders. The shared bucket and the abuse counter belong to one pseudonym and one connection. A neighbour on the same pseudonym can empty the shared bucket so that an honest connection's frames are refused; each refusal counts towards that connection's close with 1008. A probe closed the honest connection after 41 accepted and 101 refused frames. That follows the spec's rows "Messages per IP" and "Abuse", but it means a neighbour can end an honest connection, not only slow it (question 3).
Code: `signal/src/rendezvous.ts:294-306`, `signal/src/rendezvous.ts:377-398`, `signal/src/rendezvous.ts:409-440`, `signal/src/rendezvous.ts:762-765`.
Tests: `signal/test/workers/cost-bounds.test.ts` (characterised: neighbour causes 1008), `signal/test/workers/abuse.test.ts` (`/64` sharing), `signal/test/workers/claim.test.ts`.

**b-L16. The configuration in this repository fails closed if deployed unchanged, and the bundle holds no code beyond `signal/src/` (discharged; re-read after the fixes of 2026-12-08).** Since decision D3, `ALLOWED_ORIGINS` is committed as the empty string. The Worker drops empty entries from the list, so the list is empty and every upgrade gets `403`; by reading, that also holds for an empty `Origin` header, which no test sends. The check for `RL_PEPPER` (`500`) comes after it. The `namespace_id` values 1001, 1002 and 1003 are placeholders, and the comment of the file says so; a placeholder alone refuses nothing, so check P7-4 of the spec reads both values before go-live. The migration `v1` with `new_sqlite_classes` fits a first deploy, and the shard `v2` starts empty. The entry module exports only classes and handlers, so workerd starts it (fix of G-3). Observability is off, so the owner sees an outage only through the uptime check of phase P7.
Code: `signal/wrangler.jsonc:1-27`, `signal/src/index.ts:9-10`, `signal/src/index.ts:24-29`, `signal/src/index.ts:39-43`, `signal/src/rendezvous.ts:159-179`.
Tests: `signal/test/pure/committed-defaults.test.ts` (criterion 49), `signal/test/pure/bundle-and-config.test.ts`, `signal/test/pure/static.test.ts`, `signal/test/workers/http.test.ts` (entry module, G-3).

**b-L17. A connection that holds no token and sends nothing frees its place at the next upgrade (not discharged; new after the analysis).** Decision D1 added the idle timeout, and no analysis has argued it. What the code does: each frame that passes the dropped check sets the time of the last frame, before the binary and size checks. A connection without a token saves that time in its attachment at each such frame, a refused one included; a connection with tokens saves it with its next attachment save. Before it checks the caps, each upgrade walks over `getWebSockets()` and drops with code 4001 every open connection that is neither dropped nor ended, holds no token and whose last frame is 60,000 ms or more ago. The exact ping never reaches the DO, so it does not move the time. Limits that the spec states: the check runs only at an upgrade; a connection that holds one token of its own choice is never idle, so the timeout does not bound an attacker; and a closed idle connection keeps its place until its client answers the Close frame, so the timeout frees places only of clients that answer. The walk costs one pass over the listed sockets per upgrade.
Code: `signal/src/rendezvous.ts:188-198`, `signal/src/rendezvous.ts:419-427`, `signal/src/rendezvous.ts:749-761`, `signal/src/rendezvous.ts:208`, `signal/src/rendezvous.ts:265`, `signal/src/limits.ts:37-38`.
Tests: `signal/test/workers/closed-and-idle.test.ts` (criterion 48: open at t0 + 59,999 ms and closed with 4001 at t0 + 60,000 ms, also across an eviction; the check runs before the cap check, also when the cap then refuses the upgrade; a frame at t0 + 30,000 ms moves the close to t0 + 90,000 ms; the exact ping does not; one held token keeps the connection open at t0 + 600,000 ms; a connection that never sent a frame counts from its accept; after 4001 the connection is dropped), `signal/test/workers/model.test.ts` (idle model, see [Evidence](#evidence)), `signal/test/workers/mutation-gaps.test.ts` (time of last frame in the attachment).

### Attempts to break it

| Attempt | Result |
|---|---|
| Frames of 1, 4, 16, 32 and 33 MiB + 1 byte; then 8 connections of one address send 16 MiB each at once | All reached the handler in full, were encoded and closed with 1009 within 0 to 7 ms of handler time; another connection kept working. No break locally, where no 128 MB limit applies |
| A `rate_limited` reply on a socket that is already closing | 131 handler calls, 0 exceptions |
| A message handled after the close event of its socket | The slot is never freed: 1 counted connection, 0 platform sockets (synthetic; F-B2, fixed after the analysis; criterion 45) |
| One exception that leaves the handler | Both sockets stayed open and the memory state survived (AS-17) |
| A TURN request in flight across 00:00 UTC | Broke the day count (NF-1, merged into F-A1, fixed) |
| Writes fail and reads work; then 4 `turn` requests | 4 × `turn_unavailable` and 4 provider calls; the credentials were discarded (question 9) |
| 8 connections of one address, an eviction, a ninth upgrade | `429`; after one close the next upgrade got `101`. No break |
| One malicious contact asks for TURN | 5 credentials a minute from 1 address (question 9) |
| Deep nesting within the frame limit | 3 × `bad_request`, the connection stayed usable |
| A neighbour keeps the shared bucket empty | The honest connection was closed with 1008 (question 3) |
| A client that never reads, 2 addresses, 240 s | 102 MB of replies held and later delivered; process memory 84 MB to 114 MB; no failure locally (b-L12) |
| A dry-run bundle with foreign code or an open setting | No break |
| Review of the fixes, raw TCP clients against `wrangler dev`: 8 connections of one address, one dropped with 1003 that never answers, then a ninth upgrade; then 60 s of silence for an eviction, a ninth upgrade again, and a claim and a relay on the dropped socket | `429` right after the drop and `429` after the eviction, where the constructor listed the dropped socket as CLOSING with its mark `d: true`. The claim and the relay changed nothing and got no reply. The idle connections got 4001 at the next upgrade |
| Review of the fixes, mutants: the idle check moved below the cap check; the readyState check moved before the dropped branch in the constructor; `drop()` replaced by a bare `close()` for 1003, 1008 and 1009 | Each survived the workers suite of that moment. Each got a test that kills it ([Evidence](#evidence)) |

### Not claimed

- That one address cannot use up the DO request quota through one dropped socket (b-L6), which depends on the frames part of G2-1 and on check P7-3. That dropped sockets cannot lock new connections out: since the fixes they count under the caps, so 8 of them lock their own pseudonym out, and about 125 addresses fill the total cap, until the platform ends them (b-L3).
- That the idle timeout frees a place held by a client that never answers the Close frame, or by a client that holds a token (b-L17).
- That the object survives large frames or unread replies on the edge (b-L5, b-L12). The fix of F-B1 removed one copy of a large frame, not the frame.
- A defined response when the DO refuses a request (b-L14).
- Any availability against a Cloudflare incident; the spec gives no figure for it.
- The limits that the spec already lists:
  - quota exhaustion by refused upgrades (about 70 a minute for a day), by one reconnecting address (about 12 hours), by row writes (2 addresses, 17 hours) and by row reads (6 addresses, 23 hours);
  - the mailbox cap, and `token_full` by 4 holders;
  - buckets that reset at an eviction, and `RL_CONNECT` counted per location.

## Goal (c): no remote code execution

**Claim examined:** no request makes the code do any of these:

- execute attacker data as code;
- change the text of an SQL statement or the outbound request to the provider;
- pollute a prototype;
- bring a secret (`TURN_KEY_API_TOKEN`, `TURN_KEY_ID`, `RL_PEPPER`) or the provider's error text into a frame, an HTTP response, storage or a log.

**Result:** no probe broke the claim. The bounds C1 to C5 of the spec hold as far as the argument and its probes reach, under the assumptions below. The analysis found three minor findings: N1 (merged into F-A5, fixed), N2 and N3 (both fixed). The review of the fixes found RR-C1 and RR-C2 in the static test of C1 (both fixed). The red test F-B3 showed one platform call in the message handler without a guard (c-L9); it was fixed after the analysis.

**Adversaries:** O, C, I, X. Out of scope as in [Adversaries](#adversaries), and also whoever can change the secrets or variables.

**Assumptions used:** AS-14 to AS-19, AS-22, AS-23, AS-26, AS-30, AS-31, AS-32.

### Lemmas

**c-L1. Neither `signal/src/` nor the bundle contains a code execution sink (discharged).** The source has no `eval`, `Function`, `Reflect`, `WebAssembly`, `setInterval`, `Proxy`, `require` or `globalThis` outside comments. Its one `setTimeout` gets an arrow function. The bundle has none of these either. No value read from parsed JSON is ever called. The static test of criterion 40 now also catches `eval` and `Function` referenced without a direct call (fix of N3) and code between string literals that contain comment markers (fix of RR-C1).
Code: `signal/src/turn.ts:57-62`, `signal/src/protocol.ts:146-210`.
Tests: `signal/test/pure/static.test.ts` (criterion 40, N3, RR-C1), `signal/test/pure/bundle-and-config.test.ts`.

**c-L2. The bundle holds only the six modules of `signal/src/` and imports only `cloudflare:workers`, so no npm package runs in the Worker (discharged).** The source map of the dry-run bundle lists exactly the six source files; the bundle has one import. `signal/package.json` has no `dependencies`, only exact-pinned dev dependencies; every locked package resolves to the npm registry with a `sha512` integrity and is marked dev. `signal/.npmrc` sets `ignore-scripts=true` and `min-release-age=14`. The installed `node_modules` tree now matches the lock file (fix of N2), and the static test also sees `import x = require(...)` and `require()` (fix of RR-C2).
Code: `signal/package.json`, `signal/package-lock.json`, `signal/.npmrc`, `signal/src/rendezvous.ts:3`.
Tests: `signal/test/pure/bundle-and-config.test.ts`, `signal/test/pure/static.test.ts` (RR-C2), `signal/test/pure/installed-tree.test.ts` (N2).

**c-L3. No client value becomes SQL text (discharged, under AS-19).** Every `sql.exec` call takes a literal string without interpolation as its statement; every variable part is a bound parameter. The client-derived parameters are the validated invite ID and the decoded bytes of blobs and verifiers. The one `LIKE` pattern is constant; no client value meets `LIKE` or `GLOB`.
Code: `signal/src/rendezvous.ts:165-176`, `signal/src/rendezvous.ts:451-481`, `signal/src/rendezvous.ts:552-605`, `signal/src/rendezvous.ts:614-645`, `signal/src/rendezvous.ts:682-692`.
Tests: `signal/test/pure/bundle-and-config.test.ts` (SQL is parameterised), `signal/test/workers/cost-bounds.test.ts` (invite IDs of `_` and `-` match only themselves).

**c-L4. Client data enters the logic only as a text frame of at most 32,768 bytes, through `JSON.parse` and the validators, and no prototype is written (discharged; re-read after the fixes of 2026-12-08).** Frames of a dropped or ended connection are never parsed. Binary and oversized frames close the connection before parsing. The parser rejects non-objects and arrays, reads only fixed field names, and builds each accepted message as a new object from validated values. Tokens, connection IDs and pseudonyms are keys of `Map`, `Set` and `WeakMap` only. Other client inputs exist outside the frame: the close code, which the server echoes inside `try`; `Upgrade` and `Origin`, which are only compared; `Sec-WebSocket-*`, `Upgrade` and `Connection`, which the Worker copies into the request to the DO, where only `Upgrade` is read. The spec's C3 names only the text frame (question 20).
Code: `signal/src/rendezvous.ts:734-775`, `signal/src/protocol.ts:146-210`, `signal/src/rendezvous.ts:122-126`, `signal/src/index.ts:35-60`, `signal/src/rendezvous.ts:800-807`.
Tests: `signal/test/pure/protocol.test.ts`, `signal/test/pure/protocol.property.test.ts` (prototype pollution, O5), `signal/test/pure/fuzz-regression.test.ts`, `signal/test/workers/frames.test.ts` (criterion 41), `signal/test/workers/protocol-ws.test.ts` (criteria 7 and 8).

**c-L5. No client value enters the outbound request (discharged).** As a-L13; `turn()` passes the environment, two constants and the fetch function, never the client's message.
Code: `signal/src/turn.ts:50-90`, `signal/src/rendezvous.ts:695-730`, `signal/src/index.ts:60`.
Tests: `signal/test/workers/turn.test.ts`, `signal/test/workers/cost-bounds.test.ts` (a `turn` frame with hostile extra fields), `signal/test/pure/turn.property.test.ts` (O7).

**c-L6. No secret and no provider text reaches a frame, an HTTP response, storage or a log (discharged; one path under AS-16).** The TURN secrets are read only to build the provider request. Every failure of `requestIceServers` returns `null`, and the caller sends the constant code `turn_unavailable`. A successful answer passes `cleanIceServer`, which copies only `urls`, `username` and `credential`. `RL_PEPPER` is only the HMAC key. Every `catch` in `signal/src/` discards its exception. HTTP responses have an empty body and at most the header `Retry-After`. An exception that escapes the Worker's `fetch` depends on AS-16.
Code: `signal/src/turn.ts:27-90`, `signal/src/index.ts:18-22`, `signal/src/index.ts:43-60`, `signal/src/rendezvous.ts:286-310`, `signal/src/rendezvous.ts:188-214`.
Tests: `signal/test/pure/turn.property.test.ts` (O8, O9), `signal/test/workers/turn.test.ts` (criteria 13 and 14), `signal/test/workers/privacy.test.ts`, `signal/test/workers/frames.test.ts` (criterion 38).

**c-L7. No client can set the IP pseudonym other than through its source address (discharged, under AS-14 and AS-15).** The Worker copies only `upgrade`, `connection` and `sec-websocket-*` into a new header set and then sets `X-Ip-Pseudonym` itself. Its input is `normaliseIp(CF-Connecting-IP)`, which returns a dotted quad, a `/64` key or `unknown`.
Code: `signal/src/index.ts:46-60`, `signal/src/ip.ts:59-68`, `signal/src/rendezvous.ts:190`.
Tests: `signal/test/workers/privacy.test.ts`, `signal/test/workers/index-forward.test.ts`, `signal/test/workers/mutation-gaps.test.ts`, `signal/test/pure/ip.property.test.ts`.

**c-L8. A server frame contains attacker-chosen characters only from the base64url alphabet and decimal digits (discharged).** Frames are `JSON.stringify` of objects that the server builds. Their client-derived fields are the validated `id`, tokens, invite IDs, relay blobs (passed through after validation) and mailbox slots (encoded again from stored bytes). Error codes and close reasons are constants. The `turn` reply carries the provider's strings, not the client's.
Code: `signal/src/protocol.ts:224-226`, `signal/src/rendezvous.ts:286-310`, `signal/src/rendezvous.ts:409-415`, `signal/src/rendezvous.ts:545-547`, `signal/src/rendezvous.ts:610-629`.
Tests: `signal/test/workers/frames.test.ts` (criterion 38), `signal/test/pure/protocol.property.test.ts` (`encodeServerMessage`).

**c-L9. No exception leaves `webSocketMessage` for any text frame (discharged under AS-17; re-read after the fixes of 2026-12-08).** As b-L4: since the fix of F-B3, the whole handler runs inside a `try` (criterion 47). The attachment of 200 tokens serialises; locally 600 tokens still fit and 700 do not, and the code caps at 200. The time of the last frame adds one number to the attachment.
Code: `signal/src/rendezvous.ts:734-775`, `signal/src/rendezvous.ts:294-319`, `signal/src/rendezvous.ts:259-269`, `signal/src/rendezvous.ts:341-354`.
Tests: as b-L4, and `signal/test/workers/close-race.test.ts`.

**c-L10. No binary or numeric step overflows or confuses types (discharged).** Base64url decoding shifts at most 24 bits and writes into an array of the computed length; input is at most 21,846 characters. `id` must be an integer from 0 to 2,147,483,647. Every validator checks `typeof` first, so an array or object never reaches a map key or `pack()`. Bucket levels stay at most capacity × 1,000; the mailbox counter is clamped at 0.
Code: `signal/src/protocol.ts:56-103`, `signal/src/protocol.ts:135-140`, `signal/src/protocol.ts:160-164`, `signal/src/rendezvous.ts:539-547`, `signal/src/limits.ts:46-79`.
Tests: `signal/test/pure/protocol.test.ts`, `signal/test/pure/protocol.property.test.ts`, `signal/test/pure/limits.property.test.ts`.

**c-L11. The configuration adds no code path and no data sink (discharged, under AS-26).** `signal/wrangler.jsonc` has a compatibility date and no compatibility flags, one DO binding, three rate limiters and two variables, no build, service, tail, Logpush, `unsafe` or source-map key, and observability, `workers_dev` and `preview_urls` off. The change of decision D3 touched only the value of `ALLOWED_ORIGINS` and the comment.
Code: `signal/wrangler.jsonc:1-27`.
Tests: `signal/test/pure/bundle-and-config.test.ts` (O14), `signal/test/pure/static.test.ts`.

**c-L12. A frame of a dropped connection takes no action, also after a wake-up (discharged after the fix of F-A5, under AS-23; re-read after the fixes of 2026-12-08).** Before the fix, the guard read only the in-memory table, which a wake-up empties; a probe with a simulated wake-up let the dropped socket claim its old connection ID and close the live holder with 4000 (finding N1). Now the guard reads the mark `d: true` through `conn()`. Since the fixes of 2026-12-08, the guard also stops frames of an ended connection, and it comes before the parser. The close code 4001 of the idle timeout goes through the same `drop()`.
Code: `signal/src/rendezvous.ts:746`, `signal/src/rendezvous.ts:218-231`, `signal/src/rendezvous.ts:341-354`.
Tests: `signal/test/workers/abuse.test.ts` (F-A5), `signal/test/workers/cost-bounds.test.ts` (dropped connection after an eviction), `signal/test/workers/closed-and-idle.test.ts` (criterion 43).

### Attempts to break it

| Attempt | Result |
|---|---|
| A sink or foreign module in the bundle | No break: no sink, six source files, one import, one URL |
| The lock file pulls code from another host or without integrity | No break for the lock file; the installed tree held `ws` 8.21.0 instead of 8.23.0 (N2, fixed) |
| 25 hostile frames: `__proto__` and `constructor` keys, arrays for strings, huge and fractional `id`, deep nesting | No break: each reply matched the spec's tables, `Object.prototype` unchanged, the connection stayed open |
| SQL injection or wildcard matching through an invite ID | No break: quotes give `bad_request`; IDs of `_` and `-` match only themselves |
| A forged `X-Ip-Pseudonym`, and a `turn` frame with extra fields `url`, `ttl`, `keyId`, `headers`, `redirect` | No break: the pseudonym equals the HMAC of the real address; the provider got the constant request |
| Secrets in provider errors, a redirect to another host, hostile provider answers | No break: `turn_unavailable` each time, no redirect followed, only the three ICE fields reached the client |
| A `saveAttachment` on a closed socket during a refusal | Did not throw locally; the red test F-B3 made it throw. Since the fix, the handler returns without an exception (criterion 47) |
| A dropped connection acts after a wake-up | Broke it in a simulated wake-up (N1, merged into F-A5, fixed) |
| Paths like `/v2/./ws` or `/v2/ws%2F` | `404` with an empty body, except dot segments, which URL parsing turns into `/v2/ws` (question 20) |
| The static test of C1 sees aliased or reflected sinks | Missed 8 of 8 forms before the fix (N3, fixed); the code contained none |

### Not claimed

- Anything about workerd, the Cloudflare platform, wrangler, esbuild or the other build packages. `npm audit` ran once during the service update of 2026-12-08 (0 vulnerabilities); the analysis did not run it, because it sends the package list to an outside service (question 20).
- Anything about a hostile TURN provider: its strings reach the client unfiltered, up to 65,536 characters, and `res.text()` reads the whole body before the length check (`signal/src/turn.ts:73-74`).
- Anything about the configuration of phase P7 beyond AS-26.
- Memory and cost effects of large frames; goals (a) and (b) cover them.

## Goal (d): only allowed information is passed on

**Claim examined:** each recipient receives exactly what the spec's table (d), ADR 0006 ("Who learns what") and ADR 0007 (data inventory, rows D2 to D7) allow. No client IP address and no request metadata is stored, logged or sent to another client.

**Result:** the claim holds for frames, HTTP responses, storage rows, attachments, rate-limit keys, outbound requests and logs (d-L1 to d-L11). It fails, or stays open, in four places. First, an observer on the network path who works with a token holder can read secrets from frame sizes under WebSocket compression (d-L13, D-1). Second, deleted and expired mailbox data stay in storage, and on the edge they can be restored for 30 days (d-L14, D-2); since decision D4, ADR 0007 says so. Third, the spec mandates five signals that reveal counts or an address match that the same spec says a connection never receives (d-L12). Fourth, the pseudonym of a dropped connection that never answers the close stays in its attachment (d-L15, G2-1); since its revision of 2026-12-08, ADR 0007, row D3, says so. The fixes of 2026-12-08 limited the delete to `capA` (d-L7) and added the time of the last frame to the attachment (d-L9).

**Adversaries:** O, N, C, M (together with C), X, P. Out of scope: a compromised client device, the client code, Cloudflare's own logs (ADR 0007, row D13), the WAF rule and route of phase P7.

**Assumptions used:** AS-8, AS-14, AS-15, AS-20, AS-21, AS-23, AS-24, AS-26, AS-27, AS-32.

### Lemmas

**d-L1. A response before the upgrade echoes no request data (discharged).** Every such response has an empty body and at most the header `Retry-After: 60`, and no CORS or cache header. The Origin check is an exact comparison with the configured list. A probe with markers in query, headers and `Origin` got `426`, `403`, `404` with `Content-Length: 0` and no echo.
Code: `signal/src/index.ts:31`, `signal/src/index.ts:36-51`, `signal/src/rendezvous.ts:189-206`.
Tests: `signal/test/workers/http.test.ts` (criterion 25), `signal/test/workers/cost-bounds.test.ts` (O13), `signal/test/workers/privacy.test.ts`.

**d-L2. The client IP is read once, only to compute the pseudonym (discharged, under AS-14 and AS-15).** No other request header, no query and no `request.cf` field reaches the DO, storage, an attachment, a frame or a rate-limit key. The DO reads two headers. Rate-limit keys are the pseudonym. The `sec-websocket-*` headers pass to the DO unchanged, and the DO reads none of them.
Code: `signal/src/index.ts:46-60`, `signal/src/rendezvous.ts:189-190`, `signal/src/rendezvous.ts:208-210`.
Tests: `signal/test/workers/privacy.test.ts` (criterion 20), `signal/test/workers/index-forward.test.ts`, `signal/test/workers/mutation-gaps.test.ts`.

**d-L3. Every client value in state or in a server frame passed a validator, and unknown client fields are never forwarded (discharged).** As c-L4. A relay with extra fields `from`, `ip`, `connId` and `tokens` reached the peer as exactly `{t, token, blob}`.
Code: `signal/src/protocol.ts:146-210`, `signal/src/rendezvous.ts:742-766`, `signal/src/rendezvous.ts:413`.
Tests: `signal/test/pure/protocol.property.test.ts`, `signal/test/workers/frames.test.ts` (criterion 38).

**d-L4. The send sites are closed, and no frame carries a pseudonym, a connection ID, a verifier, a capability or a count (discharged).** `hello` goes to the new socket; `ok`, `error`, `pong`, `mailbox` and `turn` go to the socket that asked; `presence` and `relay` go to sockets taken from the holders of the token. The type of server messages has no field for a pseudonym, connection ID, verifier or count. `retryAfter` appears only with `rate_limited`.
Code: `signal/src/rendezvous.ts:212`, `signal/src/rendezvous.ts:286-310`, `signal/src/rendezvous.ts:374`, `signal/src/rendezvous.ts:396-397`, `signal/src/rendezvous.ts:413`, `signal/src/rendezvous.ts:625`, `signal/src/rendezvous.ts:729`, `signal/src/rendezvous.ts:778`, `signal/src/protocol.ts:214-222`.
Tests: `signal/test/workers/frames.test.ts` (criterion 38), `signal/test/workers/claim.test.ts` (the connection ID appears in no frame).

**d-L5. A socket holds token T only after its claim and its `subscribe` of T, and until it unsubscribes, closes or is dropped; so presence and relays on T go only to holders of T (discharged).** Only `subscribe`, after the claim check, and the constructor, for open sockets that are not dropped, add holders. Only `release`, called by unsubscribe and by `releaseAll`, removes them; `releaseAll` runs at a drop and at the close or error event. Since the fix of F-A3, `dispatch` has no await before `subscribe`, so no drop can run between the claim check and the subscribe. The idle check drops only connections that hold no token, so it removes no holder.
Code: `signal/src/rendezvous.ts:142-155`, `signal/src/rendezvous.ts:322-354`, `signal/src/rendezvous.ts:359-415`, `signal/src/rendezvous.ts:419-427`, `signal/src/rendezvous.ts:777-780`.
Tests: `signal/test/workers/protocol-ws.test.ts` (criterion 4), `signal/test/workers/claim.test.ts` (criterion 36), `signal/test/workers/model.test.ts`, `signal/test/workers/delivery.test.ts`.

**d-L6. A dropped connection receives no frame and causes none at another connection (discharged after the fix of F-A5, under AS-23).** As c-L12. Raw TCP clients that never answered the close caused no frame at a peer in local workerd, before and after an eviction.
Code: `signal/src/rendezvous.ts:142-155`, `signal/src/rendezvous.ts:341-354`, `signal/src/rendezvous.ts:746`.
Tests: `signal/test/workers/abuse.test.ts` (G-1, G3-1, F-A5), `signal/test/workers/cost-bounds.test.ts`, `signal/test/workers/closed-and-idle.test.ts` (criterion 43: no frame at another connection, for every close code).

**d-L7. Mailbox data go only where ADR 0006 allows (discharged; re-read after the fixes of 2026-12-08).** The slots go only to a connection that names the invite ID. No reply holds a verifier or capability. The writes after the answer need a matching capability. Since decision D2, the delete compares the presented capability with the stored `vA` only, so a holder of a leaked invite link that answered first with a verifier of its own cannot delete the mailbox. A new mailbox under a reused invite ID inherits nothing. `get` selects only the expiry and the five slots. The write checks the capability before the slot state. A missing `vB` never matches. A capability lives only in the request and in `verifierOf`. The verifier comparison is a plain string comparison; the spec accepts its timing.
Code: `signal/src/rendezvous.ts:445-449`, `signal/src/rendezvous.ts:549-608`, `signal/src/rendezvous.ts:610-652`.
Tests: `signal/test/workers/mailbox.test.ts` (criteria 9, 34, 35; "in a second mailbox, after the answer, a delete with capB gives bad_capability and changes nothing; a delete with capA then succeeds"; "a holder of a leaked invite link that answered first with a verifier of its own cannot delete with the capability of that verifier; only capA deletes"), `signal/test/workers/coverage-gaps.test.ts`.

**d-L8. The TURN provider receives only the key ID, the API token and `{"ttl":600}`, and a credential reaches only the requesting socket (discharged, under AS-24).** As c-L5 and c-L6. A credential that arrived after its requester was replaced reached no connection.
Code: `signal/src/turn.ts:27-90`, `signal/src/rendezvous.ts:695-730`.
Tests: `signal/test/workers/turn.test.ts` (criterion 13), `signal/test/pure/turn.property.test.ts`, `signal/test/workers/cost-bounds.test.ts`.

**d-L9. Storage holds only mailbox rows and numeric counters; attachments hold only pseudonym, tokens, connection ID, dropped mark, abuse counter and the time of the last frame (discharged; re-read after the fixes of 2026-12-08).** No SQL parameter is a token, IP, pseudonym, connection ID or capability. There is no key-value `put`. The time of the last frame (`f`, milliseconds) is new since decision D1; the spec's section "Connections" lists it. ADR 0007, rows D3 and D4, does not name it (question 24).
Code: `signal/src/rendezvous.ts:74-85`, `signal/src/rendezvous.ts:159-179`, `signal/src/rendezvous.ts:259-269`, `signal/src/rendezvous.ts:549-608`, `signal/src/rendezvous.ts:679-693`.
Tests: `signal/test/workers/privacy.test.ts` (criterion 20), `signal/test/workers/mailbox.test.ts` (storage holds only rows and counters), `signal/test/workers/mutation-gaps.test.ts`.

**d-L10. The bundle writes no log and calls no host other than the TURN API (discharged, under AS-27).** As a-L13 and a-L14; the bundle reads no `request.cf`.
Code: `signal/wrangler.jsonc:10-13`, `signal/src/rendezvous.ts:713`, `signal/src/index.ts:60`.
Tests: `signal/test/pure/static.test.ts`, `signal/test/pure/bundle-and-config.test.ts`.

**d-L11. Guessing a live token, connection ID or invite ID within the attacker budget succeeds with negligible probability (discharged by calculation).** At most 200 token guesses per second per address. 10⁶ addresses for one year give 6.3 × 10¹⁵ < 2⁵³ guesses against at most 2 × 10⁵ < 2¹⁸ live tokens in a space of 2¹²⁸: success below 2⁻⁵⁷. Connection IDs allow fewer guesses in the same space; invite IDs have 2²⁵⁶ values. The attacker budget of 10⁶ addresses for one year is chosen for this calculation; the rate limiters count per location (AS-13), so the real rate is higher by an unknown factor.
Code: `signal/src/limits.ts:22-27`, `signal/src/protocol.ts:9`, `signal/src/protocol.ts:95-103`, `signal/src/rendezvous.ts:381-382`, `signal/src/rendezvous.ts:432-433`.
Tests: none; a calculation.

**d-L12. No error code, cap or limit tells a connection something about another connection (not discharged; the spec mandates each signal).** Probes ran these five signals:

- `token_full` lets a holder count the other holders exactly.
- `turn` answers `no_peer` while `relay` answers `ok` exactly when every other holder has the requester's IP pseudonym, also for a player with "Hide my IP address" on.
- The cap of 8 and the shared bucket let users behind one address count and time each other.
- `mailbox_full` and `turn_unavailable` show service-wide totals.
- The verifier comparison is not constant-time; the spec accepts that.

The spec defines each of these and also says that a connection never receives another connection's pseudonym or number (question 12).
Code: `signal/src/rendezvous.ts:194`, `signal/src/rendezvous.ts:382`, `signal/src/rendezvous.ts:571`, `signal/src/rendezvous.ts:697-700`, `signal/src/rendezvous.ts:712`, `signal/src/rendezvous.ts:764-765`.
Tests: `signal/test/workers/abuse.test.ts` (peer rule), `signal/test/workers/protocol-ws.test.ts` (criterion 5); they pin the behaviour that the spec mandates.

**d-L13. The wire size of a server frame to a connection V depends only on that frame (not discharged; finding D-1, open).** The runtime negotiates permessage-deflate with context takeover (AS-20), and nothing in the code turns it off. All server frames to V share one compression window: presence frames with V's tokens, mailbox replies with invite IDs, `turn` replies with credentials, and relays whose blob another holder chooses. A probe broke it. A token holder sent relays to V whose blob shared the first k characters with a token that V holds with someone else. At k = 0 the relay frame to V had 27 to 29 bytes on the wire; at k = 22 it had 5 bytes. An observer on V's path (class M in [Adversaries](#adversaries)) sees these sizes. A full extraction was not shown; one single-shot test ranked the true next character 6th of 64.
Code: `signal/src/index.ts:55-60`, `signal/src/rendezvous.ts:286-292`, `signal/src/rendezvous.ts:413`, `signal/wrangler.jsonc:9`.
Tests: none; the Vitest pool has no wire, and the probe used a raw client against `wrangler dev`.

**d-L14. After a delete, and at most 1 hour after expiry, the invite ID, blobs and verifiers of a mailbox no longer exist in storage (not discharged; finding D-2, documented by decision D4).** The code deletes the row logically; nothing overwrites the bytes. Locally the invite ID, the first blob bytes and the verifier were still in the SQLite write-ahead log right after the delete, 20 s later in the main database file, and still there after 5 more offers. On the edge the platform keeps a recovery log of 30 days (AS-21), so whoever controls the account (P) can get the data back for up to 30 days. When the analysis ran, ADR 0007, row D6, promised at most 49 hours. Since decision D4, row D6 keeps the 49 hours for the database and adds a "restore window": point-in-time recovery can restore the database for 30 days after the deletion, it is on by default, and the ADR found no setting that turns it off (sources there: Cloudflare's SQLite storage API page and blog post of 2024-09-26, read 2026-12-08). The lemma itself stays not discharged: the code did not change, and nothing in the Worker can shorten that window.
Code: `signal/src/rendezvous.ts:463-472`, `signal/src/rendezvous.ts:572-575`, `signal/src/rendezvous.ts:643-647`, `signal/src/rendezvous.ts:658-671`.
Tests: none; a byte search of the storage files was a probe, and the recovery log is not available locally.

**d-L15. The pseudonym, tokens and connection ID of a connection disappear when the server drops it or the platform reports its close (not discharged; the frames part of G2-1 stays).** `drop()` releases tokens and claim at once and rewrites the attachment without tokens and connection ID; since the fixes of 2026-12-08 the connection keeps its count until the platform ends it. The pseudonym stays in that attachment until the platform removes the socket. For a client that never answers the close, that is as long as the TCP connection lives; a probe saw it open 75 s after the close. When the analysis ran, ADR 0007, rows D3 and D4, said "until the connection closes" (question 13). Since the revision of ADR 0007 of 2026-12-08, row D3 names the attachment and says that a connection that the server closed can take longer to end, which check P7-3 measures.
Code: `signal/src/rendezvous.ts:242-248`, `signal/src/rendezvous.ts:259-269`, `signal/src/rendezvous.ts:341-354`.
Tests: none.

### Attempts to break it

| Attempt | Result |
|---|---|
| A dropped raw client that never answers the close sends claim, subscribe and relay, before and after an eviction | No frame reached the peer; the peer's relay afterwards got `no_peer`. The TCP connection stayed open (G2-1). The review of the fixes repeated the claim and the relay after an eviction: no change, no reply |
| Compression: relay blobs that repeat the start of another token of the victim | Broke d-L13: frame size fell with the length of the match (D-1, open) |
| Turning compression off by not forwarding `Sec-WebSocket-Extensions` | Compression was still negotiated |
| A byte search of the storage files after a delete | Broke d-L14: invite ID, blob bytes and verifier still present (D-2, documented by D4) |
| `turn` as a test for "my peer shares my address" | `no_peer` for a peer in the same `/64`, a credential otherwise (question 12) |
| `token_full` as a count of other holders | The attacker learned the exact number (question 12) |
| Forged `X-Ip-Pseudonym`, `X-Forwarded-For` | One pseudonym, no forged value in any attachment |
| Extra fields in a relay; a non-holder or former holder | The peer got exactly `{t, token, blob}`; the others got only `pong` |
| A new mailbox under the invite ID of an expired one | No slot or verifier inherited; the old capabilities got `bad_capability` |
| A TURN credential that arrives after its requester was replaced | It reached no connection |
| HTTP responses with markers and Origin edge cases | Empty bodies, no echo, no CORS or cache header |

### Not claimed

- That frame sizes hide content under compression (D-1), unless the owner reads ADR 0006's non-goal "Hiding message sizes and timing" as covering it.
- That deleted mailbox data are gone from the platform (D-2). ADR 0007, row D6, now names the restore window of 30 days.
- That the five signals of d-L12 reveal nothing.
- Anything about Cloudflare's own logs and network data (ADR 0007, rows D11 to D13), and whether `observability.enabled = false` alone turns off invocation logs (AS-27; spec, check P7-1).
- Anything about the deployed value of `ALLOWED_ORIGINS`. Since decision D3 a deploy of the committed file refuses every upgrade (b-L16); the deployed value is check P7-4 of the spec.

## Goal (e): reliably and on time

**Claim examined:** the semantics and times of the spec's table (e) hold:

- a relay reaches every other holder once, unchanged, in order and without a storage call;
- presence changes go out in the handler that causes them;
- a stored slot stays readable until delete or expiry;
- a TURN request gets credentials or `turn_unavailable` within 5 s of provider time;
- the claim of a newer connection closes the older one.

**Result:** for an honest connection that paces its frames, relay, presence, mailbox slots and expiry, sizes, refusal replies, hibernation and work after a close meet the table. The fixes of F-A1, F-A3 and F-A5 closed three lemmas that a run had broken: the TURN day count, the storage call on relay, and the replacement after a wake-up. Three gaps stay open. A `turn` request can be refused below the budget while another is in flight (E-4). Mailbox requests of one connection can overtake each other when the rate limiter is slow; since decision D7 the spec makes one request at a time a rule for the client (rule C1), and the server still does not order them (e-L8). A slow receiver has no bound (e-L16). The latency figures of the table can only be measured on the edge.

**Adversaries:** O, C, I, H, F.

**Assumptions used:** AS-7 to AS-12, AS-22, AS-23, AS-28, AS-29, AS-32, AS-34.

### Lemmas

**e-L1. A relay reaches exactly the other holders at handling time, once and unchanged, never the sender, and `ok` follows the sends (discharged).** `relay()` checks that the sender holds the token, copies the holder set without the sender, answers `no_peer` if it is empty, sends the parsed blob once per holder, then `ok`. A send to a closing receiver fails silently, which the spec allows.
Code: `signal/src/rendezvous.ts:409-415`, `signal/src/rendezvous.ts:286-292`.
Tests: `signal/test/workers/protocol-ws.test.ts` (criterion 6), `signal/test/workers/frames.test.ts` (criterion 39), `signal/test/workers/delivery.test.ts`.

**e-L2. Relays of one sender reach one receiver in the order the DO received them (discharged, under AS-10; re-read after the fixes of 2026-12-08).** Since the fix of F-A3, nothing is awaited between the arrival of a relay frame and its sends, so one relay cannot overtake another. Since the fixes of 2026-12-08, `webSocketMessage` awaits `handleMessage`. The call runs `handleMessage` at once up to its first own `await`, and a relay reaches its sends before that point, so the order holds as before.
Code: `signal/src/rendezvous.ts:734-740`, `signal/src/rendezvous.ts:757-770`, `signal/src/rendezvous.ts:777-788`.
Tests: `signal/test/workers/frames.test.ts` (50 relays in order), `signal/test/workers/delivery.test.ts` (18 relays in one burst; two senders interleaved).

**e-L3. A relay makes no storage call (discharged after the fix of F-A3).** As a-L8, including its gap: the constructor's reads when a frame wakes the object.
Code and tests: as a-L8.

**e-L4. Presence `on` and `off` go out exactly at the state changes and inside the causing handler (discharged; re-read after the fixes of 2026-12-08).** `subscribe` refuses before any change, then sends `on` to each former lone holder. `release` sends `off` to the holder that stays alone. Close, error, drop and replacement all reach `release` through `releaseAll`. One suspicion was not reproduced. `release` sends `off` to a lone holder even when the leaving socket was not in the set. After a wake-up that skipped a closing socket, a holder could then get `off` for a token that was never `on` for it (question 21).
Code: `signal/src/rendezvous.ts:359-398`, `signal/src/rendezvous.ts:322-354`, `signal/src/rendezvous.ts:142-155`.
Tests: `signal/test/workers/protocol-ws.test.ts` (criteria 4 and 24, G2-3), `signal/test/workers/claim.test.ts`, `signal/test/workers/coverage-gaps.test.ts`, `signal/test/workers/model.test.ts`.

**e-L5. A half-open peer gives no `off` until the platform reports the close, except through a claim of the same connection ID (discharged; a limit the spec states).** The server sends no keep-alive.
Code: `signal/src/rendezvous.ts:429-440`, `signal/src/rendezvous.ts:800-811`.
Tests: `signal/test/workers/claim.test.ts`.

**e-L6. A claim replacement closes the older connection and never the newer one (discharged after the fix of F-A5, under AS-23).** Before the fix, a dropped socket that the constructor did not list could claim its old ID after a wake-up and close the newer holder with 4000; a client of phase P4 does not reconnect after 4000. Now the dropped mark stops that frame (c-L12). Since the fixes of 2026-12-08 the replaced connection keeps its place under the caps until its close event, and the newer one takes its own place (criterion 44). The comment at `signal/src/rendezvous.ts:434` still says that the older connection "frees its place under the caps before the reply", which is no longer true (question 22).
Code: `signal/src/rendezvous.ts:429-440`, `signal/src/rendezvous.ts:746`.
Tests: `signal/test/workers/abuse.test.ts` (F-A5), `signal/test/workers/protocol-ws.test.ts` (G-2), `signal/test/workers/claim.test.ts` (criterion 36), `signal/test/workers/closed-and-idle.test.ts` ("a connection that a newer claim replaced (4000) keeps its place until its close event").

**e-L7. Mailbox slots are write-once, checked in the spec's order, and an accepted write is returned unchanged until delete or expiry (discharged, under AS-9 for the order of `ok` and durability).** Every await of a write comes before the transaction; inside it one read and at most one write run, or a refusal without a write. A throw rolls back.
Code: `signal/src/rendezvous.ts:517-535`, `signal/src/rendezvous.ts:549-608`, `signal/src/rendezvous.ts:610-652`, `signal/src/protocol.ts:185-197`.
Tests: `signal/test/workers/mailbox.test.ts` (criteria 9, 34, 35), `signal/test/workers/close-race.test.ts` (G2-4), `signal/test/workers/model.test.ts`.

**e-L8. Mailbox requests of one connection take effect in the order received (not discharged).** `mailbox.write` and `mailbox.delete` await `RL_MAILBOX` and a hash before storage; `mailbox.get` does not. If the limiter's await lets other events run (AS-8), a `get` or a later write received after an offer runs first. With a limiter of 30 ms latency, a probe got `mailbox_gone` for a `get` and for an `answer` sent after the offer; ADR 0006 treats `mailbox_gone` as final. With the local limiter the order held. Decision D7 answered question 10 (d): the server keeps this behaviour, and the spec's rule C1 makes the client of phase P4 send a mailbox request only after the reply to the previous one. Table (e) of the spec now promises the order only for a client that follows C1 (AS-34).
Code: `signal/src/rendezvous.ts:518-520`, `signal/src/rendezvous.ts:610-616`, `signal/src/rendezvous.ts:632-634`.
Tests: none on the server side; criterion 50 checks rule C1 in phase P4.

**e-L9. A mailbox is live for exactly 48 hours from its offer, and its row is deleted at most 1 hour after expiry (discharged, with two limits).** Every reader compares with one expiry set at the offer. An alarm exists whenever a row exists, and its time is at most the earliest expiry plus 30 minutes (a-L11). First limit: how late an alarm may run is not documented (AS-11). Second limit: if the alarm and its 6 retries all fail, only an upgrade or a mailbox request arms it again. A run with only frames on open connections kept an expired row stored at expiry + 1 h, + 3 h and + 24 h (question 11).
Code: `signal/src/rendezvous.ts:562-578`, `signal/src/rendezvous.ts:463-515`, `signal/src/rendezvous.ts:658-671`, `signal/src/limits.ts:10-17`.
Tests: `signal/test/workers/mailbox.test.ts` (criterion 10, G-4, G2-5, G3-3), `signal/test/workers/mutation-gaps.test.ts` (delete at the expiry boundary), `signal/test/workers/cost-bounds.test.ts` (alarm).

**e-L10. The count of a UTC day holds every credential issued on that day (discharged after the fix of F-A1).** As a-L12.
Code and tests: as a-L12.

**e-L11. A qualifying `turn` request below the budget gets credentials unless the provider fails (not discharged; finding E-4, open).** The 5 s bound holds. The budget check `used + turnInFlight >= 200` counts requests that may still fail, and since the fix of F-A1 also a request of the previous day that is still in flight. With 199 counted and one request in flight that then failed, a second qualifying request got `turn_unavailable`, and the day ended at 199. This conservative reservation prevents an overshoot under concurrency; the owner decides whether it is intended. A requester that closes during the provider call is still counted, and no `turn` frame is delivered (question 9).
Code: `signal/src/rendezvous.ts:712-721`, `signal/src/turn.ts:55-89`.
Tests: `signal/test/workers/cost-bounds.test.ts` (characterised: a request in flight that fails), `signal/test/pure/turn.test.ts` (timeout).

**e-L12. Token rotation at 00:00 UTC needs no server action outside TURN (discharged).** Tokens, connection IDs and invite IDs are opaque strings; only the TURN counter reads the date.
Code: `signal/src/rendezvous.ts:679-693`.
Tests: `signal/test/workers/delivery.test.ts` (rotation with 200 tokens).

**e-L13. A frame of 32,768 UTF-8 bytes is handled, one of 32,769 bytes closes with 1009; a blob of 16,384 bytes passes and one of 16,385 bytes gets `too_large` (discharged; re-read after the fixes of 2026-12-08).** `frameByteLength` counts UTF-8 bytes, and the check is "greater than 32,768". Since the fix of F-B1, a string of more than 32,768 code units closes with 1009 before the count; such a string always has more than 32,768 bytes, so the boundary did not move. `blobError` returns `too_large` above 16,384 decoded bytes.
Code: `signal/src/rendezvous.ts:753`, `signal/src/protocol.ts:105-110`, `signal/src/protocol.ts:135-140`.
Tests: `signal/test/workers/protocol-ws.test.ts` (criteria 6 and 7), `signal/test/workers/cost-bounds.test.ts` (ON and OFF points), `signal/test/workers/review-findings.test.ts` (criterion 46: 32,768 ASCII characters handled, 16,385 two-byte characters closed), `signal/test/pure/protocol.test.ts`.

**e-L14. No limit drops a frame silently, and an honest client inside the pacing bound is never refused by a bucket (discharged).** Every refused frame gets `rate_limited` with the `retryAfter` of the bucket that refused. A client that sends at most 20 frames at once and then at most 2 per second per pseudonym always finds a token. The analysis proposed that pacing bound, because the spec then gave none. Since decision D7, the spec's rule C2 sets a stricter one for the client: at most 10 + t billed frames in any t seconds per connection, *(proposal)* for the numbers. An unpaced client is closed: 192 relays in one burst gave 18 `ok`, 101 `rate_limited` and a close with 1008. A player with 96 contacts online needs about 76 s at 2 frames per second for 192 probe and pong relays, longer than the 30 s probe window of ADR 0006 (question 3); under rule C2, at 1 frame a second, it needs longer still, and the spec leaves that to phase P4 to measure.
Code: `signal/src/rendezvous.ts:757-766`, `signal/src/rendezvous.ts:294-306`, `signal/src/limits.ts:46-79`.
Tests: `signal/test/pure/limits.property.test.ts` (honest pacing), `signal/test/workers/protocol-ws.test.ts` (criteria 18 and 19), `signal/test/workers/abuse.test.ts`, `signal/test/workers/coverage-gaps.test.ts`.

**e-L15. After a wake-up, relay, presence, claim replacement and mailbox reads work without a new subscribe (discharged).** As b-L11.
Code and tests: as b-L11.

**e-L16. A slow or silent receiver cannot delay or lose the relays of other pairs, or exhaust the object (not discharged).** As b-L12. Local workerd has no way to hold a receiver back in the Vitest pool and no view of the send backlog.
Code: `signal/src/rendezvous.ts:286-292`, `signal/src/rendezvous.ts:413`.
Tests: none (question 7).

**e-L17. Frames sent right before a client's Close frame take effect (discharged; fix of G2-4; re-read after the fixes of 2026-12-08).** A socket in state CLOSING is still served: the handler checks the marks `dropped` and `ended`, not the readyState. A write, delete or `turn` that was waiting for its limiter when its connection was dropped still completes; only its reply is lost (question 10).
Code: `signal/src/rendezvous.ts:734-775`.
Tests: `signal/test/workers/close-race.test.ts`.

### Attempts to break it

| Attempt | Result |
|---|---|
| The first relay and subscribe after an eviction | Broke e-L3 before the fix: 1 storage call, 1 row read (E-2, merged into F-A3, fixed) |
| 18 relays in one burst while the first triggers the re-arm check | Arrived in order and unchanged |
| A write and a `get` back to back with a slow limiter | The `get` overtook the write (question 10) |
| A TURN request across 00:00 UTC | Broke e-L10 before the fix (E-1, merged into F-A1, fixed) |
| A replaced connection claims again after a simulated wake-up | Broke e-L6 before the fix (E-3, merged into F-A5, fixed) |
| The requester closes during the provider call | Credential counted, no frame delivered (question 9) |
| Frames of exactly 32,768 and 32,769 bytes | Normal reply, then close 1009 |
| 192 unpaced relays | 18 `ok`, 101 `rate_limited`, close 1008, the peer got `off` |
| 199 counted, one request in flight that fails, a second request | Both refused, the day ends at 199 (E-4, open) |
| A slow receiver | Not run; the Vitest client cannot stop reading |

### Not claimed

- The latency figures of the table (95 % of relays within 1 s, all within 5 s). Local workerd gave 100 relays within these times; only the edge can confirm them (`signal/test/workers/delivery.test.ts`).
- An order of mailbox requests on one connection whose client breaks rule C1 (e-L8).
- A bound for frames buffered toward a receiver that does not read (e-L16).
- Anything that a client of phase P4 must do: the spec's rules C1 to C4 (AS-34), which criterion 50 checks in phase P4.

## Findings that were fixed

Each finding below got a test whose expected value comes from the spec, an ADR or the goal, and the step that fixed it reported that the test failed before the fix. Severities are those of the review. Merged IDs name the same bug found under several goals.

| ID | Goal | What was wrong | Test that failed first |
|---|---|---|---|
| G-1 | a, b, d, e | Frames of a connection that the server had dropped were still handled: they took actions, relayed, changed presence and kept pseudonym state (critical) | `signal/test/workers/abuse.test.ts`, block "a frame that arrives after the server dropped the connection takes no action" |
| G-2 | a, b, d, e | After a wake-up the constructor counted dropped sockets again, which then held tokens and claims and locked out new connections (critical) | `signal/test/workers/protocol-ws.test.ts`, block "G-2" |
| G-3 | all | The entry module exported a string, so workerd could not start the Worker at all (critical) | `signal/test/workers/http.test.ts`, block "the entry module can be loaded by workerd" |
| G-4 | b, d, e | The clean-up alarm let storage exceptions escape and was not armed again, so expired mailboxes stayed far beyond 1 hour (important) | `signal/test/workers/mailbox.test.ts`, block "clean-up alarm survives storage failures (G-4)" |
| G-5 | a, b, e | A storage failure between a row statement and the counter update split the counter from the rows for good (important) | `signal/test/workers/mailbox.test.ts`, block "(G-5)" |
| G-6 | b | Unguarded storage calls in the constructor stopped the wake-up while storage failed, so relay and presence stopped too (important) | `signal/test/workers/protocol-ws.test.ts`, block "G-6" |
| G-7 | a | A full mailbox stored about 109 KB of text instead of 82 KB of bytes, a third above the storage bound (minor) | `signal/test/workers/mailbox.test.ts`, block "(G-7)" |
| G-8 | c, d | A ping with an `id` outside the format got `bad_request` instead of `pong` (minor) | `signal/test/pure/protocol.test.ts`, "ping with an id outside the id format is still a valid ping" |
| G2-2 | a, b | The abuse counter did not survive an eviction, so the close with 1008 never came (important) | `signal/test/workers/protocol-ws.test.ts`, "the count of rate_limited replies survives eviction" |
| G2-3 | d, e | A close that woke the object sent no `off` (critical) | `signal/test/workers/protocol-ws.test.ts`, block "G2-3" |
| G2-4 | e, d | Frames that arrived just before the client's Close frame were discarded: relay, write and delete were lost (important) | `signal/test/workers/close-race.test.ts` |
| G2-5 | b, d, e | When the retry `setAlarm` failed too, no alarm was left and expired mailboxes stayed without bound (important) | `signal/test/workers/mailbox.test.ts`, "when the retry setAlarm fails too ..." |
| G2-6 | c, d | A rate-limited ping reflected its unvalidated `id`, of any JSON type and up to about 30 KB (important) | `signal/test/workers/abuse.test.ts`, "a rate-limited ping carries no id of any type in its error frame" |
| G2-7 | a, c, d | The TURN call followed HTTP redirects to another host and passed that host's answer on (minor) | `signal/test/workers/turn.test.ts`, "a redirect answer counts as a provider failure ..." |
| G2-8 | none (criterion 21) | The repository's own static test failed on a link in `signal/README.md` (minor) | `signal/test/pure/static.test.ts`, criterion 21 host check |
| G3-1 | a, b, d, e | A `rate_limited` reply that completed after a drop rewrote the attachment without the dropped mark, so after a wake-up the dropped socket acted again (important) | `signal/test/workers/abuse.test.ts`, block "a rate_limited reply that completes after the drop ..." |
| G3-2 | d | After a wake-up a frame of an uncounted socket created a pseudonym entry that was never removed (minor) | `signal/test/workers/abuse.test.ts`, "after a wake-up, a frame and a close at once leave no pseudonym entry ..." |
| G3-3 | b, d, e | After an alarm that failed in all 6 platform retries, only a mailbox request armed it again (minor) | `signal/test/workers/mailbox.test.ts`, "after the alarm and its 6 retries failed, a connection without any mailbox request re-arms ..." |
| G3-4 | a | Every `turn` request that ended without a credential wrote 2 rows, also while the kill switch was on (minor) | `signal/test/workers/turn.test.ts`, block "goal a: a turn request without a credential costs no SQLite row" |
| F-A1 (also NF-1, E-1) | a, b, e | A `turn` request answered after 00:00 UTC deleted the new day's counter, so a day could exceed 200 credentials (important) | `signal/test/workers/abuse.test.ts`, "a turn answered by the provider after 00:00 UTC does not delete the new day's counter" |
| F-A3 (also E-2) | a, e | Subscribe, unsubscribe, relay and `turn` read storage on the first frame after a wake-up and every 5 minutes (minor) | `signal/test/workers/frames.test.ts`, "the first relay after a wake-up makes no storage call ..." |
| F-A5 (also N1, E-3) | b, d, e | After a wake-up the dropped guard read only memory, so a dropped socket could claim its old ID and close the live holder with 4000 (minor) | `signal/test/workers/abuse.test.ts`, block "a dropped connection claims nothing after a wake-up" |
| N2 | c | The installed `ws` was 8.21.0 while the lock file pins 8.23.0 (minor) | `signal/test/pure/installed-tree.test.ts`; `signal/test/pure/bundle-and-config.test.ts` (`npm ls --all`) |
| N3 | c | The static test of C1 missed `eval` and `Function` referenced without a direct call (minor) | `signal/test/pure/static.test.ts`, "the scanner finds eval and Function when they are referenced without a direct call" |
| RR-C1 | c | The static test of C1 passed a source that calls `eval`, because the comment stripper also removed code between string literals (minor) | `signal/test/pure/static.test.ts`, "the scanner still sees eval when string literals contain comment markers" |
| RR-C2 | c | The static test of C2 did not see `import x = require(...)` or `require()` (minor) | `signal/test/pure/static.test.ts`, "the scanner finds an npm package that enters through require" |

The first part of G2-1 was fixed during the security check: an upgrade at the platform maximum of 32,768 sockets gets `429` instead of an exception (`signal/test/workers/abuse.test.ts`, "with 32,768 sockets accepted on the object, the next upgrade gets 429 with Retry-After 60").

After the security check, the owner's decisions of 2026-12-08 led to these fixes. The step that made them reported a run with the new tests before the change of `signal/src/`: 29 tests failed, among them the three red tests and the tests of criteria 44, 45 and 48, of the delete rule and of the committed defaults.

| ID | Goal | What was wrong | Test that failed first |
|---|---|---|---|
| G2-1, socket part | a, b | A drop freed the place under the caps at once, so sockets whose clients never answered the Close frame piled up outside the caps, up to the platform maximum (critical). Now a dropped connection counts until the platform ends it, also after a wake-up, and its frames are ignored without parsing (D1) | `signal/test/workers/closed-and-idle.test.ts`, criteria 43 and 44 |
| F-B1 (F-A4) | a, b | An oversized frame was encoded in full before the 1009 close. Now the string length is checked first (D1) | `signal/test/workers/review-findings.test.ts`, "closes with 1009 and TextEncoder.encode is not called on a string longer than 32,768 characters" (criterion 46) |
| F-B2 | b | A message handled after the close event counted the connection again. Now `forget()` marks the connection ended, and the handler ignores it | `signal/test/workers/review-findings.test.ts`, "webSocketClose, then webSocketMessage of the same socket ..."; `signal/test/workers/closed-and-idle.test.ts`, criterion 45 |
| F-B3 | b, c | A `saveAttachment` that threw inside `error()` left `webSocketMessage`. Now `error()` uses `trySaveAttachment`, and the handler has an outer `try` (D1) | `signal/test/workers/review-findings.test.ts`, "a refused frame whose attachment cannot be saved does not reject webSocketMessage" (criterion 47) |

Two more changes followed owner decisions, not findings: the delete of a mailbox accepts only `capA` (D2; question 10 (a); `signal/test/workers/mailbox.test.ts`), and `ALLOWED_ORIGINS` is committed empty (D3; question 18; `signal/test/pure/committed-defaults.test.ts`, criterion 49). The idle timeout with close code 4001 is new behaviour of D1 (criterion 48).

A review of these fixes reported four findings, all about the tests, not the code; two of them describe the same gap. Each of the three gaps let a mutant of the code survive the whole workers suite of that moment, and each got a test that kills it:

| Gap | Mutant | New test |
|---|---|---|
| No test showed that the idle check runs before the cap check | the idle check moved below the cap check | `signal/test/workers/closed-and-idle.test.ts`, "an upgrade that a cap refuses runs the idle check first ..." (ON point t0 + 60,000 ms, OFF point t0 + 59,999 ms) |
| No test gave the constructor a dropped socket in the state CLOSING, which workerd shows after a wake-up | the readyState check moved before the dropped branch | `signal/test/workers/closed-and-idle.test.ts`, "a socket that the platform lists as CLOSING at a wake-up still counts when it is marked dropped ..." |
| Criterion 43 called `drop()` directly, so the real paths of 1003, 1008 and 1009 could skip the dropped mark | `drop()` replaced by a bare `close()` for 1003, for 1009 and for 1008 (three mutants) | `signal/test/workers/closed-and-idle.test.ts`, block "criterion 43 (D1), real refusal paths: 1003, 1009 and 1008 mark the connection dropped" |

## Findings that are still open

The IDs S-1 and S-2 are new in this revision: the step that made the fixes of 2026-12-08 reported them as deviations from the spec.

| ID | Goal | Severity | What | Owner action |
|---|---|---|---|---|
| G2-1, frames part | a, b, d | critical when found; accepted by D1 | A dropped connection whose client never answers the Close keeps delivering billed frames, without a limit of this code, until the platform ends the socket. Raw TCP clients against `wrangler dev` showed 400,001 frames after the drop and a survival across hibernation. The code ignores such frames without parsing them but cannot stop their delivery or billing. The socket part is fixed ([Findings that were fixed](#findings-that-were-fixed)) | Decision D1 accepts the cost as one that only the platform bounds. Phase P7 measures it (spec, check P7-3) |
| D-1 | d | important | WebSocket compression with a shared window lets a token holder plus a network observer read other secrets of the victim from frame sizes (d-L13) | Decide whether ADR 0006's non-goal covers it, or turn compression off or pad frames (question 5) |
| D-2 | d | important; documented by D4 | Deleted and expired mailbox data stay in the storage files, and on the edge they can be restored for 30 days (d-L14). ADR 0007, row D6, and its consent and privacy texts now say so (decision D4) | None for the text. The owner revisits D6 if Cloudflare offers a way to turn point-in-time recovery off or states an erasure bound (ADR 0007, "Consequences") |
| S-1 | b | question | After a wake-up the constructor counts a socket that the platform lists as CLOSING only if it carries the dropped mark. The spec's bullet "Caps" says that the DO counts every socket that `getWebSockets()` returns. The step that made the fixes kept the narrower rule, because the spec's own term "Ended connection" and the existing test "CLOSING sockets take no slot under the caps: 1000 of them leave an honest upgrade a place" (`signal/test/workers/protocol-ws.test.ts`) pin it. Such a socket counts at its next frame | Confirm the narrower rule, or change the spec (question 25) |
| S-2 | b | minor | The mark `ended` lives in memory only. After a wake-up between the close event and a late message event, the message could count the connection again (b-L2). Criterion 45 requires only the case within one instance, which the tests cover | Accept, given AS-10, or keep the mark in the attachment (question 25) |
| F-A2 | a | minor | Buckets refill at every eviction, so an address gets about twice the table's rate (a-L5) | Change the table or keep the bucket level in the attachment (question 2) |
| F-A6 | a | question | `setAlarm` is billed as a row written, but the cost bound counts SQL cursor rows only | Say which count the bound of 5 rows means (question 10) |
| E-4 | e | minor | `turn` is refused below the budget while another request is in flight, also when that one fails or belongs to the previous day (e-L11) | Accept the reservation or change it (question 9) |
| F1 | none | observation | `normaliseIp` reads `010.1.1.1` as `10.1.1.1`; the WHATWG URL parser reads leading zeros as octal. Cloudflare does not send such addresses (fuzzing, `signal/fuzz/README.md`) | Change the spec text or reject leading zeros (question 22) |
| W-1 | a, b | observation | Since the fix of F-A3, `fetch()` awaits the re-arm check between the cap check and the count (a-L3). The awaits are storage calls, so the caps hold under AS-8. No test sends concurrent upgrades. Noticed while checking this document's line references; not run. The fixes of 2026-12-08 left this await in place; the new idle check runs before the cap check and awaits nothing | Keep in mind: a later change must not put a non-storage await there; a fix would count before the await |

Three more gaps are not findings, because no source names a bound:

- the response when the stub call of the Worker throws (b-L14, question 8);
- the memory of replies that nobody reads (b-L12, question 7);
- the `ratelimit` call, which has no time bound (question 10).

## Questions for the owner

The review steps asked many questions, several of them more than once. They are merged here. Each question says what the owner has to decide. The spec cites them by number, so the numbers stay. On 2026-12-08 the owner decided seven items (D1 to D7); a question or part that they answer starts with **Decided** and says how. The rest stays open.

1. **Dropped sockets and the caps (G2-1).** **Decided (D1):** a dropped socket keeps its place under both caps until the platform ends it, the service ignores its frames without parsing or counting them, and a connection without a token is closed after 60 s of silence. The spec's "frees its slot at once" became "stops taking frames at once; its place is freed when the platform ends it". The billed frames stay a cost that only the platform bounds. Phase P7 measures the edge behaviour (spec, check P7-3). The original question: the spec said "A closed, dropped or replaced connection frees its slot at once" ("Connections", bullet 1). Its quota arithmetic and tables (a) and (b) assumed that a drop ends the connection. For a client that never answers the Close, both could not hold. The options were:
   - (a) a dropped socket keeps its place under its pseudonym's cap, or under a small separate cap of pending closes, until the platform reports the close;
   - (b) accept the risk and correct the arithmetic and the tables, with the WAF rule of P7 and Workers Paid as the only layers.
2. **Buckets across evictions (F-A2).** The table (a) gives 8,648 DO requests a day for an address that keeps its connections; the Limits sentence says the buckets reset on eviction. Should the table change, or should the bucket level move into the attachment? How long is the idle time before eviction on the edge (locally 30 to 40 s)?
3. **Abuse close and honest users.** **Decided in part (D7):** pacing is a rule for the P4 client (spec, rule C2: at most 10 + t billed frames in any t seconds, a wait of `retryAfter` after `rate_limited`). Still open: the count of `rate_limited` replies never decays and also counts refusals by the bucket shared per pseudonym and by `RL_MAILBOX` and `RL_TURN`. One user behind a carrier NAT can get every other connection there closed with 1008. Should only the connection's own refusals count, or should the count decay (proposal: 100 within 10 minutes)? What does the client do after 1008?
4. **Oversized frames (F-B1).** **Decided in part (D1):** the length of the string is checked before any encoding (fixed; criterion 46). Still open: local workerd delivered text frames up to 33 MiB to the handler before the check, so the platform's string remains. Is refusing compression wanted as a further bound? Does the estimate of 128 MB in "Connections" still hold?
5. **Compression side channel (D-1).** Is D-1 covered by the non-goal "Hiding message sizes and timing" of ADR 0006, or does it break "Who learns what", row Contact ("Does not learn: The player's other contacts")? If it breaks it: turn compression off on the edge, pad frames, or forward only `Sec-WebSocket-Key` and `Sec-WebSocket-Version`?
6. **Deleted data and the recovery log (D-2).** **Decided (D4):** ADR 0007, row D6, and the consent texts in English and German name the restore window of 30 days; the ADR found no setting that turns point-in-time recovery off. The storage design stays.
7. **Slow receivers.** Which bound holds for frames buffered toward a receiver that does not read (relays up to about 21,900 bytes, mailbox replies of about 110,000 bytes)? Should P7 measure whether `send()` buffers inside the 128 MB, and should the server close such a receiver above a fixed size?
8. **Stub failure.** Should the Worker catch an exception of the DO stub call (overload, deploy, used-up quota) and answer, for example, `503` with `Retry-After`? The spec's HTTP table has no row for it.
9. **TURN budget details.** (a) One malicious contact drains the daily budget from one address in 40 minutes, because its honest peer counts as the peer of another pseudonym; accept, or give each pseudonym a share? (b) While writes fail and reads work, every request calls the provider and discards the credential; refuse before the call when the count cannot be written? (c) E-4: keep the conservative reservation, or reserve per day and tell a refused client to retry? (d) Should a credential stay counted when its requester closed or was replaced during the provider call? (e) After the kill switch, failed provider calls are not counted, so they never stop; stop calling after several failures in a row? (f) Should the call use `redirect: "error"` instead of `"manual"`? (g) ADR 0007, row D7, says the TURN count is kept "until 00:00 UTC"; the code keeps the old day's row until the first `turn` of a later day. Which text changes?
10. **Mailbox details.** (a) **Decided (D2) for the delete:** only `capA` deletes; the code follows (d-L7). For the SAS confirmation, ADR 0006 ("What a holder of the link can do") now says that a holder who answered first chose `vB` itself and can write `sasOkB`, and that the SAS comparison stops it. The original question: ADR 0006 and the spec's rationale said that a holder of a leaked invite link cannot delete the mailbox or write an SAS confirmation, while the tables of both documents accepted both with the capability whose verifier came with the answer. (b) Does the stored-data bound of 164 MB mean blob bytes or database size (locally 165,228,544 bytes for 2,000 full mailboxes)? Should the documents name the 1 GB per object of the Free plan? (c) Does the cost bound of 5 rows written count billed rows, including `setAlarm`, or SQL cursor rows (F-A6)? Does the spec's exemption for deleting expired mailboxes cover the delete inside an offer over an expired mailbox of the same invite ID (6 rows read)? (d) **Decided (D7) for the order:** the P4 client waits for each reply (spec, rule C1; e-L8). Still open: should a write or delete still take effect when its connection was dropped while it waited for the limiter? (e) Should every awaited `ratelimit` call get a time bound, for example 2 s, after which the request gets `rate_limited`? (f) Does a `server_error` reply count as a "refused request" in "A refused request changes no slot, no verifier and no expiry"?
11. **Storage on the frame path and the clean-up bound.** Criterion 39 forbids a storage call on claim, subscribe, unsubscribe, relay and ping. Since the fix of F-A3, only upgrades and mailbox requests arm a lost alarm again, and an expired row stayed stored for 24 hours while only frames flowed. Which gives way: the 1-hour deletion bound (then say so in the spec and ADR 0007, row D6), or criterion 39 (then allow one row read per 5 minutes)? Does criterion 39 also cover the constructor's 4 SQL calls and 1 row read when a frame wakes the object?
12. **Signals the spec defines but does not name (d-L12).** `turn` answers `no_peer` when every other holder shares the requester's IP pseudonym, also with "Hide my IP address" on. `token_full` counts holders. The per-pseudonym cap and bucket show neighbours' activity. Are these accepted, and should ADR 0007 name them?
13. **Pseudonym after a drop (d-L15).** Should `drop()` write an empty pseudonym into the attachment? Since its revision of 2026-12-08, ADR 0007, row D3, names the WebSocket attachment as a place of the pseudonym and says that a closed connection can take longer to end. Since decision D1, `drop()` cannot simply empty it: the pseudonym tells the constructor, after a wake-up, under which pseudonym the dropped socket counts.
14. **Wider attacker units.** One home line with a `/56` holds 256 `/64` prefixes: enough to hold all 1,000 places of the total cap, fill the 2,000-mailbox cap in about a minute, or use the TURN budget in about a minute. **Decided in part (D1):** an idle timeout came, but it closes only connections without a token, and a closed one still counts until its client answers (b-L17). Still open: is the rest accepted with the WAF rule of P7 as the next layer, or should caps key on a wider prefix? Should the WAF rule key on a wider IPv6 prefix than `/64`? Should P7 measure the memory per connection on the edge?
15. **Duration quota.** A billed frame before each idle period ends keeps the object awake all day: about 11,059 GB-s of the free 13,000 GB-s. Tables (a) and (b) have no row for it, and a second active DO in the account would exceed the quota. Should the spec and P7 state this?
16. **The exact ping.** Is the ping that the auto-response answers billed as an incoming message? The pricing page says only that it incurs no duration charge. If it is billed, a flood of exact pings drains the quota without any limit of this code. **Decided as a check:** phase P7 measures it on the edge (spec, check P7-2).
17. **Quota failure semantics.** When a free rows quota runs out in the middle of a request, does the edge keep the statements that ran before? Does `CREATE ... IF NOT EXISTS` count as a write? Does the error surface as a synchronous throw of `sql.exec`? Does `setAlarm` fail when a storage quota is used up? G-5 and G-6 matter without fault injection only if so.
18. **Deployment defaults and logs.** **Decided (D3):** `ALLOWED_ORIGINS` is committed empty and the namespace IDs are named placeholders, so a deploy without the values of P7 refuses every upgrade (b-L16); phase P7 reads both deployed values (spec, check P7-4), and confirms on the edge that `observability.enabled = false` turns off every log (spec, check P7-1). Still open: does P7 replace the file or override keys?
19. **The dropped mark and lost attachments.** One Cloudflare page read during the review says "If either side closes the connection, attachments are lost". The fix of F-A5 relies on the mark `d: true` in the attachment of a dropped socket, and since decision D1 so does the count of dropped sockets after a wake-up. **Decided as a check:** phase P7 checks the edge behaviour (spec, check P7-3, step 4). In local workerd the mark survived an eviction.
20. **Goal (c) hardening, for the owner to accept or dismiss together.** Should the spec's C3 name the close code and the forwarded `Sec-WebSocket-*`, `Upgrade` and `Connection` headers as client inputs? Should `/v2/./ws` and `/v2/x/../ws`, which URL parsing turns into `/v2/ws`, get `101` or `404`? Should criterion 40 scan the bundle or the TypeScript syntax tree, and cover `setTimeout` with a string variable, a computed `constructor` and `WebAssembly.Module`? Should bound (c) say "no compatibility flags, in particular no `nodejs_compat`", with a static check? Should the provider answer be bounded while it is read, and `urls` be restricted to `stun:`, `turn:` and `turns:`? Should a rule forbid uploading source maps, given that the repository becomes public? Should `limits.cpu_ms` be set before a move to Workers Paid? Should `signal/` join the `.npmrc` table of `docs/supply-chain.md`? May a later step run `npm audit`, which sends the dependency list to the npm registry? Should a check on the edge confirm that the subrequest from the Worker to the DO carries no client header and that Cloudflare's error pages echo no client IP?
21. **Smaller behaviours.** `release()` sends `off` to the last holder even when the leaving socket was not in the rebuilt set (e-L4): intended? `webSocketError` calls `forget()` but neither drops nor closes the socket: should it? `{"t":5,"id":7}` gets `bad_request` without `id`, because a frame without a string `t` is refused before `id` is read: is that a request whose `id` must be echoed? A ratelimit binding that answers `{}` without `success` is refused by the code; the spec names only "throws or is missing". Should `turn()` and `mailboxWrite()` stop when their connection was dropped or replaced during their awaits?
22. **Code hygiene that needs a source change.** The 8 sites of defensive code in [Evidence](#evidence) have no marker convention in this repository: approve a marker format and the change that adds it? The check `older !== ws` in `claim()` is unreachable, and `Array.isArray(raw)` in the parser is redundant: keep or delete? F1: change the spec's "An IPv4 address stays as it is", or reject leading zeros in `normaliseIp`? The comment at `signal/src/rendezvous.ts:434` says that a replaced connection "frees its place under the caps before the reply"; since decision D1 it keeps its place until its close event: correct the comment?
23. **Documentation drift.** **Decided in part (D5):** 200 TURN credentials a day is the figure everywhere; ADR 0005, ADR 0006 and ADR 0007 now name 200, and ADR 0005 keeps the earlier 1,000 only as history. Still open on 2026-12-08, because the fixes came after these texts: the spec's section "Code that must still follow" and `signal/README.md` still describe the code before the fixes (the three red tests, `red-findings.test.ts`, a drop that frees the place at once, the old origin), and ADR 0007, "Consequences", bullet "Phase P3", still says that the delete with `capA` only is open in the Worker. ADR 0005, "Requirements for P7", condition 5, still names the path `/v1/ws` for the uptime check. Who updates these texts?
24. **The time of the last frame (d-L9).** Since decision D1 the attachment of each connection holds the time of its last frame. The spec lists it ("Connections"); ADR 0007, rows D3 and D4, does not. Does the data inventory need it?
25. **Two narrower rules of the fixes (S-1, S-2).** After a wake-up, a socket listed as CLOSING without the dropped mark does not count until its next frame, while the spec's bullet "Caps" says that the DO counts every listed socket. And the mark `ended` is not kept in the attachment. Confirm both, or change the spec or the code?

## Evidence

All figures were measured on 2026-12-08 in local workerd, on macOS, with Node 24.21.0, workerd 1.20261119.1, wrangler 4.166.0, Vitest 5.0.5 and `@cloudflare/vitest-plugin` 1.9.0. Nothing was measured on the edge.

### Tests

The writer of this revision ran the suite on the code after the fixes, in `signal/` with `npx vitest run`, on 2026-12-08, and the `pure` project once more on its own (`npx vitest run --project pure`); the `workers` row is the difference:

| Project | Files | Tests | Passed | Failed |
|---|---|---|---|---|
| `pure` (Node) | 14 | 343 | 343 | 0 |
| `workers` (workerd) | 17 | 289 | 289 | 0 |
| Total | 31 | 632 | 632 | 0 |

The run took 77 s and ended with exit code 0. Its output contains lines "uncaught exception ... Error: boom"; they come from `signal/test/workers/review-findings.test.ts`, which throws them on purpose inside `webSocketClose`, and the tests pass. `npm run typecheck` exited with 0. The coverage runs below ran the suite twice more, with the same 632 passed tests.

History: before the fixes, the suite had 597 tests in 29 files: 594 passed, and the three red tests failed on purpose. The step that made the fixes reported 627 tests in 31 files, all passed; the step that closed the review's gaps added 5 tests, which gives 632. The former test file `red-findings.test.ts` is now `signal/test/workers/review-findings.test.ts`.

The suite includes property tests with fast-check 4.11.0 (fixed seed 20261208) and a stateful model test (`signal/test/workers/model.test.ts`): 250 command sequences over presence, relay, claim, mailbox, TURN, hibernation and storage faults, checked against a model written from the spec after every step. In the `workers` pool the seed variable `FC_SEED` is probably not visible, so the seed can be overridden only in the `pure` project. Since the fixes, the model also knows the idle timeout. Because its simulated clock drifts about 1 s per read, it skips an upgrade while a client without a token has been silent for 30 s to 90 s; that reduces the commands it runs a little. The model asserts that it closed at least one idle connection, and that assertion passed. The exact boundary of 60 s is tested only in `signal/test/workers/closed-and-idle.test.ts`.

### Coverage

Istanbul branch coverage of `signal/src/`, measured by the writer of this revision on 2026-12-08 on the code after the fixes, with all 632 tests:

| Measure | Covered | Share |
|---|---|---|
| Branches | 470 of 479 | 98.12 % |
| Statements | 697 of 701 | 99.42 % |
| Functions | 97 of 97 | 100 % |
| Lines | 557 of 558 | 99.82 % |

`index.ts`, `ip.ts` and `limits.ts` have every branch covered; `protocol.ts` 98.3 %, `rendezvous.ts` 97.67 %, `turn.ts` 97.36 %. Before the fixes the branches were 456 of 465. Condition coverage (MC/DC) was not measured for `signal/src/` as a whole, because the Supercov tool does not start inside workerd. Supercov measured the pure modules alone, before the fixes; its totals include files outside `signal/src/` and cannot be compared with the Istanbul figures above.

The 9 uncovered branches are the same 9 as before the fixes, at moved lines; every new branch of the fixes is covered. Each is defensive code that no caller can reach. The proofs come from the coverage step before the fixes; the writer of this revision checked that the lines still hold the same code:

| Place | Branch not taken | Why no caller reaches it |
|---|---|---|
| `signal/src/protocol.ts:71` | right side of `bytes[i] ?? 0` | the loop bound keeps `i` below `bytes.length`; the operator exists for the type checker |
| `signal/src/protocol.ts:88` | the first `if (o < len)` false | every group of a canonical string yields at least one byte, which `b64urlByteLength` checked before |
| `signal/src/turn.ts:88` | `timer !== undefined` false | the `Promise` executor runs at once and sets `timer` (ECMAScript) |
| `signal/src/rendezvous.ts:189` | the `426` of the DO | the only caller, `signal/src/index.ts:37`, already answered `426` |
| `signal/src/rendezvous.ts:190` | `?? ""` for a missing pseudonym | `signal/src/index.ts:59` always sets the header |
| `signal/src/rendezvous.ts:227` (2 branches) | `a?.tokens ?? []` and `a?.p ?? ""` | `fetch()` writes the attachment before any later event (a belief about the platform; no spec text names the result for a missing attachment) |
| `signal/src/rendezvous.ts:447` | `throw` in `verifierOf` | the parser validated the capability at the single entry point |
| `signal/src/rendezvous.ts:541` | `throw` in `pack` | the parser validated the value at the single entry point |

The one uncovered line, `signal/src/rendezvous.ts:225`, is the `catch` of `deserializeAttachment` and belongs to the same belief as line 227.

### Mutation check

Manual mutation, one change per run, in scratch copies outside the repository:

- **Service update:** about 45 mutants over limits and rules; all killed except 2 equivalent ones.
- **Test step 1:** about 120 mutants; the survivors are equivalent at the production rates, or are killed by an existing boundary test.
- **Fuzzing step:** 12 mutants; 11 killed, 1 equivalent (the redundant `Array.isArray(raw)`).
- **Coverage step:** 12 mutants for the new tests; all killed after one equivalent mutant was replaced.
- **Mutation step:** 353 mutants over all decisions of `signal/src/`, each with a verdict. 306 were killed at once, 47 survived. The step then wrote 22 new tests in `signal/test/pure/mutation-gaps.test.ts`, `signal/test/workers/mutation-gaps.test.ts` and `signal/test/workers/index-forward.test.ts`. The 47 survivors ended as follows:
  - 26 killed by the new tests;
  - 4 killed by existing tests elsewhere;
  - 3 killed only by a passing test in the file of the red tests (then `red-findings.test.ts`, now `signal/test/workers/review-findings.test.ts`), which the gating run of that time deselected;
  - 11 equivalent to the original code;
  - 1 unreachable (`older !== ws` in `claim()`);
  - 1 open owner question (a limiter answer without `success`);
  - 1 accepted: `?? 1` for a missing day row, which costs at most one credential under 200 concurrent requests and never allows more than 200.

The mutation step shortened its procedure: it ran the whole suite once on a clean copy instead of before and after every mutant. A false kill from a broken scratch copy is therefore unlikely but not excluded for each mutant.

After the security check, the fixes of 2026-12-08 were checked in two more rounds. The writer of this revision did not run these mutants; the figures are those of the steps' reports.

- **Fixes of D1 to D3:** 13 mutants, in a scratch copy, each run against `closed-and-idle.test.ts`, `review-findings.test.ts` and `mailbox.test.ts`, with a guard against a run that executes no tests. 12 were killed: the idle comparison `>=` changed to `>`; the idle check ignoring held tokens; `drop()` freeing the place; the check for an ended connection missing; the length check before encoding missing; the constructor skipping dropped sockets; the dropped check in the handler missing; the time of the last frame not updated; the idle check never called; the delete accepting `vB`; the time of the last frame not saved for a connection without a token; the outer `try` of the handler missing. 1 survived as an equivalent mutant: `saveAttachment` instead of `trySaveAttachment` inside `error()`, because the outer `try` already catches the exception.
- **Review of the fixes:** two reviewers ran 5 distinct mutants (one of them twice) against the workers tests of that moment, and all survived; they are the three gaps in [Findings that were fixed](#findings-that-were-fixed). Both reviewers also wrote a probe for the first gap that kills its mutant. The step that closed the gaps ran each mutant against `closed-and-idle.test.ts`; each gave exactly 1 failure in 29 tests. It ran them in place, not in a scratch worktree: it backed up `signal/src/rendezvous.ts`, applied each mutant, ran the tests and restored the file, and a final comparison with the backup showed the file unchanged. That departs from the repository's rule of a scratch worktree.

### Fuzzing

Jazzer.js 4.0.0 fuzzed the pure modules in Node with six targets: `parseRaw`, `parseStructured`, `b64`, `ip`, `bucket` and `turn` (`signal/fuzz/README.md`). The oracles check more than crashes: the spec's verdict and error code, the exact key set, round trips, caps, an unchanged `Object.prototype`, at most 250 ms per input, agreement with Node's `Buffer` and `URL`, the bucket bound, and the constant provider request.

- **Budget:** 90 s per target with random seeds 1 and 2, plus earlier runs of 10, 60 and 120 s. The step reported about 0.8 to 5.4 million executions per run. One sentence of its report gives 0.8 to 2.8 million instead, and the per-run logs are not stored.
- **Plateau:** the last new edge came at execution 29,543, 139,082, 203, 89, 3 and 70,670 with seed 1 (targets in the order above), and at 16,909, 59,588, 14, 79, 3 and 531,309 with seed 2. Both seeds reached the same number of edges except for `turn` (43 against 42, an edge of the harness).
- **Corpus coverage** on the esbuild bundle, without the 4 to 5 helper branches that esbuild adds per file: `ip.ts` 45 of 45 branches, `limits.ts` 15 of 15, `turn.ts` 46 of 46, `protocol.ts` 125 of 126 (the missing one is the defensive `bytes[i] ?? 0`).
- **Result:** no crash, hang, out-of-memory or oracle failure in `signal/src/` after the last fix of the harness. One observation, F1.
- **Not fuzzed:** `rendezvous.ts` and `index.ts`, which need workerd; the generated-frame test of criterion 41 covers them in part.

The committed corpus (162 files) runs on every test run through `signal/test/pure/fuzz-regression.test.ts`; it passed in the run of this revision.

The fixes of 2026-12-08 changed no fuzzed code: `protocol.ts`, `ip.ts` and `turn.ts` are unchanged, and `limits.ts` only gained the constant `IDLE_TIMEOUT_MS`. The changes lie in `rendezvous.ts`, which was never fuzzed. Nobody ran the fuzzer again or checked the harness in `signal/fuzz/` against the new attachment field and the new drop rules.

## What this argument is and is not

This argument is a structured way to find bugs. It split each goal into lemmas, tied each lemma to code lines, and then attacked each lemma with probes. Together with the review rounds before it, the security check found 26 bugs that it fixed, located 4 more that were fixed after the owner's decisions, and located the ones that are still open. It is not a proof: no tool checked any step, and the argument is no step of a formal verification. "Discharged" means only that a careful reading found no gap and that the probes did not contradict it.

The assumptions stay assumptions. Almost every platform fact was read through a tool that summarises the page, not in the original wording, and nothing was measured on the edge. Local workerd differs from the edge in at least six points. It has no 128 MB limit, no 32 MiB message limit, no daily quotas, no overload limits of an object and no edge proxy in front of the object. In its Vitest isolate, `new Function` works. A lemma that rests on an assumption fails when the assumption fails.

Tests show the absence of the bugs they look for, not of all bugs. A covered branch ran; that does not mean a test checked its result. Killed mutants show that the tests notice small changes of the kinds tried. Fuzzing covered only the pure modules.

The analysts and the writer of this document belong to one model family, and models tend to accept their own reasoning. Some defects survive every such review. The fixes of F-A1, F-A3 and F-A5, and the fixes of 2026-12-08, came after the analysis; their lemmas rest on the regression tests, on one review of the change and on one re-reading, not on a second analysis. The idle timeout (b-L17) was never analysed at all.

## Next analysis run

A new analysis run argues the lemmas again on the code after the fixes. Only that run can move a lemma from "not discharged" to "discharged". It needs the owner's approval. It checks first, in this order:

1. **The counting of dropped sockets (a-L3, b-L2, b-L3).** That a dropped connection counts from the drop until its close or error event, inside one instance and after a wake-up, and that nothing counts it twice or frees it early. Include the order of the dropped branch and the readyState check in the constructor, the sockets listed as CLOSING without the mark (S-1), the mark `ended` lost at a wake-up (S-2), and the await between the cap check and the count (W-1).
2. **The idle timeout (b-L17).** That the time of the last frame is right after a wake-up for every path: a connection that never sent a frame, one that held tokens and then unsubscribed, one whose last frame was refused, one whose attachment save failed. That the check runs before the caps on every upgrade, closes nothing that holds a token, and cannot be turned against an honest client that follows rule C4. That the walk over `getWebSockets()` per upgrade stays cheap when the platform lists many dropped sockets.
3. **The frames of a dropped connection (a-L6, b-L6, c-L12, d-L6).** That the guard at `signal/src/rendezvous.ts:746` is reached before any parse, token, count, reply or attachment write, for each of the close codes 1003, 1008, 1009, 4000 and 4001, also after a wake-up (AS-23). Then the cost that remains, with the result of check P7-3 if it exists.
4. **The frame size (a-L7, b-L5, e-L13).** That the length check before the encoding decides every case exactly as the byte count does, lone surrogates included, and what memory a frame of 32 MiB still takes.
5. **No exception leaves a handler (b-L4, c-L9).** With the outer `try`, whether any state can be left half changed when an exception is caught there, for example between the release of the tokens and the save of the attachment in `drop()`.
6. **The new data in the attachment (d-L9).** Whether the time of the last frame, saved at every frame of a connection without a token, adds a cost on the edge (a-L8) or a privacy concern (question 24).
7. **The mailbox delete with `capA` only (d-L7)** and **the committed defaults (b-L16)**, both short.

The run also re-checks every line reference of this document, as [Keeping this argument current](#keeping-this-argument-current) asks.

Origin: the brief of this revision, 2026-12-08: no lemma moves from "not discharged" to "discharged" without a new analysis run, and the owner had not approved one. The order of the list is the writer's proposal.
Rationale: a fix and its tests show that the bug that was found is gone, not that the argument of the lemma now holds. The review of the fixes found three gaps in their tests, which supports keeping that distinction.
Limits: the list covers the fixes of 2026-12-08 only. A later change of `signal/src/` adds its own items.

## Keeping this argument current

- When Cloudflare changes a limit, a price or a behaviour that an assumption of [Assumptions](#assumptions) names, re-check every lemma in that assumption's column "Used by", and put the new date and source into the row.
- When a change touches `signal/src/` or `signal/wrangler.jsonc`, re-check the code references of every lemma whose lines moved or changed, and run the suite. A lemma whose argument no longer matches the code gets the status "not discharged" until someone argues it again.
- Before phase P7 goes live, measure on the edge what this argument could only assume. The spec's section "Checks for phase P7" turns four of these points into checks P7-1 to P7-4:
  - whether a socket that never answers the Close still delivers and bills frames, how long the edge keeps it, and whether its dropped mark survives (G2-1, AS-23; check P7-3);
  - whether the exact ping is billed (question 16; check P7-2);
  - the deployed values of `ALLOWED_ORIGINS` and the `namespace_id` keys (check P7-4);
  - the idle time before eviction (AS-12);
  - whether compression is negotiated (D-1), and the recovery log (D-2);
  - the memory of large frames and of unread replies;
  - the rows that Cloudflare bills per mailbox request (AS-28), and relay latency;
  - whether `observability.enabled = false` turns off every log (AS-27; check P7-1).

Origin: the review plan of 2026-12-07, section "Risks": "Platform limits and prices can change. The security argument gives the date and source of each one it relies on." The line references follow the task of 2026-12-08 to check every code reference against the repository.
Rationale: a lemma that cites a line that moved, or a limit that Cloudflare changed, looks valid and is not. The column "Used by" turns a changed limit into a short list of lemmas to re-check.
Limits: these rules cover this document and the code in `signal/` only, not the web client of phase P4 or the crypto module. They do not replace a new analysis after a large change of `signal/src/`.

## References

Cloudflare pages that the review read on 2026-12-08 (through a summarising tool, except where [Assumptions](#assumptions) says Context7):

- Durable Objects pricing: <https://developers.cloudflare.com/durable-objects/platform/pricing/>
- Durable Objects limits: <https://developers.cloudflare.com/durable-objects/platform/limits/>
- Durable Objects state API: <https://developers.cloudflare.com/durable-objects/api/state/>
- Durable Objects alarms: <https://developers.cloudflare.com/durable-objects/api/alarms/>
- Durable Objects SQLite storage API: <https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/>
- WebSockets best practices: <https://developers.cloudflare.com/durable-objects/best-practices/websockets/>
- Rules of Durable Objects: <https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/>
- Durable Objects troubleshooting: <https://developers.cloudflare.com/durable-objects/observability/troubleshooting/>
- Workers limits: <https://developers.cloudflare.com/workers/platform/limits/>
- Rate limit binding: <https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/>
- Workers web standards: <https://developers.cloudflare.com/workers/runtime-apis/web-standards/>
- Compatibility flags: <https://developers.cloudflare.com/workers/configuration/compatibility-flags/>
- HTTP request headers: <https://developers.cloudflare.com/fundamentals/reference/http-headers/>

Documents in this repository: the spec and the review plan in `docs/plans/`, ADRs 0004 to 0007 in `docs/adr/`, [`docs/supply-chain.md`](supply-chain.md), [`signal/fuzz/README.md`](../signal/fuzz/README.md).
