// PairingFindings.dfy: the bug fixed by commit 77ae02a, the findings PF1 to PF4 and the path B11, each as a verified run of PairingAbort.dfy.
//
// Each lemma names an initial state, a step sequence and the state after each step; the verifier checks every step with `Apply`
// and the whole sequence with `Exec`. So each run is a counterexample to the property named in its comment, not a test. A second
// lemma per finding runs the same steps with the algorithm that does not have the defect and shows that the property holds there.
//
// Findings (README.md, section "Findings"); every one is fixed in Code, the current code, by the commit named:
//   D0   Old: the view shows 'ended' while the record is still stored and counts in usedSlots (fixed by 77ae02a, which gave Mid).
//   PF1  Mid: the abort's delete fails (store closed, or consent withdrawn: ConsentRequiredError); `finally` clears the frozen view,
//             so the view shows 'ended' while the record is stored (fixed by 258a740).
//   PF2  Mid: B cancels while `stepAnswerOffer` computes the answer; the put after the abort stores a record that the ended entry
//             never deletes (after a reload the pairing goes on and writes the answer; fixed by b743fce).
//   PF3  Mid: a pass has checked `e.ended` and awaits `w.auth()`; the abort ends the entry; the write goes out after the end
//             (fixed by f97c59b).
//   PF4  Mid: `enterCode` holds the lock and deletes after a mismatch while an abort runs; both send a delete of the mailbox
//             (fixed by f035a46).
//   B11  Mid: a pass throws ConsentRequiredError; `drive` sets `e.ended` and the view shows 'ended' while the record stays
//             (found by reading `drive`, not by the model; fixed by 974ae98).
// The runs of Mid were the counterexamples of 2026-12-22; the regression tests that replay them against the real runner are in
// web/src/online/contacts/pairing-abort.race.test.ts (PF1 to PF4, B11) and pairing-flow.test.ts (D0).

include "PairingAbort.dfy"

module PairingFindings {
  import opened PairingAbort

  // One step at the front of a step list.
  lemma Cons(a: Algo, s: S, st: Step, rest: seq<Step>)
    requires Apply(a, s, st).Some?
    ensures Exec(a, s, [st] + rest) == Exec(a, Apply(a, s, st).v, rest)
  { assert ([st] + rest)[0] == st; assert ([st] + rest)[1..] == rest; }

  // A, side of the inviter, with its record stored; nothing has happened yet.
  function A0(): S {
    S(true, true, false, 0, 0, false, false, false, Idle, 0, PIdle, 0, false, false, 0, 0, false, false, false, false, false)
  }
  // B before step 2: no record has been stored yet.
  function B0(): S {
    S(false, false, true, 0, 0, false, false, false, Idle, 0, PIdle, 0, false, false, 0, 0, false, false, false, false, false)
  }

  // D0: under Old, an observer right after the decision sees 'ended' while the record is stored and counts in usedSlots.
  lemma D0_Old_ShowsEndedWhileStored()
    ensures Init(A0())
    ensures var r := Exec(Old, A0(), [Call, Decide, Observe]);
      r.Some? && Shown(r.v) == Ended && r.v.stored && UsedSlots(r.v) == 1 && !r.v.deleteFailed && !r.v.createdWhileEnded
  {
    var s0 := A0();
    var s1 := s0.(waiting := 1); assert Apply(Old, s0, Call) == Some(s1);
    var s2 := s1.(waiting := 0, closing := false, ended := true, decides := 1, pc := Decided); assert Apply(Old, s1, Decide) == Some(s2);
    Cons(Old, s2, Observe, []); Cons(Old, s1, Decide, [Observe]); Cons(Old, s0, Call, [Decide, Observe]);
  }

  // D0 fixed by 77ae02a: the same steps under Mid; the observer sees the frozen view.
  lemma D0_Mid_ShowsFrozenView()
    ensures var r := Exec(Mid, A0(), [Call, Decide, Observe]);
      r.Some? && Shown(r.v) == Live && r.v.stored
  {
    var s0 := A0();
    var s1 := s0.(waiting := 1); assert Apply(Mid, s0, Call) == Some(s1);
    var s2 := s1.(waiting := 0, closing := true, ended := true, decides := 1, pc := Decided); assert Apply(Mid, s1, Decide) == Some(s2);
    Cons(Mid, s2, Observe, []); Cons(Mid, s1, Decide, [Observe]); Cons(Mid, s0, Call, [Decide, Observe]);
  }

