# ADR 0009: Push notifications for challenges (feasibility, not built)

- **Status:** proposed. This architecture decision record (ADR) studies whether the app can notify a contact that someone wants to play while the contact's app is closed. It recommends a design for later; nothing is built for it in this wave. The owner decides the [recommendation](#recommendation) and the [open questions](#open-questions-for-the-owner).
- **Date:** 2026-12-10
- **Decided by:** open; the owner asked on 2026-12-10: "können wir push notifications nutzen?" ("can we use push notifications?")
- **Code:** none. A later build would touch the service worker `sw.js` that `web/src/pwa/pwa.ts` registers, the Worker in `signal/`, and the online client in `web/src/online/`.

**TL;DR:** Yes, it is technically possible, with limits, and it should be built later, if at all, as an optional second opt-in. Web Push lets a server wake a browser's service worker, which must then show a notification. A Cloudflare Worker can send such a push: it needs one signature with the Elliptic Curve Digital Signature Algorithm (ECDSA) on the curve P-256, which identifies the sender (Voluntary Application Server Identification, VAPID), and one outgoing request to the browser's push service, which Google, Mozilla, Apple or Microsoft runs. On iPhone and iPad it works only for the app added to the Home Screen, since iOS and iPadOS 16.4. On a desktop, the browser must be running. The smallest design that keeps the promises of [ADR 0007][adr7]: the service stores no subscription. A player who opts in gives the push address of the browser only to the player's contacts, end-to-end encrypted. A contact who wants to play asks the Worker to forward a push without content to that address. The Worker signs the push, sends it and forgets it. The notification says only "A contact wants to play. Open the app to see who." It never takes the app online: the player still taps "Go online" (owner decision D8). The design adds new recipients, the push services, all companies of the United States (US), and it needs a new consent, new texts and rows in ADR 0007, and a new rate limit in the Worker. Section [Open questions for the owner](#open-questions-for-the-owner) lists what the owner decides.

## Terms

- **Web Push:** the standards that let a server send a message to a browser while no page of the app is open. They are the Push API of the World Wide Web Consortium ([W3C Push API][w3c-push]) and three Requests for Comments (RFC) of the Internet Engineering Task Force: the HTTP push protocol ([RFC 8030][rfc8030]), payload encryption ([RFC 8291][rfc8291]) and server identification ([RFC 8292][rfc8292]).
- **Push service:** the service that delivers pushes to one browser. The browser chooses it, not the app. Chrome and other Chromium browsers use Google's Firebase Cloud Messaging (FCM), Firefox uses Mozilla's push service, and Safari uses the Apple Push Notification service ([WebKit 2023][webkit-ios]). Edge uses Microsoft's Windows Push Notification Services (WNS); that is general knowledge, not checked for this ADR.
- **Push subscription, endpoint:** a subscription is what the browser returns when the app subscribes: an endpoint URL at the push service, and two values for payload encryption, the browser's P-256 public key (`p256dh`) and a 16-byte authentication secret (`auth`). Whoever knows the endpoint can try to push to that browser; the endpoint works like a bearer capability ([Push API][w3c-push], privacy considerations).
- **VAPID:** Voluntary Application Server Identification ([RFC 8292][rfc8292]). The sender signs a JSON Web Token (JWT) with ECDSA on the curve P-256 ("ES256") and sends it with its public key in the `Authorization` header. A subscription created with an application server key accepts only pushes signed with the matching private key.
- **Content-less push:** a push without a body. The service worker shows a fixed text.
- **Play request:** the new message of this design. A player asks an offline contact to come online and play. It is not the challenge of the [P5 spec][p5-invite], which reaches only an online contact.
- **Home Screen web app:** on iOS and iPadOS, the app added to the Home Screen from Safari's share menu and opened from there.
- **Owner decisions in force:** D8 of 2026-12-08: offline is the default, and only a click goes online, at every page load. R3 of 2026-12-10: a challenge expires counted from its arrival. R5 of 2026-12-10: an invitation says whether the game is new or continued.
## Context

