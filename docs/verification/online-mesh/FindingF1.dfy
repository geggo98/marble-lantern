// FindingF1.dfy: with one faulty side in a game of three people, two honest sides can hold
// different moves at the same ply, go on playing, and both believe that the differing
// position is "common".
//
// The faulty side z owns seat 2. It sends one MOVE of ply 2 to side 0 and another one to side
// 1 (equivocation). Both moves are legal. Each honest side receives the move from its owner,
// on the link that is bound to the seat, so every check of the MOVE table passes. Side 0 then
// plays ply 3, a move that is legal in both positions; side 1 applies it and acknowledges it
// with n = 4. An ACK holds a length, not content, so side 0 takes ply 4 as confirmed.
//
// Result (verified below as a run of Mesh.dfy):
//   - P1 fails: the two honest histories are not prefix-comparable.
//   - P6 fails for the spec's rule: side 0's common ply is 4, and its first 4 moves are not
//     a prefix of side 1's history.
// The content-based common position (lemma P6_ContentCommonWithFaultySide) does not have this
// problem. Nothing ends the game: the two boards differ until the two honest sides next
// compare histories (a new session between them, or an END).

include "MeshTheorems.dfy"

module FindingF1 {
  import opened Rules
  import Node
  import opened Mesh
  import opened MeshProof

  function N(h: Hist): NodeM { NodeM(h, false, 0, 0, map[], map[], 0) }

