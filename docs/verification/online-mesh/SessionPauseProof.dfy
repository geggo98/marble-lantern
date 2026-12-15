// SessionPauseProof.dfy: the results about the sync pause (model: module SessionPause in
// Session.dfy; the predicates HoldsSync, PeerWaits, WindowRuns and CapRuns in Node.dfy).
//
//   PNextIsNext            every step of the layer is a step of Session.Next, or leaves the
//                          session state as it is
//   PReach                 in every reachable state: the invariant of SessionRow3.dfy (Inv3) and
//                          the pause invariant PInv
//   NoFalseDesyncPause     no honest side finds a violation, with `PauseRules` and with `FixedRules`
//   PauseA_NoWindowCloseWhileHeld   (a) while a side holds the peer's SYNC, no sync window ends
//                          the session, except at the peer end while the holder's SYNC is still
//                          on its way to it
//   PauseB_WindowStillCloses        (b) an end in its sync window that holds nothing keeps a timer
//                          that ends the session; at most one end holds; no deadlock
//   PauseC_P7              (c) the P7 facts of SessionTheorems.dfy in every reachable state
//   PauseRun               a run that reaches a hold, starts and plays: under `PauseRules` both
//                          windows stand still in the held state, under `FixedRules` both may end
//                          the session (the case that the review of 2026-12-15 measured)
//
// Time is not modelled: a timer is an event that may happen at any time while it is enabled
// (LEDGER.md, row A16).

include "SessionRow3.dfy"

module SessionPauseProof {
  import opened Rules
  import opened Node
  import opened Session
  import opened SessionInv
  import opened SessionProof
  import opened SessionDeliver
  import opened SessionTheorems
  import opened SessionRow3
  import opened SessionPause

  // ---- the layer refines Session.Next ----

  lemma PFlipFlip(p: PS)
    ensures PFlip(PFlip(p)) == p
  {}

  lemma NextFlip(c: Ctx, s: S, t: S)
    requires CtxOk(c) && Next(FlipC(c), Flip(s), t)
    ensures Next(c, s, Flip(t))
  {
    FlipFlip(c, s);
    var f := FlipC(c);
    var st: Step :| (Enabled(f, Flip(s), st) && t == Do(f, Flip(s), st)) ||
                    (Enabled(FlipC(f), Flip(Flip(s)), st) && t == Flip(Do(FlipC(f), Flip(Flip(s)), st)));
    if Enabled(f, Flip(s), st) && t == Do(f, Flip(s), st) {
      assert Enabled(FlipC(c), Flip(s), st) && Flip(t) == Flip(Do(FlipC(c), Flip(s), st));
    } else {
      FlipFlip(c, Do(c, s, st));
      assert Enabled(c, s, st) && Flip(t) == Do(c, s, st);
    }
  }

  lemma PStepA(c: Ctx, p: PS, st: PStep)
    requires CtxOk(c) && PEnabled(c, p, st)
    ensures PDo(c, p, st).s == p.s || Next(c, p.s, PDo(c, p, st).s)
  {
    match st {
      case Old(o) => assert Enabled(c, p.s, o) && PDo(c, p, st).s == Do(c, p.s, o);
      case PHold =>
      case PStart =>
      case PExpire => assert Enabled(c, p.s, SLeave) && PDo(c, p, st).s == Do(c, p.s, SLeave);
      case PCapExpire => assert Enabled(c, p.s, SLeave) && PDo(c, p, st).s == Do(c, p.s, SLeave);
    }
  }

