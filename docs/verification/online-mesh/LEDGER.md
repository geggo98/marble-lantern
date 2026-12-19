# Assumption ledger of the online game model

**TL;DR:** The proofs in this directory hold only if eighteen assumptions about the real system and the model's scope hold. This ledger lists each one with where the model states it, its source, the reason to believe it, and the check against the real system. The tool `dafny audit` finds no assumption inside the model's own logic. Of the eighteen rows, A1, A2, A3, A4, A12, A16 and A17 are checked by named tests, partly or for some cases; A5 and A8 are partly checked; the others have no check yet or are limits of the result. Rows A16 (time in the sync pause) and A17 (rule 9 before the start) are new on 2026-12-15. Row A18 (the take-back, END kind `undone`) is new on 2026-12-18; its tests do not exist yet. Row A12 is checked since 2026-12-16 for the decision tables of `match.ts`, within the bounds that the vector generator enumerates: two oracle tests feed vectors of the model to `match.ts`, and a freshness check fails when the model files change after the vectors were generated. The runner and the wiring of `mesh-game.ts` stay unchecked against the model. The model and its results are described in [`README.md`](README.md).

## Scope of this ledger

- **Date and commit:** the rows A16 and A17, the run of `dafny audit` and the readings of `web/src/online/game/mesh-game.ts` and its tests took place on 2026-12-15, on the files of the commit that adds `SessionPauseProof.dfy` (parent commit `7da8e1e`). Every other run and reading of a test file named here took place on 2026-12-14, at commit `32a310c` of the online-mode feature branch, except rows A3 and A12, which were read and run again on 2026-12-17 at commit `fa43991`.
- **Terms:** words in capitals, such as HELLO, SYNC, MOVE, ACK, RESIGN, LINKED, END, CANCEL and START, are the names of game messages and app signals in the spec, not abbreviations. Artificial intelligence (AI) names the engine that plays one seat. An architecture decision record (ADR) records a design decision of this repository. An ICE restart (Interactive Connectivity Establishment) finds a new network path for an open session.
- **Model files:** `docs/verification/online-mesh/*.dfy`.
- **Spec:** the model follows [`docs/plans/2026-12-14-online-help-and-three-players.spec.md`](../../plans/2026-12-14-online-help-and-three-players.spec.md), with the parts of the P5 spec [`docs/plans/2026-12-10-online-game.spec.md`](../../plans/2026-12-10-online-game.spec.md) and the P4 spec [`docs/plans/2026-12-08-online-transport.spec.md`](../../plans/2026-12-08-online-transport.spec.md) that it builds on.

## What the audit tool shows

In `docs/verification/online-mesh`, the command

    nix shell nixpkgs#dafny -c dafny audit *.dfy

printed `Dafny auditor completed with 0 findings` and exited with 0, also on 2026-12-15 with the sync pause. So the model has no `assume`, no `{:axiom}`, no `{:extern}` and no lemma without a body: no step of the model's own logic is assumed.

The legality function `legal` is a function value in `Rules.Config`, not a declaration without a body, so the audit does not list it; row A1 covers it. The audit cannot list the model's assumptions about the environment and its scope either. Those rows were collected by hand from the model files.

## Rows at a glance

