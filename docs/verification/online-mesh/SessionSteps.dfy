// SessionSteps.dfy: the steps of Session.dfy that are not a delivery keep the invariant.

include "SessionProof.dfy"

module SessionSteps {
  import opened Rules
  import opened Node
  import opened Session
  import opened SessionInv
  import opened SessionProof

  // ---- R13: copies ----

  lemma ResendMoveInv(c: Ctx, s: S, q: nat)
    requires CtxOk(c) && Inv(c, s) && CanResendMove(c, s, q)
    ensures Inv(c, ResendMoveA(s, q))
  {
    var s' := ResendMoveA(s, q);
    var pk := Pkt(MoveMsg(q, s.a.hist[q]), false);
    var f := FlipC(c);
    assert Base(c, s') && Base(f, Flip(s')) by { reveal Base(); }
    assert Chan(c, s') by {
      reveal Base();
      ChanOpen(c, s); ChanOpen(c, s');
      PktKeep(c, s, s');
      forall i | 0 <= i < |s'.ab| ensures PktOk(c, s', s'.ab[i]) { if i < |s.ab| { assert s'.ab[i] == s.ab[i]; } }
      AckValsAppend(s.ab, pk);
      if s.b.e.phase == Closed || s.b.e.phase == Opened || s.b.e.phase == Merged {
        AckValsSome(s.ab);
        forall i | 0 <= i < |s'.ab| && s'.ab[i].m.MoveMsg? ensures exists j :: 0 <= j < i && s'.ab[j].m.Ack? {
          if i < |s.ab| {
            assert s'.ab[i] == s.ab[i];
            var j :| 0 <= j < i && s.ab[j].m.Ack?;
            assert s'.ab[j].m.Ack?;
          } else {
            var j :| 0 <= j < |s.ab| && s.ab[j].m.Ack?;
            assert s'.ab[j].m.Ack?;
          }
        }
      }
      assert ChanOrd(c, s') by {
        forall i, j | 0 <= i < j < |s'.ab| && s'.ab[j].orig && s'.ab[j].m.MoveMsg? && s'.ab[i].m.MoveMsg?
          ensures s'.ab[i].m.ply < s'.ab[j].m.ply
        { assert s'.ab[i] == s.ab[i] && s'.ab[j] == s.ab[j]; }
        if s'.b.e.held.Some? {
          forall j | 0 <= j < |s'.ab| && s'.ab[j].orig && s'.ab[j].m.MoveMsg? ensures s'.b.e.held.v.ply < s'.ab[j].m.ply {
            assert s'.ab[j] == s.ab[j];
          }
        }
      }
      assert s.ab[..|s.ab|] == s.ab == s'.ab[..|s.ab|];
      WitSame(s, s', |s.ab|);
      if s'.b.e.phase != Gone && s'.b.e.merged {
        forall i | 0 <= i < |s'.ab| ensures Horizon(c, s', i) {
          if i < |s.ab| { assert Horizon(c, s, i); HorMono(c, s, s', i); }
          else if q >= |s.b.hist| { assert Wit(s, q, |s.ab|); }
        }
      }
      assert ChanRes(c, s') by {
        forall i | 0 <= i < |s'.ab| && s'.ab[i].m.Resign? ensures s'.a.over && NoOwn(c.cfg, c.x, s'.ab[i].m.ply, |s'.G|) && (!s'.b.e.merged ==> NoOwn(c.cfg, c.x, |s'.a.e.sync|, s'.ab[i].m.ply)) {
          assert s'.ab[i] == s.ab[i];
        }
      }
      forall t: nat | |s'.b.hist| <= t < |s'.G| && OwnerOf(c.cfg, t) == c.x && s'.b.e.phase != Gone ensures Wit(s', t, |s'.ab|) {
        assert Wit(s, t, |s.ab|);
        WitUp(s', t, |s.ab|, |s'.ab|);
      }
    }
    assert Chan(f, Flip(s')) by { ChanFrame(f, Flip(s), Flip(s')); }
    assert Queue(c, s') by {
      OrigPliesAppend(s.ab, pk);
      QueueSame(c, s, s');
    }
    assert Queue(f, Flip(s')) by {
      AckValsAppend(s.ab, pk);
      assert Flip(s').ba == s.ab + [pk];
      assert AckVals(Flip(s').ba) == AckVals(Flip(s).ba);
      QueueSame(f, Flip(s), Flip(s'));
    }
  }

  lemma ResendSyncInv(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanResendSync(s)
    ensures Inv(c, ResendSyncA(s))
  {
    var s' := ResendSyncA(s);
    var pk := Pkt(Sync(s.a.e.sync), false);
    var f := FlipC(c);
    assert Base(c, s') && Base(f, Flip(s')) by { reveal Base(); }
    assert Chan(c, s') by {
      ChanOpen(c, s); ChanOpen(c, s');
      SendAckChan(c, s, s', [pk]);
    }
    assert Chan(f, Flip(s')) by { ChanFrame(f, Flip(s), Flip(s')); }
    assert Queue(c, s') by {
      OrigPliesAppend(s.ab, pk);
      QueueSame(c, s, s');
    }
    assert Queue(f, Flip(s')) by {
      AckValsAppend(s.ab, pk);
      assert Flip(s').ba == s.ab + [pk];
      assert AckVals(Flip(s').ba) == AckVals(Flip(s).ba);
      QueueSame(f, Flip(s), Flip(s'));
    }
  }

  lemma ResendAckInv(c: Ctx, s: S, n: nat)
    requires CtxOk(c) && Inv(c, s) && CanResendAck(s, n)
    ensures Inv(c, ResendAckA(s, n))
  {
    var s' := ResendAckA(s, n);
    var pk := Pkt(Ack(n), false);
    var f := FlipC(c);
    assert Base(c, s') && Base(f, Flip(s')) by { reveal Base(); }
    assert Chan(c, s') by {
      reveal Base();
      ChanOpen(c, s); ChanOpen(c, s');
      SendAckChan(c, s, s', [pk]);
    }
    assert Chan(f, Flip(s')) by { ChanFrame(f, Flip(s), Flip(s')); }
    assert Queue(c, s') by {
      OrigPliesAppend(s.ab, pk);
      QueueSame(c, s, s');
    }
    assert Queue(f, Flip(s')) by {
      QueueOpen(f, Flip(s));
      AckerCopy(f, Flip(s), Flip(s'), pk);
    }
  }

  // ---- RESIGN, LEAVE ----

  lemma ResignInv(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanResign(s)
    ensures Inv(c, ResignA(s))
  {
    var s' := ResignA(s);
    var pk := Pkt(Resign(|s.a.hist|), true);
    var f := FlipC(c);
    assert Base(c, s') && Base(f, Flip(s')) by { reveal Base(); }
    assert Chan(c, s') by {
      reveal Base();
      ChanOpen(c, s); ChanOpen(c, s');
      PktKeep(c, s, s');
      forall i | 0 <= i < |s'.ab| ensures PktOk(c, s', s'.ab[i]) { if i < |s.ab| { assert s'.ab[i] == s.ab[i]; } }
      AckValsAppend(s.ab, pk);
      forall i | 0 <= i < |s.ab| ensures !s.ab[i].m.Resign? {}
      if s.b.e.phase == Closed || s.b.e.phase == Opened || s.b.e.phase == Merged {
        forall i | 0 <= i < |s'.ab| && s'.ab[i].m.MoveMsg? ensures exists j :: 0 <= j < i && s'.ab[j].m.Ack? {
          assert s'.ab[i] == s.ab[i];
          var j :| 0 <= j < i && s.ab[j].m.Ack?;
          assert s'.ab[j].m.Ack?;
        }
      }
      assert ChanOrd(c, s') by {
        forall i, j | 0 <= i < j < |s'.ab| && s'.ab[j].orig && s'.ab[j].m.MoveMsg? && s'.ab[i].m.MoveMsg?
          ensures s'.ab[i].m.ply < s'.ab[j].m.ply
        { assert s'.ab[i] == s.ab[i] && s'.ab[j] == s.ab[j]; }
        if s'.b.e.held.Some? {
          forall j | 0 <= j < |s'.ab| && s'.ab[j].orig && s'.ab[j].m.MoveMsg? ensures s'.b.e.held.v.ply < s'.ab[j].m.ply {
            assert s'.ab[j] == s.ab[j];
          }
        }
      }
      assert s.ab[..|s.ab|] == s.ab == s'.ab[..|s.ab|];
      WitSame(s, s', |s.ab|);
      if s'.b.e.phase != Gone && s'.b.e.merged {
        forall i | 0 <= i < |s'.ab| ensures Horizon(c, s', i) {
          if i < |s.ab| { assert Horizon(c, s, i); HorMono(c, s, s', i); }
          else {
            forall t: nat | |s.b.hist| <= t < |s.a.hist| && OwnerOf(c.cfg, t) == c.x ensures Wit(s', t, i) {
              if s.a.e.phase == Playing { assert Wit(s, t, |s.ab|); }
            }
          }
        }
      }
      assert ChanRes(c, s') by {
        forall i | 0 <= i < |s'.ab| && s'.ab[i].m.Resign? ensures s'.a.over && NoOwn(c.cfg, c.x, s'.ab[i].m.ply, |s'.G|) && (!s'.b.e.merged ==> NoOwn(c.cfg, c.x, |s'.a.e.sync|, s'.ab[i].m.ply)) {
          assert i == |s.ab|;
        }
      }
    }
    assert Chan(f, Flip(s')) by {
      ChanOpen(f, Flip(s)); ChanOpen(f, Flip(s'));
      PktKeep(f, Flip(s), Flip(s'));
    }
    assert Queue(c, s') by { QueueOpen(c, s'); }
    assert Queue(f, Flip(s')) by {
      AckValsAppend(s.ab, pk);
      assert Flip(s').ba == s.ab + [pk];
      assert AckVals(Flip(s').ba) == AckVals(Flip(s).ba);
      QueueSame(f, Flip(s), Flip(s'));
    }
  }

  // ---- a local move, or a move of the AI seat on the host ----

  lemma LocalB(c: Ctx, s: S, en: Entry)
    requires CtxOk(c) && Inv(c, s) && CanLocal(c, s, en)
    ensures Base(c, LocalA(c, s, en))
  {
    reveal Base();
    ValidAppend(c.cfg, s.G, en);
    var s' := LocalA(c, s, en);
    assert s.a.e.held.None?;
    assert s'.a.e == s.a.e.(ackQ := s'.a.e.ackQ) && s'.b == s.b && s'.a.acks == s.a.acks && s'.a.over == s.a.over && s'.a.clean == s.a.clean;
    assert IsPrefix(s.a.hist, s'.a.hist) && s'.a.hist == s'.G;
    forall n | n in s'.a.acks ensures n <= |s'.a.hist| {}
  }

  lemma LocalBF(c: Ctx, s: S, en: Entry)
    requires CtxOk(c) && Inv(c, s) && CanLocal(c, s, en)
    ensures Base(FlipC(c), Flip(LocalA(c, s, en)))
  {
    reveal Base();
    ValidAppend(c.cfg, s.G, en);
    var s' := LocalA(c, s, en);
    var f := FlipC(c);
    assert Flip(s').a == s.b && Flip(s').G == s.G + [en];
    assert Flip(s').b.e.sync == s.a.e.sync && Flip(s').b.e.phase == s.a.e.phase && Flip(s').b.e.merged == s.a.e.merged;
    assert IsPrefix(s.b.hist, s'.G);
    assert NoOwn(f.cfg, f.x, |s.b.hist|, |s'.G|);
    if s.b.e.held.Some? { assert s'.G[s.b.e.held.v.ply] == s.G[s.b.e.held.v.ply]; }
  }

  lemma LocalC(c: Ctx, s: S, en: Entry)
    requires CtxOk(c) && Inv(c, s) && CanLocal(c, s, en)
    ensures Chan(c, LocalA(c, s, en))
  {
    reveal Base();
    var s' := LocalA(c, s, en);
    var p := |s.G|;
    var pk := Pkt(MoveMsg(p, en), true);
    ChanOpen(c, s); ChanOpen(c, s');
    PkFacts(MoveMsg(p, en));
    assert s'.ab == (if s.a.e.phase == Playing then s.ab + [pk] else s.ab);
    PktKeep(c, s, s');
    forall i | 0 <= i < |s'.ab| ensures PktOk(c, s', s'.ab[i]) { if i < |s.ab| { assert s'.ab[i] == s.ab[i]; } }
    forall i | 0 <= i < |s.ab| ensures !s.ab[i].m.Resign? {}
    if s.a.e.phase == Playing { AckValsAppend(s.ab, pk); }
    if s.b.e.phase == Closed || s.b.e.phase == Opened || s.b.e.phase == Merged {
      if s.a.e.phase == Playing { AckValsSome(s.ab); }
      forall i | 0 <= i < |s'.ab| && s'.ab[i].m.MoveMsg? ensures exists j :: 0 <= j < i && s'.ab[j].m.Ack? {
        if i < |s.ab| {
          assert s'.ab[i] == s.ab[i];
          var j :| 0 <= j < i && s.ab[j].m.Ack?;
          assert s'.ab[j].m.Ack?;
        } else {
          var j :| 0 <= j < |s.ab| && s.ab[j].m.Ack?;
          assert s'.ab[j].m.Ack?;
        }
      }
    }
    assert ChanOrd(c, s') by {
      forall i, j | 0 <= i < j < |s'.ab| && s'.ab[j].orig && s'.ab[j].m.MoveMsg? && s'.ab[i].m.MoveMsg?
        ensures s'.ab[i].m.ply < s'.ab[j].m.ply
      {
        assert s'.ab[i] == s.ab[i];
        assert PktOk(c, s, s.ab[i]);
        if j < |s.ab| { assert s'.ab[j] == s.ab[j]; }
      }
      if s'.b.e.held.Some? {
        forall j | 0 <= j < |s'.ab| && s'.ab[j].orig && s'.ab[j].m.MoveMsg? ensures s'.b.e.held.v.ply < s'.ab[j].m.ply {
          if j < |s.ab| { assert s'.ab[j] == s.ab[j]; }
        }
      }
    }
    assert s.ab[..|s.ab|] == s.ab == s'.ab[..|s.ab|];
    WitSame(s, s', |s.ab|);
    if s'.b.e.phase != Gone && s'.b.e.merged {
      forall i | 0 <= i < |s'.ab| ensures Horizon(c, s', i) {
        if i < |s.ab| { assert Horizon(c, s, i); HorMono(c, s, s', i); }
        else {
          forall t: nat | |s.b.hist| <= t < p && OwnerOf(c.cfg, t) == c.x ensures Wit(s', t, i) {
            assert Wit(s, t, |s.ab|);
          }
        }
      }
    }
    assert ChanRes(c, s');
    if s'.a.e.phase == Playing && s'.b.e.phase != Gone {
      forall t: nat | |s'.b.hist| <= t < |s'.G| && OwnerOf(c.cfg, t) == c.x ensures Wit(s', t, |s'.ab|) {
        if t < p {
          assert Wit(s, t, |s.ab|);
          WitUp(s', t, |s.ab|, |s'.ab|);
        } else {
          assert s'.ab[|s.ab|] == pk;
        }
      }
    }
  }

  lemma LocalCF(c: Ctx, s: S, en: Entry)
    requires CtxOk(c) && Inv(c, s) && CanLocal(c, s, en)
    ensures Chan(FlipC(c), Flip(LocalA(c, s, en)))
  {
    reveal Base();
    var s' := LocalA(c, s, en);
    var f := FlipC(c); var t := Flip(s); var t' := Flip(s');
    ChanOpen(f, t); ChanOpen(f, t');
    forall i | 0 <= i < |t.ab| ensures PktOk(f, t', t.ab[i]) { assert PktOk(f, t, t.ab[i]); }
    forall q: nat, i: nat | i <= |t.ab| ensures Wit(t, q, i) <==> Wit(t', q, i) {}
    if t'.b.e.phase != Gone && t'.b.e.merged {
      forall i | 0 <= i < |t'.ab| ensures Horizon(f, t', i) { assert Horizon(f, t, i); }
    }
    assert ChanRes(f, t');
    assert ChanWit(f, t');
  }

  lemma LocalQ(c: Ctx, s: S, en: Entry)
    requires CtxOk(c) && Inv(c, s) && CanLocal(c, s, en)
    ensures Queue(c, LocalA(c, s, en)) && Queue(FlipC(c), Flip(LocalA(c, s, en)))
  {
    reveal Base();
    var s' := LocalA(c, s, en);
    var p := |s.G|;
    var pk := Pkt(MoveMsg(p, en), true);
    var f := FlipC(c);
    PkFacts(MoveMsg(p, en));
    ChanOpen(f, Flip(s));
    if s.a.e.phase == Playing {
      forall i | 0 <= i < |s.ba| && s.ba[i].m.Ack? ensures s.ba[i].m.n <= p { assert PktOk(f, Flip(s), s.ba[i]); }
      OwnerPush(c, s, s', p, en);
      AckValsAppend(s.ab, pk);
      assert Flip(s').ba == s.ab + [pk];
    } else if s.a.e.phase == Closed {
      QueueOpen(c, s); QueueOpen(c, s');
      forall i | 0 <= i < |s.ba| ensures !s.ba[i].m.Ack? { assert PktOk(f, Flip(s), s.ba[i]); }
      NoAcks(s.ba);
    } else {
      QueueOpen(c, s');
    }
    if s.a.e.phase != Playing { assert s'.ab == s.ab; }
    assert AckVals(Flip(s').ba) == AckVals(Flip(s).ba);
    QueueSame(f, Flip(s), Flip(s'));
  }

  lemma LocalInv(c: Ctx, s: S, en: Entry)
    requires CtxOk(c) && Inv(c, s) && CanLocal(c, s, en)
    ensures Inv(c, LocalA(c, s, en))
  {
    LocalB(c, s, en); LocalBF(c, s, en); LocalC(c, s, en); LocalCF(c, s, en); LocalQ(c, s, en);
  }

  // ---- a move learned outside the session ----

  lemma AdvanceFacts(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanAdvance(c, s)
    ensures var h := s.a.hist + [s.G[|s.a.hist|]];
      var res := Release(c.cfg, c.x, c.y, h, s.a.e);
      var s' := AdvanceA(c, s);
      IsPrefix(h, s.G) && res.bad.None? && IsPrefix(res.hist, s.G) && !res.over && !res.closed &&
      res.e.phase == s.a.e.phase && res.e.(held := s.a.e.held) == s.a.e &&
      (s.a.e.held.None? ==> res.hist == h && res.out == [] && res.e == s.a.e) &&
      (s.a.e.held.Some? ==> res.hist == h + [s.a.e.held.v.e] && res.out == [Ack(s.a.e.held.v.ply + 1)] && res.e.held.None?
                            && |res.hist| == s.a.e.held.v.ply + 1) &&
      NoOwn(c.cfg, c.x, |s.a.hist|, |res.hist|)
  {
    reveal Base();
    var h := s.a.hist + [s.G[|s.a.hist|]];
    assert h == s.G[..|h|];
    if s.a.e.held.Some? {
      var hd := s.a.e.held.v;
      assert EntryOk(c.cfg, s.G[..hd.ply], s.G[hd.ply]);
      assert h + [hd.e] == s.G[..hd.ply + 1];
    }
  }

  lemma AdvanceB(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanAdvance(c, s)
    ensures Base(c, AdvanceA(c, s)) && Base(FlipC(c), Flip(AdvanceA(c, s)))
  {
    AdvanceFacts(c, s);
    reveal Base();
    var s' := AdvanceA(c, s);
    if s.a.e.held.Some? { PkFacts(Ack(s.a.e.held.v.ply + 1)); } else { PkFacts(Ack(0)); }
    assert Base(c, s');
    assert Base(FlipC(c), Flip(s'));
  }

  lemma AdvanceC(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanAdvance(c, s)
    ensures Chan(c, AdvanceA(c, s)) && Chan(FlipC(c), Flip(AdvanceA(c, s)))
  {
    AdvanceFacts(c, s);
    reveal Base();
    var s' := AdvanceA(c, s);
    var f := FlipC(c);
    if s.a.e.held.Some? { PkFacts(Ack(s.a.e.held.v.ply + 1)); } else { PkFacts(Ack(0)); }
    var h := s.a.hist + [s.G[|s.a.hist|]];
    var res := Release(c.cfg, c.x, c.y, h, s.a.e);
    ChanOpen(c, s); ChanOpen(c, s');
    SendAckChan(c, s, s', Pk(res.out));
    ChanOpen(f, Flip(s)); ChanOpen(f, Flip(s'));
    GrowChan(f, Flip(s), Flip(s'));
  }

  lemma AdvanceQ(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanAdvance(c, s)
    ensures Queue(c, AdvanceA(c, s)) && Queue(FlipC(c), Flip(AdvanceA(c, s)))
  {
    AdvanceFacts(c, s);
    reveal Base();
    var s' := AdvanceA(c, s);
    var f := FlipC(c);
    var h := s.a.hist + [s.G[|s.a.hist|]];
    var res := Release(c.cfg, c.x, c.y, h, s.a.e);
    if s.a.e.held.Some? {
      var q := s.a.e.held.v.ply;
      var pk := Pkt(Ack(q + 1), true);
      PkFacts(Ack(q + 1));
      OrigPliesAppend(s.ab, pk);
      QueueSame(c, s, s');
      assert Pend(s.a.e.held, s.ba)[0] == q;
      assert Pend(s'.a.e.held, s'.ba) == Pend(s.a.e.held, s.ba)[1..];
      AckerAnswer(f, Flip(s), Flip(s'), q);
    } else {
      PkFacts(Ack(0));
      assert s'.ab == s.ab;
      QueueSame(c, s, s');
      QueueSame(f, Flip(s), Flip(s'));
    }
  }

  lemma AdvanceInv(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanAdvance(c, s)
    ensures Inv(c, AdvanceA(c, s))
  {
    AdvanceB(c, s); AdvanceC(c, s); AdvanceQ(c, s);
  }
}
