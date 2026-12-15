// SessionTheorems.dfy: the results about one session (model: Session.dfy).
//
//   NextInv, ReachInv   the invariant holds in every reachable state, for runs of any length
//   NoFalseDesync       no honest side ever finds a violation
//   P7_SyncWindow       the ACK check of the sync window (see also AckWindow in SessionDeliver.dfy)
//   P7_AckQueue         every ACK that arrives while playing is the ACK of the oldest waiting
//                       MOVE or a copy
//   ResignTolerance     the ply of an honest RESIGN or LEAVE is within the tolerance
//   P1_Settled          two playing ends with nothing in flight agree, up to one third-seat ply
//
// Rule set of this file: `Proved(c)`, which is `RulesOk(c)` with row 3 of the MOVE table ("the
// ACK queue of this link is not empty") off. SessionRow3.dfy lifts that restriction: it proves
// that the row never fires in a game with one link and so reaches `FixedRules` of every kind
// (lemma NoFalseDesyncFixedRules). In a mesh the row is wrong (finding F2) and stays off.

include "SessionDeliver.dfy"

module SessionTheorems {
  import opened Rules
  import opened Node
  import opened Session
  import opened SessionInv
  import opened SessionProof
  import opened SessionSteps
  import opened SessionDeliver

  ghost predicate Proved(c: Ctx)
    requires CtxOk(c)
  { RulesOk(c) && !c.r.queueRow }

  lemma FixedRulesAreProved(cfg: Config, x: Side, y: Side)
    requires CtxOk(Ctx(cfg, FixedRules(cfg.kind), x, y))
    ensures Proved(Ctx(cfg, FixedRules(cfg.kind).(queueRow := false), x, y))
    ensures cfg.kind == Mesh ==> Proved(Ctx(cfg, FixedRules(cfg.kind), x, y))
  {}