| Id | Assumption, in short | State of the check |
|---|---|---|
| A1 | one legality function for all honest sides | checked for one build; unchecked across builds |
| A2 | once and in order within a session | checked at the record layer; unchecked at session level |
| A3 | no forged messages | checked for records and for app signals; a replay of an app signal after a reload stays open |
| A4 | store before send; the store keeps every move | checked for two players and moves; unchecked for levels and three players |
| A5 | one message at a time, as one step | partly checked; unchecked for a crash inside the step |
| A6 | the same start for all sides | unchecked for three players |
| A7 | the seat order | unchecked |
| A8 | one game per model | partly checked |
| A9 | the Session model's environment covers the real mesh | unchecked; argued, not machine-checked |
| A10 | the Mesh model covers the tables | proved per message; argued for whole runs; unchecked against the system |
| A11 | no time, no rate limits | unchecked; outside the model |
| A12 | the tables are the spec, not the code | checked for the decision tables of `match.ts` within the enumerated bounds; runner and `mesh-game.ts` wiring unchecked |
| A13 | at most one faulty side | a limit of the result; no check applies |
| A14 | no fairness, no liveness | a limit of the result; no check applies |
| A15 | the tools that check the proofs | rerun after every tool upgrade |
| A16 | time in the sync pause: a timer may fire at any time while its rule allows it | checked for the durations of criterion 50; unchecked for the delivery time of a SYNC |
| A17 | rule 9 before the start: a side that has not started applies nothing | checked for MOVE and SYNC by named tests |
| A18 | a take-back ends the game; END `undone` carries a prefix of the sender's stored history | unchecked; the tests are to be named by the builder |

## The rows

Each row names: what is assumed; where the model states it; the source; the reason to believe it; the check against the real system; and the state of that check. Test names are quoted as read on 2026-12-14.

### A1: one legality function

- **Assumption:** all honest sides evaluate the same legality function, and it depends on the move list only, not on help levels.
- **Stated in:** `Rules.dfy`, `Config.legal: (seq<Move>, Move) -> bool`. Every theorem quantifies over all such functions.
- **Source:** spec, section "Seat binding and validation".
- **Reason:** every side runs `GameController.play` of the same app.
- **Check:** for one build, the test "the first legal move until the controller reports an outcome: both histories and outcomes are equal (criterion 36)" in `web/src/online/game/runner.game.test.ts`. For two different builds: none.
- **State:** checked for one build; unchecked across builds. A difference between builds shows as `desync` with the cause `illegal-move` or `rules`.

### A2: once and in order within a session

- **Assumption:** within one session, the record layer delivers each record once and in send order, or the session ends. After a side has left a session, it reads nothing more of it.
- **Stated in:** `Session.dfy`, the queues `ab` and `ba`; `DeliverA` takes the first packet only.
- **Source:** P4 spec, "Records and the message channel for P5"; P5 spec, "Session protocol" ("Within one session the record layer delivers every message once and in send order").
- **Reason:** the record layer keeps record counters for each session (P4 spec, "Interruptions and ICE restarts"), and a replayed or skipped record fails and ends the session (P4 spec, criterion 34).
- **Check:** at the record layer, the tests "a record sent twice (replay)", "a skipped record", "two records swapped", "many records in both directions in order" and "a failed open kills the channel: the next valid record fails too" in `web/src/online/crypto/record.test.ts`. At session level, `web/src/online/transport/session.test.ts` exists, but its test names were not read.
- **State:** checked at the record layer; unchecked at session level until someone confirms that `session.test.ts` covers "once, in order, or the session ends".

### A3: no forged messages

- **Assumption:** a message that arrives on a link was sent by that co-player. A faulty side cannot forge a message of an honest side, and cannot break A2 on a link between two honest sides.
- **Stated in:** `Mesh.dfy`, step `Deliver`: `pk in s.sent || c.byz == Some(pk.from)`; `Node.dfy`, the parameter `peer`.
- **Source:** [ADR 0006](../../adr/0006-online-crypto-suite-and-threat-model.md), the session handshake on the keys of one pair (`pskMode 0x01`).
- **Reason:** only the two contacts of a pair hold the keys of their sessions, so a third side cannot produce a record that opens on that session (ADR 0006).
- **Check:** `web/src/online/crypto/handshake.test.ts`, and the test "a record from a channel with other keys" in `record.test.ts`. For the app signals END, CANCEL and START: `#handle` in `web/src/online/transport/hub.ts` (lines 350 to 366, read on 2026-12-17) opens every signalling blob with `openSignal` under the keys of its contact and drops a blob that fails, before an app signal reaches the game. `web/src/online/crypto/signalling.test.ts`, group "criterion 30: openSignal rejects", checks the refusal of a blob of another pair, an own blob reflected back, a flipped bit in every region and a `sentAt` more than 300,000 ms away (read on 2026-12-17; the test review of 2026-12-16 named both places).
- **State:** checked for records and for the authenticity of app signals. Residual risk: a replay. `openSignal` accepts a `sentAt` within `MAX_SKEW_MS` = 300,000 ms of the clock (`web/src/online/crypto/signalling.ts`, lines 29 and 97), and the table of `seq` values that drops a copy lives in memory only (`web/src/online/transport/acceptance.ts`, header, Limits: "after a reload a replayed app message with a fresh `sentAt` passes again"). So whoever saw an app signal of the pair, the signalling service for one, can replay it within 300 s after the receiver reloads. The model assumes that this does not happen; no test shows what a replayed END, CANCEL or START does to a game.

