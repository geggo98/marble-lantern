// MeshTheorems.dfy: the properties P1 to P4 and P6 on the model of Mesh.dfy, and finding F1.

include "MeshProof.dfy"

module MeshTheorems {
  import opened Rules
  import Node
  import opened Mesh
  import opened MeshProof

  // =====================================================================================
  // Every side honest; the environment may do anything that Mesh.dfy allows
  // =====================================================================================

  // P1, agreement: the histories of any two sides are prefix-comparable at every moment.
  lemma P1_Agreement(c: MCtx, tr: seq<MState>, i: nat, x: Side, y: Side)
    requires CtxOk(c) && c.byz.None? && Run(c, tr) && i < |tr| && IsSide(c, x) && IsSide(c, y)
    ensures |tr[i].nodes| == Sides(c.cfg)
    ensures IsPrefix(tr[i].nodes[x].hist, tr[i].nodes[y].hist) || IsPrefix(tr[i].nodes[y].hist, tr[i].nodes[x].hist)
  {
    ReachH(c, tr);
    var s := tr[i];
    assert NodeH(c, s, x) && NodeH(c, s, y);
    PrefixOfSame(s.nodes[x].hist, s.nodes[y].hist, s.G);
    PrefixOfSame(s.nodes[y].hist, s.nodes[x].hist, s.G);
  }

  // P2, validity: every move in a history was legal at its ply, has a well-formed level
  // (`ai` on the AI seat), and was made by the owner of the seat on turn. The AI seat belongs
  // to the host (side 0), so its moves come only from the host.
  lemma P2_Validity(c: MCtx, tr: seq<MState>, i: nat, x: Side, p: nat)
    requires CtxOk(c) && c.byz.None? && Run(c, tr) && i < |tr| && IsSide(c, x)
    requires |tr[i].nodes| == Sides(c.cfg) ==> p < |tr[i].nodes[x].hist|
    ensures |tr[i].nodes| == Sides(c.cfg) && p < |tr[i].G| == |tr[i].made|
    ensures var h := tr[i].nodes[x].hist;
      EntryOk(c.cfg, h[..p], h[p]) && h[p] == tr[i].G[p] &&
      tr[i].made[p] == OwnerOf(c.cfg, p) &&
      (p >= c.cfg.startPly && p % |c.cfg.owner| == c.cfg.aiSeat ==> tr[i].made[p] == 0 && h[p].level == 2)
  {
    ReachH(c, tr);
    var s := tr[i];
    assert NodeH(c, s, x);
    var h := s.nodes[x].hist;
    assert h[..p] == s.G[..p];
    assert EntryOk(c.cfg, s.G[..p], s.G[p]);
  }

  // P3, no double processing: every history is the canonical list cut at some length. The
  // canonical list grows by exactly one entry per move that its owner makes, whatever the
  // network drops, repeats or reorders, and however often sessions are rebuilt. So the state
  // of an honest side is the state after a loss-free, duplicate-free delivery of the first
  // |hist| effective moves. (Two deliveries of one message in a row: lemma DeliverTwice.)
  lemma P3_NoDoubleProcessing(c: MCtx, tr: seq<MState>, i: nat, x: Side)
    requires CtxOk(c) && c.byz.None? && Run(c, tr) && i < |tr| && IsSide(c, x)
    ensures |tr[i].nodes| == Sides(c.cfg)
    ensures |tr[i].nodes[x].hist| <= |tr[i].G| && tr[i].nodes[x].hist == tr[i].G[..|tr[i].nodes[x].hist|]
  {
    ReachH(c, tr);
    assert NodeH(c, tr[i], x);
  }

