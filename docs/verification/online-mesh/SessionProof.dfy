// SessionProof.dfy: every step of Session.dfy keeps the invariant of SessionInv.dfy.

include "SessionInv.dfy"

module SessionProof {
  import opened Rules
  import opened Node
  import opened Session
  import opened SessionInv

  // ---- helpers on queues ----

  lemma PkFacts(m: Msg)
    ensures Pk([]) == [] && Pk([m]) == [Pkt(m, true)]
    ensures AckSet([]) == {} && AckSet([m]) == (if m.Ack? then {m.n} else {})
  {
    assert [m][1..] == [];
  }

  lemma AckValsAppend(ch: seq<Pkt>, p: Pkt)
    ensures AckVals(ch + [p]) == AckVals(ch) + (if p.m.Ack? then [p.m.n] else [])
  {
    if ch == [] {
      assert ch + [p] == [p];
      assert [p][1..] == [];
    } else {
      assert (ch + [p])[1..] == ch[1..] + [p];
      AckValsAppend(ch[1..], p);
    }
  }

  lemma OrigPliesAppend(ch: seq<Pkt>, p: Pkt)
    ensures OrigPlies(ch + [p]) == OrigPlies(ch) + (if p.m.MoveMsg? && p.orig then [p.m.ply] else [])
  {
    if ch == [] {
      assert ch + [p] == [p];
      assert [p][1..] == [];
    } else {
      assert (ch + [p])[1..] == ch[1..] + [p];
      OrigPliesAppend(ch[1..], p);
    }
  }

  lemma AckValsMem(ch: seq<Pkt>, n: nat)
    requires n in AckVals(ch)
    ensures exists i :: 0 <= i < |ch| && ch[i].m == Ack(n)
  {
    if ch[0].m.Ack? && ch[0].m.n == n {
    } else {
      AckValsMem(ch[1..], n);
      var i :| 0 <= i < |ch[1..]| && ch[1..][i].m == Ack(n);
      assert ch[i + 1].m == Ack(n);
    }
  }

  lemma AckValsNone(ch: seq<Pkt>)
    requires AckVals(ch) == []
    ensures forall i :: 0 <= i < |ch| ==> !ch[i].m.Ack?
  {
    if ch != [] {
      AckValsNone(ch[1..]);
      forall i | 0 <= i < |ch| ensures !ch[i].m.Ack? {
        if i > 0 { assert ch[i] == ch[1..][i - 1]; }
      }
    }
  }

  lemma AckValsSome(ch: seq<Pkt>)
    requires AckVals(ch) != []
    ensures exists j :: 0 <= j < |ch| && ch[j].m.Ack?
  {
    if !ch[0].m.Ack? {
      AckValsSome(ch[1..]);
      var j :| 0 <= j < |ch[1..]| && ch[1..][j].m.Ack?;
      assert ch[j + 1].m.Ack?;
    }
  }

  lemma OrigPliesMem(ch: seq<Pkt>, q: nat)
    requires q in OrigPlies(ch)
    ensures exists i :: 0 <= i < |ch| && ch[i].orig && ch[i].m.MoveMsg? && ch[i].m.ply == q
  {
    if ch[0].m.MoveMsg? && ch[0].orig && ch[0].m.ply == q {
    } else {
      OrigPliesMem(ch[1..], q);
      var i :| 0 <= i < |ch[1..]| && ch[1..][i].orig && ch[1..][i].m.MoveMsg? && ch[1..][i].m.ply == q;
      assert ch[i + 1] == ch[1..][i];
    }
  }

  // An ACK more at the end of the queue.
  lemma DrainAppend(q: seq<nat>, hi: nat, acks: seq<nat>, v: nat)
    requires Drain(q, hi, acks).Some?
    ensures var d := Drain(q, hi, acks).v;
      Drain(q, hi, acks + [v]) ==
        (if d.q != [] && v == d.q[0] + 1 then Some(DR(d.q[1..], if v > d.hi then v else d.hi, true))
         else if v <= d.hi then Some(DR(d.q, d.hi, true)) else None)
    ensures Drain(q, hi, acks).v.playing
    decreases |acks|
  {
    if acks == [] {
      assert acks + [v] == [v];
      assert [v][1..] == [];
    } else {
      assert (acks + [v])[0] == acks[0];
      assert (acks + [v])[1..] == acks[1..] + [v];
      var n := acks[0];
      if q != [] && n == q[0] + 1 { DrainAppend(q[1..], if n > hi then n else hi, acks[1..], v); }
      else { DrainAppend(q, hi, acks[1..], v); }
    }
  }

