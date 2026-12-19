# Spec: move help in online games, and online games of three players

**TL;DR:** This spec extends the online game of the [P5 spec](2026-12-10-online-game.spec.md) in three steps that ship one at a time. **Step 1, help disclosure:** move help is allowed in an online game (owner decision R10), and the other players see it (R12). The app sorts what the play screen shows into three help levels: `none`, `targets` and `ai`. `targets` marks the legal targets of the selected piece. `ai` is any engine output: rated guides, net hints, the advantage strip, "Explain this position", and "Continue from here" during a live game. In an online game the advantage strip and "Explain this position" therefore appear only at the level `ai`. Each player's current level stands next to that player's name on every side. A new game message HELP announces a change, HELLO carries the level at each session start, and every MOVE carries the level of its move. That level is the highest level in force since the player's previous move, so a player cannot look at the engine and switch back before moving. SYNC, END and the stored game keep the level of every move, and the move list marks the moves made with AI help, also in saved games. The game address keeps moves and variant only (owner decision R4), so a link and a reloaded page show no marks. The level is self-reported: a changed app can lie, and fair play stays a non-goal. **Step 2, an AI seat:** two contacts play a game of three players, and the AI plays the third seat. Only the host's app computes the AI's moves; it sends each one as a MOVE, and the guest checks it with `GameController.play` like any other move. **Step 3, three people:** three contacts play over three encrypted sessions, one per pair (a mesh). The host chooses the seats. Without a new ADR this works only when all three are contacts of each other, because every session runs on the keys of one pair (ADR 0006). The guest on the lower seat starts the session between the two guests. With two peers, each side keeps an ACK per peer, holds back a move that arrives one ply early, and merges with each peer on its own session. A player who drops pauses the game until that player's seat is on turn; a resignation or a leave ends the game for all three. **Retries and restart, in every online game:** a side may send any message again at any time. A copy with the same ply and content gets its ACK again or changes nothing. Only other content at the same ply ends the game with `desync`, so a retry never ends a game by itself; only the flood bound of more than 10 copies in 5,000 ms can, and it counts no copy while the session is interrupted and for 5,000 ms after the interruption ends, so an ICE restart does not trip it (open question 17, decided by delegation on 2026-12-15). "Rebuild connection" in every live phase replaces the session, and the SYNC of the new session settles the state. After a desync the over screen offers a new game, with new seats or an AI. It starts by default from the common position, the longest history that every honest side confirmed, or else from the player's own position. The protocol version stays `0x01`, because it has not been released: step 1 changes every layout once into its final form, and a three-player challenge gets the answer "unsupported" until step 2 ships. **Taking back a move (since 2026-12-18):** a player may take back a move in an online game. The take-back ends the game on every side with the new END kind `undone`; the co-players see a warning, and every side offers a new game from the position after the take-back or from the original position before it ([Part G](#part-g-taking-back-a-move-in-an-online-game)). **What the owner decided:** help is allowed online (R10), the co-players see which help a player uses: none, targets or AI (R12), one seat of a three-player online game may be an AI (R11), the address holds moves and variant only (R4), a retry is never processed twice (R13), a desynced game can be continued, by default from the common position (R14), and a player may take back a move online, while the co-players are warned and offered a new game from the original position (R15). Everything else in this summary is a proposal of this spec ([Open questions](#open-questions-for-the-owner)).

## Status

