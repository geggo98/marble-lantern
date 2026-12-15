// Findings.dfy: runs in which the spec as written (`SpecRules`) ends a game between honest
// sides with `desync`, and the same runs under `FixedRules`.
//
// Every lemma builds a complete run of the model of Session.dfy, step by step, from an initial
// state. The verifier checks that each step is a step of the model, so a run is a
// counterexample, not a test. The runs also show that the model can reach `Playing`, hold a
// MOVE, send copies and end a session: the invariant is not vacuous.
//
//   F2  row 3 of the MOVE table refuses a MOVE of a peer that learned this side's move from a
//       SYNC of the third side (mesh)
//   F5  a copy of a MOVE that the receiver holds is refused with `wrong ply` (mesh, R13)
//   F6  with an AI seat, the host refuses the guest's RESIGN while a host move and an AI move
//       are in flight (the P5 tolerance L or L - 1 is one ply short)
//   F7  the ACK check of the sync window refuses the ACK of a peer that left the session after
//       its merge and then moved (mesh)
//   F3  node-local: a SYNC that is sent again with the sender's current history, not with the
//       bytes of the first SYNC, is a protocol violation at an honest receiver (mesh)

include "SessionTheorems.dfy"

module Findings {
  import opened Rules
  import opened Node
  import opened Session
  import opened SessionInv
  import opened SessionProof
  import opened SessionTheorems

  // A step of side a, and the same step of side b.
  function StA(c: Ctx, s: S, st: Step): S
    requires CtxOk(c) && Enabled(c, s, st)
  { Do(c, s, st) }

  function StB(c: Ctx, s: S, st: Step): S
    requires CtxOk(c) && Enabled(FlipC(c), Flip(s), st)
  { Flip(Do(FlipC(c), Flip(s), st)) }

  lemma IsNextA(c: Ctx, s: S, st: Step)
    requires CtxOk(c) && Enabled(c, s, st)
    ensures Next(c, s, StA(c, s, st))
  {}

  lemma IsNextB(c: Ctx, s: S, st: Step)
    requires CtxOk(c) && Enabled(FlipC(c), Flip(s), st)
    ensures Next(c, s, StB(c, s, st))
  {}