### A4: store before send

- **Assumption:** a side stores a move before it sends the MOVE or the ACK for it. The stored history survives a crash and a reload. The store never drops or changes a stored move.
- **Stated in:** `Mesh.dfy`, step `Crash` keeps `hist`; `Session.dfy`, `Init` (each side holds all moves of its own seats) and `LeaveA`.
- **Source:** P5 spec, "Moves: validation and answers" ("stores the new history … Only then does it send MOVE"); spec, "Storage of the levels" (forward-only).
- **Reason:** in the code at commit `32a310c`, `playLocal` awaits `#persist` before `#send`, and `#onMove` and `#onSync` persist before the ACK ([README, Model and code](README.md#model-and-code)).
- **Check:** the test "with a store that answers late the MOVE leaves only after the write" in `runner.game.test.ts`, and the test "replaces a running record by the same game with the same or more moves, and refuses fewer moves or a changed earlier move" in `web/src/online/contacts/store.games.test.ts`.
- **State:** checked for two players and moves. Unchecked for the levels (`help`), `pendingHelp` and three players: spec criteria 11, 36 and 45 will check them, and they are not built.

### A5: one message at a time

- **Assumption:** a side handles one message at a time. The history change, the store write and the reply to one message form one step. A crash inside the step has the same effect as a crash before the message.
- **Stated in:** every step function of `Session.dfy` and `Mesh.dfy`.
- **Source:** P5 spec, "Session protocol" ("processes received game messages one at a time").
- **Reason:** the runner queues each message until the previous one is handled. For a crash between the store write and the reply, the next session's SYNC carries the stored move, so the peer learns it anyway.
- **Check:** the test "a message that arrives while the previous play still waits is handled after it: the ACK of the first move leaves before the answer to the second" in `runner.game.test.ts`. No test injects a crash between the store write and the reply.
- **State:** one message at a time: checked. A crash inside the step: unchecked.

### A6: the same start for all sides

- **Assumption:** all sides of a game start with the same start position, seats, AI seat and variant.
- **Stated in:** `Mesh.Init`, `Session.Init`; one `Config` per model state.
- **Source:** spec, "Invitation with two guests", rule 2 (the same game ID and start position to both guests); the HELLO check.
- **Reason:** the host sends the same CHALLENGE values to each guest, and HELLO compares the variant at each session start.
- **Check:** for three players, spec criteria 16 and 23, which are not built. For two players, `web/src/online/game/runner.invitation.test.ts` exists, but it was not read.
- **State:** unchecked for three players; unchecked for two players until someone reads `runner.invitation.test.ts`.

### A7: the seat order

- **Assumption:** the seat of a ply is the ply modulo the player count, also in a continued game; no seat is ever skipped.
- **Stated in:** `Rules.dfy`, `SeatOf`, `OwnerOf`.
- **Source:** spec, "Seats and what the host decides" ("Seat 0 moves first, then 1, then 2"; ranking rule `first`).
- **Reason:** with the ranking rule `first` the game ends when the first seat finishes, so no finished seat has to be skipped (inference from the spec section above).
- **Check:** spec criterion 15, which is not built.
- **State:** unchecked.

### A8: one game

- **Assumption:** a message of another game never reaches this game.
- **Stated in:** not modelled; the model has one game.
- **Source:** the game ID in HELLO and in every app signal.
- **Reason:** a receiver compares the game ID of every HELLO and app signal with its own game (inference from the source).
- **Check:** the test "a START of an unknown game is ignored" in `web/src/online/game/runner.resume.test.ts`.
- **State:** partly checked: for START, not for every message.

### A9: the Session model's environment covers the real mesh

- **Assumption:** in `Session.dfy` the third side and each side's other link are environment steps (`ThirdMove`, `AdvanceA`) that allow more than the real mesh. The third side moves whenever its seat is on turn. A side can learn the next move of the canonical list at any time in a game of three people, and while it is outside this session in the other kinds of game.
- **Stated in:** `Session.dfy`, `CanThird`, `CanAdvance`.
- **Source:** an argument, not a proof. Every history change of a real side is a local move, a delivery on this session, or a move learned on another link or session, and each maps to one model step. An END app signal maps to "leave the session, game over".
- **Reason:** an environment that allows more steps than the real one can only add runs, so a safety result over the larger set holds for the real runs too.
- **Check:** none. A conformance check would replay recorded traces of three instances (spec criterion 30) against `Session.dfy`.
- **State:** unchecked; argued, not machine-checked.

### A10: the Mesh model covers the tables

- **Assumption:** the abstract side of `Mesh.dfy` accepts every history change that the tables of `Node.dfy` can make.
- **Stated in:** `Mesh.dfy`, `Recv`, `MaySend`.
- **Source:** proved per message by `Node.ReceiveSound` and `Node.ReleaseSound`: a history changes only by the MOVE at the next ply from the seat's link, or by the merge of a SYNC. That whole runs map in the same way is an argument.
- **Reason:** if every single message keeps the history within what the abstract side allows, then every sequence of messages does too; that step from messages to runs is the argued part.
- **Check:** none against the real system.
- **State:** proved at the level of one message; argued at the level of runs; unchecked against the system.

### A11: no time and no rate limits

- **Assumption:** the model has no time. A timer is a step that may happen at any time: a session end, the start deadline. The timers of the sync window may fire only while their rule allows it; row A16 covers them. Rate limits and flood bounds are not modelled: 10 copies per 5,000 ms, 10 HELP per 5,000 ms, 8 waiting messages, the `room.open` budget.
- **Stated in:** all model files.
- **Source:** spec, Part D.
- **Reason:** a timer that may fire at any time covers every real timing, so results about histories do not depend on the numbers. The bounds themselves stay unproved.
- **Check:** none.
- **State:** unchecked; outside the model. The README's finding F8 shows that the flood bounds can end an honest game after an interruption.

### A12: the tables are the spec, not the code

- **Assumption:** the tables of `Node.dfy` are the spec of 2026-12-14, written from the spec text. When the row was written, the code at commit `32a310c` implemented the P5 tables for two players only (`web/src/online/game/match.ts`, `runner.ts`); since commit `bf7ccb6` of 2026-12-15, `match.ts` also holds the MOVE, ACK and held-move tables of a game of three people.
- **Stated in:** `Node.dfy`.
- **Source:** spec, "Status": "Nothing of this spec is built" (2026-12-14).
- **Reason:** there was no code of this spec to model, so the tables follow the spec text. The code now follows the tables, and the check below compares the two.
- **Check:** the decision functions of `match.ts` against vectors of the model, which the Dafny program `Vectors.dfy` writes by sending exhaustively enumerated small states of one link end through `Receive` (and `Release` for the mesh) of `Node.dfy`:
  - `scripts/online/gen-dafny-vectors.zsh` runs `dafny run --no-verify Vectors.dfy` in a scratch copy of the model and writes `web/src/online/game/testing/dafny-vectors.json` (rule sets `FixedRules(TwoPlayers)` and `FixedRules(AiSeat)`) and, with the program argument `mesh`, `dafny-vectors-mesh.json` (`FixedRules(Mesh)`, the six ordered pairs of sides). The bounds are plies 0 to 4, an ACK queue of up to two plies, a held MOVE absent or present, histories of up to three entries, and the board rule `move < 3`. A run with 0 cases or an unparsable document fails instead of writing.
  - `web/src/online/game/dafny-oracle.test.ts` feeds 15,671 vectors to `moveVerdict`, `entryVerdict`, `ackVerdict`, `syncCopyVerdict`, `relateHistories`, `acceptedPly` and `allowedInPhase`; `web/src/online/game/dafny-oracle.mesh.test.ts` feeds 16,536 vectors to the rows that only a game of three people has (`meshMoveVerdict`, `meshAckVerdict`, `heldVerdict`, `meshAcceptedPly`). Every expected value comes from the `res` field of a vector. Cases where the model refuses for a reason that `match.ts` leaves to the codec or the controller count as delegated, not skipped; one model gap (LEAVE after HELLO, which `Node.dfy` refuses and the P5 spec allows) takes the spec's value.
  - Freshness: each vector file records the sha256 of the model files that the generator read (`generator.inputsSha256`). Since commit `a7aa90b` of 2026-12-16, a test in each oracle file and in `mesh-start.test.ts` compares it with the sha256 of the files as they are (`web/src/online/game/testing/model-inputs.ts`). The check found both vector files stale on 2026-12-16; they were generated again with Dafny 4.11.0, and only the hash line changed. A one-character change in `Node.dfy` or `Start.dfy` failed exactly these tests.
  - On 2026-12-17 `npx vitest run src/online/game/dafny-oracle.test.ts src/online/game/dafny-oracle.mesh.test.ts src/online/game/mesh-start.test.ts` in `web/` passed 24 of 24 tests in 3 files.
- **State:** checked for the decision tables of `match.ts`, within the bounds that the generator enumerates. Unchecked: states outside those bounds; the board rules, which the driver replaces by `move < 3`; and the wiring in `runner.ts` and `mesh-game.ts`, which decides when a table is asked and what happens with its verdict. The tests of spec criteria 25, 34, 37, 38 and 40 to 43 cover parts of that wiring, but no test compares it with the model.

### A13: at most one faulty side

- **Assumption:** at most one side is faulty or malicious. That side can send any message at any time on its own links.
- **Stated in:** `Mesh.dfy`, `MCtx.byz`; `Start.dfy`, `SCtx.byz`.
- **Source:** the task statement of the step that built the model.
- **Reason:** a limit of the result, chosen for the model, not a claim about the real system.
- **Check:** none applies.
- **State:** a limit of the result.

### A14: no fairness and no liveness

- **Assumption:** nothing is assumed about fairness, and nothing is proved about "eventually". P5 is proved as "an exit step is always enabled", not as "every game ends".
- **Stated in:** `Start.dfy`, `P5_Exit`; `SessionTheorems.dfy`, `P5_LinkActions`.
- **Source:** none; a limit chosen for the model.
- **Reason:** a limit of the result, not a claim about the real system.
- **Check:** none applies.
- **State:** a limit of the result.

### A15: the tools that check the proofs

- **Assumption:** the trusted base is sound: Dafny 4.11.0 and Z3 5.4.1, the Z3 that the nixpkgs Dafny wrapper puts on the `PATH`, from nixpkgs revision `e713fda5ec9fad59317d86214b1ee646a11896ea` (registry entry `nixpkgs`) for the runs of 2026-12-14, and revision `c555305170f8bdcc9d420912c04cdf3d6d61d08c` with the same versions for the runs of 2026-12-15.
- **Stated in:** none; the tools are outside the model.
- **Source:** none.
- **Reason:** a proof is only as sound as the tools that check it.
- **Check:** rerun the verify command of [README, How to rerun the proofs](README.md#how-to-rerun-the-proofs) after every tool upgrade.
- **State:** not a check of the system; rerun after an upgrade.

### A16: time in the sync pause

- **Assumption:** the model has no clock. The sync window of 15,000 ms is the step `PExpire`, enabled while `WindowRuns` holds. The start window of 300,000 ms that replaces it at the peer end is the step `PCapExpire`, enabled while `CapRuns` holds. Each step may happen at any time while it is enabled. So the model does not know that the start window is the longer one, that the holder's window resumes with the time that was left, or how long a SYNC takes to reach the peer. Result (a) of the sync pause needs the last point: until the peer end has read the holder's SYNC, its sync window still runs, so it must not run out before that SYNC arrives.
- **Stated in:** `Session.dfy`, module `SessionPause`, `PEnabled` (cases `PExpire` and `PCapExpire`); `Node.dfy`, `WindowRuns`, `CapRuns` and `PeerWaits`.
- **Source:** the owner decision of 2026-12-15, as built in `web/src/online/game/mesh-game.ts` (`#holdSync`, `#waitForPeerStart`, `#resumeSync`, `#syncExpired`; commits `9d403d1` to `2424e8a`); spec, "Merge with two peers", item "The sync window can pause".
- **Reason:** a timer that may fire at any time while its rule allows it covers every duration of that timer, so the safety results hold for any durations. What depends on the durations, the model cannot see.
- **Check:** `web/src/online/game/mesh-game.syncpause.test.ts` (spec criterion 50), among them the tests "the session is the same 20,000 ms after it opened (the reviewer's measurement was a new session of the pair every 20,000 ms): neither end closed it, and the link says `syncPaused`", "the window resumes with the time that was left: the SYNC came 5,000 ms after the session opened, so 10,000 ms are left when the start ends the hold and A's ACK of the SYNC of C is lost", "the pause ends with the start window: open 299,999 ms after the session opened, closed at 300,000 ms; the link is `down` and not paused" and "without a move in the SYNC of A there is no pause: the session is open and not paused 14,999 ms after it opened and closes at 15,000 ms (P5 step 5)". On 2026-12-15 the file ran with 10 of 10 tests passed (`npx vitest run` in `web/`).
- **State:** checked for the durations that these tests name. Unchecked: that a SYNC reaches the peer within 15,000 ms of the open session. The tests deliver it at once or after 5,000 ms; no test or measurement bounds the delay of the real transport.

### A17: rule 9 before the start

- **Assumption:** a side that has not started applies nothing. It makes no local move, learns no move on its other link, and lets a MOVE wait. A first SYNC that carries moves it lacks waits until the start, and the messages behind it wait too. The start itself may happen at any time in the pause layer (`PStart`); the real start follows the LINKED rule, which `Start.dfy` models.
- **Stated in:** `Session.dfy`, module `SessionPause`, `OldOk` and `PEnabled` (cases `PHold` and `PStart`); `Node.dfy`, `HoldsSync`.
- **Source:** spec, "Invitation with two guests", rule 9; `web/src/online/game/mesh-game.ts`, `#onSync`, `#dispatch` (case `move`), `#handle` and `#releaseWaiting`.
- **Reason:** the code checks `this.phase === 'starting'` before it applies a SYNC that is ahead or a MOVE, and keeps both in `waiting` until the start.
- **Check:** `web/src/online/game/mesh-game.findings.test.ts`, the tests of the two groups whose names begin "finding 1: a MOVE that arrives before this side has started waits for the start" and "finding 1b: a SYNC that carries moves and arrives before this side has started waits for the start, like a MOVE". On 2026-12-15 the file ran with 37 of 37 tests passed. In the code a HELP or a REJECT behind a held SYNC is handled at once; the model has neither message.
- **State:** checked for a MOVE and a SYNC on one link. Unchecked: that the start step of the model covers every real start; the link to `Start.dfy` is argued, as in row A9.

### A18: the take-back ends the game

- **Assumption:** the model has no take-back and no END kind `undone` (owner decision R15 of 2026-12-18; help spec, [Part G](../../plans/2026-12-14-online-help-and-three-players.spec.md#part-g-taking-back-a-move-in-an-online-game)). Its results cover a take-back only if three facts of the real system hold. First, the side that takes back keeps its stored history as it was and only shows less on its board. Second, its END `undone` carries a prefix of that stored history. Third, a receiver handles that END as every END: it merges the history, a prefix changes nothing and an extension is applied move by move, and its game is then over.
- **Stated in:** nowhere in the model; this row states it. In the model an honest END carries the sender's whole history (`Mesh.dfy`, `MaySend`, case `MEnd(h) => h == n.hist`), so an END `undone`, which carries a prefix, lies outside the model's honest sends. The row relies on the model's merge of a received END ([`README.md`](README.md), "What is modelled and what is not", item "END with a history"), on `P1_Agreement` and on `P4_ForwardOnly` (`MeshTheorems.dfy`).
- **Source:** help spec, Part G, sections "What the side that takes back does", "What a receiver does" and "Histories stay prefix-comparable".
- **Reason:** the proved P1 says that the histories of honest sides are prefix-comparable. Two prefixes of one history are always comparable, so the END history, a prefix of the sender's history, is prefix-comparable with every honest history. Under the three facts a receiver's merge therefore only keeps or extends its history with moves of the canonical move list (P3), and no stored history shrinks (P4). Because the take-back ends the game, no move follows the shorter board, so the histories stay prefix-comparable. A take-back adds no rule to the merge; the model is not re-opened by the take-back (section "When a row re-opens").
- **Check:** the tests that the builder of Part G writes for its criteria 53 to 58, to be named by the builder. They must show at least: the stored record of the side that takes back keeps its moves (criterion 53); the receiver's merge of a prefix and of an extension (criterion 54); and pairwise prefix-comparable stored histories after a take-back in a game of three people (criterion 58).
- **State:** unchecked; the code of Part G does not exist on 2026-12-18.

## Open work

These rows have no check against the real system yet, and count as open findings of the ledger:

- A18, until the builder names its tests;
- A1 across two builds; A5 for a crash inside a step; A6 for three players; A7; A9; A11; A12 for the wiring of `runner.ts` and `mesh-game.ts` and for states outside the generator's bounds; A16 for the delivery time of a SYNC.
- A2: nobody read `web/src/online/transport/session.test.ts` during this work. A reader must confirm that it covers "once, in order, or the session ends" at session level.
- A3: a replay of an app signal within 300 s after the receiver reloads.

## When a row re-opens

- A change of a file or rule that a row names re-opens that row in the same change.
- A change of the MOVE table, the ACK rules, the sync window and its pause, rule 9 before the start, the RESIGN ply rule, the LINKED rule or the confirmed-ply rule in the spec re-opens the model itself: `Node.dfy`, `Session.dfy`, `Start.dfy` or `Mesh.dfy` must follow, and the verify command must run again.

Origin: written by the step that built the model, on 2026-12-14; the spec adopts the second item as a proposal in its section "Formal model". Not an owner decision. The sync pause and rule 9 joined the list on 2026-12-15, together with their model; that addition comes from the task of the workflow step that built the model, not from an owner decision.
Rationale: a check or a proof holds for the file and rule it was made against. After a change, a row that stays closed claims a check that nobody made for the new version.
Limits: the rule covers the files and rules named in the rows, and the spec rules listed above. A change of the spec outside the model, such as HELP, byte layouts, bounds or texts, re-opens no row and not the model.
