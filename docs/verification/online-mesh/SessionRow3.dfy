// SessionRow3.dfy: row 3 of the MOVE table in games with one link.
//
// "the ACK queue of this link is not empty -> REJECT `protocol`" (P5 spec: "a local move waits
// for its ACK"). In a mesh the row ends honest games (finding F2), so `FixedRules(Mesh)` has
// it off. With two players or an AI seat there is one link, a side learns the peer's moves
// only on that link, and the row never fires for an honest peer. This file proves that, and
// with it `NoFalseDesync` for `FixedRules` of every kind.
//
//   RowN  without a mesh: a first MOVE that is still in the queue is not in the receiver's history
//   RowR  without a mesh: when a first MOVE of the peer is read, every MOVE in this side's ACK
//         queue has been acknowledged by an ACK that came before it

include "SessionTheorems.dfy"

module SessionRow3 {
  import opened Rules
  import opened Node
  import opened Session
  import opened SessionInv
  import opened SessionProof
  import opened SessionSteps
  import opened SessionDeliver
  import opened SessionTheorems

  ghost predicate IsOrig(p: Pkt) { p.orig && p.m.MoveMsg? }

  ghost predicate RowN(c: Ctx, s: S)
    requires CtxOk(c)
  {
    c.cfg.kind != Mesh && InSession(s.b.e.phase) ==>
      forall j :: 0 <= j < |s.ab| && IsOrig(s.ab[j]) ==> s.ab[j].m.ply >= |s.b.hist|
  }

  predicate DrainsEmpty(q: seq<nat>, hi: nat, acks: seq<nat>) {
    var d := Drain(q, hi, acks);
    d.Some? ==> d.v.q == []
  }

  ghost predicate RowR(c: Ctx, s: S)
    requires CtxOk(c)
  {
    c.cfg.kind != Mesh && s.a.e.phase == Playing ==>
      forall i :: 0 <= i < |s.ba| && IsOrig(s.ba[i]) ==> DrainsEmpty(s.a.e.ackQ, s.a.e.hiAck, AckVals(s.ba[..i]))
  }

  ghost predicate Row3(c: Ctx, s: S)
    requires CtxOk(c)
  { RowN(c, s) && RowR(c, s) }

  ghost predicate Inv3(c: Ctx, s: S)
    requires CtxOk(c)
  { Inv(c, s) && Row3(c, s) && Row3(FlipC(c), Flip(s)) }

  // ---- helpers ----

  lemma DrainEmptyQ(hi: nat, acks: seq<nat>)
    ensures DrainsEmpty([], hi, acks)
    decreases |acks|
  {
    if acks != [] && acks[0] <= hi { DrainEmptyQ(hi, acks[1..]); }
  }

  lemma AckValsPrefixPop(ch: seq<Pkt>, i: nat)
    requires i < |ch|
    ensures AckVals(ch[..i + 1]) == (if ch[0].m.Ack? then [ch[0].m.n] else []) + AckVals(ch[1..][..i])
  {
    assert ch[..i + 1][0] == ch[0];
    assert ch[..i + 1][1..] == ch[1..][..i];
  }

  // Without a mesh, no first MOVE of the peer is in flight to a side that is on turn with the
  // whole canonical list.
  lemma NoOrigInFlight(c: Ctx, s: S)
    requires CtxOk(c) && Inv3(c, s) && c.cfg.kind != Mesh && InSession(s.a.e.phase) && s.a.hist == s.G
    ensures forall j :: 0 <= j < |s.ba| ==> !IsOrig(s.ba[j])
    ensures OrigPlies(s.ba) == []
  {
    reveal Base();
    var f := FlipC(c); var t := Flip(s);
    ChanOpen(f, t);
    assert Base(f, t);
    forall j | 0 <= j < |s.ba| ensures !IsOrig(s.ba[j]) {
      if IsOrig(s.ba[j]) {
        assert PktOk(f, t, t.ab[j]);
        assert t.ab[j].m.ply >= |t.b.hist|;
      }
    }
    NoOrig(s.ba);
  }

