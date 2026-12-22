// PairingProof.dfy: an inductive invariant of PairingAbort.dfy and the theorems that follow from it, for every interleaving of the steps
// (every step sequence from every initial state, of any length).
//
// Theorems for Code (the current code, with the guards of 2026-12-22) and Mid (commit 77ae02a, the first fix, kept as history):
//   T1 view       Shown(s) == Ended ==> !s.stored. Mid: unless a delete failed (PF1), a record was created after the end (PF2), or a
//                 pass lost the consent (B11).
//   T2 slots      a view that shows 'ended' or 'added' no longer counts the entry's record in usedSlots; same exceptions for Mid.
//   T3 no send    no mailbox write after `e.ended` (Code); Mid sends one in the window of PF3.
//   T4 no return  after a delete has committed, the record stays gone (Code); Mid: except PF2.
//   T5 idempotent at most one abort gets past its decision (all three algorithms); a second abort changes nothing; Code sends at
//                 most one delete of the mailbox, Mid at most two (PF4).
// The findings PF1 to PF4, B11 and the bug of Old are verified runs in PairingFindings.dfy; each shows that its exception is reachable.

include "PairingAbort.dfy"

module PairingProof {
  import opened PairingAbort

  ghost predicate Inv(a: Algo, s: S) {
    // the frozen view
    (s.closing ==> s.ended && a != Old) &&
    (a == Code && s.deleteFailed ==> s.closing) &&
    // the one abort past its decision
    s.decides <= 1 && (s.pc != Idle <==> s.decides == 1) && (s.pc != Idle ==> s.ended) &&
    (a != Old && (s.pc == Decided || s.pc.ReadDone? || s.pc == Sent || s.pc.DeleteDone?) ==> s.closing) &&
    (s.pc == DeleteDone(true) ==> (!s.stored || s.createdWhileEnded) && !s.deleteFailed) &&
    (s.pc == DeleteDone(false) ==> s.deleteFailed) &&
    (s.deleteFailed ==> s.pc.DeleteDone? || s.pc == Done) &&
    // records
    (s.added ==> s.ended && !s.stored && !s.neverStored) &&
    (s.pass == PActivating ==> !s.neverStored) &&
    (s.stored ==> !s.neverStored) && (s.neverStored ==> !s.inviter) &&
    (s.pass == PCreating ==> s.neverStored) &&
    (s.pass == PEntering ==> s.stored) &&
    (s.pass.PEntryDeleted? ==> !s.stored && !s.neverStored && !s.entrySent && s.entryCommitted) &&
    ((s.pass == PActivated || s.pass == PActGone) ==> !s.stored && !s.neverStored) &&
    (s.entryCommitted ==> !s.stored && !s.neverStored) &&
    (s.deleted && s.neverStored ==> s.ended) &&
    (s.deleted ==> !s.stored || s.createdWhileEnded) &&
    (a != Old && s.ended && !s.closing && s.stored ==> s.deleteFailed || s.createdWhileEnded || (s.consentLost && a == Mid)) &&
    (s.consentLost ==> s.ended) &&
    (s.createdWhileEnded ==> a != Code) &&
    (s.sentAfterEnd > 0 ==> a != Code) &&
    // deletes of the mailbox
    s.deletes == B2n(s.abortSent) + B2n(s.entrySent) &&
    ((s.pc == Idle || s.pc == Decided || s.pc.ReadDone?) ==> !s.abortSent) &&
    (s.entrySent ==> s.ended && s.entryCommitted && s.pass != PEntering && !s.pass.PEntryDeleted?) &&
    (a == Code && s.entryCommitted ==> !s.abortSent && !(s.pc.ReadDone? && s.pc.cap))
  }

  lemma InitInv(a: Algo, s: S)
    requires Init(s)
    ensures Inv(a, s)
  {}

  lemma StepInv(a: Algo, s: S, st: Step)
    requires Inv(a, s) && Apply(a, s, st).Some?
    ensures Inv(a, Apply(a, s, st).v)
  {
    match st
    case Call =>
    case Decide =>
    case ReadRecord(f) =>
    case SendDelete =>
    case DeleteRecord(f) =>
    case Show =>
    case PassBeginWrite =>
    case PassWrite =>
    case PassBeginCreate =>
    case PassCreate =>
    case PassBeginActivate =>
    case ActivateStore(r) =>
    case ActivateShow =>
    case OtherTabDelete =>
    case PassGone =>
    case PassConsentLost =>
    case EntryBegin =>
    case EntryDelete =>
    case EntryShow =>
    case Observe =>
  }

