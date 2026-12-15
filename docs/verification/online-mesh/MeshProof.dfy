// MeshProof.dfy: invariants and theorems of Mesh.dfy.
//
//   InvB  holds with or without a faulty side: what each honest side can rely on alone
//   InvH  holds when every side is honest: everything agrees with the canonical move list G

include "Mesh.dfy"

module MeshProof {
  import opened Rules
  import Node
  import opened Mesh

  // =====================================================================================
  // InvB: any environment, at most one faulty side
  // =====================================================================================

  ghost predicate NodeB(c: MCtx, s: MState, x: Side)
    requires CtxOk(c) && |s.nodes| == Sides(c.cfg) && x < |s.nodes|
  {
    var n := s.nodes[x];
    && Valid(c.cfg, n.hist) && IsPrefix(c.start, n.hist)
    && n.pending == n.window
    // what a compared history of an honest co-player showed is still true
    && (forall y :: y in n.seen && Honest(c, y) ==>
          n.seen[y] <= |n.hist| && n.seen[y] <= |s.nodes[y].hist| && n.hist[..n.seen[y]] == s.nodes[y].hist[..n.seen[y]])
  }

  ghost predicate InvB(c: MCtx, s: MState)
    requires CtxOk(c)
  {
    && |s.nodes| == Sides(c.cfg)
    && (forall x :: 0 <= x < |s.nodes| && Honest(c, x) ==> NodeB(c, s, x))
    // every message in the network was sent by an honest side; a SYNC or END holds a history that its sender had
    && (forall pk :: pk in s.sent ==> Honest(c, pk.from) && ((pk.m.MSync? || pk.m.MEnd?) ==> IsPrefix(pk.m.h, s.nodes[pk.from].hist)))
  }

