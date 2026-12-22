// PairingTraces.dfy: machine-readable traces of the abort from PairingAbort.dfy, for the trace oracle
// web/src/online/contacts/dafny-pairing-traces.test.ts (ledger row B9).
//
// This file is a driver, not part of the proofs. It ENUMERATES every interleaving of four bounded scenarios and prints one JSON line
// per interleaving, with what each observer step must see under Code (the current code) and, flagged, under Mid (commit 77ae02a,
// the first fix) and Old (before 77ae02a).
//
// Every scenario starts from side A (the inviter) with its pairing record stored, no other record and no contact (usedSlots is 1).
// Scenario "fused" (group 1):
//   - the user's cancel, and optionally the peer's cancel (a read 'gone') and the deadline: each is one abort call that runs to its
//     decision in one step ("decide"); the first decision wins, every later one finds `ended` and does nothing;
//   - the winning abort's later steps: "readSend" (the read of the record and the send of the delete: no `await` lies between them in
//     the code, ledger row B1), "delete" (the transaction commits, or fails), "show" (`finally`, `emit`);
//   - 0, 1 or 2 observer steps ("observe": `list()` and `store.usedSlots()`);
//   - the delete succeeds, or fails (the store is closed: PF1).
// Scenario "split" (group 2): the user's and the peer's cancel, each in two steps: "call" (the call has passed the early checks and
// waits for `requireConsent()` inside `abort`) and "decide"; 0 or 1 observer steps; the delete succeeds. This is the interleaving in
// which two aborts both wait before either decides, so the second check of `e.ended` after the consent decides the outcome.
// Scenario "write" (group 3, PF3): the pass has checked `e.ended` and waits inside `w.auth()` for the offer write; one user cancel
// (fused) and "passWrite" (the verifier resolves, the pass goes on) in any order; 0 or 1 observer steps; the delete succeeds or fails.
// Scenario "consent" (group 4, B11): the same waiting pass, but "passConsentLost" (the pass throws ConsentRequiredError, `drive`
// catches it) instead of the write; 0 or 1 observer steps; the delete succeeds or fails. If the pass ends the entry first, the
// user's cancel finds `ended` and the abort takes no further step.
// The steps of B's `stepAnswerOffer` (PF2) and of `enterCode` (PF4) are not part of the scenarios: PairingFindings.dfy shows them as
// runs, and web/src/online/contacts/pairing-abort.race.test.ts replays those runs against the runner.
//
// Run (see scripts/online/gen-dafny-pairing-traces.zsh for the whole command):
//   nix shell nixpkgs#dafny -c dafny run --no-verify PairingTraces.dfy
//
// Origin: the owner's request of 2026-12-22 (model plus trace oracle); output format after docs/verification/online-mesh/Vectors.dfy;
// groups 3 and 4 and the algorithm Mid: the task of 2026-12-22 that brought the model to the fixed code.
// Limits: exhaustive for these scenarios only; the model has no time, so "deadline" is one more abort call, not a timer.

include "PairingAbort.dfy"

module PairingTraces {
  import opened PairingAbort

  // ---- JSON text

  function Digit(d: nat): string requires d < 10 { [('0' as int + d) as char] }
  function Itos(n: nat): string decreases n { if n < 10 then Digit(n) else Itos(n / 10) + Digit(n % 10) }
  function Join(xs: seq<string>): string decreases |xs| {
    if xs == [] then "" else if |xs| == 1 then xs[0] else xs[0] + "," + Join(xs[1..])
  }
  function JBool(b: bool): string { if b then "true" else "false" }
  function JStr(s: string): string { "\"" + s + "\"" }

  // ---- the scenarios

  datatype Act = CallBy(caller: nat) | DecideBy(caller: nat) | ReadSend | Del | Sh | Obs | PassWr | PassLost

  const CallerNames: seq<string> := ["user", "peer", "deadline"]
  function Name(c: nat): string { if c < |CallerNames| then CallerNames[c] else "?" }

  // The pass step that a scenario holds pending: none (groups 1, 2), the write (group 3), the lost consent (group 4).
  datatype Pending = NoPass | Write | Lost

  // The model steps of one trace step. In the fused scenario a decision includes its call.
  function StepsOf(act: Act, fails: bool, split: bool): seq<Step> {
    match act
    case CallBy(_) => [Call]
    case DecideBy(_) => if split then [Decide] else [Call, Decide]
    case ReadSend => [ReadRecord(false), SendDelete]
    case Del => [DeleteRecord(fails)]
    case Sh => [Show]
    case Obs => [Observe]
    case PassWr => [PassWrite]
    case PassLost => [PassConsentLost]
  }

