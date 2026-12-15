// Node.dfy: what one honest side does with one message on one link.
//
// The functions are the decision tables of the spec, written as pure, compilable code:
//   Merge      "Merge of histories" (P5 spec) with "Merge with levels" and "Merge with two peers"
//   OnSync     "Session protocol" step 3, and the SYNC row of "Retries without double processing"
//   OnAck      "Session protocol" step 4, "The sync window", "ACK per link"
//   OnMove     the table of "Moves and ACKs with two peers"
//   Release    "A held move waits ..." (the held move after the history grew)
//   OnResign   "RESIGN and LEAVE in a game of three people" (LEAVE has the same ply rule)
// A `RuleSet` switches single rows on and off. `SpecRules` is the spec as written on
// 2026-12-14; `FixedRules` differs in the rows that the findings F2, F5, F6 and F7 name.
// `PauseRules` is `FixedRules` with the sync pause of 2026-12-15, which changes no table, only
// when the timer of the sync window may fire (`HoldsSync`, `PeerWaits`, `WindowRuns`, `CapRuns`).
//
// The lemmas at the end hold for ANY incoming message, so they also hold when the peer is
// faulty or malicious (the peer is the only source of messages on a link, LEDGER.md row A3).

include "Rules.dfy"

module Node {
  import opened Rules

  // Phase of one link end within one session.
  //   Closed   this side has not opened the session yet
  //   Opened   HELLO and SYNC sent, the peer's SYNC not merged yet
  //   Merged   the peer's SYNC is merged and acknowledged, the peer's ACK is missing
  //   Playing  the peer's ACK matched
  //   Gone     this side left the session (close, loss, rebuild, crash, reload)
  // Opened and Merged together are the sync window of this side.
  datatype Phase = Closed | Opened | Merged | Playing | Gone

  datatype Held = Held(ply: nat, e: Entry)

  datatype End = End(
    phase: Phase,
    sync: Hist,         // the history of this side's SYNC on this session
    peerSync: Hist,     // the history of the peer's first SYNC
    merged: bool,
    mergedLen: nat,     // this side's length right after the merge; also the n of its ACK
    ackQ: seq<nat>,     // plies of the MOVEs sent on this session that wait for an ACK, oldest first
    hiAck: nat,         // the highest n accepted on this session
    held: Option<Held>) // the one MOVE that arrived one ply early

  const Fresh: End := End(Closed, [], [], false, 0, [], 0, None)

  predicate InSession(p: Phase) { p == Opened || p == Merged || p == Playing }

  // RESIGN and LEAVE share one ply rule, so the model has one message for both.
  datatype Msg = Sync(h: Hist) | Ack(n: nat) | MoveMsg(ply: nat, e: Entry) | Resign(ply: nat)

  datatype Code = WrongPly | NotYourTurn | IllegalMove | Conflict | Protocol

  datatype RuleSet = RuleSet(
    dupRows: bool,      // MOVE rows 1 and 2: a MOVE of an old ply is compared, not refused (R13)
    queueRow: bool,     // MOVE row 3: a MOVE while this link's ACK queue is not empty is a violation
    heldRow: bool,      // MOVE row 4: hold a MOVE that is one ply early
    heldCopy: bool,     // not in the spec: a copy of the held MOVE changes nothing (finding F5)
    syncTol: bool,      // the sync window accepts an ACK one higher or lower for a third-seat ply
    staleAckCloses: bool, // not in the spec: a wrong ACK in the sync window ends the session, not the game (finding F7)
    ackCopies: bool,    // an ACK with n <= the highest accepted n is a copy (R13)
    resignBack: nat,    // RESIGN is accepted from ply L - resignBack ...
    resignAhead: nat,   // ... to ply L + resignAhead
    syncPause: bool)    // the sync pause of 2026-12-15: the sync window stands still while a SYNC is held (see below)

