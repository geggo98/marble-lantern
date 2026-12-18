# Formal model of the online game protocol

**TL;DR:** This directory holds a model of the online game protocol for two and three players, written in the proof language Dafny, and machine-checked proofs about it. On 2026-12-15 the verifier checked 561 proof obligations with 0 errors, and `dafny audit` found 0 assumptions in the model's own logic. The proofs show agreement, validity, no double processing, stable help levels, no stuck start, a sound common position and a sound sync window (properties P1 to P7). Since 2026-12-15 they also cover the sync pause: while a side that has not started holds a peer's SYNC, no sync window ends the session; where no side holds a SYNC, a window still ends it; and P7 still holds. The proofs found seven defects in the spec, each shown as a verified run (F1 to F7). Section [Findings against the spec](#findings-against-the-spec) adds one review observation outside the model (F8) and three smaller observations (F9, F10). The model has no clock: a timer is an event that may happen at any time while its rule allows it. So the model proves nothing about durations or liveness, and it allows one faulty side at most. The assumptions about the real system stand in the ledger [`LEDGER.md`](LEDGER.md).

## Contents

- [What the model covers](#what-the-model-covers)
- [How to rerun the proofs](#how-to-rerun-the-proofs)
- [The files](#the-files)
- [Why there are three models](#why-there-are-three-models)
- [What the environment may do](#what-the-environment-may-do)
- [What is modelled and what is not](#what-is-modelled-and-what-is-not)
- [The sync pause](#the-sync-pause)
- [Results per property](#results-per-property)
- [Findings against the spec](#findings-against-the-spec)
- [Mutations: each property seen red once](#mutations-each-property-seen-red-once)
- [Model and code](#model-and-code)
- [What is not proved](#what-is-not-proved)
- [Can the Dafny code be used in the product](#can-the-dafny-code-be-used-in-the-product)

## What the model covers

- **Spec.** The model follows [`docs/plans/2026-12-14-online-help-and-three-players.spec.md`](../../plans/2026-12-14-online-help-and-three-players.spec.md): every part on game messages, the start, retries and the restart. It includes the parts that this spec builds on: the P5 spec [`docs/plans/2026-12-10-online-game.spec.md`](../../plans/2026-12-10-online-game.spec.md) (session protocol, moves, merge, ending) and the P4 spec [`docs/plans/2026-12-08-online-transport.spec.md`](../../plans/2026-12-08-online-transport.spec.md) (records, sessions). The spec calls this model "the formal model" and points here from its section "Formal model".
- **Sync pause.** The model also follows the sync pause of 2026-12-15: the spec's section "Merge with two peers", item "The sync window can pause", and its code in `web/src/online/game/mesh-game.ts`, commits `ae38e60` to `979aac6` ([The sync pause](#the-sync-pause)).
- **Date and commit.** The runs of the sync pause ran on 2026-12-15, on the files of the commit that adds `SessionPauseProof.dfy` (parent commit `48e54ca`). So did the runs behind the counts of [How to rerun the proofs](#how-to-rerun-the-proofs) and [The files](#the-files), and the mutations M10 to M10c. Every other run named in this file ran on 2026-12-14, at commit `3efa728` of the online-mode feature branch. At that commit nothing of the modelled spec was built (spec, section "Status").
- **Terms.** Words in capitals, such as HELLO, SYNC, MOVE, ACK, RESIGN, LEAVE, END, HELP, LINKED, REJECT, CHALLENGE, ACCEPT, DECLINE, START, RETRY and CANCEL, are the names of game messages and app signals in the spec, not abbreviations. Artificial intelligence (AI) names the engine that plays one seat. An ICE restart (Interactive Connectivity Establishment) finds a new network path for an open session. Plies, seats, links, the held move, the sync window and the confirmed ply are defined in the spec, section "Terms" and the sections that the tables below name.
- **Approval.** The owner approved this work on 2026-12-14: a model in Dafny; the product code need not be Dafny.
- **Result.** 561 proof obligations verified, 0 errors; `dafny audit` reports 0 findings. Seven verified findings against the spec (F1 to F7), one review observation outside the model (F8), and three smaller observations (F9, F10). On 2026-12-15 F1 to F9 were folded into the spec as proposals; F10 is new on that day.

## How to rerun the proofs

**Tools.** Dafny 4.11.0 from nixpkgs, registry entry `nixpkgs`, revision `e713fda5ec9fad59317d86214b1ee646a11896ea` on 2026-12-14 and revision `c555305170f8bdcc9d420912c04cdf3d6d61d08c` on 2026-12-15. Both bring Z3 5.4.1 and .NET 8. The runs used macOS 26.6.2 on arm64.

**Verify everything.** In `docs/verification/online-mesh`, run:

    nix shell nixpkgs#dafny -c dafny verify --verification-time-limit 120 *.dfy

Expected: the last line is `Dafny program verifier finished with 561 verified, 0 errors`, and the exit code is 0. On the machine above the run of 2026-12-15 took 59 s of wall time. The command names every file on purpose, because `dafny verify` does not verify included files. The default time limit of 30 s per proof was enough for all files in the runs of 2026-12-14; the 120 s are a margin.

**List the assumptions.** In the same directory, run:

    nix shell nixpkgs#dafny -c dafny audit *.dfy

Expected: `Dafny auditor completed with 0 findings`. Read that line: the command exits with 0 also when it reports findings.

**Run the executable demo.** `dafny run` writes build files next to the source, so do not run it in this directory. Copy `Demo.dfy`, `Node.dfy` and `Rules.dfy` to a scratch directory and run there:

    nix shell nixpkgs#dafny -c dafny run Demo.dfy

The output of 2026-12-14 was:

    both links play
    move applied once, copy acknowledged again: [Rules.Entry.Entry(513, 1)]
    ACK queue empty, copy of the ACK ignored
    same ply, other level: Rules.Option.Some(Node.Code.Conflict)

**Verify one theorem alone.** Run `dafny verify --filter-symbol <lemma> <file>.dfy`, with the lemma name and its file from [Results per property](#results-per-property).

## The files

The verifier line of each file comes from `dafny verify --verification-time-limit 120 <file>`, run on 2026-12-15. The 19 files hold about 6,200 lines. The lines add up to the total of [How to rerun the proofs](#how-to-rerun-the-proofs).

| File | Verifier line | Content |
|---|---|---|
| `Rules.dfy` | 24 verified, 0 errors | moves, levels, histories, kinds of game, seat owners; `legal` as a function value |
| `Node.dfy` | 28 verified, 0 errors | the decision tables of one side for one message: merge, SYNC, ACK, MOVE table, held move, RESIGN and LEAVE; `SpecRules`, `FixedRules` and `PauseRules`; the predicates of the sync pause; lemmas about one side |
| `Session.dfy` | 20 verified, 0 errors | one session on one link with exact message order; the layer `SessionPause` for rule 9 before the start and the sync pause |
| `SessionInv.dfy` | 23 verified, 0 errors | the inductive invariant of `Session.dfy` |
| `SessionProof.dfy` | 79 verified, 0 errors | generic lemmas and the simple steps |
| `SessionSteps.dfy` | 30 verified, 0 errors | copies, RESIGN, a local move, a move learned elsewhere |
| `SessionDeliver.dfy` | 42 verified, 0 errors | delivery of SYNC, ACK, MOVE, RESIGN |
| `SessionTheorems.dfy` | 29 verified, 0 errors | theorems on one session |
| `SessionRow3.dfy` | 41 verified, 0 errors | row 3 of the MOVE table in games with one link; main theorem for `FixedRules` |
| `SessionPauseProof.dfy` | 54 verified, 0 errors | the sync pause: the layer adds no run, its invariant, the results (a), (b) and (c), the run `PauseRun` |
| `Findings.dfy` | 25 verified, 0 errors | the runs F2, F5, F6, F7; the lemma of F3 |
| `Mesh.dfy` | 15 verified, 0 errors | the whole game on a network without guarantees; an optional faulty side |
| `MeshProof.dfy` | 27 verified, 0 errors | invariants of `Mesh.dfy` |
| `MeshTheorems.dfy` | 30 verified, 0 errors | P1 to P4, P6 |
| `FindingF1.dfy` | 6 verified, 0 errors | the run F1 |
| `Start.dfy` | 48 verified, 0 errors | the LINKED start rule, the exits, the run F4, the mutation run without LINKED |
| `Demo.dfy` | 2 verified, 0 errors | executable demo of the tables |
| `Vectors.dfy` | 32 verified, 0 errors | driver, not a proof: test vectors from the tables of `Node.dfy` for `web/src/online/game/dafny-oracle.test.ts` (ledger row A12) |
| `StartVectors.dfy` | 6 verified, 0 errors | driver, not a proof: test vectors from the tables of `Start.dfy` for `web/src/online/game/mesh-start.test.ts` (ledger row A12) |

Three names recur in the tables of this file. `SpecRules` are the rules of the spec as written on 2026-12-14. `FixedRules` are the same rules with the changes that the findings F2, F5, F6 and F7 propose. `PauseRules` are `FixedRules` with the sync pause of 2026-12-15. All three are defined in `Node.dfy`.

## Why there are three models

No single model answers every question at a cost the verifier can carry. Each of the three answers one kind of question:

| Model | File | Sides | Network | Answers |
|---|---|---|---|---|
| Mesh | `Mesh.dfy` | 2 or 3: two players; a host and a guest with an AI seat; three people | the set of all messages that honest sides ever sent; any message can be delivered at any time, any number of times, in any order, or never | what honest histories can ever contain (P1, P2, P3, P4, P6), with and without one faulty side |
| Session | `Session.dfy` | the two ends of one link, in one session | two first-in, first-out queues (the record layer delivers once and in order); each end may leave the session alone at any time; copies are explicit sends | whether an honest side ever refuses an honest message (no false `desync`); P7; the ply range of RESIGN and LEAVE; agreement after a SYNC settles; with the layer `SessionPause`, the sync pause |
| Start | `Start.dfy` | 3 | a set of signals (LINKED, CANCEL, END); per link end a flag "first HELLO passed", which the environment sets | the LINKED rule, the start deadline and the exits (P5) |

How the models relate to the real system:

- **The Mesh model over-approximates the tables.** Its honest side accepts every history change that the tables of `Node.dfy` can make, and more. The lemmas `Node.ReceiveSound` and `Node.ReleaseSound` prove this per message. Safety results about histories therefore hold for the real tables on the real network (ledger row A10).
- **The Session model has the exact tables of `Node.dfy`.** The third side and each side's other link are environment steps that allow more than the real mesh (ledger row A9). One session is one instance of the model. Any start state is allowed in which both histories are prefixes of the canonical move list and each side holds all moves of its own seats. The results therefore hold for the first session and for every rebuilt one.
- **The pause layer adds no run to the Session model.** Every step of `SessionPause` is a step of the Session model or leaves its state unchanged (lemma `PNextIsNext`), so every result about the Session model holds in the layer too ([The sync pause](#the-sync-pause)).
- **The canonical move list** `G` holds every move that its seat owner has made, in ply order. It is a ghost value: it exists in the proofs only.
- **Runs of any length.** Each result is an inductive invariant (`Init` establishes it and every step keeps it), or follows from one. There is no bound on moves, sessions, copies or crashes.

## What the environment may do

- **Drop, duplicate, delay and reorder messages between sessions:** the message set of the Mesh model. Within one session, messages arrive once and in order, or the session ends (ledger row A2).
- **End any session at any time,** on one end only or on both: step `SLeave` of the Session model, per end. Undelivered messages of that session are then never read.
- **Rebuild a session at any time** ("Rebuild connection", owner decision R13 of the spec): `SLeave`, then a new instance of the Session model. In the Mesh model a rebuild is a new SYNC in the message set.
- **Send a copy of any own message at any time** (R13): the Session steps `SResendMove`, `SResendSync` and `SResendAck`. In the Mesh model every sent message stays deliverable.
- **Crash and restart an honest side with its stored history:** Mesh step `Crash` keeps `hist`, `over` and `pending` and loses the rest; in the Session model a crash is `SLeave`; Start step `Crash` removes a game that had not started.
- **Start a side, and fire a timer, at any time while its rule allows it:** the steps `PStart`, `PExpire` and `PCapExpire` of the pause layer ([The sync pause](#the-sync-pause)).
- **One faulty or malicious side, the host included:** `byz == Some(z)` in the Mesh and Start models; any message can arrive from side `z`. In a game of two sides only one honest side is left. The lemmas of `Node.dfy` about one side (`ReceiveSound`, `ReleaseSound`, `CopyChangesNothing`) hold for any incoming message and cover that case.
- **Outside the environment's power:** forging a message of an honest side (ledger row A3), and changing a stored history (ledger row A4).

## What is modelled and what is not

Modelled:

- **Kinds of game:** two players; three players with an AI seat (the host owns its own seat and the AI seat; one link); three people (a mesh of three links).
- **Seat binding:** a MOVE is applied only for a seat that is bound to its link. The host's AI moves are local steps of the host with the level `ai`; both guests validate them like any move.
- **History:** an element is a move and its help level. The merge works with levels, names the seat of each added move, and accepts moves relayed in a SYNC.
- **Session phases per link end:** not opened, SYNC sent, merged, playing, left. The Session model folds HELLO into SYNC; the Start model keeps HELLO as a flag.
- **The MOVE table** of the spec's section "Moves and ACKs with two peers", row by row, with the duplicate rows, row 3, the held move and its release.
- **ACKs:** an ACK queue per link, the highest accepted n, copies of ACKs. The sync window: no local move and no AI move from the own SYNC to the peer's ACK. The ACK check with the tolerance of one ply of the third seat.
- **RESIGN and LEAVE** with their ply range. They share one rule, so the model has one message for both.
- **END with a history.** In the Mesh model the receiver merges it, and then its game is over. The byte `by` is not part of the model, because it does not influence histories.
- **Start:** the LINKED start rule and the start deadline; CANCEL and END before and after the start.
- **R13:** copies of MOVE, SYNC and ACK; a session rebuild at any time. **R14:** the confirmed ply per co-player from the three sources, the common ply as the minimum, and the restart from the common position.
- **Help level per move:** the level of a local move is the highest level in force since the previous local move. It is kept across a crash in `pendingHelp`. AI moves carry `ai` and do not touch `pendingHelp`.
- **Rule 9 before the start and the sync pause:** a side that has not started applies nothing, lets a MOVE wait and holds a first SYNC that carries moves it lacks; the sync window stands still while a SYNC is held, and at the peer end the start window replaces it ([The sync pause](#the-sync-pause)).

Not modelled; each item limits the result:

- Time, timers and rate limits; the flood bounds (10 copies or 10 HELP in 5,000 ms, 8 waiting messages); the `room.open` budget (ledger row A11). The durations of the sync pause: 15,000 ms, 300,000 ms, and the time that is left when the holder's window resumes (ledger row A16).
- HELP and the level in force on the co-player's screen; the checks of HELLO fields (`mismatch`); byte layouts and the codec; REJECT codes beyond "a violation was found".
- CHALLENGE, ACCEPT, DECLINE, START, RETRY and glare; the invitation before the first HELLO.
- Board outcomes and END `finished`; who wins.
- The take-back of owner decision R15 (2026-12-18) and its END kind `undone` (help spec, Part G). The take-back ends the game, and the side that takes back keeps its stored history; its END carries a prefix of that history, which a receiver merges like any END. In the model an honest END carries the whole history (`MaySend` in `Mesh.dfy`), so the END `undone` lies outside the model. Two prefixes of one history are always comparable, so P1, P3 and P4 carry over: a merge keeps or extends a history, and no stored history shrinks. These facts are assumptions about the code, not proofs; ledger row A18 states them, and its check is the tests that the builder will write and name.
- The session handshake and the cryptography (ledger rows A2, A3).
- Liveness: nothing about "eventually" is proved (ledger row A14).
- More than one faulty side.

## The sync pause

**The rule.** The sync window of a link stands still while a side holds a SYNC before its start. The code calls this an owner decision of 2026-12-15 and builds it in `web/src/online/game/mesh-game.ts`, commits `ae38e60` to `979aac6`; the spec states it in "Merge with two peers", item "The sync window can pause". Before the change, both ends closed a session 15,000 ms after it opened while one side held a SYNC until its start (rule 9 of "Invitation with two guests"). A review of 2026-12-15 measured a new session of the pair every 20,000 ms.

**How the model states it.** The module `SessionPause` in `Session.dfy` is a layer over the Session model. It gives each side two flags, "has started" and "holds the peer's SYNC", and four new steps. Every step of the Session model stays, except that a side that has not started makes no local move, learns no move on another link, and lets a MOVE wait (rule 9).

| Step | Meaning | Enabled when |
|---|---|---|
| `PHold` | the side holds the peer's first SYNC until its start | the side has not started, has sent its SYNC on this session but not yet merged the peer's, and the SYNC at the head of its queue carries moves that it lacks (`HoldsSync`) |
| `PStart` | the side starts | the side has not started. The LINKED rule of `Start.dfy` decides the real start, so here the start is an environment step |
| `PExpire` | the sync window (15,000 ms) expired, and this end leaves the session | the end waits for the peer's ACK and no pause applies (`WindowRuns`) |
| `PCapExpire` | the start window (300,000 ms) that replaces the sync window at the peer end expired, and this end leaves the session | the peer end pauses: its SYNC carried more moves than the peer's SYNC (`PeerWaits`, `CapRuns`) |

`HoldsSync`, `PeerWaits`, `WindowRuns` and `CapRuns` are compilable predicates in `Node.dfy`. The rule set `PauseRules` is `FixedRules` with the new field `syncPause` on. With `FixedRules` (`syncPause` off) the sync window runs also while a side holds, as before the change. No table of `Node.dfy` reads `syncPause`.

**Time.** The model has no clock. `PExpire` and `PCapExpire` may happen at any time while they are enabled. So the model knows neither 15,000 ms nor 300,000 ms, nor the time that is left when the holder's window resumes. Ledger row A16 records this, and the tests of `web/src/online/game/mesh-game.syncpause.test.ts` check the durations.

**What is proved,** in every reachable state, for runs of any length (`SessionPauseProof.dfy`):

- **The layer adds no run to the Session model.** Every step is a step of `Session.Next` or leaves the session state unchanged (`PNextIsNext`). So the invariant of `SessionRow3.dfy` holds in every reachable state, and no honest side finds a violation, with `PauseRules` and with `FixedRules`, in every kind of game (`NoFalseDesyncPause`).
- **(a) No sync window ends the session while a side holds.** While side b holds a's SYNC, b's window stands still. a's window stands still as soon as a has read b's SYNC, because a's SYNC carried more moves than b's SYNC (`PauseA_NoWindowCloseWhileHeld`). Before that, b's SYNC is still on its way to a: b sent it when the session opened, before it held anything. Only in that case does a's window still run. In real time it ends the session only if that SYNC needs 15,000 ms on an open session (ledger row A16).
- **(b) Where no side holds, a window still ends the session.** An end that waits for the peer's ACK and holds nothing has a timer that ends the session: the sync window, or at the peer end the start window. It is the sync window of the P5 spec unless this end's SYNC carried more moves than the peer's SYNC. At most one end holds. While one end holds, the other end, if it is still in the session, waits for an ACK and holds nothing. So while both ends are in the session and one of them waits for an ACK, one of the two ends has a timer that can end the session. Leaving the session stays possible at any time (`PauseB_WindowStillCloses`).
- **(c) P7 holds under the pause.** The ACK check of the sync window and the ACK queue keep their results of [Results per property](#results-per-property). From its SYNC to the peer's ACK a side makes no move, also while its window stands still (`PauseC_P7`).
- **The hold is reachable.** The run `PauseRun` reaches a state in which side b holds and side a waits for b's ACK. With `PauseRules`, neither sync window may end the session there, and a's start window may. With `FixedRules`, both sync windows may end it: the case of the review. Then b starts and merges a's SYNC, and both ends play with the same history. `PauseRunExists` meets the preconditions of the run for both rule sets and applies (a) to its held state.

**The holding end has no timer of its own.** While b holds, the session ends when a's sync window or a's start window closes it, when the transport ends it, or when b leaves it. b's start ends the hold, not the session, and b's window then runs on. If a leaves the session and b does not notice, b holds until the transport ends the session or b starts. The spec says the same in the Limits of "Merge with two peers": "The holding side has no cap of its own".

## Results per property

Each lemma below was verified alone on 2026-12-14 with `dafny verify --verification-time-limit 120 --filter-symbol <lemma> <file>`. Each run ended with `Dafny program verifier finished with 2 verified, 0 errors`, except `P2_Validity` and `LinkedRule`, which ended with 4 verified. The lemmas of the sync pause in `SessionPauseProof.dfy` were verified alone in the same way on 2026-12-15, and each run ended with 2 verified, 0 errors.

| Property | Result | Lemma (file) | Conditions and limits |
|---|---|---|---|
| P1 agreement, all sides honest | proved: the histories of any two sides are prefix-comparable in every reachable state | `P1_Agreement` (`MeshTheorems.dfy`) | every environment fault of [What the environment may do](#what-the-environment-may-do). The rules of the tables do not matter: it holds for `SpecRules` too, because the Mesh model over-approximates them |
| P1 after a SYNC settles | proved: two ends that both play, with nothing in flight or held on their link, hold the same history, up to one move of the third side that is on its way on another link. Without a mesh the histories are equal | `P1_Settled` (`SessionTheorems.dfy`) | Session model |
| P1 with one faulty side in a game of three people | FAILS: finding F1 | `F1_EquivocationSplitsHonestSides` (`FindingF1.dfy`) | verified run |
| P2 validity, all sides honest | proved: every move in a history was legal at its ply, has a well-formed level and equals the move that the owner of the seat on turn made. Moves of the AI seat were made by the host (side 0) and carry `ai` | `P2_Validity` (`MeshTheorems.dfy`) | ledger rows A1, A7 |
| P2 with one faulty side | proved in a local form: every honest history is legal move by move and well-formed; no message puts a move on a seat that the receiver owns; a MOVE adds only the next ply, for a seat bound to its link | `P2_ValidityWithFaultySide` (`MeshTheorems.dfy`); `ReceiveSound`, `ReleaseSound` (`Node.dfy`); `RecvSound` (`MeshProof.dfy`) | a faulty host can play any legal move for the AI seat; a faulty side can relay a forged move of another seat in a SYNC. The spec names both |
| P3 no double processing | proved: every honest history is the canonical move list cut at some length; the list grows by exactly one entry per move that its owner makes; a message delivered twice in a row has the effect of one delivery; a copy that arrives right after its original changes nothing and gets the same ACK | `P3_NoDoubleProcessing`, `P3_OneEntryPerMove` (`MeshTheorems.dfy`); `DeliverTwice` (`MeshProof.dfy`); `CopyChangesNothing` (`Node.dfy`) | `CopyChangesNothing` holds for `FixedRules`. For `SpecRules` it holds except for a copy of a held MOVE (finding F5) |
| P4 help level | proved: a level is part of the history element, so a side holds a move with its owner's level or not at all (P1 to P3). No step, merge, copy, rebuild or crash changes a stored move or level, also with a faulty side. A local move carries the highest level in force since the previous local move, also across a crash | `P4_ForwardOnly`, `P4_LevelOfLocalMove` (`MeshTheorems.dfy`); `CrashKeepsHistoryAndPendingHelp` (`MeshProof.dfy`); `MergeSound` (`Node.dfy`) | the level is self-reported: the model checks its form and its persistence, not its truth |
| P5 no deadlock, no stuck start | proved: a side that has not started can always cancel; a side that has started can always leave; a side in a session can always leave the session, resign or leave the game; a side outside a session can always open the next one. None of these steps waits for a peer. Also proved: a started side knows that both links of every honest side passed a first HELLO (LINKED rule) | `P5_Exit`, `LinkedRule`, `FixedDeadline`, `P5_CancelEndsEveryGame` (`Start.dfy`); `P5_LinkActions` (`SessionTheorems.dfy`) | safety form only ("an exit is enabled"), no liveness. The spec's deadline condition breaks "no side has started": finding F4 |
| P6 common position, all sides honest | proved: on every side, the common position (per co-player the largest of the three sources, then the smallest over the co-players) is a prefix of every side's history, is a legal position, and is at least the start position. With its levels set to "not recorded" it is a valid start position, so a game continued from it starts in the model's initial state | `P6_CommonPosition`, `P6_RestartIsAValidStart` (`MeshTheorems.dfy`) | two honest sides can compute different common plies, as the spec says; each one is a prefix of every history |
| P6 with one faulty side in a game of three people | the spec's rule FAILS (finding F1). Proved for the content-based rule, source 3 only (what a compared SYNC or END history showed): it is a prefix of every honest side's history | `F1_EquivocationSplitsHonestSides` (`FindingF1.dfy`); `P6_ContentCommonWithFaultySide` (`MeshTheorems.dfy`) | none |
| P7 sync window | proved: the peer's ACK differs from this side's length right after the merge by at most one ply, and that ply belongs to the third seat; without a mesh the two are equal. The spec's check accepts the ACK if the peer had not left the session when this side merged. An accepted ACK n never exceeds the peer's real length | `AckWindow` (`SessionDeliver.dfy`); `P7_SyncWindow` (`SessionTheorems.dfy`) | the other case, a peer that left the session after its merge and then moved, is finding F7. The baseline is the length right after the merge, before a held MOVE of the other link is applied; the reading "after it is applied" is not modelled |
| P7 ACK queue | proved: an ACK that arrives while a side plays is the ACK of the oldest waiting MOVE or a copy of an accepted ACK; it is never refused; an accepted n never exceeds the peer's length | `P7_AckQueue` (`SessionTheorems.dfy`); invariant `Queue` (`SessionInv.dfy`) | holds also with copies of MOVEs, SYNCs and ACKs, and with moves that the peer learned by relay |
| RESIGN and LEAVE ply range | proved: the ply of an honest RESIGN or LEAVE lies within L − 1 to L (two players), L − 2 to L (AI seat), or L − 2 to L + 2 (three people) of the receiver's length L | `ResignFacts` (`SessionDeliver.dfy`); `ResignTolerance` (`SessionTheorems.dfy`) | the spec of 2026-12-14 kept L − 1 to L for a game with an AI seat: finding F6 |
| No false `desync` | proved for `FixedRules` of every kind of game: no run of the Session model, of any length, reaches a violation | `NoFalseDesyncFixedRules` (`SessionRow3.dfy`) | under `SpecRules`, the runs F2, F5, F6 and F7 reach a violation |
| No false `desync` with the hold and the sync pause | proved for `PauseRules` and `FixedRules` of every kind of game: no run of the pause layer, of any length, reaches a violation | `NoFalseDesyncPause` (`SessionPauseProof.dfy`) | rule 9 and the pause add no run to the Session model (`PNextIsNext`) |
| Sync pause (a) | proved: while a side holds the peer's SYNC, no sync window may end the session, except at the peer end while the holder's SYNC is still on its way to it | `PauseA_NoWindowCloseWhileHeld` (`SessionPauseProof.dfy`) | with `syncPause` on; the model has no clock (ledger row A16) |
| Sync pause (b) | proved: an end that waits for an ACK and holds nothing has a timer that ends the session; at most one end holds; while both ends are in the session and one waits for an ACK, one of them has such a timer | `PauseB_WindowStillCloses`, `TimerAt` (`SessionPauseProof.dfy`) | safety form only ("a timer is enabled"), no liveness (ledger row A14) |
| Sync pause (c) | proved: the P7 results hold in every reachable state of the pause layer; from its SYNC to the peer's ACK a side makes no move, also while its window stands still | `PauseC_P7` (`SessionPauseProof.dfy`) | every rule set that meets `RulesOk`, `PauseRules` included |

## Findings against the spec

Each of F1 to F7 is a complete run of a model, built step by step in a lemma; the verifier checks every step, so each run is a counterexample, not a test. The lemmas `RunsExist` (`Findings.dfy`) and `RunExists` (`FindingF1.dfy`) show that the preconditions of the runs can be met. The section names below are those of the spec of 2026-12-14. On 2026-12-15 each suggested fix was folded into the spec as a proposal; the spec's section "Formal model" lists where.

### F1: a faulty side in a game of three people splits the two honest sides, and the "common position" is not common

- **Spec sections:** "Confirmed ply and common position" (sources 1 and 2, and the sentence "Both co-players hold that prefix, so they agree on it with each other too"); "Moves and ACKs with two peers" (an ACK carries a length only); "Merge with two peers", Limits (which names forged relays only).
- **Run** (seats 0, 1, 2; side 2 is faulty), lemma `F1_EquivocationSplitsHonestSides`:
  1. Sides 0 and 1 play plies 0 and 1.
  2. Side 2 sends a MOVE of ply 2 with move m to side 0, and one with another legal move m' to side 1. Each arrives from the seat's owner on the seat's link, so every row of the MOVE table passes on both sides.
  3. Side 0 plays ply 3, which is legal in both positions. Side 1 applies it and answers with an ACK with n = 4.
  4. Side 0's common ply is 4, but its first 4 moves are not a prefix of side 1's history. The two honest histories are not prefix-comparable, and no side has found a violation.
- **Effect:** the two honest players see different boards until their two apps next compare histories, in a new session between them or in an END. The over screen can then offer "Continue from the common position" at a ply that the other honest side never held. The challenge of the restart carries the position, so the new game itself starts consistently.
- **Suggested fix:** either state this as a residual risk next to the forged relay, or make the ACK carry a short hash of the history that it confirms. For R14, after a `desync`, take the confirmed ply of a co-player from compared histories only (source 3); the model proves that rule sound with a faulty side (`P6_ContentCommonWithFaultySide`).

### F2: row 3 of the MOVE table ends an honest game of three people

- **Spec section:** "Moves and ACKs with two peers": the table row "the ACK queue of this link is not empty → REJECT `protocol`", and the sentence "On one session, the peer sends its ACK before its own next MOVE".
- **Run** (side a moves at ply 0, the third side at ply 1, side b at ply 2), lemma `F2_AckQueueRowEndsHonestGame`:
  1. a plays ply 0 and sends MOVE(0) to b. The MOVE is still on its way, for example during an ICE restart of that link.
  2. The third side has a's move and plays ply 1. A session between b and the third side starts; its SYNC relays plies 0 and 1 to b.
  3. b is on turn, plays ply 2 and sends MOVE(2) to a.
  4. a has ply 1 from the third side. MOVE(2) arrives while a's ACK queue for b still holds ply 0: row 3 answers REJECT `protocol`, and the game ends with `desync`.
- **Suggested fix:** remove row 3 in a game of three people. With one link the row is safe: proved in `SessionRow3.dfy`.

### F3: a copy of SYNC must carry the bytes of the first SYNC

- **Spec section:** "Retries without double processing", row SYNC ("An added move is a protocol violation, because the peer sent every newer move as MOVE before the copy").
- **Fact,** lemma `F3_ResendOfSyncWithNewerHistory`: a side may send its SYNC again with its history of that moment. If that history holds a move of the third side that the receiver has not received, the honest receiver answers REJECT `protocol`. A side never forwards a third side's move, so "sent every newer move as MOVE" does not hold in a mesh.
- The model's honest sender repeats the first SYNC of the session (`ResendSyncA`), which is proved safe.
- **Suggested fix:** say in the copy table that a copy of SYNC is the SYNC of that session as first sent.

### F4: the start deadline can fire after another side has started

- **Spec sections:** "Invitation with two guests", rule 9, fourth item ("has not sent LINKED on both links … No side has started then"); P5 spec, "Rules of the invitation", rule 8; criterion 39 ("no side keeps a stored record"); the failure mode "The guest link never opens".
- **Run** (side 0 is the host, sides 1 and 2 are guests), lemma `F4_OneSideStartsAlone`:
  1. Every first HELLO passes on all six link ends.
  2. Side 2's session with side 0 has ended, so side 2 sends LINKED to side 1 only ("once on each open session"). Sides 0 and 1 send LINKED on both links.
  3. Side 1 has both LINKEDs and starts.
  4. After 300,000 ms, side 2 "has not sent LINKED on both links": it sends CANCEL to both, with `not-started`.
  5. Side 0 ends by P5 rule 8. Side 1 has started and ignores the CANCEL.
- **End state:** side 1 holds a started, stored game and waits; sides 0 and 2 have no game. The same end state follows when a side that has sent a LINKED cancels by hand, or crashes before its start.
- **Suggested fix,** both parts proved in `Start.dfy` (`FixedDeadline`, `P5_CancelEndsEveryGame`): the deadline fires only for a side that has sent LINKED on no link, and a CANCEL of a co-player ends a started game like a LEAVE.

### F5: a copy of a held MOVE ends the game

- **Spec sections:** "Moves and ACKs with two peers", table rows 4 ("no move is held yet") and 5; "Retries without double processing", row MOVE; criterion 25 ("a second held move gives REJECT `wrong ply`").
- **Run** (the third side moves at ply 0, a at ply 1, b at ply 2), lemma `F5_CopyOfHeldMoveEndsHonestGame`; the form for one side is `F5_CopyOfHeldMoveIsRefused` (`Node.dfy`):
  1. The third side plays ply 0; a has it, b does not yet.
  2. a plays ply 1 and sends MOVE(1); b holds it, because it is one ply early.
  3. No ACK arrives, so a sends MOVE(1) again, as R13 allows.
  4. At b, the copy matches no row before "ply ≠ L": REJECT `wrong ply`, and the game ends with `desync`.
- **Suggested fix:** add a row before row 5: a MOVE equal to the held MOVE changes nothing. Criterion 25 then needs a different second MOVE.

### F6: with an AI seat, the host refuses the guest's RESIGN or LEAVE while two moves are in flight

- **Spec sections:** "Ending a three-player game", item "RESIGN and LEAVE in a game of three people" (the wider range is stated for a game of three people only, and "Terms" separates that from a game with an AI seat); "Part C: the AI seat".
- **Run** (the host moves at ply 0, the AI at ply 1, the guest at ply 2), lemma `F6_ResignAgainstAiSeatEndsInDesync`:
  1. The host plays ply 0 and sends it; the AI plays ply 1, and the host sends it.
  2. Before either MOVE arrives, the guest resigns: RESIGN with ply 0.
  3. The host has length 2, so 0 is neither L nor L − 1. The host answers REJECT `protocol`, and both sides end with `desync`, not `resigned`.
- **Suggested fix:** accept L − 2 to L in every game of three players, or use the range of three people there too. The model proves L − 2 to L sufficient for a game with an AI seat.

### F7: the ACK check of the sync window refuses a stale but honest ACK

- **Spec sections:** "Merge with two peers", item "The sync window" ("Any other n is a protocol violation"); P5 spec, "Session protocol", steps 4 and 5; "Sessions and reconnect", item "Moves while waiting".
- **Run** (b moves at ply 0, a at ply 1, the third side at ply 2), lemma `F7_StaleAckOfSyncEndsHonestGame`:
  1. Both sides open a session. b merges a's SYNC and sends an ACK with n = 0.
  2. b's end of the session ends: 15,000 ms without a's ACK, or "Rebuild connection" on b. b is on turn and plays ply 0 while it waits.
  3. a learns ply 0 from a SYNC of the third side.
  4. a handles b's SYNC of the old session; a's length after the merge is 1.
  5. a handles b's ACK: n = 0 is one lower, but ply 0 is b's, not the third seat's. a answers REJECT `protocol`, and the game ends with `desync`.
- **When it cannot happen** (proved, `AckWindow`): without a mesh, and when the peer was still in the session at this side's merge.
- **Suggested fix:** a wrong ACK in the sync window ends the session (cause `lost`), not the game; the SYNC of the next session compares content. `FixedRules` models this (`staleAckCloses`).

### F8: the flood bounds count arrivals (review observation, not modelled, not verified)

- **Spec sections:** "When HELP and the levels travel" (more than 10 HELP in 5,000 ms end the game; "An honest side sends at most 6 in that time"); "Rate limits for retries" (more than 10 received copies in 5,000 ms end the game; "An honest side sends at most 3 in that time"); P5 spec, "Session protocol" (more than 8 waiting messages end the game); P4 spec, "Interruptions and ICE restarts", item "Sending during a restart" (the browser holds messages until the new path carries them).
- **Observation:** the three bounds count arrivals. During an ICE restart of up to 30,000 ms, an honest sender's messages are held and then arrive together. 12 HELP sent at one per 1,000 ms, or 11 copies sent at one per 2,000 ms, arrive within milliseconds and exceed the receiver's bound. The model has no time, so the proofs do not check this.
- **Suggested fix,** passed to the owner as an open question: bound the sender only, or do not count messages that arrive in the first seconds after an interruption ends.

### F9: smaller observations

- After RESIGN, LEAVE or `desync`, the stored histories of honest sides can differ in their last plies, up to 2 in a game of three, because a side whose game is over ignores later ENDs (P5 spec, "Races"). They stay prefix-comparable.
- The phrase "this side's length right after the merge" (sync window) does not say whether a held MOVE that the merge releases counts. The proof uses "before". By the argument of `AckWindow`, the tolerance of one ply of the third seat also covers "after"; that reading is not verified.

### F10: while the peer end pauses, its player cannot move (observation of 2026-12-15)

- **Spec sections:** "Merge with two peers", items "The sync window" ("this side makes no local move and no AI move") and "The sync window can pause"; "Phases and the view for three", item 2 (`syncing`).
- **Observation:** at the peer end, the pause keeps the link between its SYNC and the peer's ACK for up to 300,000 ms instead of 15,000 ms, and in that time the side makes no local move. The model proves the second part (`PauseC_P7`); the test "a link whose session is open and whose peer has not acknowledged the SYNC is `syncing`; then no local move is allowed, also when the other link waits" in `web/src/online/game/mesh-game.findings.test.ts` checks it in the code. Example with the seats B 0, A 1, C 2: B has played ply 0, A has it, and C has not started. A's SYNC to C carries ply 0, so C holds it, and A, on turn at ply 1, cannot move until C starts or the start window ends the session. Before the change, A could move after 15,000 ms, when the sync window had closed the session.
- **Effect:** small. C must move at ply 2 and cannot do so before its start, so the game waits for C in both cases; A's turn only moves to after C's start. The model has no clock, so it does not show how long A waits.
- **Suggested fix:** none needed. The spec could name the effect in the Limits of "Merge with two peers".

## Mutations: each property seen red once

A proof that cannot fail shows nothing. So each property was broken once on purpose: each mutation is one textual change in a copy of the model, and the unchanged proofs were then verified with `dafny verify --verification-time-limit 60 *.dfy` in the copy. Every run ended with exit code 4. M1 to M9 ran on 2026-12-14 and M10 to M10c on 2026-12-15, each on the final files of its day. The column "Verifier line" is the summary line of the verifier (`Dafny program verifier finished with …`).

| Id | Property hit | Change | Errors (file, line, lemma) | Verifier line |
|---|---|---|---|---|
| M1 | P1, P3, P4 | `Mesh.dfy`, step `Crash`: the history is not stored (`hist := c.start`) | `MeshProof.dfy(93,2)` `CrashKeepsHistoryAndPendingHelp`; `MeshProof.dfy(108,6)` `NextB`; `MeshTheorems.dfy(174,21)` `NextStart` | 448 verified, 5 errors, 1 time out |
| M2 | P2 | `Mesh.dfy`, `Recv`: a MOVE is applied without `EntryOk` (no legality check) | `MeshProof.dfy(51,81)` `RecvSound` (precondition of `ValidAppend`) | 451 verified, 4 errors |
| M2b | P2 | `Mesh.dfy`, `Recv`: no seat binding (`OwnerOf(c.cfg, p) == from` removed) | `MeshProof.dfy(51,68)` `RecvSound` | 451 verified, 2 errors |
| M3 | P3, R13 | `Node.dfy`, `OnMove`: duplicate rows off | `Node.dfy(342,6)` `CopyChangesNothing`; `SessionDeliver.dfy(347,2)` `MoveFacts` | 450 verified, 2 errors |
| M4 | P4 forward-only | `Node.dfy`, `Merge`: on a difference take the peer's history | `Node.dfy(278,4)` `MergeSound`; `MeshTheorems.dfy(182,4)` `MergeKeepsPrefix`; time out in `NextH` | 449 verified, 5 errors, 1 time out |
| M4b | P4 level of a move | `Mesh.dfy`, step `Crash`: `pendingHelp` not stored (`pending := l`) | `MeshProof.dfy(93,2)` `CrashKeepsHistoryAndPendingHelp`. Run with `--filter-symbol CrashKeepsHistoryAndPendingHelp MeshProof.dfy`. An earlier full run of this mutation, before that lemma existed, ended with 2 time outs (`NextB`, `NextH`), which shows nothing | 1 verified, 1 error |
| M5 | P5, LINKED rule | `Start.dfy`, step `StartGame`: start without the two LINKEDs | `Start.dfy(180,34)` `NextInv` (precondition of `OneNode`). The lemma `NoLinkedRule_HostStartsAlone` is the verified run of this mutation: the host has started while the link between the guests never opened | 451 verified, 2 errors |
| M5b | P5 exit | `Start.dfy`, step `UserCancel`: cancel only under the deadline condition | `Start.dfy(244,17)` `P5_Exit` | 451 verified, 3 errors |
| M6 | P6 | `Mesh.dfy`, `OverPeers`: the largest instead of the smallest value over the co-players | `MeshTheorems.dfy(136,6)` `P6_CommonPosition`; `MeshTheorems.dfy(238,6)` `P6_ContentCommonWithFaultySide` | 450 verified, 2 errors |
| M7 | P7 | `Node.dfy`, `AckTolOk`: no tolerance for an n one higher | `SessionTheorems.dfy(211,2)` `P7_SyncWindow` | 451 verified, 1 error |
| M7b | P7, sync window | `Node.dfy`, `MayMove`: local moves allowed between the own SYNC and the peer's ACK | `SessionSteps.dfy(201,2)` `LocalB`; `SessionSteps.dfy(313,2)` `LocalQ` | 450 verified, 2 errors |
| M8 | F2 fix | `Node.dfy`, `FixedRules(Mesh)`: row 3 on | `SessionRow3.dfy(324,2)` `FixedRulesOk`; `SessionTheorems.dfy(35,2)` `FixedRulesAreProved`; `Findings.dfy(142,37)` `F2_AckQueueRowEndsHonestGame` | 449 verified, 4 errors |
| M9 | F6 fix | `Node.dfy`, `FixedRules(AiSeat)`: RESIGN range from L − 1 | `SessionRow3.dfy(324,2)` `FixedRulesOk`; `SessionTheorems.dfy(35,2)` `FixedRulesAreProved`; `Findings.dfy(227,39)` `F6_ResignAgainstAiSeatEndsInDesync` | 449 verified, 4 errors |
| M10 | sync pause (a), peer end | `Node.dfy`, `WindowRuns`: without `!PeerWaits(r, e)`, so the peer end's sync window runs on | `SessionPauseProof.dfy(277,2)` `PauseA_NoWindowCloseWhileHeld` (the clause for a merged peer end); `SessionPauseProof.dfy(416,2)` `PauseRun` (the clause for a's sync window under `PauseRules`) | 559 verified, 2 errors |
| M10b | sync pause (a), holding end | `Node.dfy`, `WindowRuns`: without `!(r.syncPause && holding)`, so the holder's sync window runs on | `SessionPauseProof.dfy(277,2)` `PauseA_NoWindowCloseWhileHeld` (the clause for the holding end); `SessionPauseProof.dfy(416,2)` `PauseRun` (the clause for b's sync window) | 559 verified, 2 errors |
| M10c | sync pause (b), the cap | `Node.dfy`, `CapRuns`: `false`, so the peer end has no timer while it pauses | `SessionPauseProof.dfy(296,2)` `TimerAt` (an end that waits for an ACK and holds nothing has a timer). `PauseRun` timed out, also in a rerun with a limit of 600 s, which shows nothing | 559 verified, 1 error, 1 time out |

- Line numbers of M1 to M9 refer to the files as of 2026-12-14, those of M10 to M10c to the files of 2026-12-15.
- The runs F2, F5, F6 and F7 are mutation evidence in the other direction too: the same run ends in a violation under `SpecRules` and without one under `FixedRules`.
- A vacuity check also ran: the verifier rejected `ensures false` added to `AckWindow`, `AckPlayingInv`, `NextB` and `NextH`, and `assert false` added at the end of a step lemma. So these proofs do not hold merely because their preconditions can never be met.
- A vacuity check of the sync pause ran on 2026-12-15: the verifier rejected `ensures false` added to `PauseA_NoWindowCloseWhileHeld` and to `PStepOwn`, and `assert false` added at the end of `PauseRun` (each run: 560 verified, 1 error). `PauseRunExists` also meets the preconditions of (a) in a reachable state.

## Model and code

The facts below come from `web/src/online/game/match.ts` and `web/src/online/game/runner.ts` at commit `3efa728`. That code implements the P5 spec, for two players. Since then, `match.ts` has grown the tables of a game of three people (commit `022c451` of 2026-12-15), and the oracle tests `dafny-oracle.test.ts` and `dafny-oracle.mesh.test.ts` compare its decisions with vectors of the model ([ledger row A12](LEDGER.md#a12-the-tables-are-the-spec-not-the-code)). The bullets below describe the code at `3efa728` and were not read again.

- **`moveVerdict`** (`match.ts`): a local move that waits for its ACK gives `protocol`; then `ply !== length` gives `wrong-ply`; then the turn check follows. There are no duplicate rows, so a copy of a MOVE ends the game; the test "a duplicate MOVE (the same ply twice): the second is a wrong ply" in `web/src/online/game/runner.game.test.ts` shows it. The model's rules for two players follow the new spec, in which copies are compared, so the model differs from the code here.
- **`#onAck`** (`runner.ts`): n must equal the history length. There is no ACK queue and no copy of an ACK.
- **`acceptedPly`** (`match.ts`): L or L − 1, as in the model's rule for two players.
- **RESIGN and LEAVE** carry `g.knownLen` (`runner.ts`, `resign()` and `#localError`): the length known on the session, not `history.length` as the layout says. The two are equal whenever a session plays; the model uses the history length.
- **`#merge`** compares moves only, without levels, and treats an added move of the local seat and an illegal extension as `conflict`. The model's merge adds the level and the seat owner.
- **Store before send:** `playLocal` awaits `#persist` before `#send`; `#onMove` and `#onSync` persist before the ACK. This is ledger row A4.
- **Scope of the code:** one contact, one session and two seats per game; no LINKED, no held move, no HELP.

The sync pause was read in `web/src/online/game/mesh-game.ts` on 2026-12-15, after commit `979aac6`. That code implements the game of three people.

- **`#onSync`** holds a first SYNC whose history is ahead of the local one while the game is `starting`, and calls `#holdSync`. `#holdSync` keeps the time that is left (`syncLeft`) and stops the timer of the window. In the model: `HoldsSync`, step `PHold`, and `WindowRuns` with the flag of the hold.
- **`#onSync`** calls `#waitForPeerStart` after a merge when `sentLen > peer.moves.length`, the moves of the own SYNC against those of the peer's SYNC. `#waitForPeerStart` replaces the timer by one of `START_WINDOW_MS`. In the model: `PeerWaits` and `CapRuns`, step `PCapExpire`.
- **`#releaseWaiting`** handles the held messages after the start and then calls `#resumeSync`, which starts the timer again with the time that was left. In the model: step `PStart`; after it, `WindowRuns` holds again while the end waits for the ACK. The time that is left is not modelled (ledger row A16).
- **`#syncExpired`** closes the session only while its link end does not play. In the model, `PExpire` and `PCapExpire` are enabled only between the own SYNC and the peer's ACK.
- **The end of a session** resets `syncLeft`, `syncPeerWait` and the held messages (`#detachSession`). In the model, every step that ends a session clears the flag of the hold.
- **Differences:** the code keeps `syncPeerWait` set after the link plays, but it stops the timer at the peer's ACK (`#onAck`, case `settled`), and the view shows the pause only while the link is `syncing`; the model derives the pause from the phase. The code handles a HELP or a REJECT that arrives behind a held SYNC at once; the model has neither message (ledger row A17).

## What is not proved

- Liveness of any kind: "every game ends", "a rebuilt session reaches `playing`", "a start completes".
- Anything that depends on time or rates (F8). For the sync pause: that the start window is longer than the sync window, that the holder's window resumes with the time that was left, and that a SYNC reaches the peer within 15,000 ms of the open session (ledger row A16).
- The link between the three models and the code, apart from the decision tables. Ledger rows A9 and A10 argue it. Since 2026-12-16 the oracle tests of ledger row A12 check the decision tables of `match.ts` against vectors of `Node.dfy` within enumerated bounds, and a freshness test fails when the model changes after the vectors were written; no machine checks the wiring of `runner.ts` and `mesh-game.ts`.
- With one faulty side in a game of three people: agreement of the two honest sides, which fails (F1). No weaker agreement property was proved for that case beyond P2 in its local form, P4 and the content-based P6.
- The second reading of "length right after the merge" (F9).
- Behaviour with two different legality functions, that is, two app builds with different rules (ledger row A1).

## Can the Dafny code be used in the product

- The tables of `Node.dfy` and `Rules.dfy` are compilable functions; the proofs and the three system models are ghost code.
- Measured on 2026-12-14: `dafny run Demo.dfy` runs the tables through the C# target ([How to rerun the proofs](#how-to-rerun-the-proofs)). `dafny translate js --include-runtime Demo.dfy` produces one JavaScript file of 85,390 bytes, with the Dafny runtime. That file was not run: the JavaScript target needs the npm package `bignumber.js`, which was not installed for this work.
- The tables are about 150 lines of pure functions; `web/src/online/game/match.ts` holds the same kind of code in TypeScript. Dafny integers are unbounded and compile to `BigNumber` objects; histories compile to Dafny sequences.
- **Assessment** by the step that built the model, for the owner to decide: shipping generated JavaScript in the web bundle costs a runtime and a type bridge for little code. The cheaper use is a test oracle. Translate `Node.dfy` once, and let a property test compare the decisions of `match.ts` and the runner with it on random messages (ledger row A12). The product code then stays in TypeScript and is tied to the verified tables. Since 2026-12-15 this oracle exists in another form: the Dafny program `Vectors.dfy` runs through the C# target and writes enumerated vectors, which the oracle tests of `match.ts` read; no JavaScript translation is used ([ledger row A12](LEDGER.md#a12-the-tables-are-the-spec-not-the-code)).