  // D0 fixed, the whole abort under Mid (the same under Code): the observers before the end see the frozen view; 'ended' appears after the delete,
  // with the slot free and one delete of the mailbox.
  lemma D0_Mid_WholeAbort()
    ensures var r := Exec(Mid, A0(), [Call, Decide, ReadRecord(false), SendDelete, Observe, DeleteRecord(false), Observe, Show, Observe]);
      r.Some? && Shown(r.v) == Ended && !r.v.stored && r.v.deletes == 1 && UsedSlots(r.v) == 0
  {
    var a := Mid;
    var s0 := A0();
    var s1 := s0.(waiting := 1); assert Apply(a, s0, Call) == Some(s1);
    var s2 := s1.(waiting := 0, closing := true, ended := true, decides := 1, pc := Decided); assert Apply(a, s1, Decide) == Some(s2);
    var s3 := s2.(pc := ReadDone(true)); assert Apply(a, s2, ReadRecord(false)) == Some(s3);
    var s4 := s3.(pc := Sent, abortSent := true, deletes := 1); assert Apply(a, s3, SendDelete) == Some(s4);
    assert Shown(s4) == Live && s4.stored;    // the first observer
    var s5 := s4.(pc := DeleteDone(true), stored := false, deleted := true); assert Apply(a, s4, DeleteRecord(false)) == Some(s5);
    assert Shown(s5) == Live && !s5.stored;   // the second observer: record gone, view still frozen
    var s6 := s5.(pc := Done, closing := false); assert Apply(a, s5, Show) == Some(s6);
    Cons(a, s6, Observe, []);
    Cons(a, s5, Show, [Observe]);
    Cons(a, s5, Observe, [Show, Observe]);
    Cons(a, s4, DeleteRecord(false), [Observe, Show, Observe]);
    Cons(a, s4, Observe, [DeleteRecord(false), Observe, Show, Observe]);
    Cons(a, s3, SendDelete, [Observe, DeleteRecord(false), Observe, Show, Observe]);
    Cons(a, s2, ReadRecord(false), [SendDelete, Observe, DeleteRecord(false), Observe, Show, Observe]);
    Cons(a, s1, Decide, [ReadRecord(false), SendDelete, Observe, DeleteRecord(false), Observe, Show, Observe]);
    Cons(a, s0, Call, [Decide, ReadRecord(false), SendDelete, Observe, DeleteRecord(false), Observe, Show, Observe]);
  }

  // PF1: the delete fails (store closed, or ConsentRequiredError); `finally` clears the frozen view; Mid shows 'ended' while the
  // record is stored and counts in usedSlots.
  lemma PF1_Mid_FailedDeleteShowsEnded()
    ensures var r := Exec(Mid, A0(), [Call, Decide, ReadRecord(false), SendDelete, DeleteRecord(true), Show, Observe]);
      r.Some? && Shown(r.v) == Ended && r.v.stored && UsedSlots(r.v) == 1
  {
    var a := Mid;
    var s0 := A0();
    var s1 := s0.(waiting := 1); assert Apply(a, s0, Call) == Some(s1);
    var s2 := s1.(waiting := 0, closing := true, ended := true, decides := 1, pc := Decided); assert Apply(a, s1, Decide) == Some(s2);
    var s3 := s2.(pc := ReadDone(true)); assert Apply(a, s2, ReadRecord(false)) == Some(s3);
    var s4 := s3.(pc := Sent, abortSent := true, deletes := 1); assert Apply(a, s3, SendDelete) == Some(s4);
    var s5 := s4.(pc := DeleteDone(false), deleteFailed := true); assert Apply(a, s4, DeleteRecord(true)) == Some(s5);
    var s6 := s5.(pc := Done, closing := false); assert Apply(a, s5, Show) == Some(s6);
    Cons(a, s6, Observe, []);
    Cons(a, s5, Show, [Observe]);
    Cons(a, s4, DeleteRecord(true), [Show, Observe]);
    Cons(a, s3, SendDelete, [DeleteRecord(true), Show, Observe]);
    Cons(a, s2, ReadRecord(false), [SendDelete, DeleteRecord(true), Show, Observe]);
    Cons(a, s1, Decide, [ReadRecord(false), SendDelete, DeleteRecord(true), Show, Observe]);
    Cons(a, s0, Call, [Decide, ReadRecord(false), SendDelete, DeleteRecord(true), Show, Observe]);
  }