Today a challenge reaches a contact only while the contact's app is online. Rule 1 of the [P5 spec][p5-invite], "Rules of the invitation", says: "Before a CHALLENGE, the host calls `probe(contactId)`. If the result is `offline`, then `challenge()` returns `offline` and sends nothing." Owner decision D8 makes the app start offline at every page load. So two players meet only when both have opened the app and tapped "Go online" at about the same time, which in practice needs a message outside the app.

The owner asked on 2026-12-10 whether push notifications can close that gap. This ADR answers that question. It builds nothing.

## Evidence

All web sources were read on 2026-12-10. "Unconfirmed" marks a statement that no source read for this ADR confirmed.

### The protocol

- **Delivery headers** ([RFC 8030][rfc8030], December 2016). `TTL` "contains a value in seconds that suggests how long a push message is retained by the push service"; a push with `TTL: 0` is delivered only if the browser is reachable at that moment. `Urgency` takes `very-low`, `low`, `normal` or `high`; the default is `normal`, and the push service may hold a push of low urgency until the device is on power or Wi-Fi. `Topic` correlates pushes to the same subscription, so that a newer push replaces an undelivered older one; its value is visible to the push service.
- **Encryption** ([RFC 8291][rfc8291], November 2017). A payload is encrypted with ECDH on P-256, HKDF with SHA-256 and the content coding `aes128gcm`. A push service need not accept more than 4,096 bytes of body, which leaves 3,993 bytes of plain text. The push service cannot read the payload, but it sees "the timing and length", which sender talks to which browser, and which subscription.
- **Server identification** ([RFC 8292][rfc8292], November 2017). The JWT is signed with ES256, its `aud` claim is the origin of the endpoint, its `exp` claim "MUST NOT be more than 24 hours from the time of the request", and its `sub` claim SHOULD be a `mailto:` or `https:` contact of the sender. A push service must reject a push to a restricted subscription without a valid VAPID signature.
- **The Push API** ([W3C Working Draft of 2026-11-21][w3c-push], a work in progress). `userVisibleOnly` promises that every push leads to something the user sees, for example a notification. `expirationTime` can end a subscription, and the event `pushsubscriptionchange` reports a new one. Subscribing asks for the permission "push". The push service "is still exposed to the metadata of messages", including timing, frequency and size.

### Browsers and platforms

- **iOS and iPadOS.** "Now with iOS and iPadOS 16.4, we are adding support for Web Push to Home Screen web apps"; "A web app that has been added to the Home Screen can request permission to receive push notifications", and only in response to a direct user action such as a tap. The push service is Apple's, on `*.push.apple.com` ([WebKit blog of 2023-02-16][webkit-ios]). A Safari tab gets no push.
- **Safari and silent pushes.** "The Web Push API is not an invitation for silent background runtime"; "Violations of the `userVisibleOnly` promise will result in a push subscription being revoked", and "requesting a push subscription requires an explicit user gesture" ([WebKit blog of 2022-06-07][webkit-push]). That Chrome also requires `userVisibleOnly: true` is general knowledge and unconfirmed for this ADR.
- **Home Screen apps in the EU.** In February 2024 Apple announced that iOS 17.4 would disable Home Screen web apps in the EU; on 2024-03-01 it reversed that plan ([MacRumors of 2024-03-01][macrumors], reported). Whether push works for Home Screen web apps in the EU today was not tested on a device.
- **Desktop.** "The only time a push won't be received is when the browser is completely closed"; on Android, the operating system wakes the browser ([web.dev push FAQ][webdev-faq], no date on the page).
- **No push from the browser itself.** A browser cannot send a push to another browser's push service: "all major push services (Mozilla Autopush, FCM, WNS, etc.) block the Web Push requests coming directly from a browser" ([Pushpad blog of 2022-09-29][pushpad-cors]). This is a vendor blog; no statement of Google, Mozilla or Microsoft was found, so it is unconfirmed. The design below therefore sends every push through the Worker.
- **Time to live.** The push services cap `TTL`, but the sources disagree on the cap: an example in Mozilla's blog of 2016 uses 5,184,000 s, a vendor guide names 2,419,200 s (unconfirmed). This design uses a short `TTL`, so the cap does not matter.