  // What one message can do to an honest side: P2 (local) and P4 (forward-only).
  lemma RecvSound(c: MCtx, me: Side, n: NodeM, from: Side, m: Msg)
    requires CtxOk(c) && Valid(c.cfg, n.hist) && me != from
    ensures var n' := Recv(c, me, n, from, m);
      Valid(c.cfg, n'.hist) && IsPrefix(n.hist, n'.hist) &&
      n'.pending == n.pending && n'.window == n.window && n'.inForce == n.inForce &&
      // no message puts a move on a seat that this side owns
      (forall q :: |n.hist| <= q < |n'.hist| ==> OwnerOf(c.cfg, q) != me) &&
      // a MOVE adds at most its own move, for a seat of its sender
      (m.MMove? ==> n'.hist == n.hist || (n'.hist == n.hist + [m.e] && OwnerOf(c.cfg, |n.hist|) == from)) &&
      (m.MSync? || m.MEnd? ==> n'.hist == n.hist || n'.hist == m.h) &&
      (m.MAck? ==> n'.hist == n.hist)
  {
    match m {
      case MMove(p, e) => if Recv(c, me, n, from, m).hist != n.hist { ValidAppend(c.cfg, n.hist, e); }
      case MSync(h) => Node.MergeSound(c.cfg, me, n.hist, h);
      case MEnd(h) => Node.MergeSound(c.cfg, me, n.hist, h);
      case MAck(k) =>
    }
  }

  // P3 (R13): a message that is delivered twice in a row has the effect of one delivery.
  lemma DeliverTwice(c: MCtx, me: Side, n: NodeM, from: Side, m: Msg)
    requires CtxOk(c) && Valid(c.cfg, n.hist) && me != from
    ensures Recv(c, me, Recv(c, me, n, from, m), from, m) == Recv(c, me, n, from, m)
  {
    var n1 := Recv(c, me, n, from, m);
    match m {
      case MMove(p, e) =>
      case MSync(h) =>
        Node.MergeSound(c.cfg, me, n.hist, h);
        MergeAgain(c.cfg, me, n.hist, h);
        assert n1.seen[from := Max(Get(n1.seen, from), LCP(n1.hist, h))] == n1.seen;
      case MEnd(h) =>
        Node.MergeSound(c.cfg, me, n.hist, h);
        MergeAgain(c.cfg, me, n.hist, h);
        assert n1.seen[from := Max(Get(n1.seen, from), LCP(n1.hist, h))] == n1.seen;
      case MAck(k) =>
        assert n1.ackMax[from := Max(Get(n1.ackMax, from), k)] == n1.ackMax;
    }
  }

  lemma MergeAgain(cfg: Config, me: Side, hist: Hist, h: Hist)
    requires WF(cfg) && Valid(cfg, hist)
    ensures var m := Node.Merge(cfg, me, hist, h); Node.Merge(cfg, me, m.hist, h).hist == m.hist
  {
    Node.MergeSound(cfg, me, hist, h);
  }

  // P4: a crash or reload loses neither the stored history nor `pendingHelp`; the level that
  // the play screen shows afterwards can only raise `pendingHelp`.
  lemma CrashKeepsHistoryAndPendingHelp(c: MCtx, s: MState, s': MState, x: Side, l: Level)
    requires CtxOk(c) && |s.nodes| == Sides(c.cfg) && Step(c, s, s', Crash(x, l))
    requires s.nodes[x].pending == s.nodes[x].window
    ensures s'.nodes[x].hist == s.nodes[x].hist
    ensures s'.nodes[x].pending == s'.nodes[x].window && s'.nodes[x].pending >= s.nodes[x].pending
  {}

  lemma NextB(c: MCtx, s: MState, s': MState)
    requires CtxOk(c) && InvB(c, s) && Next(c, s, s')
    ensures InvB(c, s')
    // P4, forward-only: no step removes or changes a stored move or its level, on any honest side
    ensures forall x :: 0 <= x < |s.nodes| && Honest(c, x) ==> IsPrefix(s.nodes[x].hist, s'.nodes[x].hist)
  {
    var st: MStep :| Step(c, s, s', st);
    match st {
      case Local(x, e) =>
        ValidAppend(c.cfg, s.nodes[x].hist, e);
        forall z | 0 <= z < |s'.nodes| && Honest(c, z) ensures NodeB(c, s', z) { assert NodeB(c, s, z); }
      case SetLevel(x, l) =>
        forall z | 0 <= z < |s'.nodes| && Honest(c, z) ensures NodeB(c, s', z) { assert NodeB(c, s, z); }
      case Crash(x, l) =>
        forall z | 0 <= z < |s'.nodes| && Honest(c, z) ensures NodeB(c, s', z) { assert NodeB(c, s, z); }
      case Stop(x) =>
        forall z | 0 <= z < |s'.nodes| && Honest(c, z) ensures NodeB(c, s', z) { assert NodeB(c, s, z); }
      case Send(x, y, m) =>
        forall z | 0 <= z < |s'.nodes| && Honest(c, z) ensures NodeB(c, s', z) { assert NodeB(c, s, z); }
      case Deliver(pk) =>
        var x := pk.to; var n := s.nodes[x]; var n' := s'.nodes[x];
        assert NodeB(c, s, x);
        RecvSound(c, x, n, pk.from, pk.m);
        forall z | 0 <= z < |s'.nodes| && Honest(c, z) ensures NodeB(c, s', z) {
          assert NodeB(c, s, z);
          if z == x {
            forall y | y in n'.seen && Honest(c, y)
              ensures n'.seen[y] <= |n'.hist| && n'.seen[y] <= |s'.nodes[y].hist| && n'.hist[..n'.seen[y]] == s'.nodes[y].hist[..n'.seen[y]]
            {
              var prev := Get(n.seen, y);
              if y in n.seen {
                assert n.hist[..prev] == s.nodes[y].hist[..prev];
                assert n'.hist[..prev] == n.hist[..prev];
              }
              if y == pk.from && (pk.m.MSync? || pk.m.MEnd?) {
                // an honest sender: the message is in the network and holds a history that the sender had
                assert pk in s.sent;
                var h := pk.m.h;
                var k := LCP(n'.hist, h);
                assert n'.hist[..k] == h[..k];
                assert h[..k] == s.nodes[y].hist[..k];
                assert s'.nodes[y].hist == s.nodes[y].hist;
              }
            }
          } else {
            var nz := s.nodes[z];
            forall y | y in nz.seen && Honest(c, y)
              ensures nz.seen[y] <= |s'.nodes[y].hist| && nz.hist[..nz.seen[y]] == s'.nodes[y].hist[..nz.seen[y]]
            {
              assert s.nodes[y].hist[..nz.seen[y]] == s'.nodes[y].hist[..nz.seen[y]];
            }
          }
        }
        forall q | q in s'.sent && (q.m.MSync? || q.m.MEnd?) ensures IsPrefix(q.m.h, s'.nodes[q.from].hist) {
          PrefixTrans(q.m.h, s.nodes[q.from].hist, s'.nodes[q.from].hist);
        }
    }
  }

  lemma InitB(c: MCtx, s: MState)
    requires CtxOk(c) && Init(c, s)
    ensures InvB(c, s)
  {}

  lemma ReachB(c: MCtx, tr: seq<MState>)
    requires CtxOk(c) && Run(c, tr)
    ensures forall i :: 0 <= i < |tr| ==> InvB(c, tr[i])
  {
    InitB(c, tr[0]);
    var k := 0;
    while k < |tr| - 1
      invariant 0 <= k < |tr|
      invariant forall i :: 0 <= i <= k ==> InvB(c, tr[i])
    {
      NextB(c, tr[k], tr[k + 1]);
      k := k + 1;
    }
  }

  // =====================================================================================
  // InvH: every side honest
  // =====================================================================================

  ghost predicate NodeH(c: MCtx, s: MState, x: Side)
    requires CtxOk(c) && |s.nodes| == Sides(c.cfg) && x < |s.nodes|
  {
    var n := s.nodes[x];
    && IsPrefix(n.hist, s.G)
    // a side holds every move of its own seats
    && (forall q: nat :: |n.hist| <= q < |s.G| ==> OwnerOf(c.cfg, q) != x)
    && (forall y :: y in n.ackMax ==> y < |s.nodes| && n.ackMax[y] <= |s.nodes[y].hist|)
    && (forall y :: y in n.seen ==> y < |s.nodes| && n.seen[y] <= |s.nodes[y].hist|)
  }

  ghost predicate PktH(c: MCtx, s: MState, pk: Pkt)
    requires CtxOk(c) && |s.nodes| == Sides(c.cfg)
  {
    pk.from < |s.nodes| &&
    match pk.m
    case MMove(p, e) => p < |s.G| && s.G[p] == e && OwnerOf(c.cfg, p) == pk.from
    case MSync(h) => IsPrefix(h, s.nodes[pk.from].hist)
    case MEnd(h) => IsPrefix(h, s.nodes[pk.from].hist)
    case MAck(k) => k <= |s.nodes[pk.from].hist|
  }

  ghost predicate InvH(c: MCtx, s: MState)
    requires CtxOk(c)
  {
    && |s.nodes| == Sides(c.cfg)
    && Valid(c.cfg, s.G) && IsPrefix(c.start, s.G) && |s.made| == |s.G|
    // P2: every move of the canonical list was made by the owner of its seat
    && (forall p :: 0 <= p < |s.G| ==> s.made[p] == OwnerOf(c.cfg, p))
    && (forall x :: 0 <= x < |s.nodes| ==> NodeH(c, s, x))
    && (forall pk :: pk in s.sent ==> PktH(c, s, pk))
  }

  // A side that is on turn at the end of its own history holds the whole canonical list.
  lemma OnTurnHoldsAll(c: MCtx, s: MState, x: Side)
    requires CtxOk(c) && InvH(c, s) && x < |s.nodes| && OwnerOf(c.cfg, |s.nodes[x].hist|) == x
    ensures s.nodes[x].hist == s.G
  {
    assert NodeH(c, s, x);
  }

  lemma NextH(c: MCtx, s: MState, s': MState)
    requires CtxOk(c) && c.byz.None? && InvH(c, s) && Next(c, s, s')
    ensures InvH(c, s')
  {
    var st: MStep :| Step(c, s, s', st);
    match st {
      case Local(x, e) =>
        OnTurnHoldsAll(c, s, x);
        ValidAppend(c.cfg, s.G, e);
        forall z | 0 <= z < |s'.nodes| ensures NodeH(c, s', z) { assert NodeH(c, s, z); }
        forall pk | pk in s'.sent ensures PktH(c, s', pk) { assert PktH(c, s, pk); }
      case SetLevel(x, l) =>
        forall z | 0 <= z < |s'.nodes| ensures NodeH(c, s', z) { assert NodeH(c, s, z); }
        forall pk | pk in s'.sent ensures PktH(c, s', pk) { assert PktH(c, s, pk); }
      case Crash(x, l) =>
        forall z | 0 <= z < |s'.nodes| ensures NodeH(c, s', z) { assert NodeH(c, s, z); }
        forall pk | pk in s'.sent ensures PktH(c, s', pk) { assert PktH(c, s, pk); }
      case Stop(x) =>
        forall z | 0 <= z < |s'.nodes| ensures NodeH(c, s', z) { assert NodeH(c, s, z); }
        forall pk | pk in s'.sent ensures PktH(c, s', pk) { assert PktH(c, s, pk); }
      case Send(x, y, m) =>
        assert NodeH(c, s, x);
        forall z | 0 <= z < |s'.nodes| ensures NodeH(c, s', z) { assert NodeH(c, s, z); }
        forall pk | pk in s'.sent ensures PktH(c, s', pk) {
          if pk in s.sent { assert PktH(c, s, pk); }
        }
      case Deliver(pk) =>
        var x := pk.to; var n := s.nodes[x]; var n' := s'.nodes[x];
        assert pk in s.sent && PktH(c, s, pk);
        assert NodeH(c, s, x) && NodeH(c, s, pk.from);
        var hf := s.nodes[pk.from].hist;
        // the receiver's history stays a prefix of G
        assert IsPrefix(n'.hist, s.G) by {
          match pk.m {
            case MMove(p, e) => if n'.hist != n.hist { assert n.hist + [e] == s.G[..p + 1]; }
            case MSync(h) => PrefixTrans(h, hf, s.G); ValidPrefix(c.cfg, s.G, |n.hist|); assert n.hist == s.G[..|n.hist|]; Node.MergeSound(c.cfg, x, n.hist, h);
            case MEnd(h) => PrefixTrans(h, hf, s.G); ValidPrefix(c.cfg, s.G, |n.hist|); assert n.hist == s.G[..|n.hist|]; Node.MergeSound(c.cfg, x, n.hist, h);
            case MAck(k) =>
          }
        }
        assert |n.hist| <= |n'.hist|;
        forall z | 0 <= z < |s'.nodes| ensures NodeH(c, s', z) {
          assert NodeH(c, s, z);
          if z == x {
            forall y | y in n'.seen ensures y < |s'.nodes| && n'.seen[y] <= |s'.nodes[y].hist| {
              if y == pk.from && (pk.m.MSync? || pk.m.MEnd?) {
                assert LCP(n'.hist, pk.m.h) <= |pk.m.h| <= |hf|;
              }
            }
            forall y | y in n'.ackMax ensures y < |s'.nodes| && n'.ackMax[y] <= |s'.nodes[y].hist| {}
          }
        }
        forall q | q in s'.sent ensures PktH(c, s', q) {
          assert PktH(c, s, q);
          if q.m.MSync? || q.m.MEnd? { PrefixTrans(q.m.h, s.nodes[q.from].hist, s'.nodes[q.from].hist); }
        }
    }
  }

  lemma InitH(c: MCtx, s: MState)
    requires CtxOk(c) && Init(c, s)
    ensures InvH(c, s)
  {}

  lemma ReachH(c: MCtx, tr: seq<MState>)
    requires CtxOk(c) && c.byz.None? && Run(c, tr)
    ensures forall i :: 0 <= i < |tr| ==> InvH(c, tr[i])
  {
    InitH(c, tr[0]);
    var k := 0;
    while k < |tr| - 1
      invariant 0 <= k < |tr|
      invariant forall i :: 0 <= i <= k ==> InvH(c, tr[i])
    {
      NextH(c, tr[k], tr[k + 1]);
      k := k + 1;
    }
  }
}
