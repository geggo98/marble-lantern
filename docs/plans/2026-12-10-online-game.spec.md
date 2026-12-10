# Spec: online game (`web/src/online/game/`, phase P5)

**TL;DR:** P5 lets two contacts play one game of two players over the encrypted session of the [P4 spec](2026-12-08-online-transport.spec.md). A new seat kind `remote` marks the opponent's seat. `GameController.play(move, 'remote')` checks every move that arrives, so no side trusts its peer. The challenger is the host: it chooses the variant and its own seat, and seat 0 moves first. The invitation travels through the signalling service as seven app signals, types `0x10` to `0x16`: challenge, accept, decline, cancel, start, retry and end. Each has a strict byte layout and a timeout. On the session, seven game messages carry hello, the full history in the compact 14-bit move encoding (sync), moves with their ply, acknowledgements, resignation, leaving and rejection. After a dropped connection the host starts a new session, and both sides exchange their histories. The longer history counts only when it extends the shorter one and each added move passes `play`; any other difference ends the game with `desync`. Each side sees one of six game phases, among them `waiting-for-opponent` with a "Reconnect" control and `over` with its reason. P5 has no game clock, no chat, no spectators and no third player. An online game lives only in the online database, never in the URL or the skill ledger. A page load never resumes it; only the player's click does (owner decision D8). P5 sends every app signal to a contact under one channel ID per instance, so a peer cannot grow the message layer's sequence table (abuse argument, lemma B-L11).

## Status

Status on 2026-12-10, at commit `454ceac` of the branch `feat/online-mode`: nothing of P5 is built. `web/src/game/setup.ts` knows the seat kinds `human`, `engine` and `neural-network`, the former `network` (read on 2026-12-10). It has no kind `remote`, and `controllerSeats` throws for a `neural-network` seat. The online instance of P4 offers every call that P5 uses: `state`, `subscribe`, `probe`, `need`, `sendAppSignal`, `onAppSignal`, `expectOffer` with `directOnce`, `connect`, `onIncomingSession` and `retryNow` (`web/src/online/transport/index.ts`, read on 2026-12-10).

| # | Precondition | Owner | State on 2026-12-10 |
|---|---|---|---|
| Pre-1 | `web/src/online/crypto/index.ts` exports `newGameId()` and `newChannelId()`. Each is a production wrapper that returns 16 bytes from `crypto.getRandomValues`, like `newSessionId()` in `session-values.ts` | P1 builder (a change inside `web/src/online/crypto/`) | open |
| Pre-2 | The P4 instance with the calls named above | P4 | done (commit `454ceac`) |
| Pre-3 | The screens of P6: the lobby, the challenge screen, the game status line | P6 | open; P5 builds and tests without them, through its API |

## Terms

