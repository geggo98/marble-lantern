# Spec: online game (`web/src/online/game/`, phase P5)

**TL;DR:** P5 lets two contacts play one game of two players over the encrypted session of the [P4 spec](2026-12-08-online-transport.spec.md). A new seat kind `remote` marks the opponent's seat. `GameController.play(move, 'remote')` checks every move that arrives, so no side trusts its peer. The challenger is the host: it chooses the variant, its own seat and the start position, and seat 0 moves first. A challenge says whether it starts a new game or continues a position; a continued position travels as its moves, and the receiver replays them before it shows the challenge. The invitation travels through the signalling service as seven app signals, types `0x10` to `0x16`: challenge, accept, decline, cancel, start, retry and end. Each has a strict byte layout and a timeout; the receiver has 120 s from the arrival of a challenge to press "Accept". On the session, seven game messages carry hello, the full history in the compact 14-bit move encoding (sync), moves with their ply, acknowledgements, resignation, leaving and rejection. A move is allowed while an ICE restart repairs the path. After a dropped connection the host starts a new session, and both sides exchange their histories. The longer history counts only when it extends the shorter one and each added move passes `play`; any other difference ends the game with `desync`. Each side sees one of six game phases, among them `waiting-for-opponent` with a "Reconnect" control and `over` with its reason. Like a local game, an online game stands in the game URL as its move history, without any identity, key or address. A reload brings the board back from the URL; only the player's click connects again (owner decision D8). The player can continue any position on a new board: of a running, suspended or finished online game, or of a link. The new game runs against the engine as either side, with two players on one device, or as a challenge to a contact. The original game stays as it is. The online database keeps finished games with all their moves for 90 days and at most 200 games, oldest out first, also when the browser's storage runs short. While a game against a person runs, the app offers move help, and the co-player sees which help each player uses: none, targets or AI (owner decisions R10 and R12 of 2026-12-14, which replace R9; [help spec](2026-12-14-online-help-and-three-players.spec.md#help-levels)). Deleting a contact asks whether the games with that contact go too. P5 has no game clock, no chat, no spectators and no third player. P5 sends every app signal to a contact under one channel ID per instance, so a peer cannot grow the message layer's sequence table (abuse argument, lemma B-L11).

## Status