  // PF1 under Code: the view stays frozen, because the pairing did not end.
  lemma PF1_Code_KeepsFrozenView()
    ensures var r := Exec(Code, A0(), [Call, Decide, ReadRecord(false), SendDelete, DeleteRecord(true), Show, Observe]);
      r.Some? && Shown(r.v) == Live && r.v.stored
  {
    var a := Code;
    var s0 := A0();
    var s1 := s0.(waiting := 1); assert Apply(a, s0, Call) == Some(s1);
    var s2 := s1.(waiting := 0, closing := true, ended := true, decides := 1, pc := Decided); assert Apply(a, s1, Decide) == Some(s2);
    var s3 := s2.(pc := ReadDone(true)); assert Apply(a, s2, ReadRecord(false)) == Some(s3);
    var s4 := s3.(pc := Sent, abortSent := true, deletes := 1); assert Apply(a, s3, SendDelete) == Some(s4);
    var s5 := s4.(pc := DeleteDone(false), deleteFailed := true); assert Apply(a, s4, DeleteRecord(true)) == Some(s5);
    var s6 := s5.(pc := Done); assert Apply(a, s5, Show) == Some(s6);
    Cons(a, s6, Observe, []);
    Cons(a, s5, Show, [Observe]);
    Cons(a, s4, DeleteRecord(true), [Show, Observe]);
    Cons(a, s3, SendDelete, [DeleteRecord(true), Show, Observe]);
    Cons(a, s2, ReadRecord(false), [SendDelete, DeleteRecord(true), Show, Observe]);
    Cons(a, s1, Decide, [ReadRecord(false), SendDelete, DeleteRecord(true), Show, Observe]);
    Cons(a, s0, Call, [Decide, ReadRecord(false), SendDelete, DeleteRecord(true), Show, Observe]);
  }

  // PF2: B cancels while `stepAnswerOffer` computes the answer. The abort finds no record and deletes nothing; then the put stores
  // the 'answered' record. The entry has ended, so nothing deletes it: it counts in usedSlots, and after a reload the pairing goes on.
  lemma PF2_Mid_RecordCreatedAfterAbort()
    ensures Init(B0())
    ensures var r := Exec(Mid, B0(), [PassBeginCreate, Call, Decide, ReadRecord(false), SendDelete, DeleteRecord(false), Show, PassCreate, Observe]);
      r.Some? && Shown(r.v) == Ended && r.v.stored && r.v.deleted && UsedSlots(r.v) == 1
  {
    var a := Mid;
    var s0 := B0();
    var s1 := s0.(pass := PCreating); assert Apply(a, s0, PassBeginCreate) == Some(s1);
    var s2 := s1.(waiting := 1); assert Apply(a, s1, Call) == Some(s2);
    var s3 := s2.(waiting := 0, closing := true, ended := true, decides := 1, pc := Decided); assert Apply(a, s2, Decide) == Some(s3);
    var s4 := s3.(pc := ReadDone(false)); assert Apply(a, s3, ReadRecord(false)) == Some(s4);
    var s5 := s4.(pc := Sent, abortSent := false); assert Apply(a, s4, SendDelete) == Some(s5);
    var s6 := s5.(pc := DeleteDone(true), deleted := true); assert Apply(a, s5, DeleteRecord(false)) == Some(s6);
    var s7 := s6.(pc := Done, closing := false); assert Apply(a, s6, Show) == Some(s7);
    var s8 := s7.(pass := PIdle, stored := true, neverStored := false, createdWhileEnded := true); assert Apply(a, s7, PassCreate) == Some(s8);
    Cons(a, s8, Observe, []);
    Cons(a, s7, PassCreate, [Observe]);
    Cons(a, s6, Show, [PassCreate, Observe]);
    Cons(a, s5, DeleteRecord(false), [Show, PassCreate, Observe]);
    Cons(a, s4, SendDelete, [DeleteRecord(false), Show, PassCreate, Observe]);
    Cons(a, s3, ReadRecord(false), [SendDelete, DeleteRecord(false), Show, PassCreate, Observe]);
    Cons(a, s2, Decide, [ReadRecord(false), SendDelete, DeleteRecord(false), Show, PassCreate, Observe]);
    Cons(a, s1, Call, [Decide, ReadRecord(false), SendDelete, DeleteRecord(false), Show, PassCreate, Observe]);
    Cons(a, s0, PassBeginCreate, [Call, Decide, ReadRecord(false), SendDelete, DeleteRecord(false), Show, PassCreate, Observe]);
  }

