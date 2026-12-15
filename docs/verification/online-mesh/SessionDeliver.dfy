// SessionDeliver.dfy: a side handles the next message of the session.
//
// For each kind of message: the verdict is never a violation (`NoFalseDesync`), and the
// invariant of SessionInv.dfy holds afterwards.

include "SessionSteps.dfy"

module SessionDeliver {
  import opened Rules
  import opened Node
  import opened Session
  import opened SessionInv
  import opened SessionProof

  // The rows that the proof needs. `FixedRules` of every kind has them.
  ghost predicate RulesOk(c: Ctx)
    requires CtxOk(c)
  {
    var r := c.r;
    r.dupRows && r.ackCopies &&
    (c.cfg.kind == Mesh ==> !r.queueRow && r.heldRow && r.heldCopy && r.syncTol && r.staleAckCloses && r.resignBack >= 2 && r.resignAhead >= 2) &&
    (c.cfg.kind == TwoPlayers ==> r.resignBack >= 1) &&
    (c.cfg.kind == AiSeat ==> r.resignBack >= 2)
  }

  // What the order of the queue says about its first packet.
  lemma HeadFacts(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s)
    ensures var m := s.ba[0].m;
      PktOk(FlipC(c), Flip(s), s.ba[0]) && s.b.e.phase != Closed &&
      (s.a.e.phase == Opened ==> m == Sync(s.b.e.sync)) &&
      (s.a.e.phase == Merged ==> !m.MoveMsg? && (m.Ack? ==> s.b.e.merged && m.n == s.b.e.mergedLen))
  {
    reveal Base();
    var f := FlipC(c); var t := Flip(s);
    ChanOpen(f, t);
    assert t.ab == s.ba;
    assert PktOk(f, t, t.ab[0]);
    var m := s.ba[0].m;
    if s.a.e.phase == Merged {
      if m.MoveMsg? {
        var j :| 0 <= j < 0 && t.ab[j].m.Ack?;
      }
      if m.Ack? {
        assert AckVals(t.ab)[0] == m.n;
      }
    }
  }

  // ---- the first SYNC ----

  function Max(a: nat, b: nat): nat { if a >= b then a else b }

