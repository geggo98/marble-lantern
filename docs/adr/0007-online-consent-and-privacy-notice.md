# ADR 0007: Consent, privacy notice and user controls of the online mode

- **Status:** proposed. Six owner decisions and seven delegated decisions of 2026-12-06, and the owner decision on going online of 2026-12-08 (row 7), are built in, and so are the owner decisions D9 to D12 of 2026-12-09 (row 8) and the owner decision R1 of 2026-12-10 on the relay mode (row 9) and the owner decisions R2 to R9 of the same day on online games (row 10), and the owner decisions R10 to R12 of 2026-12-14 on move help in online games (row 10) ([Owner decisions](#owner-decisions-this-adr-builds-on)); the owner decides the [open questions](#open-questions-for-the-owner). This ADR recommends that a lawyer check at least points L1 to L6 of [Points for a lawyer](#points-for-a-lawyer) before the online mode goes public; on 2026-12-26 the owner decided to go live without that check (row 11).
- **Date:** 2026-12-06; revised on 2026-12-08 for four owner decisions: the budget of 200 TURN credentials a day (row 6e), the delete of the mailbox with the inviter's capability only, the provider's restore window of 30 days (row D6), and decision D8, which makes offline the default at every page load ([owner decisions](#owner-decisions-this-adr-builds-on), row 7); revised on 2026-12-09 for the owner decisions D9 to D12 (row 8): the connect delay with its waiting step, the ended connections with the "Reconnect" button, and the relay modes with the WebSocket relay; revised on 2026-12-10 for the owner decision R1 (row 9): the WebSocket relay is the default relay ([ADR 0008](0008-relay-mode-websocket-default.md)), so the relayed path goes through the signalling server as end-to-end encrypted records; and for the owner decisions R2 to R9 (row 10): the game in the page address, saved games with all their moves, the question when a contact is deleted, the challenge that says whether a game is new or continued, and the games of another tab that stop instead of ending (row S16); revised on 2026-12-15 for the owner decisions R10 to R12 of 2026-12-14 (row 10): the help level of each player and of each move in row D16, W-CONSENT and W-DETAILS; revised again on 2026-12-15 for the IP address in a game of three people: a guest's address also reaches the co-guest, whom the host chose (rows D5 and D10, [Controls](#controls), rows S7 and S8, W-CONSENT, W-DETAILS and W-IP); revised a third time on 2026-12-15 so that the texts name every other player of a game of three people, not one: row R16, row D16, the bullets on encryption and on move help in W-CONSENT, the lines on STUN, TURN and the other players in W-DETAILS, and the paragraph after the table of W-RELAY-BUSY; revised a fourth time on 2026-12-15 against the code: the IP pseudonym and the presence token that a room record of the WebSocket relay keeps without a time limit (rows D3, D4 and D18, [IP addresses are personal data](#ip-addresses-are-personal-data), the bullet "Rights", and W-DETAILS), and "Play directly this time", which in a game of three people acts on both connections (the paragraph after the table of W-RELAY-BUSY); revised on 2026-12-16 after the code fixes of 2026-12-15: the retention alarm of commit `d8eebe6` bounds the IP pseudonym of a room's opener, the room record and the TURN credentials (rows D3, D4, D17 and D18, [IP addresses are personal data](#ip-addresses-are-personal-data), the bullet "Rights", and W-DETAILS), "Play directly this time" acts on one connection since commit `f3698a1` (the paragraph after the table of W-RELAY-BUSY), and row D16 says when the sweep of saved games runs (commit `bbc9d69`); revised on 2026-12-18 for the owner's answer on the owner tag of an invite mailbox: rows D3 and D6 and [IP addresses are personal data](#ip-addresses-are-personal-data) now say what the tag is, how long it is kept, and that the owner keeps it as a handle that identifies no person. The consent version stays 1 and the text revision 0, because no consent text has been released; the [privacy notice page](../online-privacy-page.md) records the date; revised on 2026-12-19 for the owner's decision on the same tag, built in commit `149dccd`: the DO computes it under a random key that it makes, rotates after 49 hours and deletes when no live mailbox needs it, so `RL_PEPPER` alone no longer gives the tag of an address (rows D3 and D6, [IP addresses are personal data](#ip-addresses-are-personal-data)). The consent version and the text revision stay as they are, for the same reason; revised again on 2026-12-19 for the owner's decision on the host: a Cloudflare Worker with static assets serves the network version, so the page load itself sends the visitor's IP address to Cloudflare before any opt-in (row D1, [Who is responsible](#who-is-responsible), open question 2, [Consequences](#consequences), "Before public launch", row 5 of the layer-3 outline, and lawyer point L11); revised on 2026-12-26 before the launch, with the consent version and the text revision unchanged for the same reason: three owner decisions (row 11: launch without a lawyer's check, the host names, the contact address); what Cloudflare and the operator record about requests (rows D1 and D11, [Who is responsible](#who-is-responsible), W-DETAILS, "How long", [Consequences](#consequences)); no 60-second bound for the rate-limit counters, because no Cloudflare source confirms it (row D3, [IP addresses are personal data](#ip-addresses-are-personal-data), the bullet "Rights", W-DETAILS); the check of Cloudflare's DPF listing ([Transfers outside the EU](#transfers-outside-the-eu)); "about 5 minutes" instead of "at the latest 5 minutes" for the address of a relay room's opener, because an alarm runs at or after its time, and the one location of the game server (W-DETAILS); what Cloudflare can add to the page ([Consequences](#consequences), "Additions of Cloudflare to the page"); and three more owner decisions of the same day (row 12: the label of the link to layer 3, the purposes for which the operator looks at what Cloudflare shows, no privacy notice in the offline build); corrected on 2026-12-27: in relay mode `ws` the other player sees an address of Cloudflare, not "no address at all" ([Controls](#controls), open question 13); revised on 2026-12-27 for the links to layer 3: the footer of the join page, and the link below the buttons of layer 1, W-CHANGE and W-IOS (row R2, [Labels of the controls](#labels-of-the-controls), W-IOS, [Notes for phase P6](#notes-for-phase-p6)); revised again on 2026-12-27 after two code changes of that day: the second sentence of W-RELAY speaks of the current game only, and the app shows it only if no session of that game can have sent the address (row S9, [W-RELAY](#w-relay-and-w-relay-busy-the-relay)), and the start dialog "New game" links to the lobby and to layer 3 (rows R2, S1 and S3, [Labels of the controls](#labels-of-the-controls), [Notes for phase P6](#notes-for-phase-p6))
- **Decided by:** proposed; not yet accepted by the project owner
- **Code:** none yet. Phase P6 builds the screens and settings, phase P8 the privacy notice page, phases P3 and P7 the server settings that this design relies on ([phases](#terms)).

**TL;DR:** This architecture decision record (ADR) designs how the opt-in online mode informs players, asks for their consent and lets them control their data. It is research and design, not legal advice. The online mode sends each player's Internet Protocol (IP) address to Cloudflare. Cloudflare is a company of the United States of America (USA, also US) with a worldwide network. Unless the player hides it, the other player's app receives it too, in the setup messages of each game. Game content is end-to-end encrypted. The legal minimum for the operator, a private person in Germany, is: a privacy notice with the items of Article 13 of the General Data Protection Regulation (GDPR); a legal basis for each purpose; Cloudflare's data processing addendum, which is part of its self-serve terms; a basis for the transfer to the USA, on 2026-12-06 the EU-US Data Privacy Framework (DPF) with standard contractual clauses as fallback; probably name and address on the site; a short record of processing; and a breach procedure. Storing keys and contacts on the device most likely needs no separate consent under § 25 of the German Telekommunikation-Digitale-Dienste-Datenschutz-Gesetz (TDDDG) (inferred; [Storage on the device](#storage-on-the-device), lawyer point L7). We propose consent as the legal basis of the online mode and legitimate interest for abuse protection. The design follows the guidance of the European Data Protection Board (EDPB), the French and British regulators, and usability research. Its one consent screen appears only when the user opens an online feature. The app starts offline at every page load and in every new tab, also after the user has consented; it goes online only when the user taps "Go online", each time (owner decision D8 of 2026-12-08). The screen has two equal buttons and a highlighted warning that data may leave the user's country and the EU. Details are one tap away, and the full notice has its own page. Before the first game with each contact, a notice offers "Hide my IP address", which routes the game through Cloudflare's relay. Online mode turns off with one tap; "Delete all online data" and "Reset online identity" remove local data. The app asks again when the user turns the online mode on after turning it off, and after a material change of the consent text; never for a typo or a new translation. Draft UI texts in English and German and an outline of the privacy notice page are included. Three uncertainties weigh most: the pending appeal against the DPF (case C-703/25 P); Cloudflare's unpublished retention of IP addresses; and whether a free hobby app is an "information society service". The last point decides whether the GDPR's child-consent rule and the Digital Services Act apply.

## Contents

- [Not legal advice](#not-legal-advice)
- [Terms](#terms)
- [Owner decisions this ADR builds on](#owner-decisions-this-adr-builds-on)
- [Context](#context)
- [Data inventory](#data-inventory)
- [Legal analysis](#legal-analysis)
- [Required by law](#required-by-law)
- [Recommended practice](#recommended-practice)
- [Decision](#decision)
- [Consent and control design](#consent-and-control-design)
- [Draft UI texts](#draft-ui-texts)
- [Outline of the privacy notice page](#outline-of-the-privacy-notice-page)
- [Where this ADR departs from the plan](#where-this-adr-departs-from-the-plan)
- [Consequences](#consequences)
- [Alternatives](#alternatives)
- [Points for a lawyer](#points-for-a-lawyer)
- [Open questions for the owner](#open-questions-for-the-owner)
- [When to revisit](#when-to-revisit)
- [Sources](#sources)

## Not legal advice

This ADR is research and design by a software project, not legal advice. Nobody with legal training wrote or checked it. It reads laws, court decisions and regulator guidance as an engineer reads a specification. It marks every application of a rule to this app as inferred. Where the answer depends on a fact that this ADR could not verify, the text says so.

The scope is the opt-in online mode and, because it shares the privacy notice, the static app itself. The operator is a private person in Germany who publishes a free hobby and demo app. Users may live anywhere and may be minors.

This ADR recommends that a lawyer check at least points L1 to L6 of [Points for a lawyer](#points-for-a-lawyer) before the online mode goes public. On 2026-12-26 the owner decided to go live without that check and accepts the risk ([owner decisions](#owner-decisions-this-adr-builds-on), row 11). The decision answers none of the points: each stays open until a lawyer has checked it.

## Terms

- **Operator:** the private person who publishes the app and runs the signalling server. Under the GDPR the operator is the controller.
- **Owner:** the project owner, who approved the plan, made the [owner decisions](#owner-decisions-this-adr-builds-on) and decides this ADR's [open questions](#open-questions-for-the-owner). In this project the owner and the operator are the same person; the ADR says "owner" for project decisions and "operator" for legal duties.
- **Row and text IDs:** D1 to D18 are rows of the [Data inventory](#data-inventory), R1 to R20 of [Required by law](#required-by-law), B1 to B15 of [Recommended practice](#recommended-practice), S1 to S21, S2b and S3b of [What the app shows when](#what-the-app-shows-when), and L1 to L12 of [Points for a lawyer](#points-for-a-lawyer). The owner decisions R1 to R9 of 2026-12-10 and R10 to R12 of 2026-12-14 ([owner decisions](#owner-decisions-this-adr-builds-on), rows 9 and 10) share the letter R with the rows of Required by law; this ADR always writes them with the words "owner decision", as in "owner decision R4", and a bare R-number names a row of Required by law. A D-number after "ADR 0006", as in "ADR 0006, Decision, row D9", names a row of the Decision table of [ADR 0006](0006-online-crypto-suite-and-threat-model.md#decision), not a row of this ADR's Data inventory. IDs that start with W- (W-CONSENT, W-DETAILS, W-GLOBAL, W-IP, W-RELAY, W-RELAY-BUSY, W-OFF, W-RESET, W-AGE, W-IOS, W-CHANGE, W-TAB, W-WAIT, W-ENDED, W-CHALLENGE, W-DELETE-CONTACT, W-GAMES) name the texts of [Draft UI texts](#draft-ui-texts).
- **Placeholders:** angle brackets mark values that the owner fills in outside the repository. They are `<operator name>`, `<postal address>` and `<contact address>` ([open question 3](#open-questions-for-the-owner)); `<app origin>`, the web address that serves the app with the online mode ([open question 2](#open-questions-for-the-owner)); and `<supervisory authority>` ([open question 4](#open-questions-for-the-owner)).
- **The plan:** the owner's planning document for the online mode, of 2026-12-06. It lies outside the repository. This ADR uses only the passages that it quotes: [Context](#context) quotes its sections "Opt-in" and "Verification", and row [R14](#required-by-law) quotes its section "P7 provisioning". Row D10 rests on the third bullet of Context, item 2.
- **v1:** the first released version of the online mode, which [owner decision 6](#owner-decisions-this-adr-builds-on) calls "the first versions". It is not consent version 1 ([Consent record and versioning](#consent-record-and-versioning)) and not version 1 of the wire protocol of the [P3 spec][spec-p3].
- **The first tests:** the test period that owner decision 6 names. It ends when two things have happened: the hallway test of [B7](#recommended-practice) is done, and the online mode has run on the Cloudflare edge for four weeks after the first deployment of phase P7. The four weeks are a guess under owner decision 6. Delegated decision 6b (no EU-only promise) is reviewed earlier: for it, the first tests are the first deployments on the Cloudflare edge in phase P7, as the [signal README][signal-readme], section "Decision: jurisdiction of the Durable Object", says, because these deployments show whether the free plan accepts the jurisdiction `eu`.
- **Phases P1 to P8:** the build steps of the plan. P1 is the crypto module in `web/src/online/crypto/` ([P1 spec](../plans/2026-12-06-online-crypto.spec.md)). P2 is the contact store and the invite link or QR code. P3 is the signalling Worker in `signal/` ([P3 spec][spec-p3]). P4 is the WebRTC transport, P5 the game integration. P6 is the user interface of the online mode: consent, settings, contacts, invites, lobby, challenges and connection status. P7 provisions the Worker, the domain and the WAF rate-limiting rule on Cloudflare from the owner's infrastructure repository, outside this repository. P8 writes the documentation, including the privacy notice.
- **Screens of the online mode:** phase P6 builds them; none exists yet. The *lobby* shows the online contacts and their challenges. The *contact page* shows one contact and its settings. The *challenge screen* opens when a player challenges a contact or accepts a challenge. The *join page* opens from an invite link.
- **WAF rate-limiting rule:** the one rule of Cloudflare's Web Application Firewall (WAF) that the free plan allows. It counts requests per IP address and blocks a source that sends too many, before the request reaches the Worker ([ADR 0005, Cloudflare: limits and prices](0005-signalling-hosting-cloudflare-vs-ionos.md#cloudflare-limits-and-prices)). The UI texts call it "the firewall". It is not the same as the *rate-limit bindings*: the Workers Rate Limiting API, configured as `ratelimits` in `signal/wrangler.jsonc`, which the Worker's own code calls with the IP pseudonym after the request has passed the WAF ([P3 spec][spec-p3], "Rate limits").
- **IP pseudonym:** a 16-byte keyed hash of the IP address, which the Worker computes with the secret key `RL_PEPPER` and uses instead of the address for its rate limits (D3; [P3 spec][spec-p3], "Terms").
- **Controller, processor, recipient:** GDPR Article 4(7) to (9). The controller decides why and how personal data are processed. A processor processes them on the controller's behalf. A recipient is anyone to whom data are disclosed.
- **EEA, third country:** the European Economic Area (EEA) is the European Union (EU) plus Iceland, Liechtenstein and Norway. A third country is any country outside it. The UI texts say "outside the EU" as the plain-language form.
- **Adequacy decision, DPF:** a decision of the European Commission under GDPR Article 45 that a third country protects personal data adequately. For the USA it is Decision (EU) 2023/1795 of 2023-07-10, which covers US companies certified under the EU-US Data Privacy Framework (DPF).
- **SCC:** standard contractual clauses (SCC), the model contract of Commission Implementing Decision (EU) 2021/914 for transfers to third countries.
- **Transfer impact assessment:** the exporter's documented check, made before it relies on the SCC, whether the law of the destination country lets the importer keep the clauses. The duty comes from the CJEU judgment *Schrems II* (C-311/18) and EDPB Recommendations 01/2020; this ADR did not read either (unknown).
- **WP260 rev.01:** the Guidelines on transparency of the Article 29 Working Party (WP29), the body of the national data protection authorities before the EDPB existed, last revised 2018-04-11 ([WP260][wp260]).
- **DPA:** Cloudflare's Data Processing Addendum (DPA), the processor contract under GDPR Article 28.
- **ISS:** information society service (ISS): "any service normally provided for remuneration, at a distance, by electronic means and at the individual request of a recipient of services" (Directive (EU) 2015/1535, quoted in EDPB Guidelines 05/2020, footnote 62).
- **CJEU:** the Court of Justice of the European Union (CJEU). Its General Court decides at first instance; appeals go to the Court of Justice.
- **IP address:** the Internet Protocol address of a device. A *public* IP address is what servers and other players see. It often reveals the region or city and the internet provider (inferred; not measured for this ADR). A *local* address is the address inside a home network. In WebRTC connection data, browsers replace local addresses with a random name in the form `<random>.local`. The technique is called multicast Domain Name System (mDNS); this ADR did not re-verify which browsers use it.
- **Signalling server, STUN, TURN, relay:** as defined in [ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md#terms). The signalling server is a Cloudflare Worker with a Durable Object (DO). STUN (Session Traversal Utilities for NAT, where NAT is network address translation) tells a browser its public address. TURN (Traversal Using Relays around NAT) relays traffic when no direct path works. *Relay* in this ADR means the relay that the service's relay mode chooses: Cloudflare's TURN service in mode `turn`, or the signalling server itself, which passes the encrypted game messages between the two players, in mode `ws` ([P3 spec][spec-p3], "Relay mode and the WebSocket relay"). Mode `both` offers both. Since the owner decision R1 of 2026-12-10 the service runs in mode `ws` ([ADR 0008](0008-relay-mode-websocket-default.md)); the operator can switch it back to `turn` or `both` (ADR 0008, "When to switch back"). The texts for users call either "the Cloudflare server". ICE and SDP come from WebRTC and are defined in [ADR 0006, Terms](0006-online-crypto-suite-and-threat-model.md#terms): ICE (Interactive Connectivity Establishment) finds the network path between the two browsers and reports its progress in `RTCPeerConnection.iceConnectionState`, whose value `failed` means that no path works; an *ICE restart* searches a new path inside an existing connection; SDP (Session Description Protocol) describes the connection that a browser offers. `turn` is the client's request to the signalling server for TURN credentials ([P3 spec][spec-p3], "Client to server").
- **Direct path, relay path:** on a direct path the two browsers exchange packets with each other, so each sees the other's public IP address. On a relay path in mode `ws`, the default since 2026-12-10, both apps send their end-to-end encrypted game records over their signalling connections, and the signalling server passes each record to the other app without being able to read it. On a relay path in mode `turn`, both send their packets to Cloudflare's TURN server. Either way Cloudflare sees both addresses. Before either path exists, each app sends the other its connection candidates in the encrypted setup messages (D5). A candidate contains the player's public IP address unless that player hides it, so the other player's app learns the address also when the game then runs over the relay ([ADR 0006, Residual risks][adr6-risks], item 2: the setup messages "carry SDP and ICE candidates with IP addresses"). Only "Hide my IP address" keeps the address out of the candidates: in mode `ws` the app then creates no peer connection and sends no candidates at all, and in mode `turn` it uses WebRTC `iceTransportPolicy: 'relay'`.
- **Relay fallback:** when neither player hides the IP address, the app asks the signalling server for the relay only after the first path attempt has failed: in mode `ws`, the default, a room of the WebSocket relay, into which the session moves; in mode `turn`, TURN credentials for the ICE restart of [ADR 0006, Signalling blobs](0006-online-crypto-suite-and-threat-model.md#signalling-blobs) ("the plan's TURN fallback after about 8 s"). Only the initiator of the game asks, so one relay pass serves the game ([P4 spec](../plans/2026-12-08-online-transport.spec.md), "Path: direct first, relay fallback, relay only"; decided by delegation on 2026-12-08, revisit after the first tests). So only a game that uses the relay uses a credential of the daily budget, or in mode `ws` a room.
- **Contact, pairing, pending pairing, SAS, presence, invite, mailbox, fingerprint, bundle, pair secret, installation secret:** as defined in [ADR 0006](0006-online-crypto-suite-and-threat-model.md#terms). A contact is a person the player paired with by Quick Response (QR) code or invite link. The short authentication string (SAS) is the 6-digit code that both people compare during pairing. A pending pairing is a pairing whose code comparison has not finished. The mailbox is the server-side store of the encrypted pairing messages (D6). The fingerprint identifies a contact's public key bundle. The pair secret is shared by two contacts. The installation secret is 32 random bytes per installation, created when the user turns the online mode on; the padding tokens and the daily connection ID derive from it.
- **Presence token, padding token, connection ID:** a presence token is a value that both contacts of a pair compute for each UTC day; its length does not matter for this ADR. A client subscribes to the tokens of its contacts on the signalling server, and the server tells two connections on one token about each other. Padding tokens are extra tokens that fill the set up to a multiple of 8, so that the server does not learn the exact number of contacts. The connection ID is a 16-byte value per installation and UTC day. All three are defined in [ADR 0006, Pair keys and presence tokens](0006-online-crypto-suite-and-threat-model.md#pair-keys-and-presence-tokens).
- **Online mode:** the opt-in feature in which people play each other over WebRTC. It is not the **server engines build**, the Vaadin Hilla app (Gradle module `app`) that adds engines that run on a server; until 2026-12-19 [the web UI](../web-ui.md#the-two-modes) called that build the "online mode" and the About page of the app the "online build".
- **Network build, network version:** the build of the static app with the online mode, served at `<app origin>` (owner's terms of 2026-12-19; [the web UI](../web-ui.md#the-two-modes), "The two modes"). The **offline build** on GitHub Pages has no online mode.
- **Layer 1, 2, 3:** the three levels of information of this design: the short consent screen (layer 1), the details that expand from it (layer 2), and the full privacy notice page (layer 3).
- **Just-in-time notice:** a short notice shown when a data use starts, for example before the first game with a contact.
- **Consent record:** a small entry on the device that stores which version of the consent text the user accepted, in which language and when.
- **Consent version, material change:** the consent version is a whole number that grows by one with every material change of the consent text. A material change is defined in [Consent record and versioning](#consent-record-and-versioning).
- **Certainty labels:** *read* means that this ADR read the cited source on 2026-12-06; *inferred* means derived from read facts, which the text names; *unknown* means that only a secondary source reports it, or that nobody checked.
- **Grade 8:** the reading level of the eighth school year in the USA, roughly age 13 to 14. It is the target of the UI texts. [Draft UI texts](#draft-ui-texts) gives the one measurement made.

## Owner decisions this ADR builds on

On 2026-12-06 the owner answered the open questions of [ADR 0004](0004-signalling-worker-language.md), [ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md#decided-items) and [ADR 0006](0006-online-crypto-suite-and-threat-model.md#decided-items). The table below is this ADR's record of the answers it relies on; the "Decided items" sections of ADRs 0005 and 0006 and the status line of ADR 0004 record the same answers for their topics. Decisions 1 to 6 are the owner's own; rows 8 and 9 record owner decisions of 2026-12-09 and 2026-12-10; row 7 records an owner decision of 2026-12-08, which the transport spec calls D8 ([P4 spec](../plans/2026-12-08-online-transport.spec.md), "Terms"); rows 11 and 12 record owner decisions of 2026-12-26. The rows marked *delegated* are the guesses that decision 6 asks for; each is **decided by delegation 2026-12-06, revisit after the first tests** ([Terms](#terms), the first tests).

| # | Decision | Kind | Where this ADR uses it |
|---|---|---|---|
| 1 | Use Cloudflare (ADR 0005, option 1). Add a clear warning for global, non-local and especially non-EU processing. | owner | [Data inventory](#data-inventory); warning texts W-GLOBAL |
| 2 | Research what is legally required and what is best practice, also for usability: the user stays in control without being overwhelmed and can still decide well informed. | owner | the whole ADR |
| 3 | Losing old settings is fine (the app is a demo); the online mode ships from an origin of its own ([ADR 0006, Decided items](0006-online-crypto-suite-and-threat-model.md#decided-items), item 1). | owner | [D1](#data-inventory); [open question 2](#open-questions-for-the-owner) |
| 4 | The SAS comparison is required for every pairing; no skipping, no "verified" badge. | owner | [What the app shows when](#what-the-app-shows-when), row S6 |
| 5 | The audit status of the crypto libraries `@noble/post-quantum` and `@noble/curves` is accepted as is ([ADR 0006, Residual risks][adr6-risks], item 4). | owner | not used here |
| 6 | For every other open question: make a good guess and test it in the first versions. Rows 6a to 6g are the guesses that this ADR relies on; items 3 and 4 of [ADR 0005, Decided items](0005-signalling-hosting-cloudflare-vs-ionos.md#decided-items) (the monthly TURN cost at which the owner compares IONOS again, and a separate server if IONOS ever comes back) are guesses under the same decision and are recorded only there. | owner | rows 6a to 6g; the hallway test of [B7](#recommended-practice); [When to revisit](#when-to-revisit) |
| 6a | Workers Free plan to start; move to Workers Paid when a free daily limit runs out, that is, when requests fail until 00:00 UTC. The daily budget of TURN credentials bounds the number of relays, not the bytes, so the TURN charge has no confirmed bound; the cost alarm and the kill switch of phase P7 watch it ([ADR 0005, Decided items](0005-signalling-hosting-cloudflare-vs-ionos.md#decided-items), item 5; [Requirements for P7](0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), condition 2). | delegated | cost of "Hide my IP address" ([Controls](#controls)) |
| 6b | No EU-only promise. | delegated | warning texts; [Alternatives](#alternatives) |
| 6c | No app lock and no key passphrase in v1. | delegated | backup notice in layer 2 |
| 6d | iOS: recommend the Home Screen install and show a warning in a Safari tab. | delegated | row S2; text W-IOS |
| 6e | The TURN limits of phase P3, a shared daily budget of credentials and at most 5 credentials a minute per IP address ([P3 spec][spec-p3], "TURN credentials" and "Rate limits"), plus a cost alarm and a kill switch in phase P7 ([ADR 0005, Decided items](0005-signalling-hosting-cloudflare-vs-ionos.md#decided-items), item 6). The budget was 1,000 on 2026-12-06; the owner lowered it to 200 on 2026-12-07, until the cost alarm and the kill switch exist ([review plan of 2026-12-07](../plans/2026-12-07-online-mode-next-waves.review.md), "Decisions you can change"), and confirmed 200 for every document on 2026-12-08. | delegated; the number 200: owner | [Controls](#controls) |
| 6f | Backups are not protected; the consent text carries a notice, and the app offers "reset online identity". | delegated | layer 2; texts W-RESET |
| 6g | The crypto parameters stay as ADR 0006 proposed them ([ADR 0006, Decided items](0006-online-crypto-suite-and-threat-model.md#decided-items), items 4, 5 and 7). | delegated | not used here |
| 7 | Decision D8 of 2026-12-08: "Offline is the default, and only an explicit extra click enables online at every app start." The consent stays a stored, versioned record but never switches the online mode on by itself. At every page load and in every new tab the app starts offline: it calls no network constructor and sends no request until the user taps "Go online" or its equivalent in the lobby, each time. Within one running session a dropped connection may reconnect by itself, with a bounded backoff; leaving the online mode or reloading the page returns to offline. There is no "remember my choice" for going online. | owner, 2026-12-08 | [Design rules](#design-rules), rule 2; [Controls](#controls); rows S1, S3, S3b and S13 to S16; [What the app never does](#what-the-app-never-does), item 13; W-CONSENT, W-DETAILS, W-OFF and W-TAB |
| 8 | Decisions D9 to D12 of 2026-12-09 ([P3 spec][spec-p3], "Changes of 2026-12-09"). D9: at most 10 new TURN credentials in any 600 s for the whole service, and a revoke of a credential when its pair has gone. D10: "a connect delay is ALWAYS present and a fixed element of the UI (the UI shows a waiting step with the remaining time)"; the delay grows when many players connect. D11: connections with traffic beyond what a game needs, and those idle for long, are ended; "reconnect is a fixed element of the UI (a manual button; automatic reconnect only inside a running session as D8 allows)". D12: a WebSocket relay through the signalling server as an alternative to TURN, chosen by a service setting (`turn`, `ws` or `both`); the committed default was `turn` until the owner decided, which the owner did on 2026-12-10 (row 9) | owner, 2026-12-09 | rows D7, D9, D16 to D18; [Controls](#controls); rows S10, S13, S17 and S18; W-DETAILS, W-RELAY-BUSY, W-WAIT and W-ENDED; [What the app never does](#what-the-app-never-does), item 13 |
| 9 | Decision R1 of 2026-12-10: "the relay mode default is ws (the WebSocket relay through the signalling Durable Object)". A relayed game now travels as end-to-end encrypted records through the signalling server, and the service issues no TURN credential ([ADR 0008](0008-relay-mode-websocket-default.md)) | owner, 2026-12-10 | [Terms](#terms), "Signalling server, STUN, TURN, relay" and "Direct path, relay path"; rows D9, D16 and D18; [Controls](#controls); row S10; B8; W-DETAILS; [Alternatives](#alternatives); [open question 12](#open-questions-for-the-owner) |
| 10 | Decisions R2 to R9 of 2026-12-10 on online games ([P5 spec](../plans/2026-12-10-online-game.spec.md), "Terms"). R2: the answer button of a challenge says "Accept". R3: a challenge expires counted from its arrival. R4: an online game is also written into the page address as its moves; the address never holds an identity, a key or an address; any position can be continued with other seats. R5: a challenge says clearly whether the game is new or continued, and a continued one shows the position and the move number; after a reload the board returns from the address, and only a click connects again. R6: deleting a contact asks whether the games with that contact are deleted too. R7: a move is allowed during an ICE restart, and row S16 follows the P5 spec: the games of the other tab stop and can be resumed. R8: finished games keep all their moves for a while, as long as there is space, each available as a link; the player can delete any. R9: no engine hints, guides or "Explain this position" during a live game against a person; replaced by R10 on 2026-12-14. Decisions R10 to R12 of 2026-12-14 on move help ([help spec](../plans/2026-12-14-online-help-and-three-players.spec.md), "Terms"). R10: move help is allowed in online games. R11: in a three-player online game, one player may optionally be an artificial intelligence (AI), in German künstliche Intelligenz (KI). R12: the other players see which help a player uses: none, targets or AI. The help spec adds that each move carries the help level in force since the player's previous move | owner, 2026-12-10; R10 to R12: owner, 2026-12-14 | rows D14 and D16; [Controls](#controls), rows "Delete contact", "Saved games" and "Reset online identity"; rows S16, S19 to S21; W-DETAILS, "On this device"; W-OFF; W-TAB, line 3; W-CHALLENGE, W-DELETE-CONTACT and W-GAMES. R10 and R12 change data: the help level of each player and of each move goes to the other player and stays with the saved game (row D16; W-CONSENT; W-DETAILS, "What goes where" and "On this device"). R7 changes nothing else here, because it concerns play, not data; R11 concerns games of three players, of which this ADR so far covers only the IP address: in a game of three people it also reaches the co-guest ([Controls](#controls), "The IP address in a game of three people") |
| 11 | Decisions of 2026-12-26 for the launch. **No lawyer first:** the online mode goes live without a lawyer's check of points L1 to L6; the owner, who is also the operator, accepts the risk. **Host names:** the owner chose the two host names, one for the app Worker (`<app origin>`) and one for the signalling Worker (`<signal host>` in the [runbook](../online-deploy-runbook.md)), both in the operator's own zone; as every host name, they stay out of this repository ([Operator identification](#operator-identification)). **Contact address:** like the operator's name and postal address, it reaches the notice and the imprint through the values file ([open question 3](#open-questions-for-the-owner)), never through this repository | owner, 2026-12-26 | [Not legal advice](#not-legal-advice); [Consequences](#consequences), "Before public launch"; [Points for a lawyer](#points-for-a-lawyer); [open questions](#open-questions-for-the-owner) 2, 3 and 8 |
| 12 | Further decisions of 2026-12-26. **Label:** the link to layer 3 in the footer says "Privacy notice and imprint", in German "Datenschutz und Impressum", because layer 3 holds the imprint (heading 16) and no other link named it. **What Cloudflare shows:** the owner does not want IP addresses and collects none. The operator looks at what Cloudflare shows only to investigate a fault or a case of abuse. One purpose was added to the owner's sentence: to answer a person who asks about their own data, because heading 10 of layer 3 promises that answer. **No notice in the offline build:** the offline build on GitHub Pages gets no privacy notice and no imprint; the owner's reason is that it is offline. The known consequence: GitHub receives the IP address of every visitor (row D1), and R18 and R19 are not met there | owner, 2026-12-26 | [Labels of the controls](#labels-of-the-controls); rows D11 and D12; W-DETAILS, "Why, and on what legal basis"; R18 and R19; the [outline](#outline-of-the-privacy-notice-page) of layer 3; [Consequences](#consequences), "The operator and IP addresses" and "The static app" |

## Context

The browser app plays locally. The online mode is an opt-in addition: two players, later three, play each other over WebRTC. A Cloudflare Worker only sets up the session; contacts exchange keys out of band; there are no accounts ([ADR 0006](0006-online-crypto-suite-and-threat-model.md#context)). The plan for the online mode ([Terms](#terms)) already fixes four things for consent in its section "Opt-in":

1. Without consent the app sends no network request to the Worker. An end-to-end test in the plan's section "Verification" checks this: "without consent, zero requests to the Worker origin".
2. The consent dialog says three things, the *plan's three bullets*: data go over the internet, also outside the EU (Cloudflare is a US company with a global network, and TURN cannot be pinned to the EU); at least the IP address is processed and "may be stored (logs, rate limits)"; on a direct connection the other player sees the IP address.
3. The consent is versioned, and the user can withdraw it.
4. Withdrawal deletes keys, contacts and the invite mailbox: the local data at once, the mailbox on the server when it expires.

The plan left four questions open: which legal basis applies, which texts the law requires, how the app informs without overwhelming, and what the operator must do outside the app. This ADR answers them as far as research without a lawyer can.

## Data inventory

This chapter lists who receives which data, where, for how long and why. It also serves as the core of the record of processing that [R13](#required-by-law) asks for.

```mermaid
flowchart LR
  A["Player A's browser"] -->|"app files"| H["Host of the app (Cloudflare Worker)"]
  A -->|"WebSocket"| W["Cloudflare Worker and Durable Object"]
  B["Player B's browser"] -->|"WebSocket"| W
  A -->|"STUN"| S["Cloudflare STUN"]
  A <-->|"direct path"| B
  A <-->|"relay path"| T["Cloudflare TURN"]
  A <-.->|"relayed game, mode ws"| W
  W <-.->|"relayed game, mode ws"| B
  T <--> B
```

Every arrow carries the IP address of the browser that sends. An arrow to Cloudflare can end in any country. The Worker, STUN and TURN answer from the Cloudflare location nearest the player; the Durable Object runs in one location that Cloudflare chooses (D4).

| # | Data | Who receives it | Where | How long | Why | Proposed legal basis | Source, certainty |
|---|---|---|---|---|---|---|---|
| D1 | App files: IP address, browser type, requested page, time | the host of `<app origin>`: since the owner's decision of 2026-12-19 Cloudflare, which serves the network version from a Worker with static assets, at every page load and before any opt-in. The offline build on GitHub Pages: GitHub | Cloudflare: the location nearest the visitor, anywhere in the world (inferred from D2); GitHub: location not checked | Cloudflare: no fixed period documented for its own records of page loads. The app Worker writes no Workers Logs: requests for static assets start no Worker code, and its observability setting is off (D11 has the reservations). The operator sees a sample of the page loads for up to 31 days (D11). GitHub logs the visitor's IP address "for security purposes", no period stated | deliver the app | Art. 6(1)(f), the operator's interest in serving the app; Cloudflare and GitHub decide on their own security logs | [GitHub Pages][gh-pages]: read. Cloudflare as host: owner decision of 2026-12-19. Workers Logs: [Workers Logs][cf-workers-logs], read 2026-12-26 (requests for static assets "do not invoke your Worker and do not generate Worker logs"). Roles: inferred. Cloudflare's own retention: no period found in its documents (2026-12-26) |
| D2 | Signalling connection: IP address, port, encryption handshake data, browser type, `Origin` header, time | Cloudflare, as processor | the Cloudflare location nearest the player, anywhere in the world | the Worker holds the IP address in memory only to compute the pseudonym and stores it nowhere; the operator sees a sample of the connection requests for up to 31 days (D11); Cloudflare's own retention is not published | find contacts, relay setup messages | consent, Art. 6(1)(a) | [P3 spec][spec-p3], "Privacy constraints": read. Cloudflare retention: unknown |
| D3 | IP pseudonym (a 16-byte keyed hash of the IP address) and rate-limit counters | the Worker | Worker and DO memory; the WebSocket attachment of each connection; the rate-limit bindings (see [Terms](#terms), WAF rate-limiting rule); since 2026-12-16 also DO storage, as an owner tag in each invite mailbox (D6), and since 2026-12-19 with the keys of these tags in the same storage | in DO memory and in the attachments until the platform has ended the last connection from that IP address. A connection that the server closed ends only when the browser answers the close or Cloudflare gives up on it, which can take longer; phase P7 measures how long ([Consequences](#consequences), "Checks on the edge", check P7-3). The rate-limit bindings count per pseudonym in windows of 60 s. How long they keep the pseudonym after the last request that they counted for it is unknown: no Cloudflare source says that a counter ends with its window (checked on 2026-12-26). They also count an upgrade that the connect limit refuses ([P3 spec][spec-p3], "Privacy constraints", Limits), so they hold the pseudonym of a refused address although no connection lives. In relay mode `ws` (the default, row 9) or `both`, the room record of a pair's token (D18) also holds, in DO memory, the pseudonym of the connection that opened the room or last renewed it, and keeps it after that connection has ended. Since commit `d8eebe6` of 2026-12-15 the DO clears it once the room is over (`now >= expiry`): an alarm of the DO runs at the latest 300 s after the room's expiry (`RETENTION_SLACK_MS`), and every alarm run clears every opener whose room is over. A room expires at most 7,200 s after it was opened or renewed, so the pseudonym stays at most 7,500 s after the last opening or renewal, plus the delay with which the platform runs the alarm, which is not measured. Arming the alarm is best effort: if the storage call fails, the next room, credential or mailbox alarm arms it. The pseudonym goes earlier when the DO leaves memory (an eviction after a time without frames and upgrades, a restart or a deploy), when a later `room.open` on the same token replaces the record after the room has expired or when less than 30 minutes of it are left, or when the table holds 10,000 records and a new room needs a place. After a wake-up the pseudonym is gone, because no attachment carries it. The P3 spec, "Privacy constraints", Limits, names only the connection and the rate-limit bindings as places of the pseudonym; this field outlasts the connection, by the bound above. **Owner tag (since commit `fc93a23` of 2026-12-16; text corrected on 2026-12-18; random key since commit `149dccd` of 2026-12-19, the owner's decision of that day):** each invite mailbox row in DO storage holds a short handle: the first 8 bytes of `HMAC-SHA-256(K, pseudonym)`, computed from the IP pseudonym of the connection that wrote the offer. K is a key of 32 random bytes that the DO makes itself with `crypto.getRandomValues`. No secret goes into it, `RL_PEPPER` included, and no frame, error text or log carries it. The DO keeps K in one row of the table `owner_keys` in its storage. The Worker uses the tag only to refuse a 21st live mailbox of one address ([P3 spec][spec-p3], "Invite mailbox", check 3). The row holds neither the IP address nor the pseudonym, and neither can be computed back from the 8 bytes. The handle lives as long as its row: the mailbox expires 48 hours after its offer, and the clean-up deletes the row at most 1 hour later, so at most 49 hours (D6). **Key life:** the DO makes K at the first offer. At the first offer after K has reached the age of 49 hours, the DO makes a new current key and keeps the old one as the previous key. So at most two keys exist, and one key makes the tags of new offers for at most 49 hours. The cap counts the live rows of an address under both keys. The clean-up alarm deletes the previous key at its first run after no live row carries a tag made under it, and both keys at its first run after no live row remains. That run comes at most 1 hour after the expiry of the last such row, also when that row was deleted before its expiry. So a key exists at most 98 hours after the DO made it: 49 hours of use, then up to 48 hours until the last row under it expires, then up to 1 hour until the alarm runs. Cloudflare's point-in-time recovery can restore tags and keys for 30 days more, as every mailbox row, and a restored copy can hold a tag together with the key that made it. The owner keeps the tag and treats it as a random handle, not as personal data that identifies a person (owner's answer of 2026-12-18: "we store no 'real' PII [personally identifiable information] here, only a random handle"). **What the tag shows:** while one key is in use, one address gets the same tag, so the tags of two mailboxes of that time show whether one address wrote both offers. Across a rotation one address gets a different tag under each key, and for up to 48 hours the table can hold rows of one address under both. **Who can link a tag to an address:** the pseudonym of a guessed IP address needs `RL_PEPPER`, and its tag needs K as well. Whoever holds only `RL_PEPPER` can therefore not compute the tag of a guessed address; until 2026-12-19 that was possible. Whoever holds `RL_PEPPER` and can also read the DO's storage, that is whoever controls the operator's Cloudflare account (through the dashboard, the API or deployed code), gets K and can compute the tag of a guessed address while K exists, and from a restored copy for 30 days more. Whoever can read the storage without `RL_PEPPER` sees only which rows share a tag. Until 2026-12-16 the P3 spec said that the storage holds no value derived from a pseudonym | stop abuse | legitimate interest, Art. 6(1)(f) and Recital 49 | [P3 spec][spec-p3], "Rate limits", and the 60-second periods in `signal/wrangler.jsonc`: read. How long a counter lives: unknown; the [rate limit binding][cf-ratelimit] page, read 2026-12-26, calls the period "the duration of the rate limit window" and does not say when a counter or its key is deleted. The room record: the field `opener`, `roomOpen`, `makeRoomForRecord`, `sweepRetention`, `nextRetention` and `armRetention` in `signal/src/rendezvous.ts` and `RETENTION_SLACK_MS` in `signal/src/limits.ts`, read at commit `d8eebe6`; the eviction "only after a time without frames and upgrades": [P3 spec][spec-p3], "Connect delay". The owner tag and its keys: `ownerKeys`, `tagUnder`, `pruneOwnerKeys` and `alarm` in `signal/src/rendezvous.ts` and `MAILBOX_OWNER_KEY_ROTATE_MS` in `signal/src/limits.ts`, read at commit `845629b`; the tests in `signal/test/workers/mailbox-owner-key.test.ts` |
| D4 | Presence tokens, padding tokens, one connection ID per installation and day in Coordinated Universal Time (UTC), and which tokens share one connection | the Worker | DO memory and WebSocket attachments; the DO runs in one Cloudflare location that Cloudflare chooses; in phase P3 it is not pinned to the EU, and phase P7 tries the jurisdiction `eu` and uses it if the free plan accepts it ([ADR 0005, Requirements for P7](0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), condition 4) | until the connection closes or the server closes it. In relay mode `ws` or `both`, a presence token on which a room was opened stays in DO memory as the key of its room record after its holders have gone, as long as that record lives: at most until the later of 00:00 UTC at the end of its day and the room's expiry (D18) | show online contacts | consent | [P3 spec][spec-p3], [ADR 0006][adr6-who]: read. The room records: `records`, `sweepRetention` and `forgetDeadRecord` in `signal/src/rendezvous.ts`, read at commit `d8eebe6`. Jurisdiction: [signal README][signal-readme], "Decision: jurisdiction of the Durable Object": read |
| D5 | Encrypted setup messages; inside, unreadable for the server, the IP addresses of both players. A game of three people has three pairs, each with its own setup messages | the Worker passes them on; only the two players of the pair can read them | DO memory | not stored | set up the connection | consent | [P3 spec][spec-p3]: read |
| D6 | Invite mailbox: encrypted pairing data, invite ID, expiry time, the hashes of the two capabilities, and since 2026-12-16 the owner tag, an 8-byte handle derived from the IP pseudonym of the connection that wrote the offer; since 2026-12-19 it is made under a random key of the DO, which the same storage keeps (D3) | the Worker | DO storage | all data of one invite expire 48 hours after the first of them was written and are deleted from the database at most 1 hour later, so at most 49 hours. The key of the owner tags is no data of one invite: it stays until no live mailbox carries a tag made under it, at most 98 hours after the DO made it (D3). The inviter's app deletes the mailbox earlier when the pairing fails or its user cancels it; only the inviter's capability `capA` can delete it ([ADR 0006, Abort][adr6-abort]; owner's decision of 2026-12-08). Neither "Delete all online data" nor turning the online mode off deletes a mailbox on the server, because the app sends no request after the user turns the online mode off. **Restore window:** after the deletion, Cloudflare's point-in-time recovery can still restore the whole database of the Durable Object to any moment of the past 30 days. It is on by default for every SQLite-backed Durable Object, and this ADR found no setting that turns it off. So the data stay restorable by whoever controls the operator's Cloudflare account for up to 30 days after their deletion, the keys of the owner tags included, and no Cloudflare source says when the copies are erased for good | pairing | consent | [P3 spec][spec-p3], "Invite mailbox": read. The restore window: [SQLite storage API][cf-do-pitr] ("any point in time in the past 30 days") and [Cloudflare blog of 2024-09-26][cf-do-sqlite-blog] ("it's on by default for all SQLite-backed DOs"; old logs and snapshots are marked "for deletion 30 days later"), read 2026-12-08. No setting to turn it off: not found in these pages or the [storage best practices][cf-do-delete] (2026-12-08). No erasure bound: an open request in Cloudflare's documentation repository asks for one ([issue 33631][cf-docs-33631], read 2026-12-08) |
| D7 | Number of TURN credentials issued on each UTC day, and the issue times of the credentials of the last 600 s | the Worker | DO storage | until the Worker counts the first credential of a later UTC day: that write deletes the counters of earlier days. Without a credential on the following days, the counter stays longer. The daily budget still starts again at 00:00 UTC, because the Worker reads only the counter of the current day | bound the relay cost | not personal data | [P3 spec][spec-p3]: read; `turnBudget` and `countTurnCredential` in `signal/src/rendezvous.ts`: read 2026-12-08 |
| D8 | STUN request: public IP address and port | Cloudflare | nearest Cloudflare location | not published | find a direct path | consent | [ADR 0005][adr5-ip]: read |
| D9 | Relay through TURN (relay mode `turn` or `both`; not the default since 2026-12-10, row 9): IP addresses and ports of both players, timing, amount of data; the game data stay encrypted | Cloudflare | "the nearest available Cloudflare data center" to each player | not published | connect when no direct path works (the relay fallback of [Terms](#terms)), or when one of the two players hides the IP address | consent | [TURN FAQ][cf-turn-faq]: read. Retention: unknown |
| D10 | To the other player: public IP address and port, in the connection candidates of the setup messages (D5) and, on a direct path, in every packet. In a game of three people, to both other players, each over its own connection: a guest's address also reaches the co-guest, whom the host chose, not the guest; the guest sees the co-guest's name before accepting (W-IP) | the other player's browser, in a game of three people the browsers of both other players; each can read it with the browser's developer tools | the other players' devices | outside the operator's control | set up the connection and play | consent, with the control "Hide my IP address", which keeps the address out of both, globally from every other player or per contact from that contact | the plan ([Context](#context), item 2): read; the candidates: [ADR 0006, Residual risks][adr6-risks], item 2: read; developer tools: inferred; the three connections of a game of three people: [help spec](../plans/2026-12-14-online-help-and-three-players.spec.md), "Invitation with two guests", read 2026-12-15 |
| D11 | What Cloudflare's dashboard shows the operator about requests to the operator's zone. (a) Firewall events (Security Events): IP address, country, request and time of requests on which a security feature acted, for example those that the WAF rate-limiting rule blocked. (b) Request samples (Security Analytics; added to this row on 2026-12-26): a sample of all HTTP requests to the zone, each with its source IP address. The page loads of `<app origin>` (D1) and the connection requests to the signalling Worker (D2) are among them, whether or not a rule acted | Cloudflare; the operator sees them in the dashboard | Cloudflare | both: up to 31 days on the free plan, which shows a sample ("Sampled logs only"). The setting `observability` of a Worker changes neither: it controls only Workers Logs, traces and issues, which must all stay off for both Workers | (a) and (b): investigate a fault or a case of abuse, or answer a person who asks about their own data (row 12 of the [owner decisions](#owner-decisions-this-adr-builds-on)) | legitimate interest | [Security Events][cf-sec-events]: read, including an "IP address" column. That this column holds the client's address: inferred. The other fields: unknown. [Security Analytics][cf-sec-analytics], read 2026-12-26: "displays information about all incoming HTTP requests for your domain", from sampled logs, filterable "by source IP address", free plan "Up to the last 31 days". That the connection requests of the signalling Worker count as HTTP requests to the zone: inferred. That `enabled: false` stores no Workers Logs: inferred from "You must add the observability setting for your Worker to write logs to Workers Logs" ([Workers Logs][cf-workers-logs]); check P7-1 tests it on the edge |
| D12 | Live log, only while the operator runs `wrangler tail` | the operator's terminal | — | Cloudflare does not store it | investigate a fault or a case of abuse (row 12 of the [owner decisions](#owner-decisions-this-adr-builds-on)) | legitimate interest | [Real-time logs][cf-tail]: read. That the request headers include the client IP address: inferred |
| D13 | Cloudflare's own "Network Data", for example to block malicious traffic | Cloudflare, as controller | worldwide | "consistent with the business purposes"; no period stated | Cloudflare's own security | Cloudflare's own basis | [Cloudflare privacy policy][cf-privacy]: read |
| D14 | On the device: identity key, installation secret, contacts (fingerprint, public key bundle, the name the player typed, pair secret), the set of seen session IDs (replay protection, [ADR 0006, Threats](0006-online-crypto-suite-and-threat-model.md#threats-and-how-the-design-answers-them)), pending invites, pending pairings, consent record, online settings (the stored setting "online mode", the global switches "Hide my IP address" and "Show me online only in the lobby", and per contact the IP choice of row S7 and "Hide my presence from this contact"), the flag that W-RELAY has been shown on this device (row S9), the online games of D16 | only the player's own browser; device backups can copy it | IndexedDB and `localStorage` of the app's origin | until the player deletes it or clears the site data, or the browser evicts it | run the online mode | storage: § 25(2) no. 2 TDDDG; the operator never receives these data | [ADR 0006, Key storage][adr6-keys]: read |
| D15 | Invite link or QR code: fingerprint and invite secret | whoever the player shares it with, and every channel, history or clipboard the link passes | outside the operator's control | until the invite is used, or 24 hours after the player created it (`expiresAt`, [ADR 0006, Invite link](0006-online-crypto-suite-and-threat-model.md#invite-link)); the mailbox of D6 lives longer for the code comparison: it expires 48 hours after its first write and is deleted at most 1 hour later ([ADR 0006, Where this ADR departs from the plan](0006-online-crypto-suite-and-threat-model.md#where-this-adr-departs-from-the-plan), item 11) | pairing | the player's own act | [ADR 0006, residual risk 6][adr6-risks]: read |
| D16 | Game moves and messages; on each device the stored game: every move, the variant, the seats, how the game ended, the contact ID while the contact exists, and the name the player typed for the contact. The help level of each player and of each move: none, targets or AI, as the player's app reports it (owner decisions R10 and R12): the level in force travels at each change and at each session start, and every move carries its level. The page address and the browser history hold the moves and the variant of a game, nothing else (owner decision R4), so no help level | the other players of the game only, one in a game of two and two in a game of three people, end-to-end encrypted, the help levels included; in relay mode `ws` the signalling server passes them on without being able to read them (D18). A game link reaches whoever the player shares it with | both devices: the online database (IndexedDB) and the browser's history of page addresses, which the browser may sync to the player's other devices (inferred) | a running game until it ends. A finished game with all its moves for 90 days after its end, at most 200 games, the oldest deleted first, also when the device runs short of storage (owner decision R8; the numbers are proposals of the [P5 spec](../plans/2026-12-10-online-game.spec.md), "Retention of saved games"). A game past these bounds goes at the next sweep: the code sweeps when a game ends and when a tab goes online, and the [P6 spec](../plans/2026-12-15-online-ui.spec.md), state 12.5, proposes a sweep when the online part of the app opens, also while the online mode is off with kept data (`sweepSavedGames` in `web/src/online/contacts/store.ts`, commit `bbc9d69`). Games go earlier when the player deletes one or all games, deletes the contact with its games, or deletes all online data. A page address stays in the browser history until the player clears the history | play; replay and continue a finished game; show the other player which help a player uses | consent | [ADR 0006][adr6-who]: read; the P5 spec, "Storage" and "The address of an online game", read 2026-12-10; the help spec, "Privacy of the help level", read 2026-12-15 |
| D17 | User names of the TURN credentials that the Worker handed out, each with the presence token it was issued for and its expiry | the Worker; Cloudflare, which issued them, gets each name back in a revoke | DO memory and the WebSocket attachment of the requesting connection | until the credential expires, at most 600 s, or is revoked. Since commit `d8eebe6` of 2026-12-15 an alarm of the DO deletes it at its expiry from memory, from the attachment and from the index of owners, plus the delay with which the platform runs the alarm, which is not measured; a connection that is dropped or closes deletes its credentials at once. Only in relay mode `turn` or `both` | revoke a credential when its pair has gone (owner decision D9) | legitimate interest, Art. 6(1)(f): abuse protection (inferred) | [P3 spec][spec-p3], "TURN credentials": read 2026-12-09; `sweepRetention` and `nextRetention` in `signal/src/rendezvous.ts`, read at commit `d8eebe6` |
| D18 | WebSocket relay (relay mode `ws`, the default since 2026-12-10, row 9, or `both`): the encrypted messages of a relayed game, their size and timing; per pair, the bytes relayed in its room and on the current UTC day | the Worker | DO memory and the WebSocket attachments of both players | the messages are not stored, only passed on. The room record holds the pair's presence token, the room's expiry, the bytes of the room and of its UTC day, and the IP pseudonym of the connection that opened the room (D3); it stays in DO memory after both players have gone. Since commit `d8eebe6` of 2026-12-15 an alarm of the DO deletes the record at the later of 00:00 UTC at the end of the record's UTC day and the room's expiry, once no connection holds the token. While a connection holds the token, the record stays; when the last holder leaves after that time, the DO deletes it at once. The opener's pseudonym goes earlier (D3). The record also goes earlier when the Durable Object leaves memory or restarts, unless a connection still holds the token: its attachment brings the record back, without the opener, after a wake-up. It also goes when the table of 10,000 records needs its place. The alarm runs with a delay that is not measured. On a new UTC day the count starts again at 0 | relay a game when no direct path works or when a player hides the IP address, and bound its data | consent | [P3 spec][spec-p3], "Relay mode and the WebSocket relay": read 2026-12-09; `TokenRecord`, `roomOpen` and `makeRoomForRecord` in `signal/src/rendezvous.ts`: read 2026-12-15; `sweepRetention`, `nextRetention`, `forgetDeadRecord` and `release` in the same file: read at commit `d8eebe6` |

## Legal analysis

This chapter explains how the GDPR, German law and the guidance apply to the online mode. Each conclusion carries a certainty label. The tables in [Required by law](#required-by-law) and [Recommended practice](#recommended-practice) collect the results.

### Who is responsible

The operator is the controller. The household exemption of GDPR Article 2(2)(c) covers only "a purely personal or household activity" ([Art. 2][gdpr-2], read). The CJEU held in *Lindqvist* that publishing data on the internet "so that those data are made accessible to an indefinite number of people" is not such an activity ([C-101/01, para. 47][lindqvist], read). A public online service is therefore inside the GDPR (inferred).

Cloudflare has two roles. Under its DPA it is a processor for the operator's Worker, its logs and the content that transits its network. Under its privacy policy it is also "a data controller for the personal information collected from all categories of data subjects", except what the policy calls Customer Logs (the logs that Cloudflare keeps for a customer, here the operator) and content, and it processes "Network Data" to "identify, analyze, mitigate, prevent, and block malicious activities" ([privacy policy][cf-privacy], effective 2025-11-04, read). The privacy notice must therefore name Cloudflare both as processor and as a recipient that also processes for its own security purposes (inferred).

Each build has one host, which receives the IP address of every page load (row D1). GitHub hosts the offline build on Pages and logs the IP address of every visitor "for security purposes" ([GitHub Pages][gh-pages], read). GitHub decides about these logs; the operator chose GitHub as host (inferred). The offline build therefore needs a privacy notice although it has no online mode. The owner decided on 2026-12-26 that it gets none ([Consequences](#consequences), "The static app"). Cloudflare hosts the network version at `<app origin>`, on a Worker with static assets (owner's decision of 2026-12-19). For its logs of the page load the operator chose Cloudflare as host in the same way, and Cloudflare's own security processing of "Network Data" applies as in the previous paragraph (inferred). The operator keeps no log of these page loads. Cloudflare shows the operator a sample of them for up to 31 days. For its own records Cloudflare documents no fixed period (rows D1 and D11, checked on 2026-12-26).

The other player is a private person; the household exemption most likely covers what the other player's browser does with the IP address (inferred). The operator's role in the direct disclosure is less clear. In *Fashion ID* the CJEU held that a site that embeds a plugin is a joint controller for the "collection and disclosure by transmission" that the plugin causes ([C-40/17][fashion-id], reported by a case summary, unknown). The app's code makes the browser send its IP address to the other player. The operator should therefore treat that disclosure as its own processing (inferred; [L3](#points-for-a-lawyer)).

### IP addresses are personal data

In *Breyer* the CJEU held that a dynamic IP address registered by a website operator is personal data for that operator "where the latter has the legal means which enable it to identify the data subject with additional data which the internet service provider has about that person" ([C-582/14, operative part 1][breyer], read). In *EDPS v SRB* (European Data Protection Supervisor against Single Resolution Board) of 2025-09-04 the Court added that pseudonymised data are not personal data "in all cases and for every person", and that a recipient's position depends on the means it can reasonably use ([C-413/23 P][srb], reported by case summaries, unknown).

For this app, the IP address and the IP pseudonym are personal data for the operator while a connection from that address lives, while a rate-limit counter of Cloudflare holds the pseudonym, for which Cloudflare names no period (also after a refused request), and, in relay mode `ws` or `both`, while a room record in DO memory holds it, at most 300 s after the room has ended and so at most 7,500 s after the room was opened or last renewed, each plus the delay of the alarm (D3; inferred from *Breyer*; the P3 spec says so for the connection's lifetime in "Privacy constraints": "the pseudonym is still personal data until the connection has ended"). Since 2026-12-16 each invite mailbox also holds an owner tag, an 8-byte handle derived from the pseudonym, for at most 49 hours (D3, D6). Since 2026-12-19 the DO computes the tag under a random key that it makes itself, uses for new tags for at most 49 hours and deletes when no live mailbox carries a tag made under it, at most 98 hours after it made the key (D3). The owner treats the tag as a random handle that identifies no person (owner's answer of 2026-12-18), and this ADR records that classification. A lawyer who checks the tag may weigh three facts of row D3. First, while one key is in use, the tags of two mailboxes show whether one address wrote both offers. Second, `RL_PEPPER` alone no longer gives the tag of a guessed IP address. Third, whoever holds `RL_PEPPER` and can also read the DO's storage, that is whoever controls the operator's Cloudflare account, can compute the tag of a guessed IP address while the key exists, and from a restored copy of the storage for up to 30 days after its deletion. Three more cases give the operator the IP address itself: the firewall events of blocked requests and the sample of all requests, which the dashboard shows for up to 31 days (D11), and the live log while the operator runs `wrangler tail` (D12). In all three the IP address is personal data for the operator for as long as the operator can see it (inferred). The encrypted blobs in the mailbox might not be personal data for the operator, who holds no key. This ADR still treats them as personal data, because the IP address of their writer passes the same server (inferred).

### Legal basis

GDPR Article 6(1) offers three bases that could fit. The controller must choose before processing and must say which one it uses: "it is not allowed to retrospectively utilise the legitimate interest basis", and controllers "must have decided in advance of collection what the applicable lawful basis is" ([EDPB 05/2020, para. 123][edpb-consent], read).

| Basis | Fit for the online mode | Problem |
|---|---|---|
| (a) consent | The user decides, which is what the owner wants. Withdrawal is simply turning the online mode off. The offline game works without it, so refusing costs nothing (Article 7(4)). | The EDPB says: "If a controller seeks to process personal data that are in fact necessary for the performance of a contract, then consent is not the appropriate lawful basis" ([para. 31][edpb-consent], read). If the online mode is an ISS offered directly to children, Article 8 applies (see [Children and age](#children-and-age)). |
| (b) contract | The processing is necessary to provide the service the user asks for. | It needs a contract. A free hobby service with no terms of use may be a mere favour under German law rather than a contract (inferred; [L1](#points-for-a-lawyer)). A contract with a minor raises questions of German contract law (unknown). |
| (f) legitimate interest | Fits abuse protection: Recital 49 names "network and information security" and "stopping 'denial of service' attacks" as a legitimate interest ([Recital 49][gdpr-r49], read). | For the core of the online mode, a balancing test that users cannot refuse fits the owner's wish for user control less well; children's interests weigh more (inferred). |

**Proposal:** consent, Article 6(1)(a), for the online mode as a whole: signalling, STUN, TURN and the direct path. Legitimate interest, Article 6(1)(f), for abuse protection: the IP pseudonym, the rate limits and the firewall events. Legitimate interest for hosting the static app. The privacy notice states all three from the start, so no basis is swapped later. Reason: the app forms no contract, the owner wants the user to decide, and consent maps one-to-one onto the on/off switch. This choice is inferred and is lawyer point [L1](#points-for-a-lawyer).

One consent covers one purpose: playing online with contacts. Signalling, STUN, relay and the direct path are technical means of that purpose, not separate purposes, so the design does not split the consent (inferred). The disclosure to the other player, through the setup messages and on a direct path, gets its own control, "Hide my IP address", because it is the one disclosure to another private person.

### Transfers outside the EU

A transfer to a third country needs a basis under GDPR Chapter V. The privacy notice must state "the fact that the controller intends to transfer personal data to a third country" and "the existence or absence of an adequacy decision" ([Art. 13(1)(f)][gdpr-13], read).

State of the DPF on 2026-12-06:

- The Commission adopted the adequacy decision for the DPF on 2023-07-10 ([datalenk][datalenk], reported, unknown).
- The General Court dismissed Philippe Latombe's action against it in case T-553/23 on 2025-09-03. Latombe appealed on 2025-10-31; the appeal is case C-703/25 P before the Court of Justice. On 2026-06-04 the Court admitted Microsoft as intervener in support of the Commission ([DataGuidance][dataguidance], [WilmerHale][wilmerhale], reported, unknown).
- On 2026-10-27 and 2026-11-20 two trackers found no hearing date and no opinion of the Advocate General, the adviser of the Court whose opinion usually comes some months before the judgment ([datalenk][datalenk], [Captain Compliance][captaincompliance], reported, unknown). The second tracker also reports that the EDPB asked the Commission in July 2026 to assess the effect of the US Supreme Court's *Trump v. Slaughter* decision, and that a US appeals court heard a case about the dismissal of members of the US Privacy and Civil Liberties Oversight Board on 2026-11-17 (unknown). *Trump v. Slaughter* concerns the power of the US President to dismiss members of independent federal agencies; such a power could weaken the US oversight bodies on which the adequacy decision relies (this explanation: general knowledge, not checked against the decision, unknown). This ADR did not read the CJEU docket.
- Cloudflare, Inc. is listed as "Active" for the EU-U.S. DPF, the United Kingdom (UK) Extension and the Swiss-U.S. DPF; its next certification is due on 2027-09-15 ([DPF list][dpf-cloudflare], read). A third-party monitor reported the listing as "Inactive" on 2026-10-26 and "Active" on 2026-11-30 ([CertReports][certreports], unknown). The check before the launch, on 2026-12-26, found Cloudflare, Inc. "Active" for the EU-U.S. DPF, with the same due date ([DPF list][dpf-cloudflare], read); the constant `DPF_CHECKED_DATE` in `web/src/online/consent.ts` holds that date.
- Cloudflare's DPA, version 6.4 of 2026-04-03, says that transfers under the DPF "shall not be a Restricted Transfer". Cloudflare "will notify Customer if its Data Privacy Framework certification lapses", and then the EU SCC apply: Module Two where the customer is a controller ([DPA, clauses 6.2 and 6.4][cf-dpa], read). The DPA forms part of the Self-Serve Subscription Agreement ([DPA preamble][cf-dpa], [GDPR FAQ][cf-gdpr], read).
- Cloudflare and its sub-processors "may process outside of the European Economic Area" ([DPA, clause 6.1][cf-dpa], read). TURN allocations are "homed in the nearest available Cloudflare data center to the TURN client via anycast routing" ([TURN FAQ][cf-turn-faq], read). The Data Localization Suite, which keeps traffic in a region, is an Enterprise add-on and does not list TURN ([ADR 0005][adr5-ip], read on 2026-12-06 by that ADR).

**Conclusion:** on 2026-12-06 the transfer to Cloudflare rests on the adequacy decision, with the SCC in the DPA as fallback (read). Explicit consent under Article 49(1)(a) is no substitute. The EDPB says the derogations "must be interpreted restrictively so that the exception does not become the rule", and the consent must be informed "particularly as to the possible risks of the transfer" ([EDPB 2/2018][edpb-derog], read). If the Court of Justice annuls the adequacy decision, the SCC take over. Whether they then need a transfer impact assessment and further measures is lawyer point [L4](#points-for-a-lawyer).

The law requires the information of Article 13(1)(f), not a warning. The owner's warning about global, non-local and non-EU processing goes beyond the minimum (owner decision 1). It also fits the advice that the first layer should cover "the processing which has the most impact on the data subject and processing which could surprise them" ([WP260 rev.01, para. 36][wp260], read).

### Storage on the device

§ 25(1) TDDDG allows storing information in the user's terminal equipment, or reading information stored there, only with consent. § 25(2) no. 2 makes an exception where the storage or access "unbedingt erforderlich ist, damit der Anbieter eines digitalen Dienstes einen vom Nutzer ausdrücklich gewünschten digitalen Dienst zur Verfügung stellen kann" ([§ 25 TDDDG][tdddg-25], read). The joint body of the German supervisory authorities, the Datenschutzkonferenz (DSK), explains both conditions ([DSK guidance, version 1.2, paras. 70 and 78][dsk-oh], read). A user wants an added function only when they actively choose it, the way a web shop's cart is wanted only once a product goes into it. "Unbedingt erforderlich" means technically necessary for the wanted service.

For this app: turning on the online mode is the explicit wish. The identity key, the pair secrets and the contacts are technically necessary to play with contacts. So the storage needs no consent under § 25 (inferred; [L7](#points-for-a-lawyer)). The condition holds only if the app stores nothing for the online mode before the user turns it on. The plan requires only that no request leaves the app before consent ([Context](#context), item 1), so this ADR adds the storage rule itself in [R17](#required-by-law); design rule 5 shows what the rule means for the iOS warning. The settings of the offline game in `localStorage` serve functions the user uses and fall under the same exception (inferred).

Collecting connection candidates for WebRTC may also count as access to the terminal equipment ([EDPB 2/2023, version 2, paras. 53 to 55][edpb-53], read). The EDPB says that information produced on the device and sent "back over the network to a server" under the instruction of client-side code "would constitute a 'gaining of access to information already stored'". IP addresses can fall under the rule where they originate from the terminal equipment, for example IPv6 addresses. The same exception covers it, because the connection is the wanted service (inferred).

### Children and age

Article 8 applies only when both conditions hold: the processing is based on consent, and it relates to "the offer of information society services directly to a child". In Germany the age is 16, because Germany did not set a lower age ([Art. 8][gdpr-8], read; German age: reported by [a comparison table][age-de], unknown). The controller "shall make reasonable efforts to verify" parental consent ([Art. 8(2)][gdpr-8], read).

Two facts make Article 8 uncertain here. First, an ISS is a service "normally provided for remuneration" ([EDPB 05/2020, footnote 62][edpb-consent], read); a free hobby app without advertising may not be one (inferred; [L2](#points-for-a-lawyer)). Second, a service is not "offered directly to a child" when the provider "makes it clear to potential users that it is only offering its service to persons aged 18 or over" ([EDPB 05/2020, para. 130][edpb-consent], read). A board game invites children, so that route does not fit (inferred).

The EDPB accepts light checks for low risk: "In some low-risk situations, it may be appropriate to require a new subscriber to a service to disclose their year of birth or to fill out a form stating they are (not) a minor" ([para. 135][edpb-consent], read). The online mode processes IP addresses and no other identifying data, so this ADR rates the risk as low (inferred). **Proposal:** a self-statement in layer 1: users under 16 need the agreement of a parent or guardian. The app asks for no age and stores none.

Outside the EU, two child-related rules are relevant to name. The rule under the US Children's Online Privacy Protection Act (COPPA) applies to an operator whose site "is operated for commercial purposes" (Title 16 of the Code of Federal Regulations (CFR), [section 312.2][coppa], read). A free hobby site most likely is not (inferred). The UK Children's code applies to an ISS likely to be accessed by children in the UK ([Information Commissioner's Office (ICO)][ico-intro], read). This ADR adopts its standards on transparency and defaults as best practice, not as law.

### Operator identification

§ 5 of the German Digitale-Dienste-Gesetz (DDG) requires a full imprint only for "geschäftsmäßige, in der Regel gegen Entgelt angebotene digitale Dienste" ([§ 5 DDG][ddg-5], read), so it most likely does not apply (inferred). § 18(1) of the Medienstaatsvertrag (MStV) requires "Anbieter von Telemedien, die nicht ausschließlich persönlichen oder familiären Zwecken dienen" to keep their name and address "leicht erkennbar, unmittelbar erreichbar und ständig verfügbar" ([MStV § 18, quoted in an opinion of the research service of the parliament of North Rhine-Westphalia][mstv-18], read). The same opinion says the exception for personal purposes must be read narrowly. A public app is therefore likely to need the operator's name and address (inferred; [L6](#points-for-a-lawyer)). GDPR Article 13(1)(a) independently requires "the identity and the contact details of the controller" ([Art. 13][gdpr-13], read).

This conflicts with the owner's rule for this project: the repository becomes public, so it holds no personal names, e-mail addresses or hostnames. This ADR is the only place in the repository that states the whole rule (checked on 2026-12-06); the repository records no date for it (origin unknown). The [P3 spec][spec-p3], "Decided", row "Repository content", applies the part on hostnames, zones, account IDs and secrets to `signal/`. The repository therefore keeps placeholders, and the build fills them in from a value outside the repository ([open question 3](#open-questions-for-the-owner)).

### Other regimes

- **Digital Services Act (DSA):** it governs intermediary services, which are ISS. If the online mode is no ISS (see [Children and age](#children-and-age)), the DSA does not apply. If it is, the signalling relay is most likely a "mere conduit" (inferred; [L2](#points-for-a-lawyer)): under DSA Article 4, a service that only transmits information and is not liable for it if it neither starts the transmission, nor selects the receiver, nor selects or changes the information. This ADR did not read the DSA; the explanation of Article 4 is from general knowledge (unknown).
- **Users outside the EU:** the GDPR applies to the operator because the operator is established in the EU, wherever the user lives (inferred). The UK GDPR, the Swiss Federal Act on Data Protection (FADP) and US state privacy laws have their own scopes. This ADR did not read them. In practice a hobby operator writes one notice to the GDPR standard, targets no country and adds the age statement (inferred).
- **Reform:** the Commission proposed the Digital Omnibus on 2025-11-19, which would change the definition of personal data and the rules on terminal equipment. On 2026-11-26 it was not law: the Council had a negotiating mandate of 2026-10-21, and the European Parliament had no position ([veracitas][omnibus], reported, unknown).

### Records, security, breaches and rights

- **Records:** Article 30(5) exempts organisations with fewer than 250 employees, unless, among other cases, "the processing is not occasional" ([Art. 30][gdpr-30], read). The online mode processes data whenever someone plays, so the exemption most likely does not apply (inferred). A one-page record built from the [Data inventory](#data-inventory) is enough for a hobby operator (inferred).
- **Breaches:** the controller notifies the supervisory authority "without undue delay and, where feasible, not later than 72 hours after having become aware of it", "unless the personal data breach is unlikely to result in a risk" ([Art. 33(1)][gdpr-33], read). Cloudflare notifies the customer "without undue delay" ([DPA, clause 3.1(e)][cf-dpa], read). Likely cases: a stolen Cloudflare API token, a leaked `RL_PEPPER` (the secret key of the IP pseudonym, D3; [P3 spec][spec-p3], "Terms"), and a malicious update of the app code, which could read every player's keys (inferred: ADR 0006 trusts the app code and excludes protection against a malicious update, [ADR 0006, Actors and trust assumptions](0006-online-crypto-suite-and-threat-model.md#actors-and-trust-assumptions) and [Non-goals](0006-online-crypto-suite-and-threat-model.md#non-goals)).
- **Rights:** the operator cannot identify players who connect normally: there are no accounts, and the pseudonym lives only while a connection from that address lives, in Cloudflare's rate-limit counters, for which Cloudflare names no period, and in the room record of a relayed pair in DO memory, at most 300 s after its room has ended, plus the delay of the alarm (D3). Without a change of the code, the operator cannot read that memory (inferred: no request to the Worker returns it). For them, Article 11(2) lifts the duties of Articles 15 to 20 unless the person provides information that allows identification ([Art. 11][gdpr-11], read). The firewall events and the request samples (D11) differ: for up to 31 days they show the IP address and time of blocked requests and of a sample of all requests, so a person who gives their IP address and a time could be found there, and the operator would then have to answer, for example, a request for access (inferred; [L9](#points-for-a-lawyer)). The live log of `wrangler tail` (D12) is stored nowhere, so nothing remains to answer from. Most data lie on the player's own device, so the controls of this design are the practical way to exercise the rights (inferred).
- **Data protection impact assessment (DPIA):** this ADR did not check whether Article 35 requires one; [L9](#points-for-a-lawyer).

## Required by law

Each row is a legal requirement, the design's answer and how certain the reading is. "Read" in the last column refers to the source; whether the requirement applies to this app is inferred unless the row says otherwise.

| # | Requirement | Source | How the design meets it | Certainty |
|---|---|---|---|---|
| R1 | Name the controller and a contact on the consent screen and in the notice | GDPR Art. 13(1)(a); EDPB 05/2020 para. 64 and footnote 42 (identity in the first layer) | operator name and contact address in the small print of layer 1 and at the top of layer 3 | read |
| R2 | Give the Article 13 information at the time of collection, "in a concise, transparent, intelligible and easily accessible form, using clear and plain language, in particular for any information addressed specifically to a child" | GDPR Art. 12(1), 13 | three layers; layer 3 reachable from the footer, the start dialog "New game", the About page, layer 1, W-DETAILS and Settings, the first three also without the online mode. **Start dialog:** the dialog covers the footer when the app starts, so it holds the link itself (since commit `8bed9de` of 2026-12-27). **Join page:** every state of the page has a footer with the link "Privacy notice and imprint" (since commit `ad0c887` of 2026-12-27). The reason: the owner reported on 2026-12-27 that a person who joined by an invite link never saw the notice, and a visitor whose consent is current gets no sheet there. **Sheets:** in layer 1, W-CHANGE and W-IOS the link stands directly below the two buttons and stays in view while the text scrolls, in the app and on the join page (since commit `ba30f43` of 2026-12-27); before, it stood at the end of the scrolling text of layer 1 and W-CHANGE, and W-IOS had none. **New tab:** on the join page every link to layer 3 opens a new tab at the app's address, so that the shown invite stays (in layer 1, W-DETAILS and W-CHANGE since commit `a5645eb` of 2026-12-16) | read |
| R3 | Fix and state a legal basis for each purpose before processing | GDPR Art. 6(1), 13(1)(c); EDPB 05/2020 paras. 121 to 123 | consent for the online mode and legitimate interest for abuse protection, named in layers 2 and 3; legitimate interest for hosting the static app, named in layer 3 | read; the choice: inferred ([L1](#points-for-a-lawyer)) |
| R4 | Consent is freely given, specific, informed and unambiguous; a clear affirmative act; the request distinguishable from other matters | GDPR Art. 4(11), 7(2), 7(4); pre-ticked boxes are no consent ([Planet49, C-673/17][planet49]) | one button "Turn on online mode"; an equal "Not now"; offline play unchanged without consent; nothing pre-selected; consent never mixed with the SAS step | Art. 4 and 7: read; Planet49: unknown |
| R5 | Tell the user before consent that withdrawal is possible; withdrawal "as easy as to give consent", through the same interface | GDPR Art. 7(3); EDPB 05/2020 para. 114 | a line in layer 1; one tap on the switch on the "Online privacy" page in Settings | read |
| R6 | Be able to demonstrate consent | GDPR Art. 7(1) | consent record on the device; versioned texts in the public repository; an end-to-end test that the app sends no request before consent | read; whether this suffices: unknown ([L8](#points-for-a-lawyer)) |
| R7 | Children: if consent and an ISS offered directly to a child, consent of a parent below 16 in Germany, with reasonable efforts | GDPR Art. 8; EDPB 05/2020 paras. 127 to 135 | self-statement in layer 1; no age data | read; whether Art. 8 applies: unknown ([L2](#points-for-a-lawyer)) |
| R8 | By default, process only data necessary for each purpose, and do not make data accessible to an indefinite number of persons without the person's intervention | GDPR Art. 25(2) | online mode off by default; the signalling Worker writes no logs; IP pseudonym instead of the IP address; presence visible to contacts only; the Worker stores no personal data except the mailbox, for at most 49 hours, and Cloudflare can restore it for up to 30 days after its deletion (D6) | read |
| R9 | A processor contract with Cloudflare | GDPR Art. 28 (not re-read) | Cloudflare DPA version 6.4, part of the Self-Serve Subscription Agreement | DPA: read |
| R10 | A transfer basis, and information about the transfer and the adequacy decision | GDPR Art. 13(1)(f), Chapter V | DPF adequacy decision (Cloudflare "Active"), SCC fallback in the DPA; layers 1 to 3 | read; appeal status: unknown |
| R11 | State the storage period, or the criteria for it | GDPR Art. 13(2)(a) | table of periods in layer 3; for Cloudflare's own logs: "not published" | read; Cloudflare's periods: unknown |
| R12 | Inform about the rights, including the right to withdraw consent and to complain to a supervisory authority; facilitate the rights; inform the person when identification is impossible | GDPR Art. 11(2), 12(2), 13(2)(b) to (d) | rights section in layer 3; contact address; delete and reset functions on the device | read |
| R13 | Keep a record of processing activities | GDPR Art. 30(1), 30(5) | the operator keeps a one-page record built from [Data inventory](#data-inventory) | read; applicability: inferred |
| R14 | Secure the processing | GDPR Art. 32 (not re-read) | [ADR 0006](0006-online-crypto-suite-and-threat-model.md); the signalling Worker writes no logs; a Cloudflare API token of its own for the Worker and TURN, which the plan's phase P7 prefers: "preferably a separate token so the blast radius stays separate" | inferred |
| R15 | Notify the supervisory authority of a breach without undue delay and, where feasible, within 72 hours after becoming aware of it, unless it is unlikely to result in a risk | GDPR Art. 33 | the short breach procedure that phase P8 writes for the operator ([Consequences](#consequences)) | read |
| R16 | Name the recipients, including the other players: one in a game of two, both in a game of three people | GDPR Art. 13(1)(e) | bullet on the other players' view of the IP address in layer 1, with the sentences on a game of three people; the lines "To the other players" and "When three people play" in layer 2; recipients list in layer 3 | read |
| R17 | No storage on the device for the online mode without consent, unless strictly necessary for a service the user explicitly asked for | § 25 TDDDG; DSK guidance paras. 70, 78; EDPB 2/2023 paras. 53 to 55 | nothing stored before the user turns the online mode on; afterwards only what the online mode needs | read; exemption: inferred ([L7](#points-for-a-lawyer)) |
| R18 | Name and address of the provider on the site | MStV § 18(1); DDG § 5 only for commercial services | the imprint in layer 3 (heading 16), filled in at build time, with the link "Privacy notice and imprint"; in the network build only (row 12 of the [owner decisions](#owner-decisions-this-adr-builds-on)) | read; applicability: inferred ([L6](#points-for-a-lawyer)) |
| R19 | A privacy notice for the static app too, because the host logs IP addresses | GDPR Art. 13; GitHub Pages documentation | layer 3 covers the app and the online mode, in the network build only. The offline build does not meet this row: owner's decision of 2026-12-26 (row 12 of the [owner decisions](#owner-decisions-this-adr-builds-on)) | inferred |
| R20 | Inform before processing for a new purpose | GDPR Art. 13(3) | the consent versioning re-asks before the change takes effect | read |

**Origin:** the laws, judgments and guidance cited in each row, read on 2026-12-06 as the [Sources](#sources) list. **Rationale:** these are the operator's legal obligations as far as this research can tell; each design element answers one of them. **Limits:** not legal advice; whether a row applies to this app is inferred unless the row says otherwise; the rows cover EU and German law only.

## Recommended practice

Each row is a practice that guidance or research recommends, whether this design adopts it, and why. The guidance comes from the EDPB, its predecessor the Article 29 Working Party (WP29), the UK Information Commissioner's Office (ICO), the French Commission nationale de l'informatique et des libertés (CNIL) and the German DSK.

| # | Practice | Source | Adopted | Why |
|---|---|---|---|---|
| B1 | Layered information; the first layer names the purposes, the controller and the rights, plus "the processing which has the most impact on the data subject and processing which could surprise them" | WP260 rev.01 paras. 35, 36; EDPB 05/2020 para. 69 | yes | the warning about global processing and the other player's view of the IP address stand in layer 1 |
| B2 | Just-in-time ("push") notices at the moment a data use starts, and "pull" access through dashboards | WP260 rev.01 para. 39; ICO Children's code, standard 4 ("bite-sized" explanations "at the point that use is activated"); Schaub et al. 2015 (timing, channel, modality, control) | yes | the IP notice before the first game with each contact, the relay indicator, the iOS warning, and one "Online privacy" settings page |
| B3 | Refusing as easy as accepting, on the first layer, with equal visual weight | CNIL enforcement campaigns of 2021; DSK guidance 1.2 (reported); Nouwens et al. 2020: removing the refuse button from the first page raised consent by 22 to 23 percentage points; Utz et al. 2019: a highlighted "Accept" raised acceptance (50.8 % against 39.2 % on mobile) | yes | two buttons of the same size, style and colour, side by side |
| B4 | No deceptive design: overloading, skipping, stirring, obstructing, fickle, left in the dark | EDPB Guidelines 03/2022, version 2.0 of 2023-02-14 | yes | [What the app never does](#what-the-app-never-does) |
| B5 | Few prompts, to avoid click fatigue and habituation | EDPB 05/2020 paras. 87, 88 ("the actual warning effect of consent mechanisms is diminishing"); Anderson et al. 2015: brain response drops after the second exposure to a warning; Akhawe and Felt 2013: well-designed warnings stop 70 % or more of risky visits | yes | one consent prompt; the IP notice in full once per contact, then one line; no reminders |
| B6 | Short texts; users rarely read long policies | Obar and Oeldorf-Hirsch 2020: 74 % skipped the policy, average reading time 73 seconds; McDonald and Cranor 2008: reading every policy would cost about 201 hours a year (reported) | yes | the English layer 1 has 261 words, headings, buttons and small print included ([Draft UI texts](#draft-ui-texts)) |
| B7 | Test whether users understand the texts | WP260 rev.01 para. 9 ("user panels, readability testing") | in part | a hallway test with about five people, no formal study (a guess under owner decision 6); how to run it: [Consequences](#consequences), "Hallway test of the texts" |
| B8 | Language for children; high-privacy defaults | WP260 rev.01 para. 14; ICO Children's code, standards 4 and 7 | in part | online mode off, presence visible to contacts only, nothing public. Not adopted: relay by default for contacts, because in relay mode `turn` every relayed game uses the shared daily budget of 200 TURN credentials and makes Cloudflare see both IP addresses. In relay mode `ws`, the default since 2026-12-10 (row 9), a relayed game uses only its pair's room and day budget, and Cloudflare sees both addresses anyway through the signalling connections, so this reason weakens; the owner decides whether the relay becomes the default for contacts ([open question 13](#open-questions-for-the-owner)). For co-players who are not contacts, a case of the three-player mode that v1 does not have, this ADR proposes relay by default to the later ADR on that mode ([Controls](#controls)) |
| B9 | A standard summary ("privacy nutrition label") | Kelley et al. 2010: standard formats improved accuracy and speed of finding information; Li et al. 2022: developers made errors when filling Apple's labels | in part | a five-row "at a glance" table at the top of layer 3, written from the data inventory; no icons, because "icons cannot be used to replace information" (WP260 rev.01, reported by a summary) |
| B10 | One purpose per dialog; no highlighted "select all" | Machuletz and Böhme 2020: the number of purposes had no significant effect, a highlighted default button raised acceptance and later regret | yes | one purpose, one decision |
| B11 | Announce changes so that users notice them, and explain their effect | WP260 rev.01 paras. 29 to 31 | yes | [Consent record and versioning](#consent-record-and-versioning) |
| B12 | Load no third-party resources | Landgericht (LG, regional court) München I, judgment of 2022-01-20, 3 O 17493/20, on Google Fonts (reported) | yes | the app serves all files from its own origin; `web/index.html` loads nothing from other hosts (checked on 2026-12-06) |
| B13 | Keep a public history of the consent texts | inferred from GDPR Art. 7(1) and the accountability principle | yes | texts in the i18n files of the repository; a "Changes" list in layer 3 |
| B14 | Keep processing in the EU | owner's ADR 0005 comparison | no | owner decision 1 and delegated decision 6b: Cloudflare, no EU-only promise |
| B15 | Verify age beyond a self-statement | EDPB 05/2020 para. 135 | no | low risk; checking age would collect more data than the online mode itself |

**Origin:** the guidance and studies in each row, read on 2026-12-06 as listed in [Sources](#sources); B12 from the cited judgment as reported. **Rationale:** the law sets the minimum; these practices decide whether users actually understand and control the processing. **Limits:** guidance of the EDPB and its predecessor binds no court; the ICO and CNIL documents concern UK and French law; the studies tested cookie banners, social networks and browser warnings, not a game, so their effect sizes may not carry over.

## Decision

> In the context of an opt-in online mode of a free hobby game, run by a private person in Germany, that sends players' IP addresses to Cloudflare, a US company with a worldwide network, and, unless the player hides it, to the other player,
> facing the GDPR's rules on transparency and consent, a transfer to the USA whose legal basis is under appeal, users of any age and country, and the owner's wish that users stay in control without being overwhelmed,
>
> we propose consent under Article 6(1)(a) GDPR as the legal basis of the online mode and legitimate interest for abuse protection and hosting; one consent screen, shown only after a user action, with two equal buttons and a highlighted warning about processing outside the user's country and the EU; information in three layers; a notice before the first game with each contact, with a "Hide my IP address" control; one-tap turn-off, "Delete all online data" and "Reset online identity"; and a versioned consent text that the app asks again when the user turns the online mode on after turning it off, and after a material change, but never for a typo or a new translation; and an app that starts offline at every page load and in every tab, and goes online only on the user's tap, each time (owner decision 7),
> and against a consent banner at app start, a connection at app start on a stored consent, separate consents for each technical step, an EU-only promise, the relay as default for contacts, and age checks beyond a self-statement,
>
> to achieve the legal minimum plus the practice of the EDPB, the Article 29 Working Party (WP29), the UK Information Commissioner's Office (ICO) and the French Commission nationale de l'informatique et des libertés (CNIL), with one decision per screen,
> accepting that Cloudflare's retention of IP addresses is unknown, that the transfer basis may fall with appeal C-703/25 P, that a self-statement does not stop a child, and that the design is not legal advice until a lawyer has checked the listed points.

## Consent and control design

### Design rules

1. **One decision per screen.** The consent screen asks one question. The SAS comparison, the IP notice and the iOS warning each get their own moment.
2. **Ask when the user wants to go online, never before, and go online only on a tap, each time.** The consent screen appears only after a user action: opening an online feature (the online lobby, "Invite a contact", or an invite link), or turning the Online mode switch on. That switch exists only on the "Online privacy" page in Settings. The switch stays off until the user taps "Turn on online mode". App start shows nothing and connects nothing. Every page load, a reload and a new tab included, starts offline, also when the user has consented before. The app goes online only when the user taps "Go online", in the lobby or on the "Online privacy" page, and only in that tab until the next page load; the tap on "Turn on online mode" counts as that tap (owner decision 7).
3. **The two answers weigh the same.** "Turn on online mode" and "Not now" in layer 1, and "Keep online mode on" and "Turn it off" in W-CHANGE, have the same size, style and colour. The two buttons of each pair stand side by side, and neither is pre-selected.
4. **The most surprising facts come first.** Layer 1 says where the data go (Cloudflare, worldwide, the USA) and that the other player can see the IP address.
5. **Information never blocks play twice.** A notice that has been shown in full becomes a one-line indicator. One case differs. Before consent the app stores nothing for the online mode (R17), so it forgets at each app start that it showed W-IOS. W-IOS therefore blocks at most once per app start, and only while the user has not consented; after consent a one-line hint in the lobby takes its place (rows S2 and S2b).
6. **Every control is easy to find.** Settings has one "Online privacy" page with every global control of [Controls](#controls) and a link to each contact page; while the online mode is off, the page shows only the controls that the paragraph after the Controls table names. The per-contact controls sit on the contact page, and the IP choice also in the challenge screen.
7. **No silent change of a choice.** If the relay is unavailable while "Hide my IP address" is on, then the app asks. It never falls back to a direct path on its own.

**Origin:** owner decision 2 of 2026-12-06; the guidance and studies of [Recommended practice](#recommended-practice) rows B1 to B11; for going online at each page load, owner decision 7 (D8) of 2026-12-08. **Rationale:** the EDPB reports click fatigue ("consent questions are no longer read", para. 88), and the habituation studies show that repeated prompts lose effect; few, well-timed prompts keep the one decision informed. The consent screen therefore appears once, while the tap that goes online, which sends the IP address to Cloudflare (D2), comes at every page load without asking for consent again. **Limits:** these rules cover the online mode; pairing security (the SAS step) follows ADR 0006 and owner decision 4. The tap on "Go online" is no consent and shows no text; it repeats the user's choice, not the information.

### Layers

| Layer | Form | Content | Where |
|---|---|---|---|
| 1 | one screen of 359 words in English (measured 2026-12-15, [Draft UI texts](#draft-ui-texts)); a sheet on phones, a dialog on desktops | what happens, the global warning, the other players' view of the IP address, also in a game of three people, data on the device, the age statement, that the app starts offline each time, how to turn it off, the operator, the text version, two buttons, two links | before the first connection, and again when the user turns the online mode on after turning it off; after a material change the shorter text W-CHANGE takes its place (row S4) |
| 2 | sections that expand inside layer 1 and on the "Online privacy" page | each recipient and data item, periods, transfers and the court case, data on the device and backups, legal bases, controls | "More details" in layer 1; Settings |
| 3 | a page of its own, readable without the online mode | the full notice of [Outline of the privacy notice page](#outline-of-the-privacy-notice-page), with a five-row summary at the top | footer, start dialog, About page, layer 1, W-DETAILS, Settings |

### Consent or information

| Item | Kind | Reason |
|---|---|---|
| "Turn on online mode" in layer 1 | consent, Art. 6(1)(a) | covers signalling, STUN, relay, the direct path and the transfer; the same tap takes this tab online for this page load (rule 2) |
| "Go online", at each page load | a control inside the consent | the user decides at each page load whether the app connects; it needs no consent of its own and records nothing (owner decision 7) |
| "Hide my IP address", global or per contact | a control inside the consent | narrows the processing; needs no consent of its own |
| IP notice before the first game with a contact | information with a control | the consent covers the direct path; the notice shows its effect when it happens |
| Relay indicator | information | — |
| Warning about global and non-EU processing | information inside layer 1 | owner decision 1; Art. 13(1)(f) |
| Age statement | information and self-statement | Art. 8, if it applies |
| iOS Safari warning | information | the risk is data loss, not processing |
| Backup notice | information | delegated decision 6f |
| SAS comparison during pairing | a security step, not consent | owner decision 4 |
| Rate limits and firewall | information only | legitimate interest; a user who objects stops connecting |
| Storage on the device | information only | § 25(2) no. 2 TDDDG |
| Hosting of the app | information in layer 3 | legitimate interest |
| Screen after a material change | new consent | [Consent record and versioning](#consent-record-and-versioning) |

### Controls

| Control | Default | Where | Effect | Cost and limits |
|---|---|---|---|---|
| Online mode | off | Settings, "Online privacy"; layer 1 | on: the user has consented, and "Go online" can take a tab online; the app still starts offline at every page load and connects nothing by itself (owner decision 7). Off: the app closes every connection at once, sends no further request, and records the withdrawal | none |
| Go online, Go offline | offline after every page load, a reload, a new tab and a restore from the back/forward cache included; not stored | lobby; "Online privacy" | "Go online" takes this tab online until the next page load or "Go offline": the app connects and shows presence to contacts, unless "Show me online only in the lobby" is on. Each connect shows a waiting step with the remaining time of the server's connect delay, 3 seconds and up to 60 seconds when many players connect at once (row S17). While the tab is online, a dropped connection reconnects by itself, with waits that grow up to 60 seconds; after 10 failed attempts in a row, about five minutes with the waits that phase P4 proposes, it stops. After the server ended the connection on purpose (row S18), the app does not reconnect by itself, with one exception: after the end for 30 minutes without activity, it reconnects by itself while a running game must send a message through the server, for example to repair its connection ([P3 spec][spec-p3], rule C6). The "Reconnect" button stands in the connection status while the app waits before its next attempt, after it gave up, and after the server ended the connection ([P4 spec](../plans/2026-12-08-online-transport.spec.md), "Close codes and reconnect"). "Go offline" closes every connection of this tab and of the online tabs that depend on it, and keeps the consent and all data | the tap is needed again at every page load; nothing remembers it |
| Hide my IP address from other players (all games) | off | "Online privacy" | every game uses the relay only: in relay mode `ws`, the default since 2026-12-10 (row 9), through the signalling server, without any peer connection, so other players do not get the player's address and see only the address of the Cloudflare server that their own app connects to; in relay mode `turn` through TURN (WebRTC `iceTransportPolicy: 'relay'`), and other players see a Cloudflare address too. In a game of three people this holds for both connections, so neither the host nor the co-guest sees the address | games may react a little slower. In relay mode `ws` a pair may relay at most 4 MB or 2 hours per room and 16 MB a day ([P3 spec][spec-p3], "Relay mode and the WebSocket relay"). In relay mode `turn` each game uses the shared daily budget of 200 TURN credentials, at most 10 of them in 10 minutes for all players, which resets at 00:00 UTC; one IP address (or one IPv6 `/64` network) gets at most 5 credentials a minute; two players who share one internet connection, for example the same Wi-Fi or one shared address of a mobile carrier, get no relay (`no_peer`); all three: [P3 spec][spec-p3], "TURN credentials" and "Rate limits"; Cloudflare TURN sees both players' IP addresses; the signalling server still sees the IP address |
| Hide my IP address for this contact | asked in the challenge screen until a choice is stored for the contact (row S7); off unless chosen | challenge screen; contact page | as above, for games with this contact. In a game of three people it acts on the connection to this contact only: the challenge screen offers it for each of the two other players, and hiding the address from one does not hide it from the other | as above |
| Show me online only in the lobby | off | "Online privacy"; lobby | after "Go online", the app holds the connection only while the lobby or a pairing screen is open, or a game runs. A pairing screen is "Invite a contact", the join page or the code comparison of row S6; the app needs the connection there for the mailbox (D6), and a pending pairing goes on only while one of these screens is open. While the lobby is open, the app subscribes to the contacts' presence tokens, so the player and the online contacts see each other and can challenge each other; presence always works both ways ([Terms](#terms), presence token). When the player leaves the lobby and no game runs and no pairing screen is open, the app closes the connection and contacts see the player as offline | the player receives challenges only while the lobby is open; Cloudflare sees the IP address while the app is connected |
| Hide my presence from this contact | off | contact page | the app does not subscribe to this pair's token | works both ways: neither sees the other online. It also stops games between the two: challenges and setup messages travel as `relay` on the pair's token, and the server answers `relay` and `turn` with `not_subscribed` from a connection that does not hold the token, or with `no_peer` when no other connection holds it ([P3 spec][spec-p3], "Client to server"; [ADR 0006, Signalling blobs](0006-online-crypto-suite-and-threat-model.md#signalling-blobs)). To play this contact, the player turns the switch off |
| Delete contact | — | contact page | deletes the pair secret, the name and the public keys of this contact. First it asks whether the saved games with this contact go too (text W-DELETE-CONTACT, row S20), each time, with "Keep the games" preselected (owner decision R6). Kept games lose the link to the contact and keep the name as a label; a game that runs with this contact ends first, and the other player sees that the player left | the other side keeps its entry until it deletes it (v1 has no revocation, [ADR 0006](0006-online-crypto-suite-and-threat-model.md#key-storage)) |
| Rename contact | — | contact page | changes the local name only | — |
| Saved games | kept 90 days after the end, at most 200 *(proposals of the [P5 spec](../plans/2026-12-10-online-game.spec.md))* | the list of finished games | "Delete" removes one finished game, "Delete all finished games" removes every one; a running game is never in the list (text W-GAMES, row S21; owner decision R8) | the game links that the player copied or that stand in the browser history stay where they are |
| Delete all online data | — | "Online privacy"; the sheet after turning off | deletes every online item of D14 and the online games of D16: the identity, the installation secret, all contacts with their per-contact settings, pending invites and pending pairings, the set of seen session IDs, the saved games, the consent record, the online settings ("Hide my IP address", "Show me online only in the lobby") and the flag of row S9; turns the online mode off. It keeps the offline games and the settings of the offline game | cannot be undone; each contact must be paired again. The page addresses of online games stay in the browser history until the player clears it (D16) |
| Reset online identity | — | "Online privacy" | creates a new identity and a new installation secret, so that the new daily connection IDs cannot be linked to the old ones; deletes all contacts with their per-contact settings, pending invites, pending pairings and the set of seen session IDs. It keeps the consent record, the online mode, the global settings, the flag of row S9 and the stored games, which lose their link to the deleted contacts and keep the names as labels; a running game ends as left | contacts must pair again and should delete the old entry; old device backups keep the old identity |
| Privacy notice, details | — | footer, start dialog, About page, layer 1, W-DETAILS, Settings | opens layer 2 or 3 | — |

The global setting wins over the per-contact one. While "Hide my IP address from other players (all games)" is on, every game uses the relay and the app shows no IP notice (rows S7 and S8). The per-contact switches then show as on and cannot be turned off, and the stored per-contact choices stay unchanged. When the player turns the global setting off again, each per-contact switch shows its stored choice again, and a contact without a stored choice gets W-IP at the next challenge (row S7). The per-contact switch can only add hiding for one contact while the global setting is off.

While the online mode is off, the "Online privacy" page shows only the warning W-GLOBAL, the Online mode switch, the links to layers 2 and 3 and, if online data are stored on the device, "Delete all online data". The other controls of this table, and the links to the contact pages, appear only while the online mode is on. So no control can store an online setting before consent (R17), and after withdrawal the only change to the kept data is deleting them.

In a three-player game, a co-player may not be one of the player's contacts. That case does not exist in v1; [ADR 0006, When to revisit](0006-online-crypto-suite-and-threat-model.md#when-to-revisit), leaves the introduction of such players to a new ADR. This ADR proposes to that ADR the relay as the default for such a co-player, because the player has not chosen to show the IP address to a stranger (B8; [Alternatives](#alternatives)).

#### The IP address in a game of three people

In a game of three people each side opens one connection to each of the two others ([help spec](../plans/2026-12-14-online-help-and-three-players.spec.md), "Invitation with two guests"). So a guest's IP address reaches the host and the co-guest. It travels in the connection candidates of the setup messages and, on a direct path, in every packet (D10). The host chose the co-guest; the guest only answers the host's challenge. The co-guest is always one of the guest's contacts (help spec, "Who can play a three-player game"). But the guest did not pick that contact for this game. The design therefore does three things:

1. Layers 1 and 2 say that both other players can see the address when three people play. They also say that the challenger chooses the third player. The texts are the bullet on the IP address in W-CONSENT and the section "What goes where" in W-DETAILS.
2. Before the guest can accept, the challenge screen names the co-guest in the line for a game of three of W-IP. Below that line, W-IP or the line of row S8 stands once for the host and once for the co-guest. Each follows the stored choice for that contact (rows S7 and S8).
3. "Hide my IP address" protects against both. The global setting relays both connections; the per-contact setting relays the connection to that one contact.

The host's address reaches only the two guests whom the host chose. So the host's challenge screen shows W-IP or the line of S8 per guest and needs no extra line.

Until slice 7 of the [UI spec](../plans/2026-12-15-online-ui.spec.md) builds the screens of step 2, a build declines every challenge with a third person as DECLINE `unsupported`, without a prompt and without listing it, so that no guest can accept a game whose co-guest the screen does not name (commit `8ddc0de` of 2026-12-16; [P5 spec](../plans/2026-12-10-online-game.spec.md), "The CHALLENGE"). A challenge whose third seat is the host's AI is not declined.

**Origin:** owner decision R11 of 2026-12-14 (games of three players) and the mesh of the help spec, in which every pair has its own connection. On 2026-12-15 a review found that layers 1 and 2 named only one other player. The three steps are this ADR's proposal. **Rationale:** GDPR Art. 13(1)(e) asks for the recipients (R16). The guest did not choose the co-guest for this game. So the guest learns the name, and can hide the address, before the address leaves the device. This follows design rule 4. **Limits:** this covers games of three people in which all three are contacts of each other. A game with an AI seat adds no recipient, because the AI runs on the host's device. Co-players who are not contacts follow the paragraph above. Whether the co-guest counts as a new category of recipient, which would be a material change ([Consent record and versioning](#consent-record-and-versioning)), is a legal question. Until the first public release the consent version stays 1.0 and only the hash changes. The online mode may be released before step 3 of the help spec ships. Then this ADR proposes to treat the new sentences as a material change, to be safe. The consent version rises, and the app shows W-CHANGE (row S4).

#### Labels of the controls

The first column of the Controls table names each control in this ADR. The UI shows the labels below.

| Control | English label | German label | Taken from |
|---|---|---|---|
| Online mode | Online mode | Online-Modus | W-OFF |
| Go online, Go offline | Go online · Go offline | Online gehen · Offline gehen | W-TAB |
| Hide my IP address from other players (all games) | Hide your IP address in all games | IP-Adresse in allen Spielen verbergen | W-DETAILS |
| Hide my IP address for this contact, on the contact page | Hide your IP address in games with this contact | IP-Adresse in Spielen mit diesem Kontakt verbergen | W-DETAILS |
| Hide my IP address for this contact, in the challenge screen | Hide my IP address in games with [name] | Meine IP-Adresse in Spielen mit [name] verbergen | W-IP |
| Show me online only in the lobby | Show me online only in the lobby | Nur in der Lobby online zeigen | W-DETAILS |
| Hide my presence from this contact | Hide from this contact; below the switch, the rest of the W-DETAILS line | Vor diesem Kontakt verbergen; unter dem Schalter der Rest der Zeile aus W-DETAILS | W-DETAILS |
| Delete contact | Delete this contact | Diesen Kontakt löschen | W-DETAILS |
| Rename contact | Rename contact | Kontakt umbenennen | this table |
| Saved games | Delete · Delete all finished games | Löschen · Alle beendeten Spiele löschen | W-GAMES |
| Delete all online data | Delete all online data | Alle Online-Daten löschen | W-DETAILS |
| Reset online identity | Reset online identity | Online-Identität zurücksetzen | W-DETAILS |
| Privacy notice, details | More details · Privacy notice | Mehr erfahren · Datenschutzerklärung | W-CONSENT |
| The link to layer 3 in the footer of the app and of the join page, at the end of the start dialog "New game", on the About page and on the "Online privacy" page | Privacy notice and imprint | Datenschutz und Impressum | row 12 of the [owner decisions](#owner-decisions-this-adr-builds-on) |

A label taken from W-DETAILS or W-CONSENT reuses the `online.consent.` key of that line, so that the label and layer 2 never differ; a changed label therefore raises at least the text revision ([Consent record and versioning](#consent-record-and-versioning)). The W-DETAILS line "Hide from this contact" gets two keys: the label, and the rest of the line. The labels taken from W-OFF, from W-IP, from W-TAB, from W-GAMES and from this table get keys that start with `online.` but not with `online.consent.`, like the just-in-time texts.

### What the app shows when

One row per event and condition. "Blocks" means the user must answer before the action continues.

| # | Event | Condition | The app shows | Blocks | Kind |
|---|---|---|---|---|---|
| S1 | The user opens an online feature: the lobby (with the tab "Online" or, since 2026-12-27, with the link in the start dialog "New game"), "Invite a contact", or an invite link (the join page keeps the invite in memory, [ADR 0006, Decision][adr6-decision], row D9); or the user turns the Online mode switch on, on the "Online privacy" page in Settings | the stored setting "online mode" is off or absent (never turned on, or turned off since) | layer 1; no request before "Turn on online mode"; the switch stays off until then. The tap on "Turn on online mode" records the consent and takes this tab online for this page load, as "Go online" does (row S13) | yes | consent |
| S2 | as S1 | as S1 (online mode off or absent), and the app runs in a Safari tab on iOS or iPadOS, not from the Home Screen, and W-IOS has not been shown since the app started. The app tests this with `isIosSafari` and `isStandalone` in `web/src/pwa/pwa.ts`, which the existing iOS install hint of the app already uses (`web/src/ui/PwaUi.tsx`, key `pwa.install.ios`) | text W-IOS before layer 1, with "Show me how" and "Continue in Safari". "Show me how" shows the install instruction below the text of W-IOS and keeps W-IOS open, so the user can install the app and leave, or tap "Continue in Safari" afterwards. "Continue in Safari" closes W-IOS and shows layer 1 (row S1). Closing W-IOS in any other way counts as "Not now" (row S5). The app remembers in memory only that it showed W-IOS | yes, one tap | information |
| S2b | The lobby opens | online mode on, the app runs in a Safari tab on iOS or iPadOS (tested as in S2) | the one-line hint of W-IOS at the top of the lobby; the full W-IOS does not appear while the setting is on, also not in the paused state of row S4 | no | information |
| S3 | The app starts: every page load, a reload and a new tab included | online mode on, stored consent version equals the current one | nothing, and no connection: the tab is offline. The start dialog "New game" holds a plain link to the lobby, whether the online mode is on or off; the dialog loads no code of the online mode ([UI spec](../plans/2026-12-15-online-ui.spec.md), row 1.1a). The lobby and the "Online privacy" page offer "Go online" (W-TAB) | no | — |
| S3b | The app starts in a new tab | as S3, and another tab of the app is online | nothing, and no connection: this tab stays offline until its own "Go online"; the other tab stays online | no | — |
| S4 | The app starts | online mode on, stored consent version lower than the current one | no connection; the "Online privacy" page shows the switch as on and under it the line "Online mode paused" of W-CHANGE; text W-CHANGE, which takes the place of layer 1, when the user opens an online feature or taps that line; tapping the switch turns the online mode off as in row S11 | only the online features | new consent |
| S5 | The user taps "Not now" | — | nothing more; the entry points stay; S1 again only after the next user action. On the join page the invite stays in memory until the page closes, so turning the online mode on later in the same visit still continues the pairing | no | — |
| S6 | Pairing | every pairing | the SAS comparison of ADR 0006; no skip, no "verified" badge (owner decision 4) | yes | security step |
| S7 | The player challenges a contact or accepts a challenge | no IP choice stored for this contact, global "Hide my IP address" off | text W-IP inside the challenge screen, with the per-contact box. When the player sends or accepts the challenge, the app stores the choice for this contact: "hidden" if the box is ticked, "direct" if not. A player who leaves the challenge screen without sending or accepting stores nothing and sees W-IP again next time. In a game of three people the screen shows this row or row S8 once for each other player, each by the stored choice for that contact; a guest sees the line for a game of three of W-IP above them, also while the global "Hide my IP address" is on ([The IP address in a game of three people](#the-ip-address-in-a-game-of-three-people)) | part of the challenge screen | information and control |
| S8 | as S7 | a choice stored for this contact, global "Hide my IP address" off | one line: for "direct", "Direct: [name] sees your IP address · Change"; for "hidden", "Hidden: through a Cloudflare server · Change". In a game of three people, one line for each other player (row S7) | no | information |
| S9 | The connection uses the relay | first time on this device | while this game runs over the relay, a note below the action bar shows W-RELAY; a more urgent note, such as the one of an interruption, takes its place for as long as it lasts. An earlier version of this row asked for 5 seconds; the built form is the one that the [UI spec](../plans/2026-12-15-online-ui.spec.md) recommends in its open question 9. The connection strip shows the relay icon with its label. W-RELAY always has the first sentence. The second sentence, "[name] does not get your IP address in this game", shows only if all three conditions hold: (1) this player's own "Hide my IP address" is on, globally or for this contact; (2) every session of this game since the app loaded it was relay-only; (3) the player did not load the game with "Resume", as after a reload. If (2) fails, the setup messages of a session that was not relay-only have already given the other player the address ([Terms](#terms), direct path). If (3) fails, the app does not know what the earlier sessions sent, because it stores nothing about that. The app checks (2) since commit `8bc331c` and (3) since commit `0cbaef3`, both of 2026-12-27; before, the setting alone decided. The sentence speaks of this game only: an earlier direct game may have given the same player the address, and the app keeps no record of that. Until commit `79c0ebe` of 2026-12-27 it read "[name] does not see your IP address", which such a game made untrue | no | information |
| S10 | "Hide my IP address" is on, globally or for this contact; the side with the setting on asks for the relay, a room of the WebSocket relay in mode `ws` (the default) or TURN credentials in mode `turn`, and sees this row | the relay cannot be used: the server answers the client's `turn` or `room.open` request with an error ([P3 spec][spec-p3], "Client to server"), or it answers `room.open` with a `room` that has no bytes left (`bytes: 0`), or the room's time or bytes run out before the game has started, or the relayed connection fails: its ICE connection state becomes `failed`, or it is not `connected` 15 seconds after the TURN credentials arrived, or, on the WebSocket relay, the session handshake has not finished 15 seconds after the room was ready (this ADR's choice; if phase P4 sets another timeout for relayed connections, this row uses that one; the P4 spec, "Path: direct first, relay fallback, relay only", uses 15 seconds for both) | text W-RELAY-BUSY, with the first line that matches the cause ([W-RELAY-BUSY](#w-relay-and-w-relay-busy-the-relay)), and "Try later" and "Play directly this time" | yes | control |
| S11 | The user turns the online mode off | — | the switch acts at once; then text W-OFF with "Keep for later" and "Delete now"; closing W-OFF without a choice counts as "Keep for later" | no | withdrawal |
| S12 | The user opens the privacy notice | — | layer 3 | no | information |
| S13 | The user taps "Go online" | online mode on, stored consent version equals the current one; otherwise row S1 or S4 applies | this tab connects and shows presence to contacts; while "Show me online only in the lobby" is on, it connects only while the lobby or a pairing screen is open, or a game runs ([Controls](#controls)). If another tab of the app already holds the connection, this tab uses it. A dropped connection reconnects by itself until the user taps "Go offline" or the page reloads. After the server ended it on purpose (row S18), it reconnects by itself only after the end for 30 minutes without activity, while a running game must send a message through the server | no | control |
| S14 | The user taps "Go offline" | this tab is online | this tab closes its connections; the consent and all data stay. Other tabs that were online through this tab's connection show row S15 | no | control |
| S15 | The tab that holds the connection closes or goes offline | this tab is online through that tab's connection | this tab does not connect by itself; it shows line 2 of W-TAB with "Go online" | no | information and control |
| S16 | The user taps "Play online in this tab" (line 3 of W-TAB) | this tab is online through another tab's connection; games run only in the tab that holds the connection | this tab takes the connection over; a game that runs in the other tab stops there without ending: this tab lists it as a suspended game, which the player resumes with "Resume", and the other player waits meanwhile ([P5 spec](../plans/2026-12-10-online-game.spec.md), "Reload, other tabs and suspended games"; owner decision R7). The other tab stays online through this one. Nothing else takes a connection over | no | control |
| S17 | The app connects, also when it reconnects | the server's first message names a connect delay | text W-WAIT in the connection status, with the remaining seconds, until the delay has passed | no | information |
| S18 | The tab is online but not connected: the app waits before its next attempt, gave up after 10 attempts, or the server ended the connection on purpose (after 30 minutes without activity, for too much data, for a message sent too early, or at the limit of a relayed game) | — | the line of W-ENDED that matches, with the button "Reconnect"; a tap connects at once, or shortens a running wait to 1 second. Without a tap, the app connects again only while it waits or, after the end for 30 minutes without activity, when a running game must send a message through the server | no | control |
| S19 | A challenge arrives | the start position passed the check of the P5 spec, "Rules of the invitation", rule 13 | text W-CHALLENGE: whether the game is new or continued, for a continued game the board of the start position and its ply, the seat that the player would play, and the seconds left, counted from the arrival (owner decisions R2, R3 and R5). S7 or S8 stand on the same screen | no; the challenge ends by itself after 120 seconds | information and control |
| S20 | The player taps "Delete this contact" | — | text W-DELETE-CONTACT, with the number of saved games with this contact and "Keep the games" preselected (owner decision R6) | yes | control |
| S21 | The player opens the list of finished games | at least one saved game | text W-GAMES above the list: how long games stay and what goes first (owner decision R8) | no | information and control |

### Consent record and versioning

- The consent text is layer 1 (with the age line of W-AGE and the warning that W-GLOBAL repeats), layer 2, W-CHANGE, and the sections of layer 3 that describe the online mode (headings 2 and 4 to 15 of the [outline](#outline-of-the-privacy-notice-page)). Headings 1, 3 and 16 of layer 3 summarise or cover only the static app and the imprint; a change there raises only the text revision. The just-in-time texts W-IP, W-RELAY, W-RELAY-BUSY, W-OFF, W-RESET, W-IOS, W-TAB, W-WAIT, W-ENDED, W-CHALLENGE, W-DELETE-CONTACT and W-GAMES are not consent text: they repeat facts of layers 1 to 3 when the facts apply, and a change to them raises no number. Whoever changes a fact in layers 1 to 3 also checks these texts against it.
- The consent text has a **consent version**, a whole number that starts at 1, and a **text revision**, a whole number per consent version that starts at 0. The first published text is therefore version 1.0. Both stand in layer 1 and layer 3.
- Phase P6 keeps both numbers, the date of the text revision and the date of the last check of Cloudflare's DPF listing as constants in one new source file in `web/src/online/`, for example a file `consent.ts`, which does not exist yet. The app shows these values in the square brackets of W-CONSENT, W-DETAILS and layer 3; layer 3 holds a placeholder for each value, not the value itself, so a new date changes no hashed text. The test of [Consequences](#consequences) compares the stored consent version with this constant.
- The texts of layers 1 and 2 and of W-CHANGE get i18n keys that start with `online.consent.` in `web/src/i18n/en.json` and `web/src/i18n/de.json`; the just-in-time texts get keys that start with `online.` but not with `online.consent.`. Layer 3 is one page per language; phase P8 decides whether it lives in these files, then also under `online.consent.`, or in page files of its own. Whoever changes a consent text raises the numbers in the same commit. A unit test of phase P6 makes sure that no such change goes unnoticed. It computes a SHA-256 hash over the English and German values of all `online.consent.` keys, and over the whole layer 3 page files if phase P8 uses them. It compares that hash with a hash stored in the same source file as the constants. So a changed text fails the test until the author stores the new hash. The test enforces only the hash, not the numbers: storing the new hash alone makes it pass. The author raises the numbers, and because the hash and the numbers stand in the same file, whoever reviews the commit sees whether both changed. Every change of layer 3 raises at least the text revision, so the hash may cover all of it. The test cannot tell a material change from another one; the author decides that by the list below. Until the first public release the numbers stay at 1.0, because nobody has consented to an earlier text; only the hash changes.
- The owner updates the DPF check date after each check of the listing ([Consequences](#consequences), "Before public launch"; [When to revisit](#when-to-revisit)). A new date alone raises neither number. If the listing shows Cloudflare as no longer "Active", the transfer basis changes to the SCC, and that is a material change.
- The app writes a consent record when the user taps "Turn on online mode" in layer 1 or "Keep online mode on" in W-CHANGE. The record holds the consent version, the text revision, the language and the time in UTC. The new record replaces the old one, so row S4 does not fire again. "Turn it off" in W-CHANGE acts like the switch in Settings (row S11). The record never leaves the device.
- The stored setting "online mode" (on or off) is separate from the record. Rows S1, S3, S3b, S4 and S13 read the setting; rows S3, S3b, S4 and S13 also read the consent version in the record. The setting and the record are preconditions of going online, never its cause: at every page load the app starts offline, and only the tap of row S13 or of layer 1 takes a tab online (owner decision 7). The app stores nothing about going online: no flag, no time and no "remember my choice". If the setting is on but no record exists, or the record holds a consent version higher than the current one (after a rollback of the app), the app sets the setting to off and connects nothing; the next user action that opens an online feature shows layer 1 (row S1). Turning the online mode off sets the setting to off and adds the time of withdrawal in UTC to the record. "Keep for later" keeps that ended record; "Delete now" deletes it with the other online data.
- A **material change** raises the consent version and resets the text revision to 0. Material changes are: a new purpose; a new recipient or processor; a new country or region of processing beyond what layer 1 already says (Cloudflare's worldwide locations and the USA), for example a new provider in another country, or giving up the jurisdiction `eu` of the Durable Object after layer 3 has named it (a new Cloudflare location is no material change); a new category of data; a longer storage period; another controller; another legal basis; a change in how users exercise their rights. This list follows WP260 rev.01 paras. 29 and 30, which name "enlargement of the categories of recipients or introduction of transfers to a third country" as fundamental changes.
- Every other change, such as a typo, clearer wording or a new translation, raises only the text revision. The app does not ask again; layer 3 shows the new date.
- After a material change the app shows text W-CHANGE instead of layer 1, before any connection (row S4). W-CHANGE lists in one to three lines what changed and why, and links to layer 3.
- The repository keeps the texts in `web/src/i18n/en.json` and `web/src/i18n/de.json`, the layer 3 pages wherever phase P8 puts them, and a "Changes" list in layer 3. The git history is the archive of every version.
- Turning the online mode off ends the consent. Turning it on again shows layer 1 again, because a new consent needs the information again.

**Origin:** GDPR Art. 7(1) and 13(3); WP260 rev.01 paras. 29 to 31; the plan's rule that the consent is versioned ([Context](#context), item 3). **Rationale:** the record lets the app tell which text a user accepted without any server-side data; the split into version and revision keeps the app from asking again for a typo, which would train users to click through (B5). **Limits:** the record is on the device, so it proves nothing to a third party by itself; whether the code, the tests and the git history together demonstrate consent is lawyer point [L8](#points-for-a-lawyer).

### What the app never does

1. It sends no request to the signalling server, to STUN or to TURN before the user taps "Turn on online mode", and none after the user turns the online mode off. An end-to-end test checks both; it extends the plan's test, which checks only requests to the Worker before consent ([Context](#context), item 1).
2. It pre-selects nothing, highlights neither answer, and gives "Not now" the same size, style and colour as "Turn on online mode".
3. It shows the consent screen only after a user action: no pop-up at app start, no timer, no badge or red dot, no reminder after "Not now".
4. It makes the offline game neither worse nor busier when the user refuses.
5. It never falls back to a direct path while "Hide my IP address" is on (design rule 7).
6. It uses no emotional pressure ("Your friends are waiting", "Don't miss out") and no shaming refusal text ("No, I prefer playing alone").
7. It never hides the switch that turns the online mode off and adds no step to turning it off; only the irreversible actions "Delete" and "Reset" ask for confirmation.
8. It keeps the meaning of a setting across versions; a changed meaning is a material change.
9. It makes no claim beyond the facts: no "verified" badge (owner decision 4), and no "anonymous", "GDPR compliant", "EU servers" or "no data leave your device".
10. It contains no analytics, tracking, advertising or third-party embeds.
11. It never mixes consent into terms of use, into the SAS step or into the iOS warning.
12. It asks for no age and stores none.
13. It never goes online by itself. After every page load, a reload and a new tab included, it sends no request to the signalling server, to STUN or to TURN until the user taps "Go online" in that tab, also when the user consented before; a stored consent or setting never starts a connection, and nothing remembers the last tap. After "Go offline" it sends none until the next tap. A tab whose connection came from another tab does not connect by itself when that tab closes; it asks (row S15). Inside one running session, between a tap and "Go offline" or the next page load, a dropped connection may reconnect by itself with a bounded backoff, except after the server ended it on purpose; then only the user's tap on "Reconnect" connects it, or, after the end for 30 minutes without activity, a running game that must send a message through the server (owner decision D11; row S18; P3 spec, rule C6). An end-to-end test checks the page load, the reload, the new tab and "Go offline".

**Origin:** EDPB Guidelines 03/2022 (deceptive design patterns); EDPB 05/2020 paras. 87 to 89 and 114; the CNIL campaigns on refusing as easily as accepting; owner decisions 2 and 4; the plan (no request before consent); item 13: owner decision 7 (D8 of 2026-12-08). **Rationale:** each item removes one pattern that the studies of B3, B5 and B10 show to shift choices or to wear out attention. **Limits:** items 1 and 13 do not cover the download of the app itself from its host (D1), which happens before any choice and is covered by layer 3.

## Draft UI texts

These are drafts for phase P6. The owner decides whether they stay ([open question 9](#open-questions-for-the-owner)). They target grade 8. The English layer 1 had 290 words and a Flesch-Kincaid grade of about 4.4, measured on 2026-12-08 over the English draft of W-CONSENT below, after the sentences on going online of owner decision 7 were added (on 2026-12-06 the draft had 261 words and a grade of about 4.5), with headings, buttons, links and the small print. The method: drop the Markdown marks; a word is any space-separated token with a letter or digit, so a placeholder such as `<operator name>` counts as two words; a sentence ends at ".", "!" or "?", and a line without one, such as a heading or the button row, counts as one sentence; syllables are groups of the vowels a, e, i, o, u and y per word, minus one when the word has more than one group and ends in "e" but not in "le"; at least one per word; grade = 0.39 × words per sentence + 11.8 × syllables per word − 15.59. The syllable rule is a heuristic, and counting headings and button rows as sentences lowers the grade, so the real grade is likely somewhat higher (inferred). On 2026-12-15 the bullet on move help (owner decisions R10 and R12) added 32 words: a reproduction of the method in Python counts 290 words and a grade of about 4.5 for the draft before that bullet, and 322 words and a grade of about 4.6 after it. Later on 2026-12-15 the bullet on the IP address got sentences on games of three people, 37 words more. The same reproduction counts 359 words and a grade of about 4.7. The German texts were not measured. The German texts use "du", as the app does (`web/src/i18n/de.json`). Square brackets mark values that the app fills in, angle brackets the operator's details. Each text has an ID that phase P6 maps to i18n keys.

Two facts of the [Data inventory](#data-inventory) shape the texts. First, the names that a player types for contacts never leave the device. The server learns no names; a contact learns presence, fingerprint, public keys, the moves ([ADR 0006, "Who learns what"][adr6-who]), the help level of each move (row D16) and, unless the player hides it, the IP address, through the setup messages and on a direct path ([Terms](#terms), direct path; [ADR 0006, Residual risks][adr6-risks], item 2). Second, Cloudflare publishes no retention period for the IP addresses it processes at its edge, for STUN or for TURN ([privacy policy][cf-privacy], [TURN FAQ (frequently asked questions)][cf-turn-faq], read). The texts therefore say "Cloudflare does not say how long it keeps IP addresses" instead of a number.

### W-CONSENT: layer 1

**English**

> **Play online with your contacts**
>
> Online mode lets you play with people you add as contacts. It stays off until you turn it on. Even then, the app always starts offline. It goes online only when you tap "Go online", each time you open it.
>
> **What happens when you turn it on**
>
> - Your device connects to Cloudflare, a company that runs servers for this app. This is how your contacts find you and how games start. Cloudflare sees your IP address, your address on the internet. It can show roughly where you are and which internet provider you use.
> - Your moves are encrypted. Only the players of the game can read them. Nobody else can, not Cloudflare and not the operator.
> - Unless you hide your IP address, the other player can see it. When three people play, both others can see it. The player who challenges you chooses the third player, and you see who it is before you accept. You can hide your IP address in all games or from single contacts. The connection then runs through a Cloudflare server.
> - The other players see which move help you use: none, targets or AI. Each of your moves carries this level, and moves made with AI help are marked, also in saved games.
> - Your online identity and your contacts are saved only on this device. There is no account.
>
> **⚠ Your data can leave your country and the EU**
>
> Cloudflare is a US company with servers all over the world. Your IP address goes to the Cloudflare server nearest to you. That server can be in another country, also outside the EU. Cloudflare can also send data to the USA, where authorities can demand data from US companies.
>
> If you are under 16, a parent or guardian must agree first.
>
> You can turn online mode off at any time in Settings. While you are offline or online mode is off, the app sends nothing for it. By tapping "Turn on online mode", you agree to this and go online now.
>
> [Turn on online mode] [Not now]
>
> More details · Privacy notice
>
> Operator: `<operator name>`, `<contact address>`. Text version [n].[r] of [date].

**Deutsch**

> **Online mit deinen Kontakten spielen**
>
> Im Online-Modus spielst du mit Menschen, die du als Kontakt hinzugefügt hast. Er bleibt aus, bis du ihn einschaltest. Auch danach startet die App immer offline. Sie geht nur online, wenn du auf „Online gehen“ tippst, jedes Mal, wenn du sie öffnest.
>
> **Was passiert, wenn du ihn einschaltest**
>
> - Dein Gerät verbindet sich mit Cloudflare. Diese Firma betreibt Server für diese App. So finden dich deine Kontakte, und so starten Spiele. Cloudflare sieht dabei deine IP-Adresse, also deine Adresse im Internet. Sie zeigt ungefähr, wo du bist und welchen Internetanbieter du nutzt.
> - Deine Züge sind verschlüsselt. Nur die Spieler der Partie können sie lesen. Sonst niemand, auch nicht Cloudflare oder der Betreiber.
> - Wenn du deine IP-Adresse nicht verbirgst, kann dein Mitspieler sie sehen. Spielen drei Menschen, können beide anderen sie sehen. Wer dich herausfordert, wählt den dritten Spieler aus, und du siehst vor dem Annehmen, wer es ist. Du kannst deine IP-Adresse in allen Spielen verbergen oder vor einzelnen Kontakten. Die Verbindung läuft dann über einen Server von Cloudflare.
> - Deine Mitspieler sehen, welche Zughilfe du nutzt: keine, Zielfelder oder KI. Jeder deiner Züge trägt diese Stufe mit, und Züge mit KI-Hilfe werden markiert, auch in gespeicherten Spielen.
> - Deine Online-Identität und deine Kontakte speichert nur dieses Gerät. Es gibt kein Konto.
>
> **⚠ Deine Daten können dein Land und die EU verlassen**
>
> Cloudflare ist eine Firma aus den USA mit Servern auf der ganzen Welt. Deine IP-Adresse geht an den Cloudflare-Server, der dir am nächsten ist. Dieser Server kann in einem anderen Land stehen, auch außerhalb der EU. Cloudflare kann Daten auch in die USA schicken. Dort können Behörden Daten von US-Firmen verlangen.
>
> Wenn du unter 16 bist, muss zuerst ein Elternteil oder eine andere sorgeberechtigte Person zustimmen.
>
> Du kannst den Online-Modus jederzeit in den Einstellungen ausschalten. Solange du offline bist oder der Online-Modus aus ist, sendet die App nichts für den Online-Modus. Mit „Online-Modus einschalten“ stimmst du dem zu und gehst jetzt online.
>
> [Online-Modus einschalten] [Jetzt nicht]
>
> Mehr erfahren · Datenschutzerklärung
>
> Betreiber: `<operator name>`, `<contact address>`. Textversion [n].[r] vom [date].

### W-DETAILS: layer 2

Each heading is a section that expands. The app fills in the square brackets: [date] is the date of the last check of Cloudflare's DPF listing, from the constants of [Consent record and versioning](#consent-record-and-versioning); [link] is the in-app link to the privacy notice page (layer 3).

**English**

> **What goes where**
>
> - To Cloudflare's game server: your IP address, the time, and secret codes that let your contacts find you. The server does not save your IP address. To stop abuse, it keeps a scrambled form of it while you are connected, and it counts your requests under this form. Cloudflare does not say how long it keeps these counters. When the game server passes a game on, it also keeps the scrambled form of the player who asked for that. It deletes it about 5 minutes after the relay room ends, or earlier (next point but one).
> - To Cloudflare's connection helper (STUN): your IP address, so that your device can find a direct path to each other player.
> - To Cloudflare's game server, when it passes a game on: your encrypted moves, when you play and how much data you send. This happens only when a direct path does not work or when one of you hides the IP address. The server cannot read your moves and does not save them. In its memory it keeps a record of your pair. The record holds your pair's code for that day, how much data you both sent through it that day, and the scrambled IP address of the player who asked for the relay. The server deletes the scrambled address about 5 minutes after the relay room ends, or earlier. A room ends at most 2 hours after it was opened or last extended. It deletes the rest of the record at midnight UTC at the end of that day, or when the room ends if that is later. If one of you is still connected with that day's code then, the record goes when you have both left. If the operator switches this relay to Cloudflare's TURN service, TURN gets the IP addresses of the players, when you play and how much data you send; the game itself stays encrypted.
> - To the other players: your IP address, unless you hide it. Their apps get it while the game is set up, also if the game then runs through a Cloudflare server. Also which move help you use (none, targets or AI): with each of your moves, and whenever you change it. It is what your app reports; their apps save it with the game.
> - When three people play, the same goes to both other players. The player who challenges you chooses the third player. The challenge shows who it is, and before you accept you can hide your IP address from each of the two.
> - When you add a contact, the server keeps encrypted pairing data for at most 49 hours. After that, Cloudflare's backups can bring them back for up to 30 days.
> - Invite links: anyone who sees your link can try to use it for 24 hours. Show the QR code in person when you can.
>
> **How long**
>
> Cloudflare does not say how long it keeps IP addresses. It shows the operator a sample of the requests to the app and to the game server, with their IP addresses, for up to 31 days. The same holds for requests that the firewall blocks. Finished online games stay on your device for 90 days, at most 200 of them. Everything else on your device stays until you delete it or your browser removes it (see "On this device").
>
> **Where**
>
> Cloudflare handles your data at the location nearest to you and at the location of the game server. The game server has one location for all players, which Cloudflare chooses. Cloudflare can send your data to the USA. The EU has decided that US companies on the "Data Privacy Framework" list protect data well enough. Cloudflare is on that list (checked on [date]). A court case against this EU decision is open. If the decision falls, Cloudflare's contract uses the EU's standard contract clauses instead.
>
> **On this device**
>
> This device saves:
>
> - your online identity (a secret key),
> - your contacts, with the names you gave them,
> - your online games with all their moves and the move help of each move; finished games for 90 days, at most 200, and the oldest go first when the device runs short of storage,
> - a note of what you agreed to.
>
> The moves of a game also stand in the page address, so your browser history keeps them, without names. "Delete all online data" does not clear your browser history.
>
> Backups of your device can contain these data too. Anyone with such a backup could pretend to be you to your contacts. If you lose a device or a backup, use "Reset online identity". On iPhone and iPad, Safari can delete these data if you do not use the app for a while. Add the app to your Home Screen to keep them.
>
> **Why, and on what legal basis**
>
> To let you play online: your consent. To stop abuse, such as floods of requests, the server limits requests per IP address: legitimate interest. Both legal bases come from Article 6(1) of the EU's General Data Protection Regulation (GDPR), points (a) and (f). The operator itself does not collect or store any IP addresses. The operator looks at what Cloudflare shows (see "How long") only to investigate a fault or a case of abuse, or to answer you when you ask about your own data.
>
> **Your choices**
>
> In Settings › Online privacy:
>
> - Go online and go offline; the lobby has the same buttons. The app starts offline each time you open it
> - Turn online mode off
> - Hide your IP address in all games
> - Show me online only in the lobby
> - Delete all online data
> - Reset online identity
>
> On the page of a contact, which Online privacy links to:
>
> - Hide your IP address in games with this contact
> - Hide from this contact: neither of you sees the other online, and you cannot play each other
> - Delete this contact; the app asks whether your games with this contact go too
>
> In the list of finished games: delete one game, or all of them.
>
> **Who is responsible**
>
> `<operator name>`, `<postal address>`, `<contact address>`. Full privacy notice: [link].

**Deutsch**

> **Was wohin geht**
>
> - An den Spielserver von Cloudflare: deine IP-Adresse, die Uhrzeit und geheime Codes, über die dich deine Kontakte finden. Der Server speichert deine IP-Adresse nicht. Um Missbrauch zu stoppen, behält er eine unkenntlich gemachte Form davon, solange du verbunden bist, und zählt deine Anfragen unter dieser Form. Cloudflare sagt nicht, wie lange es diese Zähler speichert. Wenn der Spielserver ein Spiel weiterleitet, behält er auch die unkenntlich gemachte Form des Spielers, der darum gebeten hat. Er löscht sie etwa 5 Minuten, nachdem der Weiterleitungsraum endet, oder früher (übernächster Punkt).
> - An den Verbindungshelfer von Cloudflare (STUN): deine IP-Adresse. So findet dein Gerät einen direkten Weg zu jedem Mitspieler.
> - An den Spielserver von Cloudflare, wenn er ein Spiel weiterleitet: deine verschlüsselten Züge, wann ihr spielt und wie viele Daten ihr sendet. Das passiert nur, wenn kein direkter Weg klappt oder wenn einer von euch seine IP-Adresse verbirgt. Der Server kann deine Züge nicht lesen und speichert sie nicht. In seinem Arbeitsspeicher behält er einen Eintrag zu eurem Paar. Der Eintrag enthält den Code eures Paares für diesen Tag, wie viele Daten ihr beide an diesem Tag über ihn gesendet habt, und die unkenntlich gemachte IP-Adresse des Spielers, der die Weiterleitung angefragt hat. Die unkenntlich gemachte Adresse löscht der Server etwa 5 Minuten, nachdem der Weiterleitungsraum endet, oder früher. Ein Raum endet höchstens 2 Stunden, nachdem er geöffnet oder zuletzt verlängert wurde. Den Rest des Eintrags löscht er um Mitternacht UTC am Ende dieses Tages, oder wenn der Raum endet, falls das später ist. Ist dann noch einer von euch mit dem Code dieses Tages verbunden, verschwindet der Eintrag, sobald ihr beide gegangen seid. Stellt der Betreiber diese Weiterleitung auf den TURN-Dienst von Cloudflare um, bekommt TURN die IP-Adressen der Spieler, wann ihr spielt und wie viele Daten ihr sendet; das Spiel selbst bleibt verschlüsselt.
> - An deine Mitspieler: deine IP-Adresse, wenn du sie nicht verbirgst. Ihre Apps bekommen sie, während das Spiel aufgebaut wird, auch wenn das Spiel dann über einen Server von Cloudflare läuft. Außerdem, welche Zughilfe du nutzt (keine, Zielfelder oder KI): mit jedem deiner Züge und bei jeder Änderung. Das meldet deine App; die Apps deiner Mitspieler speichern es mit dem Spiel.
> - Spielen drei Menschen, geht dasselbe an beide anderen. Wer dich herausfordert, wählt den dritten Spieler aus. Die Herausforderung zeigt, wer es ist, und vor dem Annehmen kannst du deine IP-Adresse vor jedem der beiden verbergen.
> - Wenn du einen Kontakt hinzufügst, hält der Server verschlüsselte Daten dafür höchstens 49 Stunden. Danach können Sicherungen von Cloudflare sie noch bis zu 30 Tage lang zurückholen.
> - Einladungslinks: Wer deinen Link sieht, kann ihn 24 Stunden lang ausprobieren. Zeig lieber den QR-Code, wenn ihr euch trefft.
>
> **Wie lange**
>
> Cloudflare sagt nicht, wie lange es IP-Adressen speichert. Es zeigt dem Betreiber bis zu 31 Tage lang eine Stichprobe der Anfragen an die App und an den Spielserver, mit ihren IP-Adressen. Das gilt auch für Anfragen, die die Firewall blockiert. Beendete Online-Spiele bleiben 90 Tage auf deinem Gerät, höchstens 200 davon. Alles andere auf deinem Gerät bleibt, bis du es löschst oder dein Browser es entfernt (siehe „Auf diesem Gerät“).
>
> **Wo**
>
> Cloudflare verarbeitet deine Daten am Standort, der dir am nächsten ist, und am Standort des Spielservers. Der Spielserver hat einen einzigen Standort für alle Spieler, den Cloudflare auswählt. Cloudflare kann deine Daten in die USA schicken. Die EU hat entschieden: US-Firmen auf der Liste des „Data Privacy Framework“ schützen Daten ausreichend. Cloudflare steht auf dieser Liste (geprüft am [date]). Gegen diese Entscheidung der EU läuft ein Gerichtsverfahren. Fällt die Entscheidung, gelten in Cloudflares Vertrag stattdessen die Standardvertragsklauseln der EU.
>
> **Auf diesem Gerät**
>
> Dieses Gerät speichert:
>
> - deine Online-Identität (einen geheimen Schlüssel),
> - deine Kontakte, mit den Namen, die du ihnen gegeben hast,
> - deine Online-Spiele mit allen Zügen und der Zughilfe jedes Zuges; beendete Spiele 90 Tage lang, höchstens 200, und die ältesten gehen zuerst, wenn der Speicher des Geräts knapp wird,
> - einen Vermerk, wozu du zugestimmt hast.
>
> Die Züge eines Spiels stehen auch in der Adresse der Seite, deshalb behält dein Browserverlauf sie, ohne Namen. „Alle Online-Daten löschen“ leert deinen Browserverlauf nicht.
>
> Auch Sicherungskopien deines Geräts können diese Daten enthalten. Wer so eine Sicherung hat, könnte sich bei deinen Kontakten als du ausgeben. Wenn du ein Gerät oder eine Sicherung verlierst, nutze „Online-Identität zurücksetzen“. Auf iPhone und iPad kann Safari diese Daten löschen, wenn du die App eine Weile nicht nutzt. Füge die App zum Home-Bildschirm hinzu, damit sie bleiben.
>
> **Warum, und auf welcher Rechtsgrundlage**
>
> Damit du online spielen kannst: deine Einwilligung. Um Missbrauch zu stoppen, etwa eine Flut von Anfragen, begrenzt der Server die Anfragen je IP-Adresse: berechtigtes Interesse. Beide Rechtsgrundlagen stehen in Art. 6 Abs. 1 der Datenschutz-Grundverordnung (DSGVO) der EU, Buchstaben a und f. Der Betreiber erhebt und speichert selbst keine IP-Adressen. Was Cloudflare ihm anzeigt (siehe „Wie lange“), sieht er sich nur an, um eine Störung oder einen Missbrauch zu untersuchen oder um dir zu antworten, wenn du nach deinen eigenen Daten fragst.
>
> **Deine Möglichkeiten**
>
> Unter Einstellungen › Online-Privatsphäre:
>
> - Online gehen und offline gehen; die Lobby hat dieselben Knöpfe. Die App startet jedes Mal offline, wenn du sie öffnest
> - Online-Modus ausschalten
> - IP-Adresse in allen Spielen verbergen
> - Nur in der Lobby online zeigen
> - Alle Online-Daten löschen
> - Online-Identität zurücksetzen
>
> Auf der Seite eines Kontakts, auf die Online-Privatsphäre verlinkt:
>
> - IP-Adresse in Spielen mit diesem Kontakt verbergen
> - Vor diesem Kontakt verbergen: Ihr seht einander nicht online und könnt nicht miteinander spielen
> - Diesen Kontakt löschen; die App fragt, ob deine Spiele mit diesem Kontakt mitgehen
>
> In der Liste der beendeten Spiele: ein Spiel löschen oder alle.
>
> **Wer verantwortlich ist**
>
> `<operator name>`, `<postal address>`, `<contact address>`. Vollständige Datenschutzerklärung: [link].

### W-GLOBAL: the warning on its own

The "Online privacy" page in Settings and heading 6 of layer 3 repeat the warning of layer 1 word for word, under the same heading, so that the user meets one wording everywhere. On the "Online privacy" page the warning stands at the top, above the switch, and shows also while the online mode is off; which controls the page shows in that state says the paragraph after the table of [Controls](#controls).

### W-IP: before the first game with a contact

**English**

> **Your IP address in games with [name]**
>
> [name] can see your IP address. It shows roughly where you are and which internet provider you use.
>
> [ ] Hide my IP address in games with [name]
>
> The game then runs through a Cloudflare server. It can be a little slower.

**Deutsch**

> **Deine IP-Adresse in Spielen mit [name]**
>
> [name] kann deine IP-Adresse sehen. Sie zeigt ungefähr, wo du bist und welchen Internetanbieter du nutzt.
>
> [ ] Meine IP-Adresse in Spielen mit [name] verbergen
>
> Das Spiel läuft dann über einen Server von Cloudflare. Es kann etwas langsamer sein.

**Line for a game of three people.** A guest's challenge screen shows this line above W-IP or the line of row S8. These then appear once for the host and once for the co-guest (rows S7 and S8; [The IP address in a game of three people](#the-ip-address-in-a-game-of-three-people)). The first `[name]` is the host, the second the co-guest. While the global "Hide my IP address" is on, the app shows the second form and no W-IP. In the box of W-IP, "games with [name]" covers games of two and of three with that contact.

English:

> [name] also invited [name] to this game. Your app connects to both of them. Below, you see for each of them whether they get your IP address, and you can change it.
>
> While "Hide my IP address" is on in all games: [name] also invited [name] to this game. Your app connects to both of them. Your IP address stays hidden from both, because you hide it in all games.

Deutsch:

> [name] hat auch [name] zu diesem Spiel eingeladen. Deine App verbindet sich mit beiden. Darunter siehst du für beide einzeln, ob sie deine IP-Adresse bekommen, und kannst das ändern.
>
> Solange „IP-Adresse in allen Spielen verbergen“ an ist: [name] hat auch [name] zu diesem Spiel eingeladen. Deine App verbindet sich mit beiden. Deine IP-Adresse bleibt vor beiden verborgen, weil du sie in allen Spielen verbirgst.

### W-RELAY and W-RELAY-BUSY: the relay

W-RELAY-BUSY starts with one of six first lines, chosen by the cause (row S10). Two kinds of limit restart at a known time. Each daily budget restarts at 00:00 UTC. A room of the WebSocket relay ends 2 hours after it opened ([P3 spec][spec-p3], "Relay mode and the WebSocket relay", proposal there). The server answers `turn_unavailable` both when the daily TURN budget is used up and when Cloudflare's TURN service fails ([P3 spec][spec-p3], "TURN credentials" and "Failure modes"). The app cannot tell the two causes apart, so line A names both. Lines A, E and F give the time at which a limit restarts; no line promises a time by which the relay works again.

Line F and the line "relay limit" of [W-ENDED](#w-wait-and-w-ended-connecting-and-reconnecting) use the placeholder `[local time when your limits restart]`. The room's end is the arrival of the `room` reply plus its `ms`. After a reply with `bytes: 0`, the placeholder is the room's end. The reason: the server answers `room_unavailable` (line E) when the pair's daily budget of 16,000,000 bytes is used up. So `bytes: 0` means that the room's 4,000,000 bytes are used up, and the next room opens at the room's end. In every other case the placeholder is the later of the room's end and the next 00:00 UTC. The reason: `bytes` is the smaller of what the room and the daily budget still allow, so the app cannot tell which one ran out. At the later time both have restarted ([P3 spec][spec-p3], "Relay mode and the WebSocket relay", numbers proposed there).

| Cause | First line |
|---|---|
| `turn_unavailable` | A |
| `rate_limited` or `turn_busy` | B |
| `no_peer` | C |
| the relayed connection fails | D |
| `not_subscribed` or `bad_request` | D |
| `room_unavailable` (relay mode `ws`) | E |
| a `room` reply with `bytes: 0`, or the room's time or bytes run out before the game has started (relay mode `ws` or `both`) | F |

The server answers `not_subscribed` when the asking connection does not hold the token, and `bad_request` when a field is malformed ([P3 spec][spec-p3], "Client to server" and "TURN credentials"). A correct client sends `turn` only for a token it holds and in the format of the spec, so both answers mean a fault of the app or a lost subscription, not a busy relay. Line D is therefore the honest description.

"Try later" ends this game start: the app closes the challenge screen, ends the challenge or the acceptance, and tells the other player through an app message that the game did not start; in a game of three people it tells both other players. App messages are the encrypted messages between the two apps whose format phase P5 defines, among them the challenge and its acceptance ([ADR 0006, Signalling blobs](0006-online-crypto-suite-and-threat-model.md#signalling-blobs)); the challenge screen has no game connection yet, so this message goes as a setup message through the server, like the challenge itself; phase P6 writes that text. The app does not retry on its own; the player challenges again later. "Play directly this time" starts this one game as if "Hide my IP address" were off, so the contact [name] of the text gets the IP address; the stored choice for the contact and the global setting stay as they are. The choice holds for every later session of that game ([P5 spec](../plans/2026-12-10-online-game.spec.md), "Sessions and reconnect"). In a game of three people the choice acts only on the connection to the co-player that the text names, whose relay failed. The other connection keeps its setting, so a co-player from whom the player hid the address still gets none. The [help spec](../plans/2026-12-14-online-help-and-three-players.spec.md) wants this ("Every P5 session rule holds per link", section "The mesh: links, sessions and attempts"). `relayChoice` in `web/src/online/game/mesh-game.ts` follows it since commit `f3698a1` of 2026-12-15, tested in `web/src/online/game/mesh-game.relaychoice.test.ts`. If both relays failed, the second connection shows its own W-RELAY-BUSY afterwards.

**English**

> W-RELAY with the second sentence (conditions: row S9): Connected through a Cloudflare server. [name] does not get your IP address in this game.
>
> W-RELAY, otherwise: Connected through a Cloudflare server.
>
> Label of the relay icon (row S9): Via Cloudflare
>
> W-RELAY-BUSY:
>
> - A: The Cloudflare server for hidden IP addresses is not available right now. Either it has a problem, or its daily limit for all players is used up. The daily limit starts again at [local time of 00:00 UTC].
> - B: The Cloudflare server is busy right now, or you asked for it too often. Wait a few minutes, then try again.
> - C: The Cloudflare server for hidden IP addresses cannot connect you and [name]. This happens when [name] is no longer online, or when you both use the same internet connection, for example the same Wi-Fi.
> - D: The connection through the Cloudflare server failed.
> - E: The Cloudflare server cannot pass on this game right now. If you and [name] already played a lot through it today, your daily limit may be used up. It starts again at [local time of 00:00 UTC].
> - F: You and [name] reached the time or data limit of the Cloudflare server for your games. These limits start again at [local time when your limits restart] at the latest.
>
> Or play directly this time; then [name] sees your IP address.
>
> [Try later] [Play directly this time]

**Deutsch**

> W-RELAY mit dem zweiten Satz (Bedingungen: Zeile S9): Verbunden über einen Server von Cloudflare. [name] bekommt in diesem Spiel deine IP-Adresse nicht.
>
> W-RELAY, sonst: Verbunden über einen Server von Cloudflare.
>
> Beschriftung des Relay-Symbols (Zeile S9): Über Cloudflare
>
> W-RELAY-BUSY:
>
> - A: Der Cloudflare-Server für verborgene IP-Adressen ist gerade nicht erreichbar. Entweder hat er ein Problem, oder sein Tageslimit für alle Spieler ist aufgebraucht. Das Tageslimit beginnt um [Ortszeit von 00:00 UTC] neu.
> - B: Der Cloudflare-Server ist gerade ausgelastet, oder du hast ihn zu oft angefragt. Warte ein paar Minuten und versuch es dann noch einmal.
> - C: Der Cloudflare-Server für verborgene IP-Adressen kann dich nicht mit [name] verbinden. Das passiert, wenn [name] nicht mehr online ist oder wenn ihr dieselbe Internetverbindung nutzt, zum Beispiel dasselbe WLAN.
> - D: Die Verbindung über den Cloudflare-Server ist fehlgeschlagen.
> - E: Der Cloudflare-Server kann dieses Spiel gerade nicht weiterleiten. Wenn du und [name] heute schon viel darüber gespielt habt, ist euer Tageslimit vielleicht aufgebraucht. Es beginnt um [Ortszeit von 00:00 UTC] neu.
> - F: Du und [name] habt das Zeit- oder Datenlimit des Cloudflare-Servers für eure Spiele erreicht. Diese Limits beginnen spätestens um [Ortszeit, zu der eure Limits neu beginnen] neu.
>
> Oder spiel dieses Mal direkt; dann sieht [name] deine IP-Adresse.
>
> [Später versuchen] [Dieses Mal direkt spielen]

### W-OFF: withdrawal

**English**

> Switch on the Online privacy page: **Online mode** · On: you can go online with "Go online". The app starts offline each time you open it. While you are online, your contacts can see it; the settings below can limit that.
>
> After turning it off: **Online mode is off.** The app has closed all online connections. Your online identity and your contacts are still saved on this device, so you can turn online mode on again later.
>
> [Keep for later] [Delete now]
>
> Before deleting: **Delete all online data?** This deletes your online identity, your contacts, your open invites, your online games and your online settings on this device. You cannot undo this. To play again, you have to add each contact again. Ask your contacts to delete you from their list. Game links in your browser history stay until you clear it.
>
> [Delete] [Cancel]

**Deutsch**

> Schalter auf der Seite Online-Privatsphäre: **Online-Modus** · An: Mit „Online gehen“ gehst du online. Die App startet jedes Mal offline, wenn du sie öffnest. Solange du online bist, sehen deine Kontakte das; die Einstellungen darunter können das einschränken.
>
> Nach dem Ausschalten: **Der Online-Modus ist aus.** Die App hat alle Online-Verbindungen beendet. Deine Online-Identität und deine Kontakte bleiben auf diesem Gerät gespeichert. So kannst du den Online-Modus später wieder einschalten.
>
> [Für später behalten] [Jetzt löschen]
>
> Vor dem Löschen: **Alle Online-Daten löschen?** Das löscht auf diesem Gerät deine Online-Identität, deine Kontakte, deine offenen Einladungen, deine Online-Spiele und deine Online-Einstellungen. Das lässt sich nicht rückgängig machen. Um wieder zu spielen, musst du jeden Kontakt neu hinzufügen. Bitte deine Kontakte, dich aus ihrer Liste zu löschen. Links zu Spielen in deinem Browserverlauf bleiben, bis du ihn leerst.
>
> [Löschen] [Abbrechen]

### W-RESET: reset online identity

**English**

> **Reset online identity**
>
> Creates a new online identity and deletes all your contacts and open invites. Your general settings and games stay. Use this if you lost a device or a backup. Your contacts must add you again and should delete your old entry.
>
> [Reset] [Cancel]

**Deutsch**

> **Online-Identität zurücksetzen**
>
> Erstellt eine neue Online-Identität und löscht alle deine Kontakte und offenen Einladungen. Deine allgemeinen Einstellungen und Spiele bleiben. Nutze das, wenn du ein Gerät oder eine Sicherung verloren hast. Deine Kontakte müssen dich neu hinzufügen und sollten deinen alten Eintrag löschen.
>
> [Zurücksetzen] [Abbrechen]

### W-AGE: age statement

**English**

> Layer 1: If you are under 16, a parent or guardian must agree first.
>
> Layer 3: Online mode is not meant for children under 16 without the agreement of a parent or guardian. The app does not ask for your age and does not save it.

**Deutsch**

> Ebene 1: Wenn du unter 16 bist, muss zuerst ein Elternteil oder eine andere sorgeberechtigte Person zustimmen.
>
> Ebene 3: Der Online-Modus ist nicht für Kinder unter 16 gedacht, wenn kein Elternteil und keine andere sorgeberechtigte Person zugestimmt hat. Die App fragt nicht nach deinem Alter und speichert es nicht.

### W-IOS: Safari tab on iPhone and iPad

WebKit's announcement of 2020-03-24 gives seven days, which this ADR did not re-verify for current iOS ([ADR 0006, Key storage][adr6-keys]). The texts therefore say "some days" ("einige Tage"). Phase P6 replaces these words with a number only if a current Apple or WebKit source states it; a test on a device would need days of Safari use and is not planned.

Other browsers on iOS and iPadOS, such as Chrome, Firefox and Edge, get no W-IOS in v1. `isIosSafari` excludes them, delegated decision 6d names only the Safari tab, and this ADR did not check whether these browsers delete site data in the same way (unknown). The review after the first tests decides whether they need a variant of W-IOS.

**English**

> **Add the app to your Home Screen first**
>
> On iPhone and iPad, Safari can delete this app's data after some days in which you use Safari but not this app. You would lose your online identity and your contacts. Add the app to your Home Screen to keep them.
>
> [Show me how] [Continue in Safari]
>
> Privacy notice
>
> One-line hint in the lobby (row S2b): Safari can delete your contacts. Add the app to your Home Screen · Show me how

**Deutsch**

> **Füge die App zuerst zum Home-Bildschirm hinzu**
>
> Auf iPhone und iPad kann Safari die Daten dieser App löschen, wenn du einige Tage lang Safari nutzt, diese App aber nicht. Dann wären deine Online-Identität und deine Kontakte weg. Füge die App zum Home-Bildschirm hinzu, damit sie bleiben.
>
> [Zeig mir, wie] [In Safari weiter]
>
> Datenschutzerklärung
>
> Einzeiliger Hinweis in der Lobby (Zeile S2b): Safari kann deine Kontakte löschen. Füge die App zum Home-Bildschirm hinzu · Zeig mir, wie

The button "Show me how" and the link of the same name in the lobby hint get a new key under `online.`, like the rest of W-IOS. Tapping either shows the install instruction below the text, unchanged from the existing key `pwa.install.ios` in `web/src/i18n/en.json` and `web/src/i18n/de.json`: "To install the app, tap Share, then “Add to Home Screen”." The existing iOS install hint (`web/src/ui/PwaUi.tsx`) shows the same text. The link "Privacy notice" opens layer 3 (row R2) and reuses the key of the same link in layer 1.

### W-CHANGE: after a material change

**English**

> **Online mode has changed**
>
> Online mode now handles your data differently:
>
> [one to three short lines: what changed and what it means for you]
>
> Online mode is paused until you decide.
>
> [Keep online mode on] [Turn it off]
>
> Full privacy notice
>
> Line under the switch on the Online privacy page (row S4): Online mode paused. Tap to decide.

**Deutsch**

> **Der Online-Modus hat sich geändert**
>
> Der Online-Modus geht jetzt anders mit deinen Daten um:
>
> [eine bis drei kurze Zeilen: was sich ändert und was es für dich bedeutet]
>
> Bis du entscheidest, ist der Online-Modus pausiert.
>
> [Online-Modus anlassen] [Ausschalten]
>
> Vollständige Datenschutzerklärung
>
> Zeile unter dem Schalter auf der Seite Online-Privatsphäre (Zeile S4): Online-Modus pausiert. Tippe, um zu entscheiden.

### W-WAIT and W-ENDED: connecting and reconnecting

W-WAIT stands in the connection status while the connect delay of the server runs (row S17); `[n]` counts down the remaining seconds. W-ENDED holds one line per case of row S18, each with the button "Reconnect", which never disappears while the tab is online but not connected (owner decision D11). The line of the cause `delay` names a fault of the app, because an honest app always waits.

**English**

> W-WAIT: Connecting. Please wait [n] seconds. The server spaces out new connections and waits longer when many players connect at the same time.
>
> W-ENDED:
>
> - waiting: The connection was lost. The app tries again in [n] seconds. [Reconnect]
> - unreachable: The app could not reach the server. [Reconnect]
> - idle: You were disconnected after 30 minutes without activity. [Reconnect]
> - traffic: The server ended the connection because the app sent more data than a game needs. [Reconnect]
> - delay: The server ended the connection because the app did not wait. This is a fault of the app. [Reconnect]
> - relay limit: The game reached the time or data limit of the Cloudflare server. These limits start again at [local time when your limits restart] at the latest; before then, a new game through this server can fail. [Reconnect]

**Deutsch**

> W-WAIT: Verbindung wird aufgebaut. Bitte warte noch [n] Sekunden. Der Server verteilt neue Verbindungen und lässt länger warten, wenn viele Spieler gleichzeitig verbinden.
>
> W-ENDED:
>
> - waiting: Die Verbindung ist abgebrochen. Die App versucht es in [n] Sekunden noch einmal. [Neu verbinden]
> - unreachable: Die App hat den Server nicht erreicht. [Neu verbinden]
> - idle: Die Verbindung wurde nach 30 Minuten ohne Aktivität getrennt. [Neu verbinden]
> - traffic: Der Server hat die Verbindung beendet, weil die App mehr Daten gesendet hat, als ein Spiel braucht. [Neu verbinden]
> - delay: Der Server hat die Verbindung beendet, weil die App nicht gewartet hat. Das ist ein Fehler der App. [Neu verbinden]
> - relay limit: Das Spiel hat das Zeit- oder Datenlimit des Cloudflare-Servers erreicht. Diese Limits beginnen spätestens um [Ortszeit, zu der eure Limits neu beginnen] neu; bis dahin kann ein neues Spiel über diesen Server scheitern. [Neu verbinden]

### W-TAB: going online in this tab

W-TAB holds the two buttons that take a tab online and offline (rows S13 and S14) and three lines. Line 1 stands in the lobby and on the "Online privacy" page while the tab is offline (rows S3 and S3b). Line 2 replaces line 1 after the tab that held the connection closed or went offline (row S15). Line 3 stands in a tab that is online through another tab's connection (row S16).

**English**

> Buttons: [Go online] [Go offline]
>
> Line 1: You are offline. The app starts offline each time you open it. [Go online]
>
> Line 2: The other tab that kept this app online is closed or offline. This tab is offline now. [Go online]
>
> Line 3: You are online through another tab of this app. Games run in that tab. If you play here, a game in the other tab stops, and you can resume it here. [Play online in this tab]

**Deutsch**

> Knöpfe: [Online gehen] [Offline gehen]
>
> Zeile 1: Du bist offline. Die App startet jedes Mal offline, wenn du sie öffnest. [Online gehen]
>
> Zeile 2: Der andere Tab, über den diese App online war, ist geschlossen oder offline. Dieser Tab ist jetzt offline. [Online gehen]
>
> Zeile 3: Du bist über einen anderen Tab dieser App online. Spiele laufen in dem anderen Tab. Wenn du hier spielst, hält ein Spiel im anderen Tab an, und du kannst es hier fortsetzen. [In diesem Tab online spielen]

### W-CHALLENGE: a challenge arrives

W-CHALLENGE stands in the challenge screen of the receiving player (row S19), above W-IP or the line of S8. It says first whether the game is new or continued (owner decision R5). For a continued game the screen shows the board of the start position above the text. `[side]` is the colour that the player would play, Blue for seat 0 and Amber for seat 1; `[k]` is the ply of the start position, as in the app's dialog "Continue this game?"; `[n]` counts down the seconds left, counted from the arrival of the challenge (owner decision R3). The button says "Accept" (owner decision R2). The [P5 spec](../plans/2026-12-10-online-game.spec.md), "Draft texts for P6", holds the same lines and the sender's side.

**English**

> New game: [name] challenges you to a new game. You play [side]; Blue begins. The challenge ends in [n] seconds. [Accept] [Decline]
>
> Continued game: [name] challenges you to continue a game from ply [k], shown above. This is not a new game. You play [side]; [side to move] moves next. The challenge ends in [n] seconds. [Accept] [Decline]

**Deutsch**

> Neues Spiel: [name] fordert dich zu einem neuen Spiel heraus. Du spielst [side]; Blau beginnt. Die Herausforderung endet in [n] Sekunden. [Annehmen] [Ablehnen]
>
> Fortgesetztes Spiel: [name] fordert dich heraus, ein Spiel ab Halbzug [k] fortzusetzen, wie oben gezeigt. Das ist kein neues Spiel. Du spielst [side]; [side to move] ist am Zug. Die Herausforderung endet in [n] Sekunden. [Annehmen] [Ablehnen]

### W-DELETE-CONTACT: deleting a contact

W-DELETE-CONTACT replaces the plain confirmation of "Delete this contact" (row S20, owner decision R6). `[g]` is the number of saved games with this contact. "Keep the games" has the focus when the dialog opens, so that Enter keeps them; the two choices have the same size and style. Without saved games with this contact, the dialog shows only the first two sentences and [Delete] [Cancel].

**English**

> **Delete [name]?** This deletes [name]'s keys and the name on this device. To play again, you have to add [name] again.
>
> You have [g] saved games with [name]. Keep them? Kept games show the name [name] but are no longer linked to a contact.
>
> [Keep the games] [Delete the games too] [Cancel]

**Deutsch**

> **[name] löschen?** Das löscht die Schlüssel von [name] und den Namen auf diesem Gerät. Um wieder zu spielen, musst du [name] neu hinzufügen.
>
> Du hast [g] gespeicherte Spiele mit [name]. Behalten? Behaltene Spiele zeigen den Namen [name], sind aber mit keinem Kontakt mehr verbunden.
>
> [Spiele behalten] [Spiele auch löschen] [Abbrechen]

### W-GAMES: the list of finished games

W-GAMES stands above the list of finished games (row S21, owner decision R8). The numbers are the proposals of the P5 spec, "Retention of saved games"; if the owner changes them, this text changes with them.

**English**

> Finished games stay on this device for 90 days, at most 200. If the device runs short of storage, the oldest go first. Each game has a link that holds only its moves. [Open] [Copy link] [Delete] · [Delete all finished games]

**Deutsch**

> Beendete Spiele bleiben 90 Tage auf diesem Gerät, höchstens 200. Wird der Speicher knapp, gehen die ältesten zuerst. Jedes Spiel hat einen Link, der nur seine Züge enthält. [Öffnen] [Link kopieren] [Löschen] · [Alle beendeten Spiele löschen]

### Notes for phase P6

- Layer 1 is longer than one phone screen at 360 CSS pixels width. The text scrolls; the two buttons stay fixed at the bottom, side by side, with the link to layer 3 below them (row R2), and the details expand below the text.
- The two buttons of layer 1 get the same component and variant, and so do the two buttons of W-CHANGE. Neither "Turn on online mode" nor "Keep online mode on" is the default button of its dialog; Enter does nothing until one button has focus.
- The warning box reuses the style of the warnings of the net engines (the neural-network engines `net-wasm` and `net-webgpu`, [web UI, net engines](../web-ui.md#net-engines)), the class `ml-netwarn__item` in `web/src/ui/net.css`. That style has the background `--ml-color-info-bg` and a left border in `--ml-color-ink`, both from `web/design/tokens.css`. The box adds the existing icon `alert` of the `Icon` component (`web/src/ui/primitives.tsx`, used for example in `web/src/ui/Screens.tsx`) and a text label, so that it does not depend on colour alone. The app has no caution colour, and phase P6 adds none. `--ml-color-danger` marks errors and illegal moves in `web/src/ui/ui.css` (checked on 2026-12-06), and a warning about data flows is no error.
- The relay indicator is an icon with a text label in the connection status, not a toast that hides the board.
- Missing translations fall back to English, never to an empty string.
- "Go online" and "Go offline" of W-TAB are ordinary buttons. No control offers to go online automatically or to remember the choice, and no page load, focus change or timer presses "Go online" (owner decision 7). The transport spec defines the states behind the buttons ([P4 spec](../plans/2026-12-08-online-transport.spec.md), "Activation per page load and per tab").

## Outline of the privacy notice page

Layer 3 is one page per language, reachable from the footer, the start dialog "New game", the About page, layer 1, W-DETAILS and Settings; the first three reach it also without the online mode. Each heading carries the GDPR item it answers.

| # | English heading | German heading | Content | GDPR item |
|---|---|---|---|---|
| 1 | At a glance | Auf einen Blick | five rows: what, who, where, how long, your choices; written from the data inventory | — (B9) |
| 2 | Who is responsible | Wer verantwortlich ist | `<operator name>`, `<postal address>`, `<contact address>`; no data protection officer | Art. 13(1)(a), (b) |
| 3 | Using the app without online mode | Die App ohne Online-Modus | the host receives IP addresses at every page load (D1); what the operator and Cloudflare record about these requests (D1, D11), and for which purposes the operator looks at what Cloudflare shows (row 12 of the [owner decisions](#owner-decisions-this-adr-builds-on)); settings and games in `localStorage`; no cookies, no tracking, no analytics, no external fonts | Art. 13(1)(c), (e) |
| 4 | Online mode: what happens and why | Online-Modus: was passiert und warum | D2 to D11, D16 to D18; purposes, also those for which the operator looks at what Cloudflare shows; legal bases (consent; legitimate interest for abuse protection, with the interest named) | Art. 13(1)(c), (d) |
| 5 | Who receives data | Wer Daten erhält | Cloudflare as host of `<app origin>` (D1); Cloudflare as processor; Cloudflare's own Network Data; other players; nobody else; no sale, no advertising | Art. 13(1)(e) |
| 6 | Data outside the EU | Daten außerhalb der EU | the warning W-GLOBAL; that it holds also for the page load, because Cloudflare hosts `<app origin>` (D1); DPF adequacy decision; Cloudflare's listing with the date checked, filled in from the constant of [Consent record and versioning](#consent-record-and-versioning); the pending appeal C-703/25 P; SCC fallback and where to read them (Cloudflare DPA) | Art. 13(1)(f) |
| 7 | How long data are kept | Wie lange Daten gespeichert werden | table from the data inventory; "Cloudflare does not publish a period" where true | Art. 13(2)(a) |
| 8 | Data on your device | Daten auf deinem Gerät | D14; the saved games of D16 and how long they stay; the moves in the page address and the browser history; storage under § 25(2) no. 2 TDDDG; backups; Safari's deletion rule; how to delete | § 25 TDDDG; Art. 13(2)(a) |
| 9 | Your choices | Deine Möglichkeiten | the [Controls](#controls) table in plain words | Art. 7(3), 13(2)(c) |
| 10 | Your rights | Deine Rechte | access, rectification, erasure, restriction, objection to the abuse protection, portability; withdrawal "at any time, without affecting the lawfulness of processing based on consent before its withdrawal"; complaint to a supervisory authority, naming `<supervisory authority>`; the operator cannot identify players (Art. 11) | Art. 11(2), 13(2)(b) to (d) |
| 11 | Is it required? | Musst du das? | no; without consent the offline game works as before | Art. 13(2)(e) |
| 12 | Children | Kinder | text W-AGE, layer 3 version | Art. 8, 12(1) |
| 13 | Security | Sicherheit | end-to-end encryption; the signalling Worker writes no logs; Cloudflare shows the operator blocked requests and a sample of all requests for up to 31 days (D11); Cloudflare's own Network Data (D13); what remains visible (IP addresses, timing); backups | Art. 32 (information only) |
| 14 | No automated decisions | Keine automatisierten Entscheidungen | none | Art. 13(2)(f) |
| 15 | Changes to this notice | Änderungen | consent version and text revision; list of changes with dates | Art. 13(3); B11 |
| 16 | Imprint | Impressum | name and address (MStV § 18(1)); may be a page of its own | MStV § 18(1) |

## Where this ADR departs from the plan

1. **Withdrawal keeps the local data unless the user deletes them.** The plan said that withdrawing consent deletes keys, contacts and the invite mailbox. This ADR stops every connection at once and then offers "Keep for later" and "Delete now" (text W-OFF). A switch that deletes all pairings in one tap is easy to hit by mistake and cannot be undone. What ends the operator's processing is that the app stops connecting (inferred; [L10](#points-for-a-lawyer)). The mailbox on the server still ends by expiry, as in the plan, but within 49 hours instead of the plan's 24 hours, and Cloudflare can restore it for up to 30 days after that (D6; the plan's value as quoted in the [P3 spec][spec-p3], "Invite mailbox", Origin: "the plan (TTL 24 h, encrypted)").
2. **The consent text is longer and more precise than the plan's three bullets ([Context](#context), item 2).** It also names Cloudflare's worldwide locations, the USA, access by US authorities, the encryption, the data on the device, the age statement and the operator.
3. **The plan's "may be stored (logs, rate limits)" becomes concrete.** The Worker stores no IP address. Cloudflare's dashboard shows the operator firewall events and a sample of all requests, both with IP addresses, for up to 31 days (D11). Cloudflare publishes no period for its own logs.

## Consequences

- **Phase P6** builds layers 1 and 2 and the "Online privacy" settings page. It also builds the buttons "Go online" and "Go offline" with the lines of W-TAB, the IP notice inside the challenge screen, the relay indicator, the iOS warning, the withdrawal and delete flows, the consent record, the challenge text W-CHALLENGE, the question W-DELETE-CONTACT and the list of finished games with W-GAMES. It adds the i18n keys for the W texts in English and German. It builds the links "Privacy notice" of layer 1, [link] of W-DETAILS, the link on the "Online privacy" page in Settings, the footer, the About page and, since 2026-12-27, the start dialog "New game" to one route of layer 3. Until phase P8 has written layer 3, that route shows the text of layer 2 and a line that the full notice is not written yet; such a build is for tests only.
- **Phase P8** writes layer 3 and the imprint in both languages from the [outline](#outline-of-the-privacy-notice-page). For the operator it writes a one-page record of processing and a short breach procedure.
- **Tests** in phase P6:
  - no request to the Worker origin, to STUN or to TURN before consent and after turning off (extends the plan's test of [Context](#context), item 1, which checks only the Worker before consent);
  - with a stored current consent, no request to the Worker origin, to STUN or to TURN after a page load, after a reload, in a new tab and after "Go offline", until the user taps "Go online" in that tab (item 13 of [What the app never does](#what-the-app-never-does));
  - "Hide my IP address" produces a peer connection with `iceTransportPolicy: 'relay'` and never a direct path in relay mode `turn`, and no peer connection at all in relay mode `ws`;
  - after the server ended the connection on purpose (row S18), no request to the Worker origin until the user taps "Reconnect", except after the end for 30 minutes without activity while a running game must send a message through the server;
  - a raised consent version blocks connections until the user answers;
  - the two buttons of layer 1, and the two buttons of W-CHANGE, use the same component and variant;
  - the hash over the `online.consent.` keys matches the stored hash ([Consent record and versioning](#consent-record-and-versioning)).
- **Phases P3 and P7** keep `observability.enabled = false` in `signal/wrangler.jsonc` and in the deployed configuration, set `workers_dev = false` and `preview_urls = false`, and set the WAF rate-limiting rule ([ADR 0005, Requirements for P7](0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), condition 1; [P3 spec][spec-p3], "Rate limits"). The operator avoids `wrangler tail` against production except in an incident (D12). The app Worker follows the same rule: observability off, with logs, traces and issues, and no `workers.dev` address.
- **Additions of Cloudflare to the page (2026-12-26).** Layer 3 says that the app sets no cookies and contains no analytics (heading 3). The code keeps that promise, but settings of the operator's zone can add to the page or to its headers. Phase P7 checks that these three are off before the network build is published ([runbook](../online-deploy-runbook.md#pre-flight-checklist), step 10). All three were off in the owner's dashboard on 2026-12-26:
  - **Web Analytics.** Its automatic setup writes a script into the HTML pages of a proxied site ([Web Analytics][cf-web-analytics], read 2026-12-26). Cloudflare enables it by default for "all free domains" since 2025-10-15, without data from visitors in the EU ([Cloudflare blog][cf-rum-blog], read 2026-12-26). The policy of the page allows scripts from its own origin only, so a browser should refuse this script from another host (inferred). Whether Cloudflare also writes it into the pages of a Worker with static assets was not found.
  - **Bot Fight Mode.** It switches on JavaScript detections, which write a script into the HTML pages and give the browser the cookie `cf_clearance` ([JavaScript detections][cf-jsd], read 2026-12-26).
  - **Network Error Logging.** A response header asks the browser to report failed connections to `a.nel.cloudflare.com`. Cloudflare says that it keeps the IP address only while it handles the report ([Network Error Logging][cf-nel], read 2026-12-26). Layer 3 does not name this recipient.
  - Each setting applies to the whole zone, so the owner decides when another site of the zone uses it. If one stays on, heading 3 changes before the launch.
- **Phase P3** keeps the mailbox of D6: 48 hours from the first write, deleted from the database at most 1 hour after expiry, and deleted earlier only with the inviter's capability. The Worker in `signal/` follows the 48 hours since its change of 2026-12-08 and the delete with the inviter's capability only since commit `b7b8d5d` of the same day, which compares the presented capability only with the stored verifier of `capA`. The 49 hours of D6 and of W-DETAILS rest on these rules. Nothing in the Worker can shorten Cloudflare's restore window of 30 days (D6).
- **Checks on the edge, phase P7.** Three platform questions decide whether texts of this ADR hold, and only the Cloudflare edge can answer them. Phase P7 checks them before the online mode goes live; the [P3 spec][spec-p3], section "Checks for phase P7", gives the steps.
  - P7-1, logs: does `"observability": {"enabled": false}` turn off every log of the Worker, invocation logs and traces included? Cloudflare's pages do not say. Verify: deploy, run a short test session, wait 15 minutes, and look in the Worker's views for logs, invocations and traces in the dashboard; none may show an entry, and the account may have no Logpush job for Workers. If one shows an entry, the statements "the Worker writes no logs" (R8, R14, layer 3, heading 13) do not hold until P7 turns that log off.
  - P7-2, billing of the exact ping: does Cloudflare bill the application ping that the platform answers by itself as a request? Verify: on a test deployment, send 20,000 exact pings on one connection and compare the Durable Object requests of the day in the account's usage before and after. This decides a cost bound of the P3 spec, not a text of this ADR.
  - P7-3, a browser that never answers the server's close: how long does the edge keep such a connection open? Verify with a test client that never answers a close: get 8 of its connections closed by the server and try a ninth upgrade from the same address every 30 s; the first accepted upgrade shows when the edge ended the first of them. Until then the pseudonym stays in the connection's attachment (D3), so P7 records the time, and row D3 names it.
- **Hallway test of the texts** ([B7](#recommended-practice)): the owner runs it on the first build of phase P6 that has the screens, before the online mode goes public.
  1. Find about five people, at least three of whom do not know the project.
  2. Let each person read layer 1 alone.
  3. Ask each person four questions: where do the data go; who can see your IP address; how do you hide it; how do you turn the online mode off.
  4. Mark for a rewrite each passage whose question two or more people answer wrongly; the other texts stay ([open question 9](#open-questions-for-the-owner)).
- **Before public launch:** phase P8 has written layer 3 and the imprint; the online mode goes public only after that, because Article 13 requires the full information at collection (R2). The state of the other conditions on 2026-12-26:
  - **Operator's details:** the values file outside the repository supplies them, the contact address included (row 11 of the [owner decisions](#owner-decisions-this-adr-builds-on)). The release check `web/tooling/privacy-release-check.ts` fails a build that lacks a value.
  - **DPF listing:** checked, "Active" ([Transfers outside the EU](#transfers-outside-the-eu)).
  - **Lawyer:** no check. This ADR recommended one of at least points L1 to L6; the owner launches without it and accepts the risk (row 11).
  - **60-second bound of the rate-limit counters:** not confirmed. No Cloudflare source says that a counter ends with its 60-second period (D3). So W-DETAILS, row D3, the section [IP addresses are personal data](#ip-addresses-are-personal-data), the bullet "Rights" of [Records, security, breaches and rights](#records-security-breaches-and-rights) and layer 3 no longer state the bound; the texts for users say that Cloudflare does not say how long it keeps these counters.
- **The host of the network version (2026-12-19).** The design of this ADR assumed that a player's IP address reaches Cloudflare only after "Go online", because GitHub Pages served the app (row D1 before 2026-12-19). The owner chose a Cloudflare Worker with static assets as the host of the network version on 2026-12-19, so that assumption no longer holds: opening `<app origin>` sends the IP address to Cloudflare, also outside the EU, before the consent screen and while the online mode is off. Consequences:
  - Layer 3 names Cloudflare as the host of `<app origin>` and as a recipient of the page load, with the legal basis of row D1 and the transfer basis of [Transfers outside the EU](#transfers-outside-the-eu), in addition to its role in the online mode (headings 1, 3, 5, 6 and 7, since 2026-12-26).
  - The link from the offline build says it before the visitor leaves the Pages site: the network version "loads from Cloudflare servers, also outside the EU" ([UI spec](../plans/2026-12-15-online-ui.spec.md), row 9.1a).
  - Layer 1 and [What the app never does](#what-the-app-never-does), items 1 and 13, still hold as written: they name the signalling server, STUN and TURN, not the host of the page. "Worker origin" in the tests of phase P6 means the signalling Worker; the app Worker serves the page itself.
  - Limits: the consent does not cover the page load and cannot: the page must load before it can ask. The program in the infrastructure repository turns the Worker's observability off, so the operator keeps no log of the page loads. That does not remove the sample that Cloudflare shows the operator for up to 31 days, nor Cloudflare's own records, for which it documents no fixed period (rows D1 and D11). Layer 3 says all three and must not claim more.
- **The operator and IP addresses (2026-12-26).** Layers 2 and 3 say that the operator itself does not collect or store any IP addresses (row 12 of the [owner decisions](#owner-decisions-this-adr-builds-on)). The sentence describes the operator's own records. "What Cloudflare shows" means the data with IP addresses: the sample, the blocked requests and the live log (rows D11 and D12). Usage figures without IP addresses, such as the request counts that the [runbook](../online-deploy-runbook.md#cost-watch) and [When to revisit](#when-to-revisit) use, are not meant. The operator stays the controller for what the operator's Worker and Cloudflare, as processor, do with the IP address (rows D2, D3 and D11). So the texts also keep three facts. The game server gets the IP address and keeps a scrambled form of it against abuse. Cloudflare shows the operator a sample and the blocked requests. The legal basis is legitimate interest. Whether the sentence may stand in this form belongs to lawyer point [L5](#points-for-a-lawyer). If the operator ever looks at these data for another purpose, that is a new purpose and so a material change ([Consent record and versioning](#consent-record-and-versioning)).
- **The static app.** By R18 and R19, the app needs a privacy notice and an imprint even without the online mode, in the offline build too. Only the network build has them. **Decided on 2026-12-26:** the offline build on GitHub Pages gets neither (row 12 of the [owner decisions](#owner-decisions-this-adr-builds-on)). The owner's reason: it is offline. The known consequence: GitHub receives the IP address of every visitor and logs it (row D1), and no page of the offline build says so. Layer 3 covers the network version only and does not name GitHub.

## Alternatives

| Alternative | Outcome and reason |
|---|---|
| Legitimate interest or contract as the only basis, with an information screen and no consent | Rejected for now: no contract exists, and the owner wants the user to decide. Revisit if a lawyer prefers it ([L1](#points-for-a-lawyer)); the texts would then say "Turn on" without "you agree" |
| A consent banner at app start | Rejected: the offline game processes nothing that needs consent; a banner would interrupt everyone for a feature few use and train users to click it away (B5) |
| Going online at app start on a stored consent, or a "remember my choice" for going online | Rejected by owner decision 7 (D8 of 2026-12-08): every page load starts offline, and only the user's tap takes a tab online |
| Separate consents for signalling, STUN, relay and the direct path | Rejected: one purpose with technical means; four questions would overload the user (EDPB 03/2022, "overloading"). The direct path keeps its own control |
| Explicit consent under Art. 49(1)(a) for the transfer | Rejected: the adequacy decision applies; the EDPB reads the derogations restrictively ([EDPB 2/2018][edpb-derog]) |
| EU-only processing (ADR 0005, option 2) | Rejected by owner decision 1 and delegated decision 6b |
| The relay by default for every game | Rejected for contacts while the relay was TURN: every relayed game used the shared daily budget of 200 credentials, cost money above 1,000 GB a month ([ADR 0005][adr5-ip]) and made Cloudflare see both IP addresses. Since the WebSocket relay is the default (row 9), these reasons weaken, and the owner decides again ([open question 13](#open-questions-for-the-owner)). For co-players who are not contacts, a case of the three-player mode that v1 does not have, this ADR proposes it to the later ADR on that mode ([Controls](#controls)) |
| Age verification (year of birth, parental e-mail) | Rejected: low risk; it would collect personal data that the online mode does not need |
| Icons instead of text | Rejected: no standard icon set exists that this ADR found, and icons cannot replace the information |
| Deleting all local data when the user turns the online mode off | Rejected: [departure 1](#where-this-adr-departs-from-the-plan) |

## Points for a lawyer

No lawyer has checked any of these points. On 2026-12-26 the owner decided to launch without the check of L1 to L6 that this ADR recommends ([owner decisions](#owner-decisions-this-adr-builds-on), row 11). The points stay open for a later check.

1. **L1, legal basis:** consent (Art. 6(1)(a)) for the online mode, or contract (Art. 6(1)(b)) or legitimate interest (Art. 6(1)(f))? Does free use of a hobby app form a contract under German law, also with minors?
2. **L2, information society service:** is a free hobby app without advertising "normally provided for remuneration"? The answer decides whether Article 8 GDPR (consent of children under 16) and the Digital Services Act apply. Is the self-statement of W-AGE enough?
3. **L3, roles:** is the operator controller, alone or jointly, for the disclosure of the IP address to the other player, through the setup messages and on a direct path (*Fashion ID*)? Is the operator controller for data that the app stores only on the device? How should the notice describe Cloudflare's own "Network Data"?
4. **L4, transfers:** is reliance on the DPF with the SCC fallback of Cloudflare's DPA enough? Does the fallback need a transfer impact assessment? What must the operator do on the day the Court of Justice decides C-703/25 P?
5. **L5, texts:** do the draft texts and the outline meet Articles 12 and 13, in particular the description of US authority access and of the pending appeal?
6. **L6, imprint:** does § 18(1) MStV apply to this app? Is a service address or a "c/o" address acceptable instead of a home address?
7. **L7, terminal equipment:** does § 25(2) no. 2 TDDDG cover the keys, contacts and the gathering of WebRTC connection candidates, once the user has turned the online mode on?
8. **L8, demonstrating consent:** do a consent record on the device, the public versioned texts and an end-to-end test demonstrate consent under Art. 7(1)?
9. **L9, records, impact assessment and rights:** is a record of processing (Art. 30) required, and a data protection impact assessment (Art. 35)? Does Article 11(2) lift the duties of Articles 15 to 20 although Cloudflare's dashboard shows the operator the IP addresses of blocked requests and of a sample of all requests for up to 31 days (D11)?
10. **L10, withdrawal:** may the app keep the local data after the user turns the online mode off and chooses "Keep for later"?
11. **L11, hosting:** Cloudflare hosts the network version at `<app origin>`, so opening the page sends the visitor's IP address to Cloudflare, possibly outside the EU, before the consent screen can ask (row D1). How should the notice describe Cloudflare's role as host: processor for the operator, controller of its own security logs, or both? Is Art. 6(1)(f) the right basis for that page load, and do the DPF listing or the SCC of [Transfers outside the EU](#transfers-outside-the-eu) cover the transfer? For the offline build on GitHub Pages, the same question applies to GitHub's IP logs.
12. **L12, users outside the EU:** does the UK GDPR, the Swiss FADP or any US state law require more than the GDPR notice for a free hobby app?

## Open questions for the owner

- [ ] 1. **Legal basis.** Accept consent for the online mode and legitimate interest for abuse protection and hosting, subject to L1?
- [x] 2. **Origin and host.** Which origin and host serve the app with the online mode: a custom domain on GitHub Pages, or another host? Layer 3 names the host and its logs (D1). **Answered on 2026-12-19:** a Cloudflare Worker with static assets, on a host name of its own in a zone of the operator's Cloudflare account; the offline build stays on GitHub Pages. On 2026-12-26 the owner chose the host names of the app and of the signalling Worker; they stay out of this repository (row 11). Consequences: [Consequences](#consequences), "Before public launch".
- [x] 3. **Operator details.** Name and postal address for the imprint and layer 3, and a contact address. How should the build fill them in without putting them into the public repository, for example from a secret of the build pipeline or a file outside the repository? **Answered on 2026-12-26:** from a file outside the repository, the values file that `ML_PRIVACY_VALUES_FILE` names ([UI spec](../plans/2026-12-15-online-ui.spec.md), "Texts and languages", rule 10). It holds the contact address too (row 11).
- [ ] 4. **Supervisory authority.** Which state data protection authority is responsible for the operator's place of residence? Layer 3 names it.
- [ ] 5. **Age.** Keep "under 16 with the agreement of a parent or guardian", or state "16 and older only"?
- [ ] 6. **Withdrawal.** Accept that turning the online mode off keeps local data until the user deletes them ([departure 1](#where-this-adr-departs-from-the-plan))?
- [ ] 7. **Firewall events.** Accept that the free plan's Security Events show the operator the IP addresses of blocked requests for up to 31 days, or limit the WAF rate-limiting rule to counting without logging, if Cloudflare offers that (not checked)? The question covers only part of what the operator sees: Security Analytics shows a sample of all requests with their IP addresses for the same time, whatever the rule does (D11, checked on 2026-12-26). Row 12 of the [owner decisions](#owner-decisions-this-adr-builds-on) says for which purposes the operator looks at both; it does not answer this question.
- [x] 8. **Lawyer.** Which of L1 to L12 should a lawyer check before launch? This ADR recommends L1 to L6 as the minimum. **Answered on 2026-12-26:** none. The online mode goes live without a lawyer's check, and the owner accepts the risk (row 11).
- [ ] 9. **Texts.** Do the draft texts stay, or should a new pass rewrite them after the first hallway test? The texts say "the operator", not "I" or "we"; is that the voice you want?
- [ ] 10. **Going online after consent.** This ADR counts the tap on "Turn on online mode" in layer 1 as the "Go online" of that page load, so a first-time user taps once, not twice (rule 2, row S1). Keep that, or ask for a separate "Go online" after the consent?
- [ ] 11. **Reconnect (owner decision D11).** This ADR and the P4 spec read "automatic reconnect only inside a running session as D8 allows" as the reconnect inside one activation of a tab that D8 allows, minus the cases in which the server ended the connection on purpose; after those, the app reconnects by itself only for a running game that needs the server. Keep that reading, or allow reconnects by itself only while a game runs?
- [ ] 12. **Relay mode in the consent text.** Since the owner decision R1 of 2026-12-10 (row 9), the line of W-DETAILS on the relay names the game's server as the relay and TURN as the alternative that the operator can switch to, so a switch back to `turn` ([ADR 0008](0008-relay-mode-websocket-default.md), "When to switch back") needs no new consent text. Keep that, or name only the WebSocket relay, which would make a switch back a material change of the consent text?
- [ ] 13. **The relay as default for contacts.** B8 and [Alternatives](#alternatives) rejected it because every relayed game used the shared TURN budget. With the WebSocket relay as default, a relayed game uses only its own pair's budget, and the other player then sees only an IP address of Cloudflare. The cost is a slower game, the room limits of the [P3 spec][spec-p3] for every game, and the end of every game at a restart of the Durable Object ([ADR 0008](0008-relay-mode-websocket-default.md), "What mode `ws` loses"). Keep the direct path as the default for contacts, or make "Hide my IP address" the default?

## When to revisit

- **The Court of Justice decides C-703/25 P,** or the Commission suspends or amends the adequacy decision: update layers 2 and 3 and section [Transfers outside the EU](#transfers-outside-the-eu); a change of transfer basis is a material change.
- **Every month, and at once when Cloudflare reports that its DPF certification lapsed** (Cloudflare promises this notice in [DPA, clause 6.4][cf-dpa]; the next certification is due on 2027-09-15): the owner checks the listing and updates the check date in the constant of [Consent record and versioning](#consent-record-and-versioning), which layers 2 and 3 show. A status other than "Active" changes the transfer basis to the SCC, which is a material change ([Consent record and versioning](#consent-record-and-versioning)). A third-party monitor reported one change already: "Inactive" on 2026-10-26, "Active" on 2026-11-30 ([Transfers outside the EU](#transfers-outside-the-eu); unknown). The monthly interval is this ADR's choice, a guess under owner decision 6.
- **Cloudflare publishes retention periods** for edge, STUN or TURN data, or for the counters of the rate-limit bindings: replace "not published" and "does not say".
- **A lawyer checks any of the points L1 to L12:** update the point, the texts and row 11 of the [owner decisions](#owner-decisions-this-adr-builds-on).
- **Cloudflare offers a way to turn off point-in-time recovery, or states when deleted Durable Object data are erased:** update D6, R8, departure 1 and W-DETAILS.
- **The Digital Omnibus becomes law:** check the definition of personal data and the rules on terminal equipment.
- **After the first tests** ([Terms](#terms); [owner decision 6](#owner-decisions-this-adr-builds-on)): review the delegated decisions, the result of the hallway test of the texts ([B7](#recommended-practice); [Consequences](#consequences)), and the use of the relay. In the default mode `ws` no TURN is used; the Worker counts the relayed bytes only in the memory of the Durable Object (D18), and the owner sees at most the request and message counts that Cloudflare shows for the Durable Object (not checked which). In mode `turn` the owner reads the TURN use from the usage that Cloudflare shows for the TURN key, the Cloudflare Realtime TURN key whose ID and API token the Worker holds as `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` ([P3 spec][spec-p3], "TURN credentials"); which figures the dashboard shows was not checked. The cost alarm of phase P7 (delegated decision 6e) gives no TURN figures, because it is a budget alert on the whole bill ([ADR 0005, Requirements for P7](0005-signalling-hosting-cloudflare-vs-ionos.md#requirements-for-p7), condition 2). The app has no analytics and the Worker writes no logs, so the share of games that use the relay is not measured.
- **Phase P1 reports whether device backups include IndexedDB** ([ADR 0006, When to revisit](0006-online-crypto-suite-and-threat-model.md#when-to-revisit)): adjust the backup notice.
- **The three-player mode or any new data category** (for example chat): new purposes or recipients are material changes.
- **The Durable Object can be pinned to the EU on the plan in use:** the warning can then say that the stored pairing data stay in the EU; signalling at the edge, STUN and TURN stay global.

## Sources

All sources were read on 2026-12-06 unless a line says otherwise. "Reported" marks a source that reports a fact which this ADR did not check in the original.

**Law**

- [gdpr-2]: GDPR Article 2, <https://gdpr-info.eu/art-2-gdpr/>; Articles 4, 6, 7, 8, 11, 12, 13, 25, 30, 33 and 49 at the same site under `art-<n>-gdpr/`; Recital 49 [gdpr-r49]. The site reproduces the official text of Regulation (EU) 2016/679, <https://eur-lex.europa.eu/eli/reg/2016/679/oj>, which this ADR did not open. Articles 5, 28, 32, 35 and 44 to 46 were not re-read.
- [tdddg-25]: § 25 TDDDG, <https://www.gesetze-im-internet.de/ttdsg/__25.html>.
- [ddg-5]: § 5 DDG, <https://www.gesetze-im-internet.de/ddg/__5.html>.
- [mstv-18]: § 18 MStV, quoted in an opinion of the Parlamentarischer Beratungs- und Gutachterdienst of the Landtag Nordrhein-Westfalen, <https://www.landtag.nrw.de/portal/WWW/dokumentenarchiv/Dokument/MMI17-371.pdf>.
- [coppa]: 16 CFR 312.2, definition of "Operator", <https://www.law.cornell.edu/cfr/text/16/312.2>.

**Court decisions**

- [breyer]: CJEU, C-582/14, *Breyer*, 2016-10-19, operative part and paras. 45 to 49, <https://ipcuria.eu/case?reference=C-582%2F14>.
- [lindqvist]: CJEU, C-101/01, *Lindqvist*, 2003-11-06, para. 47, <https://www.dpcuria.eu/case?reference=C-101%2F01>.
- [srb]: CJEU, C-413/23 P, *EDPS v SRB*, 2025-09-04; reported by <https://ndaact.ai/en/docs/guides/cjue-c-413-23-donnee-pseudonymisee> and <https://www.taylorwessing.com/en/insights-and-events/insights/2025/09/analysis-of-the-cjeu-judgment>.
- [fashion-id]: CJEU, C-40/17, *Fashion ID*, 2019-07-29; reported by <https://www.thedelatorrereview.com/fashion-id-when-a-facebook-like-button-makes-a-website-a-joint-controller>.
- [planet49]: CJEU, C-673/17, *Planet49*, 2019-10-01; reported by <https://vektora.eu/en/briefs/cookie-consent-germany-startups>.
- Landgericht (LG) München I, 2022-01-20, 3 O 17493/20 (Google Fonts); reported by <https://shopbetreiber-blog.de/2022/02/01/lg-muenchen-dynamische-nutzung-von-google-fonts-ohne-einwilligung-verstoesst-gegen-dsgvo>.

**Guidance**

- [edpb-consent]: EDPB, Guidelines 05/2020 on consent, version 1.1, paras. 31, 64 to 69, 86 to 88, 112 to 123, 126 to 137, <https://www.edpb.europa.eu/sites/default/files/files/file1/edpb_guidelines_202005_consent_en.pdf>.
- [edpb-derog]: EDPB, Guidelines 2/2018 on derogations of Article 49, adopted 2018-05-25, <https://www.edpb.europa.eu/sites/default/files/files/file1/edpb_guidelines_2_2018_derogations_en.pdf>.
- [edpb-53]: EDPB, Guidelines 2/2023 on the technical scope of Art. 5(3) of the ePrivacy Directive, version 2 (published October 2024; the adoption date was not read), paras. 53 to 55, <https://www.edpb.europa.eu/system/files/documents/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf>.
- EDPB, Guidelines 03/2022 on deceptive design patterns in social media platform interfaces, version 2.0 of 2023-02-14, categories and version history, <https://www.edpb.europa.eu/system/files/2023-02/edpb_03-2022_guidelines_on_deceptive_design_patterns_in_social_media_platform_interfaces_v2_en_0.pdf>.
- [wp260]: Article 29 Working Party, Guidelines on transparency, WP260 rev.01, last revised 2018-04-11, paras. 8 to 10, 14, 29 to 31, 36, 39; copy hosted by the CNIL, <https://www.cnil.fr/sites/default/files/atoms/files/wp260_enpdf_transparency.pdf>. The statement on icons (paras. 49 to 53) is reported by <https://natlawreview.com/article/article-29-working-party-releases-guideline-wp260-transparency-under-gdpr>.
- [dsk-oh]: Datenschutzkonferenz, Orientierungshilfe für Anbieter:innen von digitalen Diensten, version 1.2 of November 2024, paras. 70 and 78, <https://www.datenschutz-berlin.de/fileadmin/user_upload/pdf/publikationen/DSK/orientierungshilfen/2024_DSK-OH_Digitale-Dienste.pdf>.
- [ico-intro]: ICO, Introduction to the Children's code, <https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/childrens-code-guidance-and-resources/introduction-to-the-childrens-code>; standards 4 and 7, <https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/childrens-code-guidance-and-resources/age-appropriate-design-a-code-of-practice-for-online-services/code-standards>.
- CNIL, "Refuser les cookies doit être aussi simple qu'accepter", 2021-09-14, <https://www.cnil.fr/fr/refuser-les-cookies-doit-etre-aussi-simple-quaccepter-bilan-de-la-deuxieme-campagne-de-mises-en>.
- [age-de]: German age of digital consent (16), reported by <https://alphabetaminds.com/tools/digital-age-of-consent-europe>.

**Transfers and the DPF**

- [dpf-cloudflare]: Data Privacy Framework List, Cloudflare, Inc., <https://www.dataprivacyframework.gov/participant/5666>, read again on 2026-12-26.
- [certreports]: CertReports, Cloudflare page, listing history, <https://certreports.com/vendors/cloudflare/gdpr> (reported).
- [datalenk]: Latombe v. Commission tracker, last checked 2026-10-27 by its authors, <https://datalenk.com/blog/latombe-v-commission-data-privacy-framework> (reported).
- [captaincompliance]: DPF litigation status, 2026-11-20, <https://captaincompliance.com/education/eu-us-data-privacy-framework-litigation-status-2026> (reported).
- [dataguidance]: Microsoft admitted as intervener in C-703/25 P, 2026-06-17, <https://www.dataguidance.com/news/eu-cjeu-admits-microsoft-intervener-appeal-concerning> (reported).
- [wilmerhale]: European Court of Justice to review the challenge, 2025-12-01, <https://www.wilmerhale.com/en/insights/blogs/wilmerhale-privacy-and-cybersecurity-law/20251201-european-court-of-justice-to-review-challenge-to-eu-us-data-privacy-framework> (reported).
- [omnibus]: Digital Omnibus status of 2026-11-26, <https://veracitas.ai/articles/digital-omnibus-gdpr-ai-training> (reported).

**Cloudflare and GitHub**

- [cf-privacy]: Cloudflare Privacy Policy, effective 2025-11-04, <https://www.cloudflare.com/privacypolicy/>.
- [cf-dpa]: Cloudflare Data Processing Addendum, version 6.4, effective 2026-04-03, clauses 3.1, 4.4, 6.1 to 6.4, 8.1 to 8.4, <https://www.cloudflare.com/cloudflare-customer-dpa/>; sub-processors: <https://www.cloudflare.com/gdpr/subprocessors/> (not opened).
- [cf-gdpr]: Cloudflare GDPR FAQ, <https://www.cloudflare.com/trust-hub/gdpr>.
- Cloudflare transparency report, period 2025-07-01 to 2025-12-31, <https://www.cloudflare.com/transparency/>: Cloudflare states that it "has never installed any law enforcement software or equipment anywhere on our network" and would "exhaust all legal remedies" against requests it believes illegal.
- [cf-turn-faq]: Cloudflare Realtime TURN FAQ, <https://developers.cloudflare.com/realtime/turn/faq/>.
- [cf-tail]: Workers real-time logs, <https://developers.cloudflare.com/workers/observability/logs/real-time-logs/>; Workers Logs (on by default, up to 7 days), <https://developers.cloudflare.com/workers/observability/logs/workers-logs/>.
- [cf-sec-events]: Web Application Firewall (WAF) Security Events, retention by plan, <https://developers.cloudflare.com/waf/analytics/security-events/>.
- [cf-sec-analytics]: Web Application Firewall (WAF) Security Analytics, availability by plan, <https://developers.cloudflare.com/waf/analytics/security-analytics/>, read 2026-12-26.
- [cf-ratelimit]: Workers, Rate Limiting binding, <https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/>, read 2026-12-26.
- [cf-workers-logs]: Workers Logs, <https://developers.cloudflare.com/workers/observability/logs/workers-logs/>, read 2026-12-26.
- [cf-web-analytics]: Web Analytics, get started, <https://developers.cloudflare.com/web-analytics/get-started/>, read 2026-12-26.
- [cf-rum-blog]: Cloudflare blog, "The RUM Diaries: enabling Web Analytics by default", <https://blog.cloudflare.com/the-rum-diaries-enabling-web-analytics-by-default>, read 2026-12-26. RUM: real user monitoring, measurements that the visitor's browser takes.
- [cf-jsd]: JavaScript detections, <https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/>, read 2026-12-26.
- [cf-nel]: Network Error Logging, <https://developers.cloudflare.com/network-error-logging/>, read 2026-12-26.
- [cf-do-pitr]: Durable Objects, SQLite storage API, section "PITR (Point In Time Recovery) API", <https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/>, read 2026-12-08.
- [cf-do-sqlite-blog]: Cloudflare blog, "Zero-latency SQLite storage in every Durable Object", 2024-09-26, <https://blog.cloudflare.com/sqlite-in-durable-objects/>, read 2026-12-08.
- [cf-do-delete]: Durable Objects, "Access Durable Objects Storage", on deleting stored data, <https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/>, read 2026-12-08.
- [cf-docs-33631]: issue 33631 of Cloudflare's documentation repository, "Clarify SQLite Durable Object PITR residual retention and bookmark expiry", opened 2026-09-23 and open on 2026-12-08 without an answer from Cloudflare, <https://github.com/cloudflare/cloudflare-docs/issues/33631>.
- Workers Logs (on by default for new Workers) and Workers Traces, for check P7-1: <https://developers.cloudflare.com/workers/observability/logs/workers-logs/>, <https://developers.cloudflare.com/workers/observability/traces/>, read 2026-12-08.
- [gh-pages]: GitHub Docs, "What is GitHub Pages?", section "Data collection", <https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages#data-collection>.

**Studies**

- Obar, Oeldorf-Hirsch, "The Biggest Lie on the Internet", Information, Communication & Society 23(1), 2020, abstract, <https://papers.ssrn.com/sol3/papers.cfm?abstract_id=2757465>.
- McDonald, Cranor, "The Cost of Reading Privacy Policies", 2008; reported by <https://btlj.org/2016/06/the-nutrition-label-approach-to-privacy-policies>.
- Nouwens et al., "Dark Patterns after the GDPR", CHI 2020, abstract, <https://arxiv.org/abs/2001.02479>.
- Utz et al., "(Un)informed Consent: Studying GDPR Consent Notices in the Field", CCS 2019, <https://arxiv.org/html/1909.02638v2>.
- Machuletz, Böhme, "Multiple Purposes, Multiple Problems", PoPETs 2020, <https://petsymposium.org/popets/2020/popets-2020-0037.pdf>.
- Schaub et al., "A Design Space for Effective Privacy Notices", SOUPS 2015, <https://www.oag.ca.gov/sites/all/files/agweb/pdfs/privacy/schaub-effective-privacy-notices.pdf>.
- Kelley et al., "Standardizing Privacy Notices: An Online Study of the Nutrition Label Approach", CHI 2010, abstract, <https://pgk.io/papers/2010-standardizing-privacy-notices-an-online-study-of-the>.
- Li et al., "Understanding Challenges for Developers to Create Accurate Privacy Nutrition Labels", CHI 2022, abstract, <https://www.synergylabs.org/publications/2022-04-29-Tianshi-Li-Understa>.
- Akhawe, Felt, "Alice in Warningland", USENIX Security 2013, <https://www.usenix.org/system/files/conference/usenixsecurity13/sec13-paper_akhawe.pdf>.
- Anderson et al., "How Polymorphic Warnings Reduce Habituation in the Brain", CHI 2015, abstract, <https://scholarsarchive.byu.edu/facpub/9306>.

**Project documents**

- The plan for the online mode (owner's planning document of 2026-12-06, outside the repository): sections "Opt-in", "Verification" and "P7 provisioning".
- [adr5-ip]: [ADR 0005](0005-signalling-hosting-cloudflare-vs-ionos.md#cloudflare-data-location-and-ip-handling), data location and IP handling.
- [adr6-who], [adr6-keys], [adr6-risks], [adr6-decision], [adr6-abort]: [ADR 0006](0006-online-crypto-suite-and-threat-model.md), sections "Who learns what", "Key storage", "Residual risks", "Decision", and the paragraph "Abort" of section "SAS comparison".
- [spec-p3]: [P3 spec](../plans/2026-12-06-signal-worker.spec.md).
- [signal-readme]: [signal README](../../signal/README.md), sections "Decision: jurisdiction of the Durable Object", "Measured and not measured" and "Open work".
- [ADR 0001](0001-browser-mode-without-rows1.md): format of this ADR.

[gdpr-2]: https://gdpr-info.eu/art-2-gdpr/
[gdpr-8]: https://gdpr-info.eu/art-8-gdpr/
[gdpr-11]: https://gdpr-info.eu/art-11-gdpr/
[gdpr-13]: https://gdpr-info.eu/art-13-gdpr/
[gdpr-30]: https://gdpr-info.eu/art-30-gdpr/
[gdpr-33]: https://gdpr-info.eu/art-33-gdpr/
[gdpr-r49]: https://gdpr-info.eu/recitals/no-49/
[tdddg-25]: https://www.gesetze-im-internet.de/ttdsg/__25.html
[ddg-5]: https://www.gesetze-im-internet.de/ddg/__5.html
[mstv-18]: https://www.landtag.nrw.de/portal/WWW/dokumentenarchiv/Dokument/MMI17-371.pdf
[coppa]: https://www.law.cornell.edu/cfr/text/16/312.2
[breyer]: https://ipcuria.eu/case?reference=C-582%2F14
[lindqvist]: https://www.dpcuria.eu/case?reference=C-101%2F01
[srb]: https://ndaact.ai/en/docs/guides/cjue-c-413-23-donnee-pseudonymisee
[fashion-id]: https://www.thedelatorrereview.com/fashion-id-when-a-facebook-like-button-makes-a-website-a-joint-controller
[planet49]: https://vektora.eu/en/briefs/cookie-consent-germany-startups
[edpb-consent]: https://www.edpb.europa.eu/sites/default/files/files/file1/edpb_guidelines_202005_consent_en.pdf
[edpb-derog]: https://www.edpb.europa.eu/sites/default/files/files/file1/edpb_guidelines_2_2018_derogations_en.pdf
[edpb-53]: https://www.edpb.europa.eu/system/files/documents/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf
[wp260]: https://www.cnil.fr/sites/default/files/atoms/files/wp260_enpdf_transparency.pdf
[dsk-oh]: https://www.datenschutz-berlin.de/fileadmin/user_upload/pdf/publikationen/DSK/orientierungshilfen/2024_DSK-OH_Digitale-Dienste.pdf
[ico-intro]: https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/childrens-code-guidance-and-resources/introduction-to-the-childrens-code
[age-de]: https://alphabetaminds.com/tools/digital-age-of-consent-europe
[dpf-cloudflare]: https://www.dataprivacyframework.gov/participant/5666
[certreports]: https://certreports.com/vendors/cloudflare/gdpr
[datalenk]: https://datalenk.com/blog/latombe-v-commission-data-privacy-framework
[captaincompliance]: https://captaincompliance.com/education/eu-us-data-privacy-framework-litigation-status-2026
[dataguidance]: https://www.dataguidance.com/news/eu-cjeu-admits-microsoft-intervener-appeal-concerning
[wilmerhale]: https://www.wilmerhale.com/en/insights/blogs/wilmerhale-privacy-and-cybersecurity-law/20251201-european-court-of-justice-to-review-challenge-to-eu-us-data-privacy-framework
[omnibus]: https://veracitas.ai/articles/digital-omnibus-gdpr-ai-training
[cf-privacy]: https://www.cloudflare.com/privacypolicy/
[cf-dpa]: https://www.cloudflare.com/cloudflare-customer-dpa/
[cf-gdpr]: https://www.cloudflare.com/trust-hub/gdpr
[cf-turn-faq]: https://developers.cloudflare.com/realtime/turn/faq/
[cf-tail]: https://developers.cloudflare.com/workers/observability/logs/real-time-logs/
[cf-sec-events]: https://developers.cloudflare.com/waf/analytics/security-events/
[cf-sec-analytics]: https://developers.cloudflare.com/waf/analytics/security-analytics/
[cf-ratelimit]: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
[cf-workers-logs]: https://developers.cloudflare.com/workers/observability/logs/workers-logs/
[cf-web-analytics]: https://developers.cloudflare.com/web-analytics/get-started/
[cf-rum-blog]: https://blog.cloudflare.com/the-rum-diaries-enabling-web-analytics-by-default
[cf-jsd]: https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/
[cf-nel]: https://developers.cloudflare.com/network-error-logging/
[cf-do-pitr]: https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
[cf-do-sqlite-blog]: https://blog.cloudflare.com/sqlite-in-durable-objects/
[cf-do-delete]: https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/
[cf-docs-33631]: https://github.com/cloudflare/cloudflare-docs/issues/33631
[gh-pages]: https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages#data-collection
[adr5-ip]: 0005-signalling-hosting-cloudflare-vs-ionos.md#cloudflare-data-location-and-ip-handling
[adr6-who]: 0006-online-crypto-suite-and-threat-model.md#who-learns-what
[adr6-keys]: 0006-online-crypto-suite-and-threat-model.md#key-storage
[adr6-risks]: 0006-online-crypto-suite-and-threat-model.md#residual-risks
[adr6-decision]: 0006-online-crypto-suite-and-threat-model.md#decision
[adr6-abort]: 0006-online-crypto-suite-and-threat-model.md#sas-comparison
[spec-p3]: ../plans/2026-12-06-signal-worker.spec.md
[signal-readme]: ../../signal/README.md