  // PF2 under Code: inside the lock the put sees `ended` and stores nothing.
  lemma PF2_Code_NoRecord()
    ensures var r := Exec(Code, B0(), [PassBeginCreate, Call, Decide, ReadRecord(false), SendDelete, DeleteRecord(false), Show, PassCreate, Observe]);
      r.Some? && Shown(r.v) == Ended && !r.v.stored
  {
    var a := Code;
    var s0 := B0();
    var s1 := s0.(pass := PCreating); assert Apply(a, s0, PassBeginCreate) == Some(s1);
    var s2 := s1.(waiting := 1); assert Apply(a, s1, Call) == Some(s2);
    var s3 := s2.(waiting := 0, closing := true, ended := true, decides := 1, pc := Decided); assert Apply(a, s2, Decide) == Some(s3);
    var s4 := s3.(pc := ReadDone(false)); assert Apply(a, s3, ReadRecord(false)) == Some(s4);
    var s5 := s4.(pc := Sent, abortSent := false); assert Apply(a, s4, SendDelete) == Some(s5);
    var s6 := s5.(pc := DeleteDone(true), deleted := true); assert Apply(a, s5, DeleteRecord(false)) == Some(s6);
    var s7 := s6.(pc := Done, closing := false); assert Apply(a, s6, Show) == Some(s7);
    var s8 := s7.(pass := PIdle); assert Apply(a, s7, PassCreate) == Some(s8);
    Cons(a, s8, Observe, []);
    Cons(a, s7, PassCreate, [Observe]);
    Cons(a, s6, Show, [PassCreate, Observe]);
    Cons(a, s5, DeleteRecord(false), [Show, PassCreate, Observe]);
    Cons(a, s4, SendDelete, [DeleteRecord(false), Show, PassCreate, Observe]);
    Cons(a, s3, ReadRecord(false), [SendDelete, DeleteRecord(false), Show, PassCreate, Observe]);
    Cons(a, s2, Decide, [ReadRecord(false), SendDelete, DeleteRecord(false), Show, PassCreate, Observe]);
    Cons(a, s1, Call, [Decide, ReadRecord(false), SendDelete, DeleteRecord(false), Show, PassCreate, Observe]);
    Cons(a, s0, PassBeginCreate, [Call, Decide, ReadRecord(false), SendDelete, DeleteRecord(false), Show, PassCreate, Observe]);
  }

  // PF3: a pass has checked `e.ended` and awaits `w.auth()`; the abort ends the entry and sends its delete; then the write goes out.
  lemma PF3_Mid_WriteAfterEnd()
    ensures var r := Exec(Mid, A0(), [PassBeginWrite, Call, Decide, ReadRecord(false), SendDelete, PassWrite]);
      r.Some? && r.v.ended && r.v.sentAfterEnd == 1 && r.v.deletes == 1
  {
    var a := Mid;
    var s0 := A0();
    var s1 := s0.(pass := PWriting); assert Apply(a, s0, PassBeginWrite) == Some(s1);
    var s2 := s1.(waiting := 1); assert Apply(a, s1, Call) == Some(s2);
    var s3 := s2.(waiting := 0, closing := true, ended := true, decides := 1, pc := Decided); assert Apply(a, s2, Decide) == Some(s3);
    var s4 := s3.(pc := ReadDone(true)); assert Apply(a, s3, ReadRecord(false)) == Some(s4);
    var s5 := s4.(pc := Sent, abortSent := true, deletes := 1); assert Apply(a, s4, SendDelete) == Some(s5);
    var s6 := s5.(pass := PIdle, sentAfterEnd := 1); assert Apply(a, s5, PassWrite) == Some(s6);
    Cons(a, s5, PassWrite, []);
    Cons(a, s4, SendDelete, [PassWrite]);
    Cons(a, s3, ReadRecord(false), [SendDelete, PassWrite]);
    Cons(a, s2, Decide, [ReadRecord(false), SendDelete, PassWrite]);
    Cons(a, s1, Call, [Decide, ReadRecord(false), SendDelete, PassWrite]);
    Cons(a, s0, PassBeginWrite, [Call, Decide, ReadRecord(false), SendDelete, PassWrite]);
  }