  lemma MergeFacts(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && s.a.e.phase == Opened && s.b.e.phase != Closed
    ensures var m := Merge(c.cfg, c.x, s.a.hist, s.b.e.sync);
      m.bad.None? && IsPrefix(m.hist, s.G) && IsPrefix(s.b.e.sync, m.hist) && IsPrefix(s.a.hist, m.hist)
      && NoOwn(c.cfg, c.x, |s.a.hist|, |m.hist|) && |m.hist| == Max(|s.a.hist|, |s.b.e.sync|)
  {
    reveal Base();
    var sy := s.b.e.sync;
    var h := s.a.hist;
    PrefixTrans(sy, s.b.hist, s.G);
    PrefixOfSame(h, sy, s.G);
    PrefixOfSame(sy, h, s.G);
    if !IsPrefix(sy, h) {
      var ext := sy[|h|..];
      assert h + ext == sy;
      ValidPrefix(c.cfg, s.G, |sy|);
      assert sy == s.G[..|sy|];
      ExtVerdictComplete(c.cfg, c.x, h, ext);
    }
  }

  ghost predicate SyncOpenShape(c: Ctx, s: S, s': S)
    requires CtxOk(c)
  {
    var m := Merge(c.cfg, c.x, s.a.hist, s.b.e.sync);
    && s'.a.hist == m.hist
    && s'.a.e == s.a.e.(phase := Merged, peerSync := s.b.e.sync, merged := true, mergedLen := |m.hist|)
    && s'.a.acks == s.a.acks + {|m.hist|}
    && s'.a.over == s.a.over && s'.a.clean == (s.b.e.phase != Gone)
    && s'.ab == s.ab + [Pkt(Ack(|m.hist|), true)] && |s.ba| > 0 && s'.ba == s.ba[1..]
    && s'.b == s.b && s'.G == s.G && !s'.bad
  }

  lemma SyncOpenFacts(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.a.e.phase == Opened
    ensures SyncOpenShape(c, s, DeliverA(c, s))
  {
    HeadFacts(c, s);
    MergeFacts(c, s);
    reveal Base();
    var m := Merge(c.cfg, c.x, s.a.hist, s.b.e.sync);
    PkFacts(Ack(|m.hist|));
  }

  lemma SyncOpenB(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.a.e.phase == Opened
    ensures Base(c, DeliverA(c, s)) && Base(FlipC(c), Flip(DeliverA(c, s)))
  {
    HeadFacts(c, s); MergeFacts(c, s); SyncOpenFacts(c, s);
    reveal Base();
    var s' := DeliverA(c, s);
    assert Base(c, s');
    assert Base(FlipC(c), Flip(s'));
  }

  lemma SyncOpenC(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.a.e.phase == Opened
    ensures Chan(c, DeliverA(c, s)) && Chan(FlipC(c), Flip(DeliverA(c, s)))
  {
    HeadFacts(c, s); MergeFacts(c, s); SyncOpenFacts(c, s);
    reveal Base();
    var s' := DeliverA(c, s);
    var f := FlipC(c);
    var m := Merge(c.cfg, c.x, s.a.hist, s.b.e.sync);
    ChanOpen(c, s); ChanOpen(c, s');
    SendAckChan(c, s, s', [Pkt(Ack(|m.hist|), true)]);
    ChanOpen(f, Flip(s)); ChanOpen(f, Flip(s'));
    PopChan(f, Flip(s), Flip(s'));
  }

  lemma SyncOpenQ(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.a.e.phase == Opened
    ensures Queue(c, DeliverA(c, s)) && Queue(FlipC(c), Flip(DeliverA(c, s)))
  {
    HeadFacts(c, s); MergeFacts(c, s); SyncOpenFacts(c, s);
    reveal Base();
    var s' := DeliverA(c, s);
    var f := FlipC(c);
    var m := Merge(c.cfg, c.x, s.a.hist, s.b.e.sync);
    var pk := Pkt(Ack(|m.hist|), true);
    OrigPliesAppend(s.ab, pk);
    assert AckVals(s.ba) == AckVals(s.ba[1..]);
    QueueSame(c, s, s');
    if s.b.e.phase == Gone {
      QueueOpen(f, Flip(s'));
    } else {
      ChanOpen(c, s); ChanOpen(f, Flip(s));
      forall i | 0 <= i < |s.ba[1..]| ensures !(s.ba[1..][i].m.MoveMsg? && s.ba[1..][i].orig) {
        assert PktOk(f, Flip(s), s.ba[i + 1]);
      }
      NoOrig(s.ba[1..]);
      AckerFirst(f, Flip(s), Flip(s'), |m.hist|);
    }
  }

  // ---- a copy of the SYNC ----

  ghost predicate SyncCopyShape(c: Ctx, s: S, s': S) {
    && s'.a == s.a && s.a.e.mergedLen in s.a.acks
    && s'.ab == s.ab + [Pkt(Ack(s.a.e.mergedLen), true)] && |s.ba| > 0 && s'.ba == s.ba[1..]
    && s'.b == s.b && s'.G == s.G && !s'.bad
  }

  lemma SyncCopyFacts(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.a.e.phase != Opened && s.ba[0].m.Sync?
    ensures SyncCopyShape(c, s, DeliverA(c, s))
  {
    HeadFacts(c, s);
    reveal Base();
    PkFacts(Ack(s.a.e.mergedLen));
    assert s.a.acks + {s.a.e.mergedLen} == s.a.acks;
  }

  lemma SyncCopyInv(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.a.e.phase != Opened && s.ba[0].m.Sync?
    ensures Inv(c, DeliverA(c, s))
  {
    HeadFacts(c, s); SyncCopyFacts(c, s);
    var s' := DeliverA(c, s);
    var f := FlipC(c);
    var pk := Pkt(Ack(s.a.e.mergedLen), true);
    assert Base(c, s') && Base(f, Flip(s')) by { reveal Base(); }
    assert Chan(c, s') by {
      reveal Base();
      ChanOpen(c, s); ChanOpen(c, s');
      SendAckChan(c, s, s', [pk]);
    }
    assert Chan(f, Flip(s')) by {
      reveal Base();
      ChanOpen(f, Flip(s)); ChanOpen(f, Flip(s'));
      PopChan(f, Flip(s), Flip(s'));
    }
    assert Queue(c, s') by {
      OrigPliesAppend(s.ab, pk);
      assert AckVals(s.ba) == AckVals(s.ba[1..]);
      QueueSame(c, s, s');
    }
    assert Queue(f, Flip(s')) by {
      QueueOpen(f, Flip(s));
      assert Pend(s.a.e.held, s.ba[1..]) == Pend(s.a.e.held, s.ba);
      assert Flip(s').b.acks == Flip(s).b.acks + {pk.m.n};
      AckerCopy(f, Flip(s), Flip(s'), pk);
    }
  }

  // ---- the ACK of the SYNC: the sync window (P7) ----

  // P7, completeness: the peer's ACK of this side's SYNC differs from this side's length right
  // after its merge by at most one ply, and that ply belongs to the third seat. Without a mesh
  // the two are equal. `clean` says that the peer had not left the session when this side merged;
  // it is needed only when the peer's number is the lower one (finding F7 is the other case).
  lemma AckWindow(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.a.e.phase == Merged && s.ba[0].m.Ack?
    ensures var n := s.ba[0].m.n; var m := s.a.e.mergedLen;
      s.b.e.merged && n == s.b.e.mergedLen &&
      (c.cfg.kind != Mesh ==> n == m) &&
      (n > m ==> n == m + 1 && Third(c.cfg, c.x, c.y, m)) &&
      (n < m && s.a.clean ==> n == m - 1 && Third(c.cfg, c.x, c.y, n))
  {
    HeadFacts(c, s);
    reveal Base();
    var n := s.ba[0].m.n; var m := s.a.e.mergedLen;
    var f := FlipC(c);
    assert Base(f, Flip(s));
    assert s.b.clean;
    if c.cfg.kind == Mesh {
      if n > m {
        assert Third(c.cfg, c.x, c.y, m);
        if n > m + 1 { MeshRow(c.cfg, m); assert Third(c.cfg, c.x, c.y, m + 1); }
      }
      if n < m && s.a.clean {
        assert Third(c.cfg, c.x, c.y, n);
        if n < m - 1 { MeshRow(c.cfg, n); assert Third(c.cfg, c.x, c.y, n + 1); }
      }
    }
  }

  lemma AckMergedInv(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.a.e.phase == Merged && s.ba[0].m.Ack? && RulesOk(c)
    ensures Inv(c, DeliverA(c, s))
  {
    HeadFacts(c, s); AckWindow(c, s);
    var s' := DeliverA(c, s);
    var f := FlipC(c);
    var n := s.ba[0].m.n;
    PkFacts(Ack(0));
    assert !s'.bad by { reveal Base(); }
    assert s'.ab == s.ab && s'.ba == s.ba[1..] && s'.b == s.b && s'.G == s.G;
    if s'.a.e.phase == Playing {
      assert s'.a == s.a.(e := s.a.e.(phase := Playing, hiAck := n, ackQ := []));
      assert Base(c, s') && Base(f, Flip(s')) by { reveal Base(); }
      assert Chan(c, s') by {
        reveal Base();
        ChanOpen(c, s); ChanOpen(c, s');
        SendAckChan(c, s, s', []);
      }
      assert Chan(f, Flip(s')) by {
        reveal Base();
        ChanOpen(f, Flip(s)); ChanOpen(f, Flip(s'));
        PopChan(f, Flip(s), Flip(s'));
      }
      assert Queue(c, s') by {
        assert AckVals(s.ba) == [n] + AckVals(s.ba[1..]);
        QueueSame(c, s, s');
      }
      assert Queue(f, Flip(s')) by {
        reveal Base();
        assert Pend(s.a.e.held, s.ba[1..]) == Pend(s.a.e.held, s.ba);
        QueueSame(f, Flip(s), Flip(s'));
      }
    } else {
      assert s'.a == s.a.(e := s.a.e.(phase := Gone, held := None));
      assert Base(c, s') && Base(f, Flip(s')) by { reveal Base(); }
      assert Chan(c, s') by {
        ChanOpen(c, s); ChanOpen(c, s');
        GoneSenderChan(c, s, s');
      }
      assert Chan(f, Flip(s')) by {
        reveal Base();
        ChanOpen(f, Flip(s)); ChanOpen(f, Flip(s'));
        PopChan(f, Flip(s), Flip(s'));
      }
      assert Queue(c, s') by { QueueOpen(c, s'); }
      assert Queue(f, Flip(s')) by { QueueSame(f, Flip(s), Flip(s')); }
    }
  }

  // ---- an ACK while playing: the ACK queue ----

  lemma AckPlayingInv(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.a.e.phase == Playing && s.ba[0].m.Ack? && RulesOk(c)
    ensures Inv(c, DeliverA(c, s))
  {
    HeadFacts(c, s);
    var s' := DeliverA(c, s);
    var f := FlipC(c);
    var n := s.ba[0].m.n;
    PkFacts(Ack(0));
    QueueOpen(c, s);
    assert AckVals(s.ba) == [n] + AckVals(s.ba[1..]);
    var e := s.a.e;
    assert (e.ackQ != [] && n == e.ackQ[0] + 1) || n <= e.hiAck;
    assert !s'.bad by { reveal Base(); }
    assert s'.ab == s.ab && s'.ba == s.ba[1..] && s'.b == s.b && s'.G == s.G;
    assert s'.a.e.phase == Playing && s'.a.e.held == e.held && s'.a.hist == s.a.hist && s'.a.acks == s.a.acks && s'.a.e.merged == e.merged
      && s'.a.e.mergedLen == e.mergedLen && s'.a.e.sync == e.sync && s'.a.e.peerSync == e.peerSync && s'.a.over == s.a.over && s'.a.clean == s.a.clean;
    assert Base(c, s') && Base(f, Flip(s')) by { reveal Base(); }
    assert Chan(c, s') by {
      ChanOpen(c, s); ChanOpen(c, s');
      SendAckChan(c, s, s', []);
    }
    assert Chan(f, Flip(s')) by {
      ChanOpen(f, Flip(s)); ChanOpen(f, Flip(s'));
      PopChan(f, Flip(s), Flip(s'));
    }
    assert Queue(c, s') by { QueueSame(c, s, s'); }
    assert Queue(f, Flip(s')) by {
      assert Pend(s.a.e.held, s.ba[1..]) == Pend(s.a.e.held, s.ba);
      QueueSame(f, Flip(s), Flip(s'));
    }
  }

  // ---- a MOVE ----

  datatype MoveCase = Dup | Apply | Hold | HeldCopy

  // Row 3 of the MOVE table is on only without a mesh; there the ACK queue is empty whenever a
  // first MOVE of the next ply arrives (lemma RowThree below).
  ghost predicate RowThreeOk(c: Ctx, s: S)
    requires CtxOk(c) && CanDeliver(s)
  {
    c.r.queueRow && s.ba[0].m.MoveMsg? && s.ba[0].m.ply >= |s.a.hist| ==> s.a.e.ackQ == []
  }

  ghost predicate MoveShape(c: Ctx, s: S, k: MoveCase)
    requires CtxOk(c) && CanDeliver(s) && s.ba[0].m.MoveMsg?
  {
    var p := s.ba[0].m.ply; var en := s.ba[0].m.e; var orig := s.ba[0].orig;
    var L := |s.a.hist|; var e := s.a.e;
    && e.phase == Playing
    && p < |s.b.hist| && p < |s.G| && s.G[p] == en && OwnerOf(c.cfg, p) == c.y
    && var res := OnMove(c.cfg, c.r, c.x, c.y, s.a.hist, e, p, en);
    match k
    case Dup => p < L && res == Reply(s.a.hist, e, Ack(p + 1)) && (orig ==> e.held.None?)
    case Apply => p == L && orig && e.held.None? && res == Reply(s.a.hist + [en], e, Ack(L + 1)) && IsPrefix(s.a.hist + [en], s.G)
    case Hold => p == L + 1 && orig && e.held.None? && res == Keep(s.a.hist, e.(held := Some(Held(p, en))))
                 && c.cfg.kind == Mesh && Third(c.cfg, c.x, c.y, L)
    case HeldCopy => !orig && e.held == Some(Held(p, en)) && res == Keep(s.a.hist, e)
  }

  lemma MoveFacts(c: Ctx, s: S) returns (k: MoveCase)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.ba[0].m.MoveMsg? && RulesOk(c) && RowThreeOk(c, s)
    ensures MoveShape(c, s, k)
  {
    HeadFacts(c, s);
    reveal Base();
    var f := FlipC(c); var t := Flip(s);
    ChanOpen(f, t);
    var p := s.ba[0].m.ply; var en := s.ba[0].m.e; var orig := s.ba[0].orig;
    var L := |s.a.hist|; var e := s.a.e;
    assert Base(f, t);
    assert PktOk(f, t, t.ab[0]);
    assert s.b.hist[p] == s.G[p];
    assert Horizon(f, t, 0);
    assert forall q: nat :: Wit(t, q, 0) ==> e.held.Some? && e.held.v.ply == q;
    if p < L {
      assert s.a.hist[p] == s.G[p];
      if orig && e.held.Some? { assert e.held.v.ply < t.ab[0].m.ply; }
      k := Dup;
    } else if !orig {
      assert Wit(t, p, 0);
      k := HeldCopy;
    } else {
      if e.held.Some? {
        assert e.held.v.ply < t.ab[0].m.ply;
        MeshRow(c.cfg, L);
        assert OwnerOf(c.cfg, L + 2) == c.x;
        assert false;
      }
      assert OwnerOf(c.cfg, L) != c.x || p == L;
      if p > L {
        assert !Wit(t, L, 0);
        assert OwnerOf(c.cfg, L) != c.y;
        if c.cfg.kind != Mesh { TwoSides(c.cfg, L); assert false; }
        if p > L + 1 {
          assert !Wit(t, L + 1, 0);
          MeshRow(c.cfg, L);
          assert false;
        }
        k := Hold;
      } else {
        assert s.a.hist == s.G[..L];
        assert EntryOk(c.cfg, s.G[..L], s.G[L]);
        assert s.a.hist + [en] == s.G[..L + 1];
        k := Apply;
      }
    }
  }

  lemma MoveB(c: Ctx, s: S, k: MoveCase)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.ba[0].m.MoveMsg? && MoveShape(c, s, k)
    ensures Base(c, DeliverA(c, s)) && Base(FlipC(c), Flip(DeliverA(c, s)))
  {
    reveal Base();
    var s' := DeliverA(c, s);
    var p := s.ba[0].m.ply;
    PkFacts(Ack(p + 1));
    assert Base(c, s');
    assert Base(FlipC(c), Flip(s'));
  }

  lemma MoveC(c: Ctx, s: S, k: MoveCase)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.ba[0].m.MoveMsg? && MoveShape(c, s, k)
    ensures Chan(c, DeliverA(c, s)) && Chan(FlipC(c), Flip(DeliverA(c, s)))
  {
    reveal Base();
    var s' := DeliverA(c, s);
    var f := FlipC(c);
    var p := s.ba[0].m.ply; var en := s.ba[0].m.e;
    PkFacts(Ack(p + 1));
    var res := OnMove(c.cfg, c.r, c.x, c.y, s.a.hist, s.a.e, p, en);
    ChanOpen(c, s); ChanOpen(c, s');
    SendAckChan(c, s, s', Pk(res.out));
    ChanOpen(f, Flip(s)); ChanOpen(f, Flip(s'));
    PopChan(f, Flip(s), Flip(s'));
  }

  lemma MoveQ(c: Ctx, s: S, k: MoveCase)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.ba[0].m.MoveMsg? && MoveShape(c, s, k)
    ensures Queue(c, DeliverA(c, s))
  {
    reveal Base();
    var s' := DeliverA(c, s);
    var p := s.ba[0].m.ply; var en := s.ba[0].m.e;
    PkFacts(Ack(p + 1));
    var pk := Pkt(Ack(p + 1), true);
    OrigPliesAppend(s.ab, pk);
    assert AckVals(s.ba) == AckVals(s.ba[1..]);
    assert s'.ab == s.ab || s'.ab == s.ab + [pk];
    QueueSame(c, s, s');
  }

  lemma MoveQF(c: Ctx, s: S, k: MoveCase)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.ba[0].m.MoveMsg? && MoveShape(c, s, k)
    ensures Queue(FlipC(c), Flip(DeliverA(c, s)))
  {
    reveal Base();
    var s' := DeliverA(c, s);
    var f := FlipC(c); var t := Flip(s); var t' := Flip(s');
    var p := s.ba[0].m.ply; var en := s.ba[0].m.e; var orig := s.ba[0].orig;
    PkFacts(Ack(p + 1));
    var pk := Pkt(Ack(p + 1), true);
    if s.b.e.phase == Gone {
      QueueOpen(f, t');
    } else if k == Hold {
      assert Pend(s'.a.e.held, s.ba[1..]) == Pend(s.a.e.held, s.ba);
      assert s'.ab == s.ab;
      QueueSame(f, t, t');
    } else if k == HeldCopy {
      assert Pend(s'.a.e.held, s.ba[1..]) == Pend(s.a.e.held, s.ba);
      assert s'.ab == s.ab;
      QueueSame(f, t, t');
    } else if orig {
      assert Pend(s.a.e.held, s.ba) == [p] + OrigPlies(s.ba[1..]);
      assert Pend(s'.a.e.held, s.ba[1..]) == Pend(s.a.e.held, s.ba)[1..];
      AckerAnswer(f, t, t', p);
    } else {
      // a copy of a MOVE that this side has: its ACK is a copy for the sender
      QueueOpen(f, t);
      ChanOpen(f, t);
      var acks := AckVals(t.ba);
      var d := Virt(t.a.e, acks).v;
      assert QueueOk(f, t, d);
      assert Pend(s'.a.e.held, s.ba[1..]) == Pend(s.a.e.held, s.ba);
      assert PktOk(f, t, t.ab[0]);
      assert d.playing by {
        if t.a.e.phase == Playing {
          DrainHi(t.a.e.ackQ, t.a.e.hiAck, acks);
        } else {
          ChanOpen(c, s);
          assert acks != [];
          DrainHi([], acks[0], acks[1..]);
        }
      }
      if d.q != [] {
        assert d.q == Pend(s.a.e.held, s.ba);
        if s.a.e.held.Some? {
          assert d.q[0] == s.a.e.held.v.ply;
        } else {
          assert d.q[0] in OrigPlies(s.ba);
          OrigPliesMem(s.ba, d.q[0]);
          var j :| 0 <= j < |s.ba| && s.ba[j].orig && s.ba[j].m.MoveMsg? && s.ba[j].m.ply == d.q[0];
          assert t.ab[0].m.ply < t.ab[j].m.ply;
        }
        assert p < d.q[0];
      }
      assert p + 1 <= d.hi;
      assert t'.b.acks == t.b.acks + {p + 1};
      AckerCopy(f, t, t', pk);
    }
  }

  lemma MoveInv(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.ba[0].m.MoveMsg? && RulesOk(c) && RowThreeOk(c, s)
    ensures Inv(c, DeliverA(c, s))
  {
    var k := MoveFacts(c, s);
    MoveB(c, s, k); MoveC(c, s, k); MoveQ(c, s, k); MoveQF(c, s, k);
  }

  // ---- RESIGN or LEAVE: the ply tolerance ----

  // The ply of an honest RESIGN is at most `resignBack` below and `resignAhead` above the
  // receiver's length: 1 and 0 with two players, 2 and 0 with an AI seat, 2 and 2 in a mesh.
  lemma ResignFacts(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.ba[0].m.Resign? && RulesOk(c)
    ensures s.a.e.phase == Merged || s.a.e.phase == Playing
    ensures var r := s.ba[0].m.ply; var L := |s.a.hist|;
      r + c.r.resignBack >= L && r <= L + c.r.resignAhead &&
      (c.cfg.kind == TwoPlayers ==> L - 1 <= r <= L) &&
      (c.cfg.kind == AiSeat ==> L - 2 <= r <= L) &&
      (c.cfg.kind == Mesh ==> L - 2 <= r <= L + 2)
  {
    HeadFacts(c, s);
    reveal Base();
    var f := FlipC(c); var t := Flip(s);
    ChanOpen(f, t);
    var r := s.ba[0].m.ply; var L := |s.a.hist|;
    assert Base(f, t);
    assert PktOk(f, t, t.ab[0]);
    assert t.ab[0].m.Resign?;
    assert NoOwn(c.cfg, c.y, r, |s.G|);
    assert Horizon(f, t, 0);
    assert forall q: nat :: Wit(t, q, 0) ==> s.a.e.held.Some? && s.a.e.held.v.ply == q;
    if L > r {
      match c.cfg.kind {
        case TwoPlayers => if L >= r + 2 { TwoPlayersRow(c.cfg, r); TwoSides(c.cfg, r); TwoSides(c.cfg, r + 1); assert false; }
        case AiSeat => if L >= r + 3 { AiSeatRow(c.cfg, r); AiSeatRow(c.cfg, r + 1); assert false; }
        case Mesh => if L >= r + 3 { MeshRow(c.cfg, r); assert false; }
      }
    }
    if r > L {
      if c.cfg.kind != Mesh {
        TwoSides(c.cfg, L);
        assert !Wit(t, L, 0);
        assert false;
      } else if r >= L + 3 {
        MeshRow(c.cfg, L);
        assert !Wit(t, L, 0) || !Wit(t, L + 1, 0) || !Wit(t, L + 2, 0);
        assert false;
      }
    }
  }

  lemma ResignRecvInv(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanDeliver(s) && s.ba[0].m.Resign? && RulesOk(c)
    ensures Inv(c, DeliverA(c, s))
  {
    ResignFacts(c, s);
    var s' := DeliverA(c, s);
    var f := FlipC(c);
    PkFacts(Ack(0));
    assert s'.ab == s.ab && s'.ba == s.ba[1..] && s'.b == s.b && s'.G == s.G;
    assert s'.a == s.a.(e := s.a.e.(phase := Gone, held := None), over := true);
    assert !s'.bad by { reveal Base(); }
    assert Base(c, s') && Base(f, Flip(s')) by { reveal Base(); }
    assert Chan(c, s') by {
      ChanOpen(c, s); ChanOpen(c, s');
      GoneSenderChan(c, s, s');
    }
    assert Chan(f, Flip(s')) by {
      reveal Base();
      ChanOpen(f, Flip(s)); ChanOpen(f, Flip(s'));
      PopChan(f, Flip(s), Flip(s'));
    }
    assert Queue(c, s') by { QueueOpen(c, s'); }
    assert Queue(f, Flip(s')) by { QueueSame(f, Flip(s), Flip(s')); }
  }
}
