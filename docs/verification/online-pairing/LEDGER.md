# Assumption ledger of the pairing abort model

**TL;DR:** The results of [`README.md`](README.md) hold only if eleven assumptions about the real system hold. This ledger lists each one with where the model states it, its source, and its check against the code. `dafny audit` finds no assumption inside the model's own logic. Rows B1, B5, B7, B9 and B11 are checked by the trace oracle `web/src/online/contacts/dafny-pairing-traces.test.ts`, B1, B7 and B11 partly; B11 is also checked by a regression test. B2, B3 and B4 are checked by reading the code only; B6 and B8 are limits of the result; B10 is rerun after a tool upgrade. The row ids start at B so that they do not collide with rows A1 to A18 of [`../online-mesh/LEDGER.md`](../online-mesh/LEDGER.md).

## Scope

- **Date and commit:** read and run on 2026-12-22 on branch `feat/online-mode`. The model was first written against `web/src/online/contacts/pairing-runner.ts` and `store.ts` as of commit `77ae02a` (now the algorithm `Mid`). On the same day the five fixes `258a740`, `b743fce`, `f97c59b`, `f035a46` and `974ae98` changed `pairing-runner.ts`; the algorithm `Code` is the runner as of `974ae98`, and every row below was read again against it. `store.ts` did not change.
- **Model files:** `docs/verification/online-pairing/*.dfy`.
- **Spec:** architecture decision record (ADR) 0006, section "Abort", and the P2 spec [`docs/plans/2026-12-08-online-contacts.spec.md`](../../plans/2026-12-08-online-contacts.spec.md), sections "Abort", "Transactions", "Pairing runner" and criterion 24.

## What the audit tool shows

`nix shell nixpkgs#dafny -c dafny audit *.dfy` printed `Dafny auditor completed with 0 findings`: no `assume`, no `{:axiom}`, no `{:extern}`, no lemma without a body. The rows below were collected by hand, because the audit cannot see how the model relates to the code.

## Rows at a glance

| Id | Assumption, in short | State of the check |
|---|---|---|
| B1 | each step of the model is the code between two `await`s, or finer | checked for the abort, the PF3 window of the pass and the consent path of `drive` by the trace oracle (red on the code before `77ae02a` and on the code before the five fixes, green in 30 of 30 runs on `974ae98`); the other steps by reading and by the regression tests of PF2 and PF4 |
| B2 | each store call is one atomic transaction | checked by reading `store.ts`; not against a real browser |
| B3 | `usedSlots()` counts contacts plus all pairing records | checked by reading `store.ts` |
| B4 | the pairing lock excludes the other locked sections of the same id | checked by reading; not exercised by the oracle |
| B5 | observers see the entry only through `list()`, `emit()` and `usedSlots()` | checked by reading the UI; the oracle observes through `list()` |
| B6 | one other activity of the entry at a time | a limit of the result: `enterCode` can overlap a pass in the code |
| B7 | every abort source enters the same `abort()` | checked by reading; the oracle uses `cancel()` for all three sources |
| B8 | one entry, one tab, no time, no crypto | a limit of the result |
| B9 | the traces belong to the model files as they are | checked by the freshness test of the oracle |
| B10 | the tools that check the proofs | rerun after every tool upgrade |
| B11 | every path that ends an entry is a model step | the path of `drive` after a `ConsentRequiredError` is the step `PassConsentLost` since `974ae98`; checked by the regression test "B11: a pass that throws ConsentRequiredError" and by trace group 4 of the oracle; the reset of the identity stays outside (row B8) |

## The rows

### B1: await boundaries are the atomic steps