  // The spec as written.
  function SpecRules(k: Kind): RuleSet {
    match k
    case TwoPlayers => RuleSet(true, true, false, false, false, false, true, 1, 0, false)
    case AiSeat => RuleSet(true, true, false, false, false, false, true, 1, 0, false)
    case Mesh => RuleSet(true, true, true, false, true, false, true, 2, 2, false)
  }

  // The spec with the changes that the findings propose.
  function FixedRules(k: Kind): RuleSet {
    match k
    case TwoPlayers => RuleSet(true, true, false, false, false, false, true, 1, 0, false)
    case AiSeat => RuleSet(true, true, false, false, false, false, true, 2, 0, false)
    case Mesh => RuleSet(true, false, true, true, true, true, true, 2, 2, false)
  }

  // `FixedRules` with the sync pause: the owner decision of 2026-12-15, built in
  // web/src/online/game/mesh-game.ts (`#holdSync`, `#waitForPeerStart`, `#resumeSync`).
  // No table of this file reads `syncPause`; it decides only when the timers of the sync
  // window may fire (the predicates of section "the sync pause" below, and SessionPause in
  // Session.dfy).
  function PauseRules(k: Kind): RuleSet { FixedRules(k).(syncPause := true) }

  // out: messages for the peer of this link. bad: this side found a violation (REJECT, `desync`).
  // over: the game ended without a violation (the peer resigned or left).
  // closed: this side ends the session and waits for a new one (only with `staleAckCloses`).
  datatype Res = Res(hist: Hist, e: End, out: seq<Msg>, bad: Option<Code>, over: bool, closed: bool)

  function Keep(hist: Hist, e: End): Res { Res(hist, e, [], None, false, false) }
  function Reply(hist: Hist, e: End, m: Msg): Res { Res(hist, e, [m], None, false, false) }
  function Bad(hist: Hist, e: End, c: Code): Res { Res(hist, e.(phase := Gone, held := None), [], Some(c), false, false) }

  // ---- merge ----

  // The first reason why `ext` cannot be played on top of `hist` by the side `me`, if any.
  function ExtVerdict(cfg: Config, me: Side, hist: Hist, ext: Hist): Option<Code>
    requires WF(cfg)
    decreases |ext|
  {
    if ext == [] then None
    else if OwnerOf(cfg, |hist|) == me then Some(Conflict)   // "An added move of the local seat that this side lacks is a conflict"
    else if !LevelOk(cfg, |hist|, ext[0].level) then Some(Protocol)
    else if !cfg.legal(Moves(hist), ext[0].move) then Some(Conflict)
    else ExtVerdict(cfg, me, hist + [ext[0]], ext[1..])
  }

  datatype MergeRes = MergeRes(hist: Hist, bad: Option<Code>)

  // The history element is the pair of a move and its level ("Merge with levels").
  function Merge(cfg: Config, me: Side, hist: Hist, peer: Hist): MergeRes
    requires WF(cfg)
  {
    if IsPrefix(peer, hist) then MergeRes(hist, None)
    else if IsPrefix(hist, peer) then
      var v := ExtVerdict(cfg, me, hist, peer[|hist|..]);
      if v.None? then MergeRes(peer, None) else MergeRes(hist, v)
    else MergeRes(hist, Some(Conflict))
  }

  // ---- SYNC ----

  function OnSync(cfg: Config, r: RuleSet, me: Side, peer: Side, hist: Hist, e: End, h: Hist): Res
    requires WF(cfg) && InSession(e.phase)
  {
    if e.phase == Opened then
      var m := Merge(cfg, me, hist, h);
      if m.bad.Some? then Bad(hist, e, m.bad.v)
      else Reply(m.hist, e.(phase := Merged, peerSync := h, merged := true, mergedLen := |m.hist|), Ack(|m.hist|))
    else if h == e.peerSync then
      Reply(hist, e, Ack(e.mergedLen))             // a copy: the ACK of the first SYNC again
    else if IsPrefix(h, hist) then Keep(hist, e)
    else if IsPrefix(hist, h) then Bad(hist, e, Protocol)   // "An added move is a protocol violation"
    else Bad(hist, e, Conflict)
  }