### The Cloudflare Worker as sender

- **Cryptography.** Workers support ECDSA with "`P-256`, `P-384`, and `P-521`" for sign and verify, and ECDH, HKDF and AES-GCM ([Workers Web Crypto][cf-webcrypto]). The page names no curves for ECDH, so ECDH on P-256 in the Worker is unconfirmed; the design below needs only ECDSA in the Worker.
- **Outgoing requests.** A Worker may make 50 subrequests per invocation on the Free plan and 10,000 on Workers Paid; CPU time is 10 ms per request on the Free plan ([Workers limits][cf-limits]). Workers have "no additional charges for data transfer (egress) or throughput (bandwidth)" ([Workers pricing][cf-workers-pricing]). Neither page says that a subrequest is billed.

## Analysis

### Who holds the subscriptions

A push needs the recipient's endpoint at the moment a contact wants to play. Three places could hold it:

1. **The service stores one endpoint per contact pair.** The recipient registers its endpoint under a value that the requester can name. This makes the Worker store personal data for as long as the subscription lives. [ADR 0007][adr7], row R8, promises that "the Worker stores no personal data except the mailbox, for at most 49 hours". It also links the pair across days, because the stored record must outlive the presence tokens, which change every UTC day so that the server cannot link them ([ADR 0006][adr6-tokens], "Pair keys and presence tokens"). It needs a deletion path and a retention rule. This ADR advises against it.
2. **The contacts hold the endpoint, and the Worker forwards.** The recipient gives its endpoint to its own contacts, end-to-end encrypted over a game session, and each contact keeps it on its own device. To ask, the requester's app sends the endpoint to the Worker, which signs and sends the push and forgets the endpoint. The service stores nothing. This is the design of the [recommendation](#recommendation).
3. **The requester's browser sends the push itself.** This needs no server, but the push services refuse requests from a browser (Pushpad, unconfirmed), and the requester's IP address would reach the recipient's push service. Not possible as far as this ADR found.

### Content-less push or encrypted payload

A push without a body tells the push service and the Worker only that someone wants this browser's attention at a time. The notification then shows a fixed text and cannot name the contact or say whether the game is new or continued.

An encrypted payload ([RFC 8291][rfc8291]) can carry the contact and the kind of game: the requester's browser encrypts it with the recipient's `p256dh` and `auth`, which the recipient then also gives its contacts, and the Worker forwards the ciphertext unchanged. Neither the Worker nor the push service can read it, but both see its length, which padding can hide. The service worker would read the contact's name from the device's own store. A name on the lock screen is visible to anyone who holds the phone.

The content-less push is the smaller step. The challenge that follows, once the recipient is online, carries the game and says whether it is new or continued (owner decision R5; [P5 spec][p5-invite]).

### Interplay with the offline default

A push wakes the service worker, not the app. The browser keeps its own connection to its push service whether the app is online or not; that connection is no request of the app. The push handler stores the arrival time of the push on the device, shows the notification and does nothing else: no `fetch`, no WebSocket, no connection. A tap on the notification opens the app, which starts offline as at every page load (D8), reads the stored time and shows a line that a contact asked to play at that time. The player taps "Go online", and only then does the lobby show which contacts are online. A notification therefore never takes the app online.

The requester's app is online when it asks, because only an online app reaches the Worker. When the recipient comes online within the play request's lifetime, the requester's app sees the recipient's presence and can send the challenge. Under owner decision R3 the challenge's answer window then counts from its arrival, so the time the recipient took to open the app does not shorten it.

### Abuse