  // Row 3 does not fire: the precondition of the MOVE case of DeliverInv.
  lemma RowThree(c: Ctx, s: S)
    requires CtxOk(c) && Inv3(c, s) && CanDeliver(s) && RulesOk(c)
    ensures RowThreeOk(c, s)
  {
    if c.r.queueRow && s.ba[0].m.MoveMsg? && s.ba[0].m.ply >= |s.a.hist| {
      HeadFacts(c, s);
      reveal Base();
      var f := FlipC(c); var t := Flip(s);
      ChanOpen(f, t);
      assert c.cfg.kind != Mesh;
      assert PktOk(f, t, t.ab[0]);
      assert s.a.e.phase == Playing;
      if s.ba[0].orig {
        assert IsOrig(s.ba[0]);
        assert s.ba[..0] == [];
        assert DrainsEmpty(s.a.e.ackQ, s.a.e.hiAck, []);
      } else {
        assert Horizon(f, t, 0);
        assert !Wit(t, s.ba[0].m.ply, 0);
      }
    }
  }

  // ---- the steps of side a keep Row3 in both directions ----

  lemma RowNKeepSender(c: Ctx, s: S, s': S)
    requires CtxOk(c) && RowN(c, s) && s'.b == s.b && |s.ab| <= |s'.ab| && s'.ab[..|s.ab|] == s.ab
    requires forall j :: |s.ab| <= j < |s'.ab| && IsOrig(s'.ab[j]) ==> s'.ab[j].m.ply >= |s.b.hist|
    ensures RowN(c, s')
  {
    forall j | 0 <= j < |s'.ab| && IsOrig(s'.ab[j]) && c.cfg.kind != Mesh && InSession(s'.b.e.phase)
      ensures s'.ab[j].m.ply >= |s'.b.hist|
    {
      if j < |s.ab| { assert s'.ab[j] == s'.ab[..|s.ab|][j] == s.ab[j]; }
    }
  }

  // b's ACK queue against the packets that a sent: old packets keep their prefix.
  lemma RowRKeepAcker(c: Ctx, s: S, s': S)
    requires CtxOk(c) && RowR(c, s) && s'.a.e == s.a.e && |s.ba| <= |s'.ba| && s'.ba[..|s.ba|] == s.ba
    requires c.cfg.kind != Mesh && s.a.e.phase == Playing ==>
               forall i :: |s.ba| <= i < |s'.ba| && IsOrig(s'.ba[i]) ==> DrainsEmpty(s.a.e.ackQ, s.a.e.hiAck, AckVals(s'.ba[..i]))
    ensures RowR(c, s')
  {
    forall i | 0 <= i < |s'.ba| && IsOrig(s'.ba[i]) && c.cfg.kind != Mesh && s'.a.e.phase == Playing
      ensures DrainsEmpty(s'.a.e.ackQ, s'.a.e.hiAck, AckVals(s'.ba[..i]))
    {
      if i < |s.ba| {
        assert s'.ba[i] == s'.ba[..|s.ba|][i] == s.ba[i];
        assert s'.ba[..i] == s'.ba[..|s.ba|][..i] == s.ba[..i];
      }
    }
  }

  ghost predicate Appends(s: S, s': S) {
    |s.ab| <= |s'.ab| && s'.ab[..|s.ab|] == s.ab &&
    forall j :: |s.ab| <= j < |s'.ab| ==> !IsOrig(s'.ab[j])
  }

  // A step of a that sends no first MOVE, pops nothing, and leaves a's ACK state and history
  // alone, or leaves a outside the session.
  lemma QuietStep(c: Ctx, s: S, s': S)
    requires CtxOk(c) && Inv3(c, s) && Appends(s, s') && s'.b == s.b && s'.ba == s.ba
    requires s'.a.e.phase == Playing ==> s.a.e.phase == Playing && s'.a.e.ackQ == s.a.e.ackQ && s'.a.e.hiAck == s.a.e.hiAck
    requires InSession(s'.a.e.phase) ==>
               (InSession(s.a.e.phase) && s'.a.hist == s.a.hist) || (forall j :: 0 <= j < |s.ba| ==> !IsOrig(s.ba[j]))
    ensures Row3(c, s') && Row3(FlipC(c), Flip(s'))
  {
    var f := FlipC(c);
    RowNKeepSender(c, s, s');
    assert RowR(c, s');
    assert RowN(f, Flip(s'));
    RowRKeepAcker(f, Flip(s), Flip(s'));
  }

  lemma LocalRow(c: Ctx, s: S, en: Entry)
    requires CtxOk(c) && Inv3(c, s) && CanLocal(c, s, en)
    ensures Row3(c, LocalA(c, s, en)) && Row3(FlipC(c), Flip(LocalA(c, s, en)))
  {
    var s' := LocalA(c, s, en);
    var f := FlipC(c);
    var p := |s.G|;
    var pk := Pkt(MoveMsg(p, en), true);
    PkFacts(MoveMsg(p, en));
    assert s'.ab == (if s.a.e.phase == Playing then s.ab + [pk] else s.ab);
    assert s'.ab[..|s.ab|] == s.ab;
    assert |s.b.hist| <= p by { reveal Base(); assert Base(f, Flip(s)); }
    RowNKeepSender(c, s, s');
    if c.cfg.kind != Mesh && InSession(s.a.e.phase) {
      NoOrigInFlight(c, s);
      if s.a.e.phase == Playing && s.b.e.phase == Playing {
        // b's ACK queue is empty after the ACKs that a has sent
        reveal Base();
        QueueOpen(f, Flip(s));
        var d := Virt(s.b.e, AckVals(s.ab)).v;
        assert QueueOk(f, Flip(s), d);
        assert s.a.e.held.None?;
        assert d.q == Pend(s.a.e.held, s.ba) == [];
        assert s'.ab[..|s.ab|] == s.ab;
      }
    }
    assert RowR(c, s');
    assert RowN(f, Flip(s'));
    RowRKeepAcker(f, Flip(s), Flip(s'));
  }

  lemma AdvanceRow(c: Ctx, s: S)
    requires CtxOk(c) && Inv3(c, s) && CanAdvance(c, s)
    ensures Row3(c, AdvanceA(c, s)) && Row3(FlipC(c), Flip(AdvanceA(c, s)))
  {
    AdvanceFacts(c, s);
    var s' := AdvanceA(c, s);
    var f := FlipC(c);
    if s.a.e.held.Some? { PkFacts(Ack(s.a.e.held.v.ply + 1)); } else { PkFacts(Ack(0)); }
    assert s'.ab[..|s.ab|] == s.ab;
    RowNKeepSender(c, s, s');
    assert RowR(c, s');
    assert RowN(f, Flip(s'));
    RowRKeepAcker(f, Flip(s), Flip(s'));
  }

  lemma DeliverRow(c: Ctx, s: S)
    requires CtxOk(c) && Inv3(c, s) && CanDeliver(s) && RulesOk(c)
    ensures Row3(c, DeliverA(c, s)) && Row3(FlipC(c), Flip(DeliverA(c, s)))
  {
    RowThree(c, s);
    HeadFacts(c, s);
    var s' := DeliverA(c, s);
    var f := FlipC(c); var t := Flip(s); var t' := Flip(s');
    var m := s.ba[0].m;
    assert s'.ba == s.ba[1..] && s'.b == s.b && s'.G == s.G;
    // what a sent: at most one ACK
    assert Appends(s, s') by {
      var res := Receive(c.cfg, c.r, c.x, c.y, s.a.hist, s.a.e, m);
      OutIsAck(c, s);
    }
    RowNKeepSender(c, s, s');
    RowRKeepAcker(f, t, t');
    if c.cfg.kind != Mesh {
      reveal Base();
      ChanOpen(f, t);
      assert forall i :: 0 <= i < |s'.ba| ==> s'.ba[i] == s.ba[i + 1];
      // RowN towards a: first MOVEs that are still in the queue are not in a's history
      if InSession(s'.a.e.phase) {
        forall j | 0 <= j < |s'.ba| && IsOrig(s'.ba[j]) ensures s'.ba[j].m.ply >= |s'.a.hist| {
          assert PktOk(f, t, t.ab[j + 1]);
          if s.a.e.phase == Opened {
            assert false;
          } else if m.MoveMsg? {
            var k := MoveFacts(c, s);
            assert t.ab[0].m.ply < t.ab[j + 1].m.ply || !s.ba[0].orig;
            if !s.ba[0].orig { assert k == Dup || k == HeldCopy; }
          } else if m.Ack? && s.a.e.phase == Merged {
            AckWindow(c, s);
          } else if m.Ack? {
            P7_AckQueue(c, s);
          }
        }
      }
      // RowR for a: its ACK queue against the rest of the queue
      if s'.a.e.phase == Playing {
        forall i | 0 <= i < |s'.ba| && IsOrig(s'.ba[i]) ensures DrainsEmpty(s'.a.e.ackQ, s'.a.e.hiAck, AckVals(s'.ba[..i])) {
          AckValsPrefixPop(s.ba, i);
          assert s'.ba[..i] == s.ba[1..][..i];
          var X := AckVals(s'.ba[..i]);
          if s.a.e.phase == Merged {
            assert m.Ack?;
            AckWindow(c, s);
            assert s'.a.e.ackQ == [];
            DrainEmptyQ(s'.a.e.hiAck, X);
          } else if m.Ack? {
            P7_AckQueue(c, s);
            assert IsOrig(s.ba[i + 1]);
            assert DrainsEmpty(s.a.e.ackQ, s.a.e.hiAck, AckVals(s.ba[..i + 1]));
            var n := m.n;
            assert AckVals(s.ba[..i + 1]) == [n] + X;
            assert ([n] + X)[0] == n && ([n] + X)[1..] == X;
            assert Drain(s.a.e.ackQ, s.a.e.hiAck, [n] + X) == Drain(s'.a.e.ackQ, s'.a.e.hiAck, X);
          } else {
            if m.MoveMsg? { var k := MoveFacts(c, s); }
            assert IsOrig(s.ba[i + 1]);
            assert s'.a.e.ackQ == s.a.e.ackQ && s'.a.e.hiAck == s.a.e.hiAck;
            assert AckVals(s.ba[..i + 1]) == X;
            assert DrainsEmpty(s.a.e.ackQ, s.a.e.hiAck, AckVals(s.ba[..i + 1]));
          }
        }
      }
    }
  }

  lemma OutIsAck(c: Ctx, s: S)
    requires CtxOk(c) && CanDeliver(s)
    ensures var res := Receive(c.cfg, c.r, c.x, c.y, s.a.hist, s.a.e, s.ba[0].m);
      res.out == [] || (|res.out| == 1 && res.out[0].Ack?)
    ensures var s' := DeliverA(c, s);
      |s.ab| <= |s'.ab| && s'.ab[..|s.ab|] == s.ab && forall j :: |s.ab| <= j < |s'.ab| ==> !IsOrig(s'.ab[j])
  {
    var res := Receive(c.cfg, c.r, c.x, c.y, s.a.hist, s.a.e, s.ba[0].m);
    if res.out != [] { PkFacts(res.out[0]); assert res.out == [res.out[0]]; } else { PkFacts(Ack(0)); }
  }

  lemma StepRow(c: Ctx, s: S, st: Step)
    requires CtxOk(c) && Inv3(c, s) && RulesOk(c) && Enabled(c, s, st)
    ensures Row3(c, Do(c, s, st)) && Row3(FlipC(c), Flip(Do(c, s, st)))
  {
    var s' := Do(c, s, st);
    match st {
      case SOpen =>
        PkFacts(Sync(s.a.hist));
        assert s'.ab == s.ab + [Pkt(Sync(s.a.hist), true)];
        assert forall j :: 0 <= j < |s.ba| ==> !IsOrig(s.ba[j]) by {
          reveal Base(); ChanOpen(FlipC(c), Flip(s));
          forall j | 0 <= j < |s.ba| ensures !IsOrig(s.ba[j]) { assert PktOk(FlipC(c), Flip(s), Flip(s).ab[j]); }
        }
        QuietStep(c, s, s');
      case SLocal(en) => LocalRow(c, s, en);
      case SThird(en) => assert c.cfg.kind == Mesh;
      case SAdvance => AdvanceRow(c, s);
      case SDeliver => DeliverRow(c, s);
      case SLeave => QuietStep(c, s, s');
      case SResendMove(q) => assert s'.ab == s.ab + [Pkt(MoveMsg(q, s.a.hist[q]), false)]; QuietStep(c, s, s');
      case SResendSync => assert s'.ab == s.ab + [Pkt(Sync(s.a.e.sync), false)]; QuietStep(c, s, s');
      case SResendAck(n) => assert s'.ab == s.ab + [Pkt(Ack(n), false)]; QuietStep(c, s, s');
      case SResign => assert s'.ab == s.ab + [Pkt(Resign(|s.a.hist|), true)]; QuietStep(c, s, s');
    }
  }

  // ---- the invariant with Row3 is inductive, for `FixedRules` of every kind ----

  lemma FixedRulesOk(cfg: Config, x: Side, y: Side)
    requires CtxOk(Ctx(cfg, FixedRules(cfg.kind), x, y))
    ensures RulesOk(Ctx(cfg, FixedRules(cfg.kind), x, y))
  {}

  lemma StepInv3(c: Ctx, s: S, st: Step)
    requires CtxOk(c) && Inv3(c, s) && RulesOk(c) && Enabled(c, s, st)
    ensures Inv3(c, Do(c, s, st))
  {
    if st.SDeliver? { RowThree(c, s); }
    StepInv(c, s, st);
    StepRow(c, s, st);
  }

  lemma NextInv3(c: Ctx, s: S, s': S)
    requires CtxOk(c) && Inv3(c, s) && RulesOk(c) && Next(c, s, s')
    ensures Inv3(c, s')
  {
    var st: Step :| (Enabled(c, s, st) && s' == Do(c, s, st)) ||
                    (Enabled(FlipC(c), Flip(s), st) && s' == Flip(Do(FlipC(c), Flip(s), st)));
    if Enabled(c, s, st) && s' == Do(c, s, st) {
      StepInv3(c, s, st);
    } else {
      var f := FlipC(c); var t := Flip(s);
      FlipFlip(c, s);
      assert Inv3(f, t);
      StepInv3(f, t, st);
      var t' := Do(f, t, st);
      FlipFlip(f, t');
      assert Inv3(c, Flip(t'));
    }
  }

  lemma InitInv3(c: Ctx, s: S)
    requires CtxOk(c) && Init(c, s)
    ensures Inv3(c, s)
  {
    InitInv(c, s);
  }

  lemma ReachInv3(c: Ctx, tr: seq<S>)
    requires CtxOk(c) && RulesOk(c) && Run(c, tr)
    ensures forall i :: 0 <= i < |tr| ==> Inv3(c, tr[i])
  {
    InitInv3(c, tr[0]);
    var k := 0;
    while k < |tr| - 1
      invariant 0 <= k < |tr|
      invariant forall i :: 0 <= i <= k ==> Inv3(c, tr[i])
    {
      NextInv3(c, tr[k], tr[k + 1]);
      k := k + 1;
    }
  }

  // The main result on message handling: with `FixedRules`, in a game of two players, a game
  // with an AI seat, or on one link of a mesh, no honest side ever answers an honest peer with
  // REJECT: no run of any length reaches a violation.
  lemma NoFalseDesyncFixedRules(cfg: Config, x: Side, y: Side, tr: seq<S>)
    requires CtxOk(Ctx(cfg, FixedRules(cfg.kind), x, y)) && Run(Ctx(cfg, FixedRules(cfg.kind), x, y), tr)
    ensures forall i :: 0 <= i < |tr| ==> !tr[i].bad && Inv(Ctx(cfg, FixedRules(cfg.kind), x, y), tr[i])
  {
    var c := Ctx(cfg, FixedRules(cfg.kind), x, y);
    FixedRulesOk(cfg, x, y);
    ReachInv3(c, tr);
    forall i | 0 <= i < |tr| ensures !tr[i].bad { reveal Base(); }
  }
}