- **Assumption:** between two `await`s the JavaScript code of the runner runs without interruption, so each model step may be atomic. The model splits finer where no `await` lies: `ReadRecord` and `SendDelete` are two steps, although `sendDelete` runs right after the read resolves. A finer split only adds interleavings, so the proofs cover the code.
- **Stated in:** `PairingAbort.dfy`, `Step` and `Apply`.
- **Source:** the JavaScript run-to-completion rule; `pairing-runner.ts`, `abort`, `pass`, `stepAnswerOffer`, `stepActivate`, `enterCode`, `drive`.
- **Check:** the trace oracle releases the store double, and in groups 3 and 4 a gate inside `capVerifier`, at exactly these boundaries and finds the runner in the state that the model predicts in 5,716 traces. The trace scenarios keep `readSend` as one step, because no observer can run between the read and the send. B's put (`PassCreate`) and `enterCode` are replayed by the regression tests of PF2 and PF4 in `pairing-abort.race.test.ts`, each at one interleaving; the activation is checked by reading only.
- **State:** checked for the abort, `PassWrite` and `PassConsentLost`; partly for the rest.

### B2: store operations are atomic

- **Assumption:** `pairing()`, `deletePairing()`, `putPairing()`, `activate()` and `usedSlots()` each act as one atomic step: one IndexedDB transaction that commits completely or not at all.
- **Stated in:** `ReadRecord`, `DeleteRecord`, `PassCreate`, `ActivateStore`, `UsedSlots`.
- **Source:** P2 spec, "Transactions"; `store.ts`: each method runs one `run` or `guarded` transaction.
- **Check:** read in `store.ts` on 2026-12-22. The tests use `fake-indexeddb`, and the oracle uses a store double; no test runs a real browser's IndexedDB under these interleavings.
- **State:** checked by reading only.

### B3: what `usedSlots()` counts

- **Assumption:** `usedSlots()` returns the count of the object store `contacts` plus the count of `pairings`, in one read-only transaction, damaged records included.
- **Stated in:** `UsedSlots(s)`.
- **Source:** `store.ts`, `usedSlots` (`a.result + b.result` of two `count()` requests in one transaction); P2 spec slot cap "active pairings plus contacts".
- **Check:** read on 2026-12-22. The runner itself reads it in `checkSlots` (`createInvite`, `answerInvite`); no other caller exists in `web/src`.
- **State:** checked by reading.

### B4: the pairing lock is a mutex per id

- **Assumption:** `locked(id, fn)` runs `fn` exclusively among all locked sections of the same id. The model makes every locked section one atomic step, except the section of `enterCode`, which spans `await`s and blocks `DeleteRecord`, `PassCreate` and `OtherTabDelete` while it is held (`LockHeld`).
- **Stated in:** `LockHeld`, `DeleteRecord`, `OtherTabDelete`.
- **Source:** P2 spec, "Pairing runner", item "Under the lock"; `browserLocks` (Web Locks API, or a chain per name in one page).
- **Check:** read on 2026-12-22. `pairing-flow.test.ts` runs with `localLocks()` of the test kit. The trace oracle uses a pass-through lock, because no other locked section runs in its scenarios; it does not check this row.
- **State:** checked by reading only.

### B5: observers read only `list()`, `emit()` and `usedSlots()`

- **Assumption:** whatever shows the pairing to the user sees the entry only through `viewOf`, that is through `list()` or the views that `emit()` passes to subscribers, and the slot count only through `usedSlots()`.
- **Stated in:** `Shown`, `UsedSlots`, step `Observe`.
- **Source:** `pairing-runner.ts`, `Pairing` API; `web/src/online/ui/JoinPage.tsx` and `OnlineScreens.tsx` call `pairing.list()` and `pairing.subscribe()`.
- **Check:** the UI callers read on 2026-12-22; the trace oracle observes through `list()` and the store double's count.
- **State:** checked by reading and by the oracle.

### B6: one other activity of the entry at a time

- **Assumption:** besides the aborts, the entry runs at most one activity that spans an `await`: a pass or `enterCode`.
- **Stated in:** the field `pass` of `S`.
- **Source:** `drive` chains the passes of an entry, so two passes never overlap.
- **Check:** none. `enterCode` runs outside the chain, so in the code it can overlap a pass. The model does not cover that overlap.
- **State:** a limit of the result.

### B7: every abort source enters the same `abort()`