  lemma P3_OneEntryPerMove(c: MCtx, s: MState, s': MState)
    requires CtxOk(c) && c.byz.None? && InvH(c, s) && Next(c, s, s')
    ensures s'.G == s.G || (exists x, e :: Step(c, s, s', Local(x, e)) && s'.G == s.G + [e])
  {
    var st: MStep :| Step(c, s, s', st);
    if st.Local? { OnTurnHoldsAll(c, s, st.x); }
  }

  // P4, levels: a level is part of the history element, so P1 to P3 cover it: a side holds a
  // move with the level that its owner gave it, or does not hold the move. Forward-only: no
  // step, crash or merge changes a stored move or level (also with a faulty side).
  lemma P4_ForwardOnly(c: MCtx, tr: seq<MState>, i: nat, j: nat, x: Side)
    requires CtxOk(c) && Run(c, tr) && i <= j < |tr| && Honest(c, x)
    ensures |tr[i].nodes| == |tr[j].nodes| == Sides(c.cfg)
    ensures IsPrefix(tr[i].nodes[x].hist, tr[j].nodes[x].hist)
    decreases j - i
  {
    ReachB(c, tr);
    if i < j {
      P4_ForwardOnly(c, tr, i, j - 1, x);
      NextB(c, tr[j - 1], tr[j]);
      PrefixTrans(tr[i].nodes[x].hist, tr[j - 1].nodes[x].hist, tr[j].nodes[x].hist);
    }
  }

  // P4, the level of a move: a local move carries the highest level that was in force since
  // the previous local move, also across a crash or reload (`pendingHelp` is stored). A move of
  // the AI seat carries `ai` and leaves `pendingHelp` alone.
  lemma P4_LevelOfLocalMove(c: MCtx, s: MState, s': MState, x: Side, e: Entry)
    requires CtxOk(c) && InvB(c, s) && Step(c, s, s', Local(x, e))
    ensures var n := s.nodes[x];
      var ai := |n.hist| % |c.cfg.owner| == c.cfg.aiSeat;
      (!ai ==> e.level == n.window) &&
      (ai && |n.hist| >= c.cfg.startPly ==> e.level == 2 && s'.nodes[x].pending == n.pending)
  {
    assert NodeB(c, s, x);
  }

  // ---- P6: the common position ----

  // The start position is a prefix of every history (it is never removed).
  ghost predicate StartIn(c: MCtx, s: MState)
    requires CtxOk(c)
  { |s.nodes| == Sides(c.cfg) && forall x :: 0 <= x < |s.nodes| ==> IsPrefix(c.start, s.nodes[x].hist) }

  lemma ConfirmedIsHeld(c: MCtx, s: MState, x: Side, y: Side)
    requires CtxOk(c) && InvH(c, s) && StartIn(c, s) && IsSide(c, x) && IsSide(c, y) && x != y
    ensures Confirmed(c, s.nodes[x], y) <= |s.nodes[y].hist|
  {
    assert NodeH(c, s, x) && NodeH(c, s, y);
    var n := s.nodes[x];
    var k := OwnLast(c.cfg, n.hist, y);
    if k > 0 { assert OwnerOf(c.cfg, k - 1) == y; }
    assert IsPrefix(c.start, s.nodes[y].hist);
  }

  // P6: on every side, the common position is a prefix of every side's history, and it is a
  // legal position. `Common` is the spec's rule: per co-player the largest of the three
  // sources, then the smallest over the co-players.
  lemma P6_CommonPosition(c: MCtx, tr: seq<MState>, i: nat, x: Side, y: Side)
    requires CtxOk(c) && c.byz.None? && Run(c, tr) && i < |tr| && IsSide(c, x) && IsSide(c, y)
    ensures |tr[i].nodes| == Sides(c.cfg)
    ensures var n := tr[i].nodes[x]; var k := Common(c, x, n);
      k <= |n.hist| && IsPrefix(n.hist[..k], tr[i].nodes[y].hist) && Valid(c.cfg, n.hist[..k]) && c.cfg.startPly <= k
  {
    ReachH(c, tr);
    ReachStart(c, tr);
    var s := tr[i];
    var n := s.nodes[x];
    var k := Common(c, x, n);
    assert NodeH(c, s, x) && NodeH(c, s, y);
    assert c.cfg.startPly <= |n.hist|;
    if x != y {
      ConfirmedIsHeld(c, s, x, y);
      assert k <= Confirmed(c, n, y);
    }
    assert k <= |n.hist| && k <= |s.nodes[y].hist|;
    assert n.hist[..k] == s.G[..k] == s.nodes[y].hist[..k];
    ValidPrefix(c.cfg, s.G, k);
  }

  lemma ReachStart(c: MCtx, tr: seq<MState>)
    requires CtxOk(c) && Run(c, tr)
    ensures forall i :: 0 <= i < |tr| ==> StartIn(c, tr[i])
  {
    ReachB(c, tr);
    var k := 0;
    while k < |tr| - 1
      invariant 0 <= k < |tr|
      invariant forall i :: 0 <= i <= k ==> StartIn(c, tr[i])
    {
      NextStart(c, tr[k], tr[k + 1]);
      k := k + 1;
    }
  }

  lemma NextStart(c: MCtx, s: MState, s': MState)
    requires CtxOk(c) && StartIn(c, s) && Next(c, s, s')
    ensures StartIn(c, s')
  {
    var st: MStep :| Step(c, s, s', st);
    if st.Deliver? {
      var x := st.pk.to; var n := s.nodes[x];
      match st.pk.m {
        case MSync(h) => MergeKeepsPrefix(c.cfg, x, n.hist, h);
        case MEnd(h) => MergeKeepsPrefix(c.cfg, x, n.hist, h);
        case MMove(p, e) =>
        case MAck(k) =>
      }
    }
    forall x | 0 <= x < |s'.nodes| ensures IsPrefix(c.start, s'.nodes[x].hist) {
      assert IsPrefix(c.start, s.nodes[x].hist);
      assert IsPrefix(s.nodes[x].hist, s'.nodes[x].hist);
    }
  }

  lemma MergeKeepsPrefix(cfg: Config, me: Side, hist: Hist, h: Hist)
    requires WF(cfg)
    ensures IsPrefix(hist, Node.Merge(cfg, me, hist, h).hist)
  {
    if !IsPrefix(h, hist) && IsPrefix(hist, h) {
      assert hist + h[|hist|..] == h;
    }
  }

  // P6, the restart: the common position, with its levels replaced by "not recorded", is a
  // valid start position of a continued game. A game that starts from it starts as `Init` of
  // this model, so every theorem of this file holds for it: the new game starts in agreement.
  function StartEntries(h: Hist): Hist {
    seq(|h|, i requires 0 <= i < |h| => Entry(h[i].move, 3))
  }

  lemma P6_RestartIsAValidStart(cfg: Config, h: Hist, k: nat)
    requires WF(cfg) && Valid(cfg, h) && k <= |h|
    ensures WF(cfg.(startPly := k)) && Valid(cfg.(startPly := k), StartEntries(h[..k]))
    ensures CtxOk(MCtx(cfg.(startPly := k), None, StartEntries(h[..k])))
  {
    var cfg' := cfg.(startPly := k);
    var st := StartEntries(h[..k]);
    forall p | 0 <= p < |st| ensures EntryOk(cfg', st[..p], st[p]) {
      assert EntryOk(cfg, h[..p], h[p]);
      assert Moves(st[..p]) == Moves(h[..p]);
    }
  }

  // =====================================================================================
  // One faulty or malicious side
  // =====================================================================================

  // P2 with a faulty side: every move in an honest history is legal at its ply in that
  // history and has a well-formed level; a move of the AI seat has the level `ai`.
  lemma P2_ValidityWithFaultySide(c: MCtx, tr: seq<MState>, i: nat, x: Side)
    requires CtxOk(c) && Run(c, tr) && i < |tr| && Honest(c, x)
    ensures |tr[i].nodes| == Sides(c.cfg) && Valid(c.cfg, tr[i].nodes[x].hist)
  {
    ReachB(c, tr);
    assert NodeB(c, tr[i], x);
  }

  // P6 with a faulty side, for the content-based common position (source 3 alone): it is a
  // prefix of the history of every honest side.
  lemma P6_ContentCommonWithFaultySide(c: MCtx, tr: seq<MState>, i: nat, x: Side, y: Side)
    requires CtxOk(c) && Run(c, tr) && i < |tr| && Honest(c, x) && Honest(c, y)
    ensures |tr[i].nodes| == Sides(c.cfg)
    ensures var n := tr[i].nodes[x]; var k := ContentCommon(c, x, n);
      k <= |n.hist| && IsPrefix(n.hist[..k], tr[i].nodes[y].hist) && Valid(c.cfg, n.hist[..k])
  {
    ReachB(c, tr);
    ReachStart(c, tr);
    var s := tr[i];
    var n := s.nodes[x];
    var k := ContentCommon(c, x, n);
    assert NodeB(c, s, x) && NodeB(c, s, y);
    assert IsPrefix(c.start, n.hist) && IsPrefix(c.start, s.nodes[y].hist);
    ValidPrefix(c.cfg, n.hist, k);
    if x != y {
      assert k <= ContentConfirmed(c, n, y);
      var hy := s.nodes[y].hist;
      if k <= c.cfg.startPly {
        assert n.hist[..k] == c.start[..k] == hy[..k];
      } else {
        var m := n.seen[y];
        assert n.hist[..m] == hy[..m];
        assert n.hist[..k] == n.hist[..m][..k] == hy[..m][..k] == hy[..k];
      }
    }
  }
}
