# ADR 0005: Signalling and TURN run on Cloudflare; an own IONOS server only for a clear cost advantage

- **Status:** proposed; the project owner decides
- **Date:** 2026-12-06
- **Decided by:** open (the project owner)
- **Code:** none yet. The signalling Worker in `signal/` (plan phase P3) and the provisioning in the owner's infrastructure repository (plan phase P7) follow this decision.

**TL;DR:** The online mode needs a server for session setup (presence, invites, encrypted SDP relay, TURN credentials) and a TURN relay for players without a direct path. We compared three hosts: (1) a Cloudflare Worker with a Durable Object plus Cloudflare TURN, (2) our own signalling process plus coturn on a small IONOS server in Germany, (3) Cloudflare signalling plus coturn at IONOS. **We recommend option 1.** Under the assumptions below it costs nothing up to about 70 relayed games running around the clock. At 100 such games it costs about 20 USD a month, or about 85 USD in the pessimistic case, against 5 EUR a month for an IONOS VPS. Options 2 and 3 save cash only above about 1,000 GB of TURN traffic a month. That saving is small against 2 to 4 hours of monthly operations work. It is also small against the security burden of an internet-facing C server: coturn published at least 10 security advisories in July and August 2026 alone. The recommendation flips to option 3 if the Cloudflare TURN bill stays above a threshold the owner sets. It flips to option 2 if the owner wants to promise that no data leaves the EU, because only option 2 can keep that promise. The app switches backends by configuration: one signalling URL at build time; the server delivers STUN and TURN servers.

## Terms