  // A MOVE more at the end of the sender's ACK queue; no ACK in flight can be its ACK.
  lemma DrainPush(q: seq<nat>, hi: nat, acks: seq<nat>, p: nat)
    requires Drain(q, hi, acks).Some?
    requires forall i :: 0 <= i < |acks| ==> acks[i] <= p
    ensures Drain(q + [p], hi, acks) == Some(DR(Drain(q, hi, acks).v.q + [p], Drain(q, hi, acks).v.hi, true))
    decreases |acks|
  {
    if acks != [] {
      var n := acks[0];
      if q != [] && n == q[0] + 1 {
        assert (q + [p])[1..] == q[1..] + [p];
        DrainPush(q[1..], if n > hi then n else hi, acks[1..], p);
      } else {
        DrainPush(q, hi, acks[1..], p);
      }
    } else {
      assert Drain(q, hi, acks).v.playing;
    }
  }

  lemma DrainHi(q: seq<nat>, hi: nat, acks: seq<nat>)
    requires Drain(q, hi, acks).Some?
    ensures Drain(q, hi, acks).v.hi >= hi && Drain(q, hi, acks).v.playing
    decreases |acks|
  {
    if acks != [] {
      var n := acks[0];
      if q != [] && n == q[0] + 1 { DrainHi(q[1..], if n > hi then n else hi, acks[1..]); }
      else { DrainHi(q, hi, acks[1..]); }
    }
  }

