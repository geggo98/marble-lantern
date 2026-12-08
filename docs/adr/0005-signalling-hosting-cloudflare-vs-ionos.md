# ADR 0005: Signalling and TURN run on Cloudflare; an own IONOS server only for a clear cost advantage

- **Status:** accepted on 2026-12-06: option 1, Cloudflare
- **Date:** 2026-12-06; on 2026-12-08 the facts were brought to the code of that day: wire protocol version 2 on `/v2/ws`, the Durable Object `v2`, 16-byte presence tokens, the route keys in `signal/wrangler.jsonc` and the lifetime of the TURN counter. The decision did not change.
- **Decided by:** the project owner, 2026-12-06. Items that the owner left to this architecture decision record (ADR) carry the label "decided by delegation 2026-12-06, revisit after the first tests" ([Decided items](#decided-items); [first tests](#terms)).
- **Code:** the signalling Worker in `signal/` (plan phase P3). The provisioning in the owner's infrastructure repository (plan phase P7, see [Terms](#terms)) follows this decision and its [requirements for P7](#requirements-for-p7).

**TL;DR:** The online mode needs a server for session setup and a TURN relay for players without a direct path. We compared three hosts: (1) Cloudflare for both, (2) our own signalling process and coturn on an IONOS server in Germany, (3) Cloudflare signalling with coturn at IONOS. **The owner chose option 1 on 2026-12-06**, as this ADR recommended. The service starts on the Workers Free plan and makes no promise that data stays in the European Union (EU); instead, the consent text warns that processing is global and also takes place outside the EU ([ADR 0007](0007-online-consent-and-privacy-notice.md), proposed). The signalling Worker of phase P3 issues at most 200 TURN credentials a day, the owner's cap of 2026-12-07 until the cost alarm and the kill switch exist. Under the assumptions of [TURN traffic and its cost](#turn-traffic-and-its-cost), that budget carries about 1 relayed game running around the clock, and honest play costs nothing; when the budget runs out, relayed games lose the relay until 00:00 UTC. TURN abuse can still cost money, and the charge has no confirmed upper bound: about 75 USD a day only under two unconfirmed assumptions ([Facts that matter](#cloudflare-limits-and-prices), bullet "TURN has no spending limit"). A budget alert tells the owner, and the [kill switch](#terms) stops new credentials; credentials already issued can run up to 600 s longer. Option 3 comes back on TURN cost after a raise of the budget, option 2 for an EU-only promise or on platform risk ([When to switch away from option 1](#when-to-switch-away-from-option-1)). Phase P7 must meet five [conditions](#requirements-for-p7) before the online mode goes live.

## Terms

- **Signalling:** the messages that set up a game before the browsers talk directly: presence (the server tells a client which of its presence tokens another connection holds), the invite mailbox (a short-lived store on the server for the encrypted pairing messages of an invite; [ADR 0006](0006-online-crypto-suite-and-threat-model.md), D9), end-to-end encrypted SDP (Session Description Protocol) offers and answers, ICE candidates, and TURN credentials. In this project they travel over one WebSocket per browser.
- **Presence token:** a value that both contacts of a pair compute for a UTC day and subscribe to on the signalling server ([ADR 0006](0006-online-crypto-suite-and-threat-model.md), section "Terms": 16 bytes, the length that the P3 Worker checks since wire protocol version 2, `isB16` in `signal/src/protocol.ts`). Any client can subscribe to any value it chooses.
- **ICE, STUN, TURN:** ICE (Interactive Connectivity Establishment, RFC 8445) finds a network path between two browsers. A STUN server (Session Traversal Utilities for NAT, network address translation; RFC 8489) tells a browser its public address. A TURN server (Traversal Using Relays around NAT, RFC 8656) relays the traffic when no direct path works. A TURN allocation is the relayed address and port that a TURN server reserves for one client; the client keeps it alive with authenticated Refresh requests (RFC 8656). A STUN or TURN server sees the IP address of every client that uses it.
- **VPS:** virtual private server, a virtual machine rented by the month.
- **WAF:** Cloudflare's Web Application Firewall, which filters requests to a domain before they reach the Worker.
- **Zone:** Cloudflare's configuration of one domain. A zone has its own plan, separate from the Workers plan; the WAF rules belong to the zone.
- **Self-serve plan:** any Cloudflare plan that a customer buys without an Enterprise contract, the Workers Free plan and Workers Paid included. Such plans fall under Cloudflare's Self-Serve Subscription Agreement (bullet "Contract" of [Cloudflare: data location and IP handling](#cloudflare-data-location-and-ip-handling)).
- **Binding:** a resource that the configuration of a Worker attaches to it, such as a rate limiter, a Durable Object namespace, a secret or a variable. The code of the Worker reaches it as `env.<NAME>`; a `ratelimit` binding is a rate limiter of the Workers platform ([rate limit binding][cf-ratelimit]).
- **Wrangler:** Cloudflare's command-line tool for building and deploying Workers; `wrangler dev` runs a Worker locally in workerd, the Workers runtime. `signal/wrangler.jsonc` is its configuration file in this repository.
- **CVSS:** Common Vulnerability Scoring System; 9.0 to 10.0 is "critical".
- **Relayed game:** a game in which at least one player sends its WebRTC DataChannel traffic through a TURN server.
- **Durable Object (DO):** a Cloudflare object with a unique name, single-threaded code and its own SQLite store. In wire protocol version 2 the signalling Worker routes every connection to one DO, named `v2` (`rendezvousStub` in `signal/src/rendezvous.ts`; [`signal/README.md`](../../signal/README.md), section "Facts", bullet "Sharding").
- **Hibernation:** the Durable Object WebSocket API that keeps client connections open while Cloudflare evicts the idle object from memory.
- **coturn:** the open-source TURN and STUN server written in C (<https://github.com/coturn/coturn>).
- **Egress:** bytes that a provider sends from its network to the internet.
- **Realtime line:** Cloudflare sells TURN as part of its Realtime product and prices it on the Realtime pricing page. This ADR calls the TURN charge on the Cloudflare bill the Realtime line; this project uses no other Realtime service. The exact name of the line on the invoice is unconfirmed.
- **IP pseudonym:** `HMAC-SHA-256(RL_PEPPER, normalised IP)`, truncated to 16 bytes, where `RL_PEPPER` is a secret of the Worker. The Worker keys its limits per client address on the pseudonym, never on the IP ([`signal/README.md`](../../signal/README.md), section "Terms").
- **TURN key:** the Cloudflare Realtime TURN key from which the Worker obtains TURN credentials. The Worker holds its ID and API token as the Worker secrets `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` ([`signal/README.md`](../../signal/README.md), section "Configuration"). Cloudflare's `generate-ice-servers` API issues short-lived TURN credentials for a TURN key ([generating credentials][cf-turn-creds]); `signal/src/turn.ts` calls it.
- **Worker secret:** an encrypted environment variable of a Worker. Wrangler 4.166.0 sets one with `wrangler secret put` and removes one with `wrangler secret delete`.
- **`turn`, `turn_unavailable`:** `turn` is the client message that asks the Worker for TURN credentials. `turn_unavailable` is the error reply when the Worker issues none: the daily budget is used up, a TURN secret is missing, or Cloudflare's API fails (P3 spec `docs/plans/2026-12-06-signal-worker.spec.md`, sections "Client to server" and "Failure modes").
- **Kill switch:** the owner's manual action that stops new TURN credentials: deleting the TURN key, or removing the secret `TURN_KEY_API_TOKEN` from the Worker ([Requirements for P7](#requirements-for-p7), condition 2, which gives both actions and the way back).
- **Plan:** the plan for the online mode that the owner approved on 2026-12-06. It is the owner's planning document and is not stored in this repository; this ADR quotes the parts it relies on. [ADR 0006](0006-online-crypto-suite-and-threat-model.md), [ADR 0007](0007-online-consent-and-privacy-notice.md) and the P3 spec `docs/plans/2026-12-06-signal-worker.spec.md` hold the parts that bind the code.
- **Plan phases:** the plan builds in phases. P0b is this comparison of Cloudflare and IONOS. P3 is the signalling Worker in `signal/`, P4 the WebRTC transport in the browser, P7 the provisioning in the owner's infrastructure repository.
- **Owner's infrastructure repository:** a separate repository of the project owner that deploys the owner's servers and Cloudflare resources. Its name stays out of this public repository on purpose; a developer of phase P7 asks the project owner for access.
- **First tests:** the test period after which the owner reviews every item labelled "decided by delegation 2026-12-06, revisit after the first tests". [ADR 0007](0007-online-consent-and-privacy-notice.md#terms), section "Terms", defines it: it ends when the hallway test of the consent texts (ADR 0007, B7) is done and the online mode has run on the Cloudflare edge for four weeks after the first deployment of phase P7. For item 2 of [Decided items](#decided-items) (no EU-only promise), the first tests end earlier: when P7 has recorded in [`signal/README.md`](../../signal/README.md), section "Decision: jurisdiction of the Durable Object", whether the Workers Free plan accepts the jurisdiction `eu` ([condition 4](#requirements-for-p7)).
- **Ops effort:** recurring work to keep a service safe and running: updates, certificates, monitoring, abuse reports, incidents.
- **Units:** MB is 10^6 bytes, GB 10^9 bytes, TB 10^12 bytes; kbit is 1,000 bits. GB-s (gigabyte-seconds) is the memory size of a Durable Object times the seconds it is awake. A GB-month is one GB stored for one month. Cloudflare prices are in USD and IONOS prices in EUR, as each provider publishes them; this ADR does not convert currencies. Whether Cloudflare bills GB as 10^9 or 2^30 bytes is unconfirmed; the difference is 7 %.

## Context

The approved [plan](#terms) for the online mode puts session setup on a Cloudflare Worker with a Durable Object and uses Cloudflare TURN as a fallback after a direct or STUN-only attempt fails. Game traffic goes browser to browser over a WebRTC DataChannel, inside an own encryption layer; the server sees only opaque tokens and encrypted blobs. The plan's phase P0b asks for this ADR: "Cloudflare vs IONOS (VPS in Berlin, coturn, systemd sandbox, DDoS, cost per month, effort)", ending with "owner decides". Two more parts of the plan matter here. The signalling server "stores no IPs, does not keep logs (observability off)". It issues TURN credentials "only when both peers are present on the token", with a `ratelimit` binding of "TURN 5/60 s per IP" and a "TURN TTL of 1 h".

The owner already runs a NixOS server at IONOS, deployed from the owner's infrastructure repository. That made a self-hosted signalling server and coturn a real option, with data kept in Germany.

**The owner's rule for this choice:** IONOS only if it has a clear cost advantage.

- Origin: the owner's decision of 2026-12-06, recorded in the plan: "IONOS is compared in an ADR only; we use it only if it has a clear cost advantage, because it puts the security burden on us."
- Rationale: an own server moves the security burden to us: operating system, TLS, TURN server, patches, abuse and incidents.
- Limits: the rule weighs cost against security burden. It does not cover a change of the privacy promise; see [When to switch away from option 1](#when-to-switch-away-from-option-1).

The consent dialog of the plan says three things (quoted from the plan):

- "Data goes over the internet, also outside the EU (Cloudflare US company, global network, TURN not EU-pinnable)."
- "At least the IP is processed and may be stored (logs, rate limits)."
- "When the connection is direct, the opponent sees my IP."

On 2026-12-06 the owner asked for a clear warning about processing that is global, not local, and in particular outside the EU. [ADR 0007](0007-online-consent-and-privacy-notice.md) specifies the consent text with that warning; this ADR does not repeat it. ADR 0007 has the status "proposed": its open questions go to the owner and some points to a lawyer, so the consent text is not final.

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
| `ratelimit` binding | period 10 s or 60 s, per Cloudflare location, approximate | same | [rate limit binding][cf-ratelimit] |
| TURN | 0.05 USD per GB egress; the first 1,000 GB each month are free, shared with Cloudflare's Realtime media relay (SFU, Selective Forwarding Unit); ingress is free | same | [Realtime pricing][cf-rt-pricing], [TURN FAQ][cf-turn-faq] |
| TURN credentials | expire at most 48 h after issue | same | [TURN FAQ][cf-turn-faq] |
| Spending limits | not applicable | spending limits exist for Workers and DOs only; budget alerts by email cover the whole account; limits "do not guarantee a maximum invoice amount" | [usage-based billing][cf-billing] |
| DDoS protection | "Standard, unmetered DDoS protection (layers 3-7)" on all plans | same | [DDoS protection][cf-ddos] |

Facts that matter for the design:

- **The free plan fails closed.** When a daily free limit runs out, further operations fail until 00:00 UTC. That caps the cost at zero, but a distributed flood can use up the quota and stop the service for the rest of the day. The single free WAF rule counts per IP, so it slows one source, not many.
- **TURN has no spending limit.** The billing page lists spending limits for Workers and DOs only. The limits of phase P3 bound the number of credentials: 5 credential requests per IP pseudonym and minute, a credential time to live (TTL) of 600 s, and a budget of 200 credentials per UTC day for the whole service (1,000 until the owner's decision of 2026-12-07). The plan's condition "only when both peers are present" is only a filter against accidental requests, because a client chooses its own [presence token](#terms) ([ADR 0006](0006-online-crypto-suite-and-threat-model.md), residual risk 11). A credential bounds the billed time of its [allocation](#terms): the TURN FAQ says that "the Refresh request needs to be authenticated with a valid TURN credential", and that when a credential expires, Cloudflare "will immediately stop billing" and, "after a short delay, the connection will be disconnected" ([TURN FAQ][cf-turn-faq]). It publishes no bandwidth cap per allocation, but says that Cloudflare "might be dropping packets" from a single TURN client above 50 to 100 Mbit/s. Neither the FAQ nor the page on generating credentials says whether one credential can serve several TURN clients at once, each throttled on its own ([generating credentials][cf-turn-creds]); the TURN REST scheme that coturn uses ([draft-uberti-behave-turn-rest][turn-rest]: time-limited credentials signed with a hash-based message authentication code, HMAC, of a shared secret) does not tie a credential to one client (inference). If one credential serves one client and the throttle holds at 100 Mbit/s, a credential that an abuser requested moves at most 100 Mbit/s × 600 s = 7.5 GB (0.375 USD beyond the free allowance), and a daily budget of B credentials at most B × 7.5 GB: 1,500 GB, about 75 USD a day, at the budget of 200. If one credential can serve k clients at once, the bound grows k-fold, so the abuse charge has no confirmed upper bound. To draw credentials at all, the abuser needs a second connection with another IP pseudonym on the same token, because of the peer filter ([condition 3](#requirements-for-p7)). With two addresses, one of them can draw the whole budget in 40 minutes at 5 requests a minute, both together in about 20 minutes; honest relayed games then get no credential until 00:00 UTC. If the throttle does not hold, the abuser's own bandwidth sets the cost: at 1 Gbit/s, 450 GB an hour, which uses up the free 1,000 GB in about 2.2 hours and then costs 22.50 USD an hour.
- **WAF rules protect the custom domain only.** Custom rules and configuration rules of the zone do not apply to the `workers.dev` hostname ([workers.dev routing][cf-workersdev]); the page does not mention rate-limiting rules, so their effect there is unconfirmed. The Wrangler key `"workers_dev": false` disables that route. Preview URLs of the form `<version>-<name>.<subdomain>.workers.dev` have their own key, `preview_urls`, in the configuration schema of [Wrangler](#terms) 4.166.0 (read 2026-12-06); whether any other URL of the Worker stays reachable was not checked. Whether WAF-blocked requests count against the Worker request quota is unconfirmed.
- **Workers Logs is on by default** for new Workers, with a retention of up to 7 days ([Workers Logs][cf-workers-logs]). The configuration schema of Wrangler 4.166.0 describes the key `observability.enabled` as "If observability is enabled for this Worker" and has further keys under `observability.logs`, such as `invocation_logs`. Whether `"observability": {"enabled": false}` alone turns off every log was not checked. Whether invocation logs hold the client IP is unconfirmed.

### Cloudflare: data location and IP handling

- **Processing location.** Workers run in the Cloudflare location nearest the client. TURN allocations are homed in the nearest data centre by anycast ([TURN FAQ][cf-turn-faq]). Neither is pinned to the EU on a [self-serve plan](#terms).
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
| The owner's existing NixOS server at IONOS | as is | 0 EUR extra | as is | the owner's infrastructure repository ([Terms](#terms)) |

- **Location.** The VPS page offers data centres in the EU, the USA and the UK. The customer chooses the location at order time and cannot change it later ([SSD Nodes comparison][ssdnodes], as of October 2026).
- **DDoS protection.** VPS and Cloud Servers get the Global Scrubbing Platform: layers 3 and 4 only, against volumetric, UDP and TCP attacks. Application-layer protection (WebShield) covers only products that IONOS manages, such as shared hosting. IONOS says it "cannot guarantee 100% protection" ([IONOS DDoS][ionos-ddos]). What happens to a VPS during a large attack (for example a null route) is unconfirmed.
- **Contract.** Since 2022-07-19 the Data Processing Agreement (Auftragsverarbeitungsvertrag, AVV, under Art. 28 of the General Data Protection Regulation, GDPR) is part of the IONOS terms; new contracts need no separate agreement ([IONOS AVV][ionos-avv]). IONOS SE is a German company, so no third-country transfer arises from the hosting itself.
- **Prices with VAT.** The ionos.de page shows consumer prices; the SSD Nodes comparison states that they include VAT. The Cloud Cube price is net.

### Operating our own server

**Security record of coturn.** The coturn advisory list on GitHub has three pages. Page 1 alone holds 10 advisories published between 2026-07-24 and 2026-08-05, three rated High, among them a pre-authentication heap memory disclosure and a session-resume authorisation bypass ([coturn advisories][coturn-ghsa]). Earlier in 2026, CVE-2026-43994 (stack buffer overflow in OAuth token decoding, rated critical with CVSS 9.8, fixed in 4.10.0) and CVE-2026-27624 (IPv4-mapped IPv6 bypasses `denied-peer-ip`) appeared ([secalerts coturn][secalerts-coturn], [cvefeed CVE-2026-43994][cvefeed-43994]). A relay that parses unauthenticated UDP from the whole internet is the riskiest part of options 2 and 3.

**Patch delay on NixOS.** A NixOS channel is a named release branch of nixpkgs, such as `nixos-26.11`, from which a NixOS host takes its packages. Measured with `nix eval` on 2026-12-06: coturn is 4.13.1 on `nixos-25.11`, 4.16.0 on `nixos-26.05` and 4.17.2 on `nixos-26.11` and `nixpkgs-unstable`. A server that stays on an old stable channel runs a coturn that is several fixed advisories behind. Whether nixpkgs backports single fixes to 4.13.1 is unconfirmed.

**What the NixOS module already hardens.** `services.coturn` in `nixos-26.11` runs `turnserver` as user `turnserver` with `ProtectSystem=strict`, `PrivateDevices`, `PrivateUsers`, `ProtectKernel*`, `RestrictAddressFamilies`, `RestrictNamespaces`, `SystemCallFilter=@system-service ~@privileged @resources`, `MemoryDenyWriteExecute`, `CapabilityBoundingSet` (only `CAP_NET_BIND_SERVICE` when a port is below 1024) and `UMask=0077` ([nixpkgs `coturn.nix`, lines 365 to 430][nixpkgs-coturn]). The directives we would add are in [Hardening directives for option 2](#hardening-directives-for-option-2).

**Operations work that moves to us** (inference from the components; not measured on this project):

- Patching: follow the NixOS channel, rebuild and deploy at least weekly, and on the same day for a critical coturn or Node.js advisory. Kernel updates need a reboot.
- TLS: `wss://` for signalling and `turns:` (TURN over TLS) on port 443 for clients behind strict firewalls need certificates. NixOS `security.acme` renews them; a failed renewal stops new connections after expiry, so it needs monitoring.
- Monitoring: an external uptime check for the WebSocket and the TURN port, disk and memory alerts, certificate expiry.
- Abuse handling: an open or leaked TURN relay can be used to reach other hosts. Abuse reports from IONOS arrive by e-mail and need an answer.
- Incident response: on a compromise we must rebuild the host, rotate the TURN secret, and judge whether the server leaked anything. The server holds no game content, but it does see IP addresses.

### TURN traffic and its cost

Assumptions:

1. A relayed game lasts 30 minutes and carries 20 kbit/s in each direction for moves and keepalives, including protocol overhead. This is the assumption set for this comparison. A move is a few bytes, so the real rate is probably far lower (inference, not measured); measure it in phase P4.
2. "N concurrent relayed games" means N games running at every moment of a 30-day month. This is an upper bound for a hobby game, whose average load lies well below its peak.
3. Cloudflare bills bytes that its TURN servers send to clients. **Base case:** each payload byte reaches the other player once, so a game costs 2 × 20 = 40 kbit/s of egress. **Pessimistic case:** both players use Cloudflare TURN and Cloudflare bills the traffic between the two allocations as egress too: 80 kbit/s. The TURN FAQ does not say how traffic between two TURN allocations is billed ([TURN FAQ][cf-turn-faq]).
4. The control "Hide my IP address" of [ADR 0007](0007-online-consent-and-privacy-notice.md) sends a game through TURN also when a direct path works. A game in which one player hides the IP address is a base-case game: only that player uses a TURN allocation, and the other player sends to it directly (inference from WebRTC's `iceTransportPolicy: 'relay'`, not measured). A game in which both players hide it is a pessimistic-case game.
5. A relaying player needs a valid credential for the whole game, because Cloudflare disconnects an allocation shortly after its credential expires ([Facts that matter](#cloudflare-limits-and-prices), bullet "TURN has no spending limit"). Cloudflare says that a client can renew the credential during a session with `RTCPeerConnection.setConfiguration()` ([generating credentials][cf-turn-creds]); whether a browser then also needs an ICE restart is unconfirmed. The P4 spec ([`docs/plans/2026-12-08-online-transport.spec.md`](../plans/2026-12-08-online-transport.spec.md), "TURN credentials") has the client renew 540 s after the credentials arrived, with an ICE restart, as a proposal that waits for the owner. With the lifetime of 600 s, a 30-minute game uses 4 credentials per relaying player, because three credentials, each renewed shortly before it expires, cover a little less than 1,800 s. Each renewal is a `turn` request and draws from the daily budget; P3 reserves no credentials for running games. In the base case one player of a relayed game requests credentials, in the pessimistic case both.

**Honest play under the daily budget of P3.** The budget of 200 credentials a day carries 200 / 4 = 50 relayed games a day in the base case and 25 in the pessimistic case. A game slot (one of the N concurrent relayed games of assumption 2) runs 48 games a day, so the budget carries about 1.04 relayed games around the clock in the base case and about 0.52 in the pessimistic case. Their TURN egress is at most 50 × 9 MB (base) or 25 × 18 MB (pessimistic), 0.45 GB a day and about 13.5 GB a month, far below the free 1,000 GB. So while the budget stays at 200, honest play produces no TURN charge, and any charge on the [Realtime line](#terms) comes from abuse. The budget was 1,000 until the owner lowered it to 200 on 2026-12-07, until the cost alarm and the kill switch of [condition 2](#requirements-for-p7) exist ([P3 spec](../plans/2026-12-06-signal-worker.spec.md), "TURN credentials").

When the budget runs out, the Worker answers every `turn` request with `turn_unavailable` until 00:00 UTC. A game with a direct path starts and runs as before. A new game that needs the relay gets none. A relayed game that is already running gets no renewal, so it loses its relay when its current credential expires, at most 600 s later plus Cloudflare's short delay. A player with "Hide my IP address" on sees the text W-RELAY-BUSY of [ADR 0007](0007-online-consent-and-privacy-notice.md) (row S10), with the choices "Try later" and "Play directly this time". When a renewal fails during a game, the P4 spec lets the session go on until its relayed path fails. No figure in this repository shows when the budget runs out: the Worker writes no logs, and its counter of the day is a number in DO storage that stays until the Worker counts the first credential of a later UTC day; that write deletes the counters of earlier days (`countTurnCredential` in `signal/src/rendezvous.ts`; P3 spec, section "Failure modes"). Cloudflare shows TURN usage in its analytics within 30 s ([TURN FAQ][cf-turn-faq]), but which figures it shows for the [TURN key](#terms) was not checked ([ADR 0007](0007-online-consent-and-privacy-notice.md), section "When to revisit"); [condition 2](#requirements-for-p7) has P7 check them. Until then the owner learns that the budget ran out only from players who report a failed relay.

**What a raised budget would cost.** To carry more relayed games, the owner raises `TURN_DAILY_BUDGET` in `signal/src/limits.ts`, and P7 deploys the new version. N relayed games around the clock need N × 48 × 4 credentials a day in the base case. The arithmetic below gives the TURN cost of honest play after such a raise. A raise also raises the abuse bound of the bullet "TURN has no spending limit" in proportion, under the same two assumptions: B × 7.5 GB × 0.05 USD a day for a budget of B credentials, for example 14,784 × 7.5 GB = 110,880 GB, about 5,500 USD a day.

Arithmetic for the base case:

- 40 kbit/s = 5,000 bytes per second.
- One game: 5,000 B/s × 1,800 s = 9,000,000 B = 9 MB.
- One game slot for a month: 5,000 B/s × 2,592,000 s (30 days) = 12.96 GB.
- N = 1: 12.96 GB. N = 10: 129.6 GB. N = 100: 1,296 GB, of which 296 GB lie above the free 1,000 GB: 296 × 0.05 USD = 14.80 USD.
- Pessimistic case (twice the bytes): 25.9 GB, 259.2 GB and 2,592 GB; at N = 100, 1,592 GB × 0.05 USD = 79.60 USD.
- The free allowance ends at 1,000 / 12.96 = 77 games around the clock in the base case and at 39 in the pessimistic case. In the base case, 77 relayed games around the clock need a budget of 77 × 48 × 4 = 14,784 credentials a day.

On IONOS the same traffic costs nothing extra: N = 100 needs 4 Mbit/s (base) or 8 Mbit/s (pessimistic), under 1 % of the 1 Gbit/s port, and the VPS traffic is unmetered.

### Signalling load on Cloudflare

Assumptions: 20 % of all games need TURN, so N relayed games mean 5 × N games in total (a common rule of thumb for WebRTC; unconfirmed for this audience). The 20 % is a lower bound, because every game of a player who turns on "Hide my IP address" is relayed too. A higher share means fewer games in total per relayed game, so the signalling load per relayed game falls below the table's values; the TURN cost per relayed game stays the same. Per player and game: one WebSocket connection (1 Worker request and 1 DO request) and about 40 incoming messages (2 DO requests at 20:1). That makes 2 Worker requests and 6 DO requests per game. Idle presence connections hibernate and cost no duration. One game slot gives 48 games a day. The counts leave out two kinds of load: presence connections that carry no game (page loads, reconnects, and the new subscriptions at the UTC day rollover), each of which costs at least 1 Worker request and 1 DO request; and the ICE restarts that credential renewal may need (assumption 5), which add signalling messages to each relayed game. So the table is a lower bound.

| N relayed | Games in total | Games a day | Worker requests a day | DO requests a day | Plan needed |
|---|---|---|---|---|---|
| 1 | 5 | 240 | 480 | 1,440 | Free |
| 10 | 50 | 2,400 | 4,800 | 14,400 | Free |
| 100 | 500 | 24,000 | 48,000 | 144,000 | Paid: 5 USD, plus (4.32 − 1) million DO requests × 0.15 USD = 0.50 USD |

The DO request limit of the free plan ends at 100,000 / 6 = 16,667 games a day, which is about 69 relayed games around the clock at most; the load the table leaves out lowers that number. Above it, the free plan refuses requests for the rest of each UTC day, at no cost; Workers Paid removes that limit. If every game were relayed, N = 100 would mean 28,800 DO requests a day and stay on the free plan. Rows N = 10 and N = 100 assume a raised TURN budget ([TURN traffic and its cost](#turn-traffic-and-its-cost)); the signalling load itself does not depend on it. DO duration stays within the free 13,000 GB-s a day even if the one DO `v2` never hibernates, which at N = 100 is likely: 13,000 GB-s is about 28 hours of awake time a day at 128 MB per object, more than the 24 hours of a day (28.2 hours with the decimal units of this ADR, 28.9 hours if Cloudflare counts 128 MB as 0.125 GB; which one applies is unconfirmed). Awake all day, the object uses 24 × 3,600 s × 0.128 GB = 11,059 GB-s, 85 % of the free amount.

### Availability

- **Cloudflare** has no single server to fail, but platform incidents hit every customer at once. On 2025-06-12 the error rate of SQLite-backed Durable Objects peaked at 22 % during an outage of up to 2 hours and 28 minutes ([Cloudflare outage 2025-06-12][cf-outage-2025-06]). On 2025-11-18 a faulty deployment broke Cloudflare's core proxy and, through it, Workers KV (Cloudflare's key-value store), Cloudflare Access (its zero-trust login service) and customer HTTP traffic ([Cloudflare outage 2025-11-18][cf-outage-2025-11]).
- **IONOS** advertises 99.99 % availability for VPS+ ([ionos.de VPS][ionos-vps]). One VPS in one data centre is a single point of failure: every kernel update means a reboot, and a host failure means a manual rebuild. NixOS makes that rebuild reproducible, but it needs the owner.
- **For the game,** an outage of signalling stops new games and reconnects; running direct games continue. An outage of TURN breaks relayed games only.

## Comparison

Costs per month under the base-case assumptions; the pessimistic TURN cost is in brackets. For option 1, N = 10 and N = 100 assume that the owner has raised the daily TURN budget of P3, which carries only about 1 relayed game around the clock ([TURN traffic and its cost](#turn-traffic-and-its-cost)). Hours and build effort are estimates (inference), not measurements.

| Criterion | (1) Cloudflare | (2) IONOS VPS S+ | (3) Cloudflare signalling + coturn at IONOS |
|---|---|---|---|
| Cost, N = 1 | 0 USD | 5 EUR (+10 EUR setup once) | 5 EUR (+10 EUR setup once) |
| Cost, N = 10 | 0 USD | 5 EUR | 5 EUR |
| Cost, N = 100 | 5.50 USD Workers Paid + 14.80 USD TURN ≈ 20 USD (≈ 85 USD) | 5 EUR | 5.50 USD + 5 EUR |
| EU residency | no: global edge and anycast TURN; DO can be pinned to `eu` (on the free plan: unconfirmed), Worker and TURN cannot; Data Localization Suite is Enterprise only | yes, if a German data centre is chosen at order time | no: signalling and STUN at Cloudflare; only the relay stays in Germany |
| IP exposure | Cloudflare sees every player's IP (WebSocket, STUN, TURN); retention not stated; processor under its DPA, US transfer under DPF | only our process and IONOS's network; we control logging | Cloudflare sees every IP; our coturn sees relayed players' IPs too |
| DDoS exposure | absorbed by Cloudflare (layers 3 to 7); risk is quota exhaustion on Free or cost on Paid | layers 3 and 4 scrubbed; WebSocket and TURN-allocate floods reach our process; one IP | signalling as (1); coturn as (2) |
| Ops effort | 0.5 to 1 h a month (dependency updates under `docs/supply-chain.md`, billing alerts, Cloudflare deprecations) | 2 to 4 h a month, plus unplanned incidents | 1.5 to 3 h a month |
| Security burden | our Worker code (TypeScript) and the Cloudflare API token | operating system, SSH, TLS proxy, Node.js or Java virtual machine (JVM), coturn, our code, secrets | coturn and its host, plus everything in (1) |
| Availability | no own single point of failure; rare platform-wide incidents | one VM; reboots for patches; manual rebuild after host loss | signalling as (1); relayed games depend on one VM |
| Effort to build | baseline: phases P3 and P7 as planned | baseline + about 4 to 7 days: signalling server outside workerd (the Workers runtime), mailbox store, per-IP limits, TLS proxy, coturn module, monitoring, NixOS host in the owner's infrastructure repository | baseline + about 1.5 to 3 days: coturn module, coturn credentials issued by the Worker |

Co-hosting on the owner's existing server saves the 5 EUR but puts every other service and credential on that host into the blast radius of a coturn or signalling bug. We advise against it (inference from the advisory record in [Operating our own server](#operating-our-own-server), paragraph "Security record of coturn").

## Decision

> In the context of a hobby game whose online mode needs session setup and a TURN fallback, and an owner who accepts an own server only for a clear cost advantage,
> facing Cloudflare costs of 0 USD for honest play within the daily TURN budget of P3 (about 1 relayed game around the clock at 200 credentials a day), TURN abuse that can cost up to about 75 USD a day until the owner acts if each credential serves one TURN client and Cloudflare's throttle holds, and has no confirmed upper bound otherwise, and, with a raised budget, about 20 USD (pessimistic 85 USD) a month at 100 relayed games, against 5 EUR plus 2 to 4 hours of monthly work for an own IONOS server,
>
> we decided for option 1: a Cloudflare Worker with Durable Objects for signalling and Cloudflare TURN for the relay, on the Workers Free plan to start,
> and against option 2 (signalling and coturn on an IONOS VPS) and option 3 (Cloudflare signalling with coturn at IONOS), which stay the alternatives,
>
> to achieve no own server on the internet, no recurring patch work, and DDoS protection at the edge,
> accepting that IP addresses are processed outside the EU, which the consent text states ([ADR 0007](0007-online-consent-and-privacy-notice.md)), a dependence on Cloudflare's free plan and prices, and a TURN bill without a hard spending limit.

The owner accepted this decision on 2026-12-06.

### Requirements for P7

Option 1 holds only with these five conditions. Phase P7 provisions the Worker from the owner's infrastructure repository and checks each condition in the deployed configuration before the online mode goes live. Where a condition needs code in `signal/`, it says so.

1. **No logs, one route.** The deployed Worker has logs off (`"observability": {"enabled": false}`), the `workers.dev` route off (`"workers_dev": false`) and preview URLs off (`"preview_urls": false`); these are the keys of a Wrangler configuration in JSONC form. P7 chooses the deploy tool in the owner's infrastructure repository; if it is not Wrangler, P7 sets the same three settings in that tool. `signal/wrangler.jsonc` in this repository has all three keys with these values since commit `bb74c7f` of 2026-12-08, so a `wrangler deploy` from `signal/` publishes no `workers.dev` route and no preview URL either. The file keeps both keys explicitly, because the configuration schema of Wrangler 4.166.0 gives `workers_dev` the default `true` and `preview_urls` the default `false`. P7 creates a Workers custom domain in the owner's Cloudflare [zone](#terms) and the one WAF rate-limiting rule on it. The host name of that domain stays in the owner's infrastructure repository (P3 spec, section "Decided", row "Repository content"); it becomes the `wss://` URL of [Switching the backend](#switching-the-backend). The P3 spec leaves the values of the WAF rule to P7 (`docs/plans/2026-12-06-signal-worker.spec.md`, section "Rate limits": "set in phase P7"). P7 then checks that the Worker answers on no `workers.dev` hostname, and that Workers Logs holds no entry of the Worker after a test game. Whether some other URL of the Worker stays outside the WAF rule is unconfirmed ([Facts that matter](#cloudflare-limits-and-prices), bullet "WAF rules").
2. **A TURN cost alarm and a written kill-switch procedure,** because TURN has no spending limit. The alarm is a Cloudflare budget alert by e-mail; it covers the whole account ([usage-based billing][cf-billing]). P7 sets it at 10 USD above the account's other monthly charges, which the owner reads from past invoices; after a move to Workers Paid the owner raises it by the Workers Paid charge (5 USD plus usage, about 5.50 USD at N = 100). While the TURN budget stays at 200 a day, honest play adds no charge ([TURN traffic and its cost](#turn-traffic-and-its-cost)), so the alert fires only on abuse. P7 writes the kill-switch procedure into its provisioning runbook in the owner's infrastructure repository. The kill switch is one of two actions of the owner: delete the [TURN key](#terms) in the Cloudflare dashboard, or remove the Worker secret `TURN_KEY_API_TOKEN` (with Wrangler: `wrangler secret delete TURN_KEY_API_TOKEN`; with another deploy tool, its equivalent). Either way, `requestIceServers` in `signal/src/turn.ts` gets no servers, and the Worker answers every `turn` request with `turn_unavailable`. To restore TURN after removing the secret, the owner sets it again (`wrangler secret put TURN_KEY_API_TOKEN`); after deleting the key, the owner creates a new TURN key and sets both secrets, `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`, to its values. Whether deleting the key also ends credentials already issued is unconfirmed; if it does not, they expire at most 600 s later, Cloudflare stops billing them at expiry and then disconnects their allocations ([Facts that matter](#cloudflare-limits-and-prices), bullet "TURN has no spending limit"). Cloudflare's API can revoke a single credential by its user name ([generating credentials][cf-turn-creds]), but the Worker stores no user names ([`signal/README.md`](../../signal/README.md), section "Privacy invariants"), so the kill switch cannot reach credentials already issued. The delay between the usage and the budget alert is unconfirmed; until the owner acts, abuse can cost up to about 75 USD a day under the two assumptions of that bullet, and more if either fails. P7 also records in the runbook which figures the Cloudflare analytics show for the TURN key, and whether they show the days on which the daily budget ran out; if they do, they are how the owner learns that honest relayed games hit the budget ([When to revisit](#when-to-revisit)). Whether the account offers budget alerts on the Workers Free plan is unconfirmed; if it does not, the online mode does not go live until the owner has decided how the Realtime line is watched instead.
3. **The TURN bounds of P3 in the deployed Worker.** P7 provisions the `ratelimit` binding `RL_TURN` with 5 credential requests per IP pseudonym and 60 s, as `signal/wrangler.jsonc` declares it (entry `RL_TURN`, `limit` 5, `period` 60; [`signal/README.md`](../../signal/README.md), section "Configuration"). The other bounds are code, not bindings: a credential lifetime of 600 s (`TURN_TTL_SECONDS` in `signal/src/protocol.ts`), a daily budget of 200 credentials for the whole service (`TURN_DAILY_BUDGET` in `signal/src/limits.ts`; the owner's decision of 2026-12-07, which holds until the alarm and the kill switch of condition 2 exist), and a peer of another IP pseudonym as a filter. P7 deploys a commit of `signal/` with these two values, at which the tests of acceptance criteria 12, 13, 16, 31 and 32 pass (P3 spec, table of section "Done looks like"). The tests of criteria 12, 13 and 16 are the `describe` blocks of `signal/test/workers/turn.test.ts` whose names carry the criterion number; criteria 31 and 32 are in `signal/test/workers/abuse.test.ts` (`signal/README.md`, section "Facts"). Section "Run" of `signal/README.md` gives the command `npm test`.
4. **Durable Objects in the jurisdiction `eu`, if the Workers Free plan allows it (unconfirmed).** This keeps the stored invite mailboxes in the EU; it does not make the service EU-only. Local workerd cannot test it, so before go-live P7 establishes on the Cloudflare edge whether the free plan accepts it. The free plan accepts it when a throwaway test Worker, whose Durable Object stub comes from `env.<binding>.jurisdiction("eu").idFromName(...)`, deploys and writes one row to the object's storage without an error. P7 records the result in `signal/README.md`. If the free plan accepts it, a developer of this repository changes `rendezvousStub` in `signal/src/rendezvous.ts`, which on 2026-12-08 calls `env.RENDEZVOUS.idFromName("v2")` without a jurisdiction, and P7 deploys that version before go-live (`signal/README.md`, section "Decision: jurisdiction of the Durable Object"). The new ID names a new, empty object. Before go-live the old object holds no player data, so the switch loses nothing. A switch after go-live would lose the pending mailboxes and the TURN counter of the day in the old object `v2`, so the daily budget could be drawn twice on that day.
5. **A notice when a free daily limit runs out,** so that the owner can move to Workers Paid ([Decided items](#decided-items), item 5). P7 sets up a Cloudflare notification for the usage of Workers or Durable Objects if the free plan offers one (unconfirmed). Otherwise P7 sets up an external uptime check that opens a WebSocket to `wss://<custom domain>/v2/ws` every 5 minutes, where `<custom domain>` is the host name of condition 1 and `/v2/ws` the only path on which the Worker accepts an upgrade (P3 spec, wire protocol version 2; `signal/src/index.ts` answers every other path with 404). The check sends an `Origin` header that the deployed variable `ALLOWED_ORIGINS` lists (`signal/README.md`, section "Configuration"), and e-mails the owner when the upgrade fails or no `hello` frame arrives. Such a check costs 288 Worker requests and 288 DO requests a day, under 0.3 % of each free quota. A failed check can also mean a Cloudflare outage or a faulty deploy, so before moving to Workers Paid the owner confirms in the usage figures that the Cloudflare dashboard shows for the Worker and its Durable Object that a daily limit ran out (which figures it shows was not checked).

- Origin: this ADR's analysis of 2026-12-06 for conditions 1, 2, 4 and 5; the kill switch of condition 2 also comes from the P3 spec (section "TURN credentials", Limits: "The budget does not replace a usage alert or a kill switch on the TURN key, which phase P7 must set"). Condition 3 keeps the plan's 5 per 60 s and adds the bounds of P3: a lifetime of 600 s instead of the plan's 1 h, the daily budget and the peer filter, as the delegated decision of 2026-12-06 says ([Decided items](#decided-items), item 6). The budget of 200 is the owner's decision of 2026-12-07 (review plan of 2026-12-07, [`docs/plans/2026-12-07-online-mode-next-waves.review.md`](../plans/2026-12-07-online-mode-next-waves.review.md), "Decisions you can change"), which replaced the 1,000 of 2026-12-06.
- Rationale: condition 1 keeps the plan's promise of no logs and leaves no `workers.dev` route outside the WAF rule. Condition 3 keeps honest TURN traffic inside the free allowance and bounds abuse per day only under the two unconfirmed assumptions of the bullet "TURN has no spending limit" (one TURN client per credential, Cloudflare's throttle of a single client); condition 2 lets the owner see and stop the one cost without a hard cap. Condition 4 keeps the one stored data set in the EU where the platform allows it. Condition 5 tells the owner when the free plan no longer carries the load, because on the free plan the service fails instead of costing money.
- Limits: the conditions cover option 1 only. None of them makes processing EU-only, which is why ADR 0007 warns about processing outside the EU. None of them caps the TURN bill: the alarm and the kill switch need the owner to act.

### When to switch away from option 1

- **To option 3, on cost:** after the owner has raised the daily TURN budget, the monthly [Realtime line](#terms) (the TURN charge) on the Cloudflare bill stays above 10 USD, for two months in a row ([Decided items](#decided-items), item 3). While the budget stays at 200, honest play produces no Realtime charge, so any charge means abuse and calls for the kill switch of [condition 2](#requirements-for-p7), not for option 3. After a raise, the owner splits each month's TURN charge. The part up to what the raised budget allows for honest play ([TURN traffic and its cost](#turn-traffic-and-its-cost), with the traffic that P4 measured) counts toward the 10 USD rule. The part above it counts as abuse and calls for the kill switch. So one month can count toward option 3 and call for the kill switch at the same time. Only TURN grows with load; signalling stays at 0 to 6 USD at these loads. Option 3 moves the cost driver and keeps everything else. In the base case TURN charges start above about 77 relayed games around the clock (1,000 GB of TURN egress a month); the cash break-even with a 5 EUR VPS lies a few games higher, where the TURN charge reaches the price of the VPS.
- **To option 2, on privacy:** the owner wants the consent text to promise that all processing stays in the EU or in Germany. No self-serve Cloudflare setup can keep that promise: the Worker and TURN are global, and the Data Localization Suite is Enterprise only and does not list TURN. This flip falls outside the cost rule; the owner decides it on its own merits.
- **On platform risk:** if Cloudflare raises TURN prices, the owner compares option 3 and then option 2. If Cloudflare suspends the account, only option 2 helps, because option 3 keeps signalling at Cloudflare. If Cloudflare removes the Durable Object free tier, the owner compares Workers Paid (5 USD a month) with option 2.
- **No switch to option 2 or 3, whatever the cost, while nobody can apply a critical coturn fix within a day.** The advisory record of 2026 makes that a realistic need.

## Switching the backend

The signalling protocol is the same on both backends. These settings make the switch a configuration change:

- **Signalling URL at build time.** One build variable, `VITE_ML_SIGNAL_URL`, holds the `wss://` URL ([P4 spec](../plans/2026-12-08-online-transport.spec.md), "Decided", row "Signal URL"). GitHub Pages cannot set headers, so the plan puts the Content Security Policy (CSP) into a `<meta>` element; it must list the same origin in `connect-src`. The CSP is therefore fixed at build time, and a switch means a new build and deploy of the site.
- **STUN and TURN from the server.** The client hard-codes no ICE server. The server sends the STUN list in its first message after connect and returns TURN entries, as an `RTCIceServer[]`, in its reply to the client message `turn` (wire protocol in `docs/plans/2026-12-06-signal-worker.spec.md`). Then a TURN switch, including option 3, changes only the server.
- **One credential interface on the server.** It has two implementations: Cloudflare's `generate-ice-servers` API, and the time-limited credentials signed with a hash-based message authentication code (HMAC) that coturn accepts with `use-auth-secret` (scheme of [draft-uberti-behave-turn-rest][turn-rest]). In option 3 the Worker holds the coturn secret as a [Worker secret](#terms).
- **A protocol version in the first message,** so that the client can refuse a server that speaks another version.
- **Nothing server-specific in invites or keys.** Presence tokens come from the pair secret that two contacts share and from the UTC day ([ADR 0006](0006-online-crypto-suite-and-threat-model.md#terms), section "Terms"), and invite links hold no server URL. Contacts therefore survive a switch. Only pairings that wait in the old server's mailbox are lost; the mailbox expires 48 h after its first write anyway ([ADR 0006](0006-online-crypto-suite-and-threat-model.md), D9).
- **A shared conformance suite.** The same protocol tests run against `wrangler dev` ([Wrangler](#terms)) and, if it exists, the self-hosted server.
- **The consent text depends on the backend.** [ADR 0007](0007-online-consent-and-privacy-notice.md) specifies the consent text for option 1. A switch from option 2 to option 1 widens the data flows and needs a new consent version. A switch from option 1 to option 2 narrows them; whether that needs a new consent is a legal question this ADR does not answer.

## Consequences

With option 1:

- Phases P3 and P7 proceed as planned, under the [requirements for P7](#requirements-for-p7). No server of ours is reachable from the internet.
- The consent text warns that processing is global and also takes place outside the EU, and that IP addresses are processed and possibly stored. [ADR 0007](0007-online-consent-and-privacy-notice.md) specifies it.
- Cost risk sits in TURN abuse: up to about 75 USD a day if each credential serves one TURN client and Cloudflare's throttle of a single client holds, with no confirmed upper bound otherwise, and in proportion more after a raise of the budget. No hard cap exists; the alarm and the kill switch of [condition 2](#requirements-for-p7) let the owner see and stop the TURN charge. Honest play costs nothing while the daily TURN budget stays at 200; that budget carries about 1 relayed game around the clock (pessimistic: about 0.5). When it runs out, new relayed games get no relay and running relayed games lose theirs within about 600 s, until 00:00 UTC.
- Growth costs money only after the owner raises the budget: at about 69 relayed games around the clock, or fewer (the load table is a lower bound), the free plan fails closed until the owner moves to Workers Paid (5 USD a month), and TURN charges start above about 77 (pessimistic: 39).
- The service starts on the Workers Free plan. Quota exhaustion on the free plan can stop new games until 00:00 UTC. Workers Paid removes the daily limit for 5 USD a month and turns the risk into cost, which spending limits for Workers and DOs can limit, without a guaranteed maximum invoice amount ([usage-based billing][cf-billing]). The move to Workers Paid follows the rule of [Decided items](#decided-items), item 5.
- Phase P4 should measure the real DataChannel rate of a relayed game. If it is far below 20 kbit/s, as expected, the TURN cost estimate drops in proportion and the switch to option 3 moves out of reach.

## Alternatives

1. **Option 2, signalling and coturn on an IONOS VPS S+.** Not chosen: cash saving only above about 1,000 GB of TURN egress a month; 2 to 4 hours of monthly operations work and the full security burden of an internet-facing C server. It is the only option that keeps all processing in the EU, and it stays the alternative if the owner ever wants that promise.
2. **Option 3, Cloudflare signalling with coturn at IONOS.** Not chosen now; it is the first step if TURN cost grows. It keeps the IP exposure at Cloudflare, so it brings no privacy gain.
3. **Co-hosting on the owner's existing NixOS server at IONOS.** Rejected: it saves 5 EUR a month and widens the blast radius to every other service on that host.
4. **IONOS Cloud Cubes instead of a VPS.** No advantage: about the same price per 30 days, net of VAT, and outbound traffic is billed above 2 TB a month.
5. **Other EU hosting providers.** Not studied; this ADR compares Cloudflare and IONOS only, because the owner already runs a server at IONOS.

## When to revisit

- After the first tests (owner, 2026-12-06): review every item marked "decided by delegation 2026-12-06, revisit after the first tests" in [Decided items](#decided-items).
- When the TURN analytics that P7 checks under [condition 2](#requirements-for-p7), or reports from players, show that honest relayed games hit the daily TURN budget: the owner decides whether to raise it ([TURN traffic and its cost](#turn-traffic-and-its-cost)).
- When, after a raise of the budget, the Cloudflare Realtime line exceeds 10 USD a month (see [When to switch away from option 1](#when-to-switch-away-from-option-1)). While the budget stays at 200, any Realtime charge calls for the kill switch of [condition 2](#requirements-for-p7).
- When Cloudflare changes the DO free tier, the TURN price or the free 1,000 GB.
- When the owner changes the privacy promise of the consent text.
- When phase P4 has measured the real traffic of a relayed game; update the arithmetic then.
- When the project adds three-player games: a mesh of three DataChannels carries up to three times the traffic of a two-player game.

## Decided items

Before its acceptance this ADR asked the owner the six questions of the table below; the owner answered them on 2026-12-06. Items 1 and the warning of item 2 are the owner's own decisions. For the rest the owner said to make a good guess and to test it in the first versions, and left the guesses to the developers of the online mode, who wrote this ADR and the P3 spec; those decisions carry the label "decided by delegation 2026-12-06, revisit after the first tests".

| # | Question | Decision | Decided by |
|---|---|---|---|
| 1 | Accept option 1? | Yes: Cloudflare Worker, Durable Objects and Cloudflare TURN | the owner, 2026-12-06 |
| 2 | Promise EU-only processing? | No EU-only promise; that would need option 2. The consent text instead warns clearly that processing is global, not local, and also takes place outside the EU ([ADR 0007](0007-online-consent-and-privacy-notice.md)) | the warning: the owner, 2026-12-06; no EU-only promise: decided by delegation 2026-12-06, revisit after the first tests |
| 3 | Which monthly TURN cost counts as a clear cost advantage for IONOS? | After a raise of the daily TURN budget: a Realtime line above 10 USD a month, two months in a row. Then the owner compares option 3 again, with the traffic that P4 measured. While the budget stays at 200, honest play produces no Realtime charge, so a charge means abuse and the kill switch of condition 2 applies instead. The alert of condition 2 fires 10 USD above the account's other charges, so it reads the whole bill, not the Realtime line. The owner's hours get no price in this rule | decided by delegation 2026-12-06, revisit after the first tests |
| 4 | Separate VPS or the existing server, if IONOS? | Does not arise with option 1. If option 2 or 3 ever comes back: a separate VPS, as this ADR advises | decided by delegation 2026-12-06, revisit after the first tests |
| 5 | Workers Free or Workers Paid from the start? | Workers Free to start. On the free plan the Realtime line is the only charge. The daily TURN credential budget of P3 keeps honest play inside the free TURN allowance; abuse can still cost up to about 75 USD a day if each credential serves one TURN client and Cloudflare's throttle of a single client holds, and has no confirmed upper bound otherwise, so the alarm and the kill switch of condition 2 watch it. The owner moves the account to Workers Paid on the first day on which a free daily limit runs out, that is, when requests fail until 00:00 UTC, also when a flood used up the limit; Workers Paid then turns a flood into cost that the spending limits for Workers and DOs can limit. The notice of condition 5 tells the owner | decided by delegation 2026-12-06, revisit after the first tests |
| 6 | Are the TURN bounds of P3 enough as cost control ([ADR 0006](0006-online-crypto-suite-and-threat-model.md), residual risk 11)? | The bounds of P3 stay, plus a cost alarm and a kill switch in P7 ([requirements for P7](#requirements-for-p7), conditions 2 and 3) | decided by delegation 2026-12-06, revisit after the first tests |

The backend stays switchable by configuration ([Switching the backend](#switching-the-backend)), and IONOS stays the alternative.

**Origin:** the owner's answers of 2026-12-06 to the open questions of [ADR 0004](0004-signalling-worker-language.md), this ADR and [ADR 0006](0006-online-crypto-suite-and-threat-model.md). The owner's message with these answers is not stored in this repository; this table and the table "Owner decisions this ADR builds on" of [ADR 0007](0007-online-consent-and-privacy-notice.md) record the answers.
**Rationale:** the owner prefers to decide the open trade-offs on the results of the first versions instead of in advance; the label keeps each guess visible until then.
**Limits:** a guess holds until the first tests; the owner may reopen any item.

## Hardening directives for option 2

This appendix is a reference list for building option 2 or 3; it is not part of the decision. It lists what we would configure if the owner chooses option 2 or 3. The list is not verified: nobody has checked the coturn settings against a packaged coturn version, and no target exposure level of `systemd-analyze security` is set for the units. Both belong to building option 2 or 3.

**Host:** a separate VPS, not the owner's existing server. Firewall open only for TCP 443 (`wss` and `turns`), UDP and TCP 3478, and a narrow UDP relay range such as 50000 to 50999; the range also caps the number of allocations. One IP address serves both `wss` and `turns` on TCP 443 only if the TLS reverse proxy splits the connections by TLS server name (Server Name Indication, SNI) and passes the `turns` ones through to coturn; otherwise the VPS needs a second IP address (not checked against a proxy). SSH with keys only. A NixOS channel that carries a current coturn (on 2026-12-06: `nixos-26.11`).

**coturn settings:** `use-auth-secret` with `static-auth-secret-file`, `realm`, `no-cli`, `no-tcp-relay`, `no-multicast-peers`, `denied-peer-ip` for all private, loopback, link-local and IPv4-mapped ranges, `user-quota`, `total-quota`, `max-bps`, `bps-capacity`, `no-tlsv1` and `no-tlsv1_1`, minimal logging with short journald retention.

**Additions to the coturn unit** (on top of the module's hardening listed in [Operating our own server](#operating-our-own-server)):

- `IPAddressDeny=` for the same private and loopback ranges as `denied-peer-ip`. It blocks relaying to internal addresses at the kernel level, as a second layer behind coturn's own check, which advisories bypassed at least twice in 2026 ([CVE-2026-27624][secalerts-coturn] and the IPv6 range comparison bug of GitHub Security Advisory (GHSA) GHSA-4v97-rxjj-4f99, CVE-2026-73213, published 2026-08-05 in the [coturn advisories][coturn-ghsa]).
- `MemoryMax=`, `TasksMax=`, `LimitNOFILE=` and `CPUQuota=`, so that a flood exhausts the unit, not the host.

**Signalling process unit** (Node.js or Java behind a TLS reverse proxy on the same host):

- `DynamicUser=yes`, `StateDirectory=` with `StateDirectoryMode=0700` for the mailbox store, `UMask=0077`.
- `NoNewPrivileges=yes`, `CapabilityBoundingSet=` (empty), `AmbientCapabilities=` (empty); the process listens on a port above 1024 on loopback.
- `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, `PrivateDevices=yes`, `PrivateUsers=yes`, `ProtectKernelTunables=yes`, `ProtectKernelModules=yes`, `ProtectKernelLogs=yes`, `ProtectControlGroups=yes`, `ProtectClock=yes`, `ProtectHostname=yes`, `ProtectProc=invisible`, `ProcSubset=pid`.
- `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`, `RestrictNamespaces=yes`, `RestrictRealtime=yes`, `RestrictSUIDSGID=yes`, `LockPersonality=yes`, `RemoveIPC=yes`, `SystemCallArchitectures=native`, `SystemCallFilter=@system-service` and `SystemCallFilter=~@privileged @resources`.
- `IPAddressDeny=any` with `IPAddressAllow=localhost`, `SocketBindAllow=` for its one port with `SocketBindDeny=any`, and `RestrictNetworkInterfaces=lo`: the process talks only to the local reverse proxy.
- `MemoryMax=`, `TasksMax=`, `LimitNOFILE=` as a connection cap, `Restart=on-failure`.
- `MemoryDenyWriteExecute=yes` only with `node --jitless`. The systemd documentation says the option is incompatible with just-in-time (JIT) compilers ([systemd.exec][systemd-exec]); V8 and the JVM compile code at run time.

## References

- The plan for the online mode, approved by the owner on 2026-12-06: not stored in this repository ([Terms](#terms)). [Context](#context) quotes the parts this ADR relies on: phase P0b, the owner's rule, the promise of no logs, the TURN condition and limits, and the consent dialog.
- [ADR 0006](0006-online-crypto-suite-and-threat-model.md): the crypto suite, the mailbox, and why two connections present on one presence token are no cost control for TURN (residual risk 11).
- [ADR 0007](0007-online-consent-and-privacy-notice.md), "Consent, privacy notice and user controls of the online mode" (proposed): the consent text, including the warning about processing outside the EU, and the control "Hide my IP address".
- The P3 spec `docs/plans/2026-12-06-signal-worker.spec.md`: the TURN bounds of the Worker. Its section "TURN credentials" takes its capacity figures from this ADR's [TURN traffic and its cost](#turn-traffic-and-its-cost). At the budget of 200 it gives 4 credentials per relaying player and game, about 50 relayed games a day and about 1 relayed game around the clock (this ADR: about 1.04), pessimistic about 0.5.
- [ADR 0001](0001-browser-mode-without-rows1.md) to [ADR 0003](0003-teavm-default-engine.md): format of this ADR.
- `docs/supply-chain.md`: rules for new npm packages, including `wrangler`.

[cf-workers-pricing]: https://developers.cloudflare.com/workers/platform/pricing/
[cf-do-pricing]: https://developers.cloudflare.com/durable-objects/platform/pricing/
[cf-waf-rl]: https://developers.cloudflare.com/waf/rate-limiting-rules/
[cf-ratelimit]: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
[cf-rt-pricing]: https://developers.cloudflare.com/realtime/pricing/
[cf-turn-faq]: https://developers.cloudflare.com/realtime/turn/faq/
[cf-turn]: https://developers.cloudflare.com/realtime/turn/
[cf-turn-creds]: https://developers.cloudflare.com/realtime/turn/generate-credentials/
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