- **Notification spam by a contact.** Because the subscription is created with the service's VAPID public key, only a sender with the service's private key can push to it ([RFC 8292][rfc8292]). A contact who knows the endpoint can push only through the Worker and its limits. Whether every push service enforces the restriction was not tested. The service worker shows every push under one notification tag, so a new push replaces the visible notification instead of adding one.
- **Spam by anyone who learned an endpoint.** A contact can pass an endpoint on. The Worker cannot tell whose endpoint it is, so it limits pushes per endpoint as well as per IP pseudonym. The player stops all pushes by turning the setting off, which deletes the subscription; the new endpoint after turning it on again reaches only the contacts the player then plays with.
- **Traffic to third parties.** The Worker sends a push only to an endpoint whose host is on a fixed list of push services, only with an empty body and only after its limits allow it. It cannot be aimed at any other host. A push to a subscription of another app fails at the push service, because the signature does not match (RFC 8292).
- **Reputation.** Many failed pushes might harm the standing of the service's VAPID key at a push service; no push service documents this (unconfirmed).

### Cost

One push costs one billed incoming WebSocket message (a twentieth of a Durable Object request), one subrequest and one ECDSA signature. The Worker can reuse a signed JWT per push service origin for up to 24 hours ([RFC 8292][rfc8292]), so it signs about once a day per push service. On both Cloudflare plans the cost is negligible (inference from [Workers pricing][cf-workers-pricing]; the CPU time of one signature was not measured). The Free plan's 50 subrequests per invocation allow one push per frame with room to spare.

### Permission prompt

The browser asks for the permission only after a tap of the player. The app shows its own short explanation first and asks the browser only when the player confirms there, because after a refusal in the browser's prompt the app can usually not ask again; the player must change it in the browser's settings (general knowledge, unconfirmed for each browser). The app never asks at app start and never in a Safari tab on iOS, where push does not exist.

## Recommendation