Status on 2026-12-10, at commit `d26557a` of the branch `feat/online-mode`. Commit `74e27cd` built P5 in part, from this spec as it stood before the owner decisions R1 to R9 of the same day: the seat kind `remote` in `web/src/game/setup.ts`, the seat check of `GameController.play`, the outcome kinds, `web/src/game/move-codec.ts`, and under `web/src/online/game/` the codec, the two machines and the runner with their tests. Not built: the object store `games` with migration step 2, `newGameId()` and `newChannelId()` in the crypto module (Pre-1; until then `web/src/online/game/ids.ts` draws both with `random(16)`), the tests with two instances and two browsers, and the manual tests. The built code follows the former rules where R2 to R9 changed them; [Code that must follow the decisions of 2026-12-10](#code-that-must-follow-the-decisions-of-2026-12-10) lists the places. The online instance of P4 offers every call that P5 uses: `state`, `subscribe`, `probe`, `need`, `sendAppSignal`, `onAppSignal`, `expectOffer` with `directOnce`, `connect`, `onIncomingSession` and `retryNow` (`web/src/online/transport/index.ts`, read on 2026-12-10).

| # | Precondition | Owner | State on 2026-12-10 |
|---|---|---|---|
| Pre-1 | `web/src/online/crypto/index.ts` exports `newGameId()` and `newChannelId()`. Each is a production wrapper that returns 16 bytes from `crypto.getRandomValues`, like `newSessionId()` in `session-values.ts` | P1 builder (a change inside `web/src/online/crypto/`) | open |
| Pre-2 | The P4 instance with the calls named above | P4 | done (commit `345bb04`) |
| Pre-3 | The screens of P6: the lobby, the challenge screen, the game status line | P6 | open; P5 builds and tests without them, through its API |

## Terms

- **ADR 0006, ADR 0007, P1 to P4 specs:** [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md) covers the crypto suite, the protocols and the threat model; [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md) covers consent, the privacy notice and the controls. The phase specs are the [P1 spec](2026-12-06-online-crypto.spec.md), the [P2 spec](2026-12-08-online-contacts.spec.md), the [P3 spec](2026-12-06-signal-worker.spec.md) and the [P4 spec](2026-12-08-online-transport.spec.md). "P4 criterion n" names criterion n of the P4 spec.
- **Terms taken over:** this spec uses these terms of ADR 0006, "Terms", and of the P4 spec, "Terms", without repeating them: I, R, contact, session, DataChannel, record, signalling blob, activation, leader tab, follower tab, need, path, relay mode, WebSocket relay, connect delay, fake, seen red, proposal.
- **Abbreviations:** architecture decision record (ADR); Internet Engineering Task Force (IETF); Request for Comments (RFC), a numbered IETF standard; Internet Protocol (IP); Coordinated Universal Time (UTC); Interactive Connectivity Establishment (ICE); Session Description Protocol (SDP); network address translation (NAT); Traversal Using Relays around NAT (TURN). IDs that start with W-, such as W-WAIT, W-ENDED and W-RELAY-BUSY, and the rows S7 to S18 name texts and rows of ADR 0007. AS-B2 names an assumption of the abuse argument.
- **Message names:** words in capitals, from CHALLENGE to END and from HELLO to REJECT, are the names of the app signals and game messages of this spec, not abbreviations.
- **Owner decisions D8, D10, D11:** as the P4 spec, "Terms", records them. D8: offline is the default, and only an extra click goes online, at every page load. D10: a connect delay is always present and a fixed element of the user interface, and it grows under load. D11: the service ends connections with too much traffic or a long idle time, and "Reconnect" is a fixed element of the user interface.
- **Owner decisions R1 to R9 of 2026-12-10:** the owner's answers of 2026-12-10 to the open questions of this spec and of the online plan. R1: the relay mode of the service is `ws` ([ADR 0008](../adr/0008-relay-mode-websocket-default.md)). R2: the button that answers a challenge says "Accept". R3: a challenge expires counted from its arrival. R4: online games are also encoded in the game URL, and the player can continue any position with other seats ("what would you have done?", "how could I have won?", "which strategy would have been good here?"). R5: a challenge states clearly whether the game is new or continued, and after a reload the board returns from the URL. R6: deleting a contact asks whether the games with that contact are deleted too. R7: a move is allowed during an ICE restart. R8: finished games keep all their moves for a while, as long as there is space, each available as a game link. R9: no engine hints, guides or "Explain this position" during a live game against a person; all analysis in a continued position and in a finished game. R9 is history: replaced by R10 on 2026-12-14.
- **Owner decisions R10 to R14 of 2026-12-14:** recorded in the [help spec](2026-12-14-online-help-and-three-players.spec.md#terms) ("the help spec" below), section "Terms". R10: move help is allowed in online games. R11: in a three-player online game, one player may optionally be an AI. R12: the other players see which help a player uses: none, targets or AI. R13 and R14 concern retries and the restart after a desync. An R followed by a digit always names one of the decisions R1 to R14; a bare R names the responder side.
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
- **Start position, new game, continued game:** the start position of a game is the list of moves it begins with. A *new* game begins with no move. A *continued* game begins with the first k moves of another game or of a link, 1 ≤ k ≤ `moveLimit` − 1 of its variant; k is its start ply. The history of a continued game includes its start position.
- **Continuation:** a new game, local or online, whose start position is the first k moves of a source: a stored online game, the loaded game, or a game link. The player chooses the seats; the source stays unchanged ([Game URL and continuing a position](#game-url-and-continuing-a-position)).
- **Live game:** the loaded game while its phase is `starting`, `syncing`, `playing` or `waiting-for-opponent`. Its board shows a game against a person that has not ended.
- **Saved game:** a stored game record with the status `over`.
- **Game address:** the fragment `#g=` of the page address that holds a game ([web UI, Game URL](../web-ui.md#game-url)); "link" means the same text sent elsewhere.

## Intent

P1 to P4 give two contacts an encrypted, authenticated channel, but nothing yet that plays. P5 turns that channel into a game that survives what phones do: lost networks, reloaded tabs, a second tab, a relay that hits its limit. The opponent is a contact, and ADR 0006 trusts a contact only to be who it paired as; inside the game it may be malicious. Every move from the peer therefore passes the same rules check as a local move, and no side adopts a state that it cannot check. Every wait has a bound and every end has a reason, so P6 can show it and a test can check it. The game also keeps the promises of ADR 0007 and D8: nothing goes online by itself, and "Delete all online data" deletes every stored online game. A game is also something to learn from: its moves stay in the game URL and, after the end, in the saved games, and any of its positions can be played on against the engine, by two people on one device, or with a contact. During a live game, the app offers the same help as offline, and each player sees which help the other uses (R10, R12; until 2026-12-14, R9 kept the engine away from both players).

## Goals

1. A seat kind `remote` that the setup functions and the game controller support for two players, one `human` and one `remote`.
2. The roles host and guest, and the host's choices: variant and seats.
3. An invitation over app signals with timeouts: challenge, accept, decline, cancel. A start message announces every session of a game.
4. Game messages with byte layouts: hello, sync, move, ack, resign, leave, reject.
5. Validation of every move of the peer through `GameController.play`, and a defined answer to every wrong message.
6. Resume after a dropped connection with a new session and a merge of the two histories.
7. Observable game phases and end reasons for P6, with draft texts in English and German.
8. Storage of online games in the online database: every move of a finished game for a while, with bounds by time, count and storage pressure; nothing about a game outside the online database except its moves and variant in the game URL.
9. A bound for every wait, queue, table and rate.
10. The game URL of an online game, and the continuation of any position with other seats, local or online, with a challenge that says whether it is new or continued.
11. A rule for hints and analysis: during a live game, every help at the player's guide level, with the help level (none, targets or AI) disclosed to the co-player and carried by each move; all of them in a continued position and in a finished game (R10, R12; the help spec, "Help levels"). Until 2026-12-14 this goal read "none from the engine during a live game" (R9).

## Non-goals

- Game clocks, time controls and a time limit per move. Neither side measures the other's thinking time; "waiting for the opponent's move" has no bound.
- Chat, emotes, draw offers, takebacks (undo) and a rematch message; a rematch is a new challenge. Since owner decision R15 of 2026-12-18 a player may take back a move online; the take-back ends the game and offers a new one ([help spec, Part G](2026-12-14-online-help-and-three-players.spec.md#part-g-taking-back-a-move-in-an-online-game)).
- Spectators and any third party in a game.
- Three players, and an online game with a `remote` seat beside an `engine` seat. The online mode is two players for now (owner rule; ADR 0006, "When to revisit", item "Three-player mode").
- More than one loaded game at a time.
- Ratings, rankings and an online game history shared between devices.
- Fair play beyond the rules: P5 cannot detect a player who uses an engine (ADR 0006, "Non-goals"). The moves of a live game stand in its game URL, so a player can analyse them in another tab or app; the help level of [Hints and analysis](#hints-and-analysis) describes only what this app shows on the live board, and a changed app can report a lower level.
- A challenge to a contact who is offline. "The server never stores a relay" (P3 spec, section "(e) Reliably and on time", row `relay`), so a challenge reaches only a contact whose app is online, after the probe of rule 1. Push notifications are not part of P5; [ADR 0009](../adr/0009-push-notifications-for-challenges.md) studies them ([open question 9](#open-questions-for-the-owner)).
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
| A game address holds the moves and the variant only: never an identity, a key, a token, an address, a contact name, a game ID, a session ID or the seat kind `remote` | owner decision R4 of 2026-12-10 |
| During a live game the app offers move help to both players. Each player's help level (none, targets or AI) goes to the co-player and travels with each move; the advantage strip and "Explain this position" appear only at the level AI | owner decisions R10 and R12 of 2026-12-14; the help spec, "Help levels" (the strip rule is its proposal, open question 2 there). It replaced the R9 row "no engine work for either player" on 2026-12-14 |
| Every text that a state needs exists in English and German, with typed keys in `web/src/i18n/en.json`, `web/src/i18n/de.json` and `web/src/i18n/keys.ts` | owner rule of the computed task of 2026-12-10 |
| No log of any kind: no `console` call, no telemetry | P4 spec, "Logging"; ADR 0007, "What the app never does", item 10 |
| No new runtime dependency; new dev dependencies only under `docs/supply-chain.md` | `docs/supply-chain.md` |
| Tests follow the skills `testing` and `red-green-refactor`: seen red for the right reason, expected values from a source and never from the code under test, no hook for tests in production code | the owner's standing rule; P4 spec, "Constraints" |

## Module layout

| File | Role | May reference |
|---|---|---|
| `web/src/game/setup.ts` | the seat kind `remote` and its setup functions ([The remote seat](#the-remote-seat)); `hotSeat(variant)`, two `human` seats in a game of two players ([Game URL and continuing a position](#game-url-and-continuing-a-position)) | — |
| `web/src/game/game.ts` | `ControllerSeat` `remote`, `play(move, by)`, `isRemoteTurn()`, `end(result)` | — |
| `web/src/game/board-state.ts` | the outcome kinds `resigned` and `stopped` | — |
| `web/src/game/move-codec.ts` | `packMoves(moves): Uint8Array` and `unpackMoves(bytes, count): number[]`, moved out of `game-url.ts`, which then uses them | — |
| `web/src/app/game-url.ts` | refuses a link with a `remote` seat; writes the address of an online game and of a two-player hot-seat game without `h` and `l` | — |
| `web/src/app/link-setup.ts` | the address snapshot of a game with a `remote` seat; the setup of a continuation ([Game URL and continuing a position](#game-url-and-continuing-a-position)) | — |
| app shell: `web/src/app/App.tsx`, `web/src/ui/StartDialog.tsx`, the cards of the play screen | wired by P6: the continuation dialog, the rule of [Hints and analysis](#hints-and-analysis), the list of saved games | the API for P6 only |
| `web/src/online/contacts/migrations.ts`, `store.ts`, `records.ts` | migration step 2, the `GameStorePort`, the retention of saved games and the choice of `deleteContact` ([Storage](#storage)) | — |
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
- With a `remote` seat, `undo()`, `swapSides()`, `continuePlay()` and `runEngineVsEngine()` reject and change nothing, and `canSwap` is `false`. `canPlayOn` is `false` too, so the result card of an online game of three offers no "Play on for 2nd place" (since commit `57e1f47` of 2026-12-16; before it, the card offered a button that did nothing).
- `end(result)` cancels a running search, sets `outcome` to `result` and `legal` to the empty list, and notifies the listeners. After it, `play` rejects. `end` throws an `Error` when the game already has an outcome.
- `newGame` and `loadGame` accept seats with one `remote` seat in a game of two players.
- `formatGameFragment` throws `GameUrlError` with the reason `field` for seats with a `remote` seat. `parseGameFragment` never yields one, because the seat letters stay `h` and `e`. The address of an online game therefore carries no seats at all: the app shell writes it from the moves and the variant only ([Game URL and continuing a position](#game-url-and-continuing-a-position)).

Origin: ADR 0006, "Terms", phase P5: "the remote seat (a player seat in `GameController` … whose moves arrive over the network)". ADR 0006, threat row "Malicious contact": "moves validated by `GameController.play()`". The owner rule of the computed task of 2026-12-10: two players, the kind `remote`, the rename to `neural-network`. The signatures and the table are this spec.
Rationale: one method checks local and remote moves, so the rules that the board enforces are the rules that the peer meets. The argument `by` keeps the board from playing the opponent's move and the network from playing the local player's.
Limits: `legal` comes from the engine (`refreshLegal` in `web/src/game/game.ts`, read on 2026-12-10), so the check is only as good as the engine's rules. Two builds with different rules disagree, and the game ends with `desync` ([Failure modes](#failure-modes)).

## Host, guest and what the host decides

The host decides, and the challenge carries:

- **Variant:** the jump rule (`adjacent` or `long`), the house size (4 or 5 rows) and the foreign-corner rule (`closed`, `pass-through` or `open`) of `web/src/game/variant.ts`. The player count is 2. The ranking rule is `first`, because full ranking plays like `first` with two players.
- **Seats:** the seat that the host plays, 0 or 1. Seat 0 moves first, so in a new game this choice decides who begins; in a continued game the start ply decides who is to move. P6 may offer "random"; the host's app then draws the seat before it sends the challenge, and the challenge carries the result.
- **Start position:** new, or continued from the first k moves of a source ([Game URL and continuing a position](#game-url-and-continuing-a-position)). The variant of a continued game is the variant of its source.
- **No engine level:** an online game has no engine seat.

The guest accepts or declines the whole offer; it cannot change a choice. The host's side is I in every session of the game; the guest's side never calls `connect` for it.

Origin: the computed task of 2026-12-10 ("who is host and what the host decides (variant, seats, who moves first)"). ADR 0006, "Roles and glare": "The initiator is the side that starts a game, by a challenge (P5) or by a reconnect". The start position: owner decisions R4 and R5 of 2026-12-10. That the host is I in every session is this spec.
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
  Note over G: the guest's player answers within 120 s of the arrival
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
| `0x10` | CHALLENGE | host | version; game ID (16); jump (`0x00` adjacent, `0x01` long); rows (`0x04` or `0x05`); camps (`0x00` closed, `0x01` pass-through, `0x02` open); host seat (`0x00` or `0x01`); kind (`0x00` new, `0x01` continued); n (`u16`), the number of moves of the start position: 0 for new, 1 to `moveLimit` − 1 of the variant for continued; the n packed moves | 24 + ⌈14n/8⌉ |
| `0x11` | ACCEPT | guest | version; game ID | 17 |
| `0x12` | DECLINE | guest | version; game ID; reason (`0x00` the player declined, `0x01` busy, `0x02` unsupported) | 18 |
| `0x13` | CANCEL | either | version; game ID; reason (`0x00` withdrawn, `0x01` no answer in time, `0x02` the game could not start) | 18 |
| `0x14` | START | host | version; game ID; session ID (16) of the next session | 33 |
| `0x15` | RETRY | guest | version; game ID | 17 |
| `0x16` | END | either | version; game ID; kind (`0x00` resigned, `0x01` left, `0x02` desync, `0x03` finished; since R15 also `0x04` undone, [help spec, Part G](2026-12-14-online-help-and-three-players.spec.md#part-g-taking-back-a-move-in-an-online-game)); n, the number of moves (`u16`); the n packed moves. The help spec adds `by` and the levels ([When HELP and the levels travel](2026-12-14-online-help-and-three-players.spec.md#when-help-and-the-levels-travel)) | 20 + ⌈14n/8⌉; with `by` and levels 21 + ⌈14n/8⌉ + ⌈n/4⌉ |

Examples, computed on 2026-12-10 with Python's `base64.urlsafe_b64encode` and a 14-bit packer written from [Terms](#terms), "Packed moves", outside the code under test: take the game ID `00 01 … 0F`, adjacent jumps, 4 rows, closed corners and host seat 1.

- The CHALLENGE of a new game has the 24 bytes `01 00 01 02 … 0F 00 04 00 01 00 00 00` and the payload `AQABAgMEBQYHCAkKCwwNDg8ABAABAAAA`.
- The CHALLENGE that continues from the history [1 to 2, 120 to 0] has the 28 bytes `01 00 01 02 … 0F 00 04 00 01 01 00 02 02 0B C0 00` and the payload `AQABAgMEBQYHCAkKCwwNDg8ABAABAQACAgvAAA`. The packed moves are those of the SYNC example in [Layouts](#layouts). The vector checks the layout only; whether the two moves are legal is a matter of rule 13, not of the codec.
- The ACCEPT of the same game is `AQABAgMEBQYHCAkKCwwNDg8`.

The CHALLENGE has the layout of version `0x01` since 2026-12-10, owner decision R5. Version `0x01` of the game protocol has not been released, so the layout changed in place and the version byte stays `0x01`. The CHALLENGE of 21 bytes of the former layout is malformed under this one.

A receiver drops an app signal, with no reply and no state change, in each of these cases:

- The payload is not canonical base64url: `base64urlDecode` of `game-url.ts` returns `null`.
- The payload has more than 1,024 characters, or decodes to a length other than the table's.
- The version is not `0x01`. One exception: a CHALLENGE of another version with at least 17 bytes gets one DECLINE `unsupported`, with the game ID of its bytes 1 to 16.
- An enumerated byte has a value that the table does not list, or the type is `0x17` to `0x1F`.
- The n of an END is above `moveLimit` of the game's variant.
- The kind of a CHALLENGE is new and n is not 0, or the kind is continued and n is 0 or above `moveLimit` − 1 of the variant that the CHALLENGE names.
- A packed move names a cell above 120, or the padding bits of the packed moves are not zero.

P5 never reads the `sessionId` field of a received app signal. It finds the game by the game ID in the payload and by the contact that P4 names.

### Rules of the invitation

1. **Probe first.** Before a CHALLENGE, the host calls `probe(contactId)`. If the result is `offline`, then `challenge()` returns `offline` and sends nothing. ADR 0006, "Presence confirmation", step 4: "A client sends a new probe before each challenge".
2. **One loaded game.** An outgoing challenge is the loaded game in phase `challenging`, so its tab holds no second game. A side is busy while its loaded game is in `starting`, `syncing`, `playing` or `waiting-for-opponent`. While the side is busy or its loaded game is in `challenging`, `challenge()` returns `busy` and sends nothing. If a CHALLENGE arrives while the side is busy, then it answers DECLINE `busy`, at most once per contact in 10,000 ms, and drops the others. A loaded game in `challenging` does not make the side busy. A CHALLENGE from the contact of that challenge follows rule 9. A CHALLENGE from another contact becomes an incoming challenge by rule 3 and prompts the player. If the player accepts it, rule 7 withdraws the outgoing challenge. **Check after the last await** (since commit `8ddc0de` of 2026-12-16): `answer()`, `challenge()` and `resume()`, also for a game of three people, check the slot again synchronously after their last `await` and right before they load the game. If another operation has loaded a game in the meantime, the later one gets `busy`: an answer sends DECLINE `busy`, `challenge()` returns `busy`, and `resume()` throws. The side's own outgoing challenge is no obstacle for an answer, which withdraws it by rule 7 first.
3. **Incoming challenges.** A side keeps at most one incoming challenge per contact, with its kind and its start position. A newer CHALLENGE of the same contact replaces the older one, at most once in 10,000 ms. The side drops a CHALLENGE that comes sooner, and one whose game ID belongs to a stored game. It takes the rate stamp of this rule before it checks the start position of rule 13.
4. **The variant must be playable.** Before it sends a CHALLENGE or an ACCEPT, a side calls `ensureVariant` for the variant; the app shell passes this function in, and it readies an engine that plays the variant ([API for P6](#api-for-p6)). If the host's call returns `false`, then `challenge()` returns `unsupported`. If the guest's call returns `false`, then the guest answers DECLINE `unsupported` and shows no prompt. **A build that cannot show a co-guest** (since commit `8ddc0de` of 2026-12-16): the runner has the capability `threePeople`. Without it, the guest answers a CHALLENGE whose third seat is a person with DECLINE `unsupported`, at most once per contact in 10,000 ms, shows no prompt and lists nothing, whether or not the co-guest is a contact ([help spec](2026-12-14-online-help-and-three-players.spec.md), "Invitation with two guests"). `createOnlineGames()` turns the capability off unless its caller sets it, so the app declines such challenges until slice 7 of the [UI spec](2026-12-15-online-ui.spec.md) builds the screens of a co-guest. A CHALLENGE whose third seat is the AI is not declined by this rule, and the host's own challenges are not gated.
5. **Answer window, counted from the arrival.** The guest's player has 120,000 ms from the arrival of the CHALLENGE: the guest starts its clock when P4 hands the signal to P5, not at the sender's `sentAt`. The prompt shows the remaining seconds and disappears at the end; a CANCEL for it removes it earlier. The host starts its clock when `sendAppSignal` resolves `sent`, which means that the service has handed the CHALLENGE to the guest's connection (P3 spec, section "(e) Reliably and on time", row `relay`). The host counts an ACCEPT or DECLINE that arrives less than 130,000 ms later; the 10,000 ms beyond the guest's window cover the way of the CHALLENGE to the guest and of the answer back, each bounded by 5 s on the edge there *(proposal there)*. If none has arrived at 130,000 ms, then the host sends CANCEL `no answer in time`, and its game ends as `over`, `not-started`, detail `no-answer`. The host's view counts down to the guest's end, 120,000 ms after `sent`.
6. **Suspended games end first.** Before a side sends a CHALLENGE or an ACCEPT, it ends a suspended game as `left` ([Ending a game](#ending-a-game)). P6 asks the player before.
7. **Answer.** When the guest's player presses "Accept" (owner decision R2), the guest sends ACCEPT and enters `starting`. If it has an outgoing challenge of its own, it first sends CANCEL `withdrawn` for that one. For an outgoing challenge of three people it sends that CANCEL to both guests. After the withdrawal, the slot check of rule 2 runs again. When the guest's player declines, the guest sends DECLINE `the player declined` and removes the challenge. When a DECLINE arrives within the answer window, the host's game ends as `not-started` with the detail of its reason: `declined`, `busy` or `unsupported`.
8. **Late answers and cancels.** If an ACCEPT arrives for a challenge that is no longer pending, then the host answers CANCEL `no answer in time`. The host ignores a DECLINE for a challenge that is no longer pending. If a CANCEL arrives for a game in `starting`, then that game ends as `not-started`, detail `opponent-cancelled`.
9. **Glare.** A CHALLENGE can arrive from the contact to which this side has an outgoing challenge pending. Then the side whose fingerprint is smaller, compared byte by byte, keeps its own challenge and drops the peer's. The other side sends CANCEL `withdrawn` for its own challenge, ends its own game as `not-started`, detail `crossed`, and treats the peer's as incoming (ADR 0006, "Roles and glare"). The rule is the same for every pair of kinds: two new games, two continued games, or one of each. The yielding side never accepts by itself: its player sees the kept challenge with its kind and start position, next to the note that the two challenges crossed, and decides.
10. **Start window.** A game is started when this side has accepted the peer's first HELLO ([Session protocol](#session-protocol)). If that has not happened 300,000 ms after the ACCEPT left (guest) or arrived (host), then the side sends CANCEL `the game could not start`, and its game ends as `not-started`, detail `start-failed`.
11. **Need.** A side holds `Online.need('game')` from the CHALLENGE or ACCEPT that it sends, or from `resume()`, until its game is `over` or suspended.
12. **One channel ID.** Every app signal that a P5 instance sends to a contact carries that instance's channel ID for the contact in the blob's `sessionId` field. That field never holds a game ID, a session ID or any other value that a peer chose ([Obligation of the security argument](#obligation-of-the-security-argument)). A side sends app signals to one contact one at a time: it awaits each `sendAppSignal` before the next, so P4's sequence numbers arrive in order.
13. **A continued start position.** Before the host sends a continued CHALLENGE, it checks the start position with `checkPosition` of the app shell ([API for P6](#api-for-p6)), which replays the moves with the engine under the variant; only `playable` goes out, and `challenge()` returns `unsupported` otherwise. The guest treats the start position of a received CHALLENGE as input from a peer that may be hostile: after the rate stamp of rule 3 and `ensureVariant`, it calls `checkPosition` with the received moves. `illegal`, a history that the engine rejects, and `finished`, a position with an outcome, both give DECLINE `unsupported` and no prompt. Only a `playable` position reaches the view. The game then starts from exactly these moves on both sides ([Session protocol](#session-protocol), step 2).

Origin: ADR 0006, "Signalling blobs", type table, row `0x10` to `0x1F`: "app messages before the DataChannel, among them the challenge and its acceptance … defined by P5". ADR 0006, "Roles and glare" and "Presence confirmation". ADR 0007, "W-RELAY and W-RELAY-BUSY": the app "tells the other player through an app message that the game did not start". The computed task of 2026-12-10: challenge, accept, decline, cancel, timeouts. Owner decisions of 2026-12-10: R2 (the button "Accept"), R3 (the window counts from the arrival), R5 (new or continued, with the position, in the CHALLENGE). The layouts, rules 2 to 13, the 10,000 ms of rule 5, the detail `crossed` and the numbers marked *(proposal)* in [Bounds and timeouts](#bounds-and-timeouts) are this spec.
Rationale: an app signal can be lost, for example on `no_peer` or a dropped connection. It can also be replayed after a reload within the 300 s skew window (P4 spec, "Signalling acceptance", Limits). So the game ID identifies each message, and a timer ends each wait. Fixed lengths and enumerated bytes leave a parser no case to guess. Counting from the arrival gives the guest's player the full 120 s also when the CHALLENGE was slow on its way, and the host's extra 10 s keep the host from cancelling a challenge that the guest may still answer. A continued position is moves, not a board, so the guest can rebuild it only by replaying it with its own rules; a peer that sends an illegal or finished history gets a decline instead of a game that the guest's engine would refuse later. The rate stamp before the replay bounds the work that a peer can cause: one replay of at most 249 moves per contact and 10,000 ms.
Limits: after a reload of the guest, a replayed CHALLENGE younger than 300 s can show a prompt again; if the player accepts it, rule 8 ends it. The 120 s, the 130 s and the 300 s are measured on each side's own clock. An answer that the guest sends in its last seconds and that takes more than 10 s to reach the host gets the CANCEL of rule 8.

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
2. When the peer's HELLO arrives, the side checks it against its game: the same game ID, a role opposite to its own, the same host seat and the same variant. If any field differs, then it answers REJECT `mismatch` and ends the game with `desync`. If the game is not stored yet, a HELLO that passes starts it: the side stores the game ([Storage](#storage)) and puts its start position on the board, with `controller.newGame({ seats, variant })` for a new game and `controller.loadGame(start, { seats, variant })` for a continued one. The start position is the one of the CHALLENGE that the guest accepted and the host sent; the merge of step 3 then finds both histories equal.
3. When the peer's SYNC arrives, the side merges ([Merge of histories](#merge-of-histories)) and sends ACK with the length of its history after the merge.
4. When the peer's ACK arrives, its n must equal the length of the side's history after the merge. If it differs, then the side answers REJECT `protocol` and ends the game with `desync`. With a matching ACK the game is `playing`.
5. If steps 1 to 4 have not finished 15,000 ms after the session became `open`, then the side closes the session with `close('normal')`. The game goes to `waiting-for-opponent` with the cause `lost`. If the peer's first HELLO has not passed yet, the game stays `starting` instead. In a game of three people the window of a link can pause while a side holds a SYNC before its start, for at most `START_WINDOW_MS`, 300,000 ms, on the peer's side ([help spec](2026-12-14-online-help-and-three-players.spec.md#merge-with-two-peers), item "The sync window") *(proposal)*. Every other missing ACK still closes the session at 15,000 ms.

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

A move is allowed while P4 reports `interrupted`, that is, while an ICE restart repairs the path (owner decision R7). The side sends the MOVE on the same session, because `send` works during a restart and the DataChannel delivers the message once the path is back (P4 spec, "Interruptions and ICE restarts", bullet "Sending during a restart"). The timer of `unconfirmed` runs as for any MOVE. If the restart fails and the session ends with `lost`, the move is already stored, and the SYNC of the next session carries it.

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

Origin: ADR 0006, "Threats and how the design answers them", row "Malicious contact": "Strict parsers with exact lengths, fail-closed handling, moves validated by `GameController.play()`". The computed task of 2026-12-10: "the receiver validates every move through `GameController.play` and answers a defined error; the sender never trusts the peer". Moves during an ICE restart: owner decision R7 of 2026-12-10. The table and the 10,000 ms are this spec.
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
| the local player leaves during `challenging` or `starting`: `leave()`, "Go offline", a new game | CANCEL `withdrawn` | `over`, `not-started`, detail `cancelled`; no `end`, because the controller holds no game of P5 yet | an incoming challenge disappears (rule 5 of [Rules of the invitation](#rules-of-the-invitation)); a game in `starting` ends as `over`, `not-started`, detail `opponent-cancelled` (rule 8) |
| the local player leaves from `syncing` on: `leave()`, "Go offline", "End game", a new game | LEAVE and `close('player-left')` if a session is open; END `left` | `over`, `left`; `end({ kind: 'stopped' })` | `over`, `opponent-left` |
| this side's engine or store fails | LEAVE if a session is open; END `left` | `over`, `local-error`; `end({ kind: 'stopped' })` | `over`, `opponent-left` |
| this side detects a violation or a conflict | REJECT with its code if a session is open; END `desync` | `over`, `desync` with the detail; `end({ kind: 'stopped' })` | `over`, `desync`, detail `peer-reported` |
| the local player takes back a move (`undo()`, owner decision R15 of 2026-12-18) | END `undone` with the history after the take-back; no game message; `close('normal')` | `over`, `undone`, `undoPly` k; `end({ kind: 'stopped' })`; the stored moves stay | `over`, `opponent-undid` after the merge of the END ([help spec, Part G](2026-12-14-online-help-and-three-players.spec.md#part-g-taking-back-a-move-in-an-online-game)) |

- **Receiving RESIGN and LEAVE.** A RESIGN or LEAVE is accepted when its ply is L or L − 1; L − 1 occurs when a local move is in flight. Another ply is a protocol violation, which ends the game with `desync`. A close record with the reason `player-left` counts as LEAVE. A session that ends with `lost`, `failed` or `glare`, or with a close record of another reason, never ends the game ([Sessions and reconnect](#sessions-and-reconnect)).
- **Sending END.** A side whose stored game becomes `over` sends one END app signal. It does so also after RESIGN, LEAVE or REJECT on the session, because a game message can be lost when the path breaks. The END carries the sender's whole history. A game that ends as `not-started` sends CANCEL instead, as [Rules of the invitation](#rules-of-the-invitation) say.
- **Receiving END.** If the receiver's loaded game is `starting`, then it ends as `not-started`, detail `opponent-cancelled`. If the loaded game is in a later phase and not `over`, the receiver first merges END's history ([Merge of histories](#merge-of-histories)) and then applies the kind. For `finished`, its controller must report a board outcome after the merge; if it does not, then the receiver ends its game with `desync`, detail `rules`. A receiver ignores END for a game that is `over`, suspended or unknown.
- **END as a reply.** A side whose stored game is `over` answers each START or RETRY of that game with one END, at most one per contact in 10,000 ms. The kind follows the stored reason: `resigned` gives resigned, `left` and `local-error` give left, `desync` gives desync, `board` gives finished. A record with `opponent-resigned` or `opponent-left` gets no reply, because the peer itself ended that game. Since R15, `undone` gives END `undone` with the stored moves cut to `undoPly`, and `opponent-undid` gets no reply in a game of two ([help spec, Part G](2026-12-14-online-help-and-three-players.spec.md#part-g-taking-back-a-move-in-an-online-game), "What a receiver does", rule 6).
- **Closing.** After its game is `over`, a side closes the session within 5,000 ms, with `close('player-left')` after LEAVE and `close('normal')` otherwise, and releases its `game` need.
- **`leave()`** resolves when its LEAVE and END, or its CANCEL, have been handed to P4, or after 1,000 ms, whichever comes first. P6 can then call `leaveOnline()`.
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
- The board comes back from the game address (owner decision R5). The address of a live game holds its moves and variant ([Game URL and continuing a position](#game-url-and-continuing-a-position)), so the reloaded page shows that position as it shows any link: with the dialog "Continue this game?", which asks how to go on. The page cannot tell from the address that the game was an online game. While the online mode is on, the dialog therefore adds the line "Was this an online game? Go online to resume it." The page reads no online data and connects nothing for that line.
- When a P5 instance starts in a leader tab, it lists the stored game with the status `running` as a suspended game. It loads none, connects nothing for it and sends nothing for it.
- A P5 instance exists only in an activated tab, so the player sees a suspended game only after "Go online". When the player clicks "Resume", P6 calls `resume(gameId)` from that click handler. The side calls `ensureVariant`, loads the stored history with `controller.loadGame(history, { seats, variant })`, which checks it with the engine, and enters `waiting-for-opponent` with `auto: true`. The host then makes an attempt; the guest sends RETRY. The board then shows the stored history, and the address follows it, also when the address of the reloaded page held a shorter history.
- A START, RETRY or END for a suspended game is ignored.
- Only the leader tab runs online games (P4 spec, "One connection per installation"). In a follower tab the P5 instance is inert. Its view says `active: false`, it sends nothing, and every method except `view`, `subscribe`, `listGames` and `shutdown` does nothing or rejects. When a tab stops being the leader, for example after `takeOver()` in another tab, its loaded game stops at once, and the new leader tab shows it as suspended.
- "Go offline", turning the online mode off and "Delete all online data" end a loaded game as [Ending a game](#ending-a-game) says for a leave: as `not-started`, detail `cancelled`, during `challenging` or `starting`, and as `left` from `syncing` on. P6 calls `leave()` first and `shutdown()` of the P5 instance next. Then it calls `leaveOnline()`; for turning the online mode off also `optOut()`, and for "Delete all online data" `deleteAllOnlineData()`.
- If the consent ends in another tab, the store refuses the final write (P2 spec, "Before consent"). The record stays `running` and appears as suspended after the next consent and "Go online".

Origin: owner decision D8, and the owner rule of the computed task of 2026-12-10: "leaving online mid-game: the game continues as a finished online game, no auto-reconnect after a reload". Owner decision R5 of 2026-12-10: after a reload the board returns from the URL, and resuming the connection still needs the click. The P4 spec, "Failure modes", rows "The leader tab closes during a game" and "The page reloads", and its manual tests M4, M5 and M7, in which a new session of P5 resumes the game. The suspended state, the line in the dialog and the order of calls are this spec.
Rationale: a reload is often not the player's choice, because phones discard background tabs. The address brings the position back at once, before any click; keeping the record lets the player resume with one click, while nothing connects without that click. An explicit leave is the player's choice, so it ends the game for good, and the peer learns it.
Limits: while the player has not resumed, the peer waits, and its automatic attempts end after 10 minutes. The dialog after a reload offers the continuations of any link too; a player who chooses one of them starts a new game and leaves the suspended game as it is.

## What each side sees

### Phases

```mermaid
stateDiagram-v2
  state "waiting-for-opponent" as waiting
  [*] --> challenging: the host sends CHALLENGE
  [*] --> starting: the guest's player accepts
  [*] --> suspended: a stored running game after a page load or a leader change
  challenging --> starting: ACCEPT arrives
  challenging --> over: DECLINE, 130 s without an answer, cancelChallenge(), leave(), crossed challenges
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
  incoming: {                             // at most one per contact; only challenges whose start position passed rule 13
    contactId: string; gameId: string; variant: OnlineVariant; hostSeat: Side;
    kind: 'new' | 'continued'; start: readonly number[];  // the start position; empty for a new game
    arrivedAt: number; answerBy: number;                  // answerBy = arrivedAt + 120,000 (rule 5)
  }[];
  game: GameView | null;                  // the loaded game
  suspended: { contactId: string; gameId: string; updatedAt: number }[];
}
interface GameBase {
  contactId: string; gameId: string; role: 'host' | 'guest'; variant: OnlineVariant; localSeat: Side;
  kind: 'new' | 'continued'; startPly: number;            // startPly 0 for a new game
}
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
  | 'declined' | 'busy' | 'unsupported' | 'no-answer' | 'cancelled' | 'opponent-cancelled' | 'start-failed' | 'crossed'; // not-started
```

Since R15 of 2026-12-18, `OverReason` also holds `undone` and `opponent-undid`, and `over` carries `undoPly` ([help spec, Part G](2026-12-14-online-help-and-three-players.spec.md#part-g-taking-back-a-move-in-an-online-game), "Reasons, view and storage"). The board result of a game that is `over` with `board` or `resigned` stands in `GameState.outcome` of the controller. No field carries a name, a key, a token, a session ID, a channel ID, SDP text, a candidate or an address. P6 takes the contact's name from the store. The field `start` of an incoming challenge holds moves that the engine accepted (rule 13); P6 draws the board of that position from them and shows the ply as a number.

### Events and the view on both sides

| Event | This side | The other side |
|---|---|---|
| the peer's app has not confirmed a move for 10,000 ms | `playing`, `unconfirmed: true` | — |
| P4 reports `interrupted` (an ICE restart) | `playing`, `interrupted: true`; the local player may move, and the MOVE goes out on the same session (R7) | the same, if its path broke too; a MOVE of the peer arrives when the path is back |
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

P6 owns the final wording, the keys under `online.game.` and the layout. `[name]` is the contact's name from the store, rendered as text. The texts name a seat by its turn, as the start dialog does ("Yes, I begin", "No, the engine begins", keys `start_yes` and `start_no` of `web/src/i18n/en.json` and `de.json`). They never name a seat by a colour, because the app gives the colour to the person and not to the seat ([web UI, Board and play screen for three seats](../web-ui.md#board-and-play-screen-for-three-seats), table "Which seat gets which marble", row "two players": "the person amber"). `seatViews` in `web/src/ui/seat-view.ts` stays unchanged for P5 and counts a `remote` seat as no person. So on each side of an online game, the local player's marbles are amber and the peer's are blue, on either seat. Against the engine the person is amber. With two players on this device, seat 0 is amber and seat 1 blue. `[who begins]` is "You begin." or "[name] begins.", in German „Du beginnst." or „[name] beginnt."; `[who moves next]` is "You move next." or "[name] moves next.", in German „Du bist als Nächstes am Zug." or „[name] ist als Nächstes am Zug.". `[k]` is the start ply, the word "ply" as in the dialog "Continue this game?" (key `link_info`). The connection line and its "Reconnect" come from W-WAIT and W-ENDED of ADR 0007. The answer button of a challenge says "Accept", in German "Annehmen" (owner decision R2).

| Phase, reason or detail | English | German |
|---|---|---|
| `challenging`, new game | You challenged [name] to a new game. Waiting for the answer. The challenge ends in [n] seconds. | Du hast [name] zu einem neuen Spiel herausgefordert. Warte auf die Antwort. Die Herausforderung endet in [n] Sekunden. |
| `challenging`, continued game | You challenged [name] to continue a game from ply [k]. Waiting for the answer. The challenge ends in [n] seconds. | Du hast [name] herausgefordert, ein Spiel ab Halbzug [k] fortzusetzen. Warte auf die Antwort. Die Herausforderung endet in [n] Sekunden. |
| incoming challenge, new game | [name] challenges you to a new game. [who begins] The challenge ends in [n] seconds. [Accept] [Decline] | [name] fordert dich zu einem neuen Spiel heraus. [who begins] Die Herausforderung endet in [n] Sekunden. [Annehmen] [Ablehnen] |
| incoming challenge, continued game; the board of the start position stands above the text | [name] challenges you to continue a game from ply [k], shown above. This is not a new game. [who moves next] The challenge ends in [n] seconds. [Accept] [Decline] | [name] fordert dich heraus, ein Spiel ab Halbzug [k] fortzusetzen, wie oben gezeigt. Das ist kein neues Spiel. [who moves next] Die Herausforderung endet in [n] Sekunden. [Annehmen] [Ablehnen] |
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
| `not-started`, `crossed` | You and [name] challenged each other at the same time. Your challenge was withdrawn; you can answer [name]'s challenge. | Du und [name] habt euch gleichzeitig herausgefordert. Deine Herausforderung wurde zurückgezogen; du kannst die von [name] beantworten. |
| confirmation before "Go offline" or a new game, during `challenging` or `starting` | This cancels your game with [name] before it starts. | Damit sagst du dein Spiel mit [name] ab, bevor es beginnt. |
| confirmation before "Go offline", "End game" or a new game, from `syncing` on | This ends your game with [name]. [name] sees that you left. | Damit endet dein Spiel mit [name]. [name] sieht, dass du gegangen bist. |
| line in "Continue this game?" after a reload, while the online mode is on | Was this an online game? Go online to resume it. | War das ein Online-Spiel? Geh online, um es fortzusetzen. |
| line on the play screen during a live game, where the advantage strip stands, below the help level AI (replaces the R9 line "Hints and analysis are off while you play against a person …") | In an online game, the advantage bar and "Explain this position" count as AI help. They appear at "With evaluation", and the other players then see "AI help". | In einem Online-Spiel zählen der Vorteilsbalken und „Diese Stellung erklären“ als KI-Hilfe. Sie erscheinen bei „Mit Bewertung“, und die anderen sehen dann „KI-Hilfe“. |
| line above the list of finished games | Finished games stay on this device for 90 days, at most 200. If the device runs short of storage, the oldest go first. | Beendete Spiele bleiben 90 Tage auf diesem Gerät, höchstens 200. Wird der Speicher knapp, gehen die ältesten zuerst. |
| buttons of a finished game in the list | [Open] [Copy link] [Delete] | [Öffnen] [Link kopieren] [Löschen] |
| button below the list | [Delete all finished games] | [Alle beendeten Spiele löschen] |
| a finished game that could not be stored | This game could not be saved on this device. Copy its link to keep it. [Copy link] | Dieses Spiel konnte auf diesem Gerät nicht gespeichert werden. Kopiere den Link, um es zu behalten. [Link kopieren] |

Origin: the computed task of 2026-12-10: observable states (waiting-for-opponent with a reconnect option, opponent-left, desync, game-over reasons) and German and English texts everywhere. ADR 0007, rows S9, S10, S17 and S18, and texts W-WAIT, W-ENDED and W-RELAY-BUSY. Owner decisions D10 and D11, and of 2026-12-10 R2 ("Accept"), R5 (new or continued, with the position and the move number), R8 (the saved games) and R9 (the hints; replaced by R10 on 2026-12-14). The line where the advantage strip stands comes from the help spec, "Draft texts for P6", for R10 and R12. The view type and the other draft texts are this spec.
Rationale: one phase and one reason per situation lets P6 map each to exactly one text, and no state carries data that a screenshot must not show.
Limits: the drafts were not measured for reading level and had no hallway test (ADR 0007, row B7).

## Interplay with the offline default and the app shell

| Item | Stored? | Where |
|---|---|---|
| the game record of [Storage](#storage), with every move | yes, until the player deletes it, a bound of [Retention of saved games](#retention-of-saved-games) removes it, or "Delete all online data" deletes the database | object store `games` of the database `marble-lantern-online` |
| the moves and the variant of the loaded game | yes | the game address, in one browser history entry per online game ([Game URL and continuing a position](#game-url-and-continuing-a-position)) |
| the contact, its name, the game ID, the seats, any key or address | not in the address | the record holds the contact ID and name; the rest stays in memory or nowhere |
| incoming and outgoing challenges, declined and expired ones | no | memory of the P5 instance |
| game IDs of challenges that never started a game | no | — |
| session IDs, channel IDs, the `directOnce` choice of a game | no | memory |
| that a tab was online, or should resume a game | no | — (D8) |
| skill measurements of the local player's online moves | no | the skill tracker is paused |
| the start dialog's stored choice (`web/src/app/start-choice.ts`) and the guide level | unchanged by an online game | `localStorage`, as before |

The app shell follows these rules; P6 wires them, and P5 states them:

1. While a game of P5 is loaded and not `over`, from `challenging` to `waiting-for-opponent`, only P5 changes the controller's game. The board's moves go to `playLocal`, not to `controller.play`. The app offers no swap, which the controller rejects, and no engine level. It offered no undo either until owner decision R15 of 2026-12-18; since then the online action bar has its own Undo, which calls `undo()` of the online game and ends it ([help spec, Part G](2026-12-14-online-help-and-three-players.spec.md#part-g-taking-back-a-move-in-an-online-game)), while the controller's `undo()` still rejects. "New game" first asks the player and then calls `leave()`.
2. When a game of P5 loads, the app shell adds one history entry with the address of the online game (`pushState`), and after each move it replaces that entry's address (`replaceState`). An online game therefore has one history entry, not one per move. While the game is live, Back and Forward do not change the loaded game: the app shell brings the browser back to the game's entry; P6 chooses how. After the game is `over`, its entry keeps the whole history, and Back and Forward work as in a local game.
3. The skill tracker is paused from the load of an online game until the player starts an offline game (`SkillTracker.pause`, `web/src/skill/tracker.ts`). A continuation against the engine is an offline game; the tracker starts at its start ply, as for any link (`tracker.startAt` in `web/src/app/App.tsx`).
4. A game that is `over` stays on the board as a finished online game until the player starts another game. It never becomes an offline game against the engine by itself; the player continues it only through [Continuing a position](#continuing-a-position).
5. The rule of [Hints and analysis](#hints-and-analysis) holds.
6. While a game of P5 is live, a game address that is not the app's own history entry changes nothing: a pasted link, "Open" of a finished game, a broken link or a three-player link with `s`. The app shell opens no dialog, loads nothing, writes the live game's address back with `replaceState` and shows the play screen. After the game is `over`, the same address opens "Continue this game?" (since commit `2f71495` of 2026-12-16; the owner has not confirmed this reading of rule 1, [UI spec](2026-12-15-online-ui.spec.md), open question 19).
7. A move of the online game writes its address only while the play screen shows. While the player reads another screen of the app, such as the Online tab or the privacy notice, a move leaves that screen's entry alone, and the way back to the play screen writes the game's address again (since commit `2f71495` of 2026-12-16).

Origin: owner decision D8, and the owner rule of the computed task of 2026-12-10: "the game URL or stored state: say what is stored and what is not". Owner decision R4 of 2026-12-10: online games are also encoded in the game URL. ADR 0007, "Controls", row "Delete all online data": it deletes "the online games of D16". ADR 0007, "Data inventory", row D16. The P2 spec, "Non-goals": P5 keeps its games in the online database, so that "Delete all online data" deletes them. The table and rules 1 to 5 are this spec; rules 6 and 7 are decisions of the fixes of 2026-12-16.
Rationale: Back and Forward call `loadGame` on the controller (`travel` in `web/src/app/App.tsx`, read on 2026-12-10). An entry per move would let Back put an earlier position of a live game on the board, a takeback that the peer never agreed to; one entry keeps the address current for a reload and for "Copy link" without that risk.
Limits: the browser keeps the address of an online game in its session history and, where the player syncs it, in the synced history; "Delete all online data" cannot remove it there. ADR 0007 says so to the player. The address holds no identity, so it shows the moves of a game but not who played them.

## Game URL and continuing a position

### The address of an online game

The address of an online game is the address of a two-player game whose seating it does not say:

```text
#g=v1.<history>[&j=long][&c=pass|open][&t=5]
```

- `<history>` is every move of the game from the start position of the board, the moves of a continued game's start position included, packed as for any link ([web UI, Game URL](../web-ui.md#game-url)).
- `j`, `c` and `t` give the variant as for a local link. An online game has two players and first-winner ranking, so `p`, `s` and `r` never occur.
- `h` and `l` never occur: an online game has no engine, and the side that this player plays is not part of the game. The seat kind `remote` has no letter ([The remote seat](#the-remote-seat)).
- No other field exists: no game ID, no contact, no name, no key, no token, no address.

A two-player game with two human seats on one device (hot seat, `hotSeat(variant)` in `web/src/game/setup.ts`) writes the same form, because it has no engine either. Its history follows the hot-seat rule of the web UI: one entry per move.

A two-player link without `h` always opens the dialog "Continue this game?", in every variant, also when the address was written by this tab before a reload. A link with `h` keeps its behaviour: a variant link continues at once, a link of the default variant opens the dialog ([web UI, Start dialog](../web-ui.md#start-dialog)).

### Continuing a position

A continuation starts a new game from a position of a source. It answers the questions "what would you have done?", "how could I have won?" and "which strategy would have been good here?" (owner decision R4).

| Part | Rule |
|---|---|
| Source | the history H and the variant V of a game link, of the game on the board (a local game, a live game, a finished online game) or of a saved game |
| Move number | the player chooses the start ply k, from 0 to the length of H, with a control that steps through the plies of H and shows each position. The default is the length of H; if that position has an outcome, the default is one less. A position with an outcome cannot be chosen |
| Variant | always V; the dialog shows it and offers no other, because the moves of H may be illegal under another variant |
| Seats | one of: against the engine as the side on move, against the engine as the other side, two players on this device, or a challenge to a contact in which the player is the host and chooses whether to play the side on move or the other side. Against the engine, the engine of the session plays the other seat at the level of the dialog. The marbles follow `seatViews`, as [Draft texts for P6](#draft-texts-for-p6) says |
| Result, local | a new local game: `controller.loadGame(H[0..k), setup)`, and a new history entry with the address of that game. Against the engine the address carries `h` and `l`; for two players on this device it carries neither |
| Result, online | a challenge: kind new for k = 0, kind continued for k ≥ 1 with the start position H[0..k) ([App signals](#app-signals)). The game starts only when the contact accepts |
| The source | stays unchanged. A link keeps its history entry. A saved game keeps its record and its end. A suspended game stays suspended; only a challenge or an acceptance ends it first as `left`, after P6 has asked (rule 6 of [Rules of the invitation](#rules-of-the-invitation)) |
| From a live game | the continuation opens in a new browser tab, with the address of the live game cut to the chosen ply. The live game stays loaded and connected in its own tab. The new tab starts offline (D8) and shows the dialog of the link. A challenge from there needs that tab to go online, which takes the connection over and stops the live game in the first tab as a suspended game (ADR 0007, row S16) |

The dialog "Continue this game?" of the web UI is the place for every continuation. It keeps its information lines and its buttons and adds the step control, "Two players on this device" and "Challenge a contact". It shows "Challenge a contact" only while the online mode is on; in a tab that is offline, the contact list there offers "Go online" first (D8).

| Element | English | German |
|---|---|---|
| title, when a link or a position opens the dialog | Continue this game? | Dieses Spiel fortsetzen? |
| step control | Ply [k] of [n] [Back] [Forward] | Halbzug [k] von [n] [Zurück] [Vor] |
| two buttons against the engine, the existing keys `link_as_mover` and `link_as_other` | Continue as the side on move; Continue as the other side | Als die Seite am Zug weiterspielen; Als die andere Seite weiterspielen |
| button | Two players on this device | Zu zweit an diesem Gerät |
| button | Challenge a contact | Einen Kontakt herausfordern |
| button on the play screen and on a saved game | Continue from here | Ab hier weiterspielen |

The texts that exist already, `link_title`, `link_info`, `link_as_mover`, `link_as_other`, `link_as_hint`, `link_new` and `link_keep`, stay; `link_as_mover` and `link_as_other` are the two buttons against the engine.

Origin: owner decision R4 of 2026-12-10: "online games are ALSO encoded in the game URL (the board is the move history); the player can at any time continue ANY position (a running, paused or finished online game, a link) with different seating: as the other side, against another network player (a challenge), or against an AI opponent"; "a game URL never contains an identity, key or address; the seat 'remote' is not written into a URL: opening a link asks how to continue". Owner decision R5: a challenge says whether the game is new or continued. The address form, the dialog, the step control, the new tab for a live game and the hot seat for two players are this spec.
Rationale: a link without seats cannot claim that the person who opens it is one of the players, so the app asks; the same address therefore serves a reload, a shared link and a lesson. A continuation copies moves and never writes into its source, so no continuation can change a game that a contact also holds. A new tab keeps the live game's connection and board as they are, because a tab has one controller and one loaded game.
Limits: an installed app on a phone may open the new tab in the system browser instead of the app window; P6 checks this on the devices of the manual tests. The dialog after a reload of a live game offers the continuations of a link and cannot know who played; the line of [Reload, other tabs and suspended games](#reload-other-tabs-and-suspended-games) points to "Go online". The step control works on moves, so a continuation from an earlier ply loses nothing of the source but also carries no comment or time.

## Hints and analysis

During a live game both players may use move help, and each co-player sees which help a player uses (owner decisions R10 and R12 of 2026-12-14). The [help spec](2026-12-14-online-help-and-three-players.spec.md#help-levels) owns the details; this section states the rule as it applies to a game of two players. Until 2026-12-14 the rule was R9: no engine work for either player during a live game, with a line in place of the hidden features. R9 is history: replaced by R10 on 2026-12-14.

| Feature (web UI) | During a live game | Help level | In a finished game and in a continuation |
|---|---|---|---|
| The guide level "Off" ([web UI, Guide levels](../web-ui.md#guide-levels)) | as stored | none | as stored |
| The guide level "Targets" | as stored: the legal targets of the selected piece, which need no engine | targets | as stored |
| The guide levels "With evaluation" and "With net hints" ([Net hints](../web-ui.md#net-hints)) | as stored | AI | as stored |
| The advantage strip ([web UI, Advantage strip](../web-ui.md#advantage-strip)) | only at the help level AI; below it, one line in its place ([Draft texts for P6](#draft-texts-for-p6)) | AI | shown |
| The card "Explain this position" and the live figures of the about pages ([web UI](../web-ui.md#explain-this-position-and-live-figures)) | only at the help level AI; below it, no snapshot of the live game reaches the about pages | AI | shown |
| "Continue from here" ([Continuing a position](#continuing-a-position)) | allowed; it opens a new tab with all analysis | AI from the click until the player's next move | — |
| The distance of the result ([web UI](../web-ui.md#distance-of-the-result)) | does not arise | — | shown when the game has ended with a win |

- **The help level** follows from the guide level on the play screen: `helpLevelOf(guide, netAvailable)` in `web/src/game/hints-policy.ts` maps `none` to `none`, `targets` to `targets`, and `eval` and `net` to `ai`.
- **Engine output:** `engineOutputAllowed(onlineGame, level)` in the same file allows the advantage strip, the explain card and the snapshot of the about pages always outside a live game, and in a live game only at the level `ai`.
- **Disclosure.** P6 reports the level with `setHelpLevel(level)` of the P5 instance, at every change and when the play screen mounts; the promise resolves after a raise is stored, and engine output may appear only then. `continueFromHere()` puts `ai` in force until the player's next local move. The level goes to the co-player in the game message HELP of the help spec and with each session's HELLO, and every MOVE, SYNC and END carries the level of each move (the help spec, "The level of a move" and "Messages").
- The rule holds from the phase `starting` until the phase `over`, also in `waiting-for-opponent` and while a move is unconfirmed (`LIVE_PHASES`).
- The app changes no stored setting for it: the player chooses the guide level in the card "Move guides", as offline.

Origin: owner decisions R10 (move help is allowed in online games) and R12 (the other players see which help a player uses: none, targets or AI) of 2026-12-14. That R10 replaces R9 is an inference of the help spec, because R9 forbade the help that R10 allows. The mapping, the strip rule and the rule for "Continue from here" are proposals of the help spec (its open questions 2, 3 and 5); the code of step 1 builds them (`web/src/game/hints-policy.ts`; `setHelpLevel` and `continueFromHere` in `web/src/online/game/runner.ts`, read on 2026-12-15).
Rationale: a level that follows from the screen cannot drift from it, so the app cannot show an evaluation while it reports `none`. The co-player learns what help the player had, instead of a rule that forbade help the address already made one click away.
Limits: the level is self-reported and describes this app only. The address holds the moves, so a player can analyse a live game in another tab or in another app without a report ([Non-goals](#non-goals)); "Continue from here" counts only for the tab that the live game opens.

## Storage

Migration step 2 of the database `marble-lantern-online` (P2 spec, "Migrations and versions") creates the object store `games` with the key path `id` and the index `byContact` on `contactId`, not unique. It uses only synchronous IndexedDB calls, as step 1 does, creates no record and changes no record of step 1. The database version becomes 2. A tab with the code of version 1 closes its connection on `versionchange`, and an older app that meets version 2 reports `too-new` and deletes nothing (P2 spec, "Migrations and versions"). A record whose `contactId` is `null` has no entry in `byContact`, because `null` is no valid IndexedDB key.

```ts
// web/src/online/contacts/records.ts
export interface OnlineGameRecord {
  id: string;              // base64url(gameId), 22 characters
  contactId: string | null;// the opponent's contact ID, 43 characters, while the contact exists; null after the contact
                           // was deleted with "Keep the games", and after a reset of the identity
  label: string;           // the contact's name at the last write, non-empty; shown when the contact is gone
  role: 'host' | 'guest';
  hostSeat: 0 | 1;
  variant: OnlineVariant;  // { jump: 'adjacent' | 'long'; rows: 4 | 5; camps: 'closed' | 'pass-through' | 'open' }
  kind: 'new' | 'continued';
  startPly: number;        // 0 for a new game; k, 1 ≤ k ≤ moveLimit − 1, for a continued one
  moves: string;           // encodeMoves(history): every move, the start position included; '' for no move
  status: 'running' | 'over';
  end: { reason: 'board' | 'resigned' | 'opponent-resigned' | 'left' | 'opponent-left' | 'desync' | 'local-error'; at: number } | null;
  createdAt: number;       // Unix ms when this side accepted the peer's first HELLO
  updatedAt: number;       // Unix ms of the last write
}
// web/src/online/contacts/store.ts, implemented by ContactsStore
export interface GameStorePort {
  getGame(id: string): Promise<OnlineGameRecord | null>;
  listGames(): Promise<OnlineGameRecord[]>;                      // valid records, newest updatedAt first
  putGame(record: OnlineGameRecord): Promise<'stored' | 'refused' | 'quota'>;
  deleteGame(id: string): Promise<void>;                         // refuses a running game
  deleteAllGames(): Promise<void>;                               // every record that is over; never a running one
  sweepGames(now: number, estimate: (() => Promise<{ usage?: number; quota?: number }>) | null): Promise<number>;
                                                                 // retention; estimate is navigator.storage.estimate where it exists;
                                                                 // returns how many records it deleted
}
```

- **Forward only.** `putGame` stores a record with a new `id` only while no other record is `running`, or when the new record is `over`. It replaces a stored record only while the stored one is `running`, the new `moves` equal or extend the stored `moves`, and `id`, `role`, `hostSeat`, `variant`, `kind`, `startPly` and `createdAt` stay the same. A record that is `over` never changes again, except by `deleteGame`, `deleteAllGames`, the sweep, and the transactions "Contact deletion" and "Reset of the identity" of the P2 spec, which may set its `contactId` to `null`. Every other write returns `refused`. If a write of the loaded game is refused, then the P5 instance stops the game and lists it as suspended.
- **Take-back (R15 of 2026-12-18).** `end.reason` also holds `undone` and `opponent-undid`, and `end.undoPly` is an integer for these two reasons only; the validation on load follows [help spec, Part G](2026-12-14-online-help-and-three-players.spec.md#part-g-taking-back-a-move-in-an-online-game), "Reasons, view and storage".
- **Bounds.** At most one record is `running`. The saved games follow [Retention of saved games](#retention-of-saved-games).
- **Validation on load.** A record is valid only if every field has its type and range, `id` decodes to 16 bytes, `label` is a non-empty string, `kind` and `startPly` agree (`new` with 0, `continued` with 1 to `moveLimit` − 1), and `moves` decodes with `decodeMoves` within `moveLimit` of its variant to at least `startPly` moves. The store skips an invalid record and reports how many it skipped, as it does for contacts (P2 spec, "Validation on load"). `loadGame` checks at `resume()` whether the history is legal; an illegal stored history ends the game as `local-error`.
- **Transactions of the P2 spec that change.** "Contact deletion" asks the caller whether the contact's records go too: with `games: 'delete'` it deletes them (index `byContact`), with `games: 'keep'` it sets their `contactId` to `null` and keeps the moves, the end and the `label`. "Reset of the identity" sets every `contactId` to `null` and every `running` record to `over` with the reason `left`, and keeps all records; ADR 0007, "Controls", row "Reset online identity", keeps "the stored games". "Delete all online data" deletes the whole database and so every record.
- **Deleting a contact (owner decision R6).** Before P6 deletes a contact, it asks the player each time whether the games with that contact are deleted too, and it preselects "Keep the games" (ADR 0007, "Controls", row "Delete contact"). If the loaded game is a live game with that contact, P6 first calls `leave()`, so the game ends as [Ending a game](#ending-a-game) says for a leave, and the peer learns it. The rule of the next item stays as the safety net when the deletion comes from another tab.
- **Contact deleted during a game.** If a `StoreChange` `contacts` shows that the contact of the loaded game is gone, then the side ends the game as `left` and sends LEAVE if a session is open.
- **The label.** Each `putGame` of the runner writes the contact's current name as `label`. While the contact exists, P6 shows the contact's current name; after the contact is gone, it shows the `label`.
- **What a record never holds:** a session ID, a channel ID, a key, a pair secret, a token, SDP text, a candidate or an address. The only data about the opponent are the contact ID while the contact exists, and the name that the player typed for the contact as `label`.

### Retention of saved games

A saved game keeps every move of its game, from the start position to its end, so that the player can open, copy and continue it (owner decision R8). The store removes saved games by time, by count and under storage pressure, always the oldest end first:

| Rule | Value |
|---|---|
| Time | a saved game is deleted 90 days (7,776,000,000 ms) after `end.at` *(proposal)* |
| Count | at most 200 saved games *(proposal)*; the write that ends a game deletes the oldest saved games beyond 200 in the same transaction |
| Storage pressure | when `navigator.storage.estimate()` reports `usage` at or above 80 % of `quota` *(proposal)*, the sweep deletes the oldest saved games, 20 per transaction, and asks the estimate again, until `usage` is below 80 % or only the 20 newest saved games remain *(proposal)*. If the browser has no `navigator.storage.estimate`, or the call rejects, the sweep skips this rule |
| A write that hits the quota | a `putGame` that fails with `QuotaExceededError` deletes the 20 oldest saved games in one transaction and tries the write once more; if that fails too, it returns `quota` |
| Never | a running game; the sweep and the quota rule delete only records with the status `over` |
| By the player | "Delete" on a saved game (`deleteGame`) and "Delete all finished games" (`deleteAllGames`) |

- **When the sweep runs.** The P5 instance calls `sweepGames` when it starts in the leader tab and after each write that ends a game. It runs in no follower tab and in no tab that is offline, because only an activated leader tab opens the store for P5.
- **`quota` on a move.** The loaded game ends as `local-error`, as for any failed write ([Moves: validation and answers](#moves-validation-and-answers)).
- **`quota` on the write that ends a game.** The game stays `over` on the board with its reason. The store deletes its `running` record, so that the game does not come back as suspended, and P6 shows "This game could not be saved on this device" with "Copy link".
- **Size.** A record holds at most 584 characters of moves, the base64url text of 250 packed moves (computed on 2026-12-10 with Python, outside the code under test), the label, and fewer than 200 characters of other fields (estimate). With labels of usual length, 200 saved games therefore take well under 1 MB.
- **The link of a saved game.** P6 offers for each saved game its address of [The address of an online game](#the-address-of-an-online-game), built from `moves` and `variant` only: "Open" shows it in this tab, which opens the dialog "Continue this game?" with the step control over every ply; "Copy link" copies it. No other field of the record goes into the link.

Origin: the P2 spec, "Non-goals" and "Other documents that must follow": P5 adds an object store with a migration step. ADR 0007, "Data inventory", row D16: "Game moves and messages … as game state, until the player deletes the game". ADR 0007, "Controls", rows "Delete all online data" and "Reset online identity". Owner decision R6 of 2026-12-10: "deleting a contact asks the user whether the games with that contact are deleted too". Owner decision R8 of 2026-12-10: "finished games keep ALL moves for a while as long as there is space (not only the result), each available as a game link; retention by time and by storage pressure (navigator.storage.estimate), oldest first, the user can delete any". The record, the port, the forward-only rule, the numbers marked *(proposal)*, the floor of 20 and the quota rule are this spec.
Rationale: the forward-only rule keeps a stale tab from writing an older history over a newer one, as the same rule protects pairings in the P2 spec ("Forward-only rule"). Time and count keep the store small without a setting. `navigator.storage.estimate` reports the whole origin, the offline cache and the net models included, so a shortage may have another cause than the games; the floor of 20 keeps a few recent games when deleting them would free almost nothing. Keeping the games of a deleted contact by default loses nothing that the player did not choose to lose, and the `null` contact ID keeps the contact's fingerprint out of the store once the contact is gone.
Limits: the store refuses every write once the consent has ended (P2 spec, "Before consent"). A game that ends after a withdrawal in another tab therefore stays `running` in the store. The browser may evict the whole database under pressure without asking the app (P2 spec, "Persistence request and storage risk"); then the saved games are gone, and only their links survive where the player kept them. `estimate` is coarse and may lag behind the deletes, so the sweep stops after the floor even if the estimate still reports pressure.

## Privacy and logging

- No app signal, game message, view state, error message or stored record contains an IP address, a key, a pair secret, a token, a capability, SDP text or a candidate. The only session ID in any of them is the one inside START, which the receiver passes to `expectOffer`.
- Game messages and app signals carry no text: only numbers, enumerated bytes, game IDs, session IDs and packed moves. Nothing that a peer sends is rendered as text. P6 renders only numbers that P5 has checked and the contact name from the store (abuse argument, lemma B-L1 and assumption AS-B2).
- No file under `web/src/online/game/` calls `console`, and P5 sends no log, metric or error report.
- The game address of an online game holds the moves and the variant only ([The address of an online game](#the-address-of-an-online-game)); a link that a player shares tells the receiver the moves, not who played them.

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
| stored games | game ID | 1 running and 200 over |
| replays of a received start position (rule 13) | contact ID | 1 per contact per 10,000 ms, each of at most 249 moves |

Origin: the abuse argument, lemma B-L11 and its row in the findings table, read on 2026-12-10.
Rationale: a peer cannot multiply a channel ID that only this instance chooses. A new instance after a reload starts a new channel with new sequence numbers, which the receiver's acceptance table accepts.
Limits: P4 itself still answers each accepted offer under the session ID that I chose, from the `0x02` on. P5 bounds how many offers its guest accepts: one START per 2,000 ms, and only for its loaded game. The 50 offers per contact and day of ADR 0006 bound the rest. A sweep of `#seqOut` in P4 would close that remainder ([Other documents that must follow](#other-documents-that-must-follow)).

## Bounds and timeouts

| Item | Value | Source |
|---|---|---|
| Answer window of a challenge | 120,000 ms from its arrival, on the guest's clock; the host waits 130,000 ms from `sent`, on its own clock | owner decision R3 (from the arrival); the numbers: this spec *(proposal)* |
| Start position of a continued challenge | 1 to `moveLimit` − 1 moves: at most 199 on 4 rows, 249 on 5 rows | this spec; `web/src/game/variant.ts` |
| First passed HELLO after ACCEPT | 300,000 ms | this spec *(proposal)* |
| HELLO, SYNC and ACK after the session opened | 15,000 ms; in a game of three people paused while a side holds a SYNC before its start, on the peer's side for at most 300,000 ms | this spec *(proposal)*; the pause: help spec, "The sync window" *(proposal)* |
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
| App signal payload | at most 1,024 characters; the largest valid one, a continued CHALLENGE of 249 moves (460 bytes), has 614; an END of 250 moves has 611 | this spec; the lengths computed on 2026-12-10 with Python, outside the code under test |
| Moves in SYNC, END and a stored record | at most `moveLimit` of the variant: 200 on 4 rows, 250 on 5 rows | `web/src/game/variant.ts` |
| Loaded games per tab | 1 | this spec |
| Incoming challenges | 1 per contact | this spec |
| Stored games | 1 running; saved games for 90 days after their end, at most 200 | owner decision R8 (by time and by storage pressure); the numbers: this spec *(proposal)* |
| Storage pressure | `usage` ≥ 80 % of `quota` in `navigator.storage.estimate()`; deletes 20 per transaction; keeps the 20 newest saved games | this spec *(proposal)* |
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
| The contact is deleted, or the online identity is reset, during a game | the game ends as `left`; the player's answer to the question of R6 decides whether the contact's records are deleted or kept without the contact ID; a reset keeps them without contact IDs |
| The peer sends a continued CHALLENGE whose start position is illegal or finished | DECLINE `unsupported` and no prompt; the side replays at most one start position per contact in 10,000 ms |
| Both players challenge each other at once, with different kinds | the glare rule decides as for equal kinds; the yielding side ends its own as `crossed` and shows the kept challenge with its kind and start position |
| The local player moves during an ICE restart | the MOVE goes out on the same session and arrives when the path is back; if the restart fails, the next session's SYNC carries it |
| The page of a live game reloads | the board returns from the game address with the dialog "Continue this game?"; after "Go online" the game is suspended and resumes on "Resume" |
| The device runs short of storage | the sweep deletes the oldest saved games down to the 20 newest; a write that still hits the quota ends a running game as `local-error`, or leaves a finished game unsaved with its link offered |
| The consent ends in another tab during a game | every tab shuts down (P4); the record stays `running` and appears as suspended after the next consent |
| Another tab takes over the connection | this tab's game stops; the new leader tab shows it as suspended |

## Testing strategy

| Level | What | Where |
|---|---|---|
| Unit, game layer | setup functions, the controller with a `remote` seat and with two human seats, the outcome kinds, `move-codec.ts`, the guard in `game-url.ts`, the address of an online game and the setup of a continuation in `link-setup.ts`; the rules come from the fake engine of `web/src/engines/testing/fake-engine.ts` | `web/src/game/*.test.ts`, `web/src/app/game-url*.test.ts`, `web/src/app/online-url.test.ts`, `web/src/app/link-setup*.test.ts` |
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
| MG4 | An iPhone reloads the page during a live game | the board shows the position of the address with "Continue this game?" and the line about going online; after "Go online" and "Resume" the game goes on, and the peer's board matches |
| MG5 | "Continue from here" during a live game, in the installed app on an iPhone and in a desktop browser | the continuation opens in a new tab or window with the position; record where it opened; the live game in the first tab goes on |
| MG6 | A continued challenge from ply 30 of a saved game, between two devices | the receiver sees the board of ply 30, the word "continue" and the ply before it presses "Accept"; both boards start from that position |

## Done looks like

Each criterion is a test in `web/` unless it says otherwise. Every negative test is seen red. Boundary tests check both sides of the boundary.

### Remote seat and controller

| # | Criterion | Source |
|---|---|---|
| 1 | `isSupported` and `controllerSeats` give the results of the table in [The remote seat](#the-remote-seat) for each of its rows, and for each of the three positions of a `remote` seat in a game of three | owner rule (two players); this spec |
| 2 | With seats `human`, `remote`: `play(m)` rejects while the remote seat is on turn, and `play(m, 'remote')` while the human seat is. `play(m, 'remote')` with a move outside `legal` rejects with `IllegalMoveError`. Each rejection leaves `history` unchanged; a legal remote move is committed. Seen red against a mutation that drops the seat check | ADR 0006, row "Malicious contact" |
| 3 | Over a game of 20 plies with seats `human`, `remote`, the fake engine's `choose` is never called; `undo`, `swapSides` and `continuePlay` reject and change nothing; `canSwap` is `false`. After a win of a scripted engine verdict in a game of three with a `remote` seat, `canPlayOn` is `false`; with three `human` seats it is `true` (`web/src/game/remote.test.ts`). `seatViews(['remote', 'human'], false)` gives seat 1 the style `a` (amber) and seat 0 the style `b` (blue), and `seatViews(['human', 'remote'], false)` gives seat 0 the style `a` | this spec; [web UI, Board and play screen for three seats](../web-ui.md#board-and-play-screen-for-three-seats), table "Which seat gets which marble", row "two players" |
| 4 | `end({ kind: 'resigned', side: 1 })` sets that outcome and an empty `legal`; a following `play` rejects; a second `end` throws | this spec |
| 5 | `formatGameFragment` throws `GameUrlError` `field` for a link whose seats contain `remote`. `packMoves` and `unpackMoves` give the SYNC example of this spec, and every existing test of `game-url.ts` passes unchanged | this spec; `web/src/app/game-url.ts` |

### Codec

| # | Criterion | Source |
|---|---|---|
| 6 | The two CHALLENGE examples, new and continued, and the ACCEPT example of [App signals](#app-signals), and the MOVE, SYNC and ACK examples of [Layouts](#layouts), encode to the given bytes and decode back | this spec, examples derived by hand and with Python outside the code under test |
| 7 | Each app signal and each game message is refused in each case of the two lists of malformed input: a length one byte shorter and one longer; version `0x02`; every enumerated byte one above its range; a cell 121; a move with an upper bit set; n one above `moveLimit`; an empty body; a body of 1,025 bytes; non-canonical base64url; a payload of 1,025 characters. For the CHALLENGE also: kind new with n = 1; kind continued with n = 0, and with n = `moveLimit` of its variant (200 on 4 rows, 250 on 5 rows) while n = `moveLimit` − 1 passes; a padding bit set after the packed moves; the 21 bytes of the former layout | this spec; owner decision R5 |

### Invitation

| # | Criterion | Source |
|---|---|---|
| 8 | Happy path with a fake P4 pair: `probe` precedes the CHALLENGE; the guest's `expectOffer` with the session ID of START precedes the handling of the host's `0x01`; both sides reach `playing` with an empty history and the host's chosen seat | ADR 0006, "Presence confirmation", step 4; this spec |
| 9 | Answer window, counted from the arrival: the guest's incoming challenge has `answerBy` equal to its arrival plus 120,000 ms; it is listed at 119,999 ms after the arrival and gone at 120,000 ms, also when the blob's `sentAt` lies 60,000 ms earlier. With a fake `sendAppSignal` that resolves `sent` 3,000 ms after the call, the host counts an ACCEPT that arrives 129,999 ms after `sent` and starts the game; at 130,000 ms after `sent` it sends CANCEL `no answer in time`, and a later ACCEPT gets one CANCEL in reply. Seen red against a host whose clock starts at the call of `sendAppSignal` | owner decision R3 of 2026-12-10; this spec (130,000 ms) |
| 10 | Glare: both sides challenge each other at the same time, for each of the four pairs of kinds (new and new, new and continued, continued and new, continued and continued). Exactly one game starts after the yielding side's player accepts, hosted by the side with the smaller fingerprint; the other side sent CANCEL `withdrawn`, its own game ended as `not-started`, `crossed`, and its view listed the kept challenge with that challenge's kind and start position. No game starts without the yielding player's answer | ADR 0006, "Roles and glare"; owner decision R5 |
| 11 | A busy side answers 20 CHALLENGEs of one contact within 10,000 ms with exactly one DECLINE `busy`; a side that is not busy keeps one incoming challenge per contact. Races (since 2026-12-16): with the awaits of `ensureVariant`, the probe and the store held and released in each of four orders, two answers, an answer of two and one of three, two challenges, a challenge and an answer, two challenges of three people, and two resumes (of two and of three) load exactly one game; the other gets `busy` (DECLINE `busy`, `busy`, or a thrown error); an answer withdraws an outgoing challenge of two or three first (`runner.race.test.ts`) | this spec; rules 2 and 7 |
| 12 | Start window, with every CANCEL between the two sides dropped: without a passed HELLO, each side sends CANCEL `the game could not start` and ends as `not-started`, `start-failed`, 300,000 ms after the ACCEPT left (guest) or arrived (host), and not at 299,999 ms. With the CANCEL delivered, the side whose window ends first ends as `not-started`, `start-failed`, and the other side, still in `starting`, ends as `not-started`, `opponent-cancelled` by rule 8 of the invitation | [Rules of the invitation](#rules-of-the-invitation), rules 8 and 10 |
| 13 | A CHALLENGE whose variant `ensureVariant` refuses gets DECLINE `unsupported` and shows no prompt. Without the capability `threePeople`, a CHALLENGE whose third seat is a person gets the same answer, at most once per contact in 10,000 ms, and is not listed, whether or not the co-guest is a contact; a CHALLENGE of two players and one with an AI seat are not affected (`runner.threepeople.test.ts`) | this spec; rule 4; ADR 0007, "The IP address in a game of three people", step 2 |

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
| 31 | `putGame` returns `refused` for a record whose `moves` do not extend the stored ones, for a change of `kind` or `startPly` of a running record, for any change of an `over` record, and for a second `running` record. The 201st saved game deletes the oldest. Contact deletion with `games: 'delete'` deletes the contact's records; with `games: 'keep'` it keeps them with `contactId` `null`, the same `label` and no entry in `byContact`. The reset of the identity sets every `contactId` to `null` and `running` to `over` with `left`, and keeps all records | this spec; ADR 0007, "Controls"; owner decisions R6 and R8 |
| 32 | Over a full game with one drop and one resume, none of these contains the base64url or hex form of any channel ID, token or pair secret, of any session ID outside START, or the strings `a=fingerprint`, `candidate:` and `127.0.0.1`: the stored records, the app signal payloads, the game messages, the `OnlineGamesView` states and the error messages | computed task of 2026-12-10; P4 criterion 44 (method) |
| 33 | Over 200 CHALLENGEs with distinct game IDs from one contact, and over a full game with three sessions, every app signal that P5 sends to that contact carries one and the same channel ID. A new instance uses another one. No app signal carries a received game ID or session ID in its `sessionId` field | abuse argument, lemma B-L11 |
| 34 | Static check: no file under `src/online/game/` names `WebSocket`, `RTCPeerConnection`, `fetch`, `XMLHttpRequest`, `EventSource`, `sendBeacon`, `getRandomValues` or `console`, or imports runtime code from `src/online/transport/`. The measurement build of P4 criterion 4 lists no source of `src/online/game/` in an eager chunk. Each part is seen red against a planted violation | P4 criteria 3 and 4; [Constraints](#constraints) |
| 35 | App shell, when P6 wires it: during an online game the address is `#g=v1.<history>` with the variant fields of [The address of an online game](#the-address-of-an-online-game) and never `h`, `l`, `p`, `s` or `r`; the load adds one history entry, each move replaces it; Back and Forward leave a live game unchanged and bring the browser back to its entry; the skill tracker records nothing. Seen red against the former rule, which wrote no `#g=` for an online game (`web/src/app/online-url.test.ts` pins it) | owner decision R4; [Interplay with the offline default](#interplay-with-the-offline-default-and-the-app-shell) |
| 39 | `urlSnapshotOf` for a controller with a `remote` seat returns the moves and the variant without `humanSide` and `level`, and `formatGameFragment` of it parses back to the same moves and variant with no `humanSide`, `level` or `seats`. The same holds for `hotSeat(variant)`. A two-player link without `h` of a long-hop variant opens "Continue this game?" instead of continuing at once; a variant link with `h` still continues at once | owner decision R4; [web UI, Start dialog](../web-ui.md#start-dialog) |
| 40 | Saved games, with a fake clock and a fake estimate: a saved game whose `end.at` lies 7,775,999,999 ms back stays after `sweepGames`, one 7,776,000,000 ms back is deleted. With an estimate of `usage` 80 % of `quota`, a sweep over 50 saved games deletes them 20 per transaction, asks the estimate after each, and stops with the 20 newest left; at 79 % it deletes none. Without an estimate only time and count apply. No sweep deletes a `running` record. `deleteAllGames` leaves a running record | owner decision R8; [Retention of saved games](#retention-of-saved-games) |
| 41 | Quota: with a store whose write fails once with `QuotaExceededError`, `putGame` deletes the 20 oldest saved games and stores the record; with two failures it returns `quota`. A `quota` on a move ends the loaded game as `local-error` with LEAVE and END; a `quota` on the write that ends a game leaves the view `over` with its reason, deletes the `running` record, and the next instance lists no suspended game | this spec |

### Integration and browser

| # | Criterion | Source |
|---|---|---|
| 36 | Integration: two P5 instances over two P4 instances with the fake server play a game in which each side plays the first legal move until the controller reports an outcome, after at most `moveLimit` plies; both histories and outcomes are equal | this spec |
| 37 | Browser, two contexts, with Chromium and Firefox as gates: challenge, accept, 6 moves, a closed peer connection in one page, the resume, 2 more moves, a resignation; both pages show the expected reasons. The test closes the peer connection through the init-script wrapper of `RTCPeerConnection` that the P4 browser suite uses, not through a hook in production code | this spec; P4 spec, "Testing strategy" |
| 38 | The owner runs manual tests MG1 to MG6 on real devices; the results go into the build report with device models and dates | [Testing strategy](#testing-strategy) |

### Decisions of 2026-12-10

| # | Criterion | Source |
|---|---|---|
| 42 | Continued challenge with a fake P4 pair: the host challenges with the first 30 moves of a game whose fake `checkPosition` answers `playable`. The CHALLENGE has kind continued and n = 30; the guest's view lists it with `kind: 'continued'` and these 30 moves in `start`; after "Accept" both controllers hold exactly these 30 moves, the seat on turn is seat 0 (ply 30 is even), and both views show `kind: 'continued'`, `startPly: 30`. A challenge from ply 0 goes out with kind new and n = 0 | owner decisions R4 and R5 |
| 43 | Hostile start position: a continued CHALLENGE for which the fake `checkPosition` answers `illegal`, and one for which it answers `finished`, each get one DECLINE `unsupported` and leave `incoming` empty. 20 continued CHALLENGEs of one contact within 10,000 ms cause exactly one `checkPosition` call. Seen red against a runner that lists the challenge before the check, and against one that checks before the rate stamp | owner decision R5; rule 13 |
| 44 | Moves during an ICE restart: with the fake session in the state `interrupted`, `playLocal` resolves, the MOVE goes out on that session, and the view shows `interrupted: true` with the move on the board. When the session then ends with `lost` and a new one opens, the SYNC carries the move and both boards are equal. Seen red against a runner that rejects `playLocal` while interrupted | owner decision R7 |
| 45 | Continuation: from a saved game of 60 moves, the start ply 41 with "Continue as the side on move" (seat 1, because ply 41 is odd) calls `loadGame` with the first 41 moves and seats engine and human; the saved record is deep-equal before and after. From a live game, "Continue from here" opens one new window (spy on `window.open`) with the game address cut to the chosen ply, and the loaded game, its session and its record stay unchanged. A position with an outcome cannot be chosen | owner decision R4; [Continuing a position](#continuing-a-position) |
| 46 | Hints, when P6 wires them: in each of the phases `starting`, `syncing`, `playing` and `waiting-for-opponent`, at the guide levels "Off" and "Targets", the play screen renders no advantage strip and no card "Explain this position", and the engine's analysis is never called (spy); at "With evaluation" both render, the analysis runs, and `setHelpLevel('ai')` has resolved before the first engine output shows. At `over` all of them return at every level, and the stored guide level is unchanged throughout. Replaces the R9 form of 2026-12-10, which allowed no engine call at any level; the help spec, criterion 2, holds the same check | owner decisions R10 and R12; [Hints and analysis](#hints-and-analysis) |
| 47 | Reload of a live game, browser: after a reload with the address of a live game, the page shows that position with "Continue this game?", and, with the online mode on, the line about going online; until "Go online" no network constructor runs (the spies of P4 criterion 54). After "Go online" and "Resume" the stored history is on the board | owner decision R5; owner decision D8 |
| 48 | Deleting a contact, when P6 wires it: the question names the number of saved games with the contact and preselects "Keep the games"; "Keep the games" calls `deleteContact(id, { games: 'keep' })`, "Delete the games too" calls it with `'delete'`; during a live game with that contact, `leave()` precedes `deleteContact` | owner decision R6; ADR 0007, "Controls", row "Delete contact" |

## Decided

| Item | Value |
|---|---|
| Location | `web/src/online/game/`; changes in `web/src/game/`, `web/src/app/game-url.ts`, `web/src/app/link-setup.ts` and `web/src/online/contacts/`; the app shell through P6 |
| Seat kind | `remote`; two players, one `human` and one `remote` |
| Host | the challenger; I in every session; chooses variant, seat and start position |
| Start position | new (no move) or continued (1 to `moveLimit` − 1 moves), stated in the CHALLENGE and replayed by the receiver before the prompt (owner decision R5) |
| Answer window | 120 s from the arrival on the guest; 130 s from `sent` on the host (owner decision R3) |
| Answer button | "Accept", German "Annehmen" (owner decision R2) |
| Game address | `#g=v1.<history>` with the variant fields; no `h`, `l`, seats, identity, key or address (owner decision R4) |
| Continuation | any ply of any source, against the engine as either side, two players on this device, or a challenge; the source stays unchanged; from a live game in a new tab (owner decision R4) |
| Hints | every help during a live game; the co-player sees the help level (none, targets or AI), and each move carries it; all in a finished game and in a continuation (owner decisions R10 and R12 of 2026-12-14; the help spec). Before 2026-12-14: none with engine work during a live game (R9, replaced by R10 on 2026-12-14) |
| Saved games | every move; 90 days, at most 200, oldest first under storage pressure down to 20; deleted by the player one by one or all (owner decision R8; numbers proposed) |
| Deleting a contact | asks each time; "Keep the games" preselected (owner decision R6) |
| Moves during an ICE restart | allowed (owner decision R7) |
| App signal types | `0x10` CHALLENGE, `0x11` ACCEPT, `0x12` DECLINE, `0x13` CANCEL, `0x14` START, `0x15` RETRY, `0x16` END; `0x17` to `0x1F` reserved |
| Game message types | `0x01` HELLO, `0x02` SYNC, `0x03` MOVE, `0x04` ACK, `0x05` RESIGN, `0x06` LEAVE, `0x07` REJECT |
| Version of the game protocol | `0x01` in every app signal and game message. Until the first release a layout may change in place, as the CHALLENGE did on 2026-12-10; after it, a build that changes a layout, the move encoding or the rules of a variant raises the version |
| Session start | always announced by START; P5 does not use `allowReconnect` |
| Sequence table | one channel ID per contact and instance |
| Storage | object store `games`, migration step 2; outside the online database only the moves and the variant in the game address |

## Left to the builder

- File names and helpers inside `web/src/online/game/`, within [Module layout](#module-layout).
- Whether the machines are classes, closures or reducers, as long as the API for P6 and the criteria hold.
- How the runner keeps its timers and rate stamps, within [Bounds and timeouts](#bounds-and-timeouts).
- How `ensureVariant` maps to the app's engine session (`EngineSession.setVariant` in `web/src/app/session.ts`), and how `checkPosition` replays a history, for example with the engine's `legalMoves(history, variant)`, which rejects an illegal history ([web UI, Strict parsing](../web-ui.md#strict-parsing)).
- How the app shell brings the browser back to the entry of a live game after Back or Forward, within rule 2 of [Interplay](#interplay-with-the-offline-default-and-the-app-shell).

## API for P6

```ts
// web/src/online/game/index.ts
export function createOnlineGames(deps: {
  online: Online;                          // the P4 instance of this tab
  store: ContactsStore & GameStorePort;    // P2's store with the games extension
  controller: GameController;              // the app's one controller
  ensureVariant(variant: Variant): Promise<boolean>; // the app shell readies an engine that plays the variant
  checkPosition(variant: Variant, moves: readonly number[]): Promise<'playable' | 'illegal' | 'finished'>;
                                           // the app shell replays the moves with the engine (rule 13); never
                                           // touches the controller's game
  clock?: Clock;
}): Promise<OnlineGames>;
export interface OnlineVariant { jump: JumpRule; rows: BoardRows; camps: ForeignCamps }
export interface OnlineGames {
  view(): OnlineGamesView;  subscribe(listener: (v: OnlineGamesView) => void): () => void;
  challenge(contactId: string, offer: { variant: OnlineVariant; hostSeat: Side; start: readonly number[] }):
    Promise<'sent' | 'offline' | 'hidden' | 'busy' | 'not-connected' | 'unsupported'>;
                                                            // start: [] for a new game, the start position for a continued one
  cancelChallenge(): void;                                  // sends CANCEL `withdrawn`; not-started, `cancelled`
  answer(contactId: string, accept: boolean): Promise<void>;
  playLocal(move: number): Promise<void>;                   // rejects outside `playing` and `waiting-for-opponent`
  resign(): Promise<void>;                                  // rejects outside `syncing`, `playing` and `waiting-for-opponent`
  leave(gameId?: string): Promise<void>;                    // the loaded game, or a suspended one; within 1,000 ms;
                                                            // during `challenging` or `starting`: CANCEL `withdrawn`;
                                                            // not-started, `cancelled`; later: LEAVE and END, `left`
  reconnect(): void;                                        // "Reconnect"; only from a click handler
  resume(gameId: string): Promise<void>;                    // a suspended game; only from a click handler
  relayChoice(choice: 'try-later' | 'direct-once'): void;   // the answer to W-RELAY-BUSY
  listGames(): Promise<OnlineGameRecord[]>;
  deleteGame(gameId: string): Promise<void>;                // only a game that is over
  deleteAllGames(): Promise<void>;                          // every saved game; never a running one
  shutdown(): void;                                         // synchronous; stops timers, releases the need
}
export function gameAddress(record: Pick<OnlineGameRecord, 'moves' | 'variant'>): string; // the address of a saved
                                                            // game: #g=v1.<moves> with the variant fields, nothing else
```

P6 creates the instance after `openOnline()` returned `ready`, and it imports `web/src/online/game/index.ts` dynamically. It calls `shutdown()` of the P5 instance before `leaveOnline()`. P6 stores the IP choice of W-IP (ADR 0007, row S7) before it calls `challenge()` or `answer(…, true)`, because P4 reads that choice for every session of the game. P6 asks the question of [Storage](#storage), item "Deleting a contact", before it calls `deleteContact` of the P2 store, and calls `leave()` first when the contact is the opponent of the live game. The local continuations of [Continuing a position](#continuing-a-position) need no P5 instance; only "Challenge a contact" calls `challenge()`.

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
  P6["P6 wires the app shell: criteria 35, 37, 45 to 48"] --> S7
  S8["8. Build report; manual tests MG1 to MG6 wait for P7"]
```

1. **Game layer** (criteria 1 to 5 and 39): no network and no online code; the existing game tests stay green, except `web/src/app/online-url.test.ts`, whose expectations of the former rule change with criterion 35.
2. **Store** (criteria 30, 31, 40 and 41): inside `web/src/online/contacts/`, test first, against `fake-indexeddb`.
3. **Codec** (criteria 6 and 7): fixed IDs from this spec's examples.
4. **Machines** (criteria 10 and 14 to 16): pure functions, every table row.
5. **Runner** (criteria 8, 9, 11 to 13, 17 to 29, 32 to 34 and 42 to 44): after Pre-1, because the runner draws game IDs, channel IDs and session IDs.
6. **Integration** (criterion 36).
7. **Browser** (criteria 37 and 47), once P6 has a harness or screens to drive. Criteria 35, 45, 46 and 48 belong to P6, which wires the app shell.
8. **Report:** `docs/plans/2026-12-10-online-game.report.md`, with the test counts per suite, the skipped suites with their messages, and the open manual tests MG1 to MG6 (criterion 38).

Origin: the computed task of 2026-12-10 asks for a work order.
Rationale: the game layer and the store need no network and unblock everything else; the runner needs both, and the codec.
Limits: step 7 depends on P6.

## Code that must follow the decisions of 2026-12-10

Commit `74e27cd` built parts of P5 by the rules before the owner decisions R2 to R9. These places follow the former rules on 2026-12-10 (read on that day); each change starts with a test of the criterion named, seen red against the built code:

| Place | Built rule | Rule now | Criteria |
|---|---|---|---|
| `web/src/online/game/codec.ts`, `types.ts` | CHALLENGE of 21 bytes, without kind and start position | the layout of [App signals](#app-signals) | 6, 7 |
| `web/src/online/game/runner.ts`, `invitation.ts` | the host's answer window starts before the send and lasts 120,000 ms; the guest's at the arrival | host: 130,000 ms from `sent`; guest: 120,000 ms from the arrival, with `answerBy` in the view | 9 |
| `web/src/online/game/runner.ts` | glare ends the own game with the detail `cancelled`; a game always starts with `newGame` | detail `crossed`; a continued game starts with `loadGame(start, …)`; rule 13 with `checkPosition` before the prompt | 10, 42, 43 |
| `web/src/online/game/runner.ts` | `playLocal` sends during `interrupted`, as R7 wants; no test pins it | unchanged code; a test pins it | 44 |
| `web/src/app/link-setup.ts`, `web/src/app/App.tsx`, `web/src/app/online-url.test.ts` | an online game writes no address (`urlSnapshotOf` returns `null`) | the address of [The address of an online game](#the-address-of-an-online-game), one history entry per online game | 35, 39 |
| `web/src/game/setup.ts` | two players need one human and one engine, or two engines | also `hotSeat(variant)` with two human seats | 39 |
| `web/src/online/contacts/` | no store `games` | migration step 2, the record of [Storage](#storage), retention, `deleteContact(id, { games })` | 30, 31, 40, 41, 48 |

## Other documents that must follow

- **ADR 0006, "Randomness":** two rows, `gameId` (16 bytes, each challenge, host) and `channelId` (16 bytes, each P5 instance and contact). "Signalling blobs", type table, row `0x10` to `0x1F`: a pointer to this spec.
- **P1 spec, "Session and probe values":** `newGameId()` and `newChannelId()` (Pre-1).
- **P2 spec:** done on 2026-12-10: the store `games` in its table of object stores, migration step 2, the changed transactions "Contact deletion" (with the player's choice) and "Reset of the identity", and `deleteContact(id, { games })`.
- **P4 spec:** a sweep of `#seqOut` for the session IDs of accepted offers, like the acceptance table (abuse argument, lemma B-L11, remainder). A note that P5 announces each session with START and does not call `allowReconnect`. Done on 2026-12-10: bullet "Sending during a restart" (owner decision R7).
- **ADR 0006:** done on 2026-12-10: the row "Game moves" of its assets names the game address, the browser history and the saved games.
- **ADR 0007:** done on 2026-12-10: row D16 with the game address and the retention of saved games, row S16 (the games of the other tab stop and stay resumable), the control "Delete contact" with its question, and the draft texts. Row S7 holds as written, with the challenge screen of P6.
- **`docs/web-ui.md`:** section "Game URL" gets the address of an online game and of a two-player hot-seat game without `h` and `l`; "Start dialog" gets the rule that a two-player link without `h` always opens "Continue this game?", the step control, "Two players on this device" and "Challenge a contact"; "History" gets the one entry per online game; "Move guides", "Advantage strip" and "Explain this position and live figures" get the rule of [Hints and analysis](#hints-and-analysis); the last paragraph of "Start dialog", which still names a seat kind `network`, names `remote`. Done on 2026-12-15: "Game URL" has a section "Addresses without seats" and its table; "Start dialog" says that every two-player link opens the dialog, describes the step control, "Two players on this device", "Challenge a contact" and the saved games as planned for P6, and names `remote`; "History" has the rows of an online game; "Guide levels", "Advantage strip" and "Explain this position and live figures" carried the hints rule since 2026-12-15 already.
- **Abuse argument:** lemma B-L11 is argued again for P5, and lemma B-L1 once P6 renders the game states. The replay of a received start position (rule 13) is a new bounded cost for the abuse argument.

What P5 still needs from other phases:

- **P1:** `newGameId()` and `newChannelId()` (Pre-1).
- **P6:** the lobby, the challenge screen with the board of a continued start position and the button "Accept", the dialog "Continue this game?" with the step control and the new buttons, "Continue from here" on the play screen and on saved games, the list of saved games, the question when a contact is deleted, the hints rule on the play screen, and the address handling of rule 2 of [Interplay](#interplay-with-the-offline-default-and-the-app-shell).
- **The app shell:** `checkPosition` and `ensureVariant` as dependencies of `createOnlineGames`.
- **P7:** the deployment in which the manual tests MG1 to MG6 run.

## Open questions for the owner

1. **Resume after a reload.** Decided on 2026-12-10, owner decision R5: the board returns from the URL, and the connection needs the click on "Go online" and "Resume".
2. **Numbers.** The values marked *(proposal)* in [Bounds and timeouts](#bounds-and-timeouts): 120 s to answer and the host's extra 10 s, 300 s to start, 15 s to sync, 10 s until `unconfirmed`, attempts every 15 s for 10 minutes, saved games for 90 days and at most 200, storage pressure at 80 % with a floor of 20.
3. **Help during an online game.** Decided on 2026-12-10, owner decision R9; replaced by R10 on 2026-12-14: help is allowed, and the co-player sees its level (R12; [Hints and analysis](#hints-and-analysis)).
4. **Skill ledger.** This spec pauses the skill tracker during online games, so that "Delete all online data" leaves no trace of them in `localStorage`. Keep that?
5. **Leaving.** A player who leaves gives no result (`stopped`), not a loss. Should leaving count as resignation instead?
6. **Contact deletion.** Decided on 2026-12-10, owner decision R6: the app asks each time; this spec preselects "Keep the games".
7. **One game at a time.** v1 allows one loaded game and answers other challenges with `busy`. Keep that?
8. **No automatic end of a wait.** A game in `waiting-for-opponent` never ends by itself; the player ends it with "End game". Should it end after a fixed time, for example 24 hours?
9. **Push notifications.** You asked whether push notifications can deliver challenges. [ADR 0009](../adr/0009-push-notifications-for-challenges.md) studies it and recommends a design for later; P5 does not use push. Until you decide ADR 0009, a challenge reaches only a contact whose app is online, because the service stores nothing (P3 spec, row `relay`), and the answer window counts from the arrival (R3). If push comes, a challenge could arrive long after it was sent, and the host's window of rule 5 would need a new bound. Decide ADR 0009 first?
10. **The guide level "Targets" during a live game.** Settled by R12 of 2026-12-14: "Targets" stays as the help level `targets`, which the co-player sees. The question asked under R9 whether the board should show no marks at all.
11. **Continuing a live game.** Decision R4 allows a continuation at any time; from a live game it opens a new tab with all analysis. Under R10 and R12 the help spec proposes to keep "Continue from here" during a live game, with a confirmation, and to count it as the help level `ai` until the player's next move (its open question 3); the code of step 1 builds it (`continueFromHere`). The owner has not answered that question yet.