  // ---- ACK ----

  predicate Third(cfg: Config, me: Side, peer: Side, ply: nat)
    requires WF(cfg)
  { OwnerOf(cfg, ply) != me && OwnerOf(cfg, ply) != peer }

  // "The sync window": n against this side's length right after the merge.
  predicate AckTolOk(cfg: Config, r: RuleSet, me: Side, peer: Side, m: nat, n: nat)
    requires WF(cfg)
  {
    n == m ||
    (r.syncTol && n == m + 1 && Third(cfg, me, peer, m)) ||
    (r.syncTol && m > 0 && n == m - 1 && Third(cfg, me, peer, n))
  }

  function OnAck(cfg: Config, r: RuleSet, me: Side, peer: Side, hist: Hist, e: End, n: nat): Res
    requires WF(cfg) && (e.phase == Merged || e.phase == Playing)
  {
    if e.phase == Merged then
      if AckTolOk(cfg, r, me, peer, e.mergedLen, n) then Keep(hist, e.(phase := Playing, hiAck := n, ackQ := []))
      else if r.staleAckCloses then Res(hist, e.(phase := Gone, held := None), [], None, false, true)
      else Bad(hist, e, Protocol)
    else if e.ackQ != [] && n == e.ackQ[0] + 1 then
      Keep(hist, e.(ackQ := e.ackQ[1..], hiAck := if n > e.hiAck then n else e.hiAck))
    else if r.ackCopies && n <= e.hiAck then Keep(hist, e)
    else Bad(hist, e, Protocol)
  }

  // ---- MOVE ----

  // The table of "Moves and ACKs with two peers"; the first matching row decides.
  function OnMove(cfg: Config, r: RuleSet, me: Side, peer: Side, hist: Hist, e: End, ply: nat, en: Entry): Res
    requires WF(cfg) && e.phase == Playing
  {
    var L := |hist|;
    if r.dupRows && ply < L && OwnerOf(cfg, ply) == peer then
      if hist[ply] == en then Reply(hist, e, Ack(ply + 1))   // row 1
      else Bad(hist, e, Conflict)                            // row 2
    else if r.queueRow && e.ackQ != [] then Bad(hist, e, Protocol)   // row 3
    else if r.heldCopy && e.held == Some(Held(ply, en)) then Keep(hist, e)
    else if r.heldRow && ply == L + 1 && Third(cfg, me, peer, L) && OwnerOf(cfg, ply) == peer && e.held.None? then
      Keep(hist, e.(held := Some(Held(ply, en))))            // row 4
    else if ply != L then Bad(hist, e, WrongPly)             // row 5
    else if OwnerOf(cfg, L) != peer then Bad(hist, e, NotYourTurn)   // row 6
    else if !LevelOk(cfg, L, en.level) then Bad(hist, e, Protocol)   // row 7 and the codec's level check
    else if !cfg.legal(Moves(hist), en.move) then Bad(hist, e, IllegalMove) // row 8
    else Reply(hist + [en], e, Ack(L + 1))                   // row 10 (row 9 is a local store failure, not modelled)
  }