- **Assumption:** the user's cancel, the peer's cancel (a read `gone`), the deadline timer and a failed step all call `abort(e, text)`, so one step `Call` stands for each of them.
- **Stated in:** step `Call`.
- **Source:** `pairing-runner.ts`: `cancel` → `abort`; `pass` → `execute` → `case 'abort'` → `abort`; `armDeadline` → `drive` → `pass`.
- **Check:** read on 2026-12-22. The trace oracle calls `cancel(id)` for the user, the peer and the deadline. The extra `await`s of the pass before it reaches `abort` (load, `machineState`) are not replayed.
- **State:** checked by reading; the oracle checks the shared `abort` path.

### B8: scope of the model

- **Assumption:** one pairing entry; another tab appears only as a deletion of the record; no cryptography, check of the short authentication string (SAS), WebRTC or mailbox server; no time; no texts.
- **Stated in:** `S`, `Step`; README, "What is modelled and what is not".
- **Source:** the question of the analysis of 2026-12-21: the order of the delete and the view.
- **Check:** none applies.
- **State:** a limit of the result.

### B9: the traces belong to the model

- **Assumption:** `web/src/online/contacts/testing/dafny-pairing-traces.json` was generated from `PairingTraces.dfy` and `PairingAbort.dfy` as they are now.
- **Stated in:** the field `generator.inputsSha256`.
- **Source:** `scripts/online/gen-dafny-pairing-traces.zsh`.
- **Check:** the first test of `dafny-pairing-traces.test.ts` compares the hash with the files. On 2026-12-22 a regeneration with the script gave a file byte-identical to the committed one (`cmp`); run it again after a change to the Dafny version.
- **State:** checked.

### B10: the tools

- **Assumption:** Dafny 4.11.0 and its Z3 check the proofs correctly.
- **Source:** nixpkgs, as for `online-mesh` (its row A15).
- **Check:** the mutations of README, "Mutations", show that the proofs can fail; rerun them after an upgrade.
- **State:** rerun after every tool upgrade.

### B11: every path that ends an entry is a model step

- **Assumption:** the code sets `e.ended` only in the paths that a model step stands for: `Decide`, `ActivateShow`, `EntryShow`, `PassGone` and `PassConsentLost`.
- **Stated in:** the steps of `Step` that set `ended`.
- **Source:** `pairing-runner.ts`, every `e.ended = true`.
- **Check:** read on 2026-12-22, first against `77ae02a`, then against `974ae98`. The first reading found two paths without a step. The first is the reset of the online identity. It ends every entry, but `store.resetIdentity` clears the object store `pairings` first, so no record outlives the end; it lies outside the one entry of row B8 and still has no step. The second was the catch branch of `drive`: after a pass threw `ConsentRequiredError`, it set `e.ended` without deleting the record or freezing the view, so `list()` said "ended" while the record stayed (README, "Findings", B11). Commit `974ae98` changed the branch to freeze the view first, and the model gained the step `PassConsentLost` for it, in `Mid` without and in `Code` with the freeze. The regression test "B11: a pass that throws ConsentRequiredError" in `web/src/online/contacts/pairing-abort.race.test.ts` was red on the code before the fix and is green now; trace group 4 of the oracle (64 traces) replays the path against an abort in every order. The model lets a pass throw when it starts or while it waits in any of its three modelled steps; which store call throws is not modelled.
- **State:** checked by a regression test and by the oracle; the reset of the identity is a limit of the result (row B8).

## When a row re-opens

A change to `abort`, `drive`, `viewOf`, `pass`, `stepAnswerOffer`, `stepActivate`, `enterCode` or `cancel` in `pairing-runner.ts`, or to `pairing`, `deletePairing`, `putPairing`, `activate` or `usedSlots` in `store.ts`, re-opens rows B1 to B5, B7 and B11 in the same change: read the code again, and run the trace oracle and `pairing-abort.race.test.ts`. Origin: the rule "a change to a file or caller named in a row re-opens that row" of the skill `formal-verification`. Rationale: the model was written by reading this code. Limit: a change that the oracle's scenarios do not reach shows only in a reread.