  // Side A, its record stored, nothing else in the store; in groups 3 and 4 the pass waits inside `w.auth()` (PassBeginWrite).
  const Start: S := S(true, true, false, 0, 0, false, false, false, Idle, 0, PIdle, 0, false, false, 0, 0, false, false, false, false, false)
  function StartOf(p: Pending): S { if p == NoPass then Start else Start.(pass := PWriting) }

  // Every interleaving. `rest`: callers that have not started; `waiting`: callers that have called and not decided (split only).
  // `stage`: 0 no decision yet, 1 decided, 2 read and sent, 3 delete done, 4 shown (or no abort will run). `obs`: observer steps left.
  // `pending`: the pass step not yet taken. `ended`: the pass has ended the entry (group 4), so a later decision has no effect.
  function Interleavings(split: bool, rest: seq<nat>, waiting: seq<nat>, stage: nat, obs: nat, pending: Pending, ended: bool): seq<seq<Act>>
    requires stage <= 4
    decreases 2 * |rest| + |waiting| + (if pending == NoPass then 0 else 1), 4 - stage, obs
  {
    var next := if stage == 0 then (if ended then 4 else 1) else stage;
    var starts := seq(|rest|, i requires 0 <= i < |rest| =>
      if split then Prefix(CallBy(rest[i]), Interleavings(split, rest[..i] + rest[i + 1..], waiting + [rest[i]], stage, obs, pending, ended))
      else Prefix(DecideBy(rest[i]), Interleavings(split, rest[..i] + rest[i + 1..], waiting, next, obs, pending, ended)));
    var decides := seq(|waiting|, i requires 0 <= i < |waiting| =>
      Prefix(DecideBy(waiting[i]), Interleavings(split, rest, waiting[..i] + waiting[i + 1..], next, obs, pending, ended)));
    var chain :=
      if stage == 1 then Prefix(ReadSend, Interleavings(split, rest, waiting, 2, obs, pending, ended))
      else if stage == 2 then Prefix(Del, Interleavings(split, rest, waiting, 3, obs, pending, ended))
      else if stage == 3 then Prefix(Sh, Interleavings(split, rest, waiting, 4, obs, pending, ended))
      else [];
    var pass :=
      if pending == Write then Prefix(PassWr, Interleavings(split, rest, waiting, stage, obs, NoPass, ended))
      else if pending == Lost then Prefix(PassLost, Interleavings(split, rest, waiting, stage, obs, NoPass, ended || stage == 0))
      else [];
    var observe := if obs > 0 then Prefix(Obs, Interleavings(split, rest, waiting, stage, obs - 1, pending, ended)) else [];
    var all := Flatten(starts) + Flatten(decides) + chain + pass + observe;
    if all == [] then [[]] else all
  }

  function Prefix(a: Act, xs: seq<seq<Act>>): seq<seq<Act>> { seq(|xs|, i requires 0 <= i < |xs| => [a] + xs[i]) }
  function Flatten(xss: seq<seq<seq<Act>>>): seq<seq<Act>> decreases |xss| { if xss == [] then [] else xss[0] + Flatten(xss[1..]) }

  // ---- one trace through the model

  function PhaseName(p: Phase): string { match p case Live => "live" case Ended => "ended" case Added => "added" }
  function Seen(s: S): string {
    "{\"phase\":" + JStr(PhaseName(Shown(s))) + ",\"usedSlots\":" + Itos(UsedSlots(s)) + ",\"stored\":" + JBool(s.stored) + "}"
  }
  function EndOf(s: S): string {
    "{\"phase\":" + JStr(PhaseName(Shown(s))) + ",\"usedSlots\":" + Itos(UsedSlots(s)) + ",\"stored\":" + JBool(s.stored)
      + ",\"deletes\":" + Itos(s.deletes) + ",\"sentAfterEnd\":" + Itos(s.sentAfterEnd) + "}"
  }
  predicate Bad(s: S) { Shown(s) == Ended && s.stored }

