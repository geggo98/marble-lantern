// PairingAbort.dfy: one pairing entry of the pairing runner (web/src/online/contacts/pairing-runner.ts) with its abort split into
// the atomic steps between two `await`s, interleaved with the other steps of the runner, another tab and an observer.
//
// Three algorithms share the steps:
//   Old   the code before commit 77ae02a: `ended` is set, and the view says "ended", before the record is read and deleted.
//   Mid   the code as of 77ae02a (the first fix): the view stays frozen (`closingView`) until the delete has finished. Kept as history:
//         the findings PF1 to PF4 and B11 of README.md are verified runs of Mid in PairingFindings.dfy.
//   Code  the current code: Mid plus the five guards of the commits of 2026-12-22 (258a740 PF1, b743fce PF2, f97c59b PF3,
//         f035a46 PF4, 974ae98 B11); each guard is named at its step.
//
// One state is one entry and the parts of the store that it touches. `stored` is its record in the object store `pairings`;
// `others` and `contacts` count the other pairing records and the contact records, so `UsedSlots` is the value of
// `store.usedSlots()` (count of `contacts` plus count of `pairings`, one read-only transaction).
// The counters and flags from `decides` on are history variables: they record what happened, for the properties.
//
// Origin: the analysis of 2026-12-21 that proposed this model, and the owner's request of 2026-12-22 to build it with a trace oracle.
// Limits: README.md, section "What is modelled and what is not"; the assumptions linking model and code: LEDGER.md, rows B1 to B11.

module PairingAbort {
  datatype Algo = Old | Mid | Code
  datatype Phase = Live | Ended | Added   // Live: any phase of the view that is neither 'ended' nor 'added'

  // Where the one abort that got past its decision stands (pairing-runner.ts, `abort`).
  datatype Pc = Idle | Decided | ReadDone(cap: bool) | Sent | DeleteDone(ok: bool) | Done

  // The one other activity of the entry that spans an `await` (a pass of `drive`, or `enterCode`); see ledger row B6.
  datatype Pass =
    | PIdle
    | PWriting                 // `pass`: checked `e.ended`, now awaits `w.auth()` before `mailbox.write`
    | PCreating                // `stepAnswerOffer` (B): awaits `answerOffer`, then puts the 'answered' record
    | PActivating              // `stepActivate`: about to run the activation transaction under the lock
    | PActivated | PActGone    // the transaction committed ('added' or 'replaced') or found no record ('gone')
    | PEntering                // `enterCode`: holds the lock, checked `e.ended`, awaits load and delete (mismatch, collision, expired)
    | PEntryDeleted(cap: bool) // its delete committed; it still holds the lock

  datatype S = S(
    inviter: bool,         // side A; only A's abort sends the one delete of the mailbox
    stored: bool,          // the entry's pairing record is in the store
    neverStored: bool,           // no record of this entry has ever been stored (B before step 2)
    others: nat, contacts: nat,
    ended: bool, added: bool,
    closing: bool,         // `e.closingView` is set: `viewOf` returns the frozen view, which is never 'ended' or 'added'
    pc: Pc,
    waiting: nat,          // abort calls that have started and not yet reached their decision
    pass: Pass,
    // history variables
    decides: nat,          // aborts that got past their decision
    abortSent: bool,       // the abort sent its delete of the mailbox
    entrySent: bool,       // `enterCode` sent its delete of the mailbox
    deletes: nat,          // deletes of the mailbox sent by this entry
    sentAfterEnd: nat,     // mailbox writes sent after `e.ended` was set
    deleted: bool,         // a transaction that deletes the record has committed
    entryCommitted: bool,  // the delete of `enterCode` has committed
    deleteFailed: bool,    // the abort's delete failed (store closed, or consent withdrawn: ConsentRequiredError)
    createdWhileEnded: bool,
    consentLost: bool)     // a pass threw ConsentRequiredError, and `drive` ended the entry (ledger row B11)

  datatype Step =
    | Call                      // an abort starts: `cancel`, a read 'gone' after the peer's cancel, the deadline, a failed step
    | Decide                    // after `await requireConsent()`: `if (e.ended) return`, else freeze the view, set `ended`
    | ReadRecord(fails: bool)   // `await store.pairing(e.id)` resolves (no lock); `fails`: the read throws
    | SendDelete                // `sendDelete(e, cap)`
    | DeleteRecord(fails: bool) // `locked(e.id, () => store.deletePairing(e.id))`: the transaction commits, or throws
    | Show                      // `finally { e.closingView = undefined }`, `emit()`
    | PassBeginWrite | PassWrite
    | PassBeginCreate | PassCreate
    | PassBeginActivate | ActivateStore(replacing: bool) | ActivateShow
    | OtherTabDelete            // another tab's abort or `enterCode` deletes the record under the lock
    | PassGone                  // a pass loads 'gone': `e.ended = true`
    | PassConsentLost           // a pass throws ConsentRequiredError; the catch branch of `drive` ends the entry (ledger row B11)
    | EntryBegin | EntryDelete | EntryShow
    | Observe                   // `list()` and `store.usedSlots()`: changes nothing

  datatype Opt<T> = None | Some(v: T)

  function B2n(b: bool): nat { if b then 1 else 0 }

  // What `list()` shows for the entry (`viewOf`).
  function Shown(s: S): Phase {
    if s.closing then Live else if s.added then Added else if s.ended then Ended else Live
  }

  // `store.usedSlots()`: contacts plus pairing records, the entry's own record included.
  function UsedSlots(s: S): nat { B2n(s.stored) + s.others + s.contacts }

  // A step that holds the pairing's Web Lock across an `await` (ledger row B4).
  predicate LockHeld(s: S) { s.pass == PEntering || s.pass.PEntryDeleted? }