  lemma RunExtend(c: Ctx, tr: seq<S>, s': S)
    requires CtxOk(c) && Run(c, tr) && Next(c, tr[|tr| - 1], s')
    ensures Run(c, tr + [s'])
  {
    var tr' := tr + [s'];
    forall i | 0 <= i < |tr'| - 1 ensures Next(c, tr'[i], tr'[i + 1]) {
      if i < |tr| - 1 { assert tr'[i] == tr[i] && tr'[i + 1] == tr[i + 1]; }
    }
  }

  function Start(G: Hist): S {
    S(G, NodeS(G, Fresh, false, {}, false), NodeS(G, Fresh, false, {}, false), [], [], false)
  }

  function PlayingEnd(n: nat): End { End(Playing, [], [], true, n, [], n, None) }

  // Both sides open a session on an empty game, merge and reach `Playing`.
  lemma Handshake(c: Ctx) returns (tr: seq<S>)
    requires CtxOk(c) && c.r.ackCopies
    ensures Run(c, tr)
    ensures tr[|tr| - 1] == S([], NodeS([], PlayingEnd(0), false, {0}, true), NodeS([], PlayingEnd(0), false, {0}, true), [], [], false)
  {
    var s0 := Start([]);
    tr := [s0];
    var s1 := StA(c, s0, SOpen);
    PkFacts(Sync([])); PkFacts(Ack(0));
    IsNextA(c, s0, SOpen); RunExtend(c, tr, s1); tr := tr + [s1];
    var s2 := StB(c, s1, SOpen);
    IsNextB(c, s1, SOpen); RunExtend(c, tr, s2); tr := tr + [s2];
    assert s2.ab == [Pkt(Sync([]), true)] && s2.ba == [Pkt(Sync([]), true)];
    var s3 := StA(c, s2, SDeliver);
    IsNextA(c, s2, SDeliver); RunExtend(c, tr, s3); tr := tr + [s3];
    assert s3.a.e == End(Merged, [], [], true, 0, [], 0, None) && s3.ab == [Pkt(Sync([]), true), Pkt(Ack(0), true)] && s3.ba == [];
    var s4 := StB(c, s3, SDeliver);
    IsNextB(c, s3, SDeliver); RunExtend(c, tr, s4); tr := tr + [s4];
    assert s4.b.e == End(Merged, [], [], true, 0, [], 0, None) && s4.ab == [Pkt(Ack(0), true)] && s4.ba == [Pkt(Ack(0), true)];
    var s5 := StA(c, s4, SDeliver);
    IsNextA(c, s4, SDeliver); RunExtend(c, tr, s5); tr := tr + [s5];
    assert s5.a.e == PlayingEnd(0) && s5.ba == [];
    var s6 := StB(c, s5, SDeliver);
    IsNextB(c, s5, SDeliver); RunExtend(c, tr, s6); tr := tr + [s6];
    assert s6.b.e == PlayingEnd(0) && s6.ab == [];
  }

  ghost predicate TwoRules(r: RuleSet, k: Kind) { r == SpecRules(k) || r == FixedRules(k) }

  // ---- F2 ----
  // Seats: side a (0) moves at ply 0, the third side at ply 1, side b (1) at ply 2.
  //   1. a plays ply 0 and sends MOVE(0) to b; the MOVE is still on its way.
  //   2. The third side has a's move, plays ply 1, and a session of b with the third side
  //      starts: its SYNC brings ply 0 and ply 1 to b.
  //   3. b is on turn, plays ply 2 and sends MOVE(2) to a.
  //   4. a has ply 1 from the third side. MOVE(2) arrives while a's ACK queue for b still
  //      holds ply 0.
  // Spec: row 3, REJECT `protocol`, `desync`. Fixed: a applies the move and acknowledges it;
  // b's ACK of ply 0 arrives afterwards and is accepted.
  lemma F2_AckQueueRowEndsHonestGame(cfg: Config, r: RuleSet, e0: Entry, e1: Entry, e2: Entry) returns (tr: seq<S>)
    requires WF(cfg) && cfg.kind == Mesh && cfg.owner == [0, 2, 1] && cfg.startPly == 0 && TwoRules(r, Mesh)
    requires Valid(cfg, [e0, e1, e2])
    ensures var c := Ctx(cfg, r, 0, 1);
      Run(c, tr) && (r == SpecRules(Mesh) ==> tr[|tr| - 1].bad) &&
      (r == FixedRules(Mesh) ==> !tr[|tr| - 1].bad && tr[|tr| - 1].a.hist == [e0, e1, e2])
  {
    var c := Ctx(cfg, r, 0, 1);
    var G := [e0, e1, e2];
    assert EntryOk(cfg, G[..0], G[0]) && EntryOk(cfg, G[..1], G[1]) && EntryOk(cfg, G[..2], G[2]);
    assert G[..0] == [] && G[..1] == [e0] && G[..2] == [e0, e1];
    tr := Handshake(c);
    var s0 := tr[|tr| - 1];
    PkFacts(MoveMsg(0, e0)); PkFacts(MoveMsg(2, e2)); PkFacts(Ack(3));
    // 1
    var s1 := StA(c, s0, SLocal(e0));
    IsNextA(c, s0, SLocal(e0)); RunExtend(c, tr, s1); tr := tr + [s1];
    assert s1.G == [e0] && s1.a.e.ackQ == [0] && s1.ab == [Pkt(MoveMsg(0, e0), true)];
    // 2
    var s2 := StA(c, s1, SThird(e1));
    IsNextA(c, s1, SThird(e1)); RunExtend(c, tr, s2); tr := tr + [s2];
    var s3 := StB(c, s2, SAdvance);
    IsNextB(c, s2, SAdvance); RunExtend(c, tr, s3); tr := tr + [s3];
    assert s3.b.hist == [e0] && s3.b.e == PlayingEnd(0);
    var s4 := StB(c, s3, SAdvance);
    IsNextB(c, s3, SAdvance); RunExtend(c, tr, s4); tr := tr + [s4];
    assert s4.b.hist == [e0, e1] && s4.b.e == PlayingEnd(0) && s4.G == [e0, e1];
    // 3
    var s5 := StB(c, s4, SLocal(e2));
    IsNextB(c, s4, SLocal(e2)); RunExtend(c, tr, s5); tr := tr + [s5];
    assert s5.ba == [Pkt(MoveMsg(2, e2), true)] && s5.G == G;
    // 4
    var s6 := StA(c, s5, SAdvance);
    IsNextA(c, s5, SAdvance); RunExtend(c, tr, s6); tr := tr + [s6];
    assert s6.a.hist == [e0, e1] && s6.a.e.ackQ == [0] && s6.a.e.phase == Playing && s6.a.e.held.None?;
    var s7 := StA(c, s6, SDeliver);
    IsNextA(c, s6, SDeliver); RunExtend(c, tr, s7); tr := tr + [s7];
    assert r == SpecRules(Mesh) ==> s7.bad;
    assert r == FixedRules(Mesh) ==> !s7.bad && s7.a.hist == [e0, e1] + [e2];
  }

  // ---- F5 ----
  // Seats: the third side moves at ply 0, side a (0) at ply 1, side b (1) at ply 2.
  //   1. The third side plays ply 0; a has it, b does not yet.
  //   2. a plays ply 1 and sends MOVE(1). b holds it: it is one ply early.
  //   3. No ACK arrives, so a sends MOVE(1) again, as R13 allows.
  // Spec: the copy matches no row before "ply != L": REJECT `wrong ply`, `desync`.
  // Fixed: the copy of the held MOVE changes nothing.
  lemma F5_CopyOfHeldMoveEndsHonestGame(cfg: Config, r: RuleSet, e0: Entry, e1: Entry) returns (tr: seq<S>)
    requires WF(cfg) && cfg.kind == Mesh && cfg.owner == [2, 0, 1] && cfg.startPly == 0 && TwoRules(r, Mesh)
    requires Valid(cfg, [e0, e1])
    ensures var c := Ctx(cfg, r, 0, 1);
      Run(c, tr) && (r == SpecRules(Mesh) ==> tr[|tr| - 1].bad) &&
      (r == FixedRules(Mesh) ==> !tr[|tr| - 1].bad && tr[|tr| - 1].b.e.held == Some(Held(1, e1)))
  {
    var c := Ctx(cfg, r, 0, 1);
    var G := [e0, e1];
    assert EntryOk(cfg, G[..0], G[0]) && EntryOk(cfg, G[..1], G[1]);
    assert G[..0] == [] && G[..1] == [e0];
    tr := Handshake(c);
    var s0 := tr[|tr| - 1];
    PkFacts(MoveMsg(1, e1));
    // 1
    var s1 := StA(c, s0, SThird(e0));
    IsNextA(c, s0, SThird(e0)); RunExtend(c, tr, s1); tr := tr + [s1];
    var s2 := StA(c, s1, SAdvance);
    IsNextA(c, s1, SAdvance); RunExtend(c, tr, s2); tr := tr + [s2];
    assert s2.a.hist == [e0] && s2.a.e == PlayingEnd(0) && s2.G == [e0];
    // 2
    var s3 := StA(c, s2, SLocal(e1));
    IsNextA(c, s2, SLocal(e1)); RunExtend(c, tr, s3); tr := tr + [s3];
    assert s3.ab == [Pkt(MoveMsg(1, e1), true)] && s3.a.hist == G;
    var s4 := StB(c, s3, SDeliver);
    IsNextB(c, s3, SDeliver); RunExtend(c, tr, s4); tr := tr + [s4];
    assert s4.b.e == PlayingEnd(0).(held := Some(Held(1, e1))) && s4.b.hist == [] && !s4.bad && s4.ab == [];
    // 3
    var s5 := StA(c, s4, SResendMove(1));
    IsNextA(c, s4, SResendMove(1)); RunExtend(c, tr, s5); tr := tr + [s5];
    assert s5.ab == [Pkt(MoveMsg(1, e1), false)];
    var s6 := StB(c, s5, SDeliver);
    IsNextB(c, s5, SDeliver); RunExtend(c, tr, s6); tr := tr + [s6];
    assert r == SpecRules(Mesh) ==> s6.bad;
    assert r == FixedRules(Mesh) ==> !s6.bad && s6.b.e.held == Some(Held(1, e1));
  }

  // ---- F6 ----
  // A game with an AI seat. Seats: the host a (0) at ply 0, the AI at ply 1 (owned by the
  // host), the guest b (1) at ply 2.
  //   1. The host plays ply 0 and sends it; the AI plays ply 1 and the host sends it.
  //   2. Before either MOVE arrives, the guest resigns: RESIGN with ply 0, its length.
  //   3. The host has length 2 when the RESIGN arrives.
  // Spec: "accepted when its ply is L or L - 1" stays for this kind of game: 0 is neither 2 nor
  // 1, so the host answers REJECT `protocol` and both games end with `desync`, not `resigned`.
  // Fixed: the host accepts L - 2.
  lemma F6_ResignAgainstAiSeatEndsInDesync(cfg: Config, r: RuleSet, e0: Entry, e1: Entry) returns (tr: seq<S>)
    requires WF(cfg) && cfg.kind == AiSeat && cfg.owner == [0, 0, 1] && cfg.aiSeat == 1 && cfg.startPly == 0 && TwoRules(r, AiSeat)
    requires Valid(cfg, [e0, e1])
    ensures var c := Ctx(cfg, r, 0, 1);
      Run(c, tr) && (r == SpecRules(AiSeat) ==> tr[|tr| - 1].bad) &&
      (r == FixedRules(AiSeat) ==> !tr[|tr| - 1].bad && tr[|tr| - 1].a.over)
  {
    var c := Ctx(cfg, r, 0, 1);
    var G := [e0, e1];
    assert EntryOk(cfg, G[..0], G[0]) && EntryOk(cfg, G[..1], G[1]);
    assert G[..0] == [] && G[..1] == [e0];
    tr := Handshake(c);
    var s0 := tr[|tr| - 1];
    PkFacts(MoveMsg(0, e0)); PkFacts(MoveMsg(1, e1));
    // 1
    var s1 := StA(c, s0, SLocal(e0));
    IsNextA(c, s0, SLocal(e0)); RunExtend(c, tr, s1); tr := tr + [s1];
    assert s1.G == [e0] && s1.a.hist == [e0] && s1.a.e.phase == Playing;
    var s2 := StA(c, s1, SLocal(e1));
    IsNextA(c, s1, SLocal(e1)); RunExtend(c, tr, s2); tr := tr + [s2];
    assert s2.a.hist == G && s2.a.e.phase == Playing && s2.ba == [];
    // 2
    var s3 := StB(c, s2, SResign);
    IsNextB(c, s2, SResign); RunExtend(c, tr, s3); tr := tr + [s3];
    assert s3.ba == [Pkt(Resign(0), true)];
    // 3
    var s4 := StA(c, s3, SDeliver);
    IsNextA(c, s3, SDeliver); RunExtend(c, tr, s4); tr := tr + [s4];
    assert r == SpecRules(AiSeat) ==> s4.bad;
    assert r == FixedRules(AiSeat) ==> !s4.bad && s4.a.over;
  }

  // ---- F7 ----
  // Seats: side b (1) moves at ply 0, side a (0) at ply 1, the third side at ply 2.
  //   1. Both sides open a session. b merges a's SYNC and sends its ACK with n = 0.
  //   2. b's end of the session ends (loss seen on b only, or "Rebuild connection" on b).
  //      b is on turn and may move while it waits: it plays ply 0.
  //   3. a learns ply 0 on its other link, from a SYNC of the third side.
  //   4. a now handles b's SYNC of the old session: its length after the merge is 1.
  //   5. a handles b's ACK: n = 0 is one lower than 1, but ply 0 is b's, not the third seat's.
  // Spec: REJECT `protocol`, `desync`. Fixed: a ends the session and waits for the next one.
  lemma F7_StaleAckOfSyncEndsHonestGame(cfg: Config, r: RuleSet, e0: Entry) returns (tr: seq<S>)
    requires WF(cfg) && cfg.kind == Mesh && cfg.owner == [1, 0, 2] && cfg.startPly == 0 && TwoRules(r, Mesh)
    requires Valid(cfg, [e0])
    ensures var c := Ctx(cfg, r, 0, 1);
      Run(c, tr) && (r == SpecRules(Mesh) ==> tr[|tr| - 1].bad) &&
      (r == FixedRules(Mesh) ==> !tr[|tr| - 1].bad && tr[|tr| - 1].a.e.phase == Gone && !tr[|tr| - 1].a.over)
  {
    var c := Ctx(cfg, r, 0, 1);
    var G := [e0];
    assert EntryOk(cfg, G[..0], G[0]);
    assert G[..0] == [];
    var s0 := Start([]);
    tr := [s0];
    PkFacts(Sync([])); PkFacts(Ack(0)); PkFacts(Ack(1));
    var op := Fresh.(phase := Opened);
    var sy := Pkt(Sync([]), true);
    // 1
    var s1 := StA(c, s0, SOpen);
    IsNextA(c, s0, SOpen); RunExtend(c, tr, s1); tr := tr + [s1];
    assert s1 == s0.(a := s0.a.(e := op), ab := [sy]);
    var s2 := StB(c, s1, SOpen);
    IsNextB(c, s1, SOpen); RunExtend(c, tr, s2); tr := tr + [s2];
    assert s2 == s1.(b := s1.b.(e := op), ba := [sy]);
    var s3 := StB(c, s2, SDeliver);
    IsNextB(c, s2, SDeliver); RunExtend(c, tr, s3); tr := tr + [s3];
    var mergedB := End(Merged, [], [], true, 0, [], 0, None);
    assert s3 == s2.(b := NodeS([], mergedB, false, {0}, true), ab := [], ba := [sy, Pkt(Ack(0), true)]);
    // 2
    var s4 := StB(c, s3, SLeave);
    IsNextB(c, s3, SLeave); RunExtend(c, tr, s4); tr := tr + [s4];
    assert s4 == s3.(b := s3.b.(e := mergedB.(phase := Gone)));
    assert OwnerOf(cfg, 0) == 1;
    var s5 := StB(c, s4, SLocal(e0));
    IsNextB(c, s4, SLocal(e0)); RunExtend(c, tr, s5); tr := tr + [s5];
    assert s5 == s4.(G := [e0], b := s4.b.(hist := [e0]));
    // 3
    assert [] + [s5.G[0]] == [e0];
    var s6 := StA(c, s5, SAdvance);
    IsNextA(c, s5, SAdvance); RunExtend(c, tr, s6); tr := tr + [s6];
    assert s6 == s5.(a := s5.a.(hist := [e0]));
    F7_Tail(cfg, r, e0, tr, s6);
    // 4
    var s7 := StA(c, s6, SDeliver);
    IsNextA(c, s6, SDeliver); RunExtend(c, tr, s7); tr := tr + [s7];
    // 5
    var s8 := StA(c, s7, SDeliver);
    IsNextA(c, s7, SDeliver); RunExtend(c, tr, s8); tr := tr + [s8];
  }

  lemma F7_Tail(cfg: Config, r: RuleSet, e0: Entry, tr: seq<S>, s6: S)
    requires WF(cfg) && cfg.kind == Mesh && cfg.owner == [1, 0, 2] && cfg.startPly == 0 && TwoRules(r, Mesh)
    requires s6 == S([e0], NodeS([e0], Fresh.(phase := Opened), false, {}, false),
                     NodeS([e0], End(Gone, [], [], true, 0, [], 0, None), false, {0}, true),
                     [], [Pkt(Sync([]), true), Pkt(Ack(0), true)], false)
    ensures var c := Ctx(cfg, r, 0, 1);
      CanDeliver(s6) && CanDeliver(DeliverA(c, s6)) &&
      var s8 := DeliverA(c, DeliverA(c, s6));
      (r == SpecRules(Mesh) ==> s8.bad) &&
      (r == FixedRules(Mesh) ==> !s8.bad && s8.a.e.phase == Gone && !s8.a.over)
  {
    var c := Ctx(cfg, r, 0, 1);
    PkFacts(Ack(1));
    assert IsPrefix([], [e0]);
    assert Merge(cfg, 0, [e0], []) == MergeRes([e0], None);
    var s7 := DeliverA(c, s6);
    var mergedA := End(Merged, [], [], true, 1, [], 0, None);
    assert s7.a == NodeS([e0], mergedA, false, {1}, false);
    assert s7.ba == [Pkt(Ack(0), true)];
    assert !s7.bad;
    assert OwnerOf(cfg, 0) == 1;
    assert !AckTolOk(cfg, r, 0, 1, 1, 0);
  }

  // ---- F3 ----
  // "A side may send any message again at any time." If a side sends its SYNC again with its
  // history of that moment, and that history holds a move of the third side that the receiver
  // has not received yet, the honest receiver ends the game: "An added move is a protocol
  // violation". The model's honest sender sends the bytes of the first SYNC (`ResendSyncA`),
  // which is proved safe; the spec should say so.
  lemma F3_ResendOfSyncWithNewerHistory(cfg: Config, r: RuleSet, me: Side, peer: Side, hist: Hist, e: End, z: Entry)
    requires WF(cfg) && TwoRules(r, cfg.kind) && (e.phase == Merged || e.phase == Playing)
    requires e.peerSync == hist                     // the peer's first SYNC had exactly this side's history
    ensures Receive(cfg, r, me, peer, hist, e, Sync(hist)) == Reply(hist, e, Ack(e.mergedLen))   // the true copy
    ensures Receive(cfg, r, me, peer, hist, e, Sync(hist + [z])).bad == Some(Protocol)            // the newer history
  {
    assert !IsPrefix(hist + [z], hist);
    assert IsPrefix(hist, hist + [z]);
  }

  // ---- the runs exist: their preconditions can be met ----

  function AnyMove(): (seq<Move>, Move) -> bool { (h: seq<Move>, m: Move) => true }

  lemma AllValid(cfg: Config, h: Hist)
    requires WF(cfg) && cfg.startPly == 0 && cfg.legal == AnyMove()
    requires forall p :: 0 <= p < |h| ==> LevelOk(cfg, p, h[p].level)
    ensures Valid(cfg, h)
  {}

  lemma RunsExist()
  {
    var e0 := Entry(1, 0); var e1 := Entry(2, 0); var e2 := Entry(3, 0); var ai := Entry(2, 2);
    var c2 := Config(Mesh, [0, 2, 1], -1, 0, AnyMove());
    AllValid(c2, [e0, e1, e2]);
    var t2 := F2_AckQueueRowEndsHonestGame(c2, SpecRules(Mesh), e0, e1, e2);
    var c5 := Config(Mesh, [2, 0, 1], -1, 0, AnyMove());
    AllValid(c5, [e0, e1]);
    var t5 := F5_CopyOfHeldMoveEndsHonestGame(c5, SpecRules(Mesh), e0, e1);
    var c6 := Config(AiSeat, [0, 0, 1], 1, 0, AnyMove());
    AllValid(c6, [e0, ai]);
    var t6 := F6_ResignAgainstAiSeatEndsInDesync(c6, SpecRules(AiSeat), e0, ai);
    var c7 := Config(Mesh, [1, 0, 2], -1, 0, AnyMove());
    AllValid(c7, [e0]);
    var t7 := F7_StaleAckOfSyncEndsHonestGame(c7, SpecRules(Mesh), e0);
    assert t2[|t2| - 1].bad && t5[|t5| - 1].bad && t6[|t6| - 1].bad && t7[|t7| - 1].bad;
  }
}