  method RunAct(a: Algo, s: S, act: Act, fails: bool, split: bool) returns (s': S)
  {
    var r := Exec(a, s, StepsOf(act, fails, split));
    expect r.Some?, "a step of the scenario is not enabled";
    s' := r.v;
  }

  method Trace(id: nat, group: nat, callers: seq<nat>, obs: nat, fails: bool, split: bool, pending: Pending, acts: seq<Act>) returns (line: string)
  {
    var code := StartOf(pending);
    var mid := StartOf(pending);
    var before := StartOf(pending);
    var parts: seq<string> := [];
    var codeBad, midBad, oldBad := false, false, false;
    for i := 0 to |acts| {
      var act := acts[i];
      var wasEnded := code.ended;
      code := RunAct(Code, code, act, fails, split);
      mid := RunAct(Mid, mid, act, fails, split);
      before := RunAct(Old, before, act, fails, split);
      match act {
        case CallBy(c) => parts := parts + ["{\"a\":\"call\",\"by\":" + JStr(Name(c)) + "}"];
        case DecideBy(c) => parts := parts + ["{\"a\":\"decide\",\"by\":" + JStr(Name(c)) + ",\"effect\":" + JBool(!wasEnded) + "}"];
        case ReadSend => parts := parts + ["{\"a\":\"readSend\"}"];
        case Del => parts := parts + ["{\"a\":\"delete\"}"];
        case Sh => parts := parts + ["{\"a\":\"show\"}"];
        case PassWr => parts := parts + ["{\"a\":\"passWrite\"}"];
        case PassLost => parts := parts + ["{\"a\":\"passConsentLost\"}"];
        case Obs =>
          parts := parts + ["{\"a\":\"observe\",\"code\":" + Seen(code) + ",\"mid\":" + Seen(mid) + ",\"old\":" + Seen(before) + "}"];
          codeBad := codeBad || Bad(code);
          midBad := midBad || Bad(mid);
          oldBad := oldBad || Bad(before);
      }
    }
    codeBad := codeBad || Bad(code);
    midBad := midBad || Bad(mid);
    oldBad := oldBad || Bad(before);
    var names := seq(|callers|, i requires 0 <= i < |callers| => JStr(Name(callers[i])));
    line := "{\"id\":" + Itos(id) + ",\"group\":" + Itos(group) + ",\"callers\":[" + Join(names) + "],\"observers\":" + Itos(obs)
      + ",\"deleteFails\":" + JBool(fails) + ",\"split\":" + JBool(split)
      + ",\"steps\":[" + Join(parts) + "]"
      + ",\"end\":{\"code\":" + EndOf(code) + ",\"mid\":" + EndOf(mid) + ",\"old\":" + EndOf(before) + "}"
      + ",\"codeShowsEndedWhileStored\":" + JBool(codeBad) + ",\"midShowsEndedWhileStored\":" + JBool(midBad)
      + ",\"oldShowsEndedWhileStored\":" + JBool(oldBad) + "}";
  }

  method Emit(id0: nat, group: nat, callers: seq<nat>, obs: nat, fails: bool, split: bool, pending: Pending) returns (id: nat)
  {
    id := id0;
    var all := Interleavings(split, callers, [], 0, obs, pending, false);
    for i := 0 to |all| {
      var line := Trace(id, group, callers, obs, fails, split, pending, all[i]);
      print (if id == 0 then "" else ",\n"), line;
      id := id + 1;
    }
  }

  method Main() {
    print "{\"schema\":\"dafny-pairing-traces-v3\",\"start\":{\"side\":\"inviter\",\"stored\":true,\"usedSlots\":1},\"traces\":[\n";
    var id := 0;
    // group 1, fused: the caller sets {user}, {user, peer}, {user, deadline}, {user, peer, deadline}; 0 to 2 observers; delete ok or failed
    var callerSets: seq<seq<nat>> := [[0], [0, 1], [0, 2], [0, 1, 2]];
    for k := 0 to |callerSets| {
      for obs := 0 to 3 {
        id := Emit(id, 1, callerSets[k], obs, false, false, NoPass);
        id := Emit(id, 1, callerSets[k], obs, true, false, NoPass);
      }
    }
    // group 2, split: the user and the peer, each with "call" and "decide"; 0 or 1 observer; delete ok
    for obs := 0 to 2 {
      id := Emit(id, 2, [0, 1], obs, false, true, NoPass);
    }
    // group 3 (PF3) and group 4 (B11): the user's cancel and the waiting pass; 0 or 1 observer; delete ok or failed
    for obs := 0 to 2 {
      id := Emit(id, 3, [0], obs, false, false, Write);
      id := Emit(id, 3, [0], obs, true, false, Write);
    }
    for obs := 0 to 2 {
      id := Emit(id, 4, [0], obs, false, false, Lost);
      id := Emit(id, 4, [0], obs, true, false, Lost);
    }
    print "\n]}\n";
  }
}