Build it later, if the online mode is used and players ask for it, as an optional second opt-in with the smallest design below. Do not build the server-held subscriptions of [option 1](#who-holds-the-subscriptions). If the owner wants no new recipients and no new consent, the alternative is never: players then keep arranging their games outside the app.

### The smallest design

1. **A second opt-in.** The setting "Tell me when a contact wants to play" is off by default. It appears only while the online mode is on, and only where the browser supports the Push API; on iOS and iPadOS only in the Home Screen web app. Turning it on shows one explanation with two equal buttons, then the browser's prompt, then `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })` with the service's VAPID public key.
2. **The endpoint goes only to contacts.** The app sends the endpoint to a contact over the encrypted game session, as a new game message, and to no other party. The contact's app stores it with the contact. The service stores no endpoint. A contact from whom the player hides the presence ([ADR 0007][adr7], "Controls") gets no endpoint, and the player's app asks it to delete the one it has.
3. **The Worker forwards one push and forgets it.** A new client frame `push {endpoint}` reaches the Worker. The Worker checks that the endpoint uses `https`, that its host is on a fixed list of push services, that the IP pseudonym has not sent more than 5 pushes in 60 s, and that the endpoint has had no push in the last 600 s and at most 10 in the current UTC day *(proposals)*. It then sends the push with an empty body and the headers `TTL: 600`, `Urgency: normal` and `Topic: play` *(proposals)*, signed with the VAPID private key, a Worker secret, and with a `sub` claim from a Worker variable that phase P7 sets outside the repository. It answers `push_sent`, `push_gone` for a reply 404 or 410 of the push service, after which the requester's app deletes the endpoint, or `push_failed`. It writes nothing to storage or logs. The counts per endpoint live in memory until 00:00 UTC.
4. **The notification has no content.** When a push arrives, the service worker writes its arrival time into the app's online database (IndexedDB) on the device, in place of an earlier one, and shows "A contact wants to play. Open the app to see who." in the app's language, under the tag `play`. It does nothing else: no request, no connection. A tap on the notification opens the app, or focuses a window of the app that is already open.
5. **A tap opens the app offline.** The app starts offline (D8). When it starts or its window gets the focus, it reads the stored arrival time and shows the line "A contact asked you to play at [time]. Go online to see who." with "Go online"; [time] is that arrival time. When the player goes online or closes the line, the app deletes the stored time. The URL of the app carries no identity, no key and no address.
6. **The play request lives 10 minutes.** The requester's app shows "Asked [name] to play" for 600 s, the `TTL` of the push. If the contact comes online in that time, the requester's app offers the challenge, and the challenge says whether the game is new or continued (R5).
7. **Every exit deletes the subscription.** Turning the setting off, turning the online mode off, "Delete all online data" and "Reset online identity" call `unsubscribe()`. A contact's stale endpoint then gets `push_gone` and is deleted at the next use.

- **Origin:** this ADR, on the owner's question of 2026-12-10. The numbers marked *(proposal)* are this ADR's and wait for the owner. Rule 3's `TTL`, `Urgency` and `Topic` follow [RFC 8030][rfc8030]; the VAPID signature follows [RFC 8292][rfc8292]; rule 1's user gesture and Home Screen limit follow [WebKit 2023][webkit-ios].
- **Rationale:** rules 2 and 3 keep the promise of ADR 0007 that the Worker stores no personal data except the mailbox, and keep the daily presence tokens unlinkable. Rule 3's limits per endpoint bound spam from anyone who learned an endpoint, since the VAPID restriction makes the Worker the only sender. Rule 4 gives the push services and the lock screen nothing beyond "someone wants to play". Rule 5 keeps D8: no push, notification or tap takes the app online by itself. Rule 7 makes withdrawal end the processing at once.
- **Limits:** the design notifies only players who opted in, whose browser supports push, whose desktop browser is running, and on iPhone and iPad only in the Home Screen web app. A push service may deliver late or not at all; a play request is a hint, not a promise. The limits per endpoint live in memory, so a restart of the Durable Object resets them. The design does not hide from the push service that this browser receives pushes of this app.

### Changes to ADR 0007 that the design needs

- **A new purpose and its consent.** "Notify me when a contact wants to play" is a purpose of its own, so it gets its own consent screen, its own text and version, and its own withdrawal ([ADR 0007][adr7], B10 "One purpose per dialog").
- **Data inventory.** New rows for: the endpoint in the Worker's memory while it sends one push, and the counts per endpoint until 00:00 UTC; the endpoint on each contact's device; the push service of the player's browser, which receives the push from a Cloudflare address, with its time, its `Topic` and the operator contact in the `sub` claim; the player's own push subscription on the device; and the arrival time of the last push on the device, until the player goes online or closes the line of rule 5.
- **Transfers outside the EU.** Google, Apple, Microsoft and Mozilla are US companies (general knowledge). The warning text and section "Transfers outside the EU" name the push services as recipients; whether each relies on the EU-US Data Privacy Framework was not checked.
- **New texts in English and German.** The explanation before the browser's prompt, the notification text, the line in the app after a tap, the label of the setting and a line in W-DETAILS. Layer 3 adds the push services to headings 4, 5, 6, 7 and 9.
- **Controls and rows.** A new row in "Controls" (default off) and new rows in "What the app shows when" for turning the setting on, for an arriving push and for a tap on the notification. "Delete all online data", "Reset online identity" and turning the online mode off also delete the subscription.
- **What the app never does.** A new item: a push, a notification or a tap on it never takes the app online and never sends a request by itself.
- **Points for a lawyer.** The role of the push services: the browser chooses them, and the operator sends to them. Whether the endpoint that a contact stores on a device is processing by the operator. Whether a consent given in the app also covers the push service's own processing.

## Alternatives

1. **Never.** Players arrange their games outside the app, as today. No new recipients, no new consent, no new code. It stays the answer if the owner weighs the new recipients higher than the convenience.
2. **Server-held subscriptions** ([option 1](#who-holds-the-subscriptions)). Rejected: stored personal data, links across the daily tokens, and a broken promise of ADR 0007.
3. **Pushes sent by the requester's browser** ([option 3](#who-holds-the-subscriptions)). Not possible: the push services refuse requests from browsers (unconfirmed by the vendors).
4. **An encrypted payload from the start.** Postponed: it can name the contact and the game, but it gives each contact two more keys and puts names on the lock screen. It can follow the content-less design with one change at the Worker: it then forwards a body of at most 4,096 bytes that it cannot read.
5. **A per-player VAPID key shared with the contacts.** Rejected: each contact could then push from any server, past the Worker's limits.

## Open questions for the owner

- [ ] 1. **Build it at all?** Later as an optional second opt-in, as recommended, or never?
- [ ] 2. **New recipients.** Accept that the push service of each opted-in player's browser (Google, Apple, Microsoft or Mozilla) learns when contacts ask that player to play, and that the consent text names them?
- [ ] 3. **Content.** Content-less ("A contact wants to play") first, or an encrypted payload with the contact's name and whether the game is new or continued?
- [ ] 4. **Who receives the endpoint.** All contacts, or only contacts the player picks?
- [ ] 5. **Limits.** 1 push per endpoint in 600 s, at most 10 a day, and 5 per IP pseudonym in 60 s: keep these proposals?
- [ ] 6. **Lifetime of a play request.** 10 minutes (`TTL: 600`), or longer?
- [ ] 7. **Urgency.** `normal`, which the push service may hold back while the phone's battery is low ([RFC 8030][rfc8030]), or `high`?
- [ ] 8. **Operator contact in VAPID.** The `sub` claim should name a `mailto:` or `https:` contact of the operator. Which one, set outside the repository by phase P7?

## When to revisit

- After the first tests of the online mode: whether players ask for notifications decides question 1.
- When Apple, Google, Mozilla or Microsoft change web push, for example Home Screen apps in the EU, or the treatment of pushes that show no notification.
- When the service changes from one Durable Object to several: the limits per endpoint then need a shared count.
- When the owner changes the offline default D8.

## References

- [ADR 0006][adr6-tokens]: the daily presence tokens, whose unlinkability the design keeps.
- [ADR 0007][adr7]: the consent design, the data inventory and the promises that the design must keep.
- [ADR 0008](0008-relay-mode-websocket-default.md): the relay mode; a play request uses the signalling connection like every other frame.
- [P5 spec][p5-invite], "Rules of the invitation": the challenge, its probe and its answer window.
- [ADR 0001](0001-browser-mode-without-rows1.md) to [ADR 0003](0003-teavm-default-engine.md): format of this ADR.

[adr6-tokens]: 0006-online-crypto-suite-and-threat-model.md#pair-keys-and-presence-tokens
[adr7]: 0007-online-consent-and-privacy-notice.md
[p5-invite]: ../plans/2026-12-10-online-game.spec.md#rules-of-the-invitation
[w3c-push]: https://www.w3.org/TR/push-api/
[rfc8030]: https://datatracker.ietf.org/doc/html/rfc8030
[rfc8291]: https://datatracker.ietf.org/doc/html/rfc8291
[rfc8292]: https://datatracker.ietf.org/doc/html/rfc8292
[webkit-ios]: https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
[webkit-push]: https://webkit.org/blog/12945/meet-web-push/
[macrumors]: https://www.macrumors.com/2024/03/01/apple-walks-back-decision-to-disable-eu-web-apps/
[webdev-faq]: https://web.dev/articles/push-notifications-faq
[pushpad-cors]: https://pushpad.xyz/blog/p2p-notifications-cors-is-removed-from-all-major-push-services
[cf-webcrypto]: https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
[cf-limits]: https://developers.cloudflare.com/workers/platform/limits/
[cf-workers-pricing]: https://developers.cloudflare.com/workers/platform/pricing/
