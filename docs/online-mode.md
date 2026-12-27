# Online mode: playing with contacts

**TL;DR:** The online mode lets two or three people play Marble Lantern against each other, each in their own browser. It is opt-in: the app works offline as before, and the online mode stays off until the player turns it on. Even then, every page load starts offline, and the app connects only after a tap on "Go online". Players pair once, by a QR code (a two-dimensional barcode) or a link, and a typed 6-digit code, and then play only with these contacts. A game runs browser to browser over WebRTC, inside an end-to-end encrypted channel. A small signalling service on Cloudflare helps the browsers find each other, and it relays the encrypted game when no direct path works or when a player hides the Internet Protocol (IP) address. Each player sees which move help the others use: none, targets or AI (artificial intelligence, here any engine output). Games of three people, and games of two people with the AI on the third seat, are possible. A message may be sent again at any time without being processed twice, and a game whose sides disagree can restart from the position that all honest sides confirmed. The service sees IP addresses and encrypted data, but no names and no moves. On 2026-12-15 the protocol, the cryptography, the storage and the game logic are built and tested; the screens (phase P6) and the deployment (phase P7) are not. This document is the overview; the ADRs and specs in [Where to read more](#where-to-read-more) hold the rules.

## Contents

- [Terms](#terms)
- [Status](#status)
- [The offline default and the extra click](#the-offline-default-and-the-extra-click)
- [Contacts and invites](#contacts-and-invites)
- [How a game runs](#how-a-game-runs)
- [Help levels and what co-players see](#help-levels-and-what-co-players-see)
- [Games of two, of three people, and with an AI seat](#games-of-two-of-three-people-and-with-an-ai-seat)
- [Retries and restart from the common position](#retries-and-restart-from-the-common-position)
- [Saved games](#saved-games)
- [Privacy in plain words](#privacy-in-plain-words)
- [What the service sees](#what-the-service-sees)
- [Limits](#limits)
- [Run the stack locally](#run-the-stack-locally)
- [Where to read more](#where-to-read-more)

## Terms

- **Online mode:** in this document, the opt-in mode for games between contacts, browser to browser. It is not the **server engines build**, the server build of the app (the Spring Boot jar from `app/`, `__ONLINE__`), which section "The two modes" of [`docs/web-ui.md`](web-ui.md#the-two-modes) describes. The badge of that build still says "online". This document never means that build.
- **Contact:** a player with whom this player has finished pairing. The app plays online games only with contacts.
- **Signalling service:** the Cloudflare Worker in `signal/` with one Durable Object (a Cloudflare object with its own state). It sets up games, shows which contacts are online, holds the mailbox of a pairing and relays encrypted data ([`signal/README.md`](../signal/README.md)).
- **Host, guest:** the host sends the challenge and chooses the variant and the seats; a guest accepts it. In a game of three people the **lead guest** is the guest on the lower seat; it starts the connection between the two guests.
- **Co-player:** another seat of the same game: in a game of two the opponent, in a game of three each of the two others, the AI seat included.
- **Help level:** which move help a player uses: `none`, `targets` (the legal targets of the selected piece) or `ai` (any engine output).
- **Relay, direct path:** on a direct path the browsers exchange packets with each other, so each sees the other's IP address. On the relay the encrypted game passes the signalling service (relay mode `ws`, the default since 2026-12-10, [ADR 0008](adr/0008-relay-mode-websocket-default.md)), or Cloudflare's TURN service (Traversal Using Relays around NAT, network address translation) in relay mode `turn`, which the operator can switch to.
- **Short authentication string (SAS):** the 6-digit code that each device shows during pairing ([ADR 0006](adr/0006-online-crypto-suite-and-threat-model.md#sas-comparison)).
- **STUN:** Session Traversal Utilities for NAT, a Cloudflare server that tells a browser its public address, so that two browsers can try a direct path.
- **ADR, spec:** an architecture decision record (ADR) in `docs/adr/` records one decision with its reasons; a spec in `docs/plans/` states what one phase builds and how its result is checked.
- **HELLO, SYNC, ACK, END:** names of messages between the apps, written in capitals as in the specs. HELLO opens a session, SYNC carries the whole move history, ACK confirms a move, END reports the end of a game.
- **Phases P1 to P8:** the steps of the plan for the online mode, which the owner approved on 2026-12-06 and which is not stored in this repository: P1 cryptography, P2 contacts and storage, P3 signalling service, P4 transport, P5 the online game, P6 the screens, P7 deployment, P8 the documentation. The specs in `docs/plans/` say which phase they cover.

## Status

Status on 2026-12-15, on the branch of the online mode, with the rows P3 and P6 updated on 2026-12-17.

| Part | Phase | State |
|---|---|---|
| Cryptography: identity, pairing with SAS, presence tokens, session handshake, record channel | P1 | built and tested, `web/src/online/crypto/` |
| Contacts, invites, QR code, join page, the online database `marble-lantern-online` | P2 | built and tested, `web/src/online/contacts/` |
| Signalling service | P3 | built and tested in local workerd (the Workers runtime): 848 tests in 45 files passed on 2026-12-17 (`npx vitest run` in `signal/`), after the limits of 2026-12-16 (at most 20 live invites per address, and a close after more than 10 refused messages within 10 seconds); never deployed |
| Transport: one WebSocket per installation, one WebRTC connection per pair, the relay | P4 | built and tested, `web/src/online/transport/`; the relay on real phones is not tested |
| The online game: games of two, help disclosure, the AI seat, games of three people, retries and restart | P5 and the [help spec](plans/2026-12-14-online-help-and-three-players.spec.md), steps 1 to 3 | built and tested, `web/src/online/game/`; a machine-checked model in [`docs/verification/online-mesh/`](verification/online-mesh/README.md); the [fault-injection suite](#the-fault-injection-suite) passed every scenario on 2026-12-15 |
| Screens: consent, lobby, contacts, challenge, play screen, settings, saved games | P6 | designed (148 states in [`web/design/online/`](../web/design/online/README.md), signed off by the owner on 2026-12-15) and specified in seven slices ([P6 spec](plans/2026-12-15-online-ui.spec.md)). Slices 1 to 6 were built by 2026-12-16, and slice 7, the screens of a game of three people, on 2026-12-18 (commits `4e4d48c` to `ca7cad1`); they run in a signal-URL build against a local service. The states of the owner's answers of 2026-12-18 (Undo, an expired invite, a failed "Go online", a shared web address) were built on the same day. The service is not deployed (P7), so nobody can play online outside a local setup |
| Deployment of the service and of a build with the online mode, the checks on the edge | P7 | not done; the GitHub Pages build contains no online code |
| This document, the [privacy notice page text](online-privacy-page.md) | P8 | first versions |

Sections below describe the design of all phases. Where a feature exists only as a design, the section says "planned".

## The offline default and the extra click

The app starts offline at every page load, in every new tab, after a reload and after a restore from the browser's back/forward cache, also for a player who has consented. It sends nothing to the signalling service, to STUN or to TURN until the player acts.

1. **Consent, once.** The first time a player opens an online feature (the lobby, "Invite a contact" or an invite link), the app shows one consent screen with two buttons of equal weight: "Turn on online mode" and "Not now". The screen says where the data go and that the other players can see the IP address. Its texts are W-CONSENT and W-DETAILS of [ADR 0007](adr/0007-online-consent-and-privacy-notice.md#draft-ui-texts). The tap on "Turn on online mode" records the consent on the device and takes this tab online.
2. **"Go online", at every page load.** Afterwards the app asks no more questions, but it still starts offline. In the lobby or on the "Online privacy" page the player taps "Go online", and only this tab connects, until the next page load or "Go offline". Nothing remembers the tap. This is the extra click.
3. **The connect delay.** Each connection waits 3 to 60 seconds before its first message, longer when many players connect at once. The app shows the remaining time.
4. **Turning it off.** One tap on the switch on the "Online privacy" page closes every connection at once. The player then chooses "Keep for later" or "Delete now".

Origin: the owner's decision of 2026-12-06 that the online mode is opt-in and off by default, and owner decision D8 of 2026-12-08: offline at every page load, online only on a tap ([ADR 0007](adr/0007-online-consent-and-privacy-notice.md#design-rules), design rule 2). The code holds the gate: the online modules load only through a dynamic `import()` after the tap ([transport spec](plans/2026-12-08-online-transport.spec.md), "Consent gate"). The back/forward cache counts as a page load since commit `b3361b3` of 2026-12-16: a page that goes into the cache or comes back from it goes offline as on "Go offline". If "Go online" fails, the tab returns to offline. Since the owner's answers of 2026-12-18 the strip names the reason and offers "Try again" (commits `e644274` and `002c4e2`). The reasons are: a part of the app did not load, the online settings could not be read, or the device's storage did not open. On a shared web address, a host that is `github.io` or ends in `.github.io`, the app refuses to go online at all, also when the build check missed it, and offers no button ([P6 spec](plans/2026-12-15-online-ui.spec.md), open questions 22 and 23). The screens are built in slices 1 to 7 of P6.

## Contacts and invites

A player can play only with contacts. Pairing makes a contact, and it needs both people at once, in person or on a voice or video call.

1. Player A taps "Invite a contact". The app shows a QR code and a link of the form `<app URL>join/#i=v1.<payload>`. The invite can be used for 24 hours. Since owner decision R16 of 2026-12-18, the inviter's app ends an invite that is older than 24 hours by its own clock, also when an answer waits (commit `a43920f`). It deletes the invite on the server and shows "Invite expired" with "Make a new invite" ([P6 spec](plans/2026-12-15-online-ui.spec.md#states-the-gallery-does-not-draw)). The server deletes an invite that nobody deleted at most 48 hours 30 minutes after it was created (P3 spec, "Lifetime, one rule").
2. Player B scans the code or opens the link. The join page removes the invite from the address before any other script runs.
3. The two devices exchange encrypted pairing data through a mailbox on the signalling service. The mailbox has five write-once slots and lives at most 48 hours from its first write; the service deletes it within 1 more hour. One internet address holds at most 20 live mailboxes at a time, so all players behind one shared address, such as a mobile network's or a campus's, share 20 open invites (a proposal of 2026-12-16 that the owner confirmed on 2026-12-18).
4. Each device shows a 6-digit code. Each player types the code of the other player's device. A contact exists only after both devices have checked the code. There is no way to skip this step and no "verified" badge.
5. Each player gives the contact a name. The name stays on the device; the service never learns it.

The contact is stored on the device only: its fingerprint, its public keys, the name and a secret that the pair shares. There is no account and no server-side contact list. While a player's app is online, the player's contacts see that, and the player sees which contacts are online; presence always works both ways. "Show me online only in the lobby" limits the connection: the app connects only while the lobby or a pairing screen is open or a game runs, and only then do contacts see the player online ([ADR 0007](adr/0007-online-consent-and-privacy-notice.md#what-the-app-shows-when), row S13). "Hide from this contact" hides both from each other and also stops games between the two.

Origin: [ADR 0006](adr/0006-online-crypto-suite-and-threat-model.md), sections "Invite link", "Pairing over the mailbox" and "SAS comparison" (owner decision 4: the code comparison is required for every pairing); [contacts spec](plans/2026-12-08-online-contacts.spec.md).

## How a game runs

A game of two players, step by step:

1. **Challenge.** The host picks an online contact, a variant (jump rule, board size, foreign corners) and a seat, and sends a challenge. A challenge reaches only a contact whose app is online, because the service stores no message for later. It says whether the game is new or continues a position.
2. **Answer.** The guest has 120 seconds from the arrival to tap "Accept" or to decline. A guest who already has a game loaded answers "busy" by itself.
3. **Connection.** The two apps open one encrypted session. They try a direct path first and switch to the relay after 8 seconds or on a failure, or use the relay from the start while a player hides the IP address. The game starts when both sides have sent HELLO and agreed on the history.
4. **Moves.** Each side checks every move of a co-player with the same rules check as a local move. Every move gets an ACK, an answer that confirms it. A move without an ACK for 10 seconds shows as unconfirmed.
5. **Interruptions.** If the connection drops, the game waits (`waiting-for-opponent`). The host tries a new session at most every 15 seconds for 10 minutes; "Reconnect" tries at once. The new session exchanges the histories (SYNC) and merges them, and the game goes on. A game never ends because a connection dropped.
6. **End.** A win on the board, a resignation, a leave or a conflict between the histories ends the game. Each end has a reason, which both sides show.

During a live game the app offers no swap and no engine level, and "New game" first asks the player. Since owner decision R15 of 2026-12-18 the online action bar has its own Undo (commits `5144e64` to `7de8ada`): after a question, it takes back the player's last move and every move after it, and ends the online game. The co-players see a warning, and both sides can start a new game from the position after the take-back or from the original position ([help spec](plans/2026-12-14-online-help-and-three-players.spec.md#part-g-taking-back-a-move-in-an-online-game), Part G). In a game of three people the question and the warning still name only one co-player ([P6 spec](plans/2026-12-15-online-ui.spec.md#api-gaps), gap G12). A game link that arrives during a live game, pasted or from "Open" in the finished games, changes nothing: the page shows the live game again. The app writes the game's address only while the play screen shows. Both rules date from 2026-12-16; the owner has not confirmed the first ([P6 spec](plans/2026-12-15-online-ui.spec.md), open question 19). The address of the page holds the moves and the variant, without any name or key, so a reload keeps the board ([web UI, addresses without seats](web-ui.md#addresses-without-seats)). After a reload the game needs "Go online" and "Resume". A second tab can take over the connection; the game in the first tab then stops without ending and can be resumed.

Origin: [P5 spec](plans/2026-12-10-online-game.spec.md), sections "Invitation over app signals", "Session protocol", "Sessions and reconnect" and "Bounds and timeouts", with owner decisions R2 to R7 of 2026-12-10. The numbers 120 s, 10 s and 15 s are proposals of that spec.

## Help levels and what co-players see

Move help is allowed in online games, and the co-players see which help a player uses (owner decisions R10 and R12 of 2026-12-14).

| Guide level on the play screen | Help level | What the co-players see |
|---|---|---|
| Off | `none` | "No help" |
| Targets | `targets` | "Targets" |
| With evaluation, With net hints | `ai` | "AI help" |

- **Engine output counts as AI help.** In a live online game the advantage strip and "Explain this position" appear only at the help level `ai`. "Continue from here" during a live game opens a new tab and counts as AI help until the player's next move.
- **Each move carries a level.** A move carries the highest level in force since the player's previous move, so a player cannot look at the engine and switch back before moving. A change of level also goes to the co-players at once.
- **What the screen shows.** The seats card shows a badge with each player's level next to the name, the player's own included. The move list marks every move made with AI help with "AI" (German "KI"), also in saved games. The result card counts each person's moves with AI help.
- **Not in the address.** The page address holds moves and variant only, so a shared link and a reloaded page show no marks.

Limit: the level is what the player's app reports. A changed app can report less, and a player can analyse the moves in another tab or another app without a report. Fair play stays a non-goal.

Origin: [help spec](plans/2026-12-14-online-help-and-three-players.spec.md), Part A; the mapping, the strip rule and the level of a move are proposals of that spec (its open questions 2, 3 and 5).

## Games of two, of three people, and with an AI seat

| Game | Who plays | How the apps connect |
|---|---|---|
| Two players | the host and one contact | one session |
| Three players with an AI seat | the host, one contact, and the AI on the third seat | one session; only the host's app computes the AI's moves and sends each one as a move with the level `ai`, and the guest checks it like any other move |
| Three people | the host and two contacts, who must also be contacts of each other | three sessions, one per pair (a mesh); the lead guest starts the session between the two guests |

- **Seats.** The host chooses the seats. In a game of three every seat plays in turn; the seat on move after `ply` plies is `ply % 3`.
- **The AI.** The host chooses its strength in the challenge, and it stays for the game. While the host is away, the AI cannot move.
- **A player drops.** The game pauses: the others play on until the dropped player's seat is on turn, then they wait. No AI takes over, and any player can end the game with "End game".
- **The end.** A resignation or a leave ends a game of three for all three, without a winner. The first seat that fills its goal wins; there is no "Play on for 2nd place" online.
- **The IP address.** In a game of three people a guest's address reaches the host and the co-guest, whom the host chose. The challenge names the co-guest, and the guest can hide the address from each of the two before accepting. The incoming challenge names the co-guest and shows one IP notice per co-player (P6 slice 7, built on 2026-12-18). Before slice 7, the app declined every challenge with a third person by itself.

Origin: owner decision R11 of 2026-12-14 (one seat may be an AI); the mesh, the pause and the end for all are proposals of the [help spec](plans/2026-12-14-online-help-and-three-players.spec.md), Parts B and C, and its open questions 1, 6, 7 and 9.

## Retries and restart from the common position

Phones lose connections, and middleboxes can leave a side unsure what arrived. Two owner decisions of 2026-12-14 shape how a game survives that.

- **A retry never counts twice (R13).** Any side may send any message again at any time. A copy with the same ply and content gets its ACK again or changes nothing. Only other content at the same ply is a conflict. "Rebuild connection" replaces the session in every live phase, and the new session settles the state. Bounds stop a flood: at most 4 new sessions per 60 seconds per side, and more than 10 received copies in 5 seconds end the game. While the board synchronises, the game shows "Sync" (planned). In a game of three people a link can show "Sync paused" instead (`links[].syncPaused`, `web/src/online/game/mesh-game.ts`). Its sync window then stands still: one side holds the other's SYNC until its own start, or waits for a co-player that holds it. Neither shows a countdown (owner's request of 2026-12-15; [P6 spec](plans/2026-12-15-online-ui.spec.md#the-sync-indicator)). A rebuild that waits for its budget is a different wait; the P6 spec proposes to show it without seconds.
- **A desynced game can restart (R14).** When the histories of two sides disagree, the game ends with the reason `desync` and a cause, for example "The move lists differ after ply 12". The result card offers "Continue from the common position", the default, and "Continue from my position". The common position is the longest move history that every honest side has confirmed. The button opens "Continue this game?" at that position; from there the player can challenge the same contacts again, with new seats or with the AI on the faulty seat. The new game has a new game ID, and the old one stays saved with its reason.

Limit: in a game of three people, a faulty side can send different moves of one ply to the two others. The two honest boards then differ until those two compare histories, and the game ends with `desync`; the design accepts this as a residual risk.

Origin: owner decisions R13 and R14 of 2026-12-14; [help spec](plans/2026-12-14-online-help-and-three-players.spec.md), Part F; the numbers 4 per 60 s and 10 per 5 s were decided by delegation on 2026-12-15. The [formal model](verification/online-mesh/README.md) proves that no message is processed twice and that the common position is sound with one faulty side.

## Saved games

- **What is kept.** The app stores each online game in the online database on the device, with every move, the variant, the seats, the help level of every move, how it ended, and the contact's name.
- **How long.** A finished game stays 90 days after its end, at most 200 games. When the device runs short of storage, the oldest go first, but the 20 newest stay. A running game is never deleted this way. A game past these bounds goes at the next sweep, which runs when a game ends and when a tab goes online. The P6 spec proposes a sweep when the online part of the app opens, also while the online mode is off with the data kept.
- **What the player can do.** The list of finished games offers "Open", "Copy link" and "Delete" for each game, and "Delete all finished games". "Open" shows the game's address in the tab, which opens "Continue this game?" with a step control over every ply. The list reads only the device, so it works without "Go online" and also while the online mode is off with the data kept, and "Delete" can be undone instead of asking first ([P6 spec](plans/2026-12-15-online-ui.spec.md#saved-games-without-the-online-mode); built in slice 5 on 2026-12-16). The store can already read, delete and sweep saved games without current consent (commit `bbc9d69`).
- **Deleting a contact.** The app asks each time whether the saved games with that contact go too, with "Keep the games" preselected. Kept games keep the contact's name as a label.

Origin: owner decisions R6 and R8 of 2026-12-10; [P5 spec](plans/2026-12-10-online-game.spec.md#retention-of-saved-games), where 90 days, 200 games and the floor of 20 are proposals. The store is built in `web/src/online/contacts/store.ts`, the list in P6 slice 5.

## Privacy in plain words

- **Cloudflare sees your IP address** whenever your app is online, because the signalling service, STUN and the relay run on Cloudflare's worldwide network. That network can process it outside the European Union (EU), and Cloudflare can send data to the United States of America (USA). Cloudflare does not say how long it keeps IP addresses.
- **The other players see your IP address,** unless you hide it. Their apps get it while a game is set up. "Hide my IP address", for all games or for one contact, sends every game through the relay instead. Then the co-players see only an address of Cloudflare, not yours, and the game can be a little slower.
- **Nobody else can read your moves.** The game is end-to-end encrypted between the players' apps; the service and the operator cannot read it.
- **Your co-players see your help level,** with each move.
- **Your data stay on your device:** your online identity, your contacts with the names you gave them, your saved games and a note of what you agreed to. There is no account. Device backups can contain these data.
- **The page address holds the moves of a game,** without names. The browser history keeps it, and "Delete all online data" cannot clear the browser history.
- **You stay in control.** Turn the online mode off at any time, delete all online data, or reset your online identity.

The full texts are W-CONSENT, W-DETAILS and the [privacy notice page](online-privacy-page.md). ADR 0007 is research and design, not legal advice. It recommends that a lawyer check its points L1 to L6 before the online mode goes public; on 2026-12-26 the owner decided to go live without that check ([ADR 0007](adr/0007-online-consent-and-privacy-notice.md#owner-decisions-this-adr-builds-on), row 11).

## What the service sees

| The service sees | It does not see |
|---|---|
| each client's IP address, at Cloudflare's edge; the Worker reads it only to compute a 16-byte keyed hash (the IP pseudonym) for rate limits and stores the IP address nowhere | names of players or contacts |
| presence tokens: 16-byte values that only two contacts can compute, for one day. Two connections on one token show that two installations are a contact pair and online at the same time ([ADR 0006](adr/0006-online-crypto-suite-and-threat-model.md#non-goals), "Non-goals") | the other side of a token while only one side is online |
| one connection ID per installation and day | moves, help levels, the challenge and its answer: all of these are encrypted |
| encrypted setup messages and pairing data; the mailbox of a pairing for at most 49 hours, together with the owner tag: an 8-byte handle derived from the IP pseudonym of the address that created it, which holds neither the IP address nor the pseudonym (since 2026-12-16, so that one address holds at most 20 mailboxes; the owner treats it as a random handle that identifies no person, 2026-12-18). Since 2026-12-19 the service computes the tag under a random key that it makes itself, uses for new tags for at most 49 hours and deletes when no live mailbox needs it, at most 98 hours after it made it. The secret `RL_PEPPER` alone therefore does not give the tag of an address ([ADR 0007](adr/0007-online-consent-and-privacy-notice.md#data-inventory), row D3) | the players' keys or the 6-digit codes |
| in relay mode `ws`, the encrypted game records it passes on, their size and timing, and the bytes per pair per room and per day | the content of a relayed game |

How long the service keeps what it sees, read in the code of commit `d8eebe6` (2026-12-15), which added a retention alarm to the Durable Object:

- **The IP pseudonym** lives in memory while a connection from that address lives. Cloudflare's rate-limit counters hold it too. They count in windows of 60 seconds, but no Cloudflare source says how long a counter lives (checked on 2026-12-26).
- **The opener of a relay room.** In relay mode `ws`, a room record also holds the IP pseudonym of the connection that opened the room or last renewed it, also after that connection has ended. The service clears it when the room has ended, at the latest 5 minutes after. A room ends at most 2 hours after it was opened or last renewed.
- **A presence token and the connection ID** live in memory until the connection ends. A token on which a relay room was opened also stays as the key of its day record.
- **The day record of a relayed pair** holds the pair's presence token of that day and the bytes relayed in the room and on that day. The service deletes it at the later of two times: 00:00 UTC (Coordinated Universal Time) at the end of its day, and the end of its room. If a connection still holds the token then, the record goes when the last such connection ends.
- **A TURN credential** (relay mode `turn` or `both` only) goes from memory at its expiry, at most 600 seconds after it was issued, or earlier when it is revoked.
- **Earlier ends.** The opener's pseudonym, and a day record whose token no connection holds, go earlier when the Durable Object leaves memory or restarts. A day record also goes when the table of 10,000 records needs its place.

An alarm of the Durable Object deletes these data at their time, plus the delay with which the platform runs the alarm, which nobody has measured on the edge. The [signalling spec](plans/2026-12-06-signal-worker.spec.md#relay-mode-and-the-websocket-relay) keeps the day count until 00:00 UTC, as the code now does. It does not yet name the room's opener or the holder rule ([ADR 0007](adr/0007-online-consent-and-privacy-notice.md#data-inventory), rows D3, D4, D17 and D18).

The Worker writes no log of its own (`observability.enabled = false`, no `console` call). Whether that setting turns off every log on the Cloudflare edge is check P7-1, which has not run. Cloudflare's point-in-time recovery can restore a deleted mailbox for up to 30 days. Cloudflare's dashboard shows the operator the IP addresses of blocked requests, and of a sample of all requests to the operator's zone, for up to 31 days, whatever the Worker's log settings are (ADR 0007, row D11). Details: [`signal/README.md`](../signal/README.md#privacy-invariants), sections "Privacy invariants" and "Data location", and [ADR 0007](adr/0007-online-consent-and-privacy-notice.md#data-inventory), "Data inventory".

## Limits

- **No chat, no clock.** There is no chat, no emote, no draw offer and no rematch message; a rematch is a new challenge. A take-back (R15) ends the game instead of changing it. There is no game clock and no time limit per move.
- **One loaded game** per tab, and one incoming challenge per contact.
- **Twenty open invites per address.** All players behind one internet address share at most 20 live invite mailboxes of 48 hours.
- **Only online contacts.** A challenge reaches only a contact whose app is online. Push notifications are studied in [ADR 0009](adr/0009-push-notifications-for-challenges.md), which is proposed, not decided.
- **Contacts only.** Every co-player must be a contact; in a game of three people all three must be contacts of each other. No spectators, no ratings, no history shared between devices.
- **Fair play.** The app cannot detect a player who uses an engine elsewhere, and the help level is self-reported.
- **No revocation.** Deleting a contact removes it on this device only; the other side keeps its entry.
- **Devices.** On iPhone and iPad, Safari can delete the stored data of a site that is not used for a while; the app added to the Home Screen keeps them. The relay on real phones, the direct WebRTC path between real networks, WebKit and iOS are untested.
- **The relay has bounds.** In relay mode `ws` a pair may relay at most 4 megabytes (MB) or 2 hours per room and 16 MB a day.

## Run the stack locally

All commands run from the repository root inside devenv, which provides Node and npm with the age rule of [the supply-chain policy](supply-chain.md). The app has no online screens yet, so a local browser cannot play a game; the tests and the fault-injection suite drive the online modules directly.

### Unit tests

```sh
cd signal && devenv shell -- npm ci --ignore-scripts && devenv shell -- npm test
cd web && devenv shell -- npx vitest run src/online src/game src/app
```

The first line tests the signalling service in local workerd; on 2026-12-16 it passed 817 of 817 tests, and after the limits added later that day, `npx vitest run` passed 848 tests in 45 files on 2026-12-17. The second runs the online modules, the game logic and the app shell in `web/`.

### Integration tests against the local service

```sh
cd web && devenv shell -- npm run test:integration
```

Each test file starts its own `wrangler dev --local` from `signal/` and skips with a reason when `signal/node_modules` is missing. The files are `web/src/**/*.integration.test.ts`, for example `web/src/online/transport/relay.integration.test.ts`.

### The signalling service by hand

```sh
cd signal
WRANGLER_SEND_METRICS=false devenv shell -- npx wrangler dev --local --ip 127.0.0.1 --port 8787 \
  --persist-to "$(mktemp -d)" --var ALLOWED_ORIGINS:http://127.0.0.1:5173 \
  --var "RL_PEPPER:$(perl -e 'print join "", map { sprintf "%02x", int rand 256 } 1..32')" \
  --var STUN_URLS: --var RELAY_MODE:ws
```

`--var` sets the values that the committed `signal/wrangler.jsonc` leaves empty; no file with a secret is written. The service is ready when `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/v2/ws` prints `426` (measured on 2026-12-15: after about 3 seconds). A web build includes the online code only when the build variable `VITE_ML_SIGNAL_URL` holds the WebSocket URL, here `ws://127.0.0.1:8787/v2/ws`.

### The fault-injection suite

The suite runs the real signalling service and the built app in Docker. It drives two or three Chromium players through pairing and a game, and degrades the network between them: packet loss, delay, duplicates, resets, half-open connections, link flaps, and modified builds that send forged moves.

```sh
test/fault-injection/run.zsh smoke    # about 3 minutes after the first image build
test/fault-injection/run.zsh three    # the game of three people, about 22 minutes
test/fault-injection/run.zsh down     # remove containers and networks
```

It needs Docker (the context `orbstack`, or the one that `FI_DOCKER_CONTEXT` names) and about 4 gigabytes of disk. Exit code 0 means every test behaved as expected. On 2026-12-15 every scenario passed, and the list of expected failures was empty. Commands, faults, results and how to add a scenario: [`test/fault-injection/README.md`](../test/fault-injection/README.md).

## Where to read more

| Document | Content |
|---|---|
| [ADR 0004](adr/0004-signalling-worker-language.md) | the signalling service is written in TypeScript |
| [ADR 0005](adr/0005-signalling-hosting-cloudflare-vs-ionos.md) | hosting on Cloudflare; no promise that data stay in the EU |
| [ADR 0006](adr/0006-online-crypto-suite-and-threat-model.md) | cryptography, pairing, threat model, residual risks |
| [ADR 0007](adr/0007-online-consent-and-privacy-notice.md) | consent, privacy notice, controls, draft texts (proposed) |
| [ADR 0008](adr/0008-relay-mode-websocket-default.md) | the WebSocket relay as the default relay |
| [ADR 0009](adr/0009-push-notifications-for-challenges.md) | push notifications for challenges (proposed) |
| [crypto spec](plans/2026-12-06-online-crypto.spec.md) | P1: `web/src/online/crypto/` |
| [signalling spec](plans/2026-12-06-signal-worker.spec.md) | P3: the service, its limits and the checks for P7 |
| [review plan of 2026-12-07](plans/2026-12-07-online-mode-next-waves.review.md) | the plan of the later waves and its security goals |
| [contacts spec](plans/2026-12-08-online-contacts.spec.md) | P2: contacts, invites, join page, storage |
| [transport spec](plans/2026-12-08-online-transport.spec.md) | P4: connection, sessions, relay, reconnect |
| [online game spec](plans/2026-12-10-online-game.spec.md) | P5: the game of two, its messages, storage and draft texts |
| [P6 spec](plans/2026-12-15-online-ui.spec.md) | P6: every screen state mapped to a component, the sync indicator, saved games without the network, acceptance criteria and slices |
| [help and three players spec](plans/2026-12-14-online-help-and-three-players.spec.md) | help disclosure, the AI seat, games of three people, retries and restart |
| [formal model](verification/online-mesh/README.md) | Dafny model and proofs of the game protocol for two and three players |
| About topic 8, "Network game" (`#/about/network`; texts in `web/src/about/i18n/{en,de}/network.json`) | the flow and the verified model for readers of the app, with the mesh simulator; every number cites a line of this document, a spec or the model's README (`web/src/about/data/network-facts.json`) |
| [signalling security argument](online-signalling-security-argument.md), [abuse and client security argument](online-abuse-and-client-security-argument.md) | how far the service and the client keep their bounds |
| [`signal/README.md`](../signal/README.md) | the service: files, configuration, privacy invariants, data location |
| [`test/fault-injection/README.md`](../test/fault-injection/README.md) | the fault-injection suite |
| [`web/design/online/README.md`](../web/design/online/README.md) | the screen design of P6 |
| [privacy notice page](online-privacy-page.md) | the text of layer 3 of ADR 0007, German and English |