  // PF3 under Code: the pass checks `e.ended` after the await and sends nothing.
  lemma PF3_Code_NoWrite()
    ensures var r := Exec(Code, A0(), [PassBeginWrite, Call, Decide, ReadRecord(false), SendDelete, PassWrite]);
      r.Some? && r.v.sentAfterEnd == 0
  {
    var a := Code;
    var s0 := A0();
    var s1 := s0.(pass := PWriting); assert Apply(a, s0, PassBeginWrite) == Some(s1);
    var s2 := s1.(waiting := 1); assert Apply(a, s1, Call) == Some(s2);
    var s3 := s2.(waiting := 0, closing := true, ended := true, decides := 1, pc := Decided); assert Apply(a, s2, Decide) == Some(s3);
    var s4 := s3.(pc := ReadDone(true)); assert Apply(a, s3, ReadRecord(false)) == Some(s4);
    var s5 := s4.(pc := Sent, abortSent := true, deletes := 1); assert Apply(a, s4, SendDelete) == Some(s5);
    var s6 := s5.(pass := PIdle); assert Apply(a, s5, PassWrite) == Some(s6);
    Cons(a, s5, PassWrite, []);
    Cons(a, s4, SendDelete, [PassWrite]);
    Cons(a, s3, ReadRecord(false), [SendDelete, PassWrite]);
    Cons(a, s2, Decide, [ReadRecord(false), SendDelete, PassWrite]);
    Cons(a, s1, Call, [Decide, ReadRecord(false), SendDelete, PassWrite]);
    Cons(a, s0, PassBeginWrite, [Call, Decide, ReadRecord(false), SendDelete, PassWrite]);
  }

  // PF4: `enterCode` holds the lock after a third wrong entry; the abort reads the record without the lock and sends its delete;
  // then `enterCode` deletes the record and sends its own delete of the mailbox: two deletes where ADR 0006 says one.
  lemma PF4_Mid_TwoDeletes()
    ensures var r := Exec(Mid, A0(), [EntryBegin, Call, Decide, ReadRecord(false), SendDelete, EntryDelete, EntryShow, DeleteRecord(false), Show]);
      r.Some? && r.v.deletes == 2 && Shown(r.v) == Ended && !r.v.stored
  {
    var a := Mid;
    var s0 := A0();
    var s1 := s0.(pass := PEntering); assert Apply(a, s0, EntryBegin) == Some(s1);
    var s2 := s1.(waiting := 1); assert Apply(a, s1, Call) == Some(s2);
    var s3 := s2.(waiting := 0, closing := true, ended := true, decides := 1, pc := Decided); assert Apply(a, s2, Decide) == Some(s3);
    var s4 := s3.(pc := ReadDone(true)); assert Apply(a, s3, ReadRecord(false)) == Some(s4);
    var s5 := s4.(pc := Sent, abortSent := true, deletes := 1); assert Apply(a, s4, SendDelete) == Some(s5);
    var s6 := s5.(pass := PEntryDeleted(true), stored := false, deleted := true, entryCommitted := true); assert Apply(a, s5, EntryDelete) == Some(s6);
    var s7 := s6.(pass := PIdle, ended := true, entrySent := true, deletes := 2); assert Apply(a, s6, EntryShow) == Some(s7);
    var s8 := s7.(pc := DeleteDone(true)); assert Apply(a, s7, DeleteRecord(false)) == Some(s8);
    var s9 := s8.(pc := Done, closing := false); assert Apply(a, s8, Show) == Some(s9);
    Cons(a, s8, Show, []);
    Cons(a, s7, DeleteRecord(false), [Show]);
    Cons(a, s6, EntryShow, [DeleteRecord(false), Show]);
    Cons(a, s5, EntryDelete, [EntryShow, DeleteRecord(false), Show]);
    Cons(a, s4, SendDelete, [EntryDelete, EntryShow, DeleteRecord(false), Show]);
    Cons(a, s3, ReadRecord(false), [SendDelete, EntryDelete, EntryShow, DeleteRecord(false), Show]);
    Cons(a, s2, Decide, [ReadRecord(false), SendDelete, EntryDelete, EntryShow, DeleteRecord(false), Show]);
    Cons(a, s1, Call, [Decide, ReadRecord(false), SendDelete, EntryDelete, EntryShow, DeleteRecord(false), Show]);
    Cons(a, s0, EntryBegin, [Call, Decide, ReadRecord(false), SendDelete, EntryDelete, EntryShow, DeleteRecord(false), Show]);
  }