- **ADR 0006, ADR 0007, P1 to P4 specs:** [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md) covers the crypto suite, the protocols and the threat model; [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md) covers consent, the privacy notice and the controls. The phase specs are the [P1 spec](2026-12-06-online-crypto.spec.md), the [P2 spec](2026-12-08-online-contacts.spec.md), the [P3 spec](2026-12-06-signal-worker.spec.md) and the [P4 spec](2026-12-08-online-transport.spec.md). "P4 criterion n" names criterion n of the P4 spec.
- **Terms taken over:** this spec uses these terms of ADR 0006, "Terms", and of the P4 spec, "Terms", without repeating them: I, R, contact, session, DataChannel, record, signalling blob, activation, leader tab, follower tab, need, path, relay mode, WebSocket relay, connect delay, fake, seen red, proposal.
- **Abbreviations:** architecture decision record (ADR); Internet Engineering Task Force (IETF); Request for Comments (RFC), a numbered IETF standard; Internet Protocol (IP); Coordinated Universal Time (UTC); Interactive Connectivity Establishment (ICE); Session Description Protocol (SDP); network address translation (NAT); Traversal Using Relays around NAT (TURN). IDs that start with W-, such as W-WAIT, W-ENDED and W-RELAY-BUSY, and the rows S7 to S18 name texts and rows of ADR 0007. AS-B2 names an assumption of the abuse argument.
- **Message names:** words in capitals, from CHALLENGE to END and from HELLO to REJECT, are the names of the app signals and game messages of this spec, not abbreviations.
- **Owner decisions D8, D10, D11:** as the P4 spec, "Terms", records them. D8: offline is the default, and only an extra click goes online, at every page load. D10: a connect delay is always present and a fixed element of the user interface, and it grows under load. D11: the service ends connections with too much traffic or a long idle time, and "Reconnect" is a fixed element of the user interface.
- **Abuse argument:** [`docs/online-abuse-and-client-security-argument.md`](../online-abuse-and-client-security-argument.md). Its lemma B-L11 reads: "Maps keyed by attacker-chosen values stay bounded".
- **P5 instance:** the object that `createOnlineGames` returns in one tab ([API for P6](#api-for-p6)).
- **Host, guest:** the host is the player whose app sends the challenge; the guest is the contact who receives it. The host's side is I in every session of the game; the guest's side is R.
- **Game:** one online game between two contacts, from the accepted challenge to its end, carried by one or more sessions. A game ID names it.
- **Game ID:** 16 random bytes from `newGameId()` (Pre-1), drawn by the host for each challenge. Stored and shown in base64url, 22 characters.
- **Channel ID:** 16 random bytes from `newChannelId()` (Pre-1). A P5 instance draws one per contact when it first sends an app signal to that contact. It keeps the value in memory until the instance shuts down.
- **App signal:** a signalling blob of a type from `0x10` to `0x1F` (ADR 0006, "Signalling blobs"), sent with `Online.sendAppSignal(contactId, type, channelId, payload)`. It travels through the signalling service and needs no open session.
- **Game message:** the body of one app message (`innerType 0x01`, ADR 0006, "Records, limits and close") on an open session, sent with `PeerSession.send`.
- **History:** the list of moves from the start position. A move is the integer `from | (to << 8)` of `makeMove` in `web/src/engines/engine.ts`, with `from` and `to` cells from 0 to 120. The ply of a move is its index in the history, from 0.
- **Packed moves:** 14 bits per move, the 7 bits of `from` and then the 7 bits of `to`, as one big-endian bit stream. Zero bits pad the stream to whole bytes. This is the payload layout of the game URL before base64url (`encodeMoves` in `web/src/app/game-url.ts`).
- **Local seat, remote seat:** the seat that this side's player plays, and the opponent's seat.
- **Loaded game:** the game that the P5 instance drives on the app's one `GameController`. A tab has at most one.
- **Phase:** the state of the loaded game that the view reports: `challenging`, `starting`, `syncing`, `playing`, `waiting-for-opponent` or `over` ([Phases](#phases)).
- **Suspended game:** a stored game with the status `running` that this tab has not loaded since its page load or since it became the leader tab. Only the player's click loads it ([Reload, other tabs and suspended games](#reload-other-tabs-and-suspended-games)).
- **Merge:** the comparison of the local history with the peer's history at the start of each session ([Merge of histories](#merge-of-histories)).

## Intent

P1 to P4 give two contacts an encrypted, authenticated channel, but nothing yet that plays. P5 turns that channel into a game that survives what phones do: lost networks, reloaded tabs, a second tab, a relay that hits its limit. The opponent is a contact, and ADR 0006 trusts a contact only to be who it paired as; inside the game it may be malicious. Every move from the peer therefore passes the same rules check as a local move, and no side adopts a state that it cannot check. Every wait has a bound and every end has a reason, so P6 can show it and a test can check it. The game also keeps the promises of ADR 0007 and D8: nothing goes online by itself, and "Delete all online data" deletes every online game.

## Goals

1. A seat kind `remote` that the setup functions and the game controller support for two players, one `human` and one `remote`.
2. The roles host and guest, and the host's choices: variant and seats.
3. An invitation over app signals with timeouts: challenge, accept, decline, cancel. A start message announces every session of a game.
4. Game messages with byte layouts: hello, sync, move, ack, resign, leave, reject.
5. Validation of every move of the peer through `GameController.play`, and a defined answer to every wrong message.
6. Resume after a dropped connection with a new session and a merge of the two histories.
7. Observable game phases and end reasons for P6, with draft texts in English and German.
8. Storage of online games in the online database, with bounds, and nothing outside it.
9. A bound for every wait, queue, table and rate.

## Non-goals

- Game clocks, time controls and a time limit per move. Neither side measures the other's thinking time; "waiting for the opponent's move" has no bound.
- Chat, emotes, draw offers, takebacks (undo) and a rematch message; a rematch is a new challenge.
- Spectators and any third party in a game.
- Three players, and an online game with a `remote` seat beside an `engine` seat. The online mode is two players for now (owner rule; ADR 0006, "When to revisit", item "Three-player mode").
- More than one loaded game at a time.
- Ratings, rankings and an online game history shared between devices.
- Fair play beyond the rules: P5 cannot detect a player who uses an engine (ADR 0006, "Non-goals").
- User interface and its final texts. That is P6; this spec gives the phases, the reasons and draft texts.
- Any change to the session, the handshake or the record layer of P4 and P1, and any keep-alive towards the signalling service.

## Constraints

| Rule | Source |
|---|---|
| No network request from P5 except through the P4 instance; no `WebSocket`, `RTCPeerConnection`, `fetch`, `XMLHttpRequest`, `EventSource` or `sendBeacon` under `web/src/online/game/` | P4 spec, "Module layout", last paragraph; ADR 0007, "What the app never does", items 1 and 13 |
| The code under `web/src/online/game/` loads only through a dynamic `import()` after the activation of the tab; no eager chunk contains it | P4 spec, "Consent gate"; owner decision D8 |
| P5 never calls `openOnline()` or `takeOver()`. It calls `retryNow()` only inside `reconnect()`, and P6 calls `reconnect()` and `resume()` only from a click handler | P4 spec, "Activation per page load and per tab", rule 1; owner decision D8 |
| Every random value comes from the crypto module: game IDs from `newGameId()`, channel IDs from `newChannelId()`, session IDs from `newSessionId()` | ADR 0006, "Randomness" (D14) |
| A side applies a move of the peer only through `GameController.play(move, 'remote')` | ADR 0006, "Threats and how the design answers them", row "Malicious contact" |
| A transport close without a close record never counts as resignation or as leaving | ADR 0006, "Records, limits and close", item "Close" |
| Two players only; no `remote` seat in a game of three | owner rule of the computed task of 2026-12-10; ADR 0006, "When to revisit" |
| Every text that a state needs exists in English and German, with typed keys in `web/src/i18n/en.json`, `web/src/i18n/de.json` and `web/src/i18n/keys.ts` | owner rule of the computed task of 2026-12-10 |
| No log of any kind: no `console` call, no telemetry | P4 spec, "Logging"; ADR 0007, "What the app never does", item 10 |
| No new runtime dependency; new dev dependencies only under `docs/supply-chain.md` | `docs/supply-chain.md` |
| Tests follow the skills `testing` and `red-green-refactor`: seen red for the right reason, expected values from a source and never from the code under test, no hook for tests in production code | the owner's standing rule; P4 spec, "Constraints" |

## Module layout

| File | Role | May reference |
|---|---|---|
| `web/src/game/setup.ts` | the seat kind `remote` and its setup functions ([The remote seat](#the-remote-seat)) | — |
| `web/src/game/game.ts` | `ControllerSeat` `remote`, `play(move, by)`, `isRemoteTurn()`, `end(result)` | — |
| `web/src/game/board-state.ts` | the outcome kinds `resigned` and `stopped` | — |
| `web/src/game/move-codec.ts` | `packMoves(moves): Uint8Array` and `unpackMoves(bytes, count): number[]`, moved out of `game-url.ts`, which then uses them | — |
| `web/src/app/game-url.ts` | refuses a link with a `remote` seat | — |
| `web/src/online/contacts/migrations.ts`, `store.ts`, `records.ts` | migration step 2 and the `GameStorePort` ([Storage](#storage)) | — |
| `web/src/online/game/codec.ts` | byte layouts and strict parsers of app signals and game messages | `move-codec.ts` |
| `web/src/online/game/invitation.ts` | the pure state machine of [Invitation](#invitation-over-app-signals) | — |
| `web/src/online/game/match.ts` | the pure state machine of [Game messages](#game-messages-on-the-session) and [Merge](#merge-of-histories) | — |
| `web/src/online/game/runner.ts` | executes both machines against the P4 instance, the store, the controller and the clock | types of `transport/`; the P4 instance passed in |
| `web/src/online/game/index.ts` | `createOnlineGames` ([API for P6](#api-for-p6)) | — |

Names inside `web/src/online/game/` may change; the roles, the API for P6 and the rules of the last column may not. No file under `web/src/online/game/` imports runtime code from `web/src/online/transport/`. It receives the P4 instance as a parameter, as P2's runner receives its `MailboxPort` (P4 spec, rule K1).

## The remote seat

```ts
// web/src/game/setup.ts
export type SeatKind = 'human' | 'engine' | 'neural-network' | 'remote';
export function humanVsRemote(humanSide: Side, variant: Variant): GameSetup; // throws RangeError unless variant.players === 2
export function remoteSeatOf(setup: GameSetup): Side | null;               // the seat of the one remote seat, else null

// web/src/game/game.ts
export type ControllerSeat = 'human' | 'engine' | 'remote';
play(move: number, by?: 'human' | 'remote'): Promise<void>; // by defaults to 'human'
isRemoteTurn(): boolean;
end(result: { kind: 'resigned'; side: Player } | { kind: 'stopped' }): void;

// web/src/game/board-state.ts, added to Outcome
| { kind: 'resigned'; side: Player } // the seat that resigned; the other seat wins
| { kind: 'stopped' }                // the game ended without a result: a player left, or the two apps disagreed
```

| Setup (`seats`, two players) | `isSupported` | `controllerSeats` |
|---|---|---|
| `human`, `remote` or `remote`, `human` | `true` | `['human', 'remote']` or `['remote', 'human']` |
| `remote`, `remote` | `false` | throws `RangeError` |
| `engine`, `remote` or `remote`, `engine` | `false` | throws `RangeError` |
| any seat `neural-network` | `false` (unchanged) | throws (unchanged) |
| three players with any `remote` seat | `false` | throws `RangeError` |

- `play(move, 'human')` accepts a move only while the seat on turn is `human`, and `play(move, 'remote')` only while it is `remote`. Otherwise it rejects with an `Error` and changes nothing. A move that is not in `legal` rejects with `IllegalMoveError`, as today.
- `isEngineTurn()` is `false` on a `remote` seat, so the controller never calls `engine.choose` for it.
- With a `remote` seat, `undo()`, `swapSides()`, `continuePlay()` and `runEngineVsEngine()` reject and change nothing, and `canSwap` is `false`.
- `end(result)` cancels a running search, sets `outcome` to `result` and `legal` to the empty list, and notifies the listeners. After it, `play` rejects. `end` throws an `Error` when the game already has an outcome.
- `newGame` and `loadGame` accept seats with one `remote` seat in a game of two players.
- `formatGameFragment` throws `GameUrlError` with the reason `field` for seats with a `remote` seat. `parseGameFragment` never yields one, because the seat letters stay `h` and `e`.

Origin: ADR 0006, "Terms", phase P5: "the remote seat (a player seat in `GameController` … whose moves arrive over the network)". ADR 0006, threat row "Malicious contact": "moves validated by `GameController.play()`". The owner rule of the computed task of 2026-12-10: two players, the kind `remote`, the rename to `neural-network`. The signatures and the table are this spec.
Rationale: one method checks local and remote moves, so the rules that the board enforces are the rules that the peer meets. The argument `by` keeps the board from playing the opponent's move and the network from playing the local player's.
Limits: `legal` comes from the engine (`refreshLegal` in `web/src/game/game.ts`, read on 2026-12-10), so the check is only as good as the engine's rules. Two builds with different rules disagree, and the game ends with `desync` ([Failure modes](#failure-modes)).

## Host, guest and what the host decides

The host decides, and the challenge carries:

- **Variant:** the jump rule (`adjacent` or `long`), the house size (4 or 5 rows) and the foreign-corner rule (`closed`, `pass-through` or `open`) of `web/src/game/variant.ts`. The player count is 2. The ranking rule is `first`, because full ranking plays like `first` with two players.
- **Seats:** the seat that the host plays, 0 or 1. Seat 0 moves first, so this choice decides who begins. P6 may offer "random"; the host's app then draws the seat before it sends the challenge, and the challenge carries the result.
- **No engine level:** an online game has no engine seat.

The guest accepts or declines the whole offer; it cannot change a choice. The host's side is I in every session of the game; the guest's side never calls `connect` for it.

Origin: the computed task of 2026-12-10 ("who is host and what the host decides (variant, seats, who moves first)"). ADR 0006, "Roles and glare": "The initiator is the side that starts a game, by a challenge (P5) or by a reconnect". That the host is I in every session is this spec.
Rationale: when one side starts every session, the two sides cannot meet in glare. The guest's side can then bind each session to a session ID that the host announced ([Sessions and reconnect](#sessions-and-reconnect)).
Limits: a guest who wants another variant declines and challenges with its own offer.

## Invitation over app signals

### Flow

```mermaid
sequenceDiagram
  participant H as P5 host
  participant HT as P4 host
  participant GT as P4 guest
  participant G as P5 guest
  H->>HT: probe(contact)
  HT-->>H: online
  H->>HT: sendAppSignal 0x10 CHALLENGE
  HT->>GT: relay through the service
  GT->>G: onAppSignal(CHALLENGE)
  Note over G: the guest's player answers within 120 s
  G->>GT: sendAppSignal 0x11 ACCEPT
  GT->>HT: relay through the service
  HT->>H: onAppSignal(ACCEPT)
  H->>HT: sendAppSignal 0x14 START (sessionId S)
  HT->>GT: relay through the service
  GT->>G: onAppSignal(START)
  G->>GT: expectOffer(contact, S, now, directOnce)
  H->>HT: connect(contact, S, directOnce)
  HT->>GT: 0x01, handshake (P4)
  GT->>G: onIncomingSession(S)
  Note over H,G: session open: game messages of the next section
```

### App signals

Every payload is the base64url text (RFC 4648, section 5, without padding) of the bytes in the table. Integers are unsigned and big-endian (ADR 0006, "Conventions"). The type byte is the type field of the signalling blob, not part of the payload. The first payload byte is the version of the game protocol, `0x01`.

| Type | Name | Sender | Payload bytes | Size |
|---|---|---|---|---|
| `0x10` | CHALLENGE | host | version; game ID (16); jump (`0x00` adjacent, `0x01` long); rows (`0x04` or `0x05`); camps (`0x00` closed, `0x01` pass-through, `0x02` open); host seat (`0x00` or `0x01`) | 21 |
| `0x11` | ACCEPT | guest | version; game ID | 17 |
| `0x12` | DECLINE | guest | version; game ID; reason (`0x00` the player declined, `0x01` busy, `0x02` unsupported) | 18 |
| `0x13` | CANCEL | either | version; game ID; reason (`0x00` withdrawn, `0x01` no answer in time, `0x02` the game could not start) | 18 |
| `0x14` | START | host | version; game ID; session ID (16) of the next session | 33 |
| `0x15` | RETRY | guest | version; game ID | 17 |
| `0x16` | END | either | version; game ID; kind (`0x00` resigned, `0x01` left, `0x02` desync, `0x03` finished); n, the number of moves (`u16`); the n packed moves | 20 + ⌈14n/8⌉ |

Example, computed on 2026-12-10 with Python's `base64.urlsafe_b64encode`, outside the code under test: take the game ID `00 01 … 0F`, adjacent jumps, 4 rows, closed corners and host seat 1. The CHALLENGE then has the bytes `01 00 01 02 … 0F 00 04 00 01` and the payload `AQABAgMEBQYHCAkKCwwNDg8ABAAB`. The ACCEPT of the same game is `AQABAgMEBQYHCAkKCwwNDg8`.

A receiver drops an app signal, with no reply and no state change, in each of these cases:

- The payload is not canonical base64url: `base64urlDecode` of `game-url.ts` returns `null`.
- The payload has more than 1,024 characters, or decodes to a length other than the table's.
- The version is not `0x01`. One exception: a CHALLENGE of another version with at least 17 bytes gets one DECLINE `unsupported`, with the game ID of its bytes 1 to 16.
- An enumerated byte has a value that the table does not list, or the type is `0x17` to `0x1F`.
- The n of an END is above `moveLimit` of the game's variant.

P5 never reads the `sessionId` field of a received app signal. It finds the game by the game ID in the payload and by the contact that P4 names.

### Rules of the invitation

1. **Probe first.** Before a CHALLENGE, the host calls `probe(contactId)`. If the result is `offline`, then `challenge()` returns `offline` and sends nothing. ADR 0006, "Presence confirmation", step 4: "A client sends a new probe before each challenge".
2. **One loaded game.** A side is busy while it has a loaded game in a phase other than `over`. A busy side refuses `challenge()` with `busy`. If a CHALLENGE arrives while the side is busy, then it answers DECLINE `busy`, at most once per contact in 10,000 ms, and drops the others. An outgoing challenge does not make a side busy.
3. **Incoming challenges.** A side keeps at most one incoming challenge per contact. A newer CHALLENGE of the same contact replaces the older one, at most once in 10,000 ms. The side drops a CHALLENGE that comes sooner, and one whose game ID belongs to a stored game.
4. **The variant must be playable.** Before it sends a CHALLENGE or an ACCEPT, a side calls `ensureVariant` for the variant; the app shell passes this function in, and it readies an engine that plays the variant ([API for P6](#api-for-p6)). If the host's call returns `false`, then `challenge()` returns `unsupported`. If the guest's call returns `false`, then the guest answers DECLINE `unsupported` and shows no prompt.
5. **Answer window.** An ACCEPT or DECLINE counts only when it arrives less than 120,000 ms after the CHALLENGE left. If none has arrived at 120,000 ms, then the host sends CANCEL `no answer in time`, and its game ends as `over`, `not-started`, detail `no-answer`. The guest removes an incoming challenge 120,000 ms after it arrived, or when a CANCEL for it arrives.
6. **Suspended games end first.** Before a side sends a CHALLENGE or an ACCEPT, it ends a suspended game as `left` ([Ending a game](#ending-a-game)). P6 asks the player before.
7. **Answer.** When the guest's player accepts, the guest sends ACCEPT and enters `starting`. If it has an outgoing challenge of its own, it first sends CANCEL `withdrawn` for that one. When the guest's player declines, the guest sends DECLINE `the player declined` and removes the challenge. When a DECLINE arrives within the answer window, the host's game ends as `not-started` with the detail of its reason: `declined`, `busy` or `unsupported`.
8. **Late answers and cancels.** If an ACCEPT arrives for a challenge that is no longer pending, then the host answers CANCEL `no answer in time`. The host ignores a DECLINE for a challenge that is no longer pending. If a CANCEL arrives for a game in `starting`, then that game ends as `not-started`, detail `opponent-cancelled`.
9. **Glare.** A CHALLENGE can arrive from the contact to which this side has an outgoing challenge pending. Then the side whose fingerprint is smaller, compared byte by byte, keeps its own challenge and drops the peer's. The other side sends CANCEL `withdrawn` for its own challenge and treats the peer's as incoming (ADR 0006, "Roles and glare").
10. **Start window.** A game is started when this side has accepted the peer's first HELLO ([Session protocol](#session-protocol)). If that has not happened 300,000 ms after the ACCEPT left (guest) or arrived (host), then the side sends CANCEL `the game could not start`, and its game ends as `not-started`, detail `start-failed`.
11. **Need.** A side holds `Online.need('game')` from the CHALLENGE or ACCEPT that it sends, or from `resume()`, until its game is `over` or suspended.
12. **One channel ID.** Every app signal that a P5 instance sends to a contact carries that instance's channel ID for the contact in the blob's `sessionId` field. That field never holds a game ID, a session ID or any other value that a peer chose ([Obligation of the security argument](#obligation-of-the-security-argument)). A side sends app signals to one contact one at a time: it awaits each `sendAppSignal` before the next, so P4's sequence numbers arrive in order.

Origin: ADR 0006, "Signalling blobs", type table, row `0x10` to `0x1F`: "app messages before the DataChannel, among them the challenge and its acceptance … defined by P5". ADR 0006, "Roles and glare" and "Presence confirmation". ADR 0007, "W-RELAY and W-RELAY-BUSY": the app "tells the other player through an app message that the game did not start". The computed task of 2026-12-10: challenge, accept, decline, cancel, timeouts. The layouts, rules 2 to 12 and the numbers marked *(proposal)* in [Bounds and timeouts](#bounds-and-timeouts) are this spec.
Rationale: an app signal can be lost, for example on `no_peer` or a dropped connection. It can also be replayed after a reload within the 300 s skew window (P4 spec, "Signalling acceptance", Limits). So the game ID identifies each message, and a timer ends each wait. Fixed lengths and enumerated bytes leave a parser no case to guess.
Limits: after a reload of the guest, a replayed CHALLENGE younger than 300 s can show a prompt again; if the player accepts it, rule 8 ends it. The 120 s and the 300 s are measured on each side's own clock.

## Game messages on the session

### Layouts

Every game message starts with the version `0x01` and a type byte. Integers are unsigned and big-endian.

| Type | Name | Bytes after version and type | Size |
|---|---|---|---|
| `0x01` | HELLO | game ID (16); role of the sender (`0x00` host, `0x01` guest); host seat; jump; rows; camps (the encodings of CHALLENGE) | 23 |
| `0x02` | SYNC | n (`u16`), the length of the sender's history; the n packed moves | 4 + ⌈14n/8⌉ |
| `0x03` | MOVE | ply (`u16`); move (`u16`), the integer `from \| (to << 8)` | 6 |
| `0x04` | ACK | n (`u16`), the length of the sender's history after it applied what it acknowledges | 4 |
| `0x05` | RESIGN | ply (`u16`), the length of the sender's history | 4 |
| `0x06` | LEAVE | ply (`u16`), the length of the sender's history | 4 |
| `0x07` | REJECT | ply (`u16`); code (`0x01` wrong ply, `0x02` not your turn, `0x03` illegal move, `0x04` conflict, `0x05` mismatch, `0x06` protocol) | 5 |

Examples, derived by hand:

- The MOVE at ply 5 of the move from cell 1 to cell 2 (`makeMove(1, 2)` = 513 = `0x0201`) is `01 03 00 05 02 01`.
- The SYNC of the history [1 to 2, 120 to 0] packs the bits `0000001 0000010 1111000 0000000` and four zero bits of padding: `01 02 00 02 02 0B C0 00`.
- The ACK of a history of 2 moves is `01 04 00 02`.

A body is malformed in each of these cases, and a malformed body is a protocol violation: the receiver answers REJECT `protocol` and ends the game with `desync` ([Ending a game](#ending-a-game)).

- The body is empty, longer than 1,024 bytes, or of another length than the table gives.
- The version is not `0x01`, or the type is not in the table.
- An enumerated byte is outside its values, a cell is above 120, a move has an upper bit set, or n is above `moveLimit` of the variant.

The largest game message is a SYNC of 250 moves, 442 bytes. 250 is `moveLimit` of two players on 5 rows (`web/src/game/variant.ts`). `PeerSession.send` allows 16,365 bytes (P4 spec, "Public API").

### Session protocol

Each side runs this exchange on every session of the game, the first one included:

1. When the session state becomes `open`, the side sends HELLO, then SYNC with its whole history.
2. When the peer's HELLO arrives, the side checks it against its game: the same game ID, a role opposite to its own, the same host seat and the same variant. If any field differs, then it answers REJECT `mismatch` and ends the game with `desync`. If the game is not stored yet, a HELLO that passes starts it: the side stores the game ([Storage](#storage)) and calls `controller.newGame({ seats, variant })`.
3. When the peer's SYNC arrives, the side merges ([Merge of histories](#merge-of-histories)) and sends ACK with the length of its history after the merge.
4. When the peer's ACK arrives, its n must equal the length of the side's history after the merge. If it differs, then the side answers REJECT `protocol` and ends the game with `desync`. With a matching ACK the game is `playing`.
5. If steps 1 to 4 have not finished 15,000 ms after the session became `open`, then the side closes the session with `close('normal')`. The game goes to `waiting-for-opponent` with the cause `lost`. If the peer's first HELLO has not passed yet, the game stays `starting` instead.

| Phase of the session on this side | Messages that the peer may send | Any other message |
|---|---|---|
| before the peer's HELLO | HELLO | REJECT `protocol`, `desync` |
| after HELLO, before the peer's SYNC | SYNC, REJECT, LEAVE | REJECT `protocol`, `desync` |
| after SYNC, before the peer's ACK | ACK, REJECT, LEAVE, RESIGN | REJECT `protocol`, `desync` |
| `playing` | MOVE, checked by the table of [Moves](#moves-validation-and-answers); ACK while a local move waits for it; RESIGN; LEAVE; REJECT | REJECT `protocol`, `desync` |
| game `over` | none: the side ignores every message and closes the session within 5,000 ms | — |

A side processes received game messages one at a time, in arrival order. It handles the next message only when the handling of the previous one has settled, the `play` call and its store write included. If more than 8 received messages wait for handling, then the side ends the game with `desync`, detail `protocol`, and closes the session.

Within one session the record layer delivers every message once and in send order. A replayed, dropped or reordered record fails the session (ADR 0006, "Records, limits and close", item `seq`). So a duplicate or a message out of order on the game level comes only from a faulty or malicious peer, and the table treats it as a protocol violation. Across sessions nothing is sent again: the SYNC of the next session replaces every lost message.

Origin: ADR 0006, "Records, limits and close", item "Reconnect": "The game state comes back through the `sync` message of P5". ADR 0006, item `seq` and section "Errors". The computed task of 2026-12-10: hello, move with ply, resign, leave, sync, ack; ordering, duplicates, out-of-order, wrong ply. The layouts, the phases, the 15,000 ms, the 8 messages and the 1,024 bytes are this spec.
Rationale: a phase table makes every message either expected or a violation, so a peer cannot drive a side into a state that the table does not name. `play` leaves an empty `legal` list while it waits for the engine (`refreshLegal`, `web/src/game/game.ts`); handling one message at a time keeps a remote move from meeting that empty list. The bound of 8 ends a flood instead of queueing it.
Limits: P4's own receive chain still holds every record that arrives before P5 sees it (abuse argument, lemma B-L3); the bound of 8 limits only P5's queue.

### Moves: validation and answers

When the local player moves, P6 calls `playLocal(move)`. The side calls `controller.play(move)` and stores the new history ([Storage](#storage)). Only then does it send MOVE with the ply of the move, and it marks the move as waiting for its ACK.

When a MOVE arrives in the phase `playing`, the receiver decides by the first row that matches. L is the length of its history.

| Case | Answer | The receiver's game |
|---|---|---|
| a local move waits for its ACK | REJECT `protocol` | `desync` |
| ply ≠ L | REJECT `wrong ply` | `desync` |
| the seat on turn is not the remote seat | REJECT `not your turn` | `desync` |
| `play(move, 'remote')` rejects with `IllegalMoveError` | REJECT `illegal move` | `desync` |
| `play(move, 'remote')` rejects for another reason, for example an engine error, or the store write fails | LEAVE | `over`, `local-error` |
| `play(move, 'remote')` resolves and the store write succeeds | ACK with L + 1 | the move is on the board |

When an ACK with n = L arrives for the local move that waits, the move is confirmed. An ACK with another n, or an ACK while no local move waits, is a protocol violation. If no ACK has arrived 10,000 ms after the MOVE left, then the view shows `unconfirmed: true` until the ACK arrives or the session ends. The side sends nothing again.

If a REJECT arrives, then the receiver ends its game with `desync`, detail `peer-reported`. It neither takes back its own move nor adopts any claim of the peer.

Origin: ADR 0006, "Threats and how the design answers them", row "Malicious contact": "Strict parsers with exact lengths, fail-closed handling, moves validated by `GameController.play()`". The computed task of 2026-12-10: "the receiver validates every move through `GameController.play` and answers a defined error; the sender never trusts the peer". The table and the 10,000 ms are this spec.
Rationale: an honest peer sends only moves that its own controller accepted, so any rejection shows a faulty peer or two builds that disagree. Neither case can go on with a board that both sides trust, so the game ends with a defined reason instead of waiting. Storing before sending keeps every sent local move in the stored history, which the merge after a reload relies on.
Limits: a local engine failure ends the game as `local-error`, although the peer did nothing wrong; P5 does not retry the engine.

### Merge of histories

At the start of every session, each side compares its history L with the peer's history P from SYNC. It decides by the first row that matches:

| Relation | Action | Result |
|---|---|---|
| n of P exceeds `moveLimit` of the variant | REJECT `protocol` | `desync` |
| P equals L | none | L |
| L is a proper prefix of P, and each move of P after L passes `play(move, 'remote')`, applied in order | the moves are on the board | P |
| L is a proper prefix of P, and one move of that extension fails `play`; a move of the local seat fails, because the remote seat is not on turn | REJECT `conflict` | `desync` |
| P is a proper prefix of L | none; the peer applies the extension | L |
| neither is a prefix of the other | REJECT `conflict` | `desync` |

The longer history wins only when it extends the shorter one and each added move passes `play` on the side that lacks it. An honest extension holds at most one move. A side stores each local move before it sends it, and the seats alternate. So the only move that one side can lack is the other side's last move, or a move that the other side made while it waited ([Sessions and reconnect](#sessions-and-reconnect), item "Moves while waiting"). The merge does not rely on that count; `play` decides every move.

Origin: the computed task of 2026-12-10: "both sides compare histories; the longer valid history wins only if it extends the shorter one; a conflict ends the game with a defined state". ADR 0006, "Records, limits and close", item "Reconnect". The decision table is this spec.
Rationale: a peer that sends a longer history cannot rewrite or remove a move that this side made. It cannot put a move on this side's seat either, because `play(move, 'remote')` refuses a move while the local seat is on turn.
Limits: if both sides lost moves at once, which needs a fault in both stores, the merge ends the game instead of repairing it.

### Ending a game

| Event on this side | This side sends | This side's game | The peer's game |
|---|---|---|---|
| the controller reports a board outcome (win, draw, no moves, move limit) | the final MOVE (a local final move) or its ACK (a remote final move); then END `finished` | `over`, `board` | `over`, `board` after the final MOVE or the END |
| the local player resigns (`resign()`) | RESIGN if a session is open; END `resigned` | `over`, `resigned`; `end({ kind: 'resigned', side: local seat })` | `over`, `opponent-resigned` |
| the local player leaves: `leave()`, "Go offline", "End game", a new game | LEAVE and `close('player-left')` if a session is open; END `left` | `over`, `left`; `end({ kind: 'stopped' })` | `over`, `opponent-left` |
| this side's engine or store fails | LEAVE if a session is open; END `left` | `over`, `local-error`; `end({ kind: 'stopped' })` | `over`, `opponent-left` |
| this side detects a violation or a conflict | REJECT with its code if a session is open; END `desync` | `over`, `desync` with the detail; `end({ kind: 'stopped' })` | `over`, `desync`, detail `peer-reported` |

- **Receiving RESIGN and LEAVE.** A RESIGN or LEAVE is accepted when its ply is L or L − 1; L − 1 occurs when a local move is in flight. Another ply is a protocol violation, which ends the game with `desync`. A close record with the reason `player-left` counts as LEAVE. A session that ends with `lost`, `failed` or `glare`, or with a close record of another reason, never ends the game ([Sessions and reconnect](#sessions-and-reconnect)).
- **Sending END.** A side whose stored game becomes `over` sends one END app signal. It does so also after RESIGN, LEAVE or REJECT on the session, because a game message can be lost when the path breaks. The END carries the sender's whole history. A game that ends as `not-started` sends CANCEL instead, as [Rules of the invitation](#rules-of-the-invitation) say.
- **Receiving END.** If the receiver's loaded game is `starting`, then it ends as `not-started`, detail `opponent-cancelled`. If the loaded game is in a later phase and not `over`, the receiver first merges END's history ([Merge of histories](#merge-of-histories)) and then applies the kind. For `finished`, its controller must report a board outcome after the merge; if it does not, then the receiver ends its game with `desync`, detail `rules`. A receiver ignores END for a game that is `over`, suspended or unknown.
- **END as a reply.** A side whose stored game is `over` answers each START or RETRY of that game with one END, at most one per contact in 10,000 ms. The kind follows the stored reason: `resigned` gives resigned, `left` and `local-error` give left, `desync` gives desync, `board` gives finished. A record with `opponent-resigned` or `opponent-left` gets no reply, because the peer itself ended that game.
- **Closing.** After its game is `over`, a side closes the session within 5,000 ms, with `close('player-left')` after LEAVE and `close('normal')` otherwise, and releases its `game` need.
- **`leave()`** resolves when the LEAVE and the END have been handed to P4, or after 1,000 ms, whichever comes first. P6 can then call `leaveOnline()`.
- **Races.** A side whose game is already `over` ignores a later RESIGN, LEAVE or END. If both players resign at the same moment, each side records its own resignation.

Origin: ADR 0006, "Records, limits and close", item "Close": "A transport close without a close record means 'connection lost', never 'player left'; the game layer MUST NOT treat it as resignation". ADR 0007, "W-RELAY and W-RELAY-BUSY": an app message tells the other player that the game did not start. The computed task of 2026-12-10: resign, leave, and a game that ends when its player leaves the online mode. END, the table, the 1,000 ms and the 5,000 ms are this spec.
Rationale: END reaches the peer through the service also when the session broke just before the last game message. The reply to START and RETRY delivers it again later, so both sides reach `over` without a session.
Limits: END needs a signalling connection to the peer; if none exists, the peer learns the end only at its next START or RETRY. Two simultaneous resignations give two different results.

## Sessions and reconnect

- **Who starts a session.** Only the host calls `connect`. For each session it draws a new session ID with `newSessionId()` and sends START with it. When `sendAppSignal` returns `sent`, the host calls `connect(contactId, sessionId, { directOnce })`; any other result ends this attempt.
- **The guest's side of a START.** The guest honours a START for its loaded game in any phase other than `over`, at most one in 2,000 ms. It calls `expectOffer(contactId, sessionId, now, { directOnce })`, and binds the session that `onIncomingSession` then delivers with that session ID to its game. If the guest's previous session is still open, it first ends that session with `close('normal')`. P5 passes the arrival time of START as `acceptedAt`: the player's acceptance of the game covers every session that the host announces for it. P5 never calls `allowReconnect(…, true)`.
- **New keys.** Every session has a session ID that no earlier session of the game used, and P4 runs a new handshake for it. No key, nonce or counter of an earlier session is reused (ADR 0006, "Records, limits and close", item "Reconnect").
- **Attempts.** In an attempt, the host calls `probe(contactId)`; when the result is `online`, it sends START and calls `connect`. The host makes the first attempt when the ACCEPT arrives. While the game is `starting`, or `waiting-for-opponent` with `auto: true`, it starts automatic attempts at most once in 15,000 ms. In `waiting-for-opponent`, an automatic attempt starts only before 600,000 ms of that phase have passed; from 600,000 ms on, the view shows `auto: false`.
- **Attempts on demand.** A RETRY of the guest starts an attempt at once, in any phase of the loaded game other than `over`; the host honours at most one RETRY in 10,000 ms. If the host's session is still open, the host first ends it with `close('normal')`. The host player's "Reconnect" starts an attempt at once. Attempts on demand come at most one in 2,000 ms.
- **The guest's "Reconnect".** It sends RETRY. The guest sends at most one RETRY in 10,000 ms.
- **"Reconnect" and the signalling connection.** On either side, "Reconnect" also calls `Online.retryNow()` while the signalling connection is `waiting`, `unreachable` or `ended`.
- **Moves while waiting.** While the game is `waiting-for-opponent` and the local seat is on turn, the local player may move. `playLocal` calls `controller.play(move)`, stores the new history and sends nothing; the SYNC of the next session carries the move.
- **"Play directly this time".** The player can answer W-RELAY-BUSY with "Play directly this time" (ADR 0007, row S10). Then the side passes `directOnce: true` for every later session of this game: the host with `connect`, the guest with `expectOffer`. A guest also sends RETRY. The choice lives in memory only.
- **"Try later".** During `starting`, "Try later" sends CANCEL `the game could not start`, and the game ends as `not-started`, detail `cancelled`. During `waiting-for-opponent`, it sets `auto: false`.

How a session ends decides what follows; the first matching row applies. While the game is `starting`, it stays `starting` instead of entering `waiting-for-opponent`, and the host's attempts go on until the start window ends.

| End of the session (P4 `SessionState`) | Game phase | Automatic attempts |
|---|---|---|
| a LEAVE, or `closed` with the reason `player-left` | `over`, `opponent-left` | — |
| `closed` with `record-limit` or `lifetime` | `waiting-for-opponent`, cause `lost` | yes; the host makes the first attempt at once |
| `failed` with `relay-limit` or `traffic` | `waiting-for-opponent`, cause `relay-limit` or `traffic` | no; "Reconnect" only (owner decision D11) |
| `failed` with `relay-unavailable` on this side | `waiting-for-opponent`, cause `lost`, with `relayBusy` set to the line A to E of W-RELAY-BUSY | no, until the player answers W-RELAY-BUSY |
| `failed` with `hidden` | `waiting-for-opponent`, cause `hidden` | no; the player must turn off "Hide my presence from this contact" |
| `closed` with `lost`, `normal` or `glare`; `failed` with any other cause | `waiting-for-opponent`, cause `lost` | yes |

While the signalling connection is not `online`, the view carries its state. P6 then shows the waiting step with its remaining time (W-WAIT, D10) and "Reconnect" (W-ENDED, D11) in the game screen too. A game on the direct path goes on while the signalling connection is down. A game on the path `ws` loses its session with `lost` (P4 spec, "WebSocket relay", item "End").

Origin:

- ADR 0006, "Signalling blobs", type table, row `0x01`: an offer only after an accepted challenge, or for a running game that lost its connection. ADR 0006, "Records, limits and close", item "Reconnect".
- The P4 spec, "Path", item "Relay unavailable" (`directOnce`), and "Close codes and reconnect".
- Owner decision D8: "within one running session a dropped connection may reconnect by itself (bounded backoff)". Owner decision D11: "Reconnect" is a manual button.
- ADR 0007, "W-RELAY and W-RELAY-BUSY": "Play directly this time" starts "this one game as if 'Hide my IP address' were off".
- This spec: that the host starts every session, START, RETRY, the cause table and the numbers.

Rationale: START lets the guest accept exactly the sessions of its own game, with the `directOnce` of that game, instead of any offer of the contact. A probe before each attempt keeps attempts from spending offers on an absent peer. With 15,000 ms between attempts, a relayed resume stays within `RL_TURN`, 5 requests per 60 s per IP pseudonym (P3 spec, "Rate limits"). Automatic attempts stop after 10 minutes and never follow a traffic or relay-limit end. So an absent peer does not cost traffic for hours, and "Reconnect" stays the way back (D11).
Limits: each accepted offer counts toward the 50 offers per contact and UTC day (ADR 0006). A very unstable game can reach that bound, and further sessions then fail until 00:00 UTC. The service ends a signalling connection after 30 minutes without a billed frame (close 4004). After that close, P4 reconnects by itself only for an ICE restart, so a later START needs the player's "Reconnect" (P4 spec, "Close codes and reconnect"). The guest relies on the host for every automatic attempt; while the host's tab is gone, the guest waits.

### Reload, other tabs and suspended games

- A page load, a reload and a tab that a phone discarded and reloaded start offline (D8). The loaded game is gone with the page; its stored record keeps the status `running`.
- When a P5 instance starts in a leader tab, it lists the stored game with the status `running` as a suspended game. It loads none, connects nothing for it and sends nothing for it.
- A P5 instance exists only in an activated tab, so the player sees a suspended game only after "Go online". When the player clicks "Resume", P6 calls `resume(gameId)` from that click handler. The side calls `ensureVariant`, loads the stored history with `controller.loadGame(history, { seats, variant })`, which checks it with the engine, and enters `waiting-for-opponent` with `auto: true`. The host then makes an attempt; the guest sends RETRY.
- A START, RETRY or END for a suspended game is ignored.
- Only the leader tab runs online games (P4 spec, "One connection per installation"). In a follower tab the P5 instance is inert. Its view says `active: false`, it sends nothing, and every method except `view`, `subscribe`, `listGames` and `shutdown` does nothing or rejects. When a tab stops being the leader, for example after `takeOver()` in another tab, its loaded game stops at once, and the new leader tab shows it as suspended.
- "Go offline", turning the online mode off and "Delete all online data" end a loaded game as `left`. P6 calls `leave()` first and `shutdown()` of the P5 instance next. Then it calls `leaveOnline()`; for turning the online mode off also `optOut()`, and for "Delete all online data" `deleteAllOnlineData()`.
- If the consent ends in another tab, the store refuses the final write (P2 spec, "Before consent"). The record stays `running` and appears as suspended after the next consent and "Go online".

Origin: owner decision D8, and the owner rule of the computed task of 2026-12-10: "leaving online mid-game: the game continues as a finished online game, no auto-reconnect after a reload". The P4 spec, "Failure modes", rows "The leader tab closes during a game" and "The page reloads", and its manual tests M4, M5 and M7, in which a new session of P5 resumes the game. The suspended state and the order of calls are this spec.
Rationale: a reload is often not the player's choice, because phones discard background tabs. Keeping the record lets the player resume with one click, while nothing connects without that click. An explicit leave is the player's choice, so it ends the game for good, and the peer learns it.
Limits: while the player has not resumed, the peer waits, and its automatic attempts end after 10 minutes. Whether a manual resume after a reload is wanted at all is open question 1.

## What each side sees

### Phases

```mermaid
stateDiagram-v2
  state "waiting-for-opponent" as waiting
  [*] --> challenging: the host sends CHALLENGE
  [*] --> starting: the guest's player accepts
  [*] --> suspended: a stored running game after a page load or a leader change
  challenging --> starting: ACCEPT arrives
  challenging --> over: DECLINE, 120 s without an answer, cancelChallenge()
  starting --> syncing: a session opens
  syncing --> starting: the first session ends before the peer's HELLO passed
  starting --> over: CANCEL, END, 300 s without a passed HELLO, leave()
  syncing --> playing: the peer's ACK matches
  syncing --> waiting: the session ends, or 15 s pass
  playing --> waiting: the session ends without LEAVE
  waiting --> syncing: a new session opens
  suspended --> waiting: resume(), on a click
  syncing --> over: REJECT, a violation, RESIGN, LEAVE, END
  playing --> over: a board outcome, resign(), leave(), RESIGN, LEAVE, REJECT, END
  waiting --> over: resign(), leave(), END
  suspended --> over: leave(gameId)
  over --> [*]
```

`suspended` is a state of the stored record, not a phase of `GameView`: a suspended game is not loaded, and the list `suspended` of the view names it.

### View type

```ts
// web/src/online/game/index.ts
export interface OnlineGamesView {
  active: boolean;                        // false in a follower tab and after shutdown()
  connection: ConnectionState;            // mirrored from OnlineState (P4 spec, "States and causes for P6")
  incoming: { contactId: string; gameId: string; variant: OnlineVariant; hostSeat: Side; arrivedAt: number }[]; // at most one per contact
  game: GameView | null;                  // the loaded game
  suspended: { contactId: string; gameId: string; updatedAt: number }[];
}
interface GameBase { contactId: string; gameId: string; role: 'host' | 'guest'; variant: OnlineVariant; localSeat: Side }
export type GameView = GameBase & (
  | { phase: 'challenging'; answerBy: number }
  | { phase: 'starting'; session: SessionState | null; relayBusy: RelayLine | null }
  | { phase: 'syncing' }
  | { phase: 'playing'; turn: 'local' | 'remote'; path: 'direct' | 'relay' | 'ws'; interrupted: boolean; unconfirmed: boolean }
  | { phase: 'waiting-for-opponent'; cause: 'lost' | 'relay-limit' | 'traffic' | 'hidden'; since: number; auto: boolean; relayBusy: RelayLine | null }
  | { phase: 'over'; reason: OverReason; detail: OverDetail | null });
export type RelayLine = 'A' | 'B' | 'C' | 'D' | 'E';
export type OverReason = 'board' | 'resigned' | 'opponent-resigned' | 'left' | 'opponent-left' | 'desync' | 'local-error' | 'not-started';
export type OverDetail =
  | 'conflict' | 'illegal-move' | 'wrong-ply' | 'not-your-turn' | 'mismatch' | 'protocol' | 'rules' | 'peer-reported'   // desync
  | 'declined' | 'busy' | 'unsupported' | 'no-answer' | 'cancelled' | 'opponent-cancelled' | 'start-failed';             // not-started
```

The board result of a game that is `over` with `board` or `resigned` stands in `GameState.outcome` of the controller. No field carries a name, a key, a token, a session ID, a channel ID, SDP text, a candidate or an address. P6 takes the contact's name from the store.

### Events and the view on both sides

| Event | This side | The other side |
|---|---|---|
| the peer's app has not confirmed a move for 10,000 ms | `playing`, `unconfirmed: true` | — |
| P4 reports `interrupted` (an ICE restart) | `playing`, `interrupted: true` | the same, if its path broke too |
| the session drops without a close record | `waiting-for-opponent`, `lost`, `auto: true` | the same |
| the peer's tab reloads or closes | `waiting-for-opponent`, `lost`; `auto: false` after 600,000 ms | after its reload: offline; after "Go online": the game in `suspended` |
| a new session opens | `syncing`, then `playing` | the same |
| the peer resigns | `over`, `opponent-resigned` | `over`, `resigned` |
| the peer leaves | `over`, `opponent-left` | `over`, `left` |
| the relay ends the path: room time or bytes, or the TURN traffic monitor | `waiting-for-opponent`, `relay-limit` or `traffic`, `auto: false` | the same |
| the relay is unavailable for a side that hides its IP address | that side: `relayBusy` set, W-RELAY-BUSY | `waiting-for-opponent` or `starting` |
| the service ends the signalling connection (closes 4002 to 4005) | a direct game goes on, and `connection` shows W-ENDED with "Reconnect"; a game on the path `ws` goes to `waiting-for-opponent`, `lost` | depends on its own path |
| the histories conflict, or a move fails | `over`, `desync` with the detail | `over`, `desync`, `peer-reported` |

### Draft texts for P6

P6 owns the final wording, the keys under `online.game.` and the layout. `[name]` is the contact's name from the store, rendered as text. The connection line and its "Reconnect" come from W-WAIT and W-ENDED of ADR 0007.

| Phase, reason or detail | English | German |
|---|---|---|
| `challenging` | Waiting for [name] to answer. The challenge ends in [n] seconds. | Warte auf die Antwort von [name]. Die Herausforderung endet in [n] Sekunden. |
| incoming challenge | [name] challenges you to a game. [Play] [Decline] | [name] fordert dich zu einem Spiel heraus. [Spielen] [Ablehnen] |
| `starting` | Connecting to [name] … | Verbindung zu [name] wird aufgebaut … |
| `syncing` | Checking that both boards match … | Prüfe, ob beide Bretter übereinstimmen … |
| `playing`, local turn | Your move. | Du bist am Zug. |
| `playing`, remote turn | Waiting for [name]'s move. | Warte auf den Zug von [name]. |
| `unconfirmed` | [name]'s app has not confirmed your move yet. | Die App von [name] hat deinen Zug noch nicht bestätigt. |
| `interrupted` | The connection to [name] is interrupted. The app is trying to restore it. | Die Verbindung zu [name] ist unterbrochen. Die App versucht, sie wiederherzustellen. |
| `waiting-for-opponent`, `lost`, `auto: true` | The connection to [name] was lost. The app is trying to reconnect. [Reconnect] [End game] | Die Verbindung zu [name] ist abgebrochen. Die App versucht, neu zu verbinden. [Neu verbinden] [Spiel beenden] |
| `waiting-for-opponent`, `lost`, `auto: false` | The connection to [name] was lost. [Reconnect] [End game] | Die Verbindung zu [name] ist abgebrochen. [Neu verbinden] [Spiel beenden] |
| `waiting-for-opponent`, `relay-limit` | the line "relay limit" of W-ENDED, then [End game] | die Zeile „relay limit" aus W-ENDED, dann [Spiel beenden] |
| `waiting-for-opponent`, `traffic` | The app ended the game connection because it carried more data than a game needs. [Reconnect] [End game] | Die App hat die Spielverbindung beendet, weil sie mehr Daten übertragen hat, als ein Spiel braucht. [Neu verbinden] [Spiel beenden] |
| `waiting-for-opponent`, `hidden` | You hide your presence from [name], so the game cannot connect. To go on, turn this off on the contact page. [End game] | Du verbirgst deine Anwesenheit vor [name], deshalb kann das Spiel nicht verbinden. Um weiterzuspielen, schalte das auf der Kontaktseite aus. [Spiel beenden] |
| suspended game | Your game with [name] stopped when this page closed or reloaded. [Resume] [End game] | Dein Spiel mit [name] wurde unterbrochen, als diese Seite geschlossen oder neu geladen wurde. [Fortsetzen] [Spiel beenden] |
| `resigned` | You resigned. [name] wins. | Du hast aufgegeben. [name] gewinnt. |
| `opponent-resigned` | [name] resigned. You win. | [name] hat aufgegeben. Du gewinnst. |
| `left` | You left the game. | Du hast das Spiel verlassen. |
| `opponent-left` | [name] left the game. | [name] hat das Spiel verlassen. |
| `desync` | The game ended because your app and [name]'s app no longer agree on the moves. | Das Spiel wurde beendet, weil deine App und die App von [name] sich über die Züge nicht mehr einig sind. |
| `local-error` | The game ended because of an error in this app. | Das Spiel wurde wegen eines Fehlers in dieser App beendet. |
| `not-started`, `declined` | [name] declined. | [name] hat abgelehnt. |
| `not-started`, `busy` | [name] is playing another game. | [name] spielt gerade ein anderes Spiel. |
| `not-started`, `unsupported` | [name]'s app cannot play this game. One of you may need to update the app. | Die App von [name] kann dieses Spiel nicht spielen. Vielleicht muss einer von euch die App aktualisieren. |
| `not-started`, `no-answer` | [name] did not answer in time. | [name] hat nicht rechtzeitig geantwortet. |
| `not-started`, `cancelled` or `opponent-cancelled` | The game was cancelled before it started. | Das Spiel wurde abgesagt, bevor es begann. |
| `not-started`, `start-failed` | The game could not start. | Das Spiel konnte nicht beginnen. |
| confirmation before "Go offline", "End game" or a new game | This ends your game with [name]. [name] sees that you left. | Damit endet dein Spiel mit [name]. [name] sieht, dass du gegangen bist. |

Origin: the computed task of 2026-12-10: observable states (waiting-for-opponent with a reconnect option, opponent-left, desync, game-over reasons) and German and English texts everywhere. ADR 0007, rows S9, S10, S17 and S18, and texts W-WAIT, W-ENDED and W-RELAY-BUSY. Owner decisions D10 and D11. The view type and the draft texts are this spec.
Rationale: one phase and one reason per situation lets P6 map each to exactly one text, and no state carries data that a screenshot must not show.
Limits: the drafts were not measured for reading level and had no hallway test (ADR 0007, row B7).

## Interplay with the offline default and the app shell

| Item | Stored? | Where |
|---|---|---|
| the game record of [Storage](#storage) | yes, until the player deletes it, a bound removes it, or "Delete all online data" deletes the database | object store `games` of the database `marble-lantern-online` |
| incoming and outgoing challenges, declined and expired ones | no | memory of the P5 instance |
| game IDs of challenges that never started a game | no | — |
| session IDs, channel IDs, the `directOnce` choice of a game | no | memory |
| that a tab was online, or should resume a game | no | — (D8) |
| the game in the URL (`#g=`) and a history entry per move | no | — |
| skill measurements of the local player's online moves | no | the skill tracker is paused |
| the start dialog's stored choice (`web/src/app/start-choice.ts`) | unchanged by an online game | `localStorage`, as before |

The app shell follows these rules; P6 wires them, and P5 states them:

1. While a game of P5 is loaded and not `over`, only P5 changes the controller's game. The board's moves go to `playLocal`, not to `controller.play`. The app offers neither undo nor swap, which the controller rejects, and no engine level. "New game" first asks the player and then calls `leave()`.
2. When a game of P5 loads, the app shell replaces the address of the current history entry with the play route without `#g=`. It writes no `#g=` fragment and no history entry for an online game. A Back or Forward that reaches a game entry does not change a loaded game that is not `over`.
3. The skill tracker is paused from the load of an online game until the player starts an offline game (`SkillTracker.pause`, `web/src/skill/tracker.ts`).
4. A game that is `over` stays on the board as a finished online game until the player starts another game. It never becomes an offline game against the engine by itself.

Origin: owner decision D8, and the owner rule of the computed task of 2026-12-10: "the game URL or stored state: say what is stored and what is not". ADR 0007, "Controls", row "Delete all online data": it deletes "the online games of D16". ADR 0007, "Data inventory", row D16. The P2 spec, "Non-goals": P5 keeps its games in the online database, so that "Delete all online data" deletes them. The table and rules 1 to 4 are this spec.
Rationale: an online game in the URL or in `localStorage` would survive "Delete all online data", and a reload of a `#g=` link would offer to continue the game against the engine. Back and Forward call `loadGame` on the controller (`travel` in `web/src/app/App.tsx`, read on 2026-12-10), which would rewrite the online history without the peer.
Limits: the browser's own session history keeps the URLs written before the online game. Whether the engine hints and the guides stay available during an online game is open question 3.

## Storage

Migration step 2 of the database `marble-lantern-online` (P2 spec, "Migrations and versions") creates the object store `games` with the key path `id` and the index `byContact` on `contactId`. It uses only synchronous IndexedDB calls, as step 1 does.

```ts
// web/src/online/contacts/records.ts
export interface OnlineGameRecord {
  id: string;              // base64url(gameId), 22 characters
  contactId: string;       // the opponent's contact ID, 43 characters
  role: 'host' | 'guest';
  hostSeat: 0 | 1;
  variant: OnlineVariant;  // { jump: 'adjacent' | 'long'; rows: 4 | 5; camps: 'closed' | 'pass-through' | 'open' }
  moves: string;           // encodeMoves(history); '' for no move
  status: 'running' | 'over';
  end: { reason: 'board' | 'resigned' | 'opponent-resigned' | 'left' | 'opponent-left' | 'desync' | 'local-error'; at: number } | null;
  createdAt: number;       // Unix ms when this side accepted the peer's first HELLO
  updatedAt: number;       // Unix ms of the last write
}
// web/src/online/contacts/store.ts, implemented by ContactsStore
export interface GameStorePort {
  getGame(id: string): Promise<OnlineGameRecord | null>;
  listGames(): Promise<OnlineGameRecord[]>;                      // valid records, newest updatedAt first
  putGame(record: OnlineGameRecord): Promise<'stored' | 'refused'>;
  deleteGame(id: string): Promise<void>;                         // refuses a running game
}
```

- **Forward only.** `putGame` stores a record with a new `id` only while no other record is `running`, or when the new record is `over`. It replaces a stored record only while the stored one is `running` and the new `moves` equal or extend the stored `moves`. A record that is `over` never changes again, except by `deleteGame`. Every other write returns `refused`. If a write of the loaded game is refused, then the P5 instance stops the game and lists it as suspended.
- **Bounds.** At most one record is `running`. At most 20 records are `over` *(proposal)*; the write that ends a game deletes the oldest finished records beyond 20 in the same transaction.
- **Validation on load.** A record is valid only if every field has its type and range, `id` decodes to 16 bytes, and `moves` decodes with `decodeMoves` within `moveLimit` of its variant. The store skips an invalid record and reports how many it skipped, as it does for contacts (P2 spec, "Validation on load"). `loadGame` checks at `resume()` whether the history is legal; an illegal stored history ends the game as `local-error`.
- **Transactions of the P2 spec that change.** "Contact deletion" also deletes every record of the contact (index `byContact`). "Reset of the identity" also sets every `running` record to `over` with the reason `left`, and keeps all records; ADR 0007, "Controls", row "Reset online identity", keeps "the stored games". "Delete all online data" deletes the whole database and so every record.
- **Contact deleted during a game.** If a `StoreChange` `contacts` shows that the contact of the loaded game is gone, then the side ends the game as `left` and sends LEAVE if a session is open.
- **What a record never holds:** a session ID, a channel ID, a key, a pair secret, a token, a name, SDP text, a candidate or an address.

Origin: the P2 spec, "Non-goals" and "Other documents that must follow": P5 adds an object store with a migration step. ADR 0007, "Data inventory", row D16: "Game moves and messages … as game state, until the player deletes the game". ADR 0007, "Controls", rows "Delete all online data" and "Reset online identity". The record, the port, the forward-only rule and the bounds are this spec.
Rationale: the forward-only rule keeps a stale tab from writing an older history over a newer one, as the same rule protects pairings in the P2 spec ("Forward-only rule"). The bound of 20 keeps the store small without a setting.
Limits: the store refuses every write once the consent has ended (P2 spec, "Before consent"). A game that ends after a withdrawal in another tab therefore stays `running` in the store.

## Privacy and logging

- No app signal, game message, view state, error message or stored record contains an IP address, a key, a pair secret, a token, a capability, SDP text or a candidate. The only session ID in any of them is the one inside START, which the receiver passes to `expectOffer`.
- Game messages and app signals carry no text: only numbers, enumerated bytes, game IDs, session IDs and packed moves. Nothing that a peer sends is rendered as text. P6 renders only numbers that P5 has checked and the contact name from the store (abuse argument, lemma B-L1 and assumption AS-B2).
- No file under `web/src/online/game/` calls `console`, and P5 sends no log, metric or error report.

Origin: the computed task of 2026-12-10: "no address, no key, no pair secret in any game message or log". The P4 spec, "Logging". ADR 0007, "What the app never does", item 10.
Rationale: a log ends up in screenshots and bug reports, and a peer string that is rendered as markup is an injection path.
Limits: the browser's own WebRTC pages show what P4 cannot hide (P4 spec, "Logging", Limits).

## Obligation of the security argument

The abuse argument lists lemma B-L11 as not discharged. It says: "`#seqOut` in `hub.ts:66` gets one entry per contact and session ID that this side sends on and is never deleted; its growth depends on whether P5 answers under session IDs that a peer chose". Its findings table gives P5 the obligation: "sweep it like the acceptance table, or never answer under a session ID that a peer chose".

P5 takes the second option. Every app signal of a P5 instance to a contact carries that instance's channel ID for the contact ([Rules of the invitation](#rules-of-the-invitation), rule 12). P5 therefore adds at most one entry to `#seqOut` per contact and instance, at most 96 per instance (ADR 0006, "Contact limit"). P5's own tables that a peer's value keys stay bounded too:

| Table | Key | Bound |
|---|---|---|
| incoming challenges | contact ID | 1 per contact, 96 in total |
| rate stamps of auto-declines, prompts and END replies | contact ID | 1 per contact and kind |
| loaded game, outgoing challenge | — | 1 each |
| stored games | game ID | 1 running and 20 over |

Origin: the abuse argument, lemma B-L11 and its row in the findings table, read on 2026-12-10.
Rationale: a peer cannot multiply a channel ID that only this instance chooses. A new instance after a reload starts a new channel with new sequence numbers, which the receiver's acceptance table accepts.
Limits: P4 itself still answers each accepted offer under the session ID that I chose, from the `0x02` on. P5 bounds how many offers its guest accepts: one START per 2,000 ms, and only for its loaded game. The 50 offers per contact and day of ADR 0006 bound the rest. A sweep of `#seqOut` in P4 would close that remainder ([Other documents that must follow](#other-documents-that-must-follow)).

## Bounds and timeouts

| Item | Value | Source |
|---|---|---|
| Answer window of a challenge | 120,000 ms, on each side's own clock | this spec *(proposal)* |
| First passed HELLO after ACCEPT | 300,000 ms | this spec *(proposal)* |
| HELLO, SYNC and ACK after the session opened | 15,000 ms | this spec *(proposal)* |
| Move without ACK until `unconfirmed` | 10,000 ms | this spec *(proposal)* |
| Automatic attempts of the host | at most one per 15,000 ms; in `waiting-for-opponent` during 600,000 ms after the phase began | this spec *(proposal)*; `RL_TURN` of the P3 spec |
| Attempts on demand ("Reconnect", RETRY) | at most one per 2,000 ms | ADR 0006 (2 s between accepted offers) |
| RETRY that the guest sends, and RETRY that the host honours | at most one per 10,000 ms | this spec *(proposal)* |
| START that the guest honours | at most one per 2,000 ms, only for its loaded game that is not `over` | this spec; ADR 0006 (2 s) |
| Auto-decline, new prompt, END reply | at most one per contact and kind per 10,000 ms | this spec *(proposal)* |
| `leave()` | resolves within 1,000 ms | this spec *(proposal)* |
| Session close after `over` | within 5,000 ms | this spec *(proposal)* |
| Received game messages waiting for handling | at most 8 | this spec *(proposal)* |
| Game message | at most 1,024 bytes; the largest valid one has 442 | this spec; P4 allows 16,365 |
| App signal payload | at most 1,024 characters; the largest valid one, END with 250 moves, has 611 | this spec |
| Moves in SYNC, END and a stored record | at most `moveLimit` of the variant: 200 on 4 rows, 250 on 5 rows | `web/src/game/variant.ts` |
| Loaded games per tab | 1 | this spec |
| Incoming challenges | 1 per contact | this spec |
| Stored games | 1 running, 20 over | this spec *(proposal)* |
| Sessions | 1 per contact, 3 in total, pending offers included | P4 spec, "Sessions at a time" |
| Offers that R accepts per contact and UTC day | 50 | ADR 0006 |

## Failure modes

| Event | Behaviour |
|---|---|
| The network drops on one or both sides | the session ends with `lost`; both sides are `waiting-for-opponent`; the host makes an attempt when the probe says `online` |
| The peer's tab reloads, closes or is discarded | this side waits, with attempts for 10 minutes; the peer shows the game as suspended after its "Go online" and resumes it on "Resume" |
| The player clicks "Go offline" during a game | LEAVE and END, then `leaveOnline()`; this side `left`, the peer `opponent-left` |
| The local engine cannot play the variant, or fails to answer | before the game: DECLINE `unsupported`, or `challenge()` returns `unsupported`; during the game: `local-error`, with LEAVE and END |
| An IndexedDB write fails | `local-error`, with LEAVE and END |
| The store refuses a write by the forward-only rule | the game stops on this side and is listed as suspended |
| The peer sends an illegal, out-of-turn, duplicate or out-of-order move | REJECT with the code; both sides `desync` |
| The two builds disagree on the rules | a REJECT `illegal move`, or an END `finished` that this side cannot confirm; `desync` |
| The peer floods game messages | more than 8 waiting: `desync`, detail `protocol`; the session closes |
| A contact sends many challenges | one prompt per contact per 10 seconds, one pending challenge per contact, one channel ID per contact |
| The relay room expires or runs out of bytes during a game on the path `ws` | `waiting-for-opponent`, `relay-limit`, `auto: false`; "Reconnect" opens a new room once the old one has expired |
| The daily TURN budget is used up during the resume of a side that hides its IP address | `relayBusy` line A on that side; the player chooses "Try later" or "Play directly this time" |
| The service ends the signalling connection after 30 minutes without a billed frame (4004) during a direct game | the game goes on; if its path breaks later, the host's START needs the player's "Reconnect" |
| The devices' clocks differ by more than 300 s | P4 drops every app signal (skew check); the challenge ends with `no-answer` |
| Both players resign at the same moment | each side records its own resignation |
| The contact is deleted, or the online identity is reset, during a game | the game ends as `left`; a deletion also deletes the contact's records |
| The consent ends in another tab during a game | every tab shuts down (P4); the record stays `running` and appears as suspended after the next consent |
| Another tab takes over the connection | this tab's game stops; the new leader tab shows it as suspended |

## Testing strategy

| Level | What | Where |
|---|---|---|
| Unit, game layer | setup functions, the controller with a `remote` seat, the outcome kinds, `move-codec.ts`, the guard in `game-url.ts`; the rules come from the fake engine of `web/src/engines/testing/fake-engine.ts` | `web/src/game/*.test.ts`, `web/src/app/game-url*.test.ts` |
| Unit, codec | every layout with the vectors of this spec; every length one byte shorter and longer; every enumerated value outside its range; non-canonical base64url | `web/src/online/game/codec.test.ts` |
| Unit, machines | the invitation and the session protocol as pure functions: every row of every table of this spec | `web/src/online/game/*.test.ts` |
| Unit, runner | the runner with a fake P4 instance written from the P4 spec, "Public API"; a fake `PeerSession` pair; a fake clock; the store on `fake-indexeddb`; the app's `GameController` on the fake engine | `web/src/online/game/runner*.test.ts` |
| Integration | two P5 instances over two real P4 instances, with P4's fake signalling server and fake peer connections (`web/src/online/transport/testing/`) | `web/src/online/game/*.integration.test.ts` |
| Browser | two Playwright contexts against the local service, as the P4 browser suite does | `web/e2e/online-game*.spec.ts` |
| Manual | real devices, by the owner | before the online mode goes public |

Each fake is written from the spec it stands for, never from the code under test. Expected byte strings come from the examples of this spec, which were derived by hand or computed with Python outside the code under test.

| # | Manual test | Pass |
|---|---|---|
| MG1 | An iPhone tab in a game goes to the background until iOS discards it; then "Go online" and "Resume" | the game goes on from the stored position, and the peer's board matches |
| MG2 | Wi-Fi to mobile data during a game on an iPhone | the game goes on through an ICE restart, or through a new session with the merge |
| MG3 | "Hide my IP address" on one side, relay mode `ws`, a game of more than 2 hours | the room expires, the game shows `relay-limit`, and "Reconnect" continues it |

## Done looks like

Each criterion is a test in `web/` unless it says otherwise. Every negative test is seen red. Boundary tests check both sides of the boundary.

### Remote seat and controller

| # | Criterion | Source |
|---|---|---|
| 1 | `isSupported` and `controllerSeats` give the results of the table in [The remote seat](#the-remote-seat) for each of its rows, and for each of the three positions of a `remote` seat in a game of three | owner rule (two players); this spec |
| 2 | With seats `human`, `remote`: `play(m)` rejects while the remote seat is on turn, and `play(m, 'remote')` while the human seat is. `play(m, 'remote')` with a move outside `legal` rejects with `IllegalMoveError`. Each rejection leaves `history` unchanged; a legal remote move is committed. Seen red against a mutation that drops the seat check | ADR 0006, row "Malicious contact" |
| 3 | Over a game of 20 plies with seats `human`, `remote`, the fake engine's `choose` is never called; `undo`, `swapSides` and `continuePlay` reject and change nothing; `canSwap` is `false` | this spec |
| 4 | `end({ kind: 'resigned', side: 1 })` sets that outcome and an empty `legal`; a following `play` rejects; a second `end` throws | this spec |
| 5 | `formatGameFragment` throws `GameUrlError` `field` for a link whose seats contain `remote`. `packMoves` and `unpackMoves` give the SYNC example of this spec, and every existing test of `game-url.ts` passes unchanged | this spec; `web/src/app/game-url.ts` |

### Codec

| # | Criterion | Source |
|---|---|---|
| 6 | The CHALLENGE and ACCEPT examples of [App signals](#app-signals), and the MOVE, SYNC and ACK examples of [Layouts](#layouts), encode to the given bytes and decode back | this spec, examples derived by hand and with Python |
| 7 | Each app signal and each game message is refused in each case of the two lists of malformed input: a length one byte shorter and one longer; version `0x02`; every enumerated byte one above its range; a cell 121; a move with an upper bit set; n one above `moveLimit`; an empty body; a body of 1,025 bytes; non-canonical base64url; a payload of 1,025 characters | this spec |

### Invitation

| # | Criterion | Source |
|---|---|---|
| 8 | Happy path with a fake P4 pair: `probe` precedes the CHALLENGE; the guest's `expectOffer` with the session ID of START precedes the handling of the host's `0x01`; both sides reach `playing` with an empty history and the host's chosen seat | ADR 0006, "Presence confirmation", step 4; this spec |
| 9 | Answer window: an ACCEPT that arrives 119,999 ms after the CHALLENGE left starts the game. At 120,000 ms the host sends CANCEL `no answer in time`, and a later ACCEPT gets one CANCEL in reply | this spec |
| 10 | Glare: both sides challenge each other at the same time. Exactly one game starts, hosted by the side with the smaller fingerprint, and the other side sent CANCEL `withdrawn` | ADR 0006, "Roles and glare" |
| 11 | A busy side answers 20 CHALLENGEs of one contact within 10,000 ms with exactly one DECLINE `busy`; a side that is not busy keeps one incoming challenge per contact | this spec |
| 12 | Start window: without a passed HELLO, both sides end as `not-started`, `start-failed`, 300,000 ms after the ACCEPT, and not at 299,999 ms | this spec |
| 13 | A CHALLENGE whose variant `ensureVariant` refuses gets DECLINE `unsupported` and shows no prompt | this spec |

### Game messages and merge

| # | Criterion | Source |
|---|---|---|
| 14 | Each row of the table in [Moves: validation and answers](#moves-validation-and-answers) gives its answer and its game state, among them a duplicate MOVE and a MOVE whose ply is one lower and one higher. Seen red against a mutation that skips `play(move, 'remote')` | ADR 0006, row "Malicious contact"; computed task of 2026-12-10 |
| 15 | Each row of the table in [Merge of histories](#merge-of-histories): equal histories; the peer one remote move ahead; this side one move ahead; a peer extension whose move belongs to the local seat; a peer history that changes an earlier move; an illegal extension; n above `moveLimit`. Seen red against a mutation that adopts the longer history without `play`, and against one that lets a longer history win that does not extend the shorter | computed task of 2026-12-10 |
| 16 | Each row of the phase table in [Session protocol](#session-protocol), with one forbidden message each; a mismatch in each HELLO field; an ACK with a wrong n | this spec |
| 17 | With a fake engine whose `legalMoves` answers after 200 ms, a MOVE that arrives while the previous `play` still waits is applied after it and accepted, not rejected. Seen red against a runner that handles messages concurrently | `refreshLegal` in `web/src/game/game.ts` |
| 18 | With the fake engine blocked, the 9th waiting game message ends the game with `desync`, `protocol`, and closes the session; 8 waiting messages do not | this spec |
| 19 | A local move is sent only after the store holds it: with a store whose `putGame` resolves after 500 ms, the MOVE leaves after that write (spy order) | this spec |
| 20 | `unconfirmed` is `false` at 9,999 ms and `true` at 10,000 ms after a MOVE without ACK; an ACK clears it | this spec |

### Ending, reconnect and resume

| # | Criterion | Source |
|---|---|---|
| 21 | Each row of the table in [Ending a game](#ending-a-game) gives both views and the messages sent. `leave()` resolves within 1,000 ms also when `sendAppSignal` never resolves | this spec |
| 22 | A session that ends with `lost` never gives `opponent-left`, `resigned` or `over`; a close record `player-left` gives `opponent-left` | ADR 0006, "Records, limits and close", item "Close" |
| 23 | After `lost`: the guest calls neither `connect` nor `probe`. The host's automatic attempts start at most one per 15,000 ms, each with `probe` before START before `connect`, and stop at 600,000 ms (`auto: false`). "Reconnect" then starts one at once | owner decisions D8 and D11; this spec |
| 24 | Every START of a game carries a session ID that differs from every earlier one, from the game ID and from the channel ID; each session after a drop is a new `PeerSession` | ADR 0006, "Records, limits and close", item "Reconnect" |
| 25 | Resume: the host's MOVE that was lost at the drop is applied on the guest through the merge; a move that the local player made while waiting reaches the peer through SYNC; both boards are equal afterwards | computed task of 2026-12-10 |
| 26 | Each row of the cause table in [Sessions and reconnect](#sessions-and-reconnect). `relay-limit` and `traffic` start no attempt within 10 minutes of fake time; `relay-unavailable` sets `relayBusy`; "Try later" during `starting` sends CANCEL; "Play directly this time" on the guest sends RETRY, and every later `expectOffer` of the game has `directOnce: true` | owner decision D11; ADR 0007, row S10 |
| 27 | Reload: a new P5 instance on a store with a `running` game shows it as suspended. During 10 minutes of fake time it calls no `probe`, `sendAppSignal`, `connect` or `expectOffer` for it, also when START, RETRY and END for it arrive. `resume()` then loads it and makes one attempt (host) or sends RETRY (guest). Seen red against a mutation that resumes at instance start | owner decision D8; owner rule ("no auto-reconnect after a reload") |
| 28 | A side whose stored game is `over` answers START and RETRY of that game with END, at most one per 10,000 ms; END carries its history and the kind of its stored reason, and the receiver merges and reaches the matching reason | this spec |
| 29 | In a follower tab the P5 instance sends nothing and rejects `challenge`, `answer`, `playLocal` and `resume`. After `takeOver()` in another tab, the former leader's loaded game stops and the new leader lists it as suspended | P4 spec, "One connection per installation" |

### Storage, privacy and boundaries

| # | Criterion | Source |
|---|---|---|
| 30 | Migration from a version-1 database with contacts, pairings, seen entries and offer counts (`fake-indexeddb`): every record survives, `games` and `byContact` exist, and the version is 2 | P2 spec, "Migrations and versions" |
| 31 | `putGame` returns `refused` for a record whose `moves` do not extend the stored ones, for any change of an `over` record, and for a second `running` record. The 21st finished game deletes the oldest. Contact deletion deletes the contact's games; the reset of the identity sets `running` to `over` with `left` and keeps all records | this spec; ADR 0007, "Controls" |
| 32 | Over a full game with one drop and one resume, none of these contains the base64url or hex form of any channel ID, token or pair secret, of any session ID outside START, or the strings `a=fingerprint`, `candidate:` and `127.0.0.1`: the stored records, the app signal payloads, the game messages, the `OnlineGamesView` states and the error messages | computed task of 2026-12-10; P4 criterion 44 (method) |
| 33 | Over 200 CHALLENGEs with distinct game IDs from one contact, and over a full game with three sessions, every app signal that P5 sends to that contact carries one and the same channel ID. A new instance uses another one. No app signal carries a received game ID or session ID in its `sessionId` field | abuse argument, lemma B-L11 |
| 34 | Static check: no file under `src/online/game/` names `WebSocket`, `RTCPeerConnection`, `fetch`, `XMLHttpRequest`, `EventSource`, `sendBeacon`, `getRandomValues` or `console`, or imports runtime code from `src/online/transport/`. The measurement build of P4 criterion 4 lists no source of `src/online/game/` in an eager chunk. Each part is seen red against a planted violation | P4 criteria 3 and 4; [Constraints](#constraints) |
| 35 | App shell, when P6 wires it: during an online game the address carries no `#g=`, no history entry is added per move, Back and Forward leave the loaded game unchanged, and the skill tracker records nothing | [Interplay with the offline default](#interplay-with-the-offline-default-and-the-app-shell) |

### Integration and browser

| # | Criterion | Source |
|---|---|---|
| 36 | Integration: two P5 instances over two P4 instances with the fake server play a game in which each side plays the first legal move until the controller reports an outcome, after at most `moveLimit` plies; both histories and outcomes are equal | this spec |
| 37 | Browser, two contexts, with Chromium and Firefox as gates: challenge, accept, 6 moves, a closed peer connection in one page, the resume, 2 more moves, a resignation; both pages show the expected reasons. The test closes the peer connection through the init-script wrapper of `RTCPeerConnection` that the P4 browser suite uses, not through a hook in production code | this spec; P4 spec, "Testing strategy" |
| 38 | The owner runs manual tests MG1 to MG3 on real devices; the results go into the build report with device models and dates | [Testing strategy](#testing-strategy) |

## Decided

| Item | Value |
|---|---|
| Location | `web/src/online/game/`; changes in `web/src/game/`, `web/src/app/game-url.ts` and `web/src/online/contacts/` |
| Seat kind | `remote`; two players, one `human` and one `remote` |
| Host | the challenger; I in every session; chooses variant and seat |
| App signal types | `0x10` CHALLENGE, `0x11` ACCEPT, `0x12` DECLINE, `0x13` CANCEL, `0x14` START, `0x15` RETRY, `0x16` END; `0x17` to `0x1F` reserved |
| Game message types | `0x01` HELLO, `0x02` SYNC, `0x03` MOVE, `0x04` ACK, `0x05` RESIGN, `0x06` LEAVE, `0x07` REJECT |
| Version of the game protocol | `0x01` in every app signal and game message. A build that changes a layout, the move encoding or the rules of a variant raises it |
| Session start | always announced by START; P5 does not use `allowReconnect` |
| Sequence table | one channel ID per contact and instance |
| Storage | object store `games`, migration step 2; nothing outside the online database |

## Left to the builder

- File names and helpers inside `web/src/online/game/`, within [Module layout](#module-layout).
- Whether the machines are classes, closures or reducers, as long as the API for P6 and the criteria hold.
- How the runner keeps its timers and rate stamps, within [Bounds and timeouts](#bounds-and-timeouts).
- How `ensureVariant` maps to the app's engine session (`EngineSession.setVariant` in `web/src/app/session.ts`).

## API for P6

```ts
// web/src/online/game/index.ts
export function createOnlineGames(deps: {
  online: Online;                          // the P4 instance of this tab
  store: ContactsStore & GameStorePort;    // P2's store with the games extension
  controller: GameController;              // the app's one controller
  ensureVariant(variant: Variant): Promise<boolean>; // the app shell readies an engine that plays the variant
  clock?: Clock;
}): Promise<OnlineGames>;
export interface OnlineVariant { jump: JumpRule; rows: BoardRows; camps: ForeignCamps }
export interface OnlineGames {
  view(): OnlineGamesView;  subscribe(listener: (v: OnlineGamesView) => void): () => void;
  challenge(contactId: string, offer: { variant: OnlineVariant; hostSeat: Side }):
    Promise<'sent' | 'offline' | 'hidden' | 'busy' | 'not-connected' | 'unsupported'>;
  cancelChallenge(): void;                                  // sends CANCEL `withdrawn`; not-started, `cancelled`
  answer(contactId: string, accept: boolean): Promise<void>;
  playLocal(move: number): Promise<void>;                   // rejects outside `playing` and `waiting-for-opponent`
  resign(): Promise<void>;                                  // rejects outside `syncing`, `playing` and `waiting-for-opponent`
  leave(gameId?: string): Promise<void>;                    // the loaded game, or a suspended one; within 1,000 ms;
                                                            // during `challenging` or `starting`: CANCEL `withdrawn`
  reconnect(): void;                                        // "Reconnect"; only from a click handler
  resume(gameId: string): Promise<void>;                    // a suspended game; only from a click handler
  relayChoice(choice: 'try-later' | 'direct-once'): void;   // the answer to W-RELAY-BUSY
  listGames(): Promise<OnlineGameRecord[]>;
  deleteGame(gameId: string): Promise<void>;                // only a game that is over
  shutdown(): void;                                         // synchronous; stops timers, releases the need
}
```

P6 creates the instance after `openOnline()` returned `ready`, and it imports `web/src/online/game/index.ts` dynamically. It calls `shutdown()` of the P5 instance before `leaveOnline()`. P6 stores the IP choice of W-IP (ADR 0007, row S7) before it calls `challenge()` or `answer(…, true)`, because P4 reads that choice for every session of the game.

## Preconditions and work order

```mermaid
flowchart TD
  S1["1. Game layer: remote seat, controller, outcomes, move-codec, game-url guard"] --> S4
  S2["2. Store: migration step 2, GameStorePort, changed transactions"] --> S5
  S3["3. Codec with the vectors of this spec"] --> S4
  S4["4. Machines: invitation, session protocol, merge"] --> S5
  PRE1["Pre-1: newGameId, newChannelId (P1)"] --> S5
  S5["5. Runner against the fake P4 instance and fake sessions"] --> S6
  S6["6. Integration over two P4 instances"] --> S7
  S7["7. Browser suite with two contexts"] --> S8
  P6["P6 wires the app shell: criteria 35 and 37"] --> S7
  S8["8. Build report; manual tests MG1 to MG3 wait for P7"]
```

1. **Game layer** (criteria 1 to 5): no network and no online code; the existing game tests stay green.
2. **Store** (criteria 30 and 31): inside `web/src/online/contacts/`, test first, against `fake-indexeddb`.
3. **Codec** (criteria 6 and 7): fixed IDs from this spec's examples.
4. **Machines** (criteria 10 and 14 to 16): pure functions, every table row.
5. **Runner** (criteria 8, 9, 11 to 13, 17 to 29 and 32 to 34): after Pre-1, because the runner draws game IDs, channel IDs and session IDs.
6. **Integration** (criterion 36).
7. **Browser** (criterion 37), once P6 has a harness or screens to drive. Criterion 35 belongs to P6, which wires the app shell.
8. **Report:** `docs/plans/2026-12-10-online-game.report.md`, with the test counts per suite, the skipped suites with their messages, and the open manual tests MG1 to MG3 (criterion 38).

Origin: the computed task of 2026-12-10 asks for a work order.
Rationale: the game layer and the store need no network and unblock everything else; the runner needs both, and the codec.
Limits: step 7 depends on P6.

## Other documents that must follow

- **ADR 0006, "Randomness":** two rows, `gameId` (16 bytes, each challenge, host) and `channelId` (16 bytes, each P5 instance and contact). "Signalling blobs", type table, row `0x10` to `0x1F`: a pointer to this spec.
- **P1 spec, "Session and probe values":** `newGameId()` and `newChannelId()` (Pre-1).
- **P2 spec:** migration step 2, the store `games`, `GameStorePort`, and the changed transactions "Contact deletion" and "Reset of the identity".
- **P4 spec:** a sweep of `#seqOut` for the session IDs of accepted offers, like the acceptance table (abuse argument, lemma B-L11, remainder). A note that P5 announces each session with START and does not call `allowReconnect`.
- **ADR 0007:** row D16 names the object store `games` and the bound of 20 finished games. Row S16 says that "the games of the other tab end"; under this spec they stop, and the tab that took over can resume them. Row S7 holds as written, with the challenge screen of P6.
- **Abuse argument:** lemma B-L11 is argued again for P5, and lemma B-L1 once P6 renders the game states.

## Open questions for the owner

1. **Resume after a reload.** This spec keeps a game that a reload or a closed tab interrupted, and resumes it only on the player's click on "Resume". Keep that, or end such a game as `left` at the next start?
2. **Numbers.** The values marked *(proposal)* in [Bounds and timeouts](#bounds-and-timeouts): 120 s to answer, 300 s to start, 15 s to sync, 10 s until `unconfirmed`, attempts every 15 s for 10 minutes, 20 stored finished games.
3. **Help during an online game.** Should the engine hints, the guides and "Explain this position" stay available during an online game? P5 does not restrict them; P6 can hide them.
4. **Skill ledger.** This spec pauses the skill tracker during online games, so that "Delete all online data" leaves no trace of them in `localStorage`. Keep that?
5. **Leaving.** A player who leaves gives no result (`stopped`), not a loss. Should leaving count as resignation instead?
6. **Contact deletion.** Deleting a contact deletes the stored games with that contact. Keep them instead, without the contact?
7. **One game at a time.** v1 allows one loaded game and answers other challenges with `busy`. Keep that?
8. **No automatic end of a wait.** A game in `waiting-for-opponent` never ends by itself; the player ends it with "End game". Should it end after a fixed time, for example 24 hours?