- **Signalling:** the messages that set up a game before the browsers talk directly: presence, invite mailbox, end-to-end encrypted SDP (Session Description Protocol) offers and answers, ICE candidates, and TURN credentials. In this project they travel over one WebSocket per browser.
- **ICE, STUN, TURN:** ICE (Interactive Connectivity Establishment, RFC 8445) finds a network path between two browsers. A STUN server (Session Traversal Utilities for NAT, network address translation; RFC 8489) tells a browser its public address. A TURN server (Traversal Using Relays around NAT, RFC 8656) relays the traffic when no direct path works. A STUN or TURN server sees the IP address of every client that uses it.
- **VPS:** virtual private server, a virtual machine rented by the month.
- **WAF:** Cloudflare's Web Application Firewall, which filters requests to a domain before they reach the Worker.
- **CVSS:** Common Vulnerability Scoring System; 9.0 to 10.0 is "critical".
- **Relayed game:** a game in which at least one player sends its WebRTC DataChannel traffic through a TURN server.
- **Durable Object (DO):** a Cloudflare object with a unique name, single-threaded code and its own SQLite store. The signalling Worker uses DOs as rendezvous points.
- **Hibernation:** the Durable Object WebSocket API that keeps client connections open while Cloudflare evicts the idle object from memory.
- **coturn:** the open-source TURN and STUN server written in C (<https://github.com/coturn/coturn>).
- **Egress:** bytes that a provider sends from its network to the internet.
- **Plan phases:** the plan for the online mode builds in phases. P3 is the signalling Worker in `signal/`, P4 the WebRTC transport in the browser, P7 the provisioning in the owner's infrastructure repository.
- **Ops effort:** recurring work to keep a service safe and running: updates, certificates, monitoring, abuse reports, incidents.
- **Units:** GB is 10^9 bytes, kbit is 1,000 bits. Cloudflare prices are in USD and IONOS prices in EUR, as each provider publishes them; this ADR does not convert currencies. Whether Cloudflare bills GB as 10^9 or 2^30 bytes is unconfirmed; the difference is 7 %.

## Context

The approved plan for the online mode (phase P0b) puts session setup on a Cloudflare Worker with a Durable Object and uses Cloudflare TURN as a fallback after a direct or STUN-only attempt fails. Game traffic goes browser to browser over a WebRTC DataChannel, inside an own encryption layer; the server sees only opaque tokens and encrypted blobs.

The owner already runs a NixOS server at IONOS, deployed from the owner's infrastructure repository. That made a self-hosted signalling server and coturn a real option, with data kept in Germany.

**The owner's rule for this choice:** IONOS only if it has a clear cost advantage.

- Origin: the owner's decision of 2026-12-06, recorded in the plan.
- Rationale: an own server moves the security burden to us: operating system, TLS, TURN server, patches, abuse and incidents.
- Limits: the rule weighs cost against security burden. It does not cover a change of the privacy promise; see [When the recommendation flips](#when-the-recommendation-flips).

The consent text of the plan says three things:

- Data goes over the internet, also outside the EU. Cloudflare is a US company with a global network, and TURN cannot be pinned to the EU.
- At least the IP address is processed and may be stored (logs, rate limits).
- With a direct connection, the opponent sees the player's IP address.

## Evidence

All web sources were read on 2026-12-06. "Unconfirmed" marks a statement that no source confirmed.

### Cloudflare: limits and prices

| Item | Free plan | Workers Paid (5 USD a month minimum) | Source |
|---|---|---|---|
| Worker requests | 100,000 a day | 10 million a month included | [Workers pricing][cf-workers-pricing] |
| Worker CPU time | 10 ms per invocation | 30 million CPU-ms a month included | [Workers pricing][cf-workers-pricing] |
| WebSocket to a Worker | the connection counts as one request; messages routed through the Worker do not count | same | [Workers pricing][cf-workers-pricing] |
| DO requests | 100,000 a day | 1 million a month included, then 0.15 USD per million | [DO pricing][cf-do-pricing] |
| DO incoming WebSocket messages | billed at 20:1 (100 messages count as 5 requests); outgoing messages and protocol pings are free; auto-responses set with `setWebSocketAutoResponse()` are not charged | same | [DO pricing][cf-do-pricing] |
| DO duration | 13,000 GB-s a day; idle objects that can hibernate are not billed | 400,000 GB-s a month included | [DO pricing][cf-do-pricing] |
| DO SQLite | 5 million rows read and 100,000 rows written a day, 5 GB stored | 25 billion rows read, 50 million written, 5 GB-month included | [DO pricing][cf-do-pricing] |
| WAF rate-limiting rule | 1 rule, counted per IP only, period 10 s, mitigation timeout 10 s, no custom counting expression | (zone plan, not Workers plan) | [WAF rate limiting][cf-waf-rl] |
| `ratelimit` binding | period 10 s or 60 s, per Cloudflare location, approximate | same | plan research of 2026-12-06, [rate limit binding][cf-ratelimit] |
| TURN | 0.05 USD per GB egress; the first 1,000 GB each month are free, shared with the Realtime SFU (Cloudflare's media relay); ingress is free | same | [Realtime pricing][cf-rt-pricing], [TURN FAQ][cf-turn-faq] |
| TURN credentials | expire at most 48 h after issue | same | [TURN FAQ][cf-turn-faq] |
| Spending limits | not applicable | spending limits exist for Workers and DOs only; budget alerts by email cover the whole account; limits "do not guarantee a maximum invoice amount" | [usage-based billing][cf-billing] |
| DDoS protection | "Standard, unmetered DDoS protection (layers 3-7)" on all plans | same | [DDoS protection][cf-ddos] |

Facts that matter for the design:

- **The free plan fails closed.** When a daily free limit runs out, further operations fail until 00:00 UTC. That caps the cost at zero, but a distributed flood can use up the quota and stop the service for the rest of the day. The single free WAF rule counts per IP, so it slows one source, not many.
- **TURN has no spending limit.** The billing page lists spending limits for Workers and DOs only. A stolen TURN credential can therefore cost money: at 1 Gbit/s an abuser moves 1,000 GB in about 2.2 hours, which is 50 USD beyond the free allowance. The plan's limits (credentials only when both peers are present, time to live (TTL) 1 h, 5 credential requests per IP and minute) bound this risk; they do not remove it. Whether Cloudflare limits the bandwidth of one TURN allocation is unconfirmed.
- **WAF rules protect the custom domain only.** Custom rules and configuration rules of the zone do not apply to the `workers.dev` hostname ([workers.dev routing][cf-workersdev]); the page does not mention rate-limiting rules, so their effect there is unconfirmed. Setting `workers_dev = false` disables that route, but version and preview URLs stay reachable; whether they can be turned off was not checked. Whether WAF-blocked requests count against the Worker request quota is unconfirmed.
- **Workers Logs is on by default** for new Workers, with a retention of up to 7 days ([Workers Logs][cf-workers-logs]). The plan's promise "no logs" therefore needs `observability.enabled = false` in the deployed configuration. Whether invocation logs hold the client IP is unconfirmed.

### Cloudflare: data location and IP handling

- **Processing location.** Workers run in the Cloudflare location nearest the client. TURN allocations are homed in the nearest data centre by anycast ([TURN FAQ][cf-turn-faq]). Neither is pinned to the EU on a self-serve plan.
- **EU options.** A Durable Object can be restricted to the jurisdiction `eu`; then it runs and stores data only in the EU. The Worker in front stays global ([DO data location][cf-do-location]). Whether the jurisdiction works on the free plan is unconfirmed. The Data Localization Suite (Regional Services, Customer Metadata Boundary) is an "Enterprise-only paid add-on" ([Data Localization Suite][cf-dls]), and its compatibility table does not list Realtime or TURN ([compatibility table][cf-dls-compat]).
- **IP addresses.** The TURN FAQ says Cloudflare processes "IP addresses of the TURN clients, port numbers, and session timing information"; it states no retention period. The privacy policy (effective 2025-11-04) says Cloudflare processes end users' IP addresses and is a processor of customer logs; it states no retention period for them ([privacy policy][cf-privacy]).
- **Contract.** The standard Data Processing Addendum (DPA) is part of the Self-Serve Subscription Agreement. Transfers to the US rely on the EU-US Data Privacy Framework (DPF), with the Standard Contractual Clauses as a fallback ([GDPR FAQ][cf-gdpr]).
- **STUN.** Every option that uses `stun.cloudflare.com` sends the IP address of every player to Cloudflare, also when no TURN is used ([TURN overview][cf-turn]).

### IONOS: offers

| Offer | Size | Price | Traffic | Source |
|---|---|---|---|---|
| VPS S+ | 1 vCore, 2 GB RAM, 60 GB NVMe | 5 EUR a month, 10 EUR setup, cancellable monthly | unlimited, up to 1 Gbit/s | [ionos.de VPS][ionos-vps] |
| VPS M+ | 2 vCores, 4 GB, 120 GB | 12 EUR a month, 10 EUR setup | same | [ionos.de VPS][ionos-vps] |
| Cloud Cube Basic XS | 1 vCPU, 2 GB, 60 GB | about 0.007 EUR an hour net (about 5 EUR per 30 days), billed by the minute | outbound traffic billed in tiers above 2 TB a month | [IONOS Cloud Cubes][ionos-cubes], [costfluent][costfluent-ionos] |
| The owner's existing NixOS server at IONOS | as is | 0 EUR extra | as is | owner's infrastructure documentation |

- **Location.** The VPS page offers data centres in the EU, the USA and the UK. The customer chooses the location at order time and cannot change it later ([SSD Nodes comparison][ssdnodes], as of October 2026).
- **DDoS protection.** VPS and Cloud Servers get the Global Scrubbing Platform: layers 3 and 4 only, against volumetric, UDP and TCP attacks. Application-layer protection (WebShield) covers only products that IONOS manages, such as shared hosting. IONOS says it "cannot guarantee 100% protection" ([IONOS DDoS][ionos-ddos]). What happens to a VPS during a large attack (for example a null route) is unconfirmed.
- **Contract.** Since 2022-07-19 the Data Processing Agreement (Auftragsverarbeitungsvertrag, AVV, under Art. 28 of the General Data Protection Regulation, GDPR) is part of the IONOS terms; new contracts need no separate agreement ([IONOS AVV][ionos-avv]). IONOS SE is a German company, so no third-country transfer arises from the hosting itself.
- **Prices with VAT.** The ionos.de page shows consumer prices; the SSD Nodes comparison states that they include VAT. The Cloud Cube price is net.

### Operating our own server

**Security record of coturn.** The coturn advisory list on GitHub has three pages. Page 1 alone holds 10 advisories published between 2026-07-24 and 2026-08-05, three rated High, among them a pre-authentication heap memory disclosure and a session-resume authorisation bypass ([coturn advisories][coturn-ghsa]). Earlier in 2026, CVE-2026-43994 (stack buffer overflow in OAuth token decoding, rated critical with CVSS 9.8, fixed in 4.10.0) and CVE-2026-27624 (IPv4-mapped IPv6 bypasses `denied-peer-ip`) appeared ([secalerts coturn][secalerts-coturn], [cvefeed CVE-2026-43994][cvefeed-43994]). A relay that parses unauthenticated UDP from the whole internet is the riskiest part of options 2 and 3.

**Patch delay on NixOS.** Measured with `nix eval` on 2026-12-06: coturn is 4.13.1 on `nixos-25.11`, 4.16.0 on `nixos-26.05` and 4.17.2 on `nixos-26.11` and `nixpkgs-unstable`. A server that stays on an old stable channel runs a coturn that is several fixed advisories behind. Whether nixpkgs backports single fixes to 4.13.1 is unconfirmed.

**What the NixOS module already hardens.** `services.coturn` in `nixos-26.11` runs `turnserver` as user `turnserver` with `ProtectSystem=strict`, `PrivateDevices`, `PrivateUsers`, `ProtectKernel*`, `RestrictAddressFamilies`, `RestrictNamespaces`, `SystemCallFilter=@system-service ~@privileged @resources`, `MemoryDenyWriteExecute`, `CapabilityBoundingSet` (only `CAP_NET_BIND_SERVICE` when a port is below 1024) and `UMask=0077` ([nixpkgs `coturn.nix`, lines 365 to 430][nixpkgs-coturn]). The directives we would add are in [Hardening directives for option 2](#hardening-directives-for-option-2).

**Operations work that moves to us** (inference from the components; not measured on this project):

- Patching: follow the NixOS channel, rebuild and deploy at least weekly, and on the same day for a critical coturn or Node.js advisory. Kernel updates need a reboot.
- TLS: `wss://` for signalling and `turns:` on port 443 for clients behind strict firewalls need certificates. NixOS `security.acme` renews them; a failed renewal stops new connections after expiry, so it needs monitoring.
- Monitoring: an external uptime check for the WebSocket and the TURN port, disk and memory alerts, certificate expiry.
- Abuse handling: an open or leaked TURN relay can be used to reach other hosts. Abuse reports from IONOS arrive by e-mail and need an answer.
- Incident response: on a compromise we must rebuild the host, rotate the TURN secret, and judge whether the server leaked anything. The server holds no game content, but it does see IP addresses.

### TURN traffic and its cost

Assumptions:

1. A relayed game lasts 30 minutes and carries 20 kbit/s in each direction for moves and keepalives, including protocol overhead. This is the assumption set for this comparison. A move is a few bytes, so the real rate is probably far lower (inference, not measured); measure it in phase P4.
2. "N concurrent relayed games" means N games running at every moment of a 30-day month. This is an upper bound for a hobby game, whose average load lies well below its peak.
3. Cloudflare bills bytes that its TURN servers send to clients. **Base case:** each payload byte reaches the other player once, so a game costs 2 × 20 = 40 kbit/s of egress. **Pessimistic case:** both players use Cloudflare TURN and Cloudflare bills the traffic between the two allocations as egress too: 80 kbit/s. The TURN FAQ does not say how traffic between two TURN allocations is billed ([TURN FAQ][cf-turn-faq]).

Arithmetic for the base case:

- 40 kbit/s = 5,000 bytes per second.
- One game: 5,000 B/s × 1,800 s = 9,000,000 B = 9 MB.
- One game slot for a month: 5,000 B/s × 2,592,000 s (30 days) = 12.96 GB.
- N = 1: 12.96 GB. N = 10: 129.6 GB. N = 100: 1,296 GB, of which 296 GB lie above the free 1,000 GB: 296 × 0.05 USD = 14.80 USD.
- Pessimistic case (twice the bytes): 25.9 GB, 259.2 GB and 2,592 GB; at N = 100, 1,592 GB × 0.05 USD = 79.60 USD.
- The free allowance ends at 1,000 / 12.96 = 77 games around the clock in the base case and at 39 in the pessimistic case.

On IONOS the same traffic costs nothing extra: N = 100 needs 4 Mbit/s (base) or 8 Mbit/s (pessimistic), under 1 % of the 1 Gbit/s port, and the VPS traffic is unmetered.

### Signalling load on Cloudflare

Assumptions: 20 % of all games need TURN, so N relayed games mean 5 × N games in total (a common rule of thumb for WebRTC; unconfirmed for this audience). Per player and game: one WebSocket connection (1 Worker request and 1 DO request) and about 40 incoming messages (2 DO requests at 20:1). That makes 2 Worker requests and 6 DO requests per game. Idle presence connections hibernate and cost nothing. One game slot gives 48 games a day.

| N relayed | Games in total | Games a day | Worker requests a day | DO requests a day | Plan needed |
|---|---|---|---|---|---|
| 1 | 5 | 240 | 480 | 1,440 | Free |
| 10 | 50 | 2,400 | 4,800 | 14,400 | Free |
| 100 | 500 | 24,000 | 48,000 | 144,000 | Paid: 5 USD, plus (4.32 − 1) million DO requests × 0.15 USD = 0.50 USD |

The DO request limit of the free plan ends at 100,000 / 6 = 16,667 games a day, which is about 69 relayed games around the clock. If every game were relayed, N = 100 would mean 28,800 DO requests a day and stay on the free plan. DO duration stays far below the free 13,000 GB-s a day as long as objects hibernate between messages (13,000 GB-s is 28.9 hours of awake time a day at 128 MB per object).

### Availability

- **Cloudflare** has no single server to fail, but platform incidents hit every customer at once. On 2025-06-12 the error rate of SQLite-backed Durable Objects peaked at 22 % during an outage of up to 2 hours and 28 minutes ([Cloudflare outage 2025-06-12][cf-outage-2025-06]). On 2025-11-18 a faulty deployment broke Cloudflare's core proxy and, through it, Workers KV (Cloudflare's key-value store), Access and customer HTTP traffic ([Cloudflare outage 2025-11-18][cf-outage-2025-11]).
- **IONOS** advertises 99.99 % availability for VPS+ ([ionos.de VPS][ionos-vps]). One VPS in one data centre is a single point of failure: every kernel update means a reboot, and a host failure means a manual rebuild. NixOS makes that rebuild reproducible, but it needs the owner.
- **For the game,** an outage of signalling stops new games and reconnects; running direct games continue. An outage of TURN breaks relayed games only.

## Comparison

Costs per month under the base-case assumptions; the pessimistic TURN cost is in brackets. Hours and build effort are estimates (inference), not measurements.

| Criterion | (1) Cloudflare | (2) IONOS VPS S+ | (3) Cloudflare signalling + coturn at IONOS |
|---|---|---|---|
| Cost, N = 1 | 0 USD | 5 EUR (+10 EUR setup once) | 5 EUR |
| Cost, N = 10 | 0 USD | 5 EUR | 5 EUR |
| Cost, N = 100 | 5.50 USD Workers Paid + 14.80 USD TURN ≈ 20 USD (≈ 85 USD) | 5 EUR | 5.50 USD + 5 EUR |
| EU residency | no: global edge and anycast TURN; DO can be pinned to `eu`, Worker and TURN cannot; Data Localization Suite is Enterprise only | yes, if a German data centre is chosen at order time | no: signalling and STUN at Cloudflare; only the relay stays in Germany |
| IP exposure | Cloudflare sees every player's IP (WebSocket, STUN, TURN); retention not stated; processor under its DPA, US transfer under DPF | only our process and IONOS's network; we control logging | Cloudflare sees every IP; our coturn sees relayed players' IPs too |
| DDoS exposure | absorbed by Cloudflare (layers 3 to 7); risk is quota exhaustion on Free or cost on Paid | layers 3 and 4 scrubbed; WebSocket and TURN-allocate floods reach our process; one IP | signalling as (1); coturn as (2) |
| Ops effort | 0.5 to 1 h a month (dependency updates under `docs/supply-chain.md`, billing alerts, Cloudflare deprecations) | 2 to 4 h a month, plus unplanned incidents | 1.5 to 3 h a month |
| Security burden | our Worker code (TypeScript) and the Cloudflare API token | operating system, SSH, TLS proxy, Node.js or JVM, coturn, our code, secrets | coturn and its host, plus everything in (1) |
| Availability | no own single point of failure; rare platform-wide incidents | one VM; reboots for patches; manual rebuild after host loss | signalling as (1); relayed games depend on one VM |
| Effort to build | baseline: phases P3 and P7 as planned | baseline + about 4 to 7 days: signalling server outside workerd (the Workers runtime), mailbox store, per-IP limits, TLS proxy, coturn module, monitoring, NixOS host in the owner's repository | baseline + about 1.5 to 3 days: coturn module, coturn credentials issued by the Worker |

Co-hosting on the owner's existing server saves the 5 EUR but puts every other service and credential on that host into the blast radius of a coturn or signalling bug. We advise against it (inference from the advisory record above).

## Decision

> In the context of a hobby game whose online mode needs session setup and a TURN fallback, and an owner who accepts an own server only for a clear cost advantage,
> facing Cloudflare costs of 0 USD up to about 70 relayed games around the clock and about 20 USD (pessimistic 85 USD) at 100, against 5 EUR plus 2 to 4 hours of monthly work for an own IONOS server,
>
> we recommend option 1: a Cloudflare Worker with Durable Objects for signalling and Cloudflare TURN for the relay,
> and against option 2 (signalling and coturn on an IONOS VPS) and option 3 (Cloudflare signalling with coturn at IONOS),
>
> to achieve no own server on the internet, no recurring patch work, and DDoS protection at the edge,
> accepting that IP addresses are processed outside the EU, a dependence on Cloudflare's free plan and prices, and a TURN bill without a hard spending limit.

Conditions for option 1, all part of phases P3 and P7:

- `observability.enabled = false` and `workers_dev = false` in the deployed configuration, so that the WAF rule covers every route and the Worker keeps no logs.
- A Cloudflare budget alert, for example at 10 USD, because TURN has no spending limit.
- TURN credentials only when both peers are present, TTL 1 h, and the per-IP limit of the plan.
- Durable Objects in the jurisdiction `eu`, if the free plan allows it (unconfirmed). This keeps the stored invite mailboxes in the EU; it does not make the service EU-only.

### When the recommendation flips

- **To option 3, on cost:** the monthly Realtime line on the Cloudflare bill stays above a threshold the owner sets, for two months in a row. Only TURN grows with load; signalling stays at 0 to 6 USD at these loads. Option 3 moves the cost driver and keeps everything else. In the base case the cash break-even with a 5 EUR VPS is at a little over 1,000 GB of TURN egress a month, which is about 77 relayed games around the clock.
- **To option 2, on privacy:** the owner wants the consent text to promise that all processing stays in the EU or in Germany. No self-serve Cloudflare setup can keep that promise: the Worker and TURN are global, and the Data Localization Suite is Enterprise only and does not list TURN. This flip falls outside the cost rule; the owner decides it on its own merits.
- **To option 2 or 3, on platform risk:** Cloudflare removes the Durable Object free tier, raises TURN prices, or suspends the account.
- **Against options 2 and 3, regardless of cost:** nobody can apply a critical coturn fix within a day. The advisory record of 2026 makes that a realistic need.

## Switching the backend

The signalling protocol is the same on both backends. These settings make the switch a configuration change:

- **Signalling URL at build time.** One setting, for example `VITE_SIGNAL_URL`, holds the `wss://` URL. The `<meta>` Content Security Policy (CSP) of the plan must list the same origin in `connect-src`. Because GitHub Pages cannot set headers, the CSP is fixed at build time, so a switch means a new build and deploy of the site.
- **STUN and TURN from the server.** The client hard-codes no ICE server. The server sends the STUN list in its first message after connect and returns TURN entries in the `turn` reply, as an `RTCIceServer[]`. Then a TURN switch, including option 3, changes only the server.
- **One credential interface on the server.** It has two implementations: Cloudflare's `generate-ice-servers` API, and the time-limited credentials signed with a hash-based message authentication code (HMAC) that coturn accepts with `use-auth-secret` (scheme of [draft-uberti-behave-turn-rest][turn-rest]). In option 3 the Worker holds the coturn secret as a secret binding.
- **A protocol version in the first message,** so that the client can refuse a server that speaks another version.
- **Nothing server-specific in invites or keys.** Rendezvous tokens come from the pair secret and the date, and invite links hold no server URL. Contacts therefore survive a switch. Only invites that wait in the old server's mailbox are lost; they expire after 24 h anyway.
- **A shared conformance suite.** The same protocol tests run against `wrangler dev` and, if it exists, the self-hosted server.
- **The consent text depends on the backend.** A switch from option 2 to option 1 widens the data flows and needs a new consent version. A switch from option 1 to option 2 narrows them; whether that needs a new consent is a legal question this ADR does not answer.

## Hardening directives for option 2

This chapter lists what we would configure if the owner chooses option 2 or 3. Verify each coturn setting against the packaged coturn version.

**Host:** a separate VPS, not the owner's existing server. Firewall open only for TCP 443 (`wss` and `turns`), UDP and TCP 3478, and a narrow UDP relay range such as 50000 to 50999; the range also caps the number of allocations. SSH with keys only. A NixOS channel that carries a current coturn (on 2026-12-06: `nixos-26.11`).

**coturn settings:** `use-auth-secret` with `static-auth-secret-file`, `realm`, `no-cli`, `no-tcp-relay`, `no-multicast-peers`, `denied-peer-ip` for all private, loopback, link-local and IPv4-mapped ranges, `user-quota`, `total-quota`, `max-bps`, `bps-capacity`, `no-tlsv1` and `no-tlsv1_1`, minimal logging with short journald retention.

**Additions to the coturn unit** (on top of the module's hardening listed in [Operating our own server](#operating-our-own-server)):

- `IPAddressDeny=` for the same private and loopback ranges as `denied-peer-ip`. It blocks relaying to internal addresses at the kernel level, as a second layer behind coturn's own check, which advisories bypassed at least twice in 2026 ([CVE-2026-27624][secalerts-coturn] and the IPv6 range advisory in the [coturn advisories][coturn-ghsa]).
- `MemoryMax=`, `TasksMax=`, `LimitNOFILE=` and `CPUQuota=`, so that a flood exhausts the unit, not the host.

**Signalling process unit** (Node.js or Java behind a TLS reverse proxy on the same host):

- `DynamicUser=yes`, `StateDirectory=` with `StateDirectoryMode=0700` for the mailbox store, `UMask=0077`.
- `NoNewPrivileges=yes`, `CapabilityBoundingSet=` (empty), `AmbientCapabilities=` (empty); the process listens on a port above 1024 on loopback.
- `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, `PrivateDevices=yes`, `PrivateUsers=yes`, `ProtectKernelTunables=yes`, `ProtectKernelModules=yes`, `ProtectKernelLogs=yes`, `ProtectControlGroups=yes`, `ProtectClock=yes`, `ProtectHostname=yes`, `ProtectProc=invisible`, `ProcSubset=pid`.
- `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`, `RestrictNamespaces=yes`, `RestrictRealtime=yes`, `RestrictSUIDSGID=yes`, `LockPersonality=yes`, `RemoveIPC=yes`, `SystemCallArchitectures=native`, `SystemCallFilter=@system-service` and `SystemCallFilter=~@privileged @resources`.
- `IPAddressDeny=any` with `IPAddressAllow=localhost`, `SocketBindAllow=` for its one port with `SocketBindDeny=any`, and `RestrictNetworkInterfaces=lo`: the process talks only to the local reverse proxy.
- `MemoryMax=`, `TasksMax=`, `LimitNOFILE=` as a connection cap, `Restart=on-failure`.
- `MemoryDenyWriteExecute=yes` only with `node --jitless`. The systemd documentation says the option is incompatible with just-in-time (JIT) compilers ([systemd.exec][systemd-exec]); V8 and the JVM compile code at run time.
- Acceptance check: `systemd-analyze security` reports the exposure level for each unit; we would set a target before deployment.

## Consequences

If the owner accepts option 1:

- Phases P3 and P7 proceed as planned. No server of ours is reachable from the internet.
- The consent text stays as planned: processing outside the EU, IP addresses processed and possibly stored.
- Cost risk sits in TURN abuse and in growth above about 70 relayed games around the clock. The budget alert and the credential limits bound it; no hard cap exists.
- Quota exhaustion on the free plan can stop new games until 00:00 UTC. Workers Paid removes the daily limit for 5 USD a month and turns the risk into cost, which spending limits for Workers and DOs can cap.
- Phase P4 should measure the real DataChannel rate of a relayed game. If it is far below 20 kbit/s, as expected, the TURN cost estimate drops in proportion and the flip to option 3 moves out of reach.

## Alternatives

1. **Option 2, signalling and coturn on an IONOS VPS S+.** Not recommended: cash saving only above about 1,000 GB of TURN egress a month; 2 to 4 hours of monthly operations work and the full security burden of an internet-facing C server. It is the only option that keeps all processing in the EU.
2. **Option 3, Cloudflare signalling with coturn at IONOS.** Not recommended now; it is the first step if TURN cost grows. It keeps the IP exposure at Cloudflare, so it brings no privacy gain.
3. **Co-hosting on the owner's existing NixOS server at IONOS.** Not recommended: it saves 5 EUR a month and widens the blast radius to every other service on that host.
4. **IONOS Cloud Cubes instead of a VPS.** No advantage: about the same price per 30 days, net of VAT, and outbound traffic is billed above 2 TB a month.
5. **Other EU hosting providers.** Not studied; the task compared Cloudflare and IONOS only.

## When to revisit

- When the Cloudflare Realtime line exceeds the owner's threshold (see [When the recommendation flips](#when-the-recommendation-flips)).
- When Cloudflare changes the DO free tier, the TURN price or the free 1,000 GB.
- When the owner changes the privacy promise of the consent text.
- When phase P4 has measured the real traffic of a relayed game; update the arithmetic then.
- When the project adds three-player games: a mesh of three DataChannels carries up to three times the traffic of a two-player game.

## Open questions for the owner

1. Do you accept option 1?
2. Do you want to promise EU-only processing? If yes, option 2 is the only fit, independent of cost.
3. Which monthly TURN cost counts as a "clear cost advantage" for IONOS, and how do you value your own hours for operations?
4. If you choose IONOS: a separate VPS (recommended) or your existing server?
5. Workers Free (daily hard limits, risk of quota exhaustion) or Workers Paid from the start (5 USD a month, spending limits, budget alert)?

## References

- The plan for the online mode, phase P0b, and its consent text (owner's planning document of 2026-12-06).
- [ADR 0001](0001-browser-mode-without-rows1.md) to [ADR 0003](0003-teavm-default-engine.md): format of this ADR.
- `docs/supply-chain.md`: rules for new npm packages, including `wrangler`.

[cf-workers-pricing]: https://developers.cloudflare.com/workers/platform/pricing/
[cf-do-pricing]: https://developers.cloudflare.com/durable-objects/platform/pricing/
[cf-waf-rl]: https://developers.cloudflare.com/waf/rate-limiting-rules/
[cf-ratelimit]: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
[cf-rt-pricing]: https://developers.cloudflare.com/realtime/pricing/
[cf-turn-faq]: https://developers.cloudflare.com/realtime/turn/faq/
[cf-turn]: https://developers.cloudflare.com/realtime/turn/
[cf-billing]: https://developers.cloudflare.com/billing/usage-based-billing
[cf-ddos]: https://developers.cloudflare.com/ddos-protection/
[cf-workersdev]: https://developers.cloudflare.com/workers/configuration/routing/workers-dev/
[cf-workers-logs]: https://developers.cloudflare.com/workers/observability/logs/workers-logs/
[cf-do-location]: https://developers.cloudflare.com/durable-objects/reference/data-location/
[cf-dls]: https://developers.cloudflare.com/data-localization/
[cf-dls-compat]: https://developers.cloudflare.com/data-localization/compatibility/
[cf-privacy]: https://www.cloudflare.com/privacypolicy/
[cf-gdpr]: https://www.cloudflare.com/trust-hub/gdpr
[cf-outage-2025-06]: https://blog.cloudflare.com/cloudflare-service-outage-june-12-2025
[cf-outage-2025-11]: https://blog.cloudflare.com/18-november-2025-outage
[ionos-vps]: https://www.ionos.de/server/vps
[ionos-cubes]: https://cloud.ionos.com/compute/cloud-cubes
[costfluent-ionos]: https://costfluent.com/handbook/european-clouds/ionos-cloud-pricing
[ssdnodes]: https://www.ssdnodes.com/learn/lang/de/vps-providers-in-germany-compared
[ionos-ddos]: https://www.ionos.com/help/server-cloud-infrastructure/accordions-to-cloud-server/general-information/ionos-ddos-defense-mechanism
[ionos-avv]: https://www.ionos.de/hilfe/datenschutz/allgemeine-informationen-zur-datenschutz-grundverordnung-dsgvo/vereinbarung-zur-auftragsverarbeitung-avv-mit-ionos-abschliessen
[coturn-ghsa]: https://github.com/coturn/coturn/security/advisories
[secalerts-coturn]: https://secalerts.co/vendor/coturn_project
[cvefeed-43994]: https://cvefeed.io/vuln/detail/CVE-2026-43994
[turn-rest]: https://datatracker.ietf.org/doc/html/draft-uberti-behave-turn-rest-00
[systemd-exec]: https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html
[nixpkgs-coturn]: https://github.com/NixOS/nixpkgs/blob/nixos-26.11/nixos/modules/services/networking/coturn.nix