  // Wit depends only on the receiver's held MOVE and on the queue before position i.
  lemma WitSame(s: S, s': S, i: nat)
    requires i <= |s.ab| && i <= |s'.ab| && s.ab[..i] == s'.ab[..i] && s.b.e.held == s'.b.e.held
    ensures forall q: nat :: Wit(s, q, i) <==> Wit(s', q, i)
  {
    forall q: nat ensures Wit(s, q, i) <==> Wit(s', q, i) {
      if Wit(s, q, i) && !(s.b.e.held.Some? && s.b.e.held.v.ply == q) {
        var j :| 0 <= j < i && s.ab[j].orig && s.ab[j].m.MoveMsg? && s.ab[j].m.ply == q;
        assert s'.ab[j] == s'.ab[..i][j] == s.ab[..i][j] == s.ab[j];
      }
      if Wit(s', q, i) && !(s'.b.e.held.Some? && s'.b.e.held.v.ply == q) {
        var j :| 0 <= j < i && s'.ab[j].orig && s'.ab[j].m.MoveMsg? && s'.ab[j].m.ply == q;
        assert s.ab[j] == s.ab[..i][j] == s'.ab[..i][j] == s'.ab[j];
      }
    }
  }

  // ---- Open ----

  lemma OpenB(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanOpen(s)
    ensures Base(c, OpenA(s)) && Base(FlipC(c), Flip(OpenA(s)))
  {
    reveal Base();
    PkFacts(Sync(s.a.hist));
  }

  lemma OpenC(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanOpen(s)
    ensures Chan(c, OpenA(s)) && Chan(FlipC(c), Flip(OpenA(s)))
  {
    reveal Base(); reveal Chan();
    var s' := OpenA(s);
    PkFacts(Sync(s.a.hist));
    assert s'.ab == [Pkt(Sync(s.a.hist), true)];
    assert AckVals(s'.ab) == [] by { assert s'.ab[1..] == []; }
    assert Chan(c, s');
    forall i | 0 <= i < |s.ba| ensures PktOk(FlipC(c), Flip(s'), s.ba[i]) { assert PktOk(FlipC(c), Flip(s), s.ba[i]); }
    assert Chan(FlipC(c), Flip(s'));
  }

  lemma OpenQ(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanOpen(s)
    ensures Queue(c, OpenA(s)) && Queue(FlipC(c), Flip(OpenA(s)))
  {
    reveal Base(); reveal Queue();
    var s' := OpenA(s);
    PkFacts(Sync(s.a.hist));
    assert s'.ab == [Pkt(Sync(s.a.hist), true)];
    assert AckVals(s'.ab) == [] by { assert s'.ab[1..] == []; }
    assert OrigPlies(s'.ab) == [] by { assert s'.ab[1..] == []; }
  }

  // PktOk of the unchanged packets, when the fields that PktOk reads only grew.
  lemma PktKeep(c: Ctx, s: S, s': S)
    requires CtxOk(c)
    requires forall i :: 0 <= i < |s.ab| ==> PktOk(c, s, s.ab[i])
    requires IsPrefix(s.a.hist, s'.a.hist) && s.a.acks <= s'.a.acks && s'.a.e.sync == s.a.e.sync
    requires (s.a.e.phase != Closed ==> s'.a.e.phase != Closed) && (s.b.e.merged ==> s'.b.e.merged)
    ensures forall i :: 0 <= i < |s.ab| ==> PktOk(c, s', s.ab[i])
  {
    forall i | 0 <= i < |s.ab| ensures PktOk(c, s', s.ab[i]) { assert PktOk(c, s, s.ab[i]); }
  }

  // ---- Leave ----

  lemma LeaveB(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanLeave(s)
    ensures Base(c, LeaveA(s)) && Base(FlipC(c), Flip(LeaveA(s)))
  { reveal Base(); }

  lemma LeaveC(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanLeave(s)
    ensures Chan(c, LeaveA(s)) && Chan(FlipC(c), Flip(LeaveA(s)))
  {
    reveal Chan();
    var s' := LeaveA(s);
    PktKeep(c, s, s');
    PktKeep(FlipC(c), Flip(s), Flip(s'));
    if s.b.e.phase != Gone && s.b.e.merged {
      forall i | 0 <= i < |s.ab| ensures Horizon(c, s', i) { assert Horizon(c, s, i); WitSame(s, s', i); }
    }
    assert ChanPk(c, s') && ChanFirst(c, s') && ChanAck(c, s') && ChanOrd(c, s') && ChanHor(c, s') && ChanRes(c, s') && ChanWit(c, s');
    var f := FlipC(c); var t' := Flip(s');
    assert ChanPk(f, t') && ChanFirst(f, t') && ChanAck(f, t') && ChanOrd(f, t') && ChanHor(f, t') && ChanRes(f, t') && ChanWit(f, t');
  }

  lemma LeaveQ(c: Ctx, s: S)
    requires CtxOk(c) && Inv(c, s) && CanLeave(s)
    ensures Queue(c, LeaveA(s)) && Queue(FlipC(c), Flip(LeaveA(s)))
  { reveal Queue(); }

  // ---- the third side moves ----

  lemma ThirdB(c: Ctx, s: S, en: Entry)
    requires CtxOk(c) && Inv(c, s) && CanThird(c, s, en)
    ensures Base(c, ThirdMove(s, en)) && Base(FlipC(c), Flip(ThirdMove(s, en)))
  {
    reveal Base();
    ValidAppend(c.cfg, s.G, en);
  }

  lemma ThirdC(c: Ctx, s: S, en: Entry)
    requires CtxOk(c) && Inv(c, s) && CanThird(c, s, en)
    ensures Chan(c, ThirdMove(s, en)) && Chan(FlipC(c), Flip(ThirdMove(s, en)))
  {
    reveal Chan();
    var s' := ThirdMove(s, en);
    PktKeep(c, s, s');
    PktKeep(FlipC(c), Flip(s), Flip(s'));
    if s.b.e.phase != Gone && s.b.e.merged {
      forall i | 0 <= i < |s.ab| ensures Horizon(c, s', i) { assert Horizon(c, s, i); WitSame(s, s', i); }
    }
    WitSame(s, s', |s.ab|);
    if s.a.e.phase != Gone && s.a.e.merged {
      forall i | 0 <= i < |s.ba| ensures Horizon(FlipC(c), Flip(s'), i) { assert Horizon(FlipC(c), Flip(s), i); WitSame(Flip(s), Flip(s'), i); }
    }
    WitSame(Flip(s), Flip(s'), |s.ba|);
    assert ChanPk(c, s') && ChanFirst(c, s') && ChanAck(c, s') && ChanOrd(c, s') && ChanHor(c, s') && ChanRes(c, s') && ChanWit(c, s');
    var f := FlipC(c); var t' := Flip(s');
    assert ChanPk(f, t') && ChanFirst(f, t') && ChanAck(f, t') && ChanOrd(f, t') && ChanHor(f, t') && ChanRes(f, t') && ChanWit(f, t');
  }

  lemma ThirdQ(c: Ctx, s: S, en: Entry)
    requires CtxOk(c) && Inv(c, s) && CanThird(c, s, en)
    ensures Queue(c, ThirdMove(s, en)) && Queue(FlipC(c), Flip(ThirdMove(s, en)))
  { reveal Queue(); }

  // =====================================================================================
  // Generic lemmas on one direction a -> b
  // =====================================================================================

  ghost predicate ChanAll(c: Ctx, s: S)
    requires CtxOk(c)
  {
    ChanPk(c, s) && ChanFirst(c, s) && ChanAck(c, s) && ChanOrd(c, s) && ChanHor(c, s) && ChanRes(c, s) && ChanWit(c, s)
  }

  lemma ChanOpen(c: Ctx, s: S)
    requires CtxOk(c)
    ensures Chan(c, s) <==> ChanAll(c, s)
  { reveal Chan(); }

  lemma HorMono(c: Ctx, s: S, s': S, i: nat)
    requires CtxOk(c) && i < |s.ab| && i < |s'.ab| && s.ab[..i + 1] == s'.ab[..i + 1]
    requires s.b.e.held == s'.b.e.held && |s.b.hist| <= |s'.b.hist|
    requires Horizon(c, s, i)
    ensures Horizon(c, s', i)
  {
    assert s.ab[i] == s.ab[..i + 1][i] == s'.ab[i];
    assert s.ab[..i] == s.ab[..i + 1][..i] == s'.ab[..i];
    WitSame(s, s', i);
  }

  // The receiver b took the first packet of ab. The sender a and G did not change.
  lemma PopChan(c: Ctx, s: S, s': S)
    requires CtxOk(c) && ChanAll(c, s)
    requires |s.ab| > 0 && s'.ab == s.ab[1..] && s'.G == s.G && s'.a == s.a
    requires InSession(s.b.e.phase) && IsPrefix(s.b.hist, s'.b.hist)
    requires s.b.e.merged ==> s'.b.e.merged
    requires s'.b.e.phase != Closed && s'.b.e.phase != Opened
    requires s'.b.e.phase == Merged ==> !s.ab[0].m.Ack? && !s.ab[0].m.MoveMsg? && (s.b.e.phase == Opened || s.b.e.phase == Merged)
    requires s'.b.e.held == s.b.e.held || s'.b.e.held.None?
             || (s.b.e.held.None? && s.ab[0].orig && s.ab[0].m.MoveMsg? && s'.b.e.held.v.ply == s.ab[0].m.ply)
    requires s'.b.e.phase != Gone && s.b.e.held.Some? && s'.b.e.held != s.b.e.held ==> s.b.e.held.v.ply < |s'.b.hist|
    requires s'.b.e.phase != Gone && s.ab[0].orig && s.ab[0].m.MoveMsg? ==>
               s.ab[0].m.ply < |s'.b.hist| || (s'.b.e.held.Some? && s'.b.e.held.v.ply == s.ab[0].m.ply)
    requires !s.b.e.merged && s'.b.e.merged ==> |s.a.e.sync| <= |s'.b.hist|
    ensures ChanAll(c, s')
  {
    assert forall i :: 0 <= i < |s'.ab| ==> s'.ab[i] == s.ab[i + 1];
    forall i | 0 <= i < |s'.ab| ensures PktOk(c, s', s'.ab[i]) { assert PktOk(c, s, s.ab[i + 1]); }
    // ChanAck
    if s'.b.e.phase == Merged {
      assert AckVals(s'.ab) == AckVals(s.ab);
      forall i | 0 <= i < |s'.ab| && s'.ab[i].m.MoveMsg? ensures exists j :: 0 <= j < i && s'.ab[j].m.Ack? {
        var j :| 0 <= j < i + 1 && s.ab[j].m.Ack?;
        assert s'.ab[j - 1].m.Ack?;
      }
    }
    // ChanOrd
    forall i, j | 0 <= i < j < |s'.ab| && s'.ab[j].orig && s'.ab[j].m.MoveMsg? && s'.ab[i].m.MoveMsg?
      ensures s'.ab[i].m.ply < s'.ab[j].m.ply
    { assert s.ab[i + 1].m.ply < s.ab[j + 1].m.ply; }
    if s'.b.e.held.Some? {
      forall j | 0 <= j < |s'.ab| && s'.ab[j].orig && s'.ab[j].m.MoveMsg? ensures s'.b.e.held.v.ply < s'.ab[j].m.ply {
        if s'.b.e.held == s.b.e.held { assert s.b.e.held.v.ply < s.ab[j + 1].m.ply; }
        else { assert s.ab[0].m.ply < s.ab[j + 1].m.ply; }
      }
    }
    // Wit after the pop
    if s'.b.e.phase != Gone {
      forall q: nat, i: nat | i < |s.ab| && Wit(s, q, i + 1) && |s'.b.hist| <= q ensures Wit(s', q, i) {
        PopWit(s, s', q, i);
      }
    }
    // ChanHor
    if s'.b.e.phase != Gone && s'.b.e.merged {
      forall i | 0 <= i < |s'.ab| ensures Horizon(c, s', i) {
        var p := s.ab[i + 1];
        if s.b.e.merged {
          assert Horizon(c, s, i + 1);
        } else {
          assert !p.m.MoveMsg? by { assert PktOk(c, s, p); }
          if p.m.Resign? { assert NoOwn(c.cfg, c.x, |s.a.e.sync|, p.m.ply); }
        }
      }
    }
    assert ChanRes(c, s') by {
      forall i | 0 <= i < |s'.ab| && s'.ab[i].m.Resign? ensures s'.a.over && NoOwn(c.cfg, c.x, s'.ab[i].m.ply, |s'.G|) {
        assert s.ab[i + 1].m.Resign?;
      }
      if !s'.b.e.merged {
        forall i | 0 <= i < |s'.ab| && s'.ab[i].m.Resign? ensures NoOwn(c.cfg, c.x, |s'.a.e.sync|, s'.ab[i].m.ply) {
          assert s.ab[i + 1].m.Resign?;
        }
      }
    }
    // ChanWit
    if s'.a.e.phase == Playing && s'.b.e.phase != Gone {
      forall q: nat | |s'.b.hist| <= q < |s'.G| && OwnerOf(c.cfg, q) == c.x ensures Wit(s', q, |s'.ab|) {
        assert Wit(s, q, |s.ab|);
        PopWit(s, s', q, |s.ab| - 1);
      }
    }
  }

  lemma PopWit(s: S, s': S, q: nat, i: nat)
    requires |s.ab| > 0 && s'.ab == s.ab[1..] && i < |s.ab| && Wit(s, q, i + 1) && |s'.b.hist| <= q
    requires s'.b.e.held == s.b.e.held || s'.b.e.held.None?
             || (s.b.e.held.None? && s.ab[0].orig && s.ab[0].m.MoveMsg? && s'.b.e.held.v.ply == s.ab[0].m.ply)
    requires s.b.e.held.Some? && s'.b.e.held != s.b.e.held ==> s.b.e.held.v.ply < |s'.b.hist|
    requires s.ab[0].orig && s.ab[0].m.MoveMsg? ==>
               s.ab[0].m.ply < |s'.b.hist| || (s'.b.e.held.Some? && s'.b.e.held.v.ply == s.ab[0].m.ply)
    ensures Wit(s', q, i)
  {
    if s.b.e.held.Some? && s.b.e.held.v.ply == q {
    } else {
      var j :| 0 <= j < i + 1 && s.ab[j].orig && s.ab[j].m.MoveMsg? && s.ab[j].m.ply == q;
      if j > 0 { assert s'.ab[j - 1] == s.ab[j]; }
    }
  }

  // The sender a changed, possibly sent one ACK or a copy of its SYNC, and nothing else:
  // b, G and the rest of ab stay.
  lemma SendAckChan(c: Ctx, s: S, s': S, out: seq<Pkt>)
    requires CtxOk(c) && ChanAll(c, s)
    requires s'.ab == s.ab + out && s'.G == s.G && s'.b == s.b
    requires out == [] || (|out| == 1 && ((out[0].m.Ack? && out[0].m.n in s'.a.acks) || out[0].m == Sync(s'.a.e.sync)))
    requires s.a.acks <= s'.a.acks && IsPrefix(s.a.hist, s'.a.hist) && s'.a.e.sync == s.a.e.sync
    requires (s.a.e.phase == Closed) == (s'.a.e.phase == Closed) && s'.a.over == s.a.over
    requires s.a.e.merged ==> s'.a.e.merged && s'.a.e.mergedLen == s.a.e.mergedLen
    requires !s.a.e.merged && s'.a.e.merged ==> |out| == 1 && out[0].m == Ack(s'.a.e.mergedLen)
    requires out != [] && out[0].m.Ack? ==> s'.a.e.merged
    requires out != [] && out[0].m.Sync? ==> s'.a.e.phase != Closed
    requires s'.a.e.phase == Playing && s.a.e.phase != Playing && s.b.e.phase != Gone ==> NoOwn(c.cfg, c.x, |s.b.hist|, |s.G|)
    ensures ChanAll(c, s')
  {
    PktKeep(c, s, s');
    forall i | 0 <= i < |s'.ab| ensures PktOk(c, s', s'.ab[i]) {
      if i < |s.ab| { assert s'.ab[i] == s.ab[i]; }
    }
    if s.b.e.phase == Closed || s.b.e.phase == Opened || s.b.e.phase == Merged {
      if out != [] {
        AckValsAppend(s.ab, out[0]);
        assert s'.ab == s.ab + [out[0]];
      } else {
        assert s'.ab == s.ab;
      }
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
    if s'.b.e.phase != Gone && s'.b.e.merged {
      forall i | 0 <= i < |s'.ab| ensures Horizon(c, s', i) {
        if i < |s.ab| { assert Horizon(c, s, i); HorMono(c, s, s', i); }
      }
    }
    assert ChanRes(c, s') by {
      forall i | 0 <= i < |s'.ab| && s'.ab[i].m.Resign? ensures s'.a.over && NoOwn(c.cfg, c.x, s'.ab[i].m.ply, |s'.G|) {
        assert s'.ab[i] == s.ab[i];
      }
      if !s'.b.e.merged {
        forall i | 0 <= i < |s'.ab| && s'.ab[i].m.Resign? ensures NoOwn(c.cfg, c.x, |s'.a.e.sync|, s'.ab[i].m.ply) {
          assert s'.ab[i] == s.ab[i];
        }
      }
    }
    if s'.a.e.phase == Playing && s'.b.e.phase != Gone {
      forall q: nat | |s'.b.hist| <= q < |s'.G| && OwnerOf(c.cfg, q) == c.x ensures Wit(s', q, |s'.ab|) {
        if s.a.e.phase == Playing {
          assert Wit(s, q, |s.ab|);
          assert s.ab[..|s.ab|] == s.ab == s'.ab[..|s.ab|];
          WitSame(s, s', |s.ab|);
          WitUp(s', q, |s.ab|, |s'.ab|);
        }
      }
    }
  }

  lemma WitUp(s: S, q: nat, i: nat, k: nat)
    requires i <= k <= |s.ab| && Wit(s, q, i)
    ensures Wit(s, q, k)
  {}

  // =====================================================================================
  // Generic lemmas on the ACK queue of a (b acknowledges)
  // =====================================================================================

  lemma VirtAppend(e: End, acks: seq<nat>, v: nat)
    requires Virt(e, acks).Some?
    ensures var d := Virt(e, acks).v;
      Virt(e, acks + [v]) ==
        (if !d.playing then Some(DR([], v, true))
         else if d.q != [] && v == d.q[0] + 1 then Some(DR(d.q[1..], if v > d.hi then v else d.hi, true))
         else if v <= d.hi then Some(DR(d.q, d.hi, true)) else None)
  {
    if e.phase == Playing {
      DrainAppend(e.ackQ, e.hiAck, acks, v);
    } else if acks == [] {
      assert acks + [v] == [v];
      assert [v][1..] == [];
    } else {
      assert (acks + [v])[0] == acks[0];
      assert (acks + [v])[1..] == acks[1..] + [v];
      DrainAppend([], acks[0], acks[1..], v);
    }
  }

  lemma QueueOpen(c: Ctx, s: S)
    requires CtxOk(c)
    ensures Queue(c, s) <==> (s.a.e.phase != Gone ==> Virt(s.a.e, AckVals(s.ba)).Some? && QueueOk(c, s, Virt(s.a.e, AckVals(s.ba)).v))
  { reveal Queue(); }

  // Nothing that the queue invariant reads has changed, except that a's history grew by moves of other seats.
  lemma QueueSame(c: Ctx, s: S, s': S)
    requires CtxOk(c) && Queue(c, s)
    requires s'.a.e.phase != Gone ==> s.a.e.phase != Gone && Virt(s'.a.e, AckVals(s'.ba)) == Virt(s.a.e, AckVals(s.ba))
    requires IsPrefix(s.a.hist, s'.a.hist) && NoOwn(c.cfg, c.x, |s.a.hist|, |s'.a.hist|)
    requires s'.b.acks == s.b.acks
    requires s'.b.e.phase != Gone ==> s.b.e.phase != Gone && Pend(s'.b.e.held, s'.ab) == Pend(s.b.e.held, s.ab)
    ensures Queue(c, s')
  {
    QueueOpen(c, s); QueueOpen(c, s');
  }

  // b sent an ACK that a will read as a copy.
  lemma AckerCopy(c: Ctx, s: S, s': S, pk: Pkt)
    requires CtxOk(c) && Queue(c, s) && pk.m.Ack?
    requires s'.a == s.a && s'.ba == s.ba + [pk] && s'.b.acks == s.b.acks + {pk.m.n}
    requires s'.b.e.phase != Gone ==> s.b.e.phase != Gone && Pend(s'.b.e.held, s'.ab) == Pend(s.b.e.held, s.ab)
    requires s.a.e.phase != Gone ==>
               Virt(s.a.e, AckVals(s.ba)).Some? &&
               var d := Virt(s.a.e, AckVals(s.ba)).v; d.playing && pk.m.n <= d.hi && (d.q != [] ==> pk.m.n <= d.q[0])
    ensures Queue(c, s')
  {
    QueueOpen(c, s); QueueOpen(c, s');
    if s.a.e.phase != Gone {
      AckValsAppend(s.ba, pk);
      VirtAppend(s.a.e, AckVals(s.ba), pk.m.n);
    }
  }

  // b answered the oldest MOVE of a that it had not answered yet.
  lemma AckerAnswer(c: Ctx, s: S, s': S, q: nat)
    requires CtxOk(c) && Queue(c, s)
    requires s'.a == s.a && s'.ba == s.ba + [Pkt(Ack(q + 1), true)] && s'.b.acks == s.b.acks + {q + 1}
    requires s.b.e.phase != Gone && Pend(s.b.e.held, s.ab) != [] && Pend(s.b.e.held, s.ab)[0] == q
    requires s'.b.e.phase != Gone ==> Pend(s'.b.e.held, s'.ab) == Pend(s.b.e.held, s.ab)[1..]
    ensures Queue(c, s')
  {
    QueueOpen(c, s); QueueOpen(c, s');
    if s.a.e.phase != Gone {
      var d := Virt(s.a.e, AckVals(s.ba)).v;
      AckValsAppend(s.ba, Pkt(Ack(q + 1), true));
      VirtAppend(s.a.e, AckVals(s.ba), q + 1);
      assert QueueOk(c, s, d);
      assert d.q == Pend(s.b.e.held, s.ab);
      assert d.q[0] == q;
      assert d.playing by {
        var acks := AckVals(s.ba);
        if s.a.e.phase == Playing { DrainHi(s.a.e.ackQ, s.a.e.hiAck, acks); }
        else if acks != [] { DrainHi([], acks[0], acks[1..]); }
      }
      var d' := DR(d.q[1..], if q + 1 > d.hi then q + 1 else d.hi, true);
      assert Virt(s'.a.e, AckVals(s'.ba)) == Some(d');
      forall p: nat | p < |s.a.hist| && OwnerOf(c.cfg, p) == c.x && (d'.q == [] || p < d'.q[0]) ensures p + 1 <= d'.hi {
        if p > q {
          assert p in d.q;
          var k :| 0 <= k < |d.q| && d.q[k] == p;
          assert k >= 1;
          assert d'.q[k - 1] == p;
          assert d'.q[0] <= p;
        }
      }
      if d'.q != [] {
        assert d'.q[0] == d.q[1];
        forall p: nat | d'.q[0] <= p < |s.a.hist| && OwnerOf(c.cfg, p) == c.x ensures p in d'.q {
          assert p in d.q;
          var k :| 0 <= k < |d.q| && d.q[k] == p;
          assert k >= 1;
          assert d'.q[k - 1] == p;
        }
      }
      forall t | t in d'.q ensures t < |s.a.hist| {
        var k :| 0 <= k < |d'.q| && d'.q[k] == t;
        assert d.q[k + 1] == t;
        assert d.q[k + 1] in d.q;
      }
      assert Increasing(d'.q) by {
        forall i, j | 0 <= i < j < |d'.q| ensures d'.q[i] < d'.q[j] { assert d.q[i + 1] < d.q[j + 1]; }
      }
      forall n | n in s'.b.acks && d'.q != [] ensures n <= d'.q[0] {
        assert d.q[0] < d.q[1];
      }
      assert QueueOk(c, s', d');
    }
  }

  // b sent the ACK of a's SYNC: the first ACK that a will read.
  lemma AckerFirst(c: Ctx, s: S, s': S, m: nat)
    requires CtxOk(c) && Queue(c, s)
    requires s.a.e.phase != Playing && AckVals(s.ba) == []
    requires s'.a == s.a && s'.ba == s.ba + [Pkt(Ack(m), true)] && s'.b.acks == {m}
    requires s'.b.e.phase != Gone ==> Pend(s'.b.e.held, s'.ab) == []
    requires forall p: nat :: p < |s.a.hist| && OwnerOf(c.cfg, p) == c.x ==> p + 1 <= m
    ensures Queue(c, s')
  {
    QueueOpen(c, s); QueueOpen(c, s');
    if s.a.e.phase != Gone {
      AckValsAppend(s.ba, Pkt(Ack(m), true));
      VirtAppend(s.a.e, AckVals(s.ba), m);
    }
  }

  // a made a move and sent it: one more MOVE at the end of its ACK queue.
  lemma OwnerPush(c: Ctx, s: S, s': S, p: nat, en: Entry)
    requires CtxOk(c) && Queue(c, s) && s.a.e.phase == Playing
    requires p == |s.a.hist| && s'.a.hist == s.a.hist + [en] && s'.a.e == s.a.e.(ackQ := s.a.e.ackQ + [p])
    requires s'.ba == s.ba && s'.b == s.b && s'.ab == s.ab + [Pkt(MoveMsg(p, en), true)]
    requires forall n :: n in s.b.acks ==> n <= p
    requires forall i :: 0 <= i < |s.ba| && s.ba[i].m.Ack? ==> s.ba[i].m.n <= p
    ensures Queue(c, s')
  {
    QueueOpen(c, s); QueueOpen(c, s');
    var acks := AckVals(s.ba);
    forall i | 0 <= i < |acks| ensures acks[i] <= p {
      AckValsMem(s.ba, acks[i]);
    }
    DrainPush(s.a.e.ackQ, s.a.e.hiAck, acks, p);
    var d := Virt(s.a.e, acks).v;
    var d' := DR(d.q + [p], d.hi, true);
    assert Virt(s'.a.e, AckVals(s'.ba)) == Some(d');
    OrigPliesAppend(s.ab, Pkt(MoveMsg(p, en), true));
    assert QueueOk(c, s, d);
    if d.q != [] { assert d'.q[0] == d.q[0]; } else { assert d'.q[0] == p; }
    forall t | t in d.q ensures t < p {}
    assert Increasing(d'.q) by {
      forall i, j | 0 <= i < j < |d'.q| ensures d'.q[i] < d'.q[j] {
        if j < |d.q| { assert d'.q[i] == d.q[i] && d'.q[j] == d.q[j]; }
        else { assert d'.q[i] == d.q[i]; assert d.q[i] in d.q; }
      }
    }
    forall t | t in d'.q ensures t < |s'.a.hist| {
      var k :| 0 <= k < |d'.q| && d'.q[k] == t;
      if k < |d.q| { assert d.q[k] == t; assert t in d.q; }
    }
    forall q: nat | q < |s'.a.hist| && OwnerOf(c.cfg, q) == c.x && q < d'.q[0] ensures q + 1 <= d'.hi {
      if d.q != [] { assert d.q[0] in d.q; }
      DrainHi(s.a.e.ackQ, s.a.e.hiAck, acks);
      assert q < |s.a.hist|;
    }
    forall q: nat | d'.q != [] && d'.q[0] <= q < |s'.a.hist| && OwnerOf(c.cfg, q) == c.x ensures q in d'.q {
      if q == p { assert d'.q[|d.q|] == p; }
      else { assert q in d.q; var k :| 0 <= k < |d.q| && d.q[k] == q; assert d'.q[k] == q; }
    }
    assert QueueOk(c, s', d');
  }

  // The receiver b learned moves outside the session, and its held MOVE was applied if it fits.
  lemma GrowChan(c: Ctx, s: S, s': S)
    requires CtxOk(c) && ChanAll(c, s)
    requires s'.ab == s.ab && s'.G == s.G && s'.a == s.a
    requires IsPrefix(s.b.hist, s'.b.hist) && s'.b.e.phase == s.b.e.phase && s'.b.e.merged == s.b.e.merged
    requires s'.b.e.held == s.b.e.held || (s'.b.e.held.None? && s.b.e.held.v.ply < |s'.b.hist|)
    ensures ChanAll(c, s')
  {
    forall i | 0 <= i < |s.ab| ensures PktOk(c, s', s.ab[i]) { assert PktOk(c, s, s.ab[i]); }
    forall q: nat, i: nat | i <= |s.ab| && Wit(s, q, i) && |s'.b.hist| <= q ensures Wit(s', q, i) {}
    if s'.b.e.phase != Gone && s'.b.e.merged {
      forall i | 0 <= i < |s'.ab| ensures Horizon(c, s', i) { assert Horizon(c, s, i); }
    }
    assert ChanRes(c, s');
    assert ChanWit(c, s');
  }

  lemma NoAcks(ch: seq<Pkt>)
    requires forall i :: 0 <= i < |ch| ==> !ch[i].m.Ack?
    ensures AckVals(ch) == []
  {
    if ch != [] {
      assert forall i :: 0 <= i < |ch[1..]| ==> ch[1..][i] == ch[i + 1];
      NoAcks(ch[1..]);
    }
  }

  lemma NoOrig(ch: seq<Pkt>)
    requires forall i :: 0 <= i < |ch| ==> !(ch[i].m.MoveMsg? && ch[i].orig)
    ensures OrigPlies(ch) == []
  {
    if ch != [] {
      assert forall i :: 0 <= i < |ch[1..]| ==> ch[1..][i] == ch[i + 1];
      NoOrig(ch[1..]);
    }
  }

  // Chan of a -> b reads neither ba nor `bad`.
  lemma ChanFrame(c: Ctx, s: S, s': S)
    requires CtxOk(c) && Chan(c, s)
    requires s'.ab == s.ab && s'.a == s.a && s'.b == s.b && s'.G == s.G
    ensures Chan(c, s')
  {
    ChanOpen(c, s); ChanOpen(c, s');
    forall i | 0 <= i < |s.ab| ensures PktOk(c, s', s.ab[i]) { assert PktOk(c, s, s.ab[i]); }
    forall q: nat, i: nat | i <= |s.ab| ensures Wit(s, q, i) <==> Wit(s', q, i) {}
    if s'.b.e.phase != Gone && s'.b.e.merged {
      forall i | 0 <= i < |s'.ab| ensures Horizon(c, s', i) { assert Horizon(c, s, i); }
    }
    assert ChanRes(c, s');
    assert ChanWit(c, s');
  }

  // The sender a left the session or its game ended; the queue stays as it is.
  lemma GoneSenderChan(c: Ctx, s: S, s': S)
    requires CtxOk(c) && ChanAll(c, s) && InSession(s.a.e.phase)
    requires s'.ab == s.ab && s'.b == s.b && s'.G == s.G
    requires s'.a.e == s.a.e.(phase := Gone, held := None) && s'.a.hist == s.a.hist && s'.a.acks == s.a.acks
    requires s.a.over ==> s'.a.over
    ensures ChanAll(c, s')
  {
    PktKeep(c, s, s');
    forall q: nat, i: nat | i <= |s.ab| ensures Wit(s, q, i) <==> Wit(s', q, i) {}
    if s'.b.e.phase != Gone && s'.b.e.merged {
      forall i | 0 <= i < |s'.ab| ensures Horizon(c, s', i) { assert Horizon(c, s, i); }
    }
    assert ChanRes(c, s');
  }
}