  lemma DeliverInv(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && RulesOk(c) && RowThreeOk(c, s)
    ensures Inv(c, DeliverA(c, s))
  {
    HeadFacts(c, s);
    match s.ba[0].m {
      case Sync(h) =>
        if s.a.e.phase == Opened { SyncOpenB(c, s); SyncOpenC(c, s); SyncOpenQ(c, s); }
        else { SyncCopyInv(c, s); }
      case Ack(n) =>
        if s.a.e.phase == Merged { AckMergedInv(c, s); } else { AckPlayingInv(c, s); }
      case MoveMsg(p, en) => MoveInv(c, s);
      case Resign(r) => ResignRecvInv(c, s);
    }
  }

  lemma StepInv(c: Ctx, s: S, st: Step)
    requires CtxOk(c) && Inv(c, s) && RulesOk(c) && Enabled(c, s, st)
    requires st.SDeliver? ==> RowThreeOk(c, s)
    ensures Inv(c, Do(c, s, st))
  {
    match st {
      case SOpen => OpenB(c, s); OpenC(c, s); OpenQ(c, s);
      case SLocal(en) => LocalInv(c, s, en);
      case SThird(en) => ThirdB(c, s, en); ThirdC(c, s, en); ThirdQ(c, s, en);
      case SAdvance => AdvanceInv(c, s);
      case SDeliver => DeliverInv(c, s);
      case SLeave => LeaveB(c, s); LeaveC(c, s); LeaveQ(c, s);
      case SResendMove(q) => ResendMoveInv(c, s, q);
      case SResendSync => ResendSyncInv(c, s);
      case SResendAck(n) => ResendAckInv(c, s, n);
      case SResign => ResignInv(c, s);
    }
  }

  lemma FlipFlip(c: Ctx, s: S)
    ensures Flip(Flip(s)) == s && FlipC(FlipC(c)) == c
  {}

  // The invariant is inductive.
  lemma NextInv(c: Ctx, s: S, s': S)
    requires CtxOk(c) && Inv(c, s) && Proved(c) && Next(c, s, s')
    ensures Inv(c, s')
  {
    var st: Step :| (Enabled(c, s, st) && s' == Do(c, s, st)) ||
                    (Enabled(FlipC(c), Flip(s), st) && s' == Flip(Do(FlipC(c), Flip(s), st)));
    if Enabled(c, s, st) && s' == Do(c, s, st) {
      StepInv(c, s, st);
    } else {
      var f := FlipC(c); var t := Flip(s);
      FlipFlip(c, s);
      assert Inv(f, t);
      StepInv(f, t, st);
      var t' := Do(f, t, st);
      FlipFlip(f, t');
      assert Inv(c, Flip(t'));
    }
  }

  // A run: a finite list of states, each a step after the one before. Any length.
  ghost predicate Run(c: Ctx, tr: seq<S>)
    requires CtxOk(c)
  {
    |tr| > 0 && Init(c, tr[0]) && forall i :: 0 <= i < |tr| - 1 ==> Next(c, tr[i], tr[i + 1])
  }

  lemma ReachInv(c: Ctx, tr: seq<S>)
    requires CtxOk(c) && Proved(c) && Run(c, tr)
    ensures forall i :: 0 <= i < |tr| ==> Inv(c, tr[i])
  {
    InitInv(c, tr[0]);
    var k := 0;
    while k < |tr| - 1
      invariant 0 <= k < |tr|
      invariant forall i :: 0 <= i <= k ==> Inv(c, tr[i])
    {
      NextInv(c, tr[k], tr[k + 1]);
      k := k + 1;
    }
  }

  // No honest side ever finds a violation, in a run of any length, with any drops, session
  // ends, copies and delays that the model allows.
  lemma NoFalseDesync(c: Ctx, tr: seq<S>)
    requires CtxOk(c) && Proved(c) && Run(c, tr)
    ensures forall i :: 0 <= i < |tr| ==> !tr[i].bad
  {
    ReachInv(c, tr);
    forall i | 0 <= i < |tr| ensures !tr[i].bad { reveal Base(); }
  }

  // P1 (reachable part): the two histories are always prefixes of the canonical list, so one
  // is a prefix of the other. P2: every move in them is legal at its ply.
  lemma P1_PrefixComparable(c: Ctx, tr: seq<S>, i: nat)
    requires CtxOk(c) && Proved(c) && Run(c, tr) && i < |tr|
    ensures IsPrefix(tr[i].a.hist, tr[i].G) && IsPrefix(tr[i].b.hist, tr[i].G) && Valid(c.cfg, tr[i].G)
    ensures IsPrefix(tr[i].a.hist, tr[i].b.hist) || IsPrefix(tr[i].b.hist, tr[i].a.hist)
    ensures Valid(c.cfg, tr[i].a.hist) && Valid(c.cfg, tr[i].b.hist)
  {
    ReachInv(c, tr);
    reveal Base();
    var s := tr[i];
    assert Base(c, s) && Base(FlipC(c), Flip(s));
    PrefixOfSame(s.a.hist, s.b.hist, s.G);
    PrefixOfSame(s.b.hist, s.a.hist, s.G);
    ValidPrefix(c.cfg, s.G, |s.a.hist|);
    ValidPrefix(c.cfg, s.G, |s.b.hist|);
    assert s.a.hist == s.G[..|s.a.hist|] && s.b.hist == s.G[..|s.b.hist|];
  }

  // P1 (settled): when both ends play and nothing is in flight or held on this link, each end
  // lacks at most one move, and only a move of the third side. Without a mesh the histories
  // are equal.
  lemma P1_Settled(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s)
    requires s.a.e.phase == Playing && s.b.e.phase == Playing && s.ab == [] && s.ba == []
    requires s.a.e.held.None? && s.b.e.held.None?
    ensures |s.G| <= |s.a.hist| + 1 && |s.G| <= |s.b.hist| + 1
    ensures |s.a.hist| < |s.G| ==> Third(c.cfg, c.x, c.y, |s.a.hist|)
    ensures |s.b.hist| < |s.G| ==> Third(c.cfg, c.x, c.y, |s.b.hist|)
    ensures c.cfg.kind != Mesh ==> s.a.hist == s.G && s.b.hist == s.G
    ensures IsPrefix(s.a.hist, s.b.hist) || IsPrefix(s.b.hist, s.a.hist)
  {
    reveal Base();
    var f := FlipC(c); var t := Flip(s);
    assert Base(c, s) && Base(f, t);
    ChanOpen(c, s); ChanOpen(f, t);
    assert forall q: nat :: !Wit(s, q, 0) && !Wit(t, q, 0);
    Lag(c, s.G, |s.a.hist|);
    Lag(c, s.G, |s.b.hist|);
    PrefixOfSame(s.a.hist, s.b.hist, s.G);
    PrefixOfSame(s.b.hist, s.a.hist, s.G);
  }

  // A stretch of plies without a move of x and without a move of y is at most one ply long.
  lemma Lag(c: Ctx, G: Hist, L: nat)
    requires CtxOk(c) && L <= |G|
    requires forall q: nat :: L <= q < |G| ==> OwnerOf(c.cfg, q) != c.x && OwnerOf(c.cfg, q) != c.y
    ensures |G| <= L + 1
    ensures c.cfg.kind != Mesh ==> |G| == L
  {
    if c.cfg.kind != Mesh {
      if L < |G| { TwoSides(c.cfg, L); }
    } else if |G| >= L + 2 {
      MeshRow(c.cfg, L);
    }
  }

  // P7, the ACK queue: an ACK that arrives while this side plays is the ACK of the oldest
  // waiting MOVE or a copy of an ACK that this side has accepted. It is never refused.
  lemma P7_AckQueue(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.a.e.phase == Playing && s.ba[0].m.Ack?
    ensures var n := s.ba[0].m.n; var e := s.a.e;
      (e.ackQ != [] && n == e.ackQ[0] + 1) || n <= e.hiAck
    // soundness: the peer holds at least n moves
    ensures s.ba[0].m.n <= |s.b.hist|
  {
    QueueOpen(c, s);
    var n := s.ba[0].m.n;
    assert AckVals(s.ba) == [n] + AckVals(s.ba[1..]);
    HeadFacts(c, s);
    reveal Base();
    assert Base(FlipC(c), Flip(s));
  }

  // P7, the sync window, as the spec states it (`SpecRules`): the check accepts the ACK of an
  // honest peer that had not left the session when this side merged.
  lemma P7_SyncWindow(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.a.e.phase == Merged && s.ba[0].m.Ack? && s.a.clean
    ensures AckTolOk(c.cfg, SpecRules(c.cfg.kind), c.x, c.y, s.a.e.mergedLen, s.ba[0].m.n)
    // soundness: the peer holds at least n moves, so its confirmed ply is not overstated
    ensures s.ba[0].m.n <= |s.b.hist|
    // without a mesh the tolerance is never used
    ensures c.cfg.kind != Mesh ==> s.ba[0].m.n == s.a.e.mergedLen
  {
    AckWindow(c, s);
    HeadFacts(c, s);
    reveal Base();
    assert Base(FlipC(c), Flip(s));
  }

  // RESIGN and LEAVE: the tolerance that an honest sender needs, per kind of game.
  lemma ResignTolerance(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.ba[0].m.Resign? && RulesOk(c)
    ensures var r := s.ba[0].m.ply; var L := |s.a.hist|;
      (c.cfg.kind == TwoPlayers ==> L - 1 <= r <= L) &&
      (c.cfg.kind == AiSeat ==> L - 2 <= r <= L) &&
      (c.cfg.kind == Mesh ==> L - 2 <= r <= L + 2)
  {
    ResignFacts(c, s);
  }

  // P5 on a link: a side in a session can always leave the session (the first half of
  // "Rebuild connection") and can always resign or leave the game; a side outside a session
  // can always open the next one (the second half). None of these steps waits for the peer.
  lemma P5_LinkActions(c: Ctx, s: S)
    requires CtxOk(c)
    ensures InSession(s.a.e.phase) ==> Enabled(c, s, SLeave) && Do(c, s, SLeave).a.e.phase == Gone
    ensures InSession(s.a.e.phase) && !s.a.over ==> Enabled(c, s, SResign) && Do(c, s, SResign).a.over
    ensures s.a.e.phase == Closed && !s.a.over ==> Enabled(c, s, SOpen) && Do(c, s, SOpen).a.e.phase == Opened
  {}
}