  lemma ExecInv(a: Algo, s: S, steps: seq<Step>)
    requires Inv(a, s) && Exec(a, s, steps).Some?
    ensures Inv(a, Exec(a, s, steps).v)
    decreases |steps|
  {
    if steps != [] {
      StepInv(a, s, steps[0]);
      ExecInv(a, Apply(a, s, steps[0]).v, steps[1..]);
    }
  }

  // Every reachable state, of every algorithm, satisfies the invariant.
  lemma ReachableInv(a: Algo, s: S)
    requires Reachable(a, s)
    ensures Inv(a, s)
  {
    var s0: S, steps: seq<Step> :| Init(s0) && Exec(a, s0, steps) == Some(s);
    InitInv(a, s0);
    ExecInv(a, s0, steps);
  }

  // ---- T1: the view shows 'ended' only when the record is gone

  lemma T1_ViewCode(s: S)
    requires Reachable(Code, s) && Shown(s) == Ended
    ensures !s.stored
  { ReachableInv(Code, s); }

  lemma T1_ViewMid(s: S)
    requires Reachable(Mid, s) && Shown(s) == Ended
    ensures !s.stored || s.deleteFailed || s.createdWhileEnded || s.consentLost
  { ReachableInv(Mid, s); }

  // ---- T2: a view that shows the end no longer counts the entry in usedSlots

  lemma T2_Slots(a: Algo, s: S)
    requires a != Old && Reachable(a, s) && Shown(s) != Live
    requires a == Mid ==> !s.deleteFailed && !s.createdWhileEnded && !s.consentLost
    ensures UsedSlots(s) == s.others + s.contacts
  { ReachableInv(a, s); }

  // ---- T3: nothing is sent after the end

  lemma T3_NoSendAfterEnd(s: S)
    requires Reachable(Code, s)
    ensures s.sentAfterEnd == 0
  { ReachableInv(Code, s); }

  // ---- T4: no record comes back after a delete

  lemma T4_NoResurrectionCode(s: S)
    requires Reachable(Code, s) && s.deleted
    ensures !s.stored
  { ReachableInv(Code, s); }

  lemma T4_NoResurrectionMid(s: S)
    requires Reachable(Mid, s) && s.deleted && s.stored
    ensures s.createdWhileEnded
  { ReachableInv(Mid, s); }

  // ---- T5: abort is idempotent

  lemma T5_OneAbortDecides(a: Algo, s: S)
    requires Reachable(a, s)
    ensures s.decides <= 1
  { ReachableInv(a, s); }

  // A second abort (its decision finds `ended`) changes nothing but its own count of waiting calls.
  lemma T5_SecondAbortNoEffect(a: Algo, s: S)
    requires s.ended && Apply(a, s, Decide).Some?
    ensures Apply(a, s, Decide).v == s.(waiting := s.waiting - 1)
  {}

  lemma T5_DeletesCode(s: S)
    requires Reachable(Code, s)
    ensures s.deletes <= 1
  { ReachableInv(Code, s); }

  lemma T5_DeletesMid(s: S)
    requires Reachable(Mid, s)
    ensures s.deletes <= 2
  { ReachableInv(Mid, s); }

  // ---- progress in safety form: a started abort can always take its next step, except a delete that waits for the lock

  lemma AbortCanProceed(a: Algo, s: S)
    requires Reachable(a, s) && s.pc != Idle && s.pc != Done && !(s.pc == Sent && LockHeld(s))
    ensures exists st :: st in {ReadRecord(false), SendDelete, DeleteRecord(false), Show} && Apply(a, s, st).Some?
  {
    if s.pc == Decided { assert Apply(a, s, ReadRecord(false)).Some?; }
    else if s.pc.ReadDone? { assert Apply(a, s, SendDelete).Some?; }
    else if s.pc == Sent { assert Apply(a, s, DeleteRecord(false)).Some?; }
    else { assert Apply(a, s, Show).Some?; }
  }

  // The lock holder can always finish, so a delete that waits for the lock is not stuck.
  lemma LockHolderCanFinish(a: Algo, s: S)
    requires LockHeld(s)
    ensures Apply(a, s, EntryDelete).Some? || Apply(a, s, EntryShow).Some?
  {}
}