  lemma PNextIsNext(c: Ctx, p: PS, p': PS)
    requires CtxOk(c) && PNext(c, p, p')
    ensures p'.s == p.s || Next(c, p.s, p'.s)
  {
    var st: PStep :| (PEnabled(c, p, st) && p' == PDo(c, p, st)) ||
                     (PEnabled(FlipC(c), PFlip(p), st) && p' == PFlip(PDo(FlipC(c), PFlip(p), st)));
    if PEnabled(c, p, st) && p' == PDo(c, p, st) {
      PStepA(c, p, st);
    } else {
      var f := FlipC(c); var q := PFlip(p);
      PStepA(f, q, st);
      var q' := PDo(f, q, st);
      assert p'.s == Flip(q'.s);
      if q'.s == q.s {
        FlipFlip(c, p.s);
      } else {
        NextFlip(c, p.s, q'.s);
      }
    }
  }

  // ---- the pause invariant ----

  // Per side: a side that has not started has applied nothing since it opened its session, and
  // it holds only a first SYNC at the head of its queue that carries moves it lacks.
  ghost predicate PInvSide(c: Ctx, p: PS)
    requires CtxOk(c)
  {
    (!p.pa.started && p.s.a.e.phase != Closed ==> p.s.a.hist == p.s.a.e.sync) &&
    (p.pa.holding ==> !p.pa.started && p.s.ba != [] && HoldsSync(false, p.s.a.hist, p.s.a.e, p.s.ba[0].m))
  }

  ghost predicate PInv(c: Ctx, p: PS)
    requires CtxOk(c)
  { PInvSide(c, p) && PInvSide(FlipC(c), PFlip(p)) }

  // A side that has not started and handles a message that neither waits nor is held keeps its
  // history and the history of its SYNC.
  lemma StartingReceiveKeeps(c: Ctx, hist: Hist, e: End, m: Msg)
    requires CtxOk(c) && InSession(e.phase) && !m.MoveMsg? && !HoldsSync(false, hist, e, m)
    ensures var res := Receive(c.cfg, c.r, c.x, c.y, hist, e, m); res.hist == hist && res.e.sync == e.sync
  {
    match m {
      case Sync(h) =>
        if e.phase == Opened && !IsPrefix(h, hist) && IsPrefix(hist, h) {
          if |hist| == |h| { assert h[..|h|] == h; assert IsPrefix(h, hist); }
          assert |hist| < |h|;
          assert false;
        }
      case Ack(n) =>
      case Resign(q) =>
    }
  }

  // A step of side a changes nothing of side b and only appends to the queue from a to b.
  lemma AStepFrame(c: Ctx, s: S, o: Step)
    requires CtxOk(c) && Enabled(c, s, o)
    ensures var s' := Do(c, s, o); s'.b == s.b && |s.ab| <= |s'.ab| && s'.ab[..|s.ab|] == s.ab
  {}

  lemma PStepOwn(c: Ctx, p: PS, st: PStep)
    requires CtxOk(c) && PInv(c, p) && PEnabled(c, p, st)
    ensures PInvSide(c, PDo(c, p, st))
  {
    var s := p.s;
    var p' := PDo(c, p, st);
    match st {
      case Old(o) =>
        match o {
          case SDeliver =>
            if !p.pa.started { StartingReceiveKeeps(c, s.a.hist, s.a.e, s.ba[0].m); }
          case _ =>
        }
      case PHold =>
      case PStart =>
      case PExpire =>
      case PCapExpire =>
    }
  }

  lemma PStepOther(c: Ctx, p: PS, st: PStep)
    requires CtxOk(c) && PInv(c, p) && PEnabled(c, p, st)
    ensures PInvSide(FlipC(c), PFlip(PDo(c, p, st)))
  {
    var s := p.s;
    var p' := PDo(c, p, st);
    match st {
      case Old(o) =>
        AStepFrame(c, s, o);
        if s.ab != [] { assert p'.s.ab[0] == p'.s.ab[..|s.ab|][0] == s.ab[0]; }
      case PHold =>
      case PStart =>
      case PExpire =>
      case PCapExpire =>
    }
  }

  lemma PStepInv(c: Ctx, p: PS, st: PStep)
    requires CtxOk(c) && PInv(c, p) && PEnabled(c, p, st)
    ensures PInv(c, PDo(c, p, st))
  {
    PStepOwn(c, p, st);
    PStepOther(c, p, st);
  }

  lemma PInvFlip(c: Ctx, p: PS)
    requires CtxOk(c) && PInv(c, p)
    ensures PInv(FlipC(c), PFlip(p))
  {
    PFlipFlip(p); FlipFlip(c, p.s);
  }

  lemma PNextInv(c: Ctx, p: PS, p': PS)
    requires CtxOk(c) && RulesOk(c) && Inv3(c, p.s) && PInv(c, p) && PNext(c, p, p')
    ensures Inv3(c, p'.s) && PInv(c, p')
  {
    PNextIsNext(c, p, p');
    if p'.s != p.s { NextInv3(c, p.s, p'.s); }
    var st: PStep :| (PEnabled(c, p, st) && p' == PDo(c, p, st)) ||
                     (PEnabled(FlipC(c), PFlip(p), st) && p' == PFlip(PDo(FlipC(c), PFlip(p), st)));
    if PEnabled(c, p, st) && p' == PDo(c, p, st) {
      PStepInv(c, p, st);
    } else {
      var f := FlipC(c); var q := PFlip(p);
      PInvFlip(c, p);
      PStepInv(f, q, st);
      var q' := PDo(f, q, st);
      PInvFlip(f, q');
      PFlipFlip(p); FlipFlip(c, p.s);
      assert FlipC(f) == c;
    }
  }

  lemma PInitInv(c: Ctx, p: PS)
    requires CtxOk(c) && PInit(c, p)
    ensures Inv3(c, p.s) && PInv(c, p)
  {
    InitInv3(c, p.s);
  }

  // In every reachable state of the layer, for runs of any length.
  lemma PReach(c: Ctx, tr: seq<PS>)
    requires CtxOk(c) && RulesOk(c) && PRun(c, tr)
    ensures forall i :: 0 <= i < |tr| ==> Inv3(c, tr[i].s) && PInv(c, tr[i])
  {
    PInitInv(c, tr[0]);
    var k := 0;
    while k < |tr| - 1
      invariant 0 <= k < |tr|
      invariant forall i :: 0 <= i <= k ==> Inv3(c, tr[i].s) && PInv(c, tr[i])
    {
      PNextInv(c, tr[k], tr[k + 1]);
      k := k + 1;
    }
  }

  lemma PauseRulesOk(cfg: Config, x: Side, y: Side)
    requires CtxOk(Ctx(cfg, PauseRules(cfg.kind), x, y))
    ensures RulesOk(Ctx(cfg, PauseRules(cfg.kind), x, y)) && PauseRules(cfg.kind).syncPause
  {}

  // No honest side ever finds a violation in a run of the layer, of any length: the hold of rule
  // 9 and the pause add no `desync`. It holds with the pause (`PauseRules`) and without it
  // (`FixedRules`), in every kind of game.
  lemma NoFalseDesyncPause(cfg: Config, r: RuleSet, x: Side, y: Side, tr: seq<PS>)
    requires r == PauseRules(cfg.kind) || r == FixedRules(cfg.kind)
    requires CtxOk(Ctx(cfg, r, x, y)) && PRun(Ctx(cfg, r, x, y), tr)
    ensures forall i :: 0 <= i < |tr| ==> !tr[i].s.bad && Inv(Ctx(cfg, r, x, y), tr[i].s) && PInv(Ctx(cfg, r, x, y), tr[i])
  {
    var c := Ctx(cfg, r, x, y);
    if r == PauseRules(cfg.kind) { PauseRulesOk(cfg, x, y); } else { FixedRulesOk(cfg, x, y); }
    PReach(c, tr);
    forall i | 0 <= i < |tr| ensures !tr[i].s.bad { reveal Base(); }
  }

  // ---- (a) no window ends the session while a side legitimately holds ----

  // What a hold of side b says about the state: b holds a's first SYNC, which carries more
  // moves than b's own SYNC; b has not merged, so a does not play yet.
  lemma HoldFacts(c: Ctx, p: PS)
    requires CtxOk(c) && Inv(c, p.s) && PInv(c, p) && p.pb.holding
    ensures var s := p.s;
      s.ab != [] && s.ab[0].m == Sync(s.a.e.sync) && s.a.e.phase != Closed &&
      s.b.e.phase == Opened && !s.b.e.merged && !p.pb.started &&
      s.b.hist == s.b.e.sync && IsPrefix(s.b.e.sync, s.a.e.sync) && |s.b.e.sync| < |s.a.e.sync| &&
      s.a.e.phase != Playing &&
      (s.a.e.merged ==> s.a.e.peerSync == s.b.e.sync)
  {
    reveal Base(); reveal Chan();
    var s := p.s;
    assert Base(c, s) && Base(FlipC(c), Flip(s)) && Chan(c, s);
    assert PktOk(c, s, s.ab[0]);
  }

  // (a) While side b holds a's SYNC (b has not started, and the SYNC carries moves that b
  // lacks), the sync window does not end the session: b's window stands still, and a's window
  // stands still as soon as a has read b's SYNC, because a's SYNC carried more moves than b's.
  // Before that, b's SYNC is still on its way to a: b sent it when its session opened, before it
  // held anything. That is the one case in which a's window still runs; how long it lasts is a
  // question of time (LEDGER.md, row A16). No honest side has found a violation.
  lemma PauseA_NoWindowCloseWhileHeld(c: Ctx, p: PS)
    requires CtxOk(c) && c.r.syncPause && Inv(c, p.s) && PInv(c, p) && p.pb.holding
    ensures !PEnabled(FlipC(c), PFlip(p), PExpire) && !PEnabled(FlipC(c), PFlip(p), PCapExpire)
    ensures p.s.a.e.phase == Merged ==> PeerWaits(c.r, p.s.a.e) && !PEnabled(c, p, PExpire)
    ensures p.s.a.e.phase == Opened ==> p.s.ba != [] && p.s.ba[0].m == Sync(p.s.b.e.sync)
    ensures p.s.a.e.phase != Closed && p.s.a.e.phase != Playing
    ensures !p.s.bad
  {
    HoldFacts(c, p);
    reveal Base(); reveal Chan();
    var s := p.s;
    assert Base(c, s) && Chan(FlipC(c), Flip(s));
    assert ChanFirst(FlipC(c), Flip(s));
  }

  // ---- (b) where no side holds, a window still ends the session ----

  // An end in its sync window that holds nothing has a timer that ends the session: the sync
  // window, or under the pause the start window that replaces it at the peer end.
  lemma TimerAt(c: Ctx, p: PS)
    requires CtxOk(c)
    ensures (p.s.a.e.phase == Opened || p.s.a.e.phase == Merged) && !p.pa.holding ==>
              PEnabled(c, p, PExpire) || PEnabled(c, p, PCapExpire)
    ensures (p.s.a.e.phase == Opened || (p.s.a.e.phase == Merged && |p.s.a.e.sync| <= |p.s.a.e.peerSync|)) && !p.pa.holding ==>
              PEnabled(c, p, PExpire)
    ensures !c.r.syncPause && (p.s.a.e.phase == Opened || p.s.a.e.phase == Merged) ==> PEnabled(c, p, PExpire)
  {}

  lemma InvFlip(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s)
    ensures Inv(FlipC(c), Flip(s))
  {
    FlipFlip(c, s);
  }

  // (b) In every state that satisfies the invariants:
  //   - an end in its sync window that holds nothing has a timer that ends the session, and it
  //     is the sync window of the P5 spec itself unless this end's SYNC carried more moves than
  //     the peer's SYNC (then the start window replaces it);
  //   - without the pause, the sync window runs from SYNC to ACK, also while this side holds;
  //   - at most one end holds;
  //   - while b holds, a is still in its sync window or has left the session;
  //   - no deadlock: while both ends are in the session and one of them waits for an ACK, a timer
  //     of one end can end the session; and leaving the session stays possible at any time.
  lemma PauseB_WindowStillCloses(c: Ctx, p: PS)
    requires CtxOk(c) && Inv(c, p.s) && PInv(c, p)
    ensures (p.s.a.e.phase == Opened || p.s.a.e.phase == Merged) && !p.pa.holding ==>
              PEnabled(c, p, PExpire) || PEnabled(c, p, PCapExpire)
    ensures (p.s.a.e.phase == Opened || (p.s.a.e.phase == Merged && |p.s.a.e.sync| <= |p.s.a.e.peerSync|)) && !p.pa.holding ==>
              PEnabled(c, p, PExpire)
    ensures !c.r.syncPause && (p.s.a.e.phase == Opened || p.s.a.e.phase == Merged) ==> PEnabled(c, p, PExpire)
    ensures !(p.pa.holding && p.pb.holding)
    ensures p.pb.holding && InSession(p.s.a.e.phase) ==>
              (p.s.a.e.phase == Opened || p.s.a.e.phase == Merged) && !p.pa.holding
    ensures InSession(p.s.a.e.phase) && InSession(p.s.b.e.phase) &&
            (p.s.a.e.phase != Playing || p.s.b.e.phase != Playing) ==>
              PEnabled(c, p, PExpire) || PEnabled(c, p, PCapExpire) ||
              PEnabled(FlipC(c), PFlip(p), PExpire) || PEnabled(FlipC(c), PFlip(p), PCapExpire)
    ensures InSession(p.s.a.e.phase) ==> PEnabled(c, p, Old(SLeave))
  {
    var f := FlipC(c); var q := PFlip(p);
    InvFlip(c, p.s); PInvFlip(c, p);
    TimerAt(c, p); TimerAt(f, q);
    if p.pb.holding { HoldFacts(c, p); }
    if p.pa.holding { HoldFacts(f, q); }
  }

  // ---- (c) P7 in every reachable state of the layer ----

  // (c) The P7 facts of SessionTheorems.dfy hold in every reachable state of the layer, with or
  // without the pause: the ACK check of the sync window accepts the ACK of an honest peer that
  // was in the session when this side merged, and never above the peer's length; an ACK while
  // playing is the ACK of the oldest waiting MOVE or a copy; and from its SYNC to the peer's
  // ACK this side makes no move, also while its window stands still.
  lemma PauseC_P7(c: Ctx, tr: seq<PS>, i: nat)
    requires CtxOk(c) && RulesOk(c) && PRun(c, tr) && i < |tr|
    ensures Inv(c, tr[i].s)
    ensures var s := tr[i].s;
      CanDeliver(s) && s.a.e.phase == Merged && s.ba[0].m.Ack? && s.a.clean ==>
        AckTolOk(c.cfg, SpecRules(c.cfg.kind), c.x, c.y, s.a.e.mergedLen, s.ba[0].m.n) &&
        s.ba[0].m.n <= |s.b.hist| && (c.cfg.kind != Mesh ==> s.ba[0].m.n == s.a.e.mergedLen)
    ensures var s := tr[i].s;
      CanDeliver(s) && s.a.e.phase == Playing && s.ba[0].m.Ack? ==>
        ((s.a.e.ackQ != [] && s.ba[0].m.n == s.a.e.ackQ[0] + 1) || s.ba[0].m.n <= s.a.e.hiAck) &&
        s.ba[0].m.n <= |s.b.hist|
    ensures var s := tr[i].s;
      s.a.e.phase == Opened || s.a.e.phase == Merged ==>
        NoOwn(c.cfg, c.x, |s.a.e.sync|, |s.G|) && forall en :: !PEnabled(c, tr[i], Old(SLocal(en)))
  {
    PReach(c, tr);
    var s := tr[i].s;
    if CanDeliver(s) && s.a.e.phase == Merged && s.ba[0].m.Ack? && s.a.clean { P7_SyncWindow(c, s); }
    if CanDeliver(s) && s.a.e.phase == Playing && s.ba[0].m.Ack? { P7_AckQueue(c, s); }
    reveal Base();
  }

  // ---- a run: the hold is reachable, and the pause decides the timers ----

  function PStA(c: Ctx, p: PS, st: PStep): PS
    requires CtxOk(c) && PEnabled(c, p, st)
  { PDo(c, p, st) }

  function PStB(c: Ctx, p: PS, st: PStep): PS
    requires CtxOk(c) && PEnabled(FlipC(c), PFlip(p), st)
  { PFlip(PDo(FlipC(c), PFlip(p), st)) }

  lemma PRunExtend(c: Ctx, tr: seq<PS>, p': PS)
    requires CtxOk(c) && PRun(c, tr) && PNext(c, tr[|tr| - 1], p')
    ensures PRun(c, tr + [p'])
  {
    var tr' := tr + [p'];
    forall i | 0 <= i < |tr'| - 1 ensures PNext(c, tr'[i], tr'[i + 1]) {
      if i < |tr| - 1 { assert tr'[i] == tr[i] && tr'[i + 1] == tr[i + 1]; }
    }
  }

  lemma IsPNextA(c: Ctx, p: PS, st: PStep)
    requires CtxOk(c) && PEnabled(c, p, st)
    ensures PNext(c, p, PStA(c, p, st))
  {}

  lemma IsPNextB(c: Ctx, p: PS, st: PStep)
    requires CtxOk(c) && PEnabled(FlipC(c), PFlip(p), st)
    ensures PNext(c, p, PStB(c, p, st))
  {}

  // Seats: side a (0) moves at ply 0, the third side (2) at ply 1, side b (1) at ply 2.
  // a has started and played ply 0; b has not started (a LINKED is missing), its history is empty.
  //   1. a and b open a session; a's SYNC carries ply 0, b's SYNC carries nothing.
  //   2. b reads a's SYNC and holds it (rule 9).
  //   3. a reads b's SYNC, merges it and sends its ACK. State k: b holds, a waits for b's ACK.
  //      With `PauseRules` neither sync window may end the session there, and a's start window
  //      may. With `FixedRules` both sync windows may end it: the case that the review measured,
  //      a new session of the pair every 20,000 ms.
  //   4. b starts, merges a's SYNC, and both ends play with the same history.
  lemma PauseRun(cfg: Config, r: RuleSet, e0: Entry) returns (tr: seq<PS>, k: nat)
    requires WF(cfg) && cfg.kind == Mesh && cfg.owner == [0, 2, 1] && Valid(cfg, [e0])
    requires r == PauseRules(Mesh) || r == FixedRules(Mesh)
    ensures var c := Ctx(cfg, r, 0, 1);
      PRun(c, tr) && k < |tr| && tr[k].pb.holding && tr[k].s.a.e.phase == Merged &&
      (r == PauseRules(Mesh) ==>
         !PEnabled(c, tr[k], PExpire) && !PEnabled(FlipC(c), PFlip(tr[k]), PExpire) && PEnabled(c, tr[k], PCapExpire)) &&
      (r == FixedRules(Mesh) ==>
         PEnabled(c, tr[k], PExpire) && PEnabled(FlipC(c), PFlip(tr[k]), PExpire)) &&
      tr[|tr| - 1].s.a.e.phase == Playing && tr[|tr| - 1].s.b.e.phase == Playing &&
      tr[|tr| - 1].s.a.hist == [e0] && tr[|tr| - 1].s.b.hist == [e0] && !tr[|tr| - 1].s.bad
  {
    var c := Ctx(cfg, r, 0, 1);
    assert EntryOk(cfg, [][..0], [e0][0]);
    assert [e0][..0] == [];
    var s0 := S([e0], NodeS([e0], Fresh, false, {}, false), NodeS([], Fresh, false, {}, false), [], [], false);
    var p0 := PS(s0, PNode(true, false), PNode(false, false));
    assert OwnerOf(cfg, 0) == 0;
    assert PInit(c, p0);
    tr := [p0];
    PkFacts(Sync([e0])); PkFacts(Sync([])); PkFacts(Ack(1));
    // 1
    var p1 := PStA(c, p0, Old(SOpen));
    IsPNextA(c, p0, Old(SOpen)); PRunExtend(c, tr, p1); tr := tr + [p1];
    assert p1.s.ab == [Pkt(Sync([e0]), true)] && p1.s.a.e.phase == Opened && p1.s.a.e.sync == [e0];
    var p2 := PStB(c, p1, Old(SOpen));
    IsPNextB(c, p1, Old(SOpen)); PRunExtend(c, tr, p2); tr := tr + [p2];
    assert p2.s.ba == [Pkt(Sync([]), true)] && p2.s.b.e.phase == Opened && p2.s.b.e.sync == [];
    // 2
    assert IsPrefix([], [e0]);
    assert HoldsSync(false, [], p2.s.b.e, Sync([e0]));
    var p3 := PStB(c, p2, PHold);
    IsPNextB(c, p2, PHold); PRunExtend(c, tr, p3); tr := tr + [p3];
    assert p3.pb.holding && p3.s == p2.s;
    // 3
    assert Merge(cfg, 0, [e0], []) == MergeRes([e0], None);
    var p4 := PStA(c, p3, Old(SDeliver));
    IsPNextA(c, p3, Old(SDeliver)); PRunExtend(c, tr, p4); tr := tr + [p4];
    assert p4.s.a.e == End(Merged, [e0], [], true, 1, [], 0, None);
    assert p4.s.ab == [Pkt(Sync([e0]), true), Pkt(Ack(1), true)] && p4.s.ba == [];
    assert p4.pb.holding && p4.s.b.e.phase == Opened && !p4.s.bad;
    k := |tr| - 1;
    // 4
    var p5 := PStB(c, p4, PStart);
    IsPNextB(c, p4, PStart); PRunExtend(c, tr, p5); tr := tr + [p5];
    assert p5.s == p4.s && p5.pb == PNode(true, false);
    assert ExtVerdict(cfg, 1, [e0], []) == None;
    assert ExtVerdict(cfg, 1, [], [e0]) == None;
    assert Merge(cfg, 1, [], [e0]) == MergeRes([e0], None);
    var p6 := PStB(c, p5, Old(SDeliver));
    IsPNextB(c, p5, Old(SDeliver)); PRunExtend(c, tr, p6); tr := tr + [p6];
    assert p6.s.b.hist == [e0] && p6.s.b.e == End(Merged, [], [e0], true, 1, [], 0, None);
    assert p6.s.ab == [Pkt(Ack(1), true)] && p6.s.ba == [Pkt(Ack(1), true)] && !p6.s.bad;
    var p7 := PStB(c, p6, Old(SDeliver));
    IsPNextB(c, p6, Old(SDeliver)); PRunExtend(c, tr, p7); tr := tr + [p7];
    assert p7.s.b.e.phase == Playing && p7.s.ab == [] && !p7.s.bad;
    var p8 := PStA(c, p7, Old(SDeliver));
    IsPNextA(c, p7, Old(SDeliver)); PRunExtend(c, tr, p8); tr := tr + [p8];
    assert p8.s.a.e.phase == Playing && p8.s.ba == [] && !p8.s.bad;
  }

  function AnyLegal(): (seq<Move>, Move) -> bool { (h: seq<Move>, m: Move) => true }

  // The preconditions of PauseRun can be met, for both rule sets. The held state of the run
  // meets the preconditions of (a), so (a) does not hold merely because no state meets them.
  lemma PauseRunExists()
  {
    var e0 := Entry(1, 0);
    var cfg := Config(Mesh, [0, 2, 1], -1, 0, AnyLegal());
    assert Valid(cfg, [e0]) by { assert [e0][..0] == []; }
    var t1, k1 := PauseRun(cfg, PauseRules(Mesh), e0);
    var t2, k2 := PauseRun(cfg, FixedRules(Mesh), e0);
    assert t1[k1].pb.holding && t2[k2].pb.holding;
    var c1 := Ctx(cfg, PauseRules(Mesh), 0, 1);
    PauseRulesOk(cfg, 0, 1);
    PReach(c1, t1);
    PauseA_NoWindowCloseWhileHeld(c1, t1[k1]);
  }
}