  // The held MOVE after this side's history grew: by a MOVE or a merge on another link.
  function Release(cfg: Config, me: Side, peer: Side, hist: Hist, e: End): Res
    requires WF(cfg)
  {
    if e.phase != Playing || e.held.None? then Keep(hist, e)
    else
      var h := e.held.v;
      var e' := e.(held := None);
      if h.ply < |hist| then
        if hist[h.ply] == h.e then Reply(hist, e', Ack(h.ply + 1)) else Bad(hist, e, Conflict)
      else if h.ply == |hist| then
        if OwnerOf(cfg, h.ply) != peer then Bad(hist, e, NotYourTurn)
        else if !LevelOk(cfg, h.ply, h.e.level) then Bad(hist, e, Protocol)
        else if !cfg.legal(Moves(hist), h.e.move) then Bad(hist, e, IllegalMove)
        else Reply(hist + [h.e], e', Ack(h.ply + 1))
      else Keep(hist, e)
  }

  // ---- RESIGN and LEAVE ----

  function OnResign(cfg: Config, r: RuleSet, hist: Hist, e: End, ply: nat): Res
    requires e.phase == Merged || e.phase == Playing
  {
    if ply + r.resignBack >= |hist| && ply <= |hist| + r.resignAhead then
      Res(hist, e.(phase := Gone, held := None), [], None, true, false)   // "The receiver drops a held move"
    else Bad(hist, e, Protocol)
  }

  // ---- one received message ----

  // The phase table of the P5 spec, "Session protocol", with HELP and LINKED left out.
  function Receive(cfg: Config, r: RuleSet, me: Side, peer: Side, hist: Hist, e: End, m: Msg): Res
    requires WF(cfg) && InSession(e.phase)
  {
    match m
    case Sync(h) => OnSync(cfg, r, me, peer, hist, e, h)
    case Ack(n) => if e.phase == Opened then Bad(hist, e, Protocol) else OnAck(cfg, r, me, peer, hist, e, n)
    case MoveMsg(p, en) => if e.phase != Playing then Bad(hist, e, Protocol) else OnMove(cfg, r, me, peer, hist, e, p, en)
    case Resign(p) => if e.phase == Opened then Bad(hist, e, Protocol) else OnResign(cfg, r, hist, e, p)
  }

  // ---- what this side sends by itself ----

  // "From this side's SYNC on a session until the peer's ACK, this side makes no local move and no AI move."
  predicate MayMove(e: End) { e.phase != Opened && e.phase != Merged }

  // A local move or a move of the AI seat, after the store write: one MOVE on a playing link.
  function AfterLocal(e: End, ply: nat, en: Entry): (End, seq<Msg>) {
    if e.phase == Playing then (e.(ackQ := e.ackQ + [ply]), [MoveMsg(ply, en)]) else (e, [])
  }

  function Open(hist: Hist): (End, seq<Msg>) {
    (Fresh.(phase := Opened, sync := hist), [Sync(hist)])
  }

  // ---- the sync pause (owner decision of 2026-12-15) ----
  //
  // The sync window of a session ends the session when the peer's ACK does not come in time
  // (15,000 ms, P5 spec "Session protocol" step 5). The model has no time: the window is an
  // event "the window expired" that may happen whenever it is enabled (SessionPause in
  // Session.dfy). These predicates say when it is enabled.

  // Rule 9 of "Invitation with two guests": a side that has not started applies nothing, so it
  // holds a first SYNC that carries moves it lacks until its start (`#onSync`, "peer-ahead").
  predicate HoldsSync(started: bool, hist: Hist, e: End, m: Msg) {
    !started && e.phase == Opened && m.Sync? && IsPrefix(hist, m.h) && |hist| < |m.h|
  }

  // The peer end cannot see a hold. It pauses while its own SYNC carried more moves than the
  // peer's SYNC, the only case in which the peer can hold it (`#waitForPeerStart`).
  predicate PeerWaits(r: RuleSet, e: End) {
    r.syncPause && e.phase == Merged && |e.sync| > |e.peerSync|
  }

  // The sync window (15,000 ms) runs: this end is between its SYNC and the peer's ACK, and
  // neither pause applies. Without `syncPause` it runs also while this side holds a SYNC.
  predicate WindowRuns(r: RuleSet, e: End, holding: bool) {
    (e.phase == Opened || e.phase == Merged) && !(r.syncPause && holding) && !PeerWaits(r, e)
  }

  // The start window (300,000 ms) replaces the sync window at the peer end (the cap).
  predicate CapRuns(r: RuleSet, e: End) { PeerWaits(r, e) }

  // =====================================================================================
  // Node-local theorems. `m` is arbitrary: nothing is assumed about the peer.
  // =====================================================================================

  lemma ExtVerdictOk(cfg: Config, me: Side, hist: Hist, ext: Hist)
    requires WF(cfg) && Valid(cfg, hist) && ExtVerdict(cfg, me, hist, ext).None?
    ensures Valid(cfg, hist + ext)
    ensures forall q :: |hist| <= q < |hist| + |ext| ==> OwnerOf(cfg, q) != me
    decreases |ext|
  {
    if ext == [] {
      assert hist + ext == hist;
    } else {
      ValidAppend(cfg, hist, ext[0]);
      ExtVerdictOk(cfg, me, hist + [ext[0]], ext[1..]);
      assert hist + [ext[0]] + ext[1..] == hist + ext;
    }
  }

  // The converse: an extension that is valid and holds no move of a local seat passes.
  lemma ExtVerdictComplete(cfg: Config, me: Side, hist: Hist, ext: Hist)
    requires WF(cfg) && Valid(cfg, hist + ext)
    requires forall q :: |hist| <= q < |hist| + |ext| ==> OwnerOf(cfg, q) != me
    ensures ExtVerdict(cfg, me, hist, ext).None?
    decreases |ext|
  {
    if ext != [] {
      var g := hist + ext;
      assert g[..|hist|] == hist;
      assert g[|hist|] == ext[0];
      assert EntryOk(cfg, g[..|hist|], g[|hist|]);
      assert hist + [ext[0]] + ext[1..] == g;
      ExtVerdictComplete(cfg, me, hist + [ext[0]], ext[1..]);
    }
  }

  lemma MergeSound(cfg: Config, me: Side, hist: Hist, peer: Hist)
    requires WF(cfg) && Valid(cfg, hist)
    ensures var m := Merge(cfg, me, hist, peer);
      Valid(cfg, m.hist) && IsPrefix(hist, m.hist) &&
      (m.bad.Some? ==> m.hist == hist) &&
      (m.bad.None? ==> IsPrefix(peer, m.hist) && (m.hist == hist || m.hist == peer)) &&
      (forall q :: |hist| <= q < |m.hist| ==> OwnerOf(cfg, q) != me)
  {
    if !IsPrefix(peer, hist) && IsPrefix(hist, peer) {
      var ext := peer[|hist|..];
      assert hist + ext == peer;
      if ExtVerdict(cfg, me, hist, ext).None? { ExtVerdictOk(cfg, me, hist, ext); }
    }
  }

  // P2 (local part) and P4 (forward-only): whatever arrives, the history stays valid and only
  // grows; a stored move and its level never change.
  lemma ReceiveSound(cfg: Config, r: RuleSet, me: Side, peer: Side, hist: Hist, e: End, m: Msg)
    requires WF(cfg) && InSession(e.phase) && Valid(cfg, hist) && me != peer
    ensures var res := Receive(cfg, r, me, peer, hist, e, m);
      Valid(cfg, res.hist) && IsPrefix(hist, res.hist) &&
      // no message puts a move on a seat that this side owns
      (forall q :: |hist| <= q < |res.hist| ==> OwnerOf(cfg, q) != me) &&
      // a MOVE adds at most its own move, at the next ply, for a seat that is bound to this link
      (m.MoveMsg? ==> res.hist == hist || (res.hist == hist + [m.e] && m.ply == |hist| && OwnerOf(cfg, m.ply) == peer)) &&
      // a SYNC adds nothing or leaves exactly the peer's history
      (m.Sync? ==> res.hist == hist || res.hist == m.h) &&
      (m.Ack? || m.Resign? ==> res.hist == hist) &&
      (res.bad.Some? ==> res.hist == hist)
  {
    match m {
      case Sync(h) => MergeSound(cfg, me, hist, h);
      case Ack(n) =>
      case MoveMsg(p, en) =>
        if e.phase == Playing && Receive(cfg, r, me, peer, hist, e, m).hist != hist {
          ValidAppend(cfg, hist, en);
        }
      case Resign(p) =>
    }
  }

  lemma ReleaseSound(cfg: Config, me: Side, peer: Side, hist: Hist, e: End)
    requires WF(cfg) && Valid(cfg, hist)
    ensures var res := Release(cfg, me, peer, hist, e);
      Valid(cfg, res.hist) && IsPrefix(hist, res.hist) &&
      (res.hist == hist || (e.held.Some? && res.hist == hist + [e.held.v.e] && e.held.v.ply == |hist| && OwnerOf(cfg, |hist|) == peer))
  {
    var res := Release(cfg, me, peer, hist, e);
    if res.hist != hist { ValidAppend(cfg, hist, e.held.v.e); }
  }

  predicate Increasing(q: seq<nat>) { forall i, j :: 0 <= i < j < |q| ==> q[i] < q[j] }

  // P3 (local part, R13): a message that was accepted can arrive again at once. The copy is
  // not a violation, changes neither the history nor the link state, and a MOVE or SYNC gets
  // its ACK again. `held` excludes the one case in which the spec as written fails (F5).
  lemma CopyChangesNothing(cfg: Config, r: RuleSet, me: Side, peer: Side, hist: Hist, e: End, m: Msg)
    requires WF(cfg) && InSession(e.phase) && Valid(cfg, hist) && me != peer && Increasing(e.ackQ)
    requires r == SpecRules(cfg.kind) || r == FixedRules(cfg.kind)
    requires var r1 := Receive(cfg, r, me, peer, hist, e, m); r1.bad.None? && !r1.over && !r1.closed
    requires r == FixedRules(cfg.kind) || Receive(cfg, r, me, peer, hist, e, m).e.held == e.held
    ensures var r1 := Receive(cfg, r, me, peer, hist, e, m);
      var r2 := Receive(cfg, r, me, peer, r1.hist, r1.e, m);
      r2.bad.None? && !r2.over && !r2.closed && r2.hist == r1.hist && r2.e == r1.e &&
      (m.Sync? && e.phase == Opened ==> r2.out == r1.out) &&
      (m.MoveMsg? && r1.hist != hist ==> r2.out == r1.out) &&
      (m.Ack? ==> r2.out == [])
  {
    var r1 := Receive(cfg, r, me, peer, hist, e, m);
    match m {
      case Sync(h) => MergeSound(cfg, me, hist, h);
      case Ack(n) =>
      case MoveMsg(p, en) =>
      case Resign(p) =>
    }
  }

  // Finding F5, node-local form: under the spec as written, a copy of a MOVE that this side
  // holds is refused with `wrong ply`, which ends the game with `desync`. R13 forbids that.
  lemma F5_CopyOfHeldMoveIsRefused(cfg: Config, me: Side, peer: Side, hist: Hist, e: End, en: Entry)
    requires WF(cfg) && cfg.kind == Mesh && me != peer && e.phase == Playing && e.ackQ == [] && e.held.None?
    requires Third(cfg, me, peer, |hist|) && OwnerOf(cfg, |hist| + 1) == peer
    ensures var m := MoveMsg(|hist| + 1, en);
      var r1 := Receive(cfg, SpecRules(Mesh), me, peer, hist, e, m);
      r1.bad.None? && r1.e.held == Some(Held(|hist| + 1, en)) &&
      Receive(cfg, SpecRules(Mesh), me, peer, r1.hist, r1.e, m).bad == Some(WrongPly) &&
      Receive(cfg, FixedRules(Mesh), me, peer, r1.hist, r1.e, m) == Keep(r1.hist, r1.e)
  {}
}