  // PF4 under Code: `enterCode` sees `ended` before its delete and leaves the record to the abort; one delete of the mailbox.
  lemma PF4_Code_OneDelete()
    ensures var r := Exec(Code, A0(), [EntryBegin, Call, Decide, ReadRecord(false), SendDelete, EntryDelete, DeleteRecord(false), Show]);
      r.Some? && r.v.deletes == 1 && Shown(r.v) == Ended && !r.v.stored
  {
    var a := Code;
    var s0 := A0();
    var s1 := s0.(pass := PEntering); assert Apply(a, s0, EntryBegin) == Some(s1);
    var s2 := s1.(waiting := 1); assert Apply(a, s1, Call) == Some(s2);
    var s3 := s2.(waiting := 0, closing := true, ended := true, decides := 1, pc := Decided); assert Apply(a, s2, Decide) == Some(s3);
    var s4 := s3.(pc := ReadDone(true)); assert Apply(a, s3, ReadRecord(false)) == Some(s4);
    var s5 := s4.(pc := Sent, abortSent := true, deletes := 1); assert Apply(a, s4, SendDelete) == Some(s5);
    var s6 := s5.(pass := PIdle); assert Apply(a, s5, EntryDelete) == Some(s6);
    var s7 := s6.(pc := DeleteDone(true), stored := false, deleted := true); assert Apply(a, s6, DeleteRecord(false)) == Some(s7);
    var s8 := s7.(pc := Done, closing := false); assert Apply(a, s7, Show) == Some(s8);
    Cons(a, s7, Show, []);
    Cons(a, s6, DeleteRecord(false), [Show]);
    Cons(a, s5, EntryDelete, [DeleteRecord(false), Show]);
    Cons(a, s4, SendDelete, [EntryDelete, DeleteRecord(false), Show]);
    Cons(a, s3, ReadRecord(false), [SendDelete, EntryDelete, DeleteRecord(false), Show]);
    Cons(a, s2, Decide, [ReadRecord(false), SendDelete, EntryDelete, DeleteRecord(false), Show]);
    Cons(a, s1, Call, [Decide, ReadRecord(false), SendDelete, EntryDelete, DeleteRecord(false), Show]);
    Cons(a, s0, EntryBegin, [Call, Decide, ReadRecord(false), SendDelete, EntryDelete, DeleteRecord(false), Show]);
  }

  // B11: a pass throws ConsentRequiredError while A's record is stored; the catch branch of `drive` sets `ended` and emits. Mid
  // shows 'ended' while the record stays and counts in usedSlots. Old does the same: `drive` did not change in 77ae02a.
  lemma B11_Mid_ConsentLostShowsEnded()
    ensures var r := Exec(Mid, A0(), [PassConsentLost, Observe]);
      r.Some? && Shown(r.v) == Ended && r.v.stored && UsedSlots(r.v) == 1 && !r.v.deleteFailed && !r.v.createdWhileEnded
  {
    var a := Mid;
    var s0 := A0();
    var s1 := s0.(ended := true, consentLost := true); assert Apply(a, s0, PassConsentLost) == Some(s1);
    Cons(a, s1, Observe, []);
    Cons(a, s0, PassConsentLost, [Observe]);
  }

  // B11 under Code: `e.closingView ??= ...` freezes the view; the record stays, and the view does not say 'ended'.
  lemma B11_Code_FrozenView()
    ensures var r := Exec(Code, A0(), [PassConsentLost, Observe]);
      r.Some? && Shown(r.v) == Live && r.v.stored && r.v.ended
  {
    var a := Code;
    var s0 := A0();
    var s1 := s0.(ended := true, consentLost := true, closing := true); assert Apply(a, s0, PassConsentLost) == Some(s1);
    Cons(a, s1, Observe, []);
    Cons(a, s0, PassConsentLost, [Observe]);
  }
}