  predicate Init(s: S) {
    !s.ended && !s.added && !s.closing && s.pc == Idle && s.waiting == 0 && s.pass == PIdle &&
    s.decides == 0 && !s.abortSent && !s.entrySent && s.deletes == 0 && s.sentAfterEnd == 0 &&
    !s.deleted && !s.entryCommitted && !s.deleteFailed && !s.createdWhileEnded && !s.consentLost &&
    (s.neverStored <==> !s.stored) && (s.neverStored ==> !s.inviter)
  }

  function Apply(a: Algo, s: S, st: Step): Opt<S> {
    match st
    case Call => Some(s.(waiting := s.waiting + 1))
    case Decide =>
      if s.waiting == 0 then None
      else if s.ended then Some(s.(waiting := s.waiting - 1))   // a second abort: no effect
      else Some(s.(waiting := s.waiting - 1, closing := a != Old, ended := true, decides := s.decides + 1, pc := Decided))
    case ReadRecord(f) =>
      if s.pc != Decided then None else Some(s.(pc := ReadDone(!f && s.stored && s.inviter)))
    case SendDelete =>
      if !s.pc.ReadDone? then None
      else Some(s.(pc := Sent, abortSent := s.pc.cap, deletes := s.deletes + B2n(s.pc.cap)))
    case DeleteRecord(f) =>
      if s.pc != Sent || LockHeld(s) then None
      else if f then Some(s.(pc := DeleteDone(false), deleteFailed := true))
      else Some(s.(pc := DeleteDone(true), stored := false, deleted := true))
    case Show =>
      if !s.pc.DeleteDone? then None
      // PF1, Code (258a740): after a failed delete the view stays frozen, because the pairing did not end
      else Some(s.(pc := Done, closing := if a == Code && !s.pc.ok then s.closing else false))
    case PassBeginWrite =>
      if s.pass != PIdle || s.ended || !s.stored then None else Some(s.(pass := PWriting))
    case PassWrite =>
      if s.pass != PWriting then None
      // PF3, Code (f97c59b): check `e.ended` again after `await w.auth()`
      else if a == Code && s.ended then Some(s.(pass := PIdle))
      else Some(s.(pass := PIdle, sentAfterEnd := s.sentAfterEnd + B2n(s.ended)))
    case PassBeginCreate =>
      if s.pass != PIdle || s.ended || !s.neverStored then None else Some(s.(pass := PCreating))
    case PassCreate =>
      if s.pass != PCreating || LockHeld(s) then None
      // PF2, Code (b743fce): inside the lock, put the record only while the entry has not ended
      else if a == Code && s.ended then Some(s.(pass := PIdle))
      else Some(s.(pass := PIdle, stored := true, neverStored := false, createdWhileEnded := s.createdWhileEnded || s.ended))
    case PassBeginActivate =>
      if s.pass != PIdle || s.ended || !s.stored then None else Some(s.(pass := PActivating))
    case ActivateStore(r) =>
      if s.pass != PActivating then None
      else if s.stored then Some(s.(pass := PActivated, stored := false, deleted := true, contacts := s.contacts + (if r then 0 else 1)))
      else Some(s.(pass := PActGone))
    case ActivateShow =>
      if s.pass == PActivated then Some(s.(pass := PIdle, added := true, ended := true))
      else if s.pass == PActGone then Some(s.(pass := PIdle, ended := true))
      else None
    case OtherTabDelete =>
      if !s.stored || LockHeld(s) then None else Some(s.(stored := false, deleted := true))
    case PassGone =>
      if s.pass != PIdle || s.ended || s.stored || s.neverStored then None else Some(s.(ended := true))
    case PassConsentLost =>
      // A pass that starts (it throws at its first store call) or one that waits inside a step; `enterCode` is no pass.
      // A pass that waits may throw after the entry ended; trace group 4 replays that case against the runner.
      if !((s.pass == PIdle && !s.ended) || s.pass == PWriting || s.pass == PCreating || s.pass == PActivating) then None
      // B11, Code (974ae98): `e.closingView ??= { ...viewOf(e), ... }` freezes the view, because after a withdrawal nothing ends and the
      // record stays. The frozen view is a copy of the view at that moment: after the end it is the 'ended' view, so nothing changes.
      else Some(s.(pass := PIdle, ended := true, consentLost := true, closing := s.closing || (a == Code && !s.ended)))
    case EntryBegin =>
      if s.pass != PIdle || s.ended || !s.stored then None else Some(s.(pass := PEntering))
    case EntryDelete =>
      if s.pass != PEntering then None
      // PF4, Code (f035a46): check `e.ended` again before the delete; the abort that ended the entry deletes the record
      else if a == Code && s.ended then Some(s.(pass := PIdle))
      else Some(s.(pass := PEntryDeleted(s.inviter), stored := false, deleted := true, entryCommitted := true))
    case EntryShow =>
      if !s.pass.PEntryDeleted? then None
      else Some(s.(pass := PIdle, ended := true, entrySent := s.pass.cap, deletes := s.deletes + B2n(s.pass.cap)))
    case Observe => Some(s)
  }

  // The state after a sequence of steps, or None if a step is not enabled.
  function Exec(a: Algo, s: S, steps: seq<Step>): Opt<S>
    decreases |steps|
  {
    if steps == [] then Some(s)
    else match Apply(a, s, steps[0])
      case None => None
      case Some(s1) => Exec(a, s1, steps[1..])
  }

  ghost predicate Reachable(a: Algo, s: S) {
    exists s0: S, steps: seq<Step> :: Init(s0) && Exec(a, s0, steps) == Some(s)
  }
}
