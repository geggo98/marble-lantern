# Formal model of the pairing abort

**TL;DR:** This directory holds a model, in the proof language Dafny, of one pairing entry of the pairing runner (`web/src/online/contacts/pairing-runner.ts`). The model splits the abort into its steps between two `await`s and lets them interleave with an observer, other abort calls, the runner's pass, `enterCode` and another tab. On 2026-12-22 the verifier checked 66 proof obligations with 0 errors, and `dafny audit` found 0 assumptions in the model's own logic. Within the modelled steps, the properties T1 to T5 hold without exception for the current code. The view says "ended" only when the record is gone, and nothing is sent after the end. A deleted record stays gone, and an abort is idempotent with one delete. That was not true one day earlier. The first fix, commit `77ae02a`, came from a flaky test. The model of that fix then found four more defects (PF1 to PF4) before any user reported them, and reading the code found a fifth path (B11). All five were fixed on 2026-12-22, one commit each, and each has a regression test. A trace oracle replays 5,716 enumerated interleavings against the real runner. It passes on the current code, and it fails on the code before `77ae02a` and on the code before the five fixes. The assumptions that link the model to the code stand in [`LEDGER.md`](LEDGER.md).

## Contents

- [Why this model exists](#why-this-model-exists)
- [Why a directory of its own](#why-a-directory-of-its-own)
- [How to rerun](#how-to-rerun)
- [The files](#the-files)
- [The three algorithms](#the-three-algorithms)
- [The steps](#the-steps)
- [Results](#results)
- [Findings](#findings)
- [The trace oracle](#the-trace-oracle)
- [Mutations: each result seen red once](#mutations-each-result-seen-red-once)
- [What is modelled and what is not](#what-is-modelled-and-what-is-not)

## Why this model exists

Commit `77ae02a` (2026-12-21) fixed a race in `abort`. The abort set `e.ended` before it read and deleted the pending pairing record. `list()` builds the view live, so an observer saw "ended" while the store still held the record, and that record still counted in `usedSlots()`. Under CPU load, criterion 24 of the P2 spec ([`docs/plans/2026-12-08-online-contacts.spec.md`](../../plans/2026-12-08-online-contacts.spec.md)) failed in 4 of 63 runs of the test file. The fix freezes the view (`closingView`) until the delete has finished. Its regression test is "B shows the end only after its record is gone" in `web/src/online/contacts/pairing-flow.test.ts`.

The spec property is architecture decision record (ADR) 0006, section "Abort", read with the slot cap "active pairings plus contacts" of the P2 spec: effect 2 (delete the record) comes before effect 4 (report the text). So a pairing that the user sees as ended must no longer be stored. A test forces one interleaving; this model covers all of them. The analysis of 2026-12-21 estimated 150 to 250 lines of Dafny, worth it only together with a trace oracle; the owner asked for both on 2026-12-22.

## Why a directory of its own

The model lives next to [`../online-mesh`](../online-mesh), not inside it:

- It models other code (the contacts module, phase P2) against another spec (the P2 spec and ADR 0006), not the game protocol.
- `online-mesh` states its counts (561 verified, 0 audit findings) and hashes its files for its vector freshness tests. A file added there would change those counts and the command `dafny verify *.dfy` of its README.
- Each directory verifies with `dafny verify *.dfy` alone.

`online-mesh` is unchanged by this work; on 2026-12-22 it still verified with 561 verified, 0 errors, and its audit found 0 findings.

## How to rerun

Tools: Dafny 4.11.0 from nixpkgs (`nix shell nixpkgs#dafny`), with Z3 and .NET 8, on macOS arm64, as for `online-mesh`.

In `docs/verification/online-pairing`:

    nix shell nixpkgs#dafny -c dafny verify --verification-time-limit 120 *.dfy

Expected last line: `Dafny program verifier finished with 66 verified, 0 errors`. The run of 2026-12-22 took 26 s.

    nix shell nixpkgs#dafny -c dafny audit *.dfy

Expected: `Dafny auditor completed with 0 findings`. Read the line: the command exits with 0 also when it reports findings.

Traces, from the repository root:

    scripts/online/gen-dafny-pairing-traces.zsh

It writes `web/src/online/contacts/testing/dafny-pairing-traces.json`. The oracle test runs in the web suite: `npx vitest run src/online/contacts/dafny-pairing-traces.test.ts` in `web/` (inside `devenv shell`), about 7 s.

The freshness test compares only the sha256 of the model files. To check that the committed JSON is what the generator writes now, run `scripts/online/gen-dafny-pairing-traces.zsh --out <file>` and compare with `cmp <file> web/src/online/contacts/testing/dafny-pairing-traces.json`. On 2026-12-22 the two were byte-identical (generator needs nix and takes about 8 s, so it is not part of the vitest run).

## The files

The verifier lines come from `dafny verify --verification-time-limit 120 <file>` on 2026-12-22.

| File | Lines | Verifier line | Content |
|---|---|---|---|
| `PairingAbort.dfy` | 177 | 4 verified, 0 errors | state, steps and `Apply` for the algorithms Old, Mid and Code; `Exec`, `Reachable` |
| `PairingProof.dfy` | 183 | 20 verified, 0 errors | the inductive invariant `Inv` and the theorems T1 to T5 |
| `PairingFindings.dfy` | 310 | 30 verified, 0 errors | the bug fixed by `77ae02a` (D0), the findings PF1 to PF4 and the path B11 as runs, each with the run that shows the fix |
| `PairingTraces.dfy` | 202 | 12 verified, 0 errors | driver, not a proof: enumerates the trace scenarios and prints JSON (ledger row B9) |

The model proper (`PairingAbort.dfy` and `PairingProof.dfy`) has 360 lines, above the estimate of 150 to 250, because it also models the pass, `enterCode` and another tab, where PF2 to PF4 were found.

## The three algorithms

| Name | What it is |
|---|---|
| `Old` | the code before `77ae02a`: `ended` is set, and the view says "ended", before the record is read and deleted |
| `Mid` | the code as of `77ae02a`, the first fix: the view stays frozen until the delete has finished. Kept as history: the runs of PF1 to PF4 and B11 are runs of `Mid` |
| `Code` | the current code: `Mid` plus five guards, one per commit of 2026-12-22 (next table) |

| Guard | Commit | Model step | Code |
|---|---|---|---|
| PF1: a failed delete keeps the view frozen | `258a740` | `Show` | `abort`: `if (deleted) e.closingView = undefined` |
| PF2: B puts its answered record only while the entry has not ended, inside the lock | `b743fce` | `PassCreate` | `stepAnswerOffer`: `locked(e.id, async () => e.ended ? 'ended' : store.putPairing(rec))` |
| PF3: the pass checks `e.ended` again after `await w.auth()` | `f97c59b` | `PassWrite` | `pass`: `const auth = await w.auth(); if (e.ended) return;` |
| PF4: `enterCode` checks `e.ended` again inside the lock, before it acts | `f035a46` | `EntryDelete` | `enterCode`: `if (e.ended) { result = 'bad-record'; return; }` |
| B11: a pass that throws `ConsentRequiredError` freezes the view | `974ae98` | `PassConsentLost` | `drive`: `e.closingView ??= { ...viewOf(e), acceptsEntries: false }` |

The PF4 guard in the code stands before every branch of the comparison, so it also covers the `match` and `wrong` puts. That is broader than the model's guard, which covers only the delete.

## The steps

One state is one entry plus the parts of the store it touches: its record (`stored`), the counts of other pairing records and of contacts, `ended`, `added`, the frozen view (`closing`), the position of the one abort that got past its decision, and history variables for the properties. `Shown(s)` is what `list()` returns for the entry; `UsedSlots(s)` is what `store.usedSlots()` returns.

| Step | Code it stands for |
|---|---|
| `Call` | an abort starts: `cancel`, a read `gone` after the peer's cancel, the deadline timer, a failed step |
| `Decide` | after `await requireConsent()`: `if (e.ended) return`, else freeze the view and set `ended` |
| `ReadRecord`, `SendDelete` | `await store.pairing(e.id)` resolves (no lock), then `sendDelete(e, cap)` |
| `DeleteRecord` | `locked(e.id, () => store.deletePairing(e.id))` commits, or throws (store closed, `ConsentRequiredError`) |
| `Show` | `finally`: clear `e.closingView` (in `Code` only after a delete that committed), `emit()` |
| `PassBeginWrite`, `PassWrite` | `pass` checks `e.ended`, awaits `w.auth()`, then calls `mailbox.write` |
| `PassBeginCreate`, `PassCreate` | `stepAnswerOffer` (B) awaits `answerOffer`, then puts the `answered` record under the lock |
| `PassBeginActivate`, `ActivateStore`, `ActivateShow` | `stepActivate`: the activation transaction, then `added` and `ended` |
| `EntryBegin`, `EntryDelete`, `EntryShow` | `enterCode` after a mismatch, a collision or an expiry: lock and check, delete, then `ended` and `sendDelete` |
| `OtherTabDelete`, `PassGone` | another tab deletes the record; a pass then loads `gone` and sets `ended` |
| `PassConsentLost` | a pass throws `ConsentRequiredError`; the catch branch of `drive` sets `ended` (in `Code` it first freezes the view) |
| `Observe` | `list()` and `store.usedSlots()`; changes nothing |

## Results

Every result holds in every reachable state: for every step sequence from every initial state, of any length (`ReachableInv` in `PairingProof.dfy`). The column `Code` is the current code. The column `Mid` is the code as of `77ae02a`, kept so that the findings stay checkable.

| Id | Property | `Code` (current code) | `Mid` (`77ae02a`) | Lemma |
|---|---|---|---|---|
| T1 | the view shows "ended" only when the record is gone | proved | proved, except after a failed delete (PF1), a record created after the end (PF2) or a lost consent (B11) | `T1_ViewCode`, `T1_ViewMid` |
| T2 | a view that shows "ended" or "added" no longer counts the entry in `usedSlots` | proved | proved, same exceptions | `T2_Slots` |
| T3 | no mailbox write after `e.ended` | proved | fails (PF3) | `T3_NoSendAfterEnd`, `PF3_Mid_WriteAfterEnd` |
| T4 | after a delete has committed, the record stays gone | proved | proved, except PF2 | `T4_NoResurrectionCode`, `T4_NoResurrectionMid` |
| T5 | abort is idempotent: at most one abort gets past its decision, a second one changes nothing | proved | proved (also for `Old`) | `T5_OneAbortDecides`, `T5_SecondAbortNoEffect` |
| T5 | at most one delete of the mailbox per entry | proved | at most two (PF4) | `T5_DeletesCode`, `T5_DeletesMid` |
| D0 | the bug fixed by `77ae02a` | | `Old` shows "ended" with the record stored after `Call`, `Decide`; `Mid` shows the frozen view | `D0_Old_ShowsEndedWhileStored`, `D0_Mid_ShowsFrozenView` |

Progress is proved only in safety form: a started abort can always take its next step, except a delete that waits for the lock of `enterCode`, and the lock holder can always finish (`AbortCanProceed`, `LockHolderCanFinish`). Nothing says that a step does happen.

## Findings

The model found PF1 to PF4 on 2026-12-22, and reading `drive` found B11 on the same day. No user had reported any of them. Each finding is a verified run of `Mid` in `PairingFindings.dfy`, next to a run of `Code` that shows the fix. All five were fixed on 2026-12-22. Each regression test lives in `web/src/online/contacts/pairing-abort.race.test.ts`. It holds one step of the runner at a gate (store spies, and a hoisted mock of `capVerifier`), lets the abort run through the gap, and then releases the step. No test uses timers or sleeps. Each test was seen red on the code before its fix, on its own assertion.

### PF1: a failed delete showed "ended" while the record stayed

- **Run:** `Call`, `Decide`, `ReadRecord`, `SendDelete`, `DeleteRecord(fails)`, `Show` (`PF1_Mid_FailedDeleteShowsEnded`; fixed: `PF1_Code_KeepsFrozenView`).
- **Code before the fix:** when `deletePairing` threw, `finally` still cleared `closingView`, and `e.ended` stayed true. For `ConsentRequiredError` the comment says "the pairing did not end: the record stays and the caller learns it", but the view said "ended".
- **Fix:** commit `258a740`. `abort` clears `closingView` only after `deletePairing` succeeded, so the view stays frozen without entries when the delete fails.
- **Regression tests:** "PF1: a failed delete of the abort", two cases (consent withdrawn; store closed) and a control with a successful delete. Red on the code before the fix: `the record is stored, so the view must not show the end: expected 'ended' not to be 'ended'`.
- **Weight:** small. A withdrawal shuts the online instance down first (P2 spec, "Opt-in, withdrawal, delete and reset"), and a closed store is on its way to "Delete all online data".

### PF2: a record came back after B's cancel

- **Run:** `PassBeginCreate`, `Call`, `Decide`, `ReadRecord`, `SendDelete`, `DeleteRecord`, `Show`, `PassCreate` (`PF2_Mid_RecordCreatedAfterAbort`; fixed: `PF2_Code_NoRecord`).
- **Code before the fix:** B taps "cancel" while `stepAnswerOffer` computes its answer. The abort finds no record and deletes nothing. Then `locked(e.id, () => store.putPairing(rec))` stored the `answered` record without checking `e.ended`. The entry had ended, so nothing deleted the record; after a reload, `reconcile` found it and B wrote its answer to the mailbox.
- **Fix:** commit `b743fce`. Inside the lock, the put runs only while `!e.ended`; otherwise the step stops.
- **Regression test:** "PF2: a cancel while B computes its answer". Red on the code before the fix: `the cancelled pairing must not be stored: expected { …(3) } to be null`.
- **Weight:** medium. The user cancelled, and after a reload the pairing went on.

### PF3: a write went out after the end

- **Run:** `PassBeginWrite`, `Call`, `Decide`, `ReadRecord`, `SendDelete`, `PassWrite` (`PF3_Mid_WriteAfterEnd`; fixed: `PF3_Code_NoWrite`).
- **Code before the fix:** `pass` checked `e.ended`, then ran `await mailbox.write(..., await w.auth())`. `w.auth()` awaits `capVerifier` for the offer and the answer. An abort in that window ended the entry, and the write still went out. ADR 0006, "Abort", effect 3, says: send nothing else.
- **Fix:** commit `f97c59b`: `const auth = await w.auth(); if (e.ended) return;` before `mailbox.write`.
- **Regression test:** "PF3: a cancel while the write waits for its verifier". Red on the code before the fix: `no offer write after the end: expected [ Array(1) ] to have a length of +0 but got 1`. Trace group 3 of the oracle replays the same window in every order.
- **Weight:** small to medium. For A it left a mailbox on the server until its lifetime of 48 hours ended; for B it wrote an answer that A then processed up to its deadline.

### PF4: two deletes of the mailbox

- **Run:** `EntryBegin`, `Call`, `Decide`, `ReadRecord`, `SendDelete`, `EntryDelete`, `EntryShow` (`PF4_Mid_TwoDeletes`; fixed: `PF4_Code_OneDelete`).
- **Code before the fix:** `enterCode` checked `e.ended` under the lock, then awaited the load and `deletePairing`. An abort that decided in that window read the record without the lock and sent its delete; then `enterCode` deleted the record and sent a second delete. ADR 0006, "Abort", effect 1, says one delete.
- **Fix:** commit `f035a46`. Inside the lock, after `confirmSas`, `enterCode` checks `e.ended` again and leaves the record to the abort; the caller's `abort` is then a no-op, and `enterCode` returns `'ended'`.
- **Regression test:** "PF4: a cancel inside the third wrong entry of the inviter". Red on the code before the fix: `one delete for the whole pairing: expected 2 to be 1`.
- **Weight:** small. The second delete found the mailbox gone, so the effect was one extra request.

### B11: a pass that lost the consent showed "ended" while the record stayed

- **Run:** `PassConsentLost`, `Observe` (`B11_Mid_ConsentLostShowsEnded`; fixed: `B11_Code_FrozenView`).
- **Found by:** reading `drive` on 2026-12-22, not by the model; the model had no step for this path until the fix (ledger row B11).
- **Code before the fix:** `drive` caught the `ConsentRequiredError` of a pass, set `e.ended` and emitted. It neither deleted the record nor froze the view, so `list()` said "ended" while the record stayed and counted in `usedSlots()`: the contradiction of PF1 on a second path.
- **Fix:** commit `974ae98`. After a withdrawal nothing ends (ADR 0007, "What the app never does", item 1), and the record cannot be deleted without consent. So `drive` freezes the view first (`e.closingView ??= ...`), then sets `e.ended` and stops the entry. A reload reads the record again through `reconcile`.
- **Regression test:** "B11: a pass that throws ConsentRequiredError". Red on the code before the fix: `expected 'ended' not to be 'ended'`. Trace group 4 of the oracle replays the path against an abort in every order.
- **Weight:** that of PF1: a withdrawal of consent shuts the online instance down first.

Two observations without a finding:

- If the activation transaction commits after an abort decided, the view goes from frozen to "added", because `stepActivate` sets `added` regardless of `ended`. The user's cancel then loses the race to the activation; no property of this model covers that, and the P2 spec does not decide it.
- A pass that loses the consent after the abort has shown the end copies the "ended" view into `closingView`, so the view stays "ended" with the record gone. The model step allows this case, and trace group 4 checks it against the runner.

## The trace oracle

`PairingTraces.dfy` enumerates every interleaving of four bounded scenarios, runs each through the model under `Code`, `Mid` and `Old`, and prints one JSON line per trace. `web/src/online/contacts/dafny-pairing-traces.test.ts` replays every trace against the real runner. A store double holds `pairing()`, `deletePairing()` and, in group 2, `consent()` until the trace releases them. In groups 1 and 2, the runner's own pass waits on a mailbox write that never answers. In groups 3 and 4, a gate inside `capVerifier` holds the pass inside `w.auth()` of its offer write.

- **Group 1 (5,258 traces):** the user's cancel, optionally the peer's cancel and the deadline (each runs to its decision in one step); 0 to 2 observer steps; the delete succeeds or fails.
- **Group 2 (324 traces):** the user's and the peer's cancel, each split into "call" and "decide", so both can wait before either decides; 0 or 1 observer step.
- **Group 3 (70 traces, PF3):** the waiting pass and the user's cancel; `passWrite` releases the pass at any point; 0 or 1 observer step; the delete succeeds or fails.
- **Group 4 (64 traces, B11):** the waiting pass and the user's cancel; `passConsentLost` makes the pass throw `ConsentRequiredError` at any point; 0 or 1 observer step; the delete succeeds or fails.

Schema `dafny-pairing-traces-v3`:

```json
{"schema":"dafny-pairing-traces-v3",
 "generator":{"script":"scripts/online/gen-dafny-pairing-traces.zsh","dafny":"4.11.0","inputsSha256":"<sha256 of PairingTraces.dfy + PairingAbort.dfy>"},
 "start":{"side":"inviter","stored":true,"usedSlots":1},
 "traces":[{"id":4,"group":1,"callers":["user"],"observers":1,"deleteFails":false,"split":false,
   "steps":[{"a":"decide","by":"user","effect":true},{"a":"readSend"},
            {"a":"observe","code":{"phase":"live","usedSlots":1,"stored":true},"mid":{"phase":"live","usedSlots":1,"stored":true},"old":{"phase":"ended","usedSlots":1,"stored":true}},
            {"a":"delete"},{"a":"show"}],
   "end":{"code":{"phase":"ended","usedSlots":0,"stored":false,"deletes":1,"sentAfterEnd":0},"mid":{"…":"as code"},"old":{"…":"as code"}},
   "codeShowsEndedWhileStored":false,"midShowsEndedWhileStored":false,"oldShowsEndedWhileStored":true}]}
```

Step kinds: `call` (group 2), `decide` with `effect` (whether this call ended the entry), `readSend`, `delete`, `show`, `passWrite` (group 3), `passConsentLost` (group 4), and `observe` with the expected view under `code` and, flagged, under `mid` and `old`. The test checks per trace that each observer step and the end state equal `code`; the end state includes the number of mailbox deletes and the number of mailbox writes after the end. It also checks the spec property at every observation and at the end of every trace: no "ended" while the record is stored. A vacuity guard counts these checks and compares the count with the number of observer steps plus one end state per trace (15,284 on 2026-12-22). A freshness test fails when a model file changes after the traces were generated.

PF2 and PF4 lie in steps that no trace group drives: B's `stepAnswerOffer` and `enterCode` need the crypto and the record kinds of the full test kit. For them, and for the other findings as well, the oracle test checks the link: the run of `Mid` and the run of `Code` exist as lemmas in `PairingFindings.dfy`, and the regression test that replays the run exists by name.

## Mutations: each result seen red once

On 2026-12-22, each change below went into a scratch copy, one at a time.

Model (`dafny verify` of `PairingAbort.dfy`, `PairingProof.dfy` and `PairingFindings.dfy`; 54 obligations without a mutation):

| Change | Result |
|---|---|
| `Mid` does not freeze the view at `Decide` | 7 errors: `StepInv`, the D0 runs of `Mid` and the runs of PF1 to PF4 |
| `Code` without the PF1 guard (clears the view after a failed delete) | 2 errors: `StepInv`, `PF1_Code_KeepsFrozenView` |
| `Code` without the PF2 guard | 2 errors: `StepInv`, `PF2_Code_NoRecord` |
| `Code` without the PF3 guard | 2 errors: `StepInv`, `PF3_Code_NoWrite` |
| `Code` without the PF4 guard | 3 errors, in `StepInv` and `PF4_Code_OneDelete` |
| `Code` without the B11 freeze | 2 errors: `StepInv`, `B11_Code_FrozenView` |
| `Decide` does not check `ended` | 2 errors: `StepInv`, `T5_SecondAbortNoEffect` |
| `ensures false` added to `T1_ViewCode` | 1 error (vacuity check) |

Runner, against the traces of this version (scratch worktree in `mktemp -d`, only `pairing-runner.ts` changed, removed afterwards):

| Code under test | Result |
|---|---|
| the current code (`974ae98`) | green: all 9 tests pass, in 30 of 30 runs in a row (one process per run) |
| the code before the five fixes: the diff `c951dd0..974ae98` of `pairing-runner.ts` reversed (the file then equals its state at `77ae02a`) | red: 2,728 of 5,716 traces diverge from the model, 2,700 of them break the spec property. Group 1: 2,629 (exactly the traces with a failed delete, PF1); group 2: 0; group 3: 63 diverge, 35 break the property (PF3); group 4: 36 (B11). Shortest counterexample: trace 5656, `passConsentLost`, `decide` |
| the code before `77ae02a`: the same, then the hunk of `77ae02a` reversed (the file then equals its state at `77ae02a^`) | red: 4,921 of 5,716 traces diverge, 4,323 of them break the spec property (group 1: 4,654 and 4,130; group 2: 150 and 100; group 3: 66 and 47; group 4: 51 and 46) |
| the current code without the PF1 guard (`closingView` cleared after any delete) | red: 2,692 traces diverge, all break the spec property |
| the current code without the PF3 guard (no `e.ended` check after `w.auth()`) | red: 56 traces diverge, none breaks the view rule; only the count of writes after the end sees it |
| the current code without the B11 freeze in `drive` | red: 8 traces diverge, all break the spec property; shortest trace 5656, `passConsentLost`, `decide` |

In both red runs, the number of traces that break the spec property per group equals the number of traces that the model flags for `Mid` or `Old` (`midShowsEndedWhileStored`, `oldShowsEndedWhileStored`). In the run before the five fixes, the number of diverging traces per group also equals the number of traces where `Mid` and `Code` differ. So the runner of each old version breaks the property exactly where the model predicts.

A mutant of the oracle itself that stops counting the writes after the end survives on the current code, because `Code` writes nothing after the end. The PF3 mutant above shows that this count is the only check of that guard.

Four earlier mutations of 2026-12-22 ran against the code as of `77ae02a`, with the 5,582 traces of schema v2 (groups 1 and 2). Each was red:

- `abort` sets no `closingView`: trace 3.
- `abort` drops its second `if (e.ended) return` after the consent: group 2, both calls decide.
- `abort` sends no delete: trace 0 ends with 0 deletes.
- `closingView` is cleared before the read and the delete: trace 3.
 The oracle has no timers and no `sleep`; every interleaving is driven by gates on the store double, the gate in `capVerifier` and `setImmediate` flushes.

Two attempts to mutate the failure path of the delete (a `return` or a rethrow inside the `try`) were equivalent to the original, because `finally` still runs; they are not counted.

## What is modelled and what is not

Modelled: one pairing entry with its record, the counts of other records and contacts, the abort split at its `await`s, the pass's write, B's answered record, the activation, `enterCode`'s delete, another tab's delete, a pass that throws `ConsentRequiredError`, the observers, and a delete that fails.

Not modelled; each item limits the results:

- Cryptography, the short authentication string (SAS) codes and their check, WebRTC, the mailbox server; a mailbox call is a counted event.
- Real IndexedDB transaction semantics: each store call is one atomic step (ledger row B2).
- The mutual exclusion of `locked()`: the model trusts that the Web Lock excludes the other locked sections of the same id (ledger row B4); the oracle uses a pass-through lock.
- Time: the deadline is one more abort call, not a timer; no durations.
- The texts (C8, C11, C10): only the phase of the view. So neither the model nor the oracle saw this defect. An abort decided while `enterCode` waited for its put or its delete, and `enterCode` then overwrote the abort's text C11. A code review found it on 2026-12-22. Commit `1bcd421` fixed it; three regression tests in `pairing-abort.race.test.ts` hold it.
- More than one entry, and more than one tab beyond a tab that deletes the record (ledger row B8).
- A pass and `enterCode` running at the same time: the model has one slot for both (ledger row B6).
- Which store call of a pass throws `ConsentRequiredError`: the step `PassConsentLost` lets a pass throw when it starts or while it waits in any of its three modelled steps (ledger row B11).
- Liveness: nothing says that a step does happen.
