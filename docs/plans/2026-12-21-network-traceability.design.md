# Design note: traceability of the network protocol

**TL;DR:** After a desync, the network version keeps only the end reason, the time of the end and the move history; the cause and the detail of a desync are shown on screen but are not stored. One detail code, `protocol`, stands for about a dozen different failed checks. The app keeps no event log, so a failure report from a user holds a screenshot at best. The move number (ply) orders moves on all peers, but it is no logical clock for the other events. Wire-level clocks are not needed: within one session, the record layer delivers game messages once and in order, so a per-session message number that each end counts for itself pairs every send with its receive. From those pairs an offline tool can rebuild the happens-before order of two or three exports and estimate the clock offset between the devices. This note recommends a local, opt-in, redacted event log with a ring buffer per game: monotonic time, a wall-clock anchor, the existing logical counters and a precise failure site. The user exports it as a file or as copied text. The protocol, its layouts and the Dafny model stay unchanged. A trace checker that replays logged decisions through the model's decision tables would check the wiring of `runner.ts` and `mesh-game.ts`, which ledger row A12 leaves unchecked. The minimal first step stores the desync cause and detail with the game and adds the log behind one export button on the screen of a finished game.

## Status

- **Date and code read:** 2026-12-21, branch feat/online-mode at commit `85f228f`. Every line number below refers to that commit.
- **State:** design only. Nothing of this note is built. It decides nothing; the owner decides the [open questions](#open-questions-for-the-owner).
- **Request:** the owner asked on 2026-12-21 whether the protocol needs an extension for better traceability, "for example logical and wall-clock timestamps, exportable logs".
- **Abbreviations:** ADR is an architecture decision record; ICE (Interactive Connectivity Establishment) finds a network path for a session; AES-GCM is the cipher of the record layer.
- **Writer:** Opus, as the skill `technical-writing` requires for a design document.

## Terms

- **Network version:** the peer-to-peer build of the app (German "Netzwerk-Version"). **Online mode** is the opt-in mode inside it. The **server engines build** is the Hilla/Spring build; this note does not concern it.
- **Peer, side, link:** each player's device is a side. A link joins two sides; a game of three people has three links, a mesh. A **session** is one encrypted connection on one link; a link has a new session after each reconnect.
- **Ply:** the length of a move history; ply k names the k-th move of a game.
- **Game message, app signal:** game messages (HELLO, SYNC, MOVE, ACK, RESIGN, LEAVE, REJECT, HELP, LINKED) travel on a session. App signals (CHALLENGE, ACCEPT, DECLINE, CANCEL, START, RETRY, END) travel through the signalling service. Both are defined in [the help spec](2026-12-14-online-help-and-three-players.spec.md), "Messages". Words in capitals are these names, not abbreviations.
- **Logical clock:** a counter that orders events by cause, not by time. A Lamport clock is one number per event; a vector clock is one number per side and shows whether two events are concurrent.
- **Monotonic time:** a clock that never goes back, such as `performance.now()`; its zero is the page load, so two devices' values are not comparable. **Wall-clock time:** Unix milliseconds of `Date.now()`, comparable across devices up to their clock error.
- **Trace, export:** the event log of one side for one game, and the file that the user saves from it.

## What a desync leaves behind

This chapter states what exists at commit `85f228f`.

### On the screen and in the store

| What | Where | Survives a reload |
|---|---|---|
| End reason `desync`, the seat `by`, the common ply, the take-back ply | the view, `phase: 'over'` (`web/src/online/game/mesh-game.ts:1775`) | the reason and `by` do; the common ply is computed from link state in memory (`runner.ts:2203`), and whether it survives a reload was not checked for this note |
| Detail: one of `conflict`, `illegal-move`, `wrong-ply`, `not-your-turn`, `mismatch`, `protocol`, `rules`, `peer-reported` (`web/src/online/game/types.ts:133`) | the view | no |
| Cause: the REJECT code, `rules`, or `null` (`types.ts:138`) | the view | no |
| Reason, end time (`at`, wall clock), `by`, `undoPly`, all moves with their help levels | the store record `OnlineGameRecord` (`web/src/online/contacts/records.ts:122`: `end: { reason; at; by?; undoPly? }`) | yes |

The detail and the cause are lost on a reload, because `end` in the store record has no field for them.

### Logical counters in memory

| Counter | Where | Scope | Orders what |
|---|---|---|---|
| History length L (the ply) | each side's controller | the game | moves: ply k names the same move on every honest side, by the agreement property P1 of the [formal model](../verification/online-mesh/README.md) |
| Ply or n in MOVE, ACK, RESIGN, LEAVE, REJECT, SYNC, END | the messages (`web/src/online/game/codec.ts:179`) | one message | ties a message to a move number |
| `ackQ`, `hiAck`, `mergedLen`, `sentLen`, `compared`, `held` | each link (`mesh-game.ts:117` to `133`) | one link and session | the state of one link end |
| Record sequence number | `web/src/online/crypto/record.ts:103`, implicit in the nonce | one session, one direction | every record of the session; not visible above the crypto module |
| App-signal `seq` and `sentAt` (Unix ms) | sealed signal body (`web/src/online/crypto/signalling.ts:5`; `web/src/online/transport/hub.ts:382`) | one contact and channel | the app signals of one channel; `sentAt` is already a wall-clock time on the wire, checked against a 300 s skew window |

**Do these counters form a logical clock?** No. The ply is a global clock for moves only. It does not advance on HELLO, SYNC, ACK, HELP, LINKED or REJECT, nor on a session opening, closing, or restarting its path, nor on a timer. Two events on two sides at the same ply have no order: a REJECT on link A–B and a session loss on link B–C, both at ply 17, could have happened in either order. A Lamport clock would advance on every receive; the ply does not. The record sequence number pairs sends with receives exactly, but only inside the crypto module and only within one session.

**What orders events across three peers?** Nothing that is recorded. Each side processes messages one at a time in arrival order (P5 spec, "Session protocol"), so a side's own events have a total order while the side runs. Between sides, only the ply and the content of SYNC and END tie events together. The races that the model's findings F1 to F7 describe, such as a MOVE that arrives one ply early over the other link, are exactly the concurrent events that no counter orders.

### Logging

- The spec forbids logs: "No file under `web/src/online/game/` calls `console`, and P5 sends no log, metric or error report" ([P5 spec](2026-12-10-online-game.spec.md), "Privacy and logging"). The transport spec says the same for P4 ([transport spec](2026-12-08-online-transport.spec.md), "Logging"), and its criterion 3 checks it with a static test.
- No event log exists in memory either.
- The fault-injection suite writes one JSON file per scenario under `test/fault-injection/results/`. It holds a timeline seen from the controller (wall-clock seconds since the test start), view snapshots, the counts of sent messages and copies from the harness wrapper (`test/fault-injection/harness/game.ts:37`) and a verdict. It holds no event from inside the game layer.

### One detail for many checks

The detail `protocol` stands for different failed checks. `web/src/online/game/runner.ts` has 12 calls of `#violation(g, 'protocol', 'protocol')`. They report, among others: the receive queue over its bound (`runner.ts:1963`), a message that does not parse (`1985`), a message not allowed in the session phase (`1986`), LINKED in a game of two (`1999`), a RESIGN or LEAVE at a wrong ply (`2003`), the HELP flood bound (`2019`), the copy flood bound (`2033`, `2071`, `2095`, `2128`) and an ACK that does not fit (`2093`). `mesh-game.ts` has 13 such calls. The peer learns only REJECT `protocol` and shows `peer-reported`. From the screen alone, nobody can tell a flood bound from a wrong ACK.

## What is missing to diagnose a user's report

1. **No cause after a reload.** The detail and the cause disappear with the page.
2. **No failure site.** `protocol` names a class, not the check that failed.
3. **No per-side event log.** Nobody can see which messages a side sent and received, in which session phase, with which counters, and which timer fired.
4. **No common timeline.** Even with logs, the devices' clocks differ, and nothing pairs a send on one device with its receive on another.
5. **No export.** A user has no way to hand over what the app knows, and the spec forbids the app to send it.
6. **No link from a real run to the model.** Ledger row A12 checks the decision tables of `match.ts` against the model, but "the wiring in `runner.ts` and `mesh-game.ts`, which decides when a table is asked and what happens with its verdict", stays unchecked ([LEDGER.md](../verification/online-mesh/LEDGER.md), A12). A run that fails in the field or in the fault-injection suite leaves no trace that could be compared with the model.

## Options

### Option A: a local event log, no change on the wire

Each side records its own events in a ring buffer: monotonic time, a wall-clock anchor, the logical counters that already exist, and a precise failure site. The user exports it on request. An offline tool merges two or three exports.

The key fact is that wire clocks are not needed for a merge. Within one session, the record layer delivers every game message once and in send order, and a replayed, dropped or reordered record ends the session (P5 spec, "Session protocol"; ledger row A2, "checked at the record layer"). So if each end numbers the game messages of a session per direction, starting at 0, the receiver's numbers are a prefix of the sender's. The pair (session, direction, number) then names one message on both devices. These pairs are the message edges of a happens-before graph; the log needs no field from the peer. App signals already carry a `seq` per channel on the wire (`hub.ts:382`), which gives the same pairing for them.

- **Privacy:** nothing leaves the device unless the user exports it. The export can be redacted by construction (see [Log schema](#log-schema)).
- **Size on the wire:** none.
- **Verified model:** unchanged; the protocol is the same. A new ledger row states that the log reflects what the runner did.
- **Compatibility:** none needed; two builds with and without the log play together.
- **Cost:** a logger in the game layer, a store for traces, an export sheet, an offline merge tool, privacy texts.

### Option B: logical clocks on the wire

A Lamport counter (4 bytes) or a vector clock (3 × 4 bytes) in every game message.

- **Size:** a MOVE has 7 bytes; its record adds 19 bytes (header 2, inner type 1, authentication tag of AES-GCM 16; `record.ts:4`), so 26 bytes in total. A Lamport counter makes it 30 bytes (+15 %), a vector clock 38 bytes (+46 %). Bandwidth is not the problem: a game sends a few hundred such messages.
- **Model and tests:** every message layout changes, and so do `Msg` in `Node.dfy` and `Mesh.dfy`, the codec, the vector generator and both oracle test files. If a receiver checks the counter, the check is a new way to end a game: a reload resets an unstored counter, so an honest side would look faulty. It would need new proofs that no honest run trips it, and the counter would have to join "store before send" (ledger row A4). If the receiver does not check it, the counter only serves diagnosis, which Option A already gives offline.
- **Retries (owner decision R13):** a copy must be "the same ply and content". A counter that changes per send makes every copy differ in its bytes, so the copy rules must name the counter as not part of the content. `match.ts` compares parsed fields, not bytes (`entryVerdict`, `syncCopyVerdict`), so the code would hold, but the spec and the vectors must say it.
- **Compatibility:** the protocol version is still `0x01` because it has not been released (help spec, "Messages"). A change before the release keeps `0x01`; after the release it needs `0x02` and the "unsupported" path of the CHALLENGE.
- **Gain over Option A:** an order for HELP and LINKED, which carry no ply, and for messages whose receiver's log was lost. The message numbers of Option A already order HELP and LINKED.

### Option C: wall-clock time on the wire

An 8-byte `sentAt` in every game message, like the one that app signals carry.

- **Privacy:** the peer is a contact and already receives `sentAt` in every app signal, so the extra disclosure to the peer is small. But the exact clock error of a device is a stable trait that can help to recognise the device (Kohno, Broido and Claffy, "Remote physical device fingerprinting", IEEE S&P 2005, measured it through timestamps of the Transmission Control Protocol). Wall-clock values per move also give the exact thinking time of each player to whoever reads an export.
- **Use:** a wall clock can be wrong by minutes; ordering by it is unsafe, and the merge of Option A estimates the offset better from message pairs (see [Merging exports](#merging-two-or-three-exports-offline)).
- **Model, size and compatibility:** as Option B, with 8 bytes instead of 4.

### Comparison

| | A: local log | B: logical clock on the wire | C: wall clock on the wire |
|---|---|---|---|
| Bytes per MOVE record | +0 | +4 or +12 | +8 |
| Change to layouts, model, vectors | none | all | all |
| New way to end a game | none | yes, if checked | yes, if checked |
| Data that reaches the peer | none new | a counter | the device clock per message |
| Order across sides | rebuilt offline from message pairs | on the wire | not safe (clock error) |
| Works with the other build unchanged | yes | no | no |
| Needs the user to export | yes | yes: a wire field alone diagnoses nothing without a log | yes |

Every option needs a log and an export, because nothing on the wire reaches a developer. Options B and C add cost and model work on top of Option A and give little that A cannot rebuild.

## Recommendation

Build Option A. Leave the wire, the protocol version and the Dafny model unchanged.

### First step

1. **Store the cause.** Add `detail` and `cause` to `end` in `OnlineGameRecord`, both optional, so that records of earlier builds stay valid.
2. **Name the failure site.** Give each call of `#violation` and each timer that ends a session a local site code, such as `queue-bound`, `parse`, `phase`, `linked-two`, `end-ply`, `help-flood`, `copy-flood`, `ack`, `merge`, `move-table`, `sync-window`. The code goes into the trace and the store, never onto the wire; REJECT keeps its six codes.
3. **Log in memory.** Keep a ring buffer per loaded game. Feed it at these points: every `#send` and every `#onMessage` of `runner.ts` and `mesh-game.ts`, each table verdict, each session state change, each timer that fires, each local action (move, take-back, resign, leave, reconnect, rebuild), each store write and its outcome, and each app signal sent or received.
4. **Keep it.** Write the buffer to IndexedDB at each session end, at the game's end and after every 64 new events.
5. **Export.** The screen of a finished game, and each row of the saved-games list, get one control "Diagnostic report". It opens a sheet with the text that would leave the device, a switch "Include moves" (off by default), and the actions "Copy" and "Save file".
6. **Use it in the fault-injection suite.** The harness page reads each player's trace at the end of a scenario and writes it into the result directory next to the controller's timeline.

Step 6 gives value for the current hunt for flow errors before any screen exists.

### Log schema

One export is one JSON document. The header:

```json
{
  "schema": "net-trace/1",
  "app": "<build version>",
  "protocol": 1,
  "game": "9f3c1a07",
  "players": 3,
  "localSeat": 1,
  "hostSeat": 0,
  "variant": { "jump": "adjacent", "rows": 4, "camps": "closed" },
  "startPly": 0,
  "wallAtMono0": "2026-12-21T14:03:12Z",
  "dropped": 0,
  "end": { "reason": "desync", "detail": "protocol", "site": "copy-flood", "cause": null },
  "moves": null,
  "events": []
}
```

Each event is an array, to keep the trace small:

```json
[412, 183044, "in", 2, "4be0d1c2", 37, "move", 18, null, 18, {"ackQ": [], "held": null, "phase": "playing"}]
```

| Position | Field | Meaning |
|---|---|---|
| 0 | `i` | event number on this side, from 0 |
| 1 | `t` | monotonic ms since the trace began (`wallAtMono0` is the wall clock at `t` = 0, to the second) |
| 2 | `kind` | `out`, `in`, `verdict`, `session`, `timer`, `local`, `store`, `signal-out`, `signal-in`, `wall` |
| 3 | `link` | the peer's seat, or `null` |
| 4 | `sess` | session tag (see below), or `null` |
| 5 | `ord` | the per-session, per-direction number of a game message; the `seq` of an app signal |
| 6 | `type` | message or signal type, session state, timer name, local action, or site code |
| 7 | `ply` | the ply or n of the message, or `null` |
| 8 | `code` | a REJECT code, a copy mark, an end kind, or `null` |
| 9 | `L` | this side's history length after the event |
| 10 | `state` | the link's counters after the event: `phase`, `ackQ`, `hiAck`, `mergedLen`, `held` (ply only), `interrupted`; only the fields that changed |

- **Tags instead of IDs:** `game` is the first 8 hex digits of SHA-256(`"net-trace game"` ‖ game ID), `sess` the same over the session ID. Both ends compute the same tag, so exports match, but no export carries a game ID or session ID. The session ID travels only inside sealed signal bodies (`signalling.ts:5`), so the signalling service cannot compute the tag.
- **Wall clock:** the header carries it once, to the second. A `wall` event re-anchors it after the page was hidden or the device slept, because a monotonic clock can pause during sleep. On `signal-in`, `code` holds `localWall − peer sentAt` in ms, a skew sample, never the peer's absolute time.
- **Never in a trace:** contact IDs, contact names, labels, IP (Internet Protocol) addresses, ICE candidates, SDP (Session Description Protocol) text, keys, tokens, capabilities, pair secrets, session IDs, channel IDs, game IDs, any text from a peer.
- **Moves:** without the switch "Include moves", a trace holds ply numbers and help levels, not cells. With it, `moves` holds the history as the game address encodes it (owner decision R4), which a player can share as a link anyway.

### Bounds and storage

- **Events per game:** at most 4,096 in the ring buffer; the oldest go first and `dropped` counts them. A game of three people of 375 plies produces about 1,400 events per side without faults (about 3.7 events per side per ply, estimated from the send and receive points of step 3), so the bound holds a whole game with retries.
- **Size:** about 40 bytes per event in the array form, so at most about 160 kilobytes (KB) per trace before compression (estimate, not measured).
- **Traces kept:** the traces of the 20 newest games, in a new object store `traces` keyed by game ID, in the database of `web/src/online/contacts/`. A trace is deleted with its game record, with its contact when the player deletes the games too, on withdrawal of consent and on reset of the online identity. The storage-pressure sweep (P5 spec, "Bounds and timeouts") deletes traces before game records.
- **No network:** the export uses the clipboard and a file download only; no code sends a trace.

Origin: this design, 2026-12-21, from the owner's question of the same day. The 4,096 and the 20 are proposals.
Rationale: a ring buffer bounds memory and storage whatever a peer sends, as the bound of 8 queued messages does (P5 spec, "Session protocol"). Tags let exports of the same game match without carrying identifiers. Deleting traces with their game keeps the promise of withdrawal (ADR 0007, Context, item 4).
Limits: the event estimate is not measured; a run of the fault-injection suite should measure it before the bound is fixed. A trace that overflowed cannot pair messages of its oldest sessions.

### Export and screens

The control appears where a player looks after a failure: on the over screen of a game that ended with `desync` or `local-error`, and in every row of the saved-games list (W-GAMES of ADR 0007). The sheet shows the text before anything leaves the device. The file name is `net-trace-<game tag>-seat<k>.json`. A QR code (Quick Response code) is not offered: a compressed trace of about 25 KB (estimate) exceeds the 2,953 bytes that the largest QR code holds in byte mode (ISO/IEC 18004, version 40, level L).

The privacy texts must follow: the P5 spec, "Privacy and logging", and the transport spec, "Logging", must allow a local trace that leaves the device only through the user. ADR 0007, W-DETAILS "On this device", and `docs/online-privacy-page.md` must name the trace. The online mode has not been released, so the consent version stays 1.0 and only its hash changes (help spec, "Privacy of the help level", item "Consent text").

### Merging two or three exports offline

A new script in `scripts/online/` takes two or three exports of the same `game` tag and writes one timeline.

1. **Pair messages.** For each `out` event (session tag, direction, `ord`) find the `in` event on the peer with the same key. Check that the types and plies agree; a mismatch is a finding. An `out` without an `in` is a message lost when its session broke, expected near a session end. An `in` without an `out` is a gap in the sender's trace (`dropped` > 0) or a forged message. Pair app signals by channel and `seq` the same way.
2. **Build the happens-before graph.** Edges: each side's events in their order, and each pair from send to receive. The graph must have no cycle; a cycle shows a logger fault or a wrong pairing.
3. **Estimate the offset per pair of sides and per session.** For messages from A to B, u = t_B(receive) − t_A(send) = θ + d with delay d ≥ 0; for messages from B to A, v = t_A(receive) − t_B(send) = −θ + d′. So θ lies in [−min v, min u]. Take θ̂ = (min u − min v) / 2; the error is at most (min u + min v) / 2. This is the minimum-delay filter of Cristian's algorithm and of the Network Time Protocol (NTP). Estimate per session, because a device that slept shifts its monotonic clock; a jump between sessions shows that. Where a pair has messages in one direction only, narrow θ with the skew samples of app signals.
4. **Check three sides.** θ_AB + θ_BC + θ_CA must be about 0; the remainder measures the quality of the estimate. With three pairs, fit the three offsets by least squares.
5. **Order.** Sort the graph topologically. Break ties between concurrent events by estimated common time t + θ̂. Compute a vector clock per event offline, so the timeline can mark concurrent events.
6. **Write.** One line per event, with time on a common axis, side, link, ply and the counters; optionally a sequence diagram, or input for a step-by-step mesh simulator.

Example output (constructed):

```
  t(ms)  side  event                     ply  note
 183031  A     out MOVE ply 17 -> B #36   17
 183044  B     in  MOVE ply 17 <- A #36   17  ackQ=[]
 183046  B     out ACK n=18 -> A #41      18
 183050  C     session lost (link B-C)    17  concurrent with B's receive
 183061  A     in  ACK n=18 <- B #41      18  confirmed
```

### Checking traces against the Dafny model

The model needs no change for Option A, because the protocol does not change. A trace can serve as a test oracle input:

- **Per message, one side.** A new Dafny program, for example `TraceCheck.dfy`, reads a trace and, for each `in` event, calls `Receive` of `Node.dfy` (and `Release` for a held move) with the logged link state before the event and the logged message. It compares the outputs with the next logged `out`, `verdict` and `state` events. `Vectors.dfy` already calls these functions in compiled code, so they are executable. Without moves, the check covers plies, ACKs, phases and the held move, and delegates legality as the oracle tests do. With moves, it also covers the merge.
- **What this closes.** Run over the traces of the integration tests and of every fault-injection scenario, the check compares the wiring of `runner.ts` and `mesh-game.ts` with the model for those runs, the part of ledger row A12 that no test compares. It checks only the runs that were traced, not all runs.
- **Whole runs, later.** A merged trace with its message pairs is a candidate run of `Mesh.dfy` (steps `Local`, `Send`, `Deliver`, `Stop`). `Step` is a ghost predicate, so this needs an executable mirror and a lemma that the mirror equals `Step`.
- **Ledger.** A new row states the assumption "the trace records every message sent and received and every verdict, in the order of the runner", with a check by tests (below).

### Tests

The skill `testing` applies when the tests are written. Each expected value below comes from a spec rule or a constructed input, not from the logger's output.

- **Privacy.** Over the runs of the existing integration tests, no export contains a contact ID, a name, a game ID, a session ID, a channel ID, a key, `candidate:`, `a=fingerprint` or an IP address pattern. Seen red against a planted contact ID. This extends `web/src/online/game/privacy.test.ts` and the static test of transport criterion 3.
- **Bounds.** 5,000 events give 4,096 kept and `dropped` = 904; the stored size stays under the bound.
- **Pairing.** Two runners on the in-memory transport of the unit tests: every `in` has an `out` with the same tag, direction, number, type and ply; the receiver's numbers are a prefix of the sender's. Source: the record-layer guarantee (P5 spec, "Session protocol").
- **Site codes.** Each violation site yields its own code; collapsing two codes into one makes a test fail (mutation).
- **Stored cause.** A desync with cause `wrong-ply` still shows it after the store is read again.
- **Merge tool.** Synthetic traces with an offset θ and delays chosen by the test: the estimate lies within the stated error, the order respects every message pair, and a planted cycle is reported.
- **Logger completeness.** In the fault-injection harness, the counts of `out` events equal the wrapper's `sent` plus `copies` (`game.ts:37`).
- **No network.** The static test that forbids `fetch`, `sendBeacon` and `console` under `web/src/online/` stays green.

### Later steps

1. `TraceCheck.dfy` and its run in continuous integration (CI) over the fault-injection traces.
2. The merge tool's output as input for a step-by-step mesh simulator.
3. A wire-level clock only if merged traces show a case that message pairs cannot order. No such case is known on 2026-12-21.

## Effect on the verified model

| Item | Option A | Options B and C |
|---|---|---|
| `Node.dfy`, `Mesh.dfy`, `Session.dfy` | unchanged | a field in `Msg`, or a written argument that the tables ignore it |
| Proofs P1 to P7 | unchanged | rerun; new proofs if a receiver checks the field |
| Vectors and oracle tests | unchanged | regenerated; codec tests for the field |
| Ledger | new row: the trace reflects the runner; A12 partly checked through trace checking | A4 extended to the counter; a row for the abstraction of the field |
| Copy rules (R13) | unchanged | the field declared not part of the content |

## Open questions for the owner

1. Option A without any wire change: yes or no?
2. Does "Include moves" default to off, as proposed?
3. Should the export also appear for games that ended normally, or only after `desync` and `local-error`? The proposal offers it in every saved-games row.
4. Are the bounds of 4,096 events per game and 20 traces acceptable, to be checked by one measured fault-injection run?
5. Should `TraceCheck.dfy` be built in the same wave as the log, so that the fault-injection traces are checked against the model at once?

## Sources read

- [P5 spec](2026-12-10-online-game.spec.md): "Session protocol", "Moves: validation and answers", "Merge of histories", "Ending a game", "Privacy and logging", "Bounds and timeouts", "Failure modes".
- [Help spec](2026-12-14-online-help-and-three-players.spec.md): TL;DR, "Terms" (R13 to R15), "Messages".
- [Transport spec](2026-12-08-online-transport.spec.md): "Logging", criterion 3.
- [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md): Context, "What the app never does", item 10.
- [Formal model README](../verification/online-mesh/README.md) and [LEDGER.md](../verification/online-mesh/LEDGER.md): rows A2, A4, A11, A12; `Node.dfy`, `Mesh.dfy`, `Session.dfy` (message and step types).
- Code: `web/src/online/game/codec.ts`, `runner.ts`, `mesh-game.ts`, `types.ts`, `match.ts`, `dafny-oracle.mesh.test.ts`; `web/src/online/contacts/records.ts`; `web/src/online/crypto/record.ts`, `signalling.ts`; `web/src/online/transport/hub.ts`; `test/fault-injection/README.md`, `test/fault-injection/harness/game.ts` and one result file of run `20261219T180128Z`.