  lemma Ext(c: MCtx, tr: seq<MState>, s': MState, st: MStep)
    requires CtxOk(c) && Run(c, tr) && |tr[|tr| - 1].nodes| == Sides(c.cfg) && Step(c, tr[|tr| - 1], s', st)
    ensures Run(c, tr + [s'])
  {
    var tr' := tr + [s'];
    forall i | 0 <= i < |tr'| - 1 ensures |tr'[i].nodes| == Sides(c.cfg) && Next(c, tr'[i], tr'[i + 1]) {
      if i < |tr| - 1 { assert tr'[i] == tr[i] && tr'[i + 1] == tr[i + 1]; }
      else { assert tr'[i] == tr[|tr| - 1] && tr'[i + 1] == s'; }
    }
  }

  lemma F1_EquivocationSplitsHonestSides(cfg: Config, e0: Entry, e1: Entry, m: Entry, m': Entry, e3: Entry) returns (tr: seq<MState>)
    requires WF(cfg) && cfg.kind == Mesh && cfg.owner == [0, 1, 2] && cfg.startPly == 0
    requires e0.level == 0 && e1.level == 0 && e3.level == 0 && m != m'
    requires Valid(cfg, [e0, e1, m, e3]) && Valid(cfg, [e0, e1, m', e3])   // both third-seat moves are legal, and ply 3 is legal after each
    ensures var c := MCtx(cfg, Some(2), []);
      CtxOk(c) && Run(c, tr) && Honest(c, 0) && Honest(c, 1) &&
      var s := tr[|tr| - 1];
      |s.nodes| == 3 && !s.nodes[0].over && !s.nodes[1].over &&
      // P1 fails
      !IsPrefix(s.nodes[0].hist, s.nodes[1].hist) && !IsPrefix(s.nodes[1].hist, s.nodes[0].hist) &&
      // P6 fails for the spec's common ply
      Common(c, 0, s.nodes[0]) == 4 && !IsPrefix(s.nodes[0].hist[..Common(c, 0, s.nodes[0])], s.nodes[1].hist) &&
      // the content-based common ply claims nothing here: side 0 has compared no history yet
      ContentCommon(c, 0, s.nodes[0]) == 0
  {
    var c := MCtx(cfg, Some(2), []);
    var A := [e0, e1, m, e3];
    var B := [e0, e1, m', e3];
    assert A[..0] == [] && A[..1] == [e0] && A[..2] == [e0, e1] && A[..3] == [e0, e1, m];
    assert B[..3] == [e0, e1, m'] && B[..2] == [e0, e1];
    assert EntryOk(cfg, A[..0], A[0]) && EntryOk(cfg, A[..1], A[1]) && EntryOk(cfg, A[..2], A[2]) && EntryOk(cfg, A[..3], A[3]);
    assert EntryOk(cfg, B[..2], B[2]) && EntryOk(cfg, B[..3], B[3]);

    var s0 := MState([], [], [N([]), N([]), N([])], {});
    tr := [s0];
    // side 0 plays ply 0 and sends it to side 1
    var s1 := MState([e0], [0], [N([e0]), N([]), N([])], {});
    assert Step(c, s0, s1, Local(0, e0)) by { assert [] + [e0] == [e0]; assert [] + [0] == [0]; }
    Ext(c, tr, s1, Local(0, e0)); tr := tr + [s1];
    var p0 := Pkt(0, 1, MMove(0, e0));
    var s2 := s1.(sent := {p0});
    assert Step(c, s1, s2, Send(0, 1, MMove(0, e0)));
    Ext(c, tr, s2, Send(0, 1, MMove(0, e0))); tr := tr + [s2];
    var s3 := s2.(nodes := [N([e0]), N([e0]), N([])]);
    assert Step(c, s2, s3, Deliver(p0)) by { assert [] + [e0] == [e0]; }
    Ext(c, tr, s3, Deliver(p0)); tr := tr + [s3];
    // side 1 plays ply 1 and sends it to side 0
    var s4 := s3.(G := [e0, e1], made := [0, 1], nodes := [N([e0]), N([e0, e1]), N([])]);
    assert Step(c, s3, s4, Local(1, e1)) by { assert [e0] + [e1] == [e0, e1]; assert [0] + [1] == [0, 1]; }
    Ext(c, tr, s4, Local(1, e1)); tr := tr + [s4];
    var p1 := Pkt(1, 0, MMove(1, e1));
    var s5 := s4.(sent := {p0, p1});
    assert Step(c, s4, s5, Send(1, 0, MMove(1, e1))) by { assert {p0} + {p1} == {p0, p1}; }
    Ext(c, tr, s5, Send(1, 0, MMove(1, e1))); tr := tr + [s5];
    var s6 := s5.(nodes := [N([e0, e1]), N([e0, e1]), N([])]);
    assert Step(c, s5, s6, Deliver(p1)) by { assert [e0] + [e1] == [e0, e1]; }
    Ext(c, tr, s6, Deliver(p1)); tr := tr + [s6];
    // the faulty side 2 sends two different moves of ply 2
    var q0 := Pkt(2, 0, MMove(2, m));
    var s7 := s6.(nodes := [N([e0, e1, m]), N([e0, e1]), N([])]);
    assert Step(c, s6, s7, Deliver(q0)) by { assert [e0, e1] + [m] == [e0, e1, m]; }
    Ext(c, tr, s7, Deliver(q0)); tr := tr + [s7];
    var q1 := Pkt(2, 1, MMove(2, m'));
    var s8 := s7.(nodes := [N([e0, e1, m]), N([e0, e1, m']), N([])]);
    assert Step(c, s7, s8, Deliver(q1)) by { assert [e0, e1] + [m'] == [e0, e1, m']; }
    Ext(c, tr, s8, Deliver(q1)); tr := tr + [s8];
    // side 0 plays ply 3; side 1 applies it on its own, different position
    var s9 := s8.(nodes := [N(A), N([e0, e1, m']), N([])]);
    assert Step(c, s8, s9, Local(0, e3)) by { assert [e0, e1, m] + [e3] == A; }
    Ext(c, tr, s9, Local(0, e3)); tr := tr + [s9];
    var p3 := Pkt(0, 1, MMove(3, e3));
    var s10 := s9.(sent := {p0, p1, p3});
    assert Step(c, s9, s10, Send(0, 1, MMove(3, e3))) by { assert {p0, p1} + {p3} == {p0, p1, p3}; }
    Ext(c, tr, s10, Send(0, 1, MMove(3, e3))); tr := tr + [s10];
    var s11 := s10.(nodes := [N(A), N(B), N([])]);
    assert Step(c, s10, s11, Deliver(p3)) by { assert [e0, e1, m'] + [e3] == B; }
    Ext(c, tr, s11, Deliver(p3)); tr := tr + [s11];
    // side 1 acknowledges with n = 4; the faulty side does the same
    var a1 := Pkt(1, 0, MAck(4));
    var s12 := s11.(sent := {p0, p1, p3, a1});
    assert Step(c, s11, s12, Send(1, 0, MAck(4))) by { assert {p0, p1, p3} + {a1} == {p0, p1, p3, a1}; }
    Ext(c, tr, s12, Send(1, 0, MAck(4))); tr := tr + [s12];
    var n0 := N(A).(ackMax := map[1 := 4]);
    var s13 := s12.(nodes := [n0, N(B), N([])]);
    assert Step(c, s12, s13, Deliver(a1)) by { assert N(A).ackMax[1 := Max(Get(N(A).ackMax, 1), 4)] == map[1 := 4]; }
    Ext(c, tr, s13, Deliver(a1)); tr := tr + [s13];
    var a2 := Pkt(2, 0, MAck(4));
    var n0' := N(A).(ackMax := map[1 := 4, 2 := 4]);
    var s14 := s13.(nodes := [n0', N(B), N([])]);
    assert Step(c, s13, s14, Deliver(a2)) by { assert n0.ackMax[2 := Max(Get(n0.ackMax, 2), 4)] == map[1 := 4, 2 := 4]; }
    Ext(c, tr, s14, Deliver(a2)); tr := tr + [s14];

    assert A[2] != B[2];
    assert Confirmed(c, n0', 1) == 4 && Confirmed(c, n0', 2) == 4;
    assert Common(c, 0, n0') == 4;
    assert A[..4] == A;
    assert ContentConfirmed(c, n0', 1) == 0;
  }

  // The run exists: its preconditions can be met.
  lemma RunExists()
  {
    var any := (h: seq<Move>, mv: Move) => true;
    var cfg := Config(Mesh, [0, 1, 2], -1, 0, any);
    var e0 := Entry(1, 0); var e1 := Entry(2, 0); var m := Entry(3, 0); var m' := Entry(4, 0); var e3 := Entry(5, 0);
    assert Valid(cfg, [e0, e1, m, e3]) && Valid(cfg, [e0, e1, m', e3]);
    var tr := F1_EquivocationSplitsHonestSides(cfg, e0, e1, m, m', e3);
  }
}