Status on 2026-12-14, at commit `32a310c` of the branch feat/online-mode. Nothing of this spec is built. The P5 code that it changes exists (`web/src/online/game/`, `web/src/game/hints-policy.ts`, the store `games` in `web/src/online/contacts/`). P6 has not wired the online game into the play screen: no production file calls `hintsAllowed` of `web/src/game/hints-policy.ts`, read on 2026-12-14. Every file and line named below was read on 2026-12-14. A machine-checked model of the protocol rules exists since 2026-12-14; on 2026-12-15 its findings F1 to F9 were folded into the rules below, each marked *(proposal)* where it changes a rule ([Formal model](#formal-model)). Also on 2026-12-15, delegated answers decided open questions 14 in part, 15 and 17; the rules below carry them, marked "decided by delegation" ([Decided and proposed](#decided-and-proposed)). On 2026-12-18 the owner answered six questions of the workflow ([Terms](#terms), "Owner answers of 2026-12-18"): R15 adds [Part G](#part-g-taking-back-a-move-in-an-online-game), R16 changes the invite of the contacts spec, and the owner confirmed the delegated numbers, among them the grace of 5,000 ms of open question 17 and the cap of 300,000 ms of the sync pause. Part G was built on 2026-12-18 in commits `5144e64` to `7de8ada` (criteria 51 to 58; P6 criteria 86 to 88), and R16 in commit `a43920f`.

| # | Precondition | Owner | State on 2026-12-14 |
|---|---|---|---|
| Pre-1 | The P5 preconditions Pre-1 (`newGameId()`, `newChannelId()`) and Pre-3 (the P6 screens) | P1, P6 | open, as the P5 spec says |
| Pre-2 | The owner answers the [open questions](#open-questions-for-the-owner) 2 to 5, 11, 14 (HELP rate, payload size, retry numbers), 15 and 17 before step 1 is built, 6 to 9 before step 2, and 1, 10, 12, 14 (attempt cadence) and 16 before step 3. Question 13 needs no answer before any step | owner | 14 in part (the numbers of step 1 except one copy per 2,000 ms), 15 and 17: decided by delegation on 2026-12-15 ([Decided and proposed](#decided-and-proposed)); the others open |
| Pre-3 | Before step 3: all three players are contacts of each other ([Who can play a three-player game](#who-can-play-a-three-player-game)), or a new ADR defines players who are not contacts | owner | this spec assumes the first |

## Terms

- **Taken over:** every term of the P5 spec, "Terms", among them host, guest, game, game ID, channel ID, app signal, game message, history, packed moves, phase, live game, saved game, game address, continuation. "P5 criterion n" names criterion n of the P5 spec.
- **Abbreviations:** artificial intelligence (AI), in German künstliche Intelligenz (KI); architecture decision record (ADR); Internet Protocol (IP); Transmission Control Protocol (TCP); Session Description Protocol (SDP); Interactive Connectivity Establishment (ICE), whose restart finds a new network path for an open session (P4 spec, "Interruptions and ICE restarts"); Durable Object (DO), the server object of the signalling service. Words in capitals such as CHALLENGE, HELLO, MOVE, ACK, HELP and LINKED are the names of app signals and game messages, as in the P5 spec, not abbreviations. IDs such as W-IP, W-CHANGE and W-RELAY-BUSY name texts of ADR 0007.
- **Online game, online mode:** as in the P5 spec and ADR 0007: a game between contacts over the encrypted sessions of the [P4 spec](2026-12-08-online-transport.spec.md), and the mode that the player turns on for it. The server build of the app (`__ONLINE__`) is the **server engines build** of section "The two modes" of [`docs/web-ui.md`](../web-ui.md#the-two-modes), not the online mode; this spec never means that build.
- **Owner decisions R10 to R12 of 2026-12-14:** the owner's request of 2026-12-14 reads: "zughilfen sollen im netzertk modus erlaubt sein, aber bei den anderen mitspielern (1 oder 2) angezeigt werden, insbesondere welche zughilfe verwendet wird (keine, ziele, ki). beim 3er netzwerk spiel soll optional einer der spieler eine KI sein." (Move help is allowed in network games; the other players, one or two, see it, in particular which help: none, targets, AI. In a three-player network game, one player may be an AI.) Each decision holds only the owner's words:
  - **R10:** move help is allowed in online games.
  - **R11:** in a three-player online game, one player may optionally be an AI.
  - **R12:** the other players, one or two, see which help a player uses: none, targets or AI.
- **Workflow wording of 2026-12-14:** the workflow that wrote this spec added the points below. None is an owner decision, and this spec treats each as a proposal.
  - Three people play over a mesh of three encrypted sessions, and the host assigns the seats.
  - Exactly one side computes the AI's moves, and every side checks every move.
  - The level shows live next to each name, and every move carries its level.
  - The move list marks moves made with AI help, also in saved games and in a replay from a link where the data exist.
  - The level is self-reported.

  That R10 replaces R9 of 2026-12-10 for live games is an inference of this spec, because R9 forbade the help that R10 allows.
- **Owner decisions R13 and R14 of 2026-12-14,** in the owner's words, translated from German:
  - **R13:** "a retry of a message must be possible at any time without it being processed several times (TCP on mobile devices can get into strange states with middle boxes; then we must be able to rebuild the connection but do not know what arrived on the other side)".
  - **R14:** "a desynced game must be restartable (game state as a link; we can then re-seat the co-player or AI and continue from the position)". The owner then chose the default: continue from the common position, the longest move history that every honest side has confirmed; "from my own position" stays as a second choice.
- **Owner answers of 2026-12-18,** in the owner's words, translated from German. The numbers are those of the workflow's list of questions:
  - **R15** (answer 6): "Undo; warn the other clients; offer a new game with the original position as an option in the warning (we assume that the player undid it by agreement)". [Part G](#part-g-taking-back-a-move-in-an-online-game) holds the rules.
  - **R16** (answer 2): "the server should clean them [the invites] up eventually; the issuing client rejects after more than 24 h". The [P6 spec](2026-12-15-online-ui.spec.md#owner-decisions-that-bind-the-screens) holds the state on the screen; ADR 0006 and the contacts spec must follow ([Other documents that must follow](#other-documents-that-must-follow)).
  - Answer 3, "yes, proceed so": a failed "Go online" gets a typed reason from the consent gate and a visible state with "Try again" (P6 spec, open question 22).
  - Answer 4, "yes, please check the host": the consent gate refuses the activation on a shared origin, a host that is `github.io` or ends in `.github.io`, besides the build check (P6 spec, open question 23).
  - Answer 5, "fine as it is": the delegated numbers stay. These are the abuse burst of 10 `rate_limited` replies in 10,000 ms and the 20 live mailboxes per address of the [P3 spec](2026-12-06-signal-worker.spec.md), the cap of 300,000 ms of the sync pause, the grace of 5,000 ms after an interruption, and the accessibility scanner as a dev dependency (P6 spec, open question 8).
  - Answer 1 corrects the texts on the owner tag of the signalling service ([ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), rows D3 and D6); it changes no rule of this spec.
- **Take-back, position after the take-back, original position:** defined in [Part G](#part-g-taking-back-a-move-in-an-online-game).
- **Copy:** a game message or app signal that a side receives again, with the same game, ply and content as one that it has already processed ([Retries](#retries-without-double-processing)).
- **Confirmed ply, common ply, common position:** defined in [Confirmed ply and common position](#confirmed-ply-and-common-position).
- **Help level:** what move help a player uses: `none`, `targets` or `ai` ([Help levels](#help-levels)). In bytes `0x00`, `0x01`, `0x02`. In stored and synced histories a fourth value, `0x03` "not recorded", marks the moves of a start position.
- **Level in force:** the help level that the play screen of a side shows at a moment.
- **Level of a move:** the help level that a move carries ([The level of a move](#the-level-of-a-move)).
- **Co-player:** another seat of the same game. In a game of two players the one co-player is the opponent of the P5 spec.
- **Co-guest:** in a three-player game of three people, the guest who is not this guest.
- **AI seat:** the seat that the AI plays in a game of three players. It has no person; the host's app computes its moves.
- **Seat owner:** the side whose MOVE is the only source of a seat's moves: the person's own side, or the host for the AI seat.
- **Link:** the connection of this side to one co-player's side: its sessions, its session phase, its ACK state and its attempts. A game of two players has one link per side; a game of three people has two; a game with an AI seat has one.
- **Link initiator:** the side that sends START and calls `connect` for a link: the host for a link to a guest, the lead guest for the link between the guests.
- **Lead guest:** in a game of three people, the guest whose seat number is lower.
- **Mesh:** the three links of a game of three people, one between each pair of players.

## Intent

R9 kept the engine away from both players of a live game. The owner now allows help but wants it to be visible: a player who plays with an engine at their side should not look like a player who plays alone. The app can show only what its own copy does, so the level is a statement of the player's app, not a proof. The rule therefore ties the reported level to what the play screen really shows. It also closes the two easy loopholes inside this app: switching the guides on and off between two moves, and opening the position in a second tab.

The online game also grows from two players to three, which the offline game has had for a while. The AI seat comes first, because it needs one session per side, like a game of two players. Three people need the mesh. Every move still passes `GameController.play` on every side, and each side binds every seat to the one link that may move it.

## Goals

1. Three help levels, derived from what the play screen shows, with one rule for what counts as AI help.
2. The level in force next to each player's name, live, on every side.
3. The level of every move in MOVE, SYNC, END and the stored game, and a mark on each move made with AI help in the move list, also in saved games.
4. Byte layouts, bounds and a rule for unknown values for every changed or new message.
5. The replacement of rule R9 in the code, the P5 spec, ADR 0007 and `docs/web-ui.md`.
6. A game of three players with an AI seat that the host's app computes and every side checks.
7. A game of three people over a mesh: seats, invitation, sessions, order of moves, merge, phases, drops and ends.
8. Bounds and a relay budget for three links, and the abuse cases they add.
9. Three steps that ship one at a time, each with its own criteria.
10. Retries that are never processed twice, and a "Rebuild connection" control in every live phase (R13).
11. A desynced game that continues as a new game, by default from the common position (R14).

## Non-goals

- Fair play beyond what this app shows. The help level is self-reported; a changed app can report `none` while it uses an engine, and the game address lets a player analyse elsewhere (P5 spec, "Non-goals"; ADR 0006, "Non-goals").
- A game in which the host forbids help. [Open question 13](#open-questions-for-the-owner) asks whether a later version should offer it.
- Help marks in the game address ([Game address](#game-address-and-replay)).
- Players who are not contacts of each other, and the `pskMode 0x02` that ADR 0006 reserves for them.
- A star, in which the host forwards the guests' moves to each other ([open question 1](#open-questions-for-the-owner)).
- More than one AI seat, an AI seat in a game of two players, and an AI whose level changes during the game.
- "Play on for 2nd place" in an online game ([open question 8](#open-questions-for-the-owner)).
- An AI that takes over the seat of a player who dropped ([open question 6](#open-questions-for-the-owner)).
- A player who forwards a co-player's live MOVE to the third side. Only SYNC carries a move from a side that does not own its seat.
- Any change to the session, the handshake, the record layer or the signalling service.

## Constraints

| Rule | Source |
|---|---|
| Every rule in the P5 spec, "Constraints", holds, except the rows "Two players only", "During a live game the app offers no engine work", "A side applies a move of the peer only through `GameController.play(move, 'remote')`" and the non-goal on a `remote` seat beside an engine seat, which this spec replaces | P5 spec |
| A side applies a co-player's move only through `GameController.play`, with the seat of that move named ([Seat binding](#seat-binding-and-validation)) | ADR 0006, "Threats and how the design answers them", row "Malicious contact"; the seat argument is this spec *(proposal)* |
| The help level that a side reports equals the level in force on its play screen; no feature with engine output appears in an online game without raising the level to `ai` | R10, R12 |
| A game address holds the moves and the variant only; no help level, seat or identity | owner decision R4 of 2026-12-10 |
| A side may send any message again at any time; the receiver processes it once, and a copy never ends a game, except by the copy flood bound, which counts no copy while the session is interrupted and for 5,000 ms after the interruption ends ([Part D](#part-d-bounds-relay-budget-and-abuse); [Rate limits for retries](#rate-limits-for-retries)) | R13; the grace: open question 17, decided by delegation on 2026-12-15 |
| Every session runs on the keys of one pair of contacts (`pskMode 0x01`) | ADR 0006, "Session handshake" and "When to revisit", item "Three-player mode" |
| The online mode starts offline at every page load; nothing connects without the player's click | owner decision D8 |
| Draft texts exist in English and German; P6 owns the final wording and keys | P5 spec, "Constraints" |
| No personal data, host name, account ID or home path in a committed file | owner rule on third-party data |
| Tests follow the skills `testing` and `red-green-refactor` | the owner's standing rule; P5 spec |

## Part A: help disclosure

### Help levels

The help level of a side follows from what its play screen shows during an online game. It is not a setting of its own.

| What the play screen shows ([web UI, Move guides](../web-ui.md#move-guides)) | Guide level | Help level |
|---|---|---|
| No mark; the selected piece keeps its highlight | `none` ("Off") | `none` |
| A ring and a dot on each legal target of the selected piece | `targets` ("Targets") | `targets` |
| Piece badges, rated targets, legend, and the advantage strip | `eval` ("With evaluation") | `ai` |
| All of `eval`, plus the marks of the neural network (two players with WebGPU only) | `net` ("With net hints"); a stored `net` that works as `eval` counts the same | `ai` |
| The card "Explain this position", the live figures of the about pages with a snapshot of the live game | only at the help level `ai` | `ai` |
| "Continue from here" during a live game: a new tab with every analysis ([P5 spec, Continuing a position](2026-12-10-online-game.spec.md#continuing-a-position)) | any | `ai` from the click until the player's next move ([The level of a move](#the-level-of-a-move)) |

- **The advantage strip in an online game.** Outside online games the strip runs an engine analysis at every guide level ([web UI, Advantage strip](../web-ui.md#advantage-strip): "That analysis now runs at every guide level in a two-player game"; three players use `evaluate3` at every level). In an online game, from the phase `starting` to `over`, the strip and its analysis run only at the help level `ai` *(proposal)*. Below `ai` the play screen shows one line in its place ([Draft texts](#draft-texts-for-p6)). Games against the engine keep the strip at every level.
- **"Explain this position".** In an online game the card appears only at the help level `ai`. Its existing rule still disables it for every variant other than the classic game on 4 or 5 rows (`isClassicAnySize`), so it stays disabled in every game of three players.
- **Net hints** exist for two players only (`web/src/guides/preference.ts`, line 3), so a game of three players never shows the level `net`.
- **Changing the level.** The player changes the guide level in the card "Move guides" during the game, as today. The app changes no stored setting by itself, as R9 already required.
- **The phases.** The rule holds from `starting` to `over`, like the R9 rule it replaces. In `over`, in a continuation and in a saved game, every feature returns, and nothing is reported any more.

Origin: owner decisions R10 and R12 of 2026-12-14 ("which help: none, targets, AI"). The mapping, the strip rule and the rule for "Continue from here" are this spec. The list of features comes from `docs/web-ui.md`, sections "Move guides", "Advantage strip", "Net hints" and "Explain this position and live figures", read on 2026-12-14.
Rationale: a level that follows from the screen cannot drift from it: the app cannot show an evaluation while it reports `none`. The strip shows engine output, so at `none` or `targets` it would hand the player an evaluation that the co-players do not see in the report. The alternative, to count the strip as `ai` for everyone, would make every player `ai`, and the report would say nothing ([open question 2](#open-questions-for-the-owner)).
Limits: the level describes this app only. A second app, a copied link in another tab, a book or a friend is not reported. "Continue from here" covers only the tab that the live game opens.

### The level of a move

- **Rule.** The level of a local move is the highest level in force on this side since its previous local move, in the order `none` < `targets` < `ai`. For the first local move of the game, the window starts when the game starts. The stored record keeps the highest level of the open window in the field `pendingHelp` ([Storage for three players](#storage-for-three-players)): the side raises it with a store write before any engine output appears, and the store write of each local move sets it to the level in force right after that move, not to `none`. A move of the AI seat does not change it. After a reload, the window starts at `resume()` with the stored `pendingHelp` *(proposal)*.
- **"Continue from here".** A click on it during a live game puts `ai` in force until the player's next local move; the level in force then falls back to the guide level.
- **Moves while waiting.** A move that the player makes while a link is waiting (P5 spec, "Sessions and reconnect", item "Moves while waiting") gets its level by the same rule. SYNC carries it with the move.
- **The AI seat.** Every move of the AI seat has the level `ai`.
- **The start position** of a continued game has no levels: its moves carry `0x03` "not recorded", and the move list shows them as the start position.

Origin: R12. That every move carries a level is workflow wording ([Terms](#terms)); the reading "the highest level since the previous move" and `pendingHelp` are this spec *(proposal)*.
Rationale: the advantage strip and the guides show their output while the co-players move too. Reading only the level that is in force when the player moves would let a player look at the evaluation, switch to `none` and move unmarked. The highest level since the previous move closes that path without a timer. `pendingHelp` closes it across a reload too, at the cost of one stored byte.
Limits: a player who switches to `ai` by mistake marks the next move, also if they saw nothing ([open question 5](#open-questions-for-the-owner)).

### Messages

Every layout of this section replaces the layout of the P5 spec in place. Version `0x01` of the game protocol has not been released, so the version byte stays `0x01`, as for the change of the CHALLENGE of 2026-12-10 (P5 spec, "App signals"). If the online mode is released before step 1 ships, step 1 raises the version to `0x02` instead. Step 1 builds every layout of this spec in its final form, including the fields for three players. Until step 2 ships, a side answers a CHALLENGE with three players with DECLINE `unsupported` (P5 rule 4).

#### Game messages

Every game message starts with the version and a type byte. Integers are unsigned and big-endian. A help byte holds `0x00` none, `0x01` targets or `0x02` ai.

| Type | Name | Bytes after version and type | Size | Change |
|---|---|---|---|---|
| `0x01` | HELLO | game ID (16); players (`0x02` or `0x03`); sender's seat; host seat; AI seat (`0xFF` for none); jump; rows; camps; help byte, the sender's level in force | 26 | the role byte becomes the sender's seat; players, AI seat and help are new |
| `0x02` | SYNC | n (`u16`); the n packed moves; the n levels, 2 bits each in move order, zero-padded to whole bytes | 4 + ⌈14n/8⌉ + ⌈n/4⌉ | the levels are new |
| `0x03` | MOVE | ply (`u16`); move (`u16`); help byte, the level of this move | 7 | the help byte is new |
| `0x04` to `0x07` | ACK, RESIGN, LEAVE, REJECT | as in the P5 spec | 4, 4, 4, 5 | none |
| `0x08` | HELP | help byte, the sender's new level in force | 3 | new |
| `0x09` | LINKED | none: "all my links have passed their first HELLO"; only in a game of three people ([Invitation](#invitation-with-two-guests), rule 9) | 2 | new *(proposal)* |

A body is malformed in each case of the P5 spec, "Layouts", and in these cases too:

- A help byte of MOVE, HELP or HELLO is above `0x02`.
- A 2-bit level of SYNC is `0x03` at a ply at or after the game's start ply, or a padding bit after the levels is set.
- In HELLO: players is not 2 or 3; the sender's seat or the host seat is not below the player count; the AI seat is neither `0xFF` nor below the player count; the AI seat is not `0xFF` in a game of two players; a non-`0xFF` AI seat equals the sender's seat or the host seat.
- A MOVE of the AI seat carries a help byte other than `0x02`.

A malformed body is a protocol violation, as in the P5 spec: REJECT `protocol` and `desync`. An unknown value is never read as another level, because a receiver that guessed would show a level that the sender did not report. A later layout raises the version (P5 spec, "Decided", row "Version of the game protocol").

Examples, computed on 2026-12-14 with a Python packer written from [Terms](#terms) and the P5 spec, "Packed moves", outside the code under test:

- The MOVE at ply 5 of the move from cell 1 to cell 2, made with AI help: `01 03 00 05 02 01 02`.
- HELP with the level `ai`: `01 08 02`.
- The SYNC of the history [1 to 2 with no help, 120 to 0 with AI help]: `01 02 00 02 02 0B C0 00 20`. The levels pack as the bits `00 10` and four zero bits.
- HELLO of the game ID `00 01 … 0F` from the guest on seat 1, three players, host on seat 0, AI seat 2, adjacent jumps, 4 rows, closed corners, level `targets`: `01 01 00 01 02 03 04 05 06 07 08 09 0A 0B 0C 0D 0E 0F 03 01 00 02 00 04 00 01`.

#### When HELP and the levels travel

- **HELLO.** Each side sends its level in force with every HELLO, so the co-player has it before the first move of each session. The receiver checks HELLO as in the P5 spec, "Session protocol", step 2, with one change. Instead of "a role opposite to its own", the sender's seat must be the seat that this side binds to the link ([Seat binding](#seat-binding-and-validation)). The player count, the host seat and the AI seat must equal the game's; any difference gives REJECT `mismatch` and `desync`.
- **HELP.** When the level in force on this side changes, the side sends HELP on every link whose session has passed the peer's HELLO. It sends at most one HELP per link in 1,000 ms (decided by delegation on 2026-12-15, open question 14); a change within that time waits, and only the latest level goes out. A link without such a session gets the level with its next HELLO.
- **Receiving HELP.** HELP is allowed in the session phases "after HELLO, before the peer's SYNC", "after SYNC, before the peer's ACK" and `playing` (P5 spec, "Session protocol"); in any other phase it is a protocol violation. If more than 10 HELP arrive on one session within 5,000 ms, then the receiver answers REJECT `protocol` and ends the game with `desync` (decided by delegation on 2026-12-15, open question 14). An honest side sends at most 6 in that time. A HELP that arrives within the grace after an interruption does not count ([Rate limits for retries](#rate-limits-for-retries)).
- **MOVE.** The level of the move travels in the MOVE. A MOVE does not change the level in force that the receiver shows; HELP and HELLO do.
- **SYNC and END.** Both carry the level of every move. END gets a seat byte `by` and the levels, in the layout of SYNC: version; game ID; kind; `by`; n (`u16`); the n packed moves; the n levels. Size 21 + ⌈14n/8⌉ + ⌈n/4⌉. `by` is the seat that resigned, left, found the desync or took back a move, and `0xFF` for `finished` ([Ending a three-player game](#ending-a-three-player-game)). The kind byte holds `0x00` resigned, `0x01` left, `0x02` desync, `0x03` finished and, since 2026-12-18, `0x04` undone ([END kind `undone`](#end-kind-undone)); a kind above `0x04` is malformed.

Origin: R12. The level in HELLO and in every move, the type `0x08`, the byte `by`, the layouts and the strict rule for unknown values are this spec *(proposal)*. The 1,000 ms and the 10 in 5,000 ms were decided by delegation on 2026-12-15 (open question 14).
Rationale: one byte per move costs nothing in a message of 7 bytes, and a level per move in SYNC lets the merge repair the levels of lost moves together with the moves. HELP is the first game message that the game's turn does not bound, so it gets its own rate bound.
Limits: the levels are self-reported; the receiver checks only their form. The bound of 10 HELP in 5,000 ms counts arrivals. An ICE restart can hold an honest side's HELP for up to 30,000 ms and then deliver them together: 12 HELP sent one per 1,000 ms can arrive within milliseconds. The grace, which lasts while the session is interrupted and for 5,000 ms after the interruption ends, keeps that burst from counting ([Rate limits for retries](#rate-limits-for-retries)). The formal model has no time and checks neither this bound nor the grace.

### Merge with levels

The history element of the merge (P5 spec, "Merge of histories") becomes the pair of a move and its level. Two histories are equal at a ply only when both the move and the level are equal. A ply whose move is equal and whose level differs counts as "neither is a prefix of the other": REJECT `conflict` and `desync`. An extension brings its levels with its moves.

Origin: P5 spec, "Merge of histories"; R12. Treating the level as part of the history element is this spec.
Rationale: every level comes from the seat owner's MOVE, so honest sides never differ. A side that changes a level of another seat changes the record of a move that it does not own.
Limits: a difference in a level ends a game that the rules would let go on.

### What each side shows

- **Next to each name.** The seats card ("Players", key `seats_heading`) shows next to each player's name a badge with that player's level in force: the local player's own level too, so the player sees what the others see. While a link is not `playing`, the badge of that co-player shows the last level received, marked "last known". The AI seat shows "AI player" with its strength instead of a level.
- **When a co-player's level changes,** a polite live region announces it once, for example "[name] now plays with AI help."
- **In the card "Move guides"** of an online game, one line under the level choice says that the other players see the level, and that moves made with AI help are marked.
- **In the move list** (`MoveList` in `web/src/ui/Panels.tsx`), every move with the level `ai` gets the mark "AI" (German "KI") after its move text, with the accessible name "made with AI help". Moves with `targets` or `none` get no mark *(proposal)*. The moves of a start position show as the start position. The marks are text, so colour is not their only cue.
- **The result card and a saved game** show, for each person, how many of their moves had AI help.
- **The incoming challenge** says that help is allowed and that everyone sees it.

The texts stand in [Draft texts for P6](#draft-texts-for-p6).

Origin: R12 (the co-players see which help a player uses). The badge next to each name and the move list marks are workflow wording ([Terms](#terms)); the badge on the own name, the live region, the summary and the unmarked `targets` moves are this spec *(proposal)*.
Rationale: the own badge shows the player what the co-players read about them, which makes the disclosure visible before it surprises anyone. Marking only `ai` keeps the move list readable; the stored level of each move keeps the finer data.
Limits: the drafts had no hallway test (ADR 0007, row B7).

### Storage of the levels

The stored game record ([Storage for three players](#storage-for-three-players)) gets the field `help`: the base64url text of the packed levels, one per move of `moves`, 2 bits each, in the SYNC layout. A game of 375 moves needs 126 characters. The forward-only rule of the P5 spec, "Storage", extends to `help`: a write replaces a running record only when its levels equal the stored ones at every stored ply and add one level per added move.

Origin: R12; marks in saved games are workflow wording. The field and its layout are this spec *(proposal)*.
Rationale: one layout for the wire and the store needs one packer and one parser.
Limits: a record of the layout before this spec has no `help` field; the store skips it as invalid (P2 spec, "Validation on load"). The online mode has not been released, so only test devices hold such records.

### Game address and replay

The game address stays `#g=v1.<history>` with the variant fields (P5 spec, "The address of an online game"; owner decision R4). It holds no help level. Consequences:

- A copied link, a game address in the browser history and a reloaded page show the moves without marks.
- After a reload, "Go online" and "Resume", the stored record brings the levels back.
- "Open" on a saved game shows the dialog "Continue this game?" with the step control. P6 passes the record's levels to the dialog in memory, so the step control and the move list show the marks. The address still holds moves and variant only.
- The workflow wording asks for marks in a replay from a link where the data exist. A link holds no levels, so a replay from a link has no marks ([open question 4](#open-questions-for-the-owner)).

Origin: owner decision R4 of 2026-12-10; R12. The consequences are this spec.
Rationale: a link may travel anywhere; a level in it would tell any reader how a named game was played, and R4 keeps every field but moves and variant out.
Limits: a player who keeps only the link of a finished game loses its marks.

### Changes to the hints rule

`web/src/game/hints-policy.ts` holds the R9 predicate `hintsAllowed` and `LIVE_PHASES`; only `hints-policy.test.ts` calls them. Step 1 replaces the module's rule:

| Today | After step 1 |
|---|---|
| `hintsAllowed(onlineGame)`: false while the online game is live | `helpLevelOf(guideLevel, netAvailable)`: the help level of [Help levels](#help-levels); and a rule that, while the online game is live, shows the advantage strip, the card "Explain this position" and the about snapshot only at the help level `ai` |
| header comment: R9, "no engine work for either player" | header comment: this spec, R10 and R12 |
| `LIVE_PHASES`: `starting`, `syncing`, `playing`, `waiting-for-opponent` | unchanged |

The R9 text that changes with step 1, by section:

- **P5 spec.** Each of these passages gets a pointer to this spec:
  - the TL;DR sentence "While a game against a person runs, the app offers no engine hint …";
  - Goal 11, and the Non-goal on fair play, which names "the hints rule";
  - the Constraints row "During a live game the app offers no engine work";
  - the draft text "Hints and analysis are off while you play against a person";
  - section "Hints and analysis", criterion 46 and the "Decided" row "Hints";
  - open questions 3, 10 and 11.
- **ADR 0007:** row 10 of "Owner decisions this ADR builds on" quotes R9 and says that R9 changes no data. R10 and R12 do change data, so the row gets R10 to R12 and names row D16 ([Other documents that must follow](#other-documents-that-must-follow)).
- **`docs/web-ui.md`:** "Guide levels", "Advantage strip" and "Explain this position and live figures" get the online rule. The sentence of the three-player indicator "The indicator is shown only at the guide level 'With evaluation'" contradicts section "Advantage strip" and `web/src/app/PlayScreen.tsx`, lines 184 to 189, which show it at every level. The sentence changes to match the code.
- **`web/design/online/`:** the sentence "no engine helps during a live game" in `web/design/online/README.md` and the states 8.1 and 8.10.

Done on 2026-12-15 for the text: the P5 spec, ADR 0007 (row 10, D16, W-CONSENT, W-DETAILS), `docs/web-ui.md` and `web/design/online/README.md` state R10 and R12 and keep R9 as history. The design states 8.1 and 8.10 are not redrawn yet.

Origin: R10; that it replaces R9 for live games is an inference of this spec ([Terms](#terms)). The function name is a proposal; the role of the module stays: one pure rule for the play screen, the guides and the explain card.
Rationale: one rule decides for every feature, as the header comment of `hints-policy.ts` says today.
Limits: the rule binds this app only.

### Privacy of the help level

The help level is game data about the player's use of the app: which help they had on the screen, and for which move. Each co-player receives it end-to-end encrypted, and each device stores it with the game for the retention of saved games (90 days, at most 200 games; P5 spec, "Retention of saved games"). It leaves no device except to the co-players; no server can read it.

- **ADR 0007, row D16** names it: "the help level of each player and of each move" under "Data", and the co-players under "Who receives it".
- **Consent text.** Layer 1 (W-CONSENT) and layer 2 (W-DETAILS) say that the other players see the help level ([Draft texts](#draft-texts-for-p6), consent rows). Until the first public release the consent version stays 1.0 and only the hash changes (ADR 0007, "Consent record and versioning"). ADR 0007 lists "a new category of data" as a material change. So if the online mode is released before step 1, the consent version rises and the app shows W-CHANGE (row S4).

Origin: ADR 0007, "Data inventory", row D16, and "Consent record and versioning", list of material changes. R12; that the level is self-reported is workflow wording.
Rationale: the player should learn before the first game that the co-players see their help, not from a badge in the middle of it.
Limits: whether the help level counts as a new category of data is a legal question; this spec treats it as one to be safe.

## Part B: games of three players

### Who can play a three-player game

All three players are contacts of each other: the host has both guests as contacts, and each guest has the other. Every session and every app signal uses the keys of one pair (`sealSignal(this.#keys(c), …)` in `web/src/online/transport/hub.ts`; `connect()` throws `RangeError('unknown contact')` without a contact, `web/src/online/transport/index.ts`, line 421). ADR 0006 reserves `pskMode 0x02` "for the three-player mode, which a later ADR defines" and with it players who are not contacts. A mesh of contacts needs no such mode: each of its three sessions is an ordinary session of one pair.

A game with an AI seat (step 2) has one person besides the host and needs only that one pair.

A contact ID is the base64url text of the contact's identity fingerprint (`validContact` in `web/src/online/contacts/records.ts` rejects a record whose `id` is not `b64url(fp)`). So the host can name the co-guest to a guest by the fingerprint, and the guest finds the contact under the same ID.

Origin: ADR 0006, "Session handshake" (`pskMode`) and "When to revisit", item "Three-player mode (P5): a new ADR defines `pskMode 0x02` and the introduction of players who are not contacts". ADR 0007, "Controls": "In a three-player game, a co-player may not be one of the player's contacts. That case does not exist in v1". The precondition is this spec *(proposal)*.
Rationale: the precondition keeps the crypto suite and the threat model of ADR 0006 unchanged. Each owner sends its moves over sessions that authenticate it; a move that another side relays in a SYNC is checked against the owner's own MOVE or SYNC when that arrives ([Moves and ACKs](#moves-and-acks-with-two-peers), duplicate row).
Limits: three friends of whom two have never paired cannot play; they pair first. A star through the host would lift that limit, at the cost of trusting the host with the guests' moves ([open question 1](#open-questions-for-the-owner)).

### Seats and what the host decides

The host decides, and the CHALLENGE carries:

- **Variant:** as in the P5 spec, plus the player count, 2 or 3. The ranking rule is `first`: the game ends when the first seat finishes.
- **Seats:** the host's seat, and for each other seat either a contact or, in a game of three, the AI. At most one seat is the AI. Seat 0 moves first, then 1, then 2. P6 may offer "random"; the host's app then draws before it sends.
- **AI strength:** for the AI seat, one of the five strength levels of the start dialog ("Beginner" to "Maximum", keys `level_1` to `level_5`; index 0 to 4 of `NODE_LEVELS`, `web/src/app/game-url.ts`, line 7). No custom node budget.
- **Start position:** new or continued, as in the P5 spec.

#### The CHALLENGE

The CHALLENGE (`0x10`) replaces the layout of the P5 spec; every other app signal keeps its layout, except END ([When HELP and the levels travel](#when-help-and-the-levels-travel)).

| Field | Bytes | Values |
|---|---|---|
| version | 1 | `0x01` |
| game ID | 16 | random, from `newGameId()` |
| jump, rows, camps | 3 | as in the P5 spec |
| players | 1 | `0x02` or `0x03` |
| host seat | 1 | below the player count |
| your seat | 1 | the receiver's seat; below the player count, not the host seat |
| third seat | 1 | the seat that is neither the host's nor the receiver's: `0x00` none (two players), `0x01` a person, `0x02` the AI |
| co-guest | 32 | for `0x01`: the co-guest's identity fingerprint; otherwise all zero |
| AI strength | 1 | for `0x02`: 0 to 4; otherwise 0 |
| kind | 1 | `0x00` new, `0x01` continued |
| n | 2 | 0 for new; 1 to `moveLimit` − 1 of the variant with its player count for continued |
| start position | ⌈14n/8⌉ | the n packed moves |

The size is 60 + ⌈14n/8⌉ bytes. The largest, a continued game of three players on 5 rows with 374 moves, has 715 bytes and 954 base64url characters. `moveLimit` is 300 for three players on 4 rows and 375 on 5 rows (`web/src/game/variant.ts`).

A receiver drops the CHALLENGE, as it drops every malformed app signal in the P5 spec, in each of these cases:

- Players is not 2 or 3, or a seat is not below the player count.
- The host seat equals the receiver's seat.
- The third seat is not `0x00` in a game of two players, or is `0x00` in a game of three.
- The co-guest bytes are not all zero although the third seat is not `0x01`.
- The co-guest is the receiver's own fingerprint or the host's.
- The AI strength is not 0 although the third seat is not `0x02`, or it is above 4.

Examples, computed on 2026-12-14 with Python's `base64.urlsafe_b64encode`, outside the code under test, with the game ID `00 01 … 0F`, adjacent jumps, 4 rows, closed corners and a new game:

- Two players, host seat 1, the receiver on seat 0: `AQABAgMEBQYHCAkKCwwNDg8ABAACAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`.
- Three players, host seat 0, the receiver on seat 1, a person on seat 2 whose fingerprint is 32 bytes `AA`: `AQABAgMEBQYHCAkKCwwNDg8ABAADAAEBqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqoAAAAA`.
- Three players, host seat 0, the receiver on seat 1, the AI on seat 2 at strength 3: `AQABAgMEBQYHCAkKCwwNDg8ABAADAAECAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAAA`.

DECLINE (`0x12`) keeps its reasons. A guest that lacks the co-guest as a contact answers nothing by itself ([Invitation](#invitation-with-two-guests), rule 3).

Origin: R11 (one seat may be an AI). That the host assigns the seats is workflow wording ([Terms](#terms)); the layout and the fixed length are this spec *(proposal)*.
Rationale: a fixed head of 60 bytes for every challenge keeps the parser free of cases, at the cost of 33 unused bytes in a game of two players. The fingerprint names the co-guest by a value that both guests know, because the contact ID is the fingerprint.
Limits: the CHALLENGE tells a guest the co-guest's fingerprint also when the guest does not have that contact. A fingerprint is public by design (it stands in every invite link, ADR 0006), but the guest learns that the host knows that person. A host learns that both guests are contacts of each other only from a challenge that a guest saw and accepted.

### Invitation with two guests

```mermaid
sequenceDiagram
  participant H as host
  participant A as guest on seat 1
  participant B as guest on seat 2
  H->>A: probe; CHALLENGE (your seat 1, third seat: B)
  H->>B: probe; CHALLENGE (your seat 2, third seat: A)
  A-->>H: ACCEPT
  B-->>H: ACCEPT
  H->>A: START (session H-A)
  H->>B: START (session H-B)
  Note over A: A is the lead guest (lower seat)
  A->>B: probe; START (session A-B)
  Note over H,B: three sessions open; HELLO, SYNC, ACK on each
```

The rules of the P5 spec, "Rules of the invitation", hold per contact, with these changes:

1. **Probe both.** Before the CHALLENGEs, the host probes each guest. If one is `offline`, then `challenge()` returns `offline` and sends nothing.
2. **Two CHALLENGEs, one game.** The host sends one CHALLENGE to each guest, with the same game ID and the same start position. Each guest's answer window runs 120,000 ms from its own arrival; the host waits 130,000 ms from the later `sent` (P5 rule 5).
3. **The guest's checks.** Before the prompt, a guest checks in this order: the rate stamp (P5 rule 3); `ensureVariant`; the start position (P5 rule 13). If the co-guest is not a contact, or the guest hides its presence from the co-guest, then the prompt shows with "Accept" disabled and a line that says why; the guest's player can decline, or turn the setting off. The guest sends DECLINE only when its player declines or the window ends, with the reason `0x00` in both cases, so the host cannot tell a missing contact from a refusal *(proposal)*.
4. **The IP notice per co-player.** The prompt shows W-IP or the line of row S8 of ADR 0007 for the host and for the co-guest, each by the stored choice for that contact. Above them stands the line for a game of three of W-IP. It names the co-guest and says that the guest's app connects to both ([The IP address in a game of three people](#the-ip-address-in-a-game-of-three-people)).
5. **Both accept.** When both ACCEPTs have arrived within the window, the host sends START to each guest. A guest that receives the host's START knows that the game is on.
6. **One declines or does not answer.** The host sends CANCEL `the game could not start` (reason `0x02`) to the guest who accepted, and its own game ends as `not-started` with the detail of the missing guest (`declined`, `busy`, `unsupported`, `no-answer`). The host's view offers "Play with the AI instead of [name]" *(proposal)*. It sends a new challenge to the guest who accepted, with a new game ID and the AI on the free seat. That guest must accept again.
7. **Glare.** A crossed challenge between the host and one guest follows P5 rule 9 for that pair. If the host yields, it withdraws its whole game: CANCEL `withdrawn` to both guests.
8. **Busy, incoming.** A three-player challenge counts as the host's one incoming challenge (P5 rule 3). A guest that is busy answers DECLINE `busy`.
9. **Start of the game.** This rule replaces, for a game of three people, the sentence of P5 "Session protocol", step 2, that a passed HELLO starts the game *(proposal)*:
   - A passed first HELLO moves its link on through SYNC and ACK to `playing`, as in P5.
   - When the first HELLO of each of its two links has passed, a side sends LINKED once on each open session, and on each later session after the peer's HELLO. LINKED is allowed in the session phases that allow HELP; a LINKED in a game of two players is a protocol violation, and a second LINKED on one session is a copy that changes nothing ([Retries](#retries-without-double-processing)).
   - A side starts its game, that is, stores it and calls `newGame` or `loadGame`, only when both its links have passed a first HELLO and a LINKED has arrived on each link. Then all three links have opened at least once. Until then the game phase stays `starting`, the side sends no MOVE, and a MOVE that arrives waits in the queue of P5 (at most 8) until the start.
   - If a side has sent LINKED on no link 300,000 ms after its ACCEPT left (guest) or the last ACCEPT arrived (host), then it sends CANCEL `the game could not start` to every co-player and ends as `not-started`, `start-failed` (P5 rule 10) *(proposal)*. No side has started then, because no side starts without a LINKED from each co-player, so P5 rule 8 ends the co-players' games too. A side that has sent LINKED on at least one link waits for the missing LINKED without a deadline; "End game" stays.
   - A CANCEL from a co-player ends a game that has already started, as a LEAVE of that co-player does *(proposal)*. This replaces P5 rule 8, by which a started side ignores a CANCEL, for a game of three people. A side that has sent LINKED on one link only can still cancel by hand while another side has started; without this item, that side would wait alone with a stored game ([Formal model](#formal-model), finding F4).

A game with an AI seat (step 2) has one guest and runs the P5 invitation unchanged, with the AI named in the CHALLENGE.

Until the screens of step 3 exist, a build declines every CHALLENGE whose third seat is a person: the runner's capability `threePeople` is off unless `createOnlineGames()` gets `threePeople: true`, and then the guest answers DECLINE `unsupported` at most once per contact in 10,000 ms, with no prompt ([P5 spec](2026-12-10-online-game.spec.md), rule 4; commit `8ddc0de` of 2026-12-16). Slice 7 of the [UI spec](2026-12-15-online-ui.spec.md) turns it on in `web/src/online/ui/load-network.ts`. Rule 3 above, which shows the prompt with "Accept" disabled, applies only once it is on.

Origin: R11; P5 spec, "Rules of the invitation". Rules 1 to 9 of this section, LINKED and the AI offer of rule 6 are this spec *(proposal)*. The deadline condition "LINKED on no link" and the CANCEL item of rule 9 follow finding F4 of the [formal model](#formal-model).
Rationale: a guest who accepted a game of three people did not accept a game with the AI, so rule 6 asks again instead of changing the seats of an accepted game. No new app signal is needed. Without LINKED, the host would start after its own two links and could move while the guest link never opens; its game would then run on while both guests end as `not-started`. A side that has sent no LINKED knows that no honest side has started, so its deadline cannot leave a started side behind (lemma `FixedDeadline`). A CANCEL by hand ends every game that it reaches, started or not (lemma `P5_CancelEndsEveryGame`).
Limits: a three-player game starts only when all three apps are online within the windows. The co-guest's presence is not probed before the challenge, only by the lead guest after START. A side that has sent LINKED on one link and crashes before its start sends no CANCEL. The other sides then wait until their players end the game ("End game"), as for a dropped player ([open question 6](#open-questions-for-the-owner)).

### The IP address in a game of three people

The mesh gives each guest a session with the co-guest. So a guest's IP address reaches the co-guest as well as the host. It travels in the connection candidates of the setup messages and, on a direct path, in every packet (ADR 0007, row D10). The host chose the co-guest; the guest did not. The co-guest is one of the guest's contacts ([Who can play](#who-can-play-a-three-player-game)), but the guest did not pick that contact for this game.

- **Consent text.** Layers 1 and 2 say that both other players can see the address when three people play. They say that the challenger chooses the third player, and that the guest sees who it is before accepting. The texts are the bullet on the IP address in W-CONSENT and a new line in W-DETAILS ([Draft texts](#draft-texts-for-p6), consent rows).
- **Challenge prompt.** Before the guest can accept, the prompt names the co-guest in the line for a game of three of W-IP. Below it, W-IP or the line of row S8 stands once for the host and once for the co-guest ([Invitation](#invitation-with-two-guests), rule 4).
- **Hide my IP address.** The global setting relays both sessions of the guest, so neither the host nor the co-guest gets the address. The per-contact setting relays only the session with that contact.
- **The host** sends its address only to the two guests whom it chose. Its challenge screen shows W-IP or the line of S8 per guest and needs no extra line.

Origin: owner decision R11; ADR 0007, "Controls", section "The IP address in a game of three people", and rows D10, S7 and S8. On 2026-12-15 a review found that the consent texts and this spec named only one other player. The prompt line and the per-session effect of the setting are this spec and ADR 0007 *(proposal)*.
Rationale: Article 13(1)(e) of the General Data Protection Regulation (GDPR) asks for the recipients (ADR 0007, row R16). The guest learns the name of the co-guest and can hide the address before it leaves the device.
Limits: a game with the AI seat (step 2) adds no recipient, because the AI runs on the host's device. Whether the co-guest is a new category of recipient is a legal question. If so, the new sentences are a material change of the consent text. ADR 0007 proposes to treat them as one if the online mode is released before step 3 ships.

### The mesh: links, sessions and attempts

| Link | Link initiator | Who sends RETRY |
|---|---|---|
| host – guest | the host | the guest |
| guest – guest | the lead guest (the guest on the lower seat) | the other guest |

- **Every P5 session rule holds per link:** START, `expectOffer` with the announced session ID, the 15,000 ms of the session protocol (they close a session only while no side holds a SYNC; [Merge with two peers](#merge-with-two-peers), item "The sync window can pause"), the cause table, "Play directly this time", "Try later" (P5 spec, "Sessions and reconnect").
- **START from the co-guest.** A guest honours a START from its co-guest when the sender is the lead guest of its loaded game and the game is not `over`; today `#onStart` accepts START only from the host (`web/src/online/game/runner.ts`, lines 826 to 839). It never honours a START from a contact who is not a co-player.
- **The lead guest's first attempt** follows the host's first START.
- **Automatic attempts in a game of three people.** The host starts at most one automatic attempt per 20,000 ms over both its links, and takes two broken links in turn. The lead guest starts at most one automatic attempt per 30,000 ms on the guest link *(proposal)*. A game of two players and a game with an AI seat keep the 15,000 ms of the P5 spec.
- **Why these numbers.** P5 set 15,000 ms so that "a relayed resume stays within `RL_TURN`", 5 `room.open` per 60 s per IP pseudonym (`signal/wrangler.jsonc`, line 20). Both sides of a relayed session send `room.open` (P4 spec, "Path"), and `signal/src/rendezvous.ts`, `roomOpen`, checks `RL_TURN` for each. With the numbers above, the host sends at most 3 per 60 s. A guest, however, could be asked for 3 attempts of the host and 2 of the lead guest, plus attempts on demand ("Reconnect", RETRY). A hostile lead guest could even send START every 2,000 ms. Over the limit, `roomOpen` answers `rate_limited` (`signal/src/rendezvous.ts`, line 662), which fails that session with `relay-unavailable` and pauses the client's billed frames (`signalling-client.ts`, lines 604 to 612), so the other link suffers too.
- **One attempt budget per side.** In every online game, each side spends at most 4 `room.open` per 60 s over all its links, attempts on demand and rebuilds included, which leaves one for a renewal (decided by delegation on 2026-12-15, open question 14). R13 extends this budget from games of three people to games of two ([Rate limits for retries](#rate-limits-for-retries)). A START, RETRY or "Reconnect" that would go over the budget waits until a slot is free; it is neither honoured at once nor dropped.
- **Sessions per instance.** The host and each guest hold 2 sessions in a game of three people, one in a game with an AI seat. The P4 bound of 1 session per contact and 3 in total (`MAX_SESSIONS_TOTAL` in `web/src/online/transport/index.ts`, line 60; `MAX_SESSIONS` in `web/src/online/transport/acceptance.ts`, line 18) stays and leaves one place free.
- **Channel IDs.** P5 rule 12 holds: one channel ID per contact and instance. A guest adds one for its co-guest.
- **Glare on the guest link.** Only the lead guest connects. If both guests call `connect` anyway, P4's glare rule keeps the session of the smaller fingerprint (`acceptance.ts`, lines 136 to 146).

Origin: P4 spec, "Sessions at a time"; P5 spec, "Sessions and reconnect", Rationale (`RL_TURN`). The mesh is workflow wording ([open question 1](#open-questions-for-the-owner)); the lead guest, the attempt cadence, the budget per side and the START rule are this spec *(proposal)*.
Rationale: one initiator per link avoids glare, as P5's "the host is I" does. The lower seat is known to both guests from their CHALLENGEs, so the rule needs no extra signal.
Limits: while the lead guest's tab is gone, the guest link waits, as a guest waits for its host in P5.

### Seat binding and validation

Each side binds every seat to exactly one source:

| Seat | On the host | On a guest |
|---|---|---|
| the local seat | the local player | the local player |
| a guest's seat | the link to that guest | the co-guest's seat: the link to the co-guest |
| the host's seat | — | the link to the host |
| the AI seat | the host's AI driver ([Part C](#part-c-the-ai-seat)) | the link to the host |

- **Controller.** Every seat that this side does not play is a `remote` seat of the controller, the AI seat included. `GameController.play` takes the seat: `play(move, { remote: seat })` accepts a move only while `seat` is on turn and is a `remote` seat; `play(move)` still plays the local `human` seat. The setup functions and `checkedSeats` allow one `human` seat and one or two `remote` seats, in a game of two or three players (today `web/src/game/game.ts`, lines 319 to 325, and `setup.ts`, `isRemoteSetup`, allow exactly one `remote` seat in a game of two).
- **Runner.** A MOVE that arrives on a link is applied only when the seat on turn is bound to that link; otherwise REJECT `not your turn` and `desync`. This replaces the check `remoteOnTurn: c.isRemoteTurn()` of `moveVerdict` (`match.ts`), which would let guest A move guest B's seat.
- **No `engine` seat in an online game.** The host's controller does not run the AI through `engineLoop`, because `play()` lets an engine answer before it returns (`game.ts`, line 202), and the runner would then send the wrong ply and acknowledge two moves for one.
- **The workflow's name `engine-from-host`** does not exist in the code; the binding of the AI seat to the host's link replaces it.

Origin: ADR 0006, row "Malicious contact"; P5 spec ("one method checks local and remote moves"). The source table and `play(move, { remote: seat })` are this spec *(proposal)*.
Rationale: the seat check stays in the one method that checks every move, as the P5 spec wants ("one method checks local and remote moves"). The binding makes a co-player unable to move a seat that is not theirs, also when that seat is a `remote` seat too.
Limits: the host owns the AI seat, so a hostile host can play any legal move for the AI. The guests see only legal moves.

### Moves and ACKs with two peers

- **A local move.** The side plays it, stores it, and sends one MOVE with its ply and level on every link whose session is `playing`.
- **ACK per link.** This replaces the P5 rule "When an ACK with n = L arrives for the local move that waits …" *(proposal)*. Each link keeps an ACK queue, oldest first, of the MOVEs that it sent and that wait for an ACK: the local moves, and on the host the moves of the AI seat. An ACK is valid only when its n equals the ply + 1 of the oldest entry, and it removes that entry. An ACK whose n is at most the highest n accepted on this session is a copy and changes nothing (R13). Any other ACK while the ACK queue is empty, or with another n, is a protocol violation, except the peer's ACK of this side's SYNC, which the item "The sync window" of [Merge with two peers](#merge-with-two-peers) decides. The peer's ACK of this side's SYNC removes every entry whose ply is below its n, because the merge has settled those moves. `unconfirmed` is per co-player, 10,000 ms after the oldest entry left (P5 spec). Example: the host on seat 0 sends its move of ply k, then the AI's move of ply k + 1; the guest's ACKs k + 1 and k + 2 are both valid, although the host's history already has length k + 2 when the first one arrives.
- **Answering a MOVE.** A receiver acknowledges each MOVE on the link it came from, with the length of its history after it applied the move. In a game with one link, the peer sends its ACK before its own next MOVE on one session, because each side handles its messages one at a time. In a game of three people this does not hold: the peer can learn this side's move from a SYNC of the third side and move before this side's MOVE reaches it. Its ACK of that MOVE then comes later and is valid ([Formal model](#formal-model), finding F2).
- **A move one ply early, or again.** A MOVE can arrive before the move of the ply before it, which came from the third side on another session. In a game of three people a MOVE can also arrive after a SYNC has already relayed it. In every game a MOVE can arrive again as a copy (R13). When a MOVE arrives in `playing`, the receiver decides by the first matching row; L is the length of its history:

| Case | Answer | The receiver's game |
|---|---|---|
| ply < L; the seat of that ply is bound to this link; the stored move and level at that ply equal the MOVE's | ACK with ply + 1 | unchanged; a copy, or a relayed move now confirmed by its owner |
| ply < L; the seat of that ply is bound to this link; the stored move or level differs | REJECT `conflict` | `desync` |
| only in a game with one link (two players, or an AI seat): the ACK queue of this link is not empty *(proposal: no such row in a game of three people)* | REJECT `protocol` | `desync` |
| ply = L + 1; the seat of ply L is the third seat, which is bound to another link; the seat of ply L + 1 is bound to this link; no move is held yet | none yet: the receiver holds the MOVE | it applies the held MOVE right after the move of ply L, by the rows below, and then sends ACK on this link |
| ply, move and level equal the held MOVE *(proposal)* | none; the release of the held move sends its one ACK | unchanged; a copy of the held MOVE |
| ply ≠ L in any other case | REJECT `wrong ply` | `desync` |
| the seat on turn is not bound to this link | REJECT `not your turn` | `desync` |
| the level is not `ai` on a move of the AI seat | REJECT `protocol` | `desync` |
| `play(move, { remote: seat })` rejects with `IllegalMoveError` | REJECT `illegal move`; an illegal move that a SYNC adds gets REJECT `conflict` instead ([Merge with two peers](#merge-with-two-peers)) | `desync` |
| `play` rejects for another reason, or the store write fails | LEAVE on every link | `over`, `local-error` |
| `play` resolves and the store write succeeds | ACK with L + 1 | the move is on the board |

- **A held move waits** at most until the end of its session. If the session ends first, the receiver drops the held MOVE; the SYNC of the next session brings it again. After each merge, a held move whose ply is now below L goes through the two duplicate rows of the table, and one whose ply is L goes through the whole table. A copy of the held MOVE, which R13 allows its owner to send, changes nothing; a MOVE of the held ply with another move or level is no copy and gives REJECT `wrong ply` ([Formal model](#formal-model), finding F5).
- **No forwarding.** A side never sends a co-player's MOVE to the third side. The third side gets each move from its owner, or from a SYNC.

Origin: P5 spec, "Moves: validation and answers"; R11; R13 for copies in every game. The ACK queue per link, the duplicate rows, the held move and its bound are this spec *(proposal)*. Row 3 only with one link, and the row for a copy of the held MOVE, follow the findings F2 and F5 of the [formal model](#formal-model) *(proposal)*; the model proves row 3 safe in a game with one link.
Rationale: two sessions give no order between them, so a side can see the move of ply L + 1 first. Holding one move covers exactly that race; anything further ahead cannot come from an honest side, because no side moves before it has the move before its own. A SYNC can relay a move whose own MOVE is still in flight on an interrupted session, so the same move can arrive twice; the duplicate rows confirm it instead of ending the game. They also catch a forged relay when the owner's MOVE arrives.
Limits: a held move costs one slot of memory per side. A third side whose session stays slow delays the game but cannot change it.

### Merge with two peers

The merge of the P5 spec runs on each session, between this side and that peer, with the levels of [Merge with levels](#merge-with-levels). The items "Each added move names its seat", "The level of the AI seat", "An honest extension holds at most two moves" and "The sync window" hold from step 2 on, because a SYNC from the host can bring the host's move and the AI's; within "The sync window", the tolerance of one third-seat ply and the session end for another n hold only for games of three people. The items "A relayed move" and "A conflict on one session" hold for games of three people. Changes:

- **Each added move names its seat.** Each added move passes `play(move, { remote: seat })` with the seat of its ply; P5's `play(move, 'remote')` and its sentence "An honest extension holds at most one move" do not apply to a game of three. An added move, in a SYNC or an END, of a seat that this side owns, meaning its local seat and, on the host, the AI seat, that this side lacks is a conflict (`desync`; for a SYNC also REJECT `conflict`): a side stores each move of its own seats before it sends it. The AI seat is a `remote` seat of the host's controller, so `play` alone would accept such a move.
- **An illegal added move is a conflict.** An added move in a SYNC or an END that `play` rejects with `IllegalMoveError` is a conflict, also for the AI seat (`desync`; for a SYNC also REJECT `conflict`). This is the P5 row "one move of that extension fails `play`". REJECT `illegal move` answers a live MOVE only ([Moves and ACKs](#moves-and-acks-with-two-peers)). The formal model decides both cases the same way: `ExtVerdict` in `docs/verification/online-mesh/Node.dfy` gives `Conflict` for an illegal added move, and row 8 of `OnMove` gives `IllegalMove` for an illegal MOVE.
- **The level of the AI seat.** An added move of the AI seat whose level is not `0x02`, in a SYNC or an END, gives REJECT `protocol` and `desync`.
- **An honest extension holds at most two moves,** because the two co-players can both have moved while this side was away. The merge does not rely on that count; `play` decides every move.
- **A relayed move.** A move of the third seat that arrives in a SYNC from a peer that does not own the seat counts like any other move that passes `play`. When the owner's MOVE or SYNC brings that ply, the duplicate rows of [Moves and ACKs](#moves-and-acks-with-two-peers) or the merge compare it, and a difference ends the game with `desync`.
- **The sync window.** From this side's SYNC on a session until the peer's ACK, this side makes no local move and no AI move. P5 step 4 compares the peer's ACK with this side's length right after the merge of that session, counted before a held MOVE that the merge releases is applied *(proposal)*. In a game of three people it also accepts an n that is one higher or one lower, when that one ply belongs to the third seat: that move can be in flight on the other link, and its owner delivers it by the held-move row. In a game of three people, any other n ends the session, not the game: the side closes the session with the cause `lost`, and the SYNC of the next session compares the histories *(proposal)*. Such an ACK can come from an honest peer that left the session after its merge and then moved ([Formal model](#formal-model), finding F7). In a game with one link, any other n stays a protocol violation, as in P5.
- **The sync window can pause** (game of three people; built in commits `9d403d1` to `2424e8a` of 2026-12-15, *proposal*). The 15,000 ms of P5 step 5 run per link. Two cases stop them:
  - *The holding side.* A side that is still `starting` holds a peer's SYNC that carries moves it lacks, until its start ([Invitation](#invitation-with-two-guests), rule 9). While it holds that SYNC, the window of that link stands still and keeps the time that is left. When the side has started and handled the held messages, the window runs on with that time.
  - *The peer.* The peer cannot see the hold. It pauses only when the SYNC that it sent on the session carried more moves than the SYNC that it received there, because only then can the other side hold it. For that link, a window of `START_WINDOW_MS`, 300,000 ms from the merge of the received SYNC, replaces the 15,000 ms; 300,000 ms is the longest that a side holds a SYNC.

  Every other missing ACK still closes the session at 15,000 ms. A pause ends with its session, and the next session starts with a full window. While a link is `syncing` and its window is paused, the view sets `links[].syncPaused` ([Phases and the view for three](#phases-and-the-view-for-three)).
- **A conflict on one session ends the game for all three:** REJECT `conflict` on that session and END `desync` to both co-players.

Origin: P5 spec, "Merge of histories" and "Session protocol", step 4; R11. The changes are this spec *(proposal)*. The end of the session for a wrong ACK, the baseline before a held MOVE and the residual risk of equivocation follow the findings F7, F9 and F1 of the [formal model](#formal-model). The answer `conflict` for an illegal added move keeps the P5 merge table and matches `ExtVerdict` of the formal model. The pause of the sync window: the owner's message of 2026-12-15 asked for a sync indicator without a countdown ([P6 spec](2026-12-15-online-ui.spec.md#the-sync-indicator), "The sync indicator"). The code comments and the header of `web/src/online/game/mesh-game.syncpause.test.ts` call the pause on both ends an owner decision of that day. Its wording is not in the repository, so this spec marks the pause, the peer rule and the cap of 300,000 ms as proposals.
Rationale: accepting a relayed move lets a game go on while one player's session is down, and a forged move cannot survive the owner's next MOVE or session. Without the tolerance of one third-seat ply, a move of the third side that crosses a SYNC on the other link would end honest games with `desync`. Without the pause, both ends closed the session 15,000 ms after it opened while one side held a SYNC until its start. A review of 2026-12-15 measured a new session of the pair every 20,000 ms, each with its `room.open` on a relayed path.
Limits: the peer infers the hold from the move counts. If its SYNC carried more moves, it waits up to 300,000 ms instead of 15,000 ms for a missing ACK. That also holds when the other side has started and does not answer, for example because it hangs or is hostile. The holding side has no cap of its own: its pause ends with its start or with the session. The formal model has no time, so the pause does not re-open it. A hostile guest can forge a move of the other guest towards the host and so force a `desync`. The host starts every session and can force a SYNC at will, so it can forge a guest's move or level towards the other guest in the same way. Either could end the game anyway by leaving. Any side can also send different legal moves of the same ply to the two other sides (equivocation). Each MOVE comes from the seat's owner on the seat's link, so both pass every row of the MOVE table, and the two honest boards differ without a `desync` until those two sides compare histories in a new session between them or in an END; that merge then ends the game with `conflict`. This spec accepts equivocation as a residual risk, like the forged relay *(proposal; [open question 16](#open-questions-for-the-owner))*. The [formal model](#formal-model) shows the run (finding F1). A merge reports two builds that disagree on the rules as `conflict`, not `illegal move`. The over screen then names the common ply and suggests no update.

### Phases and the view for three

The game phase of the P5 spec stays one value per side. With two links it follows from the link phases, by the first matching item:

1. `starting` until the game has started ([Invitation](#invitation-with-two-guests), rule 9);
2. `syncing` while any link is between this side's SYNC and the peer's ACK ([Merge with two peers](#merge-with-two-peers), item "The sync window"); a paused sync window does not change the phase;
3. `waiting-for-opponent` while at least one link waits;
4. `playing` while every link is `playing`.

A side may move in `waiting-for-opponent` when its seat is on turn, as in the P5 spec; in `starting` and `syncing` it may not.

The view of the P5 spec changes:

| Field | Today (`web/src/online/game/types.ts`) | After this spec |
|---|---|---|
| `OnlineVariant` | jump, rows, camps | adds `players: 2 \| 3` |
| `GameBase.contactId` | the one opponent | removed; `seats` names every co-player |
| `GameBase.localSeat`, `hostSeat` | `Side` (0 or 1) | `Player` (0 to 2) |
| `GameBase.seats` | — | one entry per seat: who plays it (`local`, a contact ID, or `ai` with its strength), its help level in force (`none`, `targets`, `ai`, or `null` for the AI seat and before the first HELLO), and `lastKnown: true` while its link is not `playing` |
| `GameBase.links` | — | one entry per link: the co-player's seat, its session phase, its waiting cause, `auto`, `path`, `interrupted`, `unconfirmed`, and `rebuildAt`: the time at which a waiting rebuild may start, or `null` ([Rebuild connection](#rebuild-connection)); `syncPaused`: `true` while the link is `syncing` and its sync window is paused ([Merge with two peers](#merge-with-two-peers), item "The sync window can pause"), so that P6 shows "Sync paused" instead of a timer *(proposal)* |
| `playing.turn` | `'local' \| 'remote'` | `'local'` or the seat on turn |
| `over` | reason, detail | adds `by`: the seat that resigned, left, reported the desync or took back a move, or `null`; for a received END, its byte `by`. For `desync` also `commonPly` and `cause` ([Restarting a desynced game](#restarting-a-desynced-game)); both are `null` for every other reason. For `undone` and `opponent-undid` also `undoPly` ([Part G](#part-g-taking-back-a-move-in-an-online-game)), which is `null` for every other reason |
| `incoming[]` | `hostSeat` | adds `players`, `seat` (the receiver's), `third` (`none`, a contact ID, or `ai` with its strength) |

`challenge(contactId, { variant, hostSeat, start })` of the API for P6 becomes `challenge({ variant, seats, start })`, with one entry per seat: `me`, a contact ID, or `ai` with a strength. It returns the P5 results, and `not-contacts` when the two guests are not both contacts of the host.

Origin: P5 spec, "View type" and "API for P6"; R11. The fields are this spec.
Rationale: a link list lets P6 show one connection line per co-player, which the P5 texts already name by `[name]`.
Limits: a game of two players keeps one link, so its view looks as before, with `seats` added.

### A player drops

| Who drops | What the others see | How the game goes on |
|---|---|---|
| a guest | the links to that guest wait (`waiting-for-opponent`, cause `lost`); the host makes automatic attempts for 600,000 ms, as in the P5 spec | the other two play until the dropped guest's seat is on turn, then they wait. "Reconnect" and "End game" stay |
| the host | each guest's link to the host waits; only the host can start those sessions again, so the guests send RETRY and wait | the guests play until the host's seat or the AI seat is on turn, then they wait. The guest link stays |
| the lead guest, for the guest link | the other guest's link to the lead guest waits | as for any guest |

The game pauses; it does not end by itself and no AI takes over *(proposal)*. Any player ends it with "End game", which is a leave ([Ending a three-player game](#ending-a-three-player-game)).

Origin: P5 spec, "Sessions and reconnect" and "Reload, other tabs and suspended games". Pause, among pause, AI takeover and end, is this spec's recommendation *(proposal)*.
Rationale: phones drop and reload often (P5 spec, Rationale of "Reload"), and the P5 game survives that by waiting. An AI that takes over a seat changes the game that the absent player accepted; ending at once would end most games on a bad network.
Limits: a player who never comes back blocks the other two until one of them ends the game ([open question 6](#open-questions-for-the-owner)).

### Ending a three-player game

| Event | This side sends | All sides |
|---|---|---|
| a board outcome: the first seat finishes, the move limit, no legal move | the final MOVE or its ACKs; END `finished` to both co-players | `over`, `board` |
| a player resigns | RESIGN on every open session; END `resigned` to both | `over`, `resigned` on that side, `opponent-resigned` with `by` on the others; the game ends without a winner *(proposal)* |
| a player leaves from `syncing` on: `leave()`, "End game", "Go offline" | LEAVE on every open session; END `left` to both | `over`, `left` or `opponent-left` with `by` |
| a side finds a violation or a conflict | REJECT on that session; END `desync` to both | `over`, `desync` with `by` |
| an engine or store failure | LEAVE on every open session; END `left` to both | `over`, `local-error` on that side, `opponent-left` on the others |
| a player takes back a move (R15) | END `undone` to both, no game message ([Part G](#part-g-taking-back-a-move-in-an-online-game)) | `over`, `undone` on that side, `opponent-undid` with `by` on the others |

- **END to all.** The side that resigns, leaves or finds the desync sends END once to each co-player with its own seat as `by`; an END `finished` carries `0xFF`. A side whose game ends because a RESIGN, LEAVE or (in a game of three people) CANCEL of co-player X arrived sends END to the other co-player with X's seat as `by`. A side that receives an END for a live game merges its history, applies the kind and `by` for the whole game, and relays the END to the other co-player with the received kind and `by` unchanged. Every side then reaches `over`, also without a session to the side that ended the game. A receiver drops an END whose `by` is `0xFF` with another kind than `finished`, or is otherwise not below the player count.
- **RESIGN and LEAVE in a game of three players.** This replaces the P5 rule "accepted when its ply is L or L − 1" *(proposal)*. In a game of three people, the histories of two honest sides can differ by up to two plies that are in flight on the other links, so a RESIGN or LEAVE is accepted when its ply is between L − 2 and L + 2. In a game with an AI seat, it is accepted when its ply is between L − 2 and L, because the host's move and the AI's move can both be in flight towards the guest when the guest resigns or leaves ([Formal model](#formal-model), finding F6). The receiver drops a held move; the history of the END merge then completes the record.
- **END as a reply in a game of three people.** P5 "END as a reply" also answers for a record with `opponent-resigned` (kind `resigned`) or `opponent-left` (kind `left`), with the stored `by`, because the side that ended the game may not be the one that asks.
- **`end` on the controller.** A resignation in a game of three calls `end({ kind: 'resigned', side })`, whose outcome means "this seat gave up and the game ended without a winner"; P6 shows the text of three players. In a game of two players it keeps its P5 meaning, "the other seat wins".
- **No "Play on for 2nd place"** in an online game: `continuePlay` rejects with a `remote` seat (`game.ts`, lines 177 and 178).

Origin: P5 spec, "Ending a game"; R11. The end for all, the meaning of resign with three players, the byte `by`, the ply range and the END relay are this spec *(proposal)*.
Rationale: the engines keep the pieces of a finished seat on the board under full ranking, but have no rule for a seat that gave up, so the game cannot go on as a game of two. One rule, "any end ends it for all", needs no new outcome. Without `by`, a side that learns the end from a relayed END would blame the relayer.
Limits: a player who is behind can end a game that the other two would finish; leaving gives no result (P5 open question 5). A relayed `by` is the relayer's claim; that is proportionate, because any end ends the game for all anyway. After RESIGN, LEAVE or `desync`, the saved games of honest sides can differ in their last plies, up to 2 in a game of three, because a side whose game is over ignores later ENDs (P5 spec, "Ending a game", item "Races"); when every side is honest, one saved game is then a prefix of the other ([Formal model](#formal-model), F9).

## Part C: the AI seat

- **Where it runs.** On the host, and only there. The host's runner asks the app shell for the AI's move with a new dependency `chooseMove(variant, history, strength)`, which runs the engine of the session at that strength. It applies the result with `play(move, { remote: aiSeat })`, stores it, and sends it as MOVE with the level `ai` on every link whose session is `playing`.
- **When it runs.** The host's runner asks for the AI's move only when the AI seat is on turn, no message of a peer waits for handling, and every link is `playing` or `waiting-for-opponent`; never between this side's SYNC and the peer's ACK. It checks this after it has sent the ACK of a received move, after a local move has been stored and sent, when a link reaches `playing`, and at `resume()`. If the history length or the game phase changed while the engine thought, the runner discards the result and asks again. On a link that waits, the next SYNC carries the AI's move. The guest's ACK of a local move and of the AI's move follow the ACK queue of [Moves and ACKs](#moves-and-acks-with-two-peers). A move that a peer sends while the AI is on turn is answered by the row "the seat on turn is not bound to this link".
- **On the guests.** The AI seat is a `remote` seat bound to the host's link. A guest checks each AI move with `play` against its own engine's legal moves. The engine build of the guest does not matter, because only the host chooses.
- **Strength.** The host chooses it in the challenge; it does not change during the game. The seats card shows it on every side.
- **While the host is away,** the AI cannot move. The game waits when the AI seat is on turn ([A player drops](#a-player-drops)).
- **When the host leaves,** the game ends for all ([Ending](#ending-a-three-player-game)).
- **A failure of the host's engine** ends the game as `local-error` on the host, with LEAVE and END.

Origin: R11 (one seat may be an AI). One computing side and a check of every move are workflow wording ([Terms](#terms)); the host as that side, `chooseMove` and the moment of the request are this spec *(proposal)*.
Rationale: one chooser means one move; several builds may choose differently for the same position (P5 spec, "The remote seat", Limits). The host already starts every session and holds the game's choices. Asking only when no message waits keeps the ACK and the ply of every message exact, which the P5 runner would break if the engine answered inside `play`.
Limits: a hostile host can play the AI badly or well at will; the guests see only legal moves. The AI thinks on the host's device, so a slow device slows the game for all.

## Part D: bounds, relay budget and abuse

| Item | Value | Source |
|---|---|---|
| Sessions per side | 2 in a game of three people, 1 otherwise; P4 allows 3 in total and 1 per contact | P4 spec, "Sessions at a time" |
| Relay rooms per game | up to 3, one per pair token; each 4,000,000 bytes and 7,200,000 ms; 16,000,000 bytes per token and day (the day counted in Coordinated Universal Time) | `signal/src/limits.ts`, lines 67 to 69 |
| Bytes per pair, honest game | in the order of the P5 estimate, under 100,000 bytes for 30 minutes; a game of three is longer (300 or 375 plies) and each move travels on two links, so the service relays about 3 times the bytes of a game of two (inference, not measured) | ADR 0008, "One honest relayed game of 30 minutes" |
| DO requests, relayed game | about 25 per pair, so about 75 for a game of three with three relayed links (inference) | ADR 0008 |
| Rooms that one IP pseudonym opens | at most 3 (`MAX_OPEN_ROOMS_PER_PSEUDONYM`), counted for the side whose `room.open` opened the room first; a side has at most 2 links, so it opens at most 2 rooms per game | `signal/src/limits.ts`, line 70; `rendezvous.ts`, `roomOpen` |
| Automatic attempts, game of three people | the host at most one per 20,000 ms over both links; the lead guest at most one per 30,000 ms | this spec *(proposal)*; `RL_TURN` |
| `room.open` per side, every online game | at most 4 per 60 s over all links, automatic attempts, attempts on demand and rebuilds included, enforced by the side that spends them | decided by delegation on 2026-12-15 (open question 14); `RL_TURN`; R13 |
| Copies | a side sends at most one copy of a message per link per 2,000 ms; more than 10 received copies of game messages on one session within 5,000 ms end the game, except within the grace after an interruption | the 2,000 ms: this spec *(proposal)*; the 10 in 5,000 ms: decided by delegation on 2026-12-15 (open question 14); R13 |
| Game message | at most 1,024 bytes; the largest valid one, a SYNC of 375 moves with levels, has 755 | P5 spec; this spec |
| App signal payload | at most 2,048 characters (decided by delegation on 2026-12-15, open question 14), up from 1,024; the largest valid one, an END of 375 moves with `by` and levels (772 bytes), has 1,030; the largest CHALLENGE has 954 | this spec, lengths computed on 2026-12-14 with Python; P4 carries blobs up to 16,384 bytes (P4 spec, "WebSocket relay", Limits) |
| HELP | sent at most once per 1,000 ms per link; more than 10 received within 5,000 ms on one session end the game, except within the grace after an interruption | decided by delegation on 2026-12-15 (open question 14) |
| Grace after an interruption | while a session is interrupted and for 5,000 ms after the interruption ends, no arrival of HELP or of a copy counts towards its bound of 10 in 5,000 ms, and the waiting game messages of that session may reach 64 | decided by delegation 2026-12-15 (open question 17); confirmed by the owner on 2026-12-18 |
| Held moves | at most 1 per side | this spec |
| Received game messages waiting | at most 8 per session, so 16 per side with two sessions; at most 64 per session within the grace after an interruption and while the session is interrupted | P5 spec; the 64: decided by delegation 2026-12-15 (open question 17); confirmed by the owner on 2026-12-18 |
| Answer window | 120,000 ms per guest from its arrival; the host waits 130,000 ms from the later `sent` | P5 spec, rule 5 |
| Incoming challenges | 1 per contact, 96 in total; a three-player challenge counts once, for the host | P5 spec |
| Channel IDs, sequence keys | 1 per contact and instance; bounded by the 96 contacts, so lemma B-L11 holds | P5 spec, "Obligation of the security argument" |
| Moves in SYNC, END, the record | `moveLimit` of the variant: 200 or 250 for two players, 300 or 375 for three | `web/src/game/variant.ts` |

Abuse cases that this spec adds:

- **A HELP flood:** bounded by the 10 per 5,000 ms; the queue of 8 still bounds slow handling. Within the grace, that is, while the session is interrupted and for 5,000 ms after, only the queue of 64 bounds it.
- **A copy flood** (R13): each copy of MOVE or SYNC costs the receiver one ACK; more than 10 copies on one session within 5,000 ms end the game, and the queue of 8 bounds slow handling. Within the grace, that is, while the session is interrupted and for 5,000 ms after, only the queue of 64 bounds it.
- **A forced interruption:** a hostile peer can interrupt the session's path on purpose. No flood bound counts the HELP and copies that it sends while the session is interrupted and for 5,000 ms after. Only the queue of 64 and the processing time bound them, and each copy of MOVE or SYNC still costs one ACK. The transport bounds the interruption itself: the session leaves `interrupted` when its path returns. It ends when a restart stays unanswered for 30,000 ms, or after 3 restarts in a row that do not reach `connected` ([P4 spec, Interruptions and ICE restarts](2026-12-08-online-transport.spec.md#interruptions-and-ice-restarts)). The peer might deliver messages while the receiver's session is still interrupted, and so use the whole interruption (inference, not tried). The peer can repeat this with each interruption. A residual risk, accepted as proportionate: the same peer can end the game at any time anyway, by leaving or with a conflicting move ([abuse argument](../online-abuse-and-client-security-argument.md#residual-risk-the-flood-grace-after-an-interruption)).
- **A forged relayed move,** by a guest or by the host: ends the game with `desync` when the owner's MOVE or next session arrives ([Merge with two peers](#merge-with-two-peers)).
- **Equivocation,** by any side in a game of three people: it sends different legal moves of one ply to the two others. The two honest boards differ until those two sides compare histories, which then ends the game with `desync`; a residual risk ([Merge with two peers](#merge-with-two-peers), Limits; [open question 16](#open-questions-for-the-owner)).
- **A guest that moves another seat:** REJECT `not your turn` by the seat binding.
- **A host that names a stranger as co-guest:** the guest sees a prompt that it cannot accept, learns only a fingerprint, and answers like any refusal.
- **A co-player who spends the other side's `RL_TURN` budget** with START or RETRY: the budget of 4 per 60 s makes the excess wait instead of failing the receiver's other link.
- **One room over its budget** drops the sender's whole signalling connection (close 4005, `signal/src/rendezvous.ts`), which ends every session on it (`web/src/online/transport/index.ts`, lines 147 to 152): for the host, both links of a game of three.
- **Two players behind one IP address** cannot use the WebSocket relay between them (`room.open` ignores holders with the same pseudonym; P4 spec, "Path", Limits). A direct path still works; a pair in which one hides the IP address cannot connect, and the game cannot start.
- **Signalling pacing:** two sessions per side need about 20 billed frames against a client bucket of 10 that refills 1 per second (`signalling-client.ts`), so a start of three may take about 10 s longer (inference, not measured).
- **Offers:** each pair keeps its 50 offers per contact and day (the day counted in Coordinated Universal Time); the host spends them on two contacts.

Origin: the numbers come from the files and specs named in the table, read on 2026-12-14; the values marked *(proposal)* are this spec; the values marked "decided by delegation" are the delegated answers of 2026-12-15 to the open questions 14 and 17.
Rationale: every new message and table has a bound that a test can check, as the P5 spec requires for its own.
Limits: the relay figures are estimates; nobody has measured a game of three.

## Part E: offline default, game address, saved games, contacts

- **Offline default (D8).** Nothing changes: every page load starts offline, and only the player's click connects. A suspended game of three resumes on "Resume", and only the links of that side start again: the host attempts both guests, a guest sends RETRY to the host, and the lead guest attempts its co-guest.
- **Game address.** A game of three players writes `#g=v1.<history>&p=3` with `j`, `c` and `t` as for a local link, and never `s`, `h`, `l` or `r`. Today a three-player address requires `s` (`web/src/app/game-url.ts`, lines 9 and 168), and a three-player link continues at once without the dialog ([web UI, Start dialog](../web-ui.md#start-dialog)). An address with `p=3` and without `s` opens "Continue this game?", like a two-player link without `h`. No address holds a help level ([Game address and replay](#game-address-and-replay)).
- **Saved games** keep every move with its level ([Storage for three players](#storage-for-three-players)). "Open" passes the levels to the dialog in memory.
- **Deleting a contact** asks, as R6 requires, whether the games with that contact go too, and preselects "Keep the games". The number counts every saved game in which the contact played, also games of three. "Delete the games too" deletes those games, also when the third player is another contact. "Keep the games" removes the contact ID from those games and keeps its name as the seat's label *(proposal)*.

Origin: owner decisions D8, R4 and R6; P5 spec, "Interplay with the offline default", "The address of an online game" and "Storage". The address of three players and the meaning of the deletion are this spec.
Rationale: one record per game holds every co-player; deleting it is the only way to remove a contact's moves from it, and the question already names the count.
Limits: deleting a contact also deletes the games of three in which another contact played, if the player chooses so.

### Storage for three players

The record of the P5 spec, "Storage", changes:

| Field | Today (`web/src/online/contacts/records.ts`) | After this spec |
|---|---|---|
| `contactId`, `label` | the one opponent | replaced by `seats` |
| `seats` | — | one entry per seat: `{ kind: 'local' }`, `{ kind: 'contact', contactId: string \| null, label: string }` or `{ kind: 'ai', strength: 0..4 }` |
| `contactIds` | — | the contact IDs of `seats` that are not `null`, for the index |
| `players` | — | 2 or 3 |
| `hostSeat` | 0 or 1 | 0 to 2 |
| `help` | — | the packed levels ([Storage of the levels](#storage-of-the-levels)) |
| `pendingHelp` | — | 0 to 2: the highest level since the last local move, starting from the level in force right after that move ([The level of a move](#the-level-of-a-move)) |
| move bound | `decodeMoves(…, 250)` in `runner.ts`; `gameMoveLimit` in `records.ts` | `moveLimit` of the variant with its player count |

- **Migration step 3** of the database `marble-lantern-online` deletes the index `byContact` and creates `byContacts` on `contactIds` with `multiEntry: true` *(proposal)*. "Contact deletion" uses it.
- **Validation** requires the new keys; `contactIds` must equal the non-null contact IDs of `seats`.
- **Forward only:** `id`, `role`, `players`, `hostSeat`, `variant`, `kind`, `startPly`, `createdAt` and each seat's `kind`, `contactId` (except a change to `null`) and `strength` stay; a seat's `label` may change while the record is `running`, because P5 writes the contact's current name with each `putGame`; `moves` and `help` extend; `pendingHelp` may change.
- **What a record never holds** stays as in the P5 spec: no session ID, channel ID, key, token, SDP text, candidate or address.

Origin: P5 spec, "Storage"; P2 spec, "Migrations and versions". The fields and step 3 are this spec.
Rationale: a multi-entry index finds a game from either contact without a second record.
Limits: the record of the P5 layout is skipped as invalid; only test devices hold such records.

## Part F: retries and restart after a desync

This part holds for every online game: two players, an AI seat, and three people. In a game of three people every rule holds per link.

### Retries without double processing

A side may send any game message or app signal again at any time, because it cannot know what arrived. Examples are a rebuilt session and an unclear result of `sendAppSignal`. The receiver processes each message at most once. A copy is allowed in every session phase from the one that allowed its original until `over`. The receiver decides by its row:

| Message | A copy (same game, ply and content) | Same game and ply, other content |
|---|---|---|
| MOVE | ACK with ply + 1, the n of the first ACK; game and store unchanged ([Moves and ACKs](#moves-and-acks-with-two-peers), first row). A copy of a held MOVE changes nothing; the release of the held move sends its one ACK *(proposal)* | REJECT `conflict`; `desync`. At the ply of a held MOVE: REJECT `wrong ply` |
| ACK | no change, when its n is at most the highest n accepted on this session | as in [Moves and ACKs](#moves-and-acks-with-two-peers) |
| SYNC, after the peer's first SYNC on this session | ACK with the n that this side sent for the first SYNC; no merge change | merged by [Merge with levels](#merge-with-levels): a stored ply that differs is a conflict. An added move is a protocol violation, because an honest sender repeats its first SYNC of the session (item "A copy of SYNC" below) |
| HELLO, after the peer's first HELLO | no change; its help byte counts as HELP | REJECT `mismatch`; `desync` (P5 spec, "Session protocol", step 2) |
| HELP, LINKED | no change; a HELP counts toward the 10 per 5,000 ms | HELP: the new level, as any HELP |
| RESIGN, LEAVE, END | the first one ends the game; every later one is ignored, equal or not (P5 spec, "Ending a game", item "Races"); a side relays an END only once | the same |
| CHALLENGE | no change: one prompt; the answer window counts from the first arrival | the copy is dropped, and the first challenge stays |
| ACCEPT | no change while the game that this ACCEPT started is live; an ACCEPT for a challenge that timed out still gets CANCEL (P5 rule 8) | — |
| DECLINE, CANCEL | no change after the first one | — |
| START | no change when its session ID is that of this side's current session or its pending `expectOffer` | a new session ID asks for a new session, as in the P5 spec |
| RETRY | no change while this side's attempt for the game runs, from START until that session opens or fails | — |

- **Where copies come from.** Within one session P4 delivers each record once and in order (P5 spec, "Session protocol"), so a copy is a second record that the sender chose to send. Nothing arrives twice by itself.
- **A copy of SYNC** is the SYNC of that session as first sent, never the sender's current history *(proposal)*. A newer history can hold a move of the third side that the receiver has not received, and no side forwards a third side's move as MOVE, so the receiver would see an added move and end the game ([Formal model](#formal-model), finding F3).
- **Merge by state, not by message.** After a rebuild the side re-sends no MOVE: the SYNC of the new session carries every move, and the merge settles what arrived. A side may still re-send any message; the table makes that safe.
- **Levels survive.** A copy of a MOVE carries the level stored at its ply, not the level in force at the re-send. A merge from SYNC or END adds the levels of the added moves and changes no stored level. It leaves `pendingHelp` as it is; only the store write of the next local move changes it, to the level in force right after that move, not to `none` ([The level of a move](#the-level-of-a-move)).
- **Per link.** In a game of three people each link keeps its own highest accepted n; a copy on one link changes nothing on the other.

This changes these P5 rules, in games of two too:

- "Session protocol": the paragraph "Within one session the record layer delivers every message once … the table treats it as a protocol violation. Across sessions nothing is sent again", and the phase table, which forbids copies of HELLO, SYNC and ACK.
- "Moves: validation and answers": the rows "a local move waits for its ACK" and "ply ≠ L", which come after the copy row; the sentences "An ACK with another n, or an ACK while no local move waits, is a protocol violation" and "The side sends nothing again".
- "Rules of the invitation": rule 3 (a copy of a CHALLENGE) and rule 8 (a copy of an ACCEPT).
- "Sessions and reconnect", item "The guest's side of a START": a START with the session ID of the open session no longer ends that session.
- "Failure modes": the row "The peer sends an illegal, out-of-turn, duplicate or out-of-order move" loses the word "duplicate".
- Criteria 14 ("a duplicate MOVE") and 16 (one forbidden message per phase).

Origin: R13. The copy table, the per-message answers, the rule for game-ending messages and the list of changed P5 rules are this spec *(proposal)*. The rules for a copy of SYNC and of a held MOVE follow the findings F3 and F5 of the [formal model](#formal-model).
Rationale: a side that rebuilt its connection cannot tell what arrived. If a copy ended the game, each retry would turn a network fault into a desync. Comparing content makes a copy harmless and still catches a peer that changes a move it has sent. For RESIGN, LEAVE and END the first message decides, because a game that is over has nothing left to compare.
Limits: a copy of MOVE or SYNC costs one slot of the queue of 8 (64 while the session is interrupted and within the grace after it) and one ACK; [Rate limits for retries](#rate-limits-for-retries) bounds both. A hostile peer can still end the game with other content, as it can by leaving.

### Rebuild connection

- **Where.** On every link, in the phases `starting` after the first START, `syncing`, `playing` and `waiting-for-opponent`, also while a move is unconfirmed and while the path is interrupted. In `waiting-for-opponent` the control is the P5 control "Reconnect". In a game of three people each connection line has its own control.
- **What it does.** The side ends the link's open session with `close('normal')`. Then the link initiator starts an attempt at once: probe, START with a new session ID, `connect`. The other side sends RETRY. Both call `Online.retryNow()` while the signalling connection is not `online`, as "Reconnect" does. The new session runs HELLO, SYNC and ACK, and the merge settles the state.
- **What it does not do.** It ends no game, changes no stored record and sends no old message again. A move made before the click stays stored, and the SYNC carries it.
- **Waiting for the budget.** A click over the budget of [Rate limits for retries](#rate-limits-for-retries) waits for a free slot, and `rebuildAt` tells the view when. A further click while one waits adds nothing.

Origin: R13 ("we must be able to rebuild the connection"). The control in every live phase is the workflow's wording; its rules are this spec *(proposal)*.
Rationale: a half-open TCP connection behind a middle box can look `open` to one side for minutes, so "Reconnect" only while waiting comes too late. The SYNC compares state, so the rebuild needs to know nothing about what was lost.
Limits: each rebuild spends one of the 50 offers per contact and day (P5 spec, "Sessions and reconnect", Limits).

### Rate limits for retries

- **`room.open` per side.** At most 4 per 60 s over all links of a side, in every online game (decided by delegation on 2026-12-15, open question 14). Automatic attempts, attempts on demand and rebuilds share this budget ([The mesh](#the-mesh-links-sessions-and-attempts)). The P5 bounds of 2,000 ms between attempts on demand and of one RETRY per 10,000 ms stay.
- **Copies that a side sends.** At most one copy of a message per link per 2,000 ms *(proposal)*. App signals keep their P5 bounds as well.
- **Copies that a side receives.** If more than 10 copies of game messages arrive on one session within 5,000 ms, then the receiver ends the game with `desync`, detail `protocol` (decided by delegation on 2026-12-15, open question 14). An honest side sends at most 3 in that time. A copy that arrives while the session is interrupted or within the grace after the interruption does not count. Copies of app signals change no state. The P5 bounds per contact limit the replies: one prompt and one END reply per 10,000 ms, one honoured START per 2,000 ms, one honoured RETRY per 10,000 ms.
- **Grace after an interruption.** When an interruption of a session ends, that is, when the session returns from `interrupted` to `open`, the receiver counts no arrival of HELP and no copy towards the bounds of 10 in 5,000 ms for the next 5,000 ms. It counts none while the session is interrupted either, because the transport reports `open` only after it has looked up the new path, and a held burst can arrive before that. In both times the receiver lets up to 64 received game messages of that session wait, instead of 8. Outside these times every bound holds as written. *Decided by delegation 2026-12-15, confirmed by the owner on 2026-12-18* (open question 17).

Origin: R13; the budget of 4 per 60 s comes from [The mesh](#the-mesh-links-sessions-and-attempts) and `RL_TURN`, 5 `room.open` per 60 s per IP pseudonym. Reusing it for every game is the workflow's wording. The numbers were proposals of this spec; the delegated answer of 2026-12-15 to open question 14 decided the 4 per 60 s and the 10 in 5,000 ms, and the one copy per 2,000 ms stays a proposal. The grace answers open question 17 with its second fix, decided by delegation on 2026-12-15; the 5,000 ms and the 64 are that answer's numbers. That the grace also covers HELP and copies while the session is interrupted is part of the same delegated decision; the code holds it in `#inGrace` of `web/src/online/game/runner.ts`.
Rationale: a retry loop must not spend the relay budget of the co-player or flood its queue. Over `RL_TURN`, `roomOpen` answers `rate_limited`, which fails the session with `relay-unavailable`. The grace keeps the burst of an ICE restart from ending an honest game; outside it the receiver keeps its own bound against a hostile peer, which the other fix of open question 17, a bound on what a side sends, would leave to the peer.
Limits: in a game of two, the 15,000 ms of the P5 automatic attempts already spend 4 per 60 s, so a click can wait up to 15 s while automatic attempts run. The bound of 10 received copies in 5,000 ms and the P5 bound of 8 waiting messages count arrivals. An ICE restart can hold an honest side's messages for up to 30,000 ms and deliver them together: 11 copies sent one per 2,000 ms can arrive within milliseconds. The grace keeps such a burst from counting while the session is interrupted and for 5,000 ms after. A burst that arrives later still counts (inference, not measured). A hostile peer can force an interruption and use the grace, possibly for the whole interruption; that residual risk is accepted ([Part D](#part-d-bounds-relay-budget-and-abuse), "A forced interruption"). The formal model has no time and checks neither the bounds nor the grace.

### Confirmed ply and common position

- **Confirmed ply of a co-player.** On this side, for each co-player: the length of the longest prefix of this side's history that the co-player is known to hold, moves and levels. The side takes the largest value of these sources, at least the start ply and at most its own history length:
  1. the co-player's own moves: it holds every ply up to and including its last move in this side's history. Its moves are those of the seats that it owns; the host owns the AI seat.
  2. the n of each ACK of the co-player that this side accepted;
  3. the largest value, over every SYNC and END history of that co-player that this side compared in this game, of the longest common prefix of that history and this side's history. The value lives in memory and is lost on a reload.
- **Common ply and common position.** The common ply c is the smallest confirmed ply over all co-players: one link in a game of two or with an AI seat, both links in a game of three people. The common position is the position after the first c moves of this side's history. When every side is honest, every side holds that prefix ([Formal model](#formal-model), model property MP6). With a faulty side in a game of three people this fails: the faulty side can send different moves of one ply to the two others (finding F1, [Merge with two peers](#merge-with-two-peers), Limits). An ACK confirms a length, not content, so sources 1 and 2 can then name a prefix that the other honest side does not hold.
- **After a desync in a game of three people,** the side takes each co-player's confirmed ply from source 3 only, the histories it compared, and not from that co-player's moves or ACKs *(proposal)*. The formal model proves that this prefix is a prefix of every honest side's history, also with one faulty side. A game of two players or with an AI seat keeps the three sources, because it has no second honest co-player who could hold another history.
- **No new byte** *(proposal)*. ACK, SYNC and END already carry what the sources need. While the over screen of a `desync` shows, the side still reads the history of each END of that game. It uses it only to raise the sender's confirmed ply and changes no stored record; otherwise P5 ignores an END after the end. The alternative, a confirmed ply (`u16`) in ACK or END, costs 2 bytes and says nothing that the history in END does not show.

Origin: R14 and its default ("the longest move history that every honest side has confirmed"). The three sources, the minimum over co-players and the reading of END after the end are this spec *(proposal)*. Source 3 only in a game of three people follows finding F1 of the [formal model](#formal-model) *(proposal)*.
Rationale: the largest value keeps a hostile END from lowering what the co-player confirmed with its moves and ACKs. Source 3 can raise c only within this side's own history, so a lie cannot make this side continue from a position that it does not hold. In a game of three people a length proves no content, so only a compared history counts there.
Limits: when an ACK or an END is lost, two honest sides can compute different common plies. In a game of three people, source 3 alone can give a lower c than the moves and ACKs suggest, down to the largest prefix shared with a history compared with that co-player in this game. The restart sends its start position in the challenge, so the other side sees and accepts a position, not a number. The over screen keeps c in memory; a saved game opened later shows the P5 default of the dialog.

### Restarting a desynced game

- **Over screen.** When the game ends with `desync`, the result card shows the cause when known, and two buttons: "Continue from the common position", the default with the focus, and "Continue from my position". When c equals this side's history length, only the first one shows.
- **What the buttons do.** Each opens the dialog "Continue this game?" of the P5 spec, "Continuing a position", on this side's history H. The step control stands at c or at the length of H. If that position has an outcome, the control stands one ply earlier, as in the P5 spec. The player can still step to any ply. The dialog works on the game address cut to that ply, so the position is a link (R4; R14: "game state as a link").
- **Seats.** The dialog offers the P5 seats and those of this spec: against the engine, two players on this device, or a challenge to the same contacts with new seats. In a game of three people it offers the AI on the faulty seat: the seat of the link on which this side found the desync. A side that learned the desync from a REJECT or an END preselects no seat *(proposal)*.
- **A new game.** A challenge from the dialog starts a new game: a new game ID from `newGameId()`, kind continued with the start position H[0..k), or kind new for k = 0, and the usual invitation. The contacts accept again, and each guest checks the position by P5 rule 13. If two players challenge at once, P5 rule 9 (glare) decides. The old game stays stored with the reason `desync`, unchanged.
- **Cause.** The view's `cause` is the detail of `desync`. For `peer-reported` it is the code of the REJECT that arrived, which the REJECT already carries *(proposal)*. The texts stand in [Draft texts](#retries-and-restart): `mismatch` names different game settings; `illegal-move` and `rules` name different rules and suggest an update; `conflict` names the common ply c, after which the histories differ; `wrong-ply`, `not-your-turn` and `protocol` name a message that does not fit. An END `desync` carries no code, so a side that learned the desync from an END shows no cause. The app does not learn the other app's version, because HELLO carries no app build ([open question 15](#open-questions-for-the-owner), decided by delegation on 2026-12-15).

Origin: R14 and its default. The over screen, the preset of the dialog, the faulty seat and the cause from the REJECT code are this spec *(proposal)*.
Rationale: the P5 dialog already continues any position with any seats, so the restart adds two presets and no new flow. A new game ID keeps the old record and the new game apart, and no forward-only rule has to bend.
Limits: a hostile co-player can hold the common position back by withholding its ACKs, though not below its own last move; "Continue from my position" stays for that case.

## Part G: taking back a move in an online game

Owner decision R15 of 2026-12-18 allows a player to take back a move in an online game. The other sides are warned, and the warning offers a new game from the original position. The owner assumes that the player took the move back after the players agreed, so no co-player is asked first. This part holds for every online game: two players, an AI seat, and three people. Everything in it beyond R15 is a proposal of 2026-12-18.

**Terms of this part.** A **take-back** is the step of Undo in an online game. The **position after the take-back** is the history H[0..k) of the side that took back, where k is the ply of that side's last own move. The **original position** is a side's own stored history: on the side that took back, its history before the take-back; on every other side, its own history when the END arrived, after the merge of the END.

### The take-back ends the game

A take-back never rewrites a history that another side holds. It ends the online game on every side with a new END kind, `undone`. Every side then offers two new games: one from the position after the take-back and one from the original position. Each one starts as a new game with a new game ID, as the restart after a desync does ([Restarting a desynced game](#restarting-a-desynced-game)). The old game stays stored with all its moves and its reason. *(proposal)*

Origin: R15. The end of the game, the END kind and the two restarts are this spec *(proposal)*; the restart through a new game follows R14.
Rationale: the merge, the copy rules and the formal model rely on histories that only grow and stay prefix-comparable ([Formal model](#formal-model), MP1, MP3 and MP4). A history that shrinks on one side while the game goes on would break all three, and every co-player would need a rule for a move that it already holds and that has gone. Ending the game keeps every stored history as it was, and a new game from a chosen position gives the players the board that they agreed on.
Limits: a take-back ends a game of three people for all three. A co-player cannot refuse the take-back; it can only choose the position of the new game, or none.

### What the side that takes back does

- **Where.** Undo stands in the action bar of an online game ([P6 spec](2026-12-15-online-ui.spec.md#online-parts-inside-eager-components), slot `actionBar`). It is enabled in the phases `playing` and `waiting-for-opponent` while this side's history holds a move of the local seat at or after the start ply. It is disabled in `starting`, `syncing` and `over`, and in a continued game before the player's first own move. *(proposal)* As built, `undoPoint` of `web/src/online/game/undo.ts` returns the ply of the last move of the local seat at or after the start ply, or `null`. The play screen (`web/src/online/ui/game-bridge.tsx`) enables Undo when the phase allows it and `undoPoint` over the view's `players`, `localSeat`, `startPly` and `levels.length` is not `null`. The games instance applies the same function.
- **What it takes back.** The last move of the local seat and every move after it. The position after the take-back has the local seat on turn. In a game with an AI seat the host takes back its own last move and the AI's moves after it; the AI seat itself takes nothing back. *(proposal)*
- **Question first.** A dialog asks before anything is sent and starts on "Cancel", as the question before "End game" does (P6 spec, state 8.20). *(proposal)*
- **API for P6.** `undo(): Promise<'ended' | 'not-allowed'>` on the games instance *(proposal)*. It returns `not-allowed` when the rules above forbid a take-back as `undo()` runs, for example because a co-player's END arrived while the dialog was open. It resolves like `leave()`: when every END has been handed to P4, or after 1,000 ms.

After the confirmation the side acts in this order *(proposal)*:

1. It stores the game record as `over` with the reason `undone`, `undoPly` k and its own seat as `by`. `moves` and `help` stay as they were: the record keeps the history before the take-back, so the forward-only rule of the store holds unchanged ([Storage for three players](#storage-for-three-players)).
2. It sends END `undone` to every co-player, with its own seat as `by` and H[0..k) with the levels of those moves. It sends no game message: a RESIGN or LEAVE on the session would end the co-player's game with another reason before the END arrives, because the first game-ending message decides ([Retries](#retries-without-double-processing), row RESIGN, LEAVE, END).
3. It closes each session with `close('normal')` within 5,000 ms (P5 spec, "Ending a game", item "Closing").
4. The board shows the position after the take-back and takes no move; the controller ends with `end({ kind: 'stopped' })`.

The view then shows `over` with the reason `undone`, `by` the local seat and `undoPly` k.

### END kind `undone`

The END keeps the layout of [When HELP and the levels travel](#when-help-and-the-levels-travel) and gets one more kind *(proposal)*:

| Field | Bytes | Value for `undone` |
|---|---|---|
| version | 1 | `0x01` |
| game ID | 16 | the game's ID |
| kind | 1 | `0x04` |
| `by` | 1 | the seat of the side that took back |
| n | 2 (`u16`) | k, the length of the history after the take-back |
| moves | ⌈14n/8⌉ | H[0..k), packed as in SYNC |
| levels | ⌈n/4⌉ | the levels of H[0..k), 2 bits each, as in SYNC |

The size is 21 + ⌈14n/8⌉ + ⌈n/4⌉, as for every END. The version stays `0x01` under the rule of [Messages](#messages): the protocol has not been released. A kind above `0x04` is malformed.

Example, computed by hand on 2026-12-18 from the layouts of SYNC and END, outside the code under test: game ID `00 01 … 0F`, the side on seat 1 took back, and the history after the take-back is the one move from cell 1 to cell 2 without help. The payload is `01 00 01 02 03 04 05 06 07 08 09 0A 0B 0C 0D 0E 0F 04 01 00 01 02 08 00`, 24 bytes. The move packs as the 14 bits `0000001 0000010`, padded with two zero bits to `02 08`; the level `none` packs as `00`.

### What a receiver does

A receiver handles END `undone` like every END (P5 spec, "Ending a game", item "Receiving END"; [Ending a three-player game](#ending-a-three-player-game)), with these rules *(proposal)*:

1. **Drop.** It drops an END `undone` whose `by` is `0xFF`, is not below the player count, is the AI seat or is the receiver's own seat, whose n is below the game's start ply, or whose seat on turn after n moves is not `by`. A dropped END changes nothing.
2. **Merge.** It merges the END's history with its own, as for every END. A prefix of its own history changes nothing. An extension is applied move by move with `play` and stored, which can happen when a move of the side that took back was still in flight. Anything else is a conflict and ends the game with `desync`.
3. **Kind.** After the merge it ends its game as `over` with the reason `opponent-undid`, `by` from the END and `undoPly` n. Its stored record keeps its own history after the merge, which holds at least n moves.
4. **Relay in a game of three people.** It relays the END to the other co-player once, with kind, `by`, n, moves and levels unchanged. For the other kinds the relay keeps kind and `by`; for `undone` it also keeps the history, because that history names the position after the take-back.
5. **Races.** A receiver whose game is already `over` ignores the END (P5 spec, "Ending a game", item "Races"). If a co-player's END arrives at the side that has just taken back, that side keeps `undone`.
6. **END as a reply.** A side whose stored game is `over` with `undone` answers each START and RETRY of that game with END `undone`: its own seat as `by`, its stored moves and levels cut to `undoPly`. A record with `opponent-undid` gets no reply in a game of two, because the co-player itself ended that game; in a game of three people it gets END `undone` with the stored `by` and the history cut to `undoPly`, as `opponent-resigned` does ([Ending a three-player game](#ending-a-three-player-game), item "END as a reply in a game of three people").

### Reasons, view and storage

| Place | Change *(proposal)* |
|---|---|
| `OverReason` (`web/src/online/game/types.ts`) | adds `undone` (this side took back) and `opponent-undid` (a co-player took back) |
| `over.by` | the seat that took back |
| `over.undoPly` | new: n, the length of the history after the take-back, for both reasons; `null` for every other reason |
| `over.commonPly`, `over.cause` | `null` for both reasons |
| `restartOffer(from)` | for both reasons: `'common'` gives the position after the take-back, `start` H[0..`undoPly`) and `ply` `undoPly`; `'mine'` gives the original position, `start` this side's whole stored history and `ply` its length. Both offers keep the contacts on their seats and preselect no AI seat. Today it answers `null` for every reason but `desync` (`web/src/online/game/mesh-game.ts`, `restartOffer`) |
| stored record, `end.reason` | adds `undone` and `opponent-undid` |
| stored record, `end.undoPly` | new: an integer for these two reasons only. Validation on load requires `startPly` ≤ `undoPly` ≤ the number of `moves`, and for `undone` `undoPly` < the number of `moves`; a record that fails is skipped as invalid (P2 spec, "Validation on load") |

### The over card after a take-back

Both sides show a warning card with two buttons, in this order *(proposal)*:

1. "Continue from the position after the take-back", the default with the focus: `restartOffer('common')`.
2. "Continue from the original position": `restartOffer('mine')`.

Each button opens the dialog "Continue this game?" at its ply, as the buttons of the desync card do ([Restarting a desynced game](#restarting-a-desynced-game)): new seats or the same, a challenge, a new game ID, kind continued, or kind new for ply 0. If both players challenge at once, P5 rule 9 (glare) decides. When `undoPly` equals the length of this side's stored history, the two positions are the same and only the first button shows; this happens on a receiver that never got the moves that were taken back. The texts stand in [Draft texts](#taking-back-a-move).

### Histories stay prefix-comparable

The take-back changes no stored history: the side that took back stores its history before the take-back, and only its board shows less. The END carries H[0..k), a prefix of that stored history. The formal model proves that the histories of honest sides are prefix-comparable (MP1), so H[0..k) is prefix-comparable with every honest history: two prefixes of one history are always comparable. A receiver's merge therefore either changes nothing or adds moves of the canonical move list that the model's MP3 describes, and the forward-only rule holds on every side (MP4). The END after a take-back is an END like any other for the merge; only its kind and the over card differ.

Origin: R15 ("warn the other clients", "offer a new game with the original position as an option in the warning"). The rules of this part, the API, the layout, the reasons, the view fields, the stored field and the order of the two buttons are this spec *(proposal)*.
Rationale: an END already reaches every co-player through the service, also when the session broke, and an END as a reply delivers it again later, so the warning arrives the same way as a resignation. The default button continues from the position after the take-back, because the owner assumes that the players agreed on it; the original position stays as the option that R15 asks for. A receiver keeps its own history and offers it as the original position, because it cannot see moves that never reached it.
Limits: the tests reach the extension case of rule 2 of [What a receiver does](#what-a-receiver-does) only in a game of three people. In a game of two, the last move of H[0..k) is always the receiver's own, so an honest END never extends the receiver's history, and an extension that holds a move of the receiver's own seat ends with `desync`. A hostile side can end any game by a take-back, as it can by leaving. Two take-backs that cross, or a take-back that crosses a resignation, give two different results, as two simultaneous resignations do (P5 spec, "Ending a game", Limits). The formal model has no END kind `undone` and does not prove this part; it covers the merge of the END and the forward-only rule that this part relies on ([`docs/verification/online-mesh/README.md`](../verification/online-mesh/README.md), "What is modelled and what is not"; ledger row A18).

## Draft texts for P6

P6 owns the final wording and the keys. `[name]` is a contact's name from the store; `[level]` is one of the three badge texts; `[strength]` is the name of a strength level (`level_1` to `level_5`); `[n]`, `[m]` and `[k]` are numbers. The German badge for `targets` uses the guide level's label "Zielfelder" (key `guides_level_targets`), not the owner's word "Ziele".

### Help disclosure

| Where | English | German |
|---|---|---|
| badge, level `none` | No help | Ohne Hilfe |
| badge, level `targets` | Targets | Zielfelder |
| badge, level `ai` | AI help | KI-Hilfe |
| badge while the link is not `playing` | [level] (last known) | [level] (zuletzt bekannt) |
| the AI seat in the seats card | AI player ([strength]) | KI-Spieler ([strength]) |
| live region, a co-player's level changed | [name] now plays without help. / [name] now plays with targets. / [name] now plays with AI help. | [name] spielt jetzt ohne Hilfe. / [name] spielt jetzt mit Zielfeldern. / [name] spielt jetzt mit KI-Hilfe. |
| line in the card "Move guides" during an online game | The other players see which help you use: [level]. Moves you make with AI help are marked. | Die anderen sehen, welche Hilfe du nutzt: [level]. Züge mit KI-Hilfe werden markiert. |
| line where the advantage strip stands, below the level `ai` | In an online game, the advantage bar and "Explain this position" count as AI help. They appear at "With evaluation", and the other players then see "AI help". | In einem Online-Spiel zählen der Vorteilsbalken und „Diese Stellung erklären“ als KI-Hilfe. Sie erscheinen bei „Mit Bewertung“, und die anderen sehen dann „KI-Hilfe“. |
| mark in the move list | AI | KI |
| accessible name of the mark | made with AI help | mit KI-Hilfe gezogen |
| line under the move list, when a mark or a start position shows | AI: made with AI help. Moves up to ply [k] are the start position. | KI: mit KI-Hilfe gezogen. Die Züge bis Halbzug [k] sind die Ausgangsstellung. |
| confirmation of "Continue from here" during a live game | This opens the position in a new tab with all analysis. The other players will see AI help for your next move. [Continue] [Cancel] | Das öffnet die Stellung in einem neuen Tab mit aller Analyse. Die anderen sehen bei deinem nächsten Zug KI-Hilfe. [Weiter] [Abbrechen] |
| line in an incoming challenge | Move help is allowed. Everyone sees which help each player uses. | Zughilfen sind erlaubt. Alle sehen, welche Hilfe jeder nutzt. |
| result card and saved game, one line per person | [name]: AI help in [m] of [n] moves | [name]: KI-Hilfe bei [m] von [n] Zügen |

### Three players

| Where | English | German |
|---|---|---|
| challenge screen, player count | Players: 2 · 3 | Spieler: 2 · 3 |
| challenge screen, one row per seat | Seat [n]: You · [name] · AI player | Platz [n]: Du · [name] · KI-Spieler |
| challenge screen, two contacts chosen | [name] and [name] must be contacts of each other. | [name] und [name] müssen gegenseitig Kontakte sein. |
| `challenging`, three people | You challenged [name] and [name] to a game of three. Waiting for both answers. The challenge ends in [n] seconds. | Du hast [name] und [name] zu einem Spiel zu dritt herausgefordert. Warte auf beide Antworten. Die Herausforderung endet in [n] Sekunden. |
| `challenging`, one has accepted | [name] accepted. Waiting for [name]. | [name] hat angenommen. Warte auf [name]. |
| not started, one guest missing | [name] declined. / [name] did not answer in time. / [name] is playing another game. [Play with the AI instead of [name]] [Close] | [name] hat abgelehnt. / [name] hat nicht rechtzeitig geantwortet. / [name] spielt gerade ein anderes Spiel. [Mit der KI statt [name] spielen] [Schließen] |
| incoming challenge, three people | [name] challenges you to a game of three with [name]. [who begins] The challenge ends in [n] seconds. [Accept] [Decline] | [name] fordert dich zu einem Spiel zu dritt mit [name] heraus. [who begins] Die Herausforderung endet in [n] Sekunden. [Annehmen] [Ablehnen] |
| incoming challenge, three people, line above the IP notices for the host and the co-guest (the first [name] is the host) | [name] also invited [name] to this game. Your app connects to both of them. Below, you see for each of them whether they get your IP address, and you can change it. | [name] hat auch [name] zu diesem Spiel eingeladen. Deine App verbindet sich mit beiden. Darunter siehst du für beide einzeln, ob sie deine IP-Adresse bekommen, und kannst das ändern. |
| the same line while "Hide my IP address" is on in all games | [name] also invited [name] to this game. Your app connects to both of them. Your IP address stays hidden from both, because you hide it in all games. | [name] hat auch [name] zu diesem Spiel eingeladen. Deine App verbindet sich mit beiden. Deine IP-Adresse bleibt vor beiden verborgen, weil du sie in allen Spielen verbirgst. |
| incoming challenge, AI seat | [name] challenges you to a game of three with the AI player ([strength]). [who begins] The challenge ends in [n] seconds. [Accept] [Decline] | [name] fordert dich zu einem Spiel zu dritt mit dem KI-Spieler ([strength]) heraus. [who begins] Die Herausforderung endet in [n] Sekunden. [Annehmen] [Ablehnen] |
| incoming challenge, hidden from the co-guest | You hide your presence from [name], so this game cannot connect. To accept, turn this off on the contact page of [name]. | Du verbirgst deine Anwesenheit vor [name], deshalb kann dieses Spiel keine Verbindung aufbauen. Um anzunehmen, schalte das auf der Kontaktseite von [name] aus. |
| incoming challenge, the co-guest is not a contact | You do not have the other player as a contact, so this game cannot connect. | Du hast den anderen Spieler nicht als Kontakt, deshalb kann dieses Spiel keine Verbindung aufbauen. |
| `playing`, the AI on turn, on a guest | The AI player is thinking on [name]'s device. | Der KI-Spieler denkt auf dem Gerät von [name] nach. |
| waiting, a co-player's seat on turn, link lost | Waiting for [name]. The connection to [name] was lost; the app is trying to reconnect. [Reconnect] [End game] | Warte auf [name]. Die Verbindung zu [name] ist abgebrochen; die App versucht, neu zu verbinden. [Neu verbinden] [Spiel beenden] |
| waiting, the AI on turn, host link lost | The AI player cannot move while the connection to [name] is lost. [Reconnect] [End game] | Der KI-Spieler kann nicht ziehen, solange die Verbindung zu [name] fehlt. [Neu verbinden] [Spiel beenden] |
| `over`, `opponent-resigned`, three players | [name] resigned. The game ends without a winner. | [name] hat aufgegeben. Das Spiel endet ohne Sieger. |
| `over`, `resigned`, three players | You resigned. The game ends without a winner. | Du hast aufgegeben. Das Spiel endet ohne Sieger. |
| `over`, `opponent-left`, three players | [name] left the game. The game is over. | [name] hat das Spiel verlassen. Das Spiel ist vorbei. |
| `over`, `desync`, three players | The game ended because the players' apps no longer agree on the moves. | Das Spiel wurde beendet, weil sich die Apps der Spieler über die Züge nicht mehr einig sind. |
| confirmation before "End game", three players | This ends the game for all three players. [name] and [name] see that you left. | Damit endet das Spiel für alle drei. [name] und [name] sehen, dass du gegangen bist. |
| delete a contact with saved games | [n] saved games include [name], also games with other players. [Keep the games] [Delete the games too] | [n] gespeicherte Spiele enthalten [name], auch Spiele mit anderen. [Spiele behalten] [Spiele auch löschen] |

### Retries and restart

| Where | English | German |
|---|---|---|
| control in `starting`, `syncing` and `playing`, per connection line | [Rebuild connection] | [Verbindung neu aufbauen] |
| line after the click | Rebuilding the connection to [name] … | Die Verbindung zu [name] wird neu aufgebaut … |
| line while the budget makes the rebuild wait | The connection can be rebuilt in [n] seconds. | Die Verbindung kann in [n] Sekunden neu aufgebaut werden. |
| `over`, `desync`, line above the buttons | The common position is the last one that all apps confirmed. You can continue from there in a new game; this game stays saved as it ended. | Die gemeinsame Stellung ist die letzte, die alle Apps bestätigt haben. Du kannst von dort in einem neuen Spiel weiterspielen; dieses Spiel bleibt so gespeichert, wie es endete. |
| `over`, `desync`, buttons | [Continue from the common position (ply [k])] [Continue from my position (ply [m])] | [Ab der gemeinsamen Stellung weiterspielen (Halbzug [k])] [Ab meiner Stellung weiterspielen (Halbzug [m])] |
| cause `mismatch` | The apps use different game settings. | Die Apps verwenden unterschiedliche Spieleinstellungen. |
| cause `illegal-move` or `rules` | The apps disagree on the rules. One of you may need to update the app. | Die Apps sind sich über die Regeln nicht einig. Vielleicht muss einer von euch die App aktualisieren. |
| cause `conflict` | The move lists differ after ply [k]. | Die Zuglisten unterscheiden sich nach Halbzug [k]. |
| cause `wrong-ply`, `not-your-turn` or `protocol` | An app sent a message that does not fit the game. | Eine App hat eine Nachricht gesendet, die nicht zum Spiel passt. |
| dialog, the AI on the faulty seat, three players | AI player instead of [name] | KI-Spieler statt [name] |

Slice 7 of the P6 spec took the three-player texts above as they stand, except two that the writer review of 2026-12-18 changed. It also added keys that this table has no row for: a co-guest who is no contact, the sentences of a continued game of three, the seat lists and the strength list. Both lists stand in the P6 spec, [Final texts of 2026-12-18](2026-12-15-online-ui.spec.md#final-texts-of-2026-12-18). `[strength]` uses the start dialog's names, whose English `level_2` is "Casual" in `web/src/ui/texts.ts` and "Easy" in `web/src/i18n/en.json`.

### Taking back a move

Written on 2026-12-18 for R15 *(proposal)*. `[k]` is `undoPly`, `[m]` the length of this side's stored history. The [P6 spec](2026-12-15-online-ui.spec.md#draft-texts-of-2026-12-18) gives the keys.

| Where | English | German |
|---|---|---|
| action bar, online game | [Undo] | [Rückgängig] |
| question before the take-back, game of two | Take back your last move? In an online game, this ends the game. [name] sees a warning and can start a new game with you, from the position after the take-back or from the position before it. [Take back] [Cancel] | Deinen letzten Zug zurücknehmen? In einem Online-Spiel endet damit das Spiel. [name] sieht eine Warnung und kann mit dir ein neues Spiel beginnen: ab der Stellung nach der Rücknahme oder ab der Stellung davor. [Zurücknehmen] [Abbrechen] |
| `over`, `undone`, heading | You took back a move. This online game is over. | Du hast einen Zug zurückgenommen. Dieses Online-Spiel ist damit beendet. |
| `over`, `undone`, line above the buttons | [name] sees a warning and can choose the same two positions. Each button starts a new game; this game stays saved with all its moves. | [name] sieht eine Warnung und kann dieselben zwei Stellungen wählen. Jeder Knopf beginnt ein neues Spiel; dieses Spiel bleibt mit allen Zügen gespeichert. |
| `over`, `opponent-undid`, heading (the warning) | [name] took back a move. This online game is over. | [name] hat einen Zug zurückgenommen. Dieses Online-Spiel ist damit beendet. |
| `over`, `opponent-undid`, line above the buttons | If you agreed to the take-back, continue from the position after it. You can also start a new game from the original position. This game stays saved with all its moves. | Wenn ihr die Rücknahme abgesprochen habt, spielt ab der Stellung danach weiter. Du kannst auch ein neues Spiel ab der ursprünglichen Stellung beginnen. Dieses Spiel bleibt mit allen Zügen gespeichert. |
| over card, first button | [Continue from the position after the take-back (ply [k])] | [Ab der Stellung nach der Rücknahme weiterspielen (Halbzug [k])] |
| over card, second button | [Continue from the original position (ply [m])] | [Ab der ursprünglichen Stellung weiterspielen (Halbzug [m])] |
| row in the finished games, `undone` | You took back a move | Du hast einen Zug zurückgenommen |
| row in the finished games, `opponent-undid` | [name] took back a move | [name] hat einen Zug zurückgenommen |

In a game of three people the question names both co-players ("[name] and [name] see a warning …"). Slice 7 of the P6 spec did not build that form: the question, the line of the card and the heading of the warning still use the forms of a game of two ([P6 spec](2026-12-15-online-ui.spec.md#api-gaps), gap G12). The final English and German texts stand in the P6 spec, [Final texts of 2026-12-18](2026-12-15-online-ui.spec.md#final-texts-of-2026-12-18).

### Consent texts (ADR 0007)

| Text and line | English | German |
|---|---|---|
| W-CONSENT, bullet on encryption | Your moves are encrypted. Only the players of the game can read them. Nobody else can, not Cloudflare and not the operator. | Deine Züge sind verschlüsselt. Nur die Spieler der Partie können sie lesen. Sonst niemand, auch nicht Cloudflare oder der Betreiber. |
| W-CONSENT, bullet on the IP address | Unless you hide your IP address, the other player can see it. When three people play, both others can see it. The player who challenges you chooses the third player, and you see who it is before you accept. You can hide your IP address in all games or from single contacts. The connection then runs through a Cloudflare server. | Wenn du deine IP-Adresse nicht verbirgst, kann dein Mitspieler sie sehen. Spielen drei Menschen, können beide anderen sie sehen. Wer dich herausfordert, wählt den dritten Spieler aus, und du siehst vor dem Annehmen, wer es ist. Du kannst deine IP-Adresse in allen Spielen verbergen oder vor einzelnen Kontakten. Die Verbindung läuft dann über einen Server von Cloudflare. |
| W-CONSENT, new bullet | The other players see which move help you use: none, targets or AI. Each of your moves carries this level, and moves made with AI help are marked, also in saved games. | Deine Mitspieler sehen, welche Zughilfe du nutzt: keine, Zielfelder oder KI. Jeder deiner Züge trägt diese Stufe mit, und Züge mit KI-Hilfe werden markiert, auch in gespeicherten Spielen. |
| W-DETAILS, line "To the other players" | To the other players: your IP address, unless you hide it. Their apps get it while the game is set up, also if the game then runs through a Cloudflare server. Also which move help you use (none, targets or AI): with each of your moves, and whenever you change it. It is what your app reports; their apps save it with the game. | An deine Mitspieler: deine IP-Adresse, wenn du sie nicht verbirgst. Ihre Apps bekommen sie, während das Spiel aufgebaut wird, auch wenn das Spiel dann über einen Server von Cloudflare läuft. Außerdem, welche Zughilfe du nutzt (keine, Zielfelder oder KI): mit jedem deiner Züge und bei jeder Änderung. Das meldet deine App; die Apps deiner Mitspieler speichern es mit dem Spiel. |
| W-DETAILS, new line after "To the other player" | When three people play, the same goes to both other players. The player who challenges you chooses the third player. The challenge shows who it is, and before you accept you can hide your IP address from each of the two. | Spielen drei Menschen, geht dasselbe an beide anderen. Wer dich herausfordert, wählt den dritten Spieler aus. Die Herausforderung zeigt, wer es ist, und vor dem Annehmen kannst du deine IP-Adresse vor jedem der beiden verbergen. |

Origin: R10 to R14; P5 spec, "Draft texts for P6"; ADR 0007, "Draft UI texts". The texts are this spec.
Rationale: each state maps to one text, and every text names the co-player it is about.
Limits: not measured for reading level; no hallway test.

## Failure modes

| Event | Behaviour |
|---|---|
| A co-player sends a help byte above `0x02` | REJECT `protocol`; `desync` for all |
| A co-player floods HELP | more than 10 in 5,000 ms: `desync` |
| Two sides hold different levels for one move | the merge reports `conflict`; `desync` |
| The player switches to `ai`, looks, and switches back before moving | the move carries `ai` |
| The player opens "Continue from here" during a live game | HELP `ai` at the click; the next move carries `ai` |
| A link drops while a co-player changes the level | the badge shows the last level, marked "last known"; the next HELLO brings the current one |
| A guest moves the other guest's seat | REJECT `not your turn`; `desync` |
| A move of ply L + 1 arrives before ply L | held, applied after ply L |
| A move two plies ahead arrives | REJECT `wrong ply`; `desync` |
| A relayed move arrives again in its owner's MOVE | equal: ACK, the game goes on; different: REJECT `conflict`; `desync` |
| One guest declines a game of three | the host's game ends as `not-started`; the host may challenge the other guest with the AI |
| A guest lacks the co-guest as a contact | the prompt shows with "Accept" disabled; DECLINE with reason `0x00` only when the player declines or the window ends |
| The guest link never opens | the guests send no LINKED, so no side starts; after 300,000 ms each guest sends CANCEL and ends as `not-started`, `start-failed`, and the host, still `starting`, ends by P5 rule 8 |
| A guest drops | the others play until that guest's seat is on turn, then wait; attempts for 10 minutes |
| The host drops | the guests play until the host's or the AI's seat is on turn, then wait; only the host can reconnect its links |
| The host's engine fails while the AI is on turn | `local-error` on the host; LEAVE and END; the guests end as `opponent-left` |
| A player resigns in a game of three | the game ends for all without a winner |
| Two players behind one IP address, one of them hides the IP address | the link of that pair cannot open; before the start the game ends as `not-started`, `start-failed`; during the game that link waits |
| One relay room of the host exceeds its budget | the host's signalling connection closes with 4005; both of its links wait |
| A page with a game of three reloads | the board returns from `#g=…&p=3` with "Continue this game?"; after "Go online" and "Resume" the record brings the seats and levels back |
| A peer sends a MOVE again with the same ply and content | ACK again; the game goes on |
| A peer sends a MOVE again with the same ply and another move or level | REJECT `conflict`; `desync` |
| A copy of START arrives while its session is open | the session stays open |
| A TCP connection hangs behind a middle box while a move is unconfirmed | the player clicks "Rebuild connection"; the new session's SYNC settles the state; the move is applied once |
| A retry loop of clicks or copies | at most 4 `room.open` per 60 s per side; more than 10 received copies in 5,000 ms: `desync` |
| A game ends with `desync` | the over screen shows the cause when known and offers "Continue from the common position" and "Continue from my position"; a challenge from there is a new game |
| A co-player sends an END whose history differs early | the confirmed ply of that co-player does not fall below its own last move or its last accepted ACK (in a game of three people: not below the longest prefix shared with a history of that co-player compared earlier in this game) |
| A co-player in a game of three people sends different legal moves of one ply to the two others | both pass the MOVE table; the two honest boards differ until those two sides compare histories in a session or an END, then `conflict`, `desync`; the common ply then comes from compared histories only |
| In a game of three people, a peer's MOVE arrives while the ACK queue of its link is not empty | the MOVE passes the other rows; the late ACK is accepted afterwards |
| A peer sends a copy of a MOVE that this side holds | no change; the release of the held move sends one ACK |
| A wrong ACK arrives in the sync window of a game of three people | the session ends with the cause `lost`; the next session's SYNC compares the histories |
| A side that is still `starting` holds a peer's SYNC in a game of three people | the sync window of that link stands still on the holding side; on the peer it lasts 300,000 ms when the peer's SYNC carried more moves; both views show `syncPaused`; at the start the holder's window runs on with the time that was left |
| In a game with an AI seat, the guest resigns while the host's move and the AI's move are in flight | the host accepts the ply L − 2; the game ends as resigned |
| A side that has started receives a CANCEL from a co-player in a game of three people | its game ends as it does for a LEAVE of that co-player |
| In a game of three people, a side that has sent LINKED on one link crashes before its start | it sends no CANCEL; the other sides wait until their players choose "End game" |
| An ICE restart delivers an honest side's held HELP or copies in one burst | while the session is interrupted and within 5,000 ms after the interruption ends, the burst does not count towards the flood bounds, and up to 64 messages may wait; a burst that arrives later counts as usual ([Rate limits for retries](#rate-limits-for-retries)) |
| A hostile peer forces an interruption and floods HELP or copies in the grace | no flood bound ends the game; the queue of 64 and the processing time bound the work, while the session is interrupted and for 5,000 ms after each interruption; accepted residual risk ([Part D](#part-d-bounds-relay-budget-and-abuse)) |
| A player takes back a move (R15) | the game ends on every side; the side that took back shows `undone`, every co-player the warning `opponent-undid`; both offer the position after the take-back (default) and the original position ([Part G](#part-g-taking-back-a-move-in-an-online-game)) |
| A move of the side that took back is still in flight when its END `undone` arrives | the END's history extends the receiver's; the receiver applies and stores the extension, then ends as `opponent-undid` |
| An END `undone` names the receiver's own seat, the AI seat or a seat that is not on turn after n moves, or n lies below the start ply | dropped; the game goes on |
| An END `undone` carries a history that is neither a prefix nor an extension of the receiver's | `desync` |
| An END `undone` is lost | the receiver waits as after a lost connection; its next START or RETRY gets END `undone` as a reply |
| A take-back crosses a co-player's resignation, leave or take-back | each side keeps the end that reached it first; the two sides show different reasons |

## Testing strategy

| Level | What | Where |
|---|---|---|
| Unit, game layer | `play(move, { remote: seat })`, the setup functions for one human and one or two remote seats, the address with `p=3` and no `s` | `web/src/game/*.test.ts`, `web/src/app/game-url*.test.ts` |
| Unit, policy | `helpLevelOf` and the online rule of the strip and the explain card | `web/src/game/hints-policy.test.ts` |
| Unit, codec | every layout of this spec with its vectors; each length one byte shorter and longer; each enumerated value one above its range; the levels' value `0x03` and padding | `web/src/online/game/codec.test.ts` |
| Unit, machines and runner | the tables of this spec, row by row, with the fakes of the P5 spec; a third fake peer for the mesh | `web/src/online/game/*.test.ts` |
| Unit, store | migration step 3, the new record, forward-only with `help`, contact deletion with games of three | `web/src/online/contacts/*.test.ts` |
| Unit, app | the play screen in an online game at each guide level; badges, live region, move list marks | `web/src/app/*.test.tsx`, `web/src/ui/*.test.tsx` |
| Integration | two or three P5 instances over real P4 instances with the fake server | `web/src/online/game/*.integration.test.ts` |
| Browser | two or three Playwright contexts against the local service | `web/e2e/online-*.spec.ts` |
| Manual | real devices, by the owner | before each step goes public |

Each fake is written from the spec it stands for, never from the code under test. Expected bytes come from this spec's examples, computed outside the code under test.

| # | Manual test | Pass |
|---|---|---|
| MH1 | Two devices, a game of two: one player switches "Targets", "With evaluation", "Off" during the game | the other device shows each level next to that name within a few seconds; the moves made while "With evaluation" was on, or right after, carry "AI" in both move lists |
| MH2 | The same game, finished, opened from the saved games on both devices | both move lists show the same marks; a copied link opened in a third tab shows none |
| MT1 | Two devices, a game of three with the AI seat at "Standard" | the AI's moves appear on both devices; the guest shows "The AI player is thinking …" while the host's engine works |
| MT2 | Three devices, three contacts of each other, a game of three; one phone goes to the background until iOS discards the tab, then "Go online" and "Resume" | the other two play until that seat is on turn, then wait; after "Resume" all three boards match |
| MT3 | Three devices, the host closes its tab during the game | the guests play until the host's seat is on turn, then wait; after the host's "Resume" the game goes on |
| MR1 | Two phones, a game of two over mobile data; while one move shows as not confirmed, that phone goes into airplane mode for 30 s and back; then "Rebuild connection" on it | no `desync`; the move shows once on both phones, with the same mark |
| MR2 | Two devices, one with a test build that sends one move other than the move it stores *(proposal: a hook of the test build only)* | both show the desync screen with a cause; "Continue from the common position" stands at the ply before the changed move; a challenge from there starts a new game, and the old one stays in the saved games with the reason desync |

## Formal model

The directory [`docs/verification/online-mesh/`](../verification/online-mesh/README.md) holds a model of this spec's protocol rules for two and three players, written in the proof language Dafny, with machine-checked proofs. It covers MOVE, SYNC, ACK, RESIGN, LEAVE and END with their histories, the LINKED start rule and the start deadline, copies and rebuilds, and the common position, with the parts of the P5 and P4 specs that they build on. The directory's `README.md` describes the model; its assumption ledger, [`LEDGER.md`](../verification/online-mesh/LEDGER.md), lists what the proofs assume about the real system.

**What it proves.** On 2026-12-14, at commit `32a310c`, the verifier reported 452 verified proof obligations and 0 errors, and `dafny audit` reported 0 findings: no step of the model's own logic is assumed. Each property holds for runs of any length, on a network that drops, duplicates, delays and reorders messages between sessions, with crashes, rebuilds and copies. This spec calls the properties MP1 to MP7, because P4 to P6 already name work packages here; the model's `README.md` calls them P1 to P7.

- **MP1 agreement:** with every side honest, the histories of any two sides are prefix-comparable; after a SYNC settles, the two ends of a link hold the same history, up to one move of the third side in flight.
- **MP2 validity:** with every side honest, every move in a history was legal at its ply, carries a well-formed level and is the move of its seat's owner; the AI seat's moves come from the host with the level `ai`.
- **MP3 no double processing:** each move enters the move list once, and a message delivered twice in a row has the effect of one delivery.
- **MP4 help level:** no step, merge, copy, rebuild or crash changes a stored move or level; a local move carries the highest level in force since the previous local move, also across a crash.
- **MP5 no deadlock, no stuck start:** a side can always cancel, leave or open the next session without waiting for a peer; a started side knows that all three links have opened once (LINKED rule).
- **MP6 common position:** with every side honest, the common position is a prefix of every history and a valid start position.
- **MP7 sync window and ACK queue:** an ACK that arrives while a side plays is never refused, and an accepted n never exceeds the peer's length.

With the rule changes of the findings F2, F5, F6 and F7, no run of the Session model, meaning one link with the exact MOVE, ACK, SYNC and RESIGN tables and copies, crashes and rebuilds, ends in a false `desync`. That model has no time, flood bounds, grace, HELP, HELLO checks or LINKED, so it does not show that the grace keeps every honest game from ending by a flood bound ([Rate limits for retries](#rate-limits-for-retries)). With one faulty side, MP2 holds in a local form: every honest history is legal and well-formed, and no message puts a move on a seat that the receiver owns. A faulty side can still relay a forged move of another seat in a SYNC, and a faulty host can play any legal AI move. MP4 and the content-based common position of [Confirmed ply](#confirmed-ply-and-common-position) hold.

The rules folded in on 2026-12-15 are the model's `FixedRules` (F2, F5, F6, F7), `FixedDeadline` and `P5_CancelEndsEveryGame` (F4), the first-SYNC copy `ResendSyncA` (F3), the baseline "before" (F9) and `P6_ContentCommonWithFaultySide` (F1), all verified in the run of 2026-12-14. Three corrections of 2026-12-15 state rules that the model already had: a conflict for an added move of an owned seat (`Node.ExtVerdict`), `pendingHelp` set to the level in force at each local move (`Mesh.dfy`, step `Local`), and source 3 as the largest compared prefix (`Mesh.dfy`, `seen`). So the changes of 2026-12-15 needed no new run.

**What it does not prove.** Liveness: nothing about "eventually", for example that every game ends. Anything that depends on time or rates: timers, the flood bounds and their grace ([Rate limits for retries](#rate-limits-for-retries)). Byte layouts and the codec. HELP and the level in force on the co-player's screen, the HELLO field checks, REJECT codes, board outcomes, and the invitation before the first HELLO (CHALLENGE to START, RETRY, glare). More than one faulty side. The take-back of [Part G](#part-g-taking-back-a-move-in-an-online-game): the model has no END kind `undone`; its proved merge of an END and the forward-only rule cover the receiver's side, and the tests of criteria 53 to 58 check the rest (ledger row A18). With one faulty side in a game of three people, MP1 and the common position of sources 1 and 2 fail (finding F1). The link between the model and the code is argued in the ledger, not machine-checked.

**Findings folded into this spec on 2026-12-15:**

| Finding | Rule changed | Where |
|---|---|---|
| F1 | equivocation is a residual risk; after a desync in a game of three people, the confirmed ply comes from compared histories only | [Merge with two peers](#merge-with-two-peers), Limits; [Confirmed ply](#confirmed-ply-and-common-position) |
| F2 | no row 3 of the MOVE table in a game of three people | [Moves and ACKs](#moves-and-acks-with-two-peers) |
| F3 | a copy of SYNC is the session's first SYNC | [Retries](#retries-without-double-processing) |
| F4 | the start deadline only for a side that has sent LINKED on no link; a CANCEL ends a started game | [Invitation](#invitation-with-two-guests), rule 9 |
| F5 | a copy of the held MOVE changes nothing | [Moves and ACKs](#moves-and-acks-with-two-peers) |
| F6 | RESIGN and LEAVE from L − 2 to L with an AI seat | [Ending](#ending-a-three-player-game) |
| F7 | a wrong ACK in the sync window ends the session, not the game | [Merge with two peers](#merge-with-two-peers) |
| F8 | not verified: the flood bounds count arrivals. Open question 17 was decided by delegation on 2026-12-15: a grace while a session is interrupted and for 5,000 ms after the interruption ends, not verified either | [Rate limits for retries](#rate-limits-for-retries); [open question 17](#open-questions-for-the-owner) |
| F9 | the ACK check counts the length before a held MOVE; saved games can differ in their last plies | [Merge with two peers](#merge-with-two-peers); [Ending](#ending-a-three-player-game), Limits |

**How to rerun it.** In `docs/verification/online-mesh`, run:

    nix shell nixpkgs#dafny -c dafny verify --verification-time-limit 120 *.dfy
    nix shell nixpkgs#dafny -c dafny audit *.dfy

The first command must end with the line `Dafny program verifier finished with 452 verified, 0 errors` and exit code 0. The second must print `Dafny auditor completed with 0 findings`; read that line, because the command exits with 0 also when it finds something. The directory's `README.md` names the tool versions.

**A rule change re-opens the model** *(proposal)*. A change to a rule of this spec that the model covers re-opens the model in the same change: the merge, the MOVE table and the held move, the ACK rules and the sync window, the copy rules, the RESIGN and LEAVE ply range, the LINKED rule and the start deadline, and the confirmed ply. The change then updates `Node.dfy`, `Start.dfy` or `Mesh.dfy` and runs both commands again.

Origin: the assumption ledger, section "When a row re-opens"; the owner approved the model on 2026-12-14. Making the rule part of this spec is a proposal of this spec.
Rationale: the proofs hold for the rules as modelled. A rule that changes in the spec alone keeps its old proof, which then proves nothing about the new rule.
Limits: rules that the model does not cover do not re-open it: HELP, byte layouts, bounds, timers, texts and the invitation before the first HELLO. The rule binds this spec and the model files; the code is tied to the model only by tests (ledger row A12).

## Done looks like

Each criterion is a test in `web/` unless it says otherwise. Every negative test is seen red. Boundary tests check both sides of the boundary. "Stage" names the step of [Stages](#stages) that must pass the criterion.

### Help disclosure

| # | Criterion | Layer | Stage | Source |
|---|---|---|---|---|
| 1 | `helpLevelOf` gives `none` for `none`, `targets` for `targets`, `ai` for `eval`, and `ai` for `net` with and without the net available | unit | 1 | [Help levels](#help-levels) |
| 2 | In a live online game of two players at the guide levels `none` and `targets`, the play screen renders no advantage strip and no "Explain this position", and the engine's `analyse` is never called (spy); at `eval` both render and `analyse` runs. In a game of three at `targets`, `evaluate3` is never called. In a game against the engine at `targets`, the strip still renders and `analyse` runs. Seen red against the play screen of 2026-12-14 | unit | 1 | R10; [Help levels](#help-levels) |
| 3 | Level of a move: with the level in force `targets`, then `ai`, then `targets` before the local move, the MOVE carries `0x02`; the following move, with `targets` throughout, carries `0x01`. Seen red against a runner that sends the level at the moment of the move | unit | 1 | [The level of a move](#the-level-of-a-move) |
| 4 | A click on "Continue from here" during a live game sends HELP `0x02` on every playing link, and the next local move carries `0x02` while the guide level is `targets`; the move after it carries `0x01` | unit | 1 | [Help levels](#help-levels) |
| 5 | The MOVE, HELP, SYNC and HELLO examples of [Game messages](#game-messages) encode to the given bytes and decode back | unit | 1 | this spec, Python outside the code under test |
| 6 | Each game message is refused for a help byte `0x03`, for a SYNC level `0x03` at the start ply while one at start ply − 1 passes, for a set padding bit after the levels, and for each length one byte shorter and longer. A HELLO of two players with AI seat `0xFF` passes; one with AI seat `0x02` is refused; a HELLO of three players with AI seat `0x03` or equal to the sender's seat is refused | unit | 1 | [Game messages](#game-messages) |
| 7 | HELP: 5 level changes within 1,000 ms send one HELP with the last level; the receiver's view shows it next to the sender's seat. 10 HELP within 5,000 ms on one session are accepted; the 11th ends the game with `desync`, `protocol`. HELP before the peer's HELLO ends it with `desync`, `protocol` | unit | 1 | [When HELP and the levels travel](#when-help-and-the-levels-travel) |
| 8 | The level of the peer's HELLO stands in the view before the first move; after a drop and a new session, the new HELLO replaces it, and `lastKnown` is `true` between the drop and that HELLO | unit | 1 | [What each side shows](#what-each-side-shows) |
| 9 | Merge: equal moves with one different level give REJECT `conflict` and `desync`; an extension brings its levels into the view and the store. Seen red against a merge that compares moves only | unit | 1 | [Merge with levels](#merge-with-levels) |
| 10 | END of 375 moves with `by` and levels has 772 bytes and 1,030 characters and is accepted; a payload of 2,049 characters is dropped and one of 2,048 is not dropped for its length | unit | 1 | [Part D](#part-d-bounds-relay-budget-and-abuse) |
| 11 | Store: `putGame` refuses a record that changes the level of a stored ply, and one whose `help` does not have one level per move. A saved game opened with "Open" shows the "AI" mark on each move of level `ai`, and the address of the page holds no field besides the moves and the variant | unit | 1 | [Storage of the levels](#storage-of-the-levels); R4 |
| 12 | The seats card shows a badge with the level for each person, the own one included; a change of a co-player's level updates one polite live region once; each move of level `ai` in `MoveList` has the mark "AI" with the accessible name "made with AI help" | unit | 1 | [What each side shows](#what-each-side-shows) |
| 13 | Browser, two contexts: a level change on one page shows on the other; a reload of the live game shows the position without marks; after "Go online" and "Resume" the marks return | browser | 1 | [Game address and replay](#game-address-and-replay) |
| 14 | P5 criterion 32 also covers HELP, the new HELLO, SYNC and END, the `help` field and the new view fields | unit | 1 | P5 spec |

### Games of three players

| # | Criterion | Layer | Stage | Source |
|---|---|---|---|---|
| 15 | `isSupported` and `controllerSeats` accept one `human` and one or two `remote` seats in games of two and three players, and refuse two `human` seats beside a `remote` seat and any `engine` seat beside a `remote` seat. `play(m, { remote: s })` rejects when `s` is not on turn or not a `remote` seat; each rejection leaves `history` unchanged. Seen red against a mutation that drops the seat check | unit | 2 | [Seat binding](#seat-binding-and-validation) |
| 16 | The three CHALLENGE examples encode and decode. A CHALLENGE is dropped for: players 4; host seat equal to the receiver's seat; third seat `0x00` with three players; non-zero co-guest bytes with third seat `0x02`; the receiver's own fingerprint as co-guest; AI strength 5; continued n = 300 on 4 rows with three players while n = 299 passes | unit | 1 (codec), 2 (accept) | [The CHALLENGE](#the-challenge) |
| 17 | Before step 2 ships, a CHALLENGE with three players gets DECLINE `unsupported` and no prompt. Since commit `8ddc0de` of 2026-12-16 the runner's capability `threePeople` holds this for a CHALLENGE whose third seat is a person until slice 7 of the UI spec turns it on; a CHALLENGE with the AI seat passes ([P5 spec](2026-12-10-online-game.spec.md), rule 4) | unit | 1 | [Messages](#messages) |
| 18 | AI seat: the host's runner calls `chooseMove` only after it has sent the ACK of the move before; each AI move goes out as MOVE with its own ply and level `0x02`; the guest applies it with `play(m, { remote: aiSeat })`. A MOVE of the AI seat with level `0x01` ends the guest's game with `desync`. Seen red against a runner that lets the controller's engine move inside `play` | unit | 2 | [Part C](#part-c-the-ai-seat) |
| 19 | A MOVE from the guest's link for the AI seat or the host's seat is answered with REJECT `not your turn` | unit | 2 | [Seat binding](#seat-binding-and-validation) |
| 20 | Integration: two P5 instances, a game of three with the AI seat, play to an outcome; both histories and levels are equal | integration | 2 | this spec |
| 21 | The address of a game of three is `#g=v1.<history>&p=3` with the variant fields and without `s`, `h`, `l` and `r`; it parses back to the same moves and variant and opens "Continue this game?". Every existing three-player link test passes unchanged | unit | 2 | [Part E](#part-e-offline-default-game-address-saved-games-contacts) |
| 22 | Resign in a game of three: every side ends `over` with `by` set to the resigning seat, also a side that learns it only from a relayed END, and the controller's outcome is `resigned` for that seat; no side shows a winner. An END with `by` `0x03`, or `0xFF` with kind `resigned`, is dropped. With an AI seat, a RESIGN of the guest with ply L − 2, sent while the host's move and the AI's move are in flight, ends both games as resigned, without `desync`; one with ply L − 3 gives REJECT `protocol`. Seen red against the P5 range L or L − 1 | unit | 2; 3 (relayed END) | [Ending](#ending-a-three-player-game) |
| 23 | Invitation of two guests: both ACCEPT give START to both; one DECLINE gives CANCEL to the other and a host view with the AI offer; the AI offer sends a CHALLENGE with a new game ID and third seat `0x02`. A guest without the co-guest as a contact, and a guest hidden from the co-guest, show the prompt with "Accept" disabled and send nothing until the player declines or the window ends; then DECLINE has the reason `0x00` | unit | 3 | [Invitation with two guests](#invitation-with-two-guests) |
| 24 | Mesh: after the host's START, the lead guest probes and sends START to the co-guest and calls `connect`; the other guest calls `expectOffer` and never `connect` for that link. A START from a contact who is not a co-player is ignored | unit | 3 | [The mesh](#the-mesh-links-sessions-and-attempts) |
| 25 | Held move: a MOVE of ply L + 1 from the link of that seat, while ply L belongs to the third seat and is missing, is held and applied right after ply L, with one ACK each; a MOVE of ply L + 2 gives REJECT `wrong ply`; a copy of the held MOVE changes nothing, and the release sends one ACK; a second MOVE of the held ply with another move gives REJECT `wrong ply`. Seen red against the strict ply check of P5, and the copy against a table without the row for a copy of the held MOVE | unit | 3 | [Moves and ACKs](#moves-and-acks-with-two-peers) |
| 26 | ACK per link: a local move waits for one ACK per playing link; `unconfirmed` is set per co-player at 10,000 ms and not at 9,999 ms | unit | 3 | [Moves and ACKs](#moves-and-acks-with-two-peers) |
| 27 | Attempts: with both links of the host broken, the host makes at most one automatic attempt per 20,000 ms in total, at 19,999 ms none and at 20,000 ms the next, and at most 3 `connect` calls in 60,000 ms of fake time; the lead guest makes at most one per 30,000 ms on the guest link. A guest that receives a START from the lead guest every 2,000 ms, beside the host's attempts and its own "Reconnect", sends at most 4 `room.open` in any 60,000 ms, and each START over the budget is honoured later, not dropped | unit | 3 | [The mesh](#the-mesh-links-sessions-and-attempts) |
| 28 | Merge with two peers: an extension with a move of the third seat passes `play` with that seat; a relayed move that differs from the owner's history ends all three games with `desync` at the owner's next session; a conflict on one session sends END `desync` to both co-players | unit | 3 | [Merge with two peers](#merge-with-two-peers) |
| 29 | Drop: with the link to guest B lost, the host and guest A play until B's seat is on turn; then both views are `waiting-for-opponent` for B only; after B's resume all three histories are equal. With the host gone, the guests play until the host's seat is on turn | integration | 3 | [A player drops](#a-player-drops) |
| 30 | Integration: three P5 instances over three P4 instances play a game of three to an outcome; the three histories, levels and outcomes are equal | integration | 3 | this spec |
| 31 | Browser, three contexts, Chromium and Firefox: challenge, two accepts, 9 moves, a closed peer connection on the guest link, the resume, 3 more moves, a resignation; all three pages show the expected reasons | browser | 3 | this spec |
| 32 | Store: migration step 3 keeps every record and creates `byContacts` as multi-entry; deleting a contact with `games: 'delete'` deletes the games of three in which it played; with `games: 'keep'` it sets that seat's `contactId` to `null`, drops it from `contactIds` and keeps the label. A running game whose co-player's contact is renamed keeps being written, with the new `label` | unit | 3 | [Storage for three players](#storage-for-three-players) |
| 33 | The owner runs MH1, MH2, MR1 and MR2 for step 1, MT1 for step 2, MT2 and MT3 for step 3; the results go into the build report with device models and dates | manual | 1, 2, 3 | [Testing strategy](#testing-strategy) |
| 34 | ACK queue, host on seat 0, AI on seat 1, guest on seat 2: the host sends its move of ply k and the AI's move of ply k + 1; the guest's ACKs k + 1 and k + 2 are both accepted; an ACK with another n or with an empty ACK queue ends the game with `desync`, `protocol`. The AI does not move between the host's SYNC and the guest's ACK, and moves once the link is `playing`. Seen red against the P5 check "n = L" | unit | 2 | [Moves and ACKs](#moves-and-acks-with-two-peers); [Part C](#part-c-the-ai-seat) |
| 35 | A returning guest receives a SYNC with a host move and an AI move: it passes. The same SYNC with an illegal AI move gives REJECT `conflict` and `desync`, as `ExtVerdict` of the formal model does, while a live MOVE of the AI seat with that illegal move gives REJECT `illegal move`; with the AI move at level `0x01` it gives REJECT `protocol`. On the host, a guest's SYNC that adds an AI-seat move which the host lacks gives REJECT `conflict` and `desync`; a guest's END with such a move gives `desync`. Seen red against a merge that checks only the local seat | unit | 2 | [Merge with two peers](#merge-with-two-peers) |
| 36 | `pendingHelp`: the level in force `ai`, then `none`, then a reload and `resume()`, then a local move: the MOVE carries `0x02`; the move after it carries `0x00` | unit | 1 | [The level of a move](#the-level-of-a-move) |
| 37 | Sync window: a move of the third seat arrives while the other link syncs; the ACK that differs by that one ply is accepted on both sides, and all three histories end equal. Any other ACK in the sync window ends the session with the cause `lost`, not the game: in the run of finding F7 (the peer left the session after its merge, then moved), the next session's SYNC settles the histories without `desync`. A RESIGN sent while a move of the third seat is in flight, and a RESIGN after a held MOVE, end all three games as resigned by the same seat, without `desync`. The 15,000 ms of the sync window apply in these runs because no side holds a SYNC; with a hold, criterion 50 applies | unit | 3 | [Merge with two peers](#merge-with-two-peers); [Ending](#ending-a-three-player-game) |
| 38 | Duplicate: a MOVE of ply < L from its owner after a SYNC relayed it gets ACK with ply + 1 when move and level are equal, and REJECT `conflict` when either differs; a held move that a merge made redundant is compared and acknowledged the same way. A MOVE that arrives while the ACK queue of its link is not empty passes the other rows, and the late ACK is accepted afterwards (run of finding F2). Seen red against row 3 of the MOVE table | unit | 3 | [Moves and ACKs](#moves-and-acks-with-two-peers) |
| 39 | Start: a side stores the game only after both links passed a first HELLO and a LINKED arrived on each; until then its phase is `starting` and it sends no MOVE. With the guest link never open, the host has both links `playing` and still ends `not-started` with the guests, and no side keeps a stored record. In the run of finding F4 (every first HELLO passes; one guest sends LINKED to the co-guest only, and the co-guest starts), that guest does not cancel at 300,000 ms, and when its player ends the game, its CANCEL ends the co-guest's started game. Seen red against the deadline condition "has not sent LINKED on both links" | unit | 3 | [Invitation](#invitation-with-two-guests), rule 9 |
| 50 | Sync pause: A and B play, C is `starting`, and A's next session brings C a SYNC with ply 0, which C holds. The session of A and C is still the same 20,000 ms and 120,000 ms after it opened, both links of that pair show `syncPaused`, and C's link to B does not. C's start ends the pause, both ends play, and no timer of the window closes the session later. With the SYNC 5,000 ms after the session opened and A's ACK lost, the window closes the session 10,000 ms after the start. A session that ends during the hold takes the pause with it: a new session during the hold is paused again, and the next session after C's start closes at 15,000 ms without A's ACK. With C started and its ACK lost, and both SYNCs exchanged as the session opens, A keeps the session open at 299,999 ms and closes it at 300,000 ms when A's SYNC carried a move that C's SYNC lacked; without such a move A closes it at 15,000 ms and not at 14,999 ms. Seen red against the code of commit `f314cba`, which closed the session at 15,000 ms (`web/src/online/game/mesh-game.syncpause.test.ts`) | unit | 3 | [Merge with two peers](#merge-with-two-peers), item "The sync window can pause" |

### Retries and restart

| # | Criterion | Layer | Stage | Source |
|---|---|---|---|---|
| 40 | Copies of MOVE in a game of two: a MOVE of ply L − 1 whose move and level equal the stored ones gets ACK with L, also a third copy; history, store and phase stay unchanged. The same ply with another move, and with the same move and another level, each give REJECT `conflict` and `desync`. Seen red against the P5 row "ply ≠ L" | unit | 1 | R13; [Retries](#retries-without-double-processing) |
| 41 | Copies on the session: an ACK with an n already accepted changes nothing, and an ACK with a higher n while the ACK queue is empty ends the game with `desync`, `protocol`, except the peer's ACK of this side's SYNC, which the sync window decides (criterion 37 for three people). An equal second SYNC gets the first ACK's n and changes nothing; a later SYNC that adds a move is a protocol violation. A side that sends its SYNC again after its history grew sends the SYNC of the session as first sent. An equal second HELLO changes nothing, one with another help byte updates the badge, one with another variant gives `mismatch`. A second LINKED changes nothing | unit | 1; 3 (LINKED) | [Retries](#retries-without-double-processing) |
| 42 | Copies of game-ending messages and app signals: a second RESIGN, LEAVE or END, equal or not, leaves the stored end unchanged, and in a game of three an END is relayed once. A copy of a CHALLENGE gives one prompt with an unchanged `answerBy`; a CHALLENGE with the same game ID and another variant is dropped, and the first stays. A copy of ACCEPT after START gets no CANCEL and no second START. A copy of START with the session ID of the open session leaves it open and calls no `expectOffer`. A RETRY while an attempt runs starts none. Seen red against P5 rule 8 and the P5 START rule "first ends that session" | unit | 1; 3 (END relay) | [Retries](#retries-without-double-processing) |
| 43 | Rebuild: in `playing` with a local move unconfirmed, the host's click closes the session, sends START with a new session ID and calls `connect`; the guest's click closes its session and sends RETRY. After HELLO, SYNC and ACK both histories and levels are equal, the move is on each board once, its level is unchanged, `pendingHelp` is unchanged, and the ACK queue is empty. The control exists in `starting` after the first START, `syncing`, `playing` and `waiting-for-opponent`. Seen red against a view that offers it only while waiting | unit | 1 | R13; [Rebuild connection](#rebuild-connection) |
| 44 | Budget: in a game of two, 10 clicks of "Rebuild connection" within 60,000 ms of fake time, beside the automatic attempts, give at most 4 `room.open`; a click over the budget sets `rebuildAt`, and a further click adds nothing. A side sends no second copy of a message within 1,999 ms and may at 2,000 ms. 10 received copies within 5,000 ms on one session are answered; the 11th ends the game with `desync`, `protocol` | unit | 1 | [Rate limits for retries](#rate-limits-for-retries) |
| 45 | Levels survive: with `pendingHelp` `ai`, a SYNC merge and an END merge that add co-player moves keep `pendingHelp` and every stored level, and the next local move carries `0x02`. A copy of an earlier MOVE, sent after the level in force fell to `none`, carries the stored level. Seen red against a merge that writes the record without `pendingHelp` | unit | 1 | [Retries](#retries-without-double-processing) |
| 46 | Confirmed ply, game of two: this side holds 12 moves; the peer's last own move is the 11th; its last accepted ACK says 12: c = 12. Without that ACK, c = 11. An END history that differs from the 6th move on leaves c at 11; an END history of 14 moves that extends this side's 12 gives c = 12. In a game of three people, c is the smaller of the two links' values, each from source 3 only: in the run of finding F1 (a co-player sent different moves of one ply to the two others, and the other honest side acknowledged a later move), that ACK does not raise c, and c stays at most the longest prefix shared with a compared history. A later END of a co-player that differs early does not lower c below the prefix shared with that co-player's earlier compared SYNC. Seen red against a computation that takes the smallest value of the sources, and the run of F1 against one that counts ACKs in a game of three people | unit | 1; 3 (three) | R14; [Confirmed ply](#confirmed-ply-and-common-position) |
| 47 | Over screen: a game that ends with `desync` shows "Continue from the common position" with the focus and "Continue from my position"; each opens "Continue this game?" with the step control at c or at the history length, one ply earlier when that position has an outcome. With c equal to the history length, only the first button shows. A challenge from there has a new game ID and kind continued, or new for c = 0; the old record stays `over`, `desync`, unchanged. After a received REJECT `illegal move`, `cause` is `illegal-move`; after an END `desync`, `cause` is `null` | unit | 1 | R14; [Restarting](#restarting-a-desynced-game) |
| 48 | Three people: the side that found a conflict on the link to guest B preselects the AI for B's seat, and its challenge to guest A has third seat `0x02` and the start position H[0..c). A side that learned the desync from an END preselects no seat | unit | 3 | [Restarting](#restarting-a-desynced-game) |
| 49 | Browser, two contexts: a fake transport drops the guest's received records and keeps the session `open` while the host's move is unconfirmed; "Rebuild connection" on the host brings the move to the guest once, and both pages show equal move lists and marks, without `desync` | browser | 1 | R13 |

### Taking back a move

Added on 2026-12-18 for R15. Every expected value comes from [Part G](#part-g-taking-back-a-move-in-an-online-game); the bytes of criterion 51 come from its example.

| # | Criterion | Layer | Stage | Source |
|---|---|---|---|---|
| 51 | Codec: END `undone` of the example encodes to its 24 bytes and parses back; kind `0x05` is malformed, and so is each length one byte shorter or longer | unit | 1 | [END kind `undone`](#end-kind-undone) |
| 52 | Undo enabled: in `playing` and `waiting-for-opponent` with a move of the local seat at or after the start ply, and in no other phase; in a continued game it is disabled at the start ply and enabled after the player's first own move | unit | 1 | [What the side that takes back does](#what-the-side-that-takes-back-does) |
| 53 | Take-back in a game of two: the stored record is `over`, `undone`, `by` the local seat, `undoPly` k, with `moves` and `help` unchanged; one END `undone` goes out with n = k; no RESIGN and no LEAVE goes on the session; the session closes with `close('normal')`; the board shows H[0..k) and takes no move. Seen red against a take-back that sends LEAVE, which ends the co-player's game as `opponent-left` | unit | 1 | [What the side that takes back does](#what-the-side-that-takes-back-does) |
| 54 | Receiver: an END `undone` whose history is a prefix of its own ends the game as `opponent-undid` with `by` and `undoPly` n and leaves the stored moves unchanged; one that extends its history by one move applies and stores that move first; one that is neither ends with `desync`. An END `undone` with n equal to the start ply is accepted and one with n one below it is dropped; one whose `by` is `0xFF`, the receiver's own seat, the AI seat, or a seat that is not on turn after n moves is dropped, and the game goes on | unit | 1 | [What a receiver does](#what-a-receiver-does), rules 1 to 3 |
| 55 | Restart offers: after `undone` and after `opponent-undid`, `restartOffer('common')` gives `ply` `undoPly` and `start` H[0..`undoPly`), and `restartOffer('mine')` gives the whole stored history; the card shows "Continue from the position after the take-back" with the focus and "Continue from the original position"; with `undoPly` equal to the stored length only the first shows; a challenge from either starts a new game ID, and the old record stays unchanged | unit | 1 | [The over card after a take-back](#the-over-card-after-a-take-back) |
| 56 | END as a reply and races: a stored `undone` answers START and RETRY with END `undone` cut to `undoPly`; a stored `opponent-undid` in a game of two sends no reply; a co-player's END `resigned` that arrives after the take-back leaves the record `undone` | unit | 1 | [What a receiver does](#what-a-receiver-does), rules 5 and 6 |
| 57 | Store: a record with `undoPly` below `startPly`, above the number of `moves`, equal to it for `undone`, or present for another reason, is skipped as invalid on load | unit | 1 | [Reasons, view and storage](#reasons-view-and-storage) |
| 58 | Three people: the receiver relays END `undone` once to the other co-player with kind, `by`, n, moves and levels unchanged; the third side ends as `opponent-undid` with `by` the side that took back; afterwards the three stored histories are pairwise prefix-comparable | unit | 3 | [What a receiver does](#what-a-receiver-does), rule 4; [Histories stay prefix-comparable](#histories-stay-prefix-comparable) |

## Stages

| Step | Content | Criteria | Needs |
|---|---|---|---|
| 1. Help disclosure, retries and restart, two players | the help levels and the online rule of the strip; every layout of this spec in its final form; HELP; levels in MOVE, SYNC, END and the record; badges, live region, move list marks; the R9 texts replaced; the consent texts; DECLINE `unsupported` for three players; the copy rules, "Rebuild connection" and the retry budget; the common position and the restart after a desync | 1 to 14, 16 (codec), 17, 33 (MH1, MH2, MR1, MR2), 36, 40 to 47, 49, 51 to 57 (take-back, added on 2026-12-18) | P6 wires the play screen (P5 Pre-3); open questions 2 to 5, 11, 14 (HELP rate, payload size, retry numbers), 15 and 17 answered |
| 2. AI seat, two people | three players with one guest and the AI on the host; `play(move, { remote: seat })`; `chooseMove`; the ACK queue; the merge that names each move's seat; the address with `p=3`; resign in a game of three | 15, 16 (accept), 18 to 22, 33 (MT1), 34, 35 | step 1; open questions 6 to 9 answered |
| 3. Three people | the mesh with its contact precondition; the invitation of two guests; LINKED; the lead guest; held and duplicate moves; the sync window; the merge with two peers; the attempt cadence and budget per side; W-IP per co-player; migration step 3 | 22 (relayed END), 23 to 32, 33 (MT2, MT3), 37 to 39, 41 (LINKED), 42 (END relay), 46 (three), 48, 50, 58 | step 2; open questions 1, 10, 12, 14 (attempt cadence) and 16 answered |

Each step ships alone: step 1 changes nothing about who plays, step 2 needs one session per side like a game of two, and only step 3 needs the mesh. Building every layout in step 1, LINKED included, means that steps 2 and 3 change no byte layout.

Origin: the steps and their order are this spec *(proposal)*.
Rationale: the help disclosure is the change the owner asked for first, and it touches every game of two. R13 and R14 touch every game of two too, so they ship with it. The AI seat reuses the session model of P5. The mesh brings the most new rules and the most new privacy text.
Limits: step 2 changes the meaning of `resign` for three players, which step 3 relies on.

## Code that must still follow

These places follow the rules before this spec, read on 2026-12-14. Each change starts with a test of the criterion named, seen red against the code of that day.

| Place | Rule today | Rule after this spec | Criteria |
|---|---|---|---|
| `web/src/game/hints-policy.ts` | `hintsAllowed`: no engine work while live (R9) | `helpLevelOf` and the online rule of [Changes to the hints rule](#changes-to-the-hints-rule) | 1, 2 |
| `web/src/app/PlayScreen.tsx`, lines 173 to 189, 445, 537, 556 to 563 | `useGuides` and `useAdvantage3` run at every guide level; strip and explain card in every game | in a live online game, strip and explain card only at the help level `ai`; badges in the seats card | 2, 12 |
| `web/src/ui/Panels.tsx`, `MoveList` | no help marks | the "AI" mark and the start position | 11, 12 |
| `web/src/ui/GuideSettings.tsx` | no line for online games | the disclosure line | 12 |
| `web/src/online/game/codec.ts` | MOVE 6 bytes; HELLO 23 bytes with role and host seat 0 or 1; CHALLENGE 24 + ⌈14n/8⌉; limits 200 and 250; `MAX_SIGNAL_PAYLOAD_CHARS` 1,024; no HELP | the layouts of [Messages](#messages) and [The CHALLENGE](#the-challenge), HELP, LINKED and `by` in END included; `moveLimit` with the player count; 2,048 characters | 5, 6, 10, 16 |
| `web/src/online/game/types.ts`, `index.ts` | one `contactId`, `hostSeat: Side`, `OnlineVariant` without players, `challenge(contactId, …)` | the view and API of [Phases and the view for three](#phases-and-the-view-for-three) | 8, 23 |
| `web/src/online/game/runner.ts` | one contact per game; `#seats` returns 2 seats; `localSeat = 1 - hostSeat`; `toVariant` sets `players: 2`; `#onStart` and `#onIncomingSession` accept only the host's contact; `playLocal` sends one move; attempts per game; `decodeMoves(…, 250)` | links per co-player; seat binding; HELP; the level of a move and `pendingHelp`; LINKED; the ACK queue; the sync window; START from the lead guest; the AI driver; attempts and budget per side | 3, 4, 7, 18, 24 to 27, 34, 36, 37, 39 |
| `web/src/online/game/match.ts` | `moveVerdict` checks `isRemoteTurn()`; the merge treats a non-remote turn as a conflict; `acceptedPly`: L or L − 1 | the seat bound to the link; the held move; the duplicate rows; levels in the history element; the RESIGN and LEAVE range of [Ending](#ending-a-three-player-game): L − 2 to L with an AI seat, L − 2 to L + 2 with three people | 9, 19, 22, 25, 28, 35, 37, 38 |
| `web/src/game/game.ts`, `setup.ts` | `checkedSeats`, `isRemoteSetup`, `remoteSeatOf`, `humanVsRemote`: exactly one `remote` seat, two players; `play(move, 'human' \| 'remote')` | one `human` and one or two `remote` seats; `play(move, { remote: seat })` | 15 |
| `web/src/app/game-url.ts` | `p=3` requires `s` | `p=3` without `s` for an online game | 21 |
| `web/src/online/game/runner.ts`, `match.ts`, `types.ts` (R13, R14) | a copy of a MOVE, ACK, HELLO, SYNC, ACCEPT or START is a protocol violation or ends a session, as in P5; "Reconnect" only while waiting; attempts bounded per game, not by a `room.open` budget; no confirmed ply | the copy table of [Retries](#retries-without-double-processing); "Rebuild connection" in every live phase with `rebuildAt`; the budget per side in every game; the confirmed ply per co-player; `commonPly` and `cause` in `over` | 40 to 47 |
| P6 result card (not built) | — | the cause line and the two buttons of [Restarting a desynced game](#restarting-a-desynced-game) | 47, 49 |
| `web/src/online/game/mesh-game.ts`, `relayChoice` (found on 2026-12-15; **fixed** in commit `f3698a1` of 2026-12-15) | before the fix: "Play directly this time" set `directOnce` on every link of a game of three people, so the co-player whose link did not fail also got the IP address, also when the player hid it from that co-player | `directOnce` only on the link whose relay failed and whose co-player W-RELAY-BUSY names, kept on that link for every later session of the game ([The mesh](#the-mesh-links-sessions-and-attempts), "Every P5 session rule holds per link"; ADR 0007, the paragraph after the table of W-RELAY-BUSY). The code follows it; the five tests of `web/src/online/game/mesh-game.relaychoice.test.ts` pin it, without a criterion number of this spec | — |
| `web/src/online/contacts/records.ts`, `store.ts`, `migrations.ts` | 13 keys; `contactId`, `label`, `hostSeat: 0 \| 1`; `gameMoveLimit` 200 or 250; index `byContact` | the record of [Storage for three players](#storage-for-three-players); migration step 3 | 11, 32 |
| `web/src/online/game/codec.ts` (R15, read on 2026-12-18) | `ENDS` holds four kinds; kind `0x04` is malformed | kind `0x04` `undone` ([END kind `undone`](#end-kind-undone)) | 51 |
| `web/src/online/game/types.ts`, `index.ts`, `runner.ts`, `mesh-game.ts` (R15) | no take-back in an online game; `restartOffer` answers `null` for every reason but `desync` | `undo()`, the reasons `undone` and `opponent-undid`, `over.undoPly`, the receiver rules, the reply and the relay of END `undone`, `restartOffer` for both reasons ([Part G](#part-g-taking-back-a-move-in-an-online-game)) | 52 to 56, 58 |
| `web/src/online/contacts/records.ts` (R15) | `end.reason` without the two reasons | `end.reason` with `undone` and `opponent-undid`; `end.undoPly` and its validation | 57 |
| `web/src/online/ui/OnlineActionBar.tsx` and the over card (R15; the rows of R15 were built on 2026-12-18, commits `5144e64` to `222da26`) | no Undo in an online game (header comment: "an online game has no takeback") | Undo with its question, and the warning card with two buttons ([P6 spec](2026-12-15-online-ui.spec.md#states-the-gallery-does-not-draw)) | 52, 55; P6 criteria 86 to 88 |

## Other documents that must follow

- **P5 spec.** Each of these passages gets a pointer to this spec:
  - every R9 passage named in [Changes to the hints rule](#changes-to-the-hints-rule);
  - the Non-goal "Three players, and an online game with a `remote` seat beside an `engine` seat", and the Constraints rows "Two players only" and "A side applies a move of the peer only through `GameController.play(move, 'remote')`";
  - "The remote seat" (its table and `play`), and "Host, guest and what the host decides" ("The player count is 2"; "No engine level");
  - "App signals" (CHALLENGE, END) and "Layouts" (HELLO, SYNC, MOVE, HELP, LINKED);
  - "Session protocol" (step 2: the role check and the start of the game; step 4: the ACK of the merge; the phase table, which lacks HELP and LINKED), "Moves: validation and answers" (the table and the ACK rule "n = L"), and "Merge of histories" ("An honest extension holds at most one move"; `play(move, 'remote')`);
  - "Rules of the invitation", rule 8: in a game of three people, a CANCEL from a co-player ends a started game ([Invitation](#invitation-with-two-guests), rule 9);
  - "Ending a game" (the ply rule of RESIGN and LEAVE; "END as a reply"), and "Sessions and reconnect" ("Only the host calls `connect`"; "Moves while waiting … sends nothing");
  - "Phases", "View type" and "API for P6" (`contactId`, `suspended[].contactId`, `challenge(contactId, …)`);
  - "The address of an online game" ("An online game has two players … so `p`, `s` and `r` never occur") and "Continuing a position" (seats for two players only);
  - "Bounds and timeouts" (payload, move limits), "Storage" and "Draft texts for P6".
  - for R13, every P5 rule that [Retries](#retries-without-double-processing) lists as changed, "Sessions and reconnect" ("Reconnect" in every live phase) and "Bounds and timeouts" (the `room.open` budget in a game of two);
  - for R14, "Ending a game", item "Receiving END" (an END after a desync raises the confirmed ply), "View type" (`commonPly`, `cause`), the draft text of `desync`, and "Continuing a position" (the preset ply).
  - for R15, "App signals" (END kind `0x04`), "Ending a game" (a row for the take-back; "END as a reply" for `undone`), "View type" (`undoPly`), "Storage" (`end.undoPly`) and any sentence that an online game has no takeback. Done on 2026-12-18: each of these passages and the Non-goal on takebacks point to Part G.
- **ADR 0006 and the contacts spec (R16).** ADR 0006, "Deadline and lifetimes", and the contacts spec, "Transitions" and criterion 25, let the inviter keep an open invite until a read after `expiresAt + 300,000` finds no answer, and take an answer that arrives later. Under R16 the inviter refuses an invite older than 24 hours by its own clock: from `now > expiresAt` on, at a load, at a read and when a timer fires, it ends the open invite and deletes the mailbox with `capA`, also when an answer is waiting. The invitee keeps its window of 300 s for clock skew (ADR 0006, step 2). The [P6 spec](2026-12-15-online-ui.spec.md#states-the-gallery-does-not-draw) shows the state "Invite expired". The server keeps its clean-up: a mailbox expires 48 hours after its offer and leaves storage at most 1 hour later ([P3 spec](2026-12-06-signal-worker.spec.md#invite-mailbox), "Lifetime, one rule"). *(proposal for the exact boundary and the end of the 300 s on the inviter's side)* Done on 2026-12-18: commit `a43920f` built the rule, and ADR 0006 and the contacts spec state it.
- **Formal model.** Done on 2026-12-18: the model's `README.md` and ledger row A18 state that the END kind `undone` is not modelled and which proved facts cover it.
- **P4 spec:** "Sessions at a time" gets a note that a game of three people uses 2 of the 3 sessions per installation, and that the 3 stays.
- **ADR 0006:** "When to revisit", item "Three-player mode": a game of three in which all players are contacts uses `pskMode 0x01` per pair and needs no new ADR; `0x02` stays reserved for players who are not contacts. The residual risks: the host chooses the AI's moves, and a guest or the host can forge a relayed move or level in a SYNC, which ends the game with `desync` when the owner's MOVE or session arrives. Any side of a game of three people can also send different moves of one ply to the two others, which splits the two honest boards until those two compare histories ([Merge with two peers](#merge-with-two-peers), Limits).
- **ADR 0007.** These rows, texts and paragraphs change:
  - rows D5 ("the IP addresses of both players"), D10 ("To the other player") and D18 ("per pair": up to three pairs per game);
  - row D16 ("the other player only"; the help levels; two contacts per game);
  - rows S7 and S8 (W-IP per co-player at the challenge and the acceptance) and S19 (W-CHALLENGE for three players);
  - row R16 ("Name the recipients, including the other player") and layer 3, row 5 ("other players");
  - the texts W-CONSENT, W-DETAILS, W-IP, W-CHALLENGE and W-RELAY-BUSY ("tells the other player");
  - "When to revisit", item "The three-player mode", which this spec answers;
  - the paragraph "In a three-player game, a co-player may not be one of the player's contacts", which gets the precondition of [Who can play](#who-can-play-a-three-player-game) and its remaining leak: the host learns that two guests are contacts of each other from an accepted challenge ([The CHALLENGE](#the-challenge), Limits).
  - Done on 2026-12-15 for the IP address in a game of three people ([The IP address in a game of three people](#the-ip-address-in-a-game-of-three-people)). Changed: rows D5 and D10; the Controls rows "Hide my IP address", with a new section; rows S7 and S8. Also the bullet on the IP address in W-CONSENT, a new line in W-DETAILS, and a line for a game of three in W-IP. The other items of this list stay open.
  - Done later on 2026-12-15 for the wording "the other player": row R16, row D16 ("the other players of the game only"), the bullets on encryption and on move help in W-CONSENT, the lines on STUN, TURN and "To the other players" in W-DETAILS, and the paragraph after the table of W-RELAY-BUSY ("tells both other players"; "Play directly this time" acts on the connection to one contact). A later revision of the same day added there that the code applied "Play directly this time" to both links, against the rule of [The mesh](#the-mesh-links-sessions-and-attempts). Commit `f3698a1` fixed the code, and the revision of 2026-12-16 replaced that paragraph ([Code that must still follow](#code-that-must-still-follow), row `mesh-game.ts`). The consent rows of [Consent texts (ADR 0007)](#consent-texts-adr-0007) quote the new wording. Layer 3, row 5, is written in [`docs/online-privacy-page.md`](../online-privacy-page.md). Still open: rows D18 and S19, the texts W-CHALLENGE and the rest of W-IP, "When to revisit", and the paragraph on co-players who are not contacts.
- **`docs/web-ui.md`.** These sections change:
  - "Guide levels", "Advantage strip" and "Explain this position and live figures" get the online rule, and the sentence of the three-player indicator follows the code;
  - "Game URL" and "Start dialog" get the address with `p=3` and without `s`;
  - "Board and play screen for three seats" gets the badges and the AI mark in the move list. It also gets the marbles of an online game of three: the local person amber, the co-players blue and pearl in seat order, as in the row "three players, one person".
  - Done on 2026-12-15: all three items. "Game URL" has a section "Addresses without seats", and "Start dialog" names the three-player link without `s`; the badges, the AI mark and the marbles stand in "Board and play screen for three seats", marked as planned for P6.
- **Abuse argument** (`docs/online-abuse-and-client-security-argument.md`): HELP as a message not bounded by the turn; the held move; the relayed move in SYNC; lemma B-L11 again for the co-guest's channel ID; copies as messages that the turn does not bound, with their bound of 10 per 5,000 ms; the `room.open` budget in a game of two; an END that tries to lower the common ply; equivocation in a game of three people (a side sends different legal moves of one ply to the two others; a residual risk, finding F1, [open question 16](#open-questions-for-the-owner)) and the rule that, after a desync in a game of three people, the common ply comes from compared histories only. Done on 2026-12-15: the grace after an interruption as a residual risk.
- **Design gallery** (`web/design/online/`, generator in `web/design/online/_tools/gen/`):

| Flow | Change |
|---|---|
| 02 consent | states 2.3 to 2.5 with the consent texts of this spec |
| 04 contacts | state 4.8: the question counts games of three |
| 07 challenge | state 7.1 and 7.25: the player count and the seat rows; new states: challenge two contacts; challenge one contact with the AI seat; waiting for two answers, one accepted; one guest declined, with "Play with the AI instead of [name]"; incoming challenge of three with W-IP for the host and the co-guest; incoming challenge with the AI seat; incoming challenge while hidden from the co-guest; the incoming challenge line on move help (7.9, 7.27) |
| 08 game | state 8.1: badges instead of "no engine help"; state 8.10: the AI summary on the result card; new states: a co-player switched to AI help (badge, live region, move list mark); the own guide card with the disclosure line; the line where the strip stands below `ai`; a game of three people with two connection lines; one co-player's link lost in a game of three; the AI is thinking on the host's device; the host lost while the AI is on turn; resign and leave in a game of three; "Rebuild connection" while playing and while a move is unconfirmed, and while the budget makes it wait; the desync result card with a cause and the two buttons |
| 11 continue | state 11.4: the confirmation that "Continue from here" counts as AI help; state 11.10: a reload of a game of three; new states: the dialog opened at the common position, and with the AI on the faulty seat |
| 12 saved | state 12.1: the AI summary per game; state 12.8: the step control with AI marks |

## Decided and proposed

| Item | Value | Status |
|---|---|---|
| Help in online games | allowed | owner, R10 |
| Disclosure | the co-players see which help a player uses: none, targets or AI | owner, R12 (core) |
| AI seat allowed | one optional AI seat in a game of three | owner, R11 (core) |
| Game address | moves and variant only | owner, R4 |
| Help levels | `none`, `targets`, `ai`, derived from the play screen | proposal |
| Strip and explain card | in an online game only at `ai` | proposal, open question 2 |
| Level of a move | the highest level in force since the previous local move, kept across a reload in `pendingHelp` | proposal, open question 5 |
| Wire | MOVE 7 bytes, HELP `0x08` of 3 bytes, LINKED `0x09` of 2 bytes, HELLO 26 bytes, levels in SYNC and END, `by` in END, CHALLENGE 60 + ⌈14n/8⌉ | proposal |
| Version | `0x01` changed in place while the online mode is unreleased, else `0x02` ([Messages](#messages)) | proposal |
| Unknown help values | a protocol violation | proposal |
| Address of a game of three | `p=3` without `s` | proposal |
| Who plays a game of three people | contacts of each other; the host chooses the seats | proposal, open question 1 |
| Mesh | one session per pair; the host starts its links, the lead guest the guest link | proposal, open questions 1 and 10 |
| AI seat | computed on the host with `chooseMove`, sent as MOVE with level `ai`, checked by every guest | proposal, open question 9 |
| A drop | the game pauses until the dropped player's seat is on turn | proposal, open question 6 |
| An end | any resignation or leave ends a game of three for all, without a winner | proposal, open question 7 |
| Ranking | first winner; no "Play on for 2nd place" online | proposal, open question 8 |
| Retries | a retry of any message at any time is processed once; the connection can be rebuilt | owner, R13 |
| Restart after a desync | a desynced game continues from a position, with the co-player or an AI re-seated | owner, R14 |
| Default position after a desync | the common position, the longest history that every honest side confirmed; "my position" as the second choice | owner, R14 |
| Copies | same ply and content: ACK again or no change; same ply, other content: conflict; RESIGN, LEAVE and END: the first decides; a copy of SYNC is the session's first SYNC; a copy of a held MOVE changes nothing | proposal |
| MOVE table and sync window, game of three people | no row 3 (ACK queue not empty); a wrong ACK in the sync window ends the session, not the game; the ACK check counts the length before a held MOVE | proposal |
| Sync pause, game of three people | the sync window of a link stands still while a side holds a SYNC before its start; the peer pauses only when its SYNC carried more moves, for at most 300,000 ms; `links[].syncPaused` in the view | proposal; the indicator "Sync paused": the owner's message of 2026-12-15 ([P6 spec](2026-12-15-online-ui.spec.md#the-sync-indicator)); the cap of 300,000 ms: confirmed by the owner on 2026-12-18 |
| RESIGN and LEAVE ply range | L − 1 to L with two players; L − 2 to L with an AI seat; L − 2 to L + 2 with three people | proposal |
| Start of a game of three people | LINKED; the deadline of 300,000 ms only for a side that has sent LINKED on no link; a CANCEL from a co-player ends a started game | proposal |
| Equivocation by a faulty side, game of three people | a residual risk, like the forged relay | proposal, open question 16 |
| Flood bounds during an interruption | while a session is interrupted and for 5,000 ms after the interruption ends, arrivals of HELP and copies are not counted, and the queue of waiting messages holds 64 instead of 8 | decided by delegation 2026-12-15 (open question 17); confirmed by the owner on 2026-12-18 |
| "Rebuild connection" | in every live phase, per link; a new session, and the SYNC settles the state | proposal |
| Retry bounds | 4 `room.open` per 60 s per side in every game; one copy per message per 2,000 ms; more than 10 received copies in 5,000 ms end the game | the 4 per 60 s and the 10 in 5,000 ms: decided by delegation 2026-12-15 (open question 14); the 2,000 ms: proposal |
| HELP bounds | one HELP per link per 1,000 ms; more than 10 received on one session in 5,000 ms end the game | decided by delegation 2026-12-15 (open question 14) |
| App signal payload | at most 2,048 characters | decided by delegation 2026-12-15 (open question 14) |
| Common ply | per co-player the largest of three sources, then the smallest over the co-players; after a desync in a game of three people, source 3 only; no new byte | proposal, open question 16 |
| Restart | a new game ID, kind continued; the old game stays stored as `desync`; the cause from the detail or the REJECT code | proposal |
| App build in HELLO | none; the cause of a desync names no app version | decided by delegation 2026-12-15 (open question 15) |
| Stages | 1 help disclosure with R13 and R14, 2 AI seat, 3 three people | proposal |
| Take-back in an online game | allowed; the co-players are warned, and a new game from the original position is offered | owner, R15 (2026-12-18) |
| How a take-back works | it ends the game on every side with END `undone` (kind `0x04`, `by`, the history after the take-back); reasons `undone` and `opponent-undid`, `undoPly`; two restarts, the position after the take-back as the default | proposal ([Part G](#part-g-taking-back-a-move-in-an-online-game)) |
| Invite age | the inviter refuses an invite older than 24 hours; the server cleans up expired mailboxes | owner, R16 (2026-12-18); the boundary `now > expiresAt` on the inviter's clock: proposal ([Other documents](#other-documents-that-must-follow)) |
| A failed "Go online" | a typed reason from the consent gate, and a visible state with "Try again" | owner, answer 3 of 2026-12-18 ([P6 spec](2026-12-15-online-ui.spec.md#owner-decisions-that-bind-the-screens)) |
| Shared origin | the consent gate refuses the activation on `github.io` and its subdomains; the build check stays | owner, answer 4 of 2026-12-18 ([P6 spec](2026-12-15-online-ui.spec.md#owner-decisions-that-bind-the-screens)) |

## Open questions for the owner

1. **Mesh or star.** A mesh needs all three players to be contacts of each other; otherwise a new ADR must define players who are not contacts (ADR 0006). In a star, the guests connect only to the host, and the host forwards their moves. Two guests who are not contacts could then play, and neither would see the other's IP address. But the host could play any legal move in one guest's name towards the other. Recommendation: the mesh with the contact precondition for step 3; a star only with its own ADR.
2. **The advantage strip in an online game.** Recommendation: only at the help level `ai`, so that `none` and `targets` mean "no engine output". The alternative is to show it at every level and count it as AI help for everyone, which makes every player `ai`.
3. **"Continue from here" during a live game.** Recommendation: allowed, with a confirmation, and it counts as `ai` for the next move. Alternatives: count it as `ai` for the rest of the game, or offer it only after the game (P5 open question 11).
4. **Marks in links.** The workflow wording asks for marks in a replay from a link where the data exist; the owner did not. Recommendation: no new field in the game address, so R4 stands; links show no marks, saved games do. The alternative is a field of 2 bits per move, which would tell every reader of a link how the game was played.
5. **Level of a move.** Recommendation: the highest level in force since the previous move. The alternative, the level in force when the player moves, lets a player look and switch back.
6. **A player who drops.** Recommendation: pause; any player can end the game. Alternatives: the host's AI takes over the seat after a wait, for example 10 minutes; or the game ends after a fixed time (P5 open question 8).
7. **Resign and leave with three.** Recommendation: they end the game for all, without a winner. The alternative, that the other two play on, needs an engine rule for a seat that gave up.
8. **Ranking with three.** Recommendation: first winner only; no "Play on for 2nd place" online in v1.
9. **The AI seat.** Recommendation: on the host, at one of the five strength levels, fixed for the game. Rule 6 of the invitation also offers the AI in place of a guest who declined, as a new challenge that the other guest accepts again. Keep that offer, or let the host only cancel?
10. **The guest link.** Recommendation: the lead guest is the guest on the lower seat. The alternative, the smaller fingerprint, matches the P4 glare rule but needs no less code.
11. **Consent.** Recommendation: ship the new consent texts with the first release, so the consent version stays 1.0. If the online mode is released first, steps 1 and 3 are material changes that raise the consent version and show W-CHANGE.
12. **IP address towards the co-guest.** Recommendation: W-IP for each co-player on the challenge screen, as row S7 does for the host. ADR 0007 proposes the relay as the default for a co-player who is not a contact; with the contact precondition that case does not arise.
13. **A game without help.** Should a later version let the host require "no help" in the challenge? Recommendation: not now; R10 allows help, and the disclosure makes it visible.
14. **Numbers.** **Decided in part by delegation on 2026-12-15:** HELP once per 1,000 ms per link, and more than 10 received HELP in 5,000 ms end the game; 2,048 characters per app signal; at most 4 `room.open` per 60 s on every side; more than 10 received copies in 5,000 ms end the game. Still open: one copy per message per 2,000 ms (no code of step 1 sends a copy by itself, `COPY_SEND_MS` in `web/src/online/game/invitation.ts`), and the attempt cadence of step 3. The question was: the values marked *(proposal)*: HELP once per 1,000 ms and at most 10 in 5,000 ms; 2,048 characters per app signal; at most 4 `room.open` per 60 s on every side, one copy per message per 2,000 ms, and at most 10 received copies in 5,000 ms (all before step 1); in a game of three people, one automatic attempt per 20,000 ms on the host and per 30,000 ms on the lead guest (before step 3).
15. **The app version in HELLO.** **Decided by delegation on 2026-12-15:** no app build in HELLO, as recommended. The question was: the cause of a desync can name different app versions only if HELLO carries the app's build. Recommendation: no. The build would tell every co-player which version a player runs. The rules line already says that one of them may need to update. The alternative adds a build field to HELLO in step 1.
16. **Equivocation in a game of three people.** A faulty side can send different legal moves of one ply to the two others; the two honest boards then differ until those two sides compare histories, and only then does the game end with `desync` ([Merge with two peers](#merge-with-two-peers), Limits; [Formal model](#formal-model), finding F1). Recommendation: accept it as a residual risk, like the forged relay, and take the confirmed ply after a desync from compared histories only, which the formal model proves sound with one faulty side. The alternative is an ACK that carries a short hash of the history it confirms: the two honest sides would then notice at the next ACK, at the cost of a changed ACK layout in every game (inference; the model does not check this alternative).
17. **Flood bounds after an interruption.** **Decided by delegation 2026-12-15, confirmed by the owner on 2026-12-18 ("fine as it is"):** the second fix. Arrivals of HELP and copies are not counted while a session is interrupted and for 5,000 ms after. In that time the queue bound of waiting messages widens from 8 to 64 ([Rate limits for retries](#rate-limits-for-retries); residual risk: [Part D](#part-d-bounds-relay-budget-and-abuse), "A forced interruption"). The question was: the bounds of 10 HELP and of 10 received copies in 5,000 ms, and the P5 bound of 8 waiting messages, count arrivals. An ICE restart of up to 30,000 ms holds an honest side's messages and then delivers them together, which can exceed a bound and end an honest game. This is a review observation (F8); the formal model has no time and does not check it. Two fixes: bound only what a side sends; or do not count arrivals in the first seconds after an interruption of the link ends. Recommendation: the second, applied to all three bounds, because outside that time a receiver keeps its own bound against a hostile peer, whereas with the first a receiver relies on the peer alone. The length of that time is a new number, like those of question 14.
