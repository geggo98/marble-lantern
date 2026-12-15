// Start.dfy: the start of a game of three people ("Invitation with two guests", rule 9) and
// the ways out of a game (P5).
//
// Three sides. Each side has two links. What matters for the start is, per link end, whether
// the first HELLO of the link has passed there, whether this side has sent LINKED on the link,
// and whether a LINKED has arrived on it. When a HELLO passes is up to the environment: a
// session can open on one end and die before the other end reads anything.
// Signals (LINKED, CANCEL, END) travel in a set: each can arrive at any time, more than once,
// or never. A side can crash; a side that had not started then has no game any more.
// With `byz == Some(z)`, any signal can arrive from z.
//
// Proved:
//   LinkedRule       a side that has started knows that both links of every honest side have
//                    passed a first HELLO: all three links have opened at least once
//   FixedDeadline    with the deadline condition "has sent LINKED on no link", a side that
//                    gives up by the deadline knows that no honest side has started
//   P5_Exit          a side that has not started can always cancel, a side that has started
//                    can always leave; both end its game at once, whatever the others do
//   F4               with the deadline condition of the spec, "has not sent LINKED on both
//                    links", a side can give up while another side has started, and the
//                    started side then ignores the CANCEL (P5 spec, rule 8)
//   NoLinkedRule     without LINKED (start after the own two HELLOs), a side starts while
//                    the third link has never opened (the mutation run of this file)

include "Rules.dfy"

module Start {
  import opened Rules

  datatype Ph = Starting | Started | NotStarted | Over | Lost   // Lost: crashed before the start, the game is gone

  datatype Sig = Linked | Cancel | End

  datatype Packet = Packet(from: Side, to: Side, sig: Sig)

  // hello[y], sent[y], got[y] are indexed by the co-player y of the link; the own index is unused.
  datatype SN = SN(
    ph: Ph,
    started: bool,       // ghost: this side has started the game at some time (it stored the record)
    hello: seq<bool>,    // the first HELLO of the link to y has passed on this side
    sent: seq<bool>,     // this side has sent LINKED to y
    got: seq<bool>)      // a LINKED of y has arrived

  datatype SState = SState(nodes: seq<SN>, net: set<Packet>)

  datatype SRules = SRules(
    linked: bool,              // rule 9: start only after both own HELLOs and a LINKED on each link
    deadlineSpec: bool,        // the deadline fires for a side that "has not sent LINKED on both links"
    cancelEndsStarted: bool)   // not in the spec: a CANCEL of a co-player ends a started game like a LEAVE

  const SpecStart: SRules := SRules(true, true, false)
  const FixedStart: SRules := SRules(true, false, true)
  const NoLinkedStart: SRules := SRules(false, true, false)   // the mutation

  datatype SCtx = SCtx(r: SRules, byz: Option<Side>)

  predicate Honest(c: SCtx, x: Side) { x < 3 && c.byz != Some(x) }

  function P1(x: Side): Side requires x < 3 { (x + 1) % 3 }
  function P2(x: Side): Side requires x < 3 { (x + 2) % 3 }

  predicate Shape(s: SState) {
    |s.nodes| == 3 && forall x :: 0 <= x < 3 ==> |s.nodes[x].hello| == 3 && |s.nodes[x].sent| == 3 && |s.nodes[x].got| == 3
  }

  predicate HelloBoth(n: SN, x: Side) requires x < 3 && |n.hello| == 3 { n.hello[P1(x)] && n.hello[P2(x)] }

  predicate Init(s: SState) {
    Shape(s) && s.net == {} &&
    forall x :: 0 <= x < 3 ==> s.nodes[x] == SN(Starting, false, [false, false, false], [false, false, false], [false, false, false])
  }

  // The deadline condition of rule 9, as written and as proposed.
  predicate DeadlineCond(r: SRules, n: SN, x: Side) requires x < 3 && |n.sent| == 3 {
    if r.deadlineSpec then !(n.sent[P1(x)] && n.sent[P2(x)]) else !n.sent[P1(x)] && !n.sent[P2(x)]
  }

  datatype SStep =
    | HelloPass(x: Side, y: Side)      // the first HELLO of the link x - y passes on x
    | SendLinked(x: Side, y: Side)
    | Recv(pk: Packet)
    | StartGame(x: Side)
    | Deadline(x: Side)                // 300,000 ms have passed: CANCEL to both co-players
    | UserCancel(x: Side)              // "End game" before the start
    | Leave(x: Side)                   // "End game" after the start: END to both co-players
    | Crash(x: Side)

  function WithPh(s: SState, x: Side, ph: Ph): SState requires Shape(s) && x < 3 {
    s.(nodes := s.nodes[x := s.nodes[x].(ph := ph)])
  }

  ghost predicate Step(c: SCtx, s: SState, s': SState, st: SStep)
    requires Shape(s)
  {
    match st
    case HelloPass(x, y) =>
      Honest(c, x) && y < 3 && x != y && (s.nodes[x].ph == Starting || s.nodes[x].ph == Started) &&
      s' == s.(nodes := s.nodes[x := s.nodes[x].(hello := s.nodes[x].hello[y := true])])
    case SendLinked(x, y) =>
      // "When the first HELLO of each of its two links has passed, a side sends LINKED once on each open session"
      Honest(c, x) && y < 3 && x != y && (s.nodes[x].ph == Starting || s.nodes[x].ph == Started) && HelloBoth(s.nodes[x], x) &&
      s' == s.(nodes := s.nodes[x := s.nodes[x].(sent := s.nodes[x].sent[y := true])], net := s.net + {Packet(x, y, Linked)})
    case Recv(pk) =>
      var x := pk.to;
      Honest(c, x) && pk.from < 3 && pk.from != x && (pk in s.net || c.byz == Some(pk.from)) &&
      var n := s.nodes[x];
      s' == (match pk.sig
        case Linked => if n.ph == Starting || n.ph == Started then s.(nodes := s.nodes[x := n.(got := n.got[pk.from := true])]) else s
        case Cancel =>
          // P5 spec, rule 8: "If a CANCEL arrives for a game in `starting`, then that game ends as `not-started`"
          if n.ph == Starting then WithPh(s, x, NotStarted)
          else if n.ph == Started && c.r.cancelEndsStarted then WithPh(s, x, Over)
          else s
        case End => if n.ph == Starting then WithPh(s, x, NotStarted) else if n.ph == Started then WithPh(s, x, Over) else s)
    case StartGame(x) =>
      Honest(c, x) && s.nodes[x].ph == Starting && HelloBoth(s.nodes[x], x) &&
      (c.r.linked ==> s.nodes[x].got[P1(x)] && s.nodes[x].got[P2(x)]) &&
      s' == s.(nodes := s.nodes[x := s.nodes[x].(ph := Started, started := true)])
    case Deadline(x) =>
      Honest(c, x) && s.nodes[x].ph == Starting && DeadlineCond(c.r, s.nodes[x], x) &&
      s' == WithPh(s, x, NotStarted).(net := s.net + {Packet(x, P1(x), Cancel), Packet(x, P2(x), Cancel)})
    case UserCancel(x) =>
      Honest(c, x) && s.nodes[x].ph == Starting &&
      s' == WithPh(s, x, NotStarted).(net := s.net + {Packet(x, P1(x), Cancel), Packet(x, P2(x), Cancel)})
    case Leave(x) =>
      Honest(c, x) && s.nodes[x].ph == Started &&
      s' == WithPh(s, x, Over).(net := s.net + {Packet(x, P1(x), End), Packet(x, P2(x), End)})
    case Crash(x) =>
      // a started game is stored and can be resumed; a game that had not started is gone, and nothing is sent
      Honest(c, x) && s' == (if s.nodes[x].ph == Starting then WithPh(s, x, Lost) else s)
  }

  ghost predicate Next(c: SCtx, s: SState, s': SState) requires Shape(s) { exists st: SStep :: Step(c, s, s', st) }

  ghost predicate Run(c: SCtx, tr: seq<SState>) {
    |tr| > 0 && Init(tr[0]) && forall i :: 0 <= i < |tr| - 1 ==> Shape(tr[i]) && Next(c, tr[i], tr[i + 1])
  }

  // ---- invariant ----

  ghost predicate Inv(c: SCtx, s: SState) {
    && Shape(s)
    && (forall x :: 0 <= x < 3 && Honest(c, x) ==>
          var n := s.nodes[x];
          && (n.started <==> n.ph == Started || n.ph == Over)
          && (n.started && c.r.linked ==> HelloBoth(n, x) && n.got[P1(x)] && n.got[P2(x)])
          && (forall y :: 0 <= y < 3 && y != x && n.sent[y] ==> HelloBoth(n, x))
          && (forall y :: 0 <= y < 3 && y != x && Honest(c, y) && n.got[y] ==> Packet(y, x, Linked) in s.net))
    && (forall pk :: pk in s.net ==> pk.from < 3 && pk.to < 3 && pk.from != pk.to && Honest(c, pk.from)
                                     && (pk.sig == Linked ==> s.nodes[pk.from].sent[pk.to]))
  }

  // One side changed; the others and the old signals are as before.
  lemma OneNode(c: SCtx, s: SState, s': SState, x: Side)
    requires Inv(c, s) && Shape(s') && Honest(c, x) && s.net <= s'.net
    requires forall z :: 0 <= z < 3 && z != x ==> s'.nodes[z] == s.nodes[z]
    requires var n := s.nodes[x]; var n' := s'.nodes[x];
      && (n'.started <==> n'.ph == Started || n'.ph == Over)
      && (n'.started && c.r.linked ==> HelloBoth(n', x) && n'.got[P1(x)] && n'.got[P2(x)])
      && (forall y :: 0 <= y < 3 && y != x && n'.sent[y] ==> HelloBoth(n', x))
      && (forall y :: 0 <= y < 3 && y != x && Honest(c, y) && n'.got[y] ==> Packet(y, x, Linked) in s'.net)
      && (forall y :: 0 <= y < 3 && n.sent[y] ==> n'.sent[y])
    requires forall pk :: pk in s'.net && pk !in s.net ==> pk.from == x && pk.to < 3 && pk.to != x && (pk.sig == Linked ==> s'.nodes[x].sent[pk.to])
    ensures Inv(c, s')
  {
    forall z | 0 <= z < 3 && Honest(c, z) && z != x
      ensures forall y :: 0 <= y < 3 && y != z && Honest(c, y) && s'.nodes[z].got[y] ==> Packet(y, z, Linked) in s'.net
    {}
  }

  lemma NextInv(c: SCtx, s: SState, s': SState)
    requires Inv(c, s) && Next(c, s, s')
    ensures Inv(c, s')
  {
    var st: SStep :| Step(c, s, s', st);
    match st {
      case HelloPass(x, y) => OneNode(c, s, s', x);
      case SendLinked(x, y) => OneNode(c, s, s', x);
      case Recv(pk) => OneNode(c, s, s', pk.to);
      case StartGame(x) => OneNode(c, s, s', x);
      case Deadline(x) => OneNode(c, s, s', x);
      case UserCancel(x) => OneNode(c, s, s', x);
      case Leave(x) => OneNode(c, s, s', x);
      case Crash(x) => OneNode(c, s, s', x);
    }
  }

  lemma ReachInv(c: SCtx, tr: seq<SState>)
    requires Run(c, tr)
    ensures forall i :: 0 <= i < |tr| ==> Inv(c, tr[i])
  {
    var k := 0;
    while k < |tr| - 1
      invariant 0 <= k < |tr|
      invariant forall i :: 0 <= i <= k ==> Inv(c, tr[i])
    {
      NextInv(c, tr[k], tr[k + 1]);
      k := k + 1;
    }
  }

  // ---- theorems ----

  // The LINKED rule: when an honest side has started, both links of every honest side have
  // passed a first HELLO. With three honest sides: all three links have opened at least once.
  lemma LinkedRule(c: SCtx, tr: seq<SState>, i: nat, x: Side, z: Side)
    requires c.r.linked && Run(c, tr) && i < |tr| && Honest(c, x) && Honest(c, z)
    requires Shape(tr[i]) ==> tr[i].nodes[x].started
    ensures Shape(tr[i]) && HelloBoth(tr[i].nodes[z], z)
  {
    ReachInv(c, tr);
    var s := tr[i];
    if z != x {
      assert s.nodes[x].got[z];
      assert Packet(z, x, Linked) in s.net;
    }
  }

  // With the proposed deadline condition, a side that gives up by the deadline knows that no
  // honest side has started: it has sent no LINKED, and nobody starts without its LINKED.
  lemma FixedDeadline(c: SCtx, tr: seq<SState>, i: nat, x: Side, y: Side)
    requires c.r.linked && !c.r.deadlineSpec && Run(c, tr) && i < |tr| && Honest(c, x) && Honest(c, y)
    requires Shape(tr[i]) ==> tr[i].nodes[x].ph == Starting && DeadlineCond(c.r, tr[i].nodes[x], x)
    ensures Shape(tr[i]) && !tr[i].nodes[y].started
  {
    ReachInv(c, tr);
    var s := tr[i];
    if y == x {
    } else if s.nodes[y].started {
      assert s.nodes[y].got[x];
      assert Packet(x, y, Linked) in s.net;
    }
  }

  // P5: a side that has not started can cancel, a side that has started can leave. Each is one
  // step of that side alone and ends its game.
  lemma P5_Exit(c: SCtx, s: SState, x: Side)
    requires Inv(c, s) && Honest(c, x)
    ensures s.nodes[x].ph == Starting ==> exists s' :: Step(c, s, s', UserCancel(x)) && s'.nodes[x].ph == NotStarted
    ensures s.nodes[x].ph == Started ==> exists s' :: Step(c, s, s', Leave(x)) && s'.nodes[x].ph == Over
  {
    if s.nodes[x].ph == Starting {
      var s' := WithPh(s, x, NotStarted).(net := s.net + {Packet(x, P1(x), Cancel), Packet(x, P2(x), Cancel)});
      assert Step(c, s, s', UserCancel(x));
    }
    if s.nodes[x].ph == Started {
      var s' := WithPh(s, x, Over).(net := s.net + {Packet(x, P1(x), End), Packet(x, P2(x), End)});
      assert Step(c, s, s', Leave(x));
    }
  }

  // P5, with the proposed CANCEL rule: a CANCEL of a co-player ends the receiver's game in
  // every live phase, so one side's exit reaches every side that the signal reaches.
  lemma P5_CancelEndsEveryGame(c: SCtx, s: SState, s': SState, pk: Packet)
    requires Inv(c, s) && c.r.cancelEndsStarted && Step(c, s, s', Recv(pk)) && pk.sig == Cancel
    ensures s'.nodes[pk.to].ph != Starting && s'.nodes[pk.to].ph != Started
  {}

  // ---- decision tables of one side (compiled by StartVectors.dfy, the oracle of web/src/online/game/mesh-start.test.ts) ----
  //
  // The same decisions as `Step`, as functions of one side's node. `Step` is ghost (it talks about the whole run); these are
  // plain functions that a driver can call and print. The three lemmas below prove that they are the steps.

  predicate NShape(n: SN) { |n.hello| == 3 && |n.sent| == 3 && |n.got| == 3 }

  // Rule 9: a side starts when both of its links have passed a first HELLO and a LINKED has arrived on each.
  function CanStart(r: SRules, n: SN, x: Side): bool requires x < 3 && NShape(n) {
    n.ph == Starting && HelloBoth(n, x) && (r.linked ==> n.got[P1(x)] && n.got[P2(x)])
  }

  // "When the first HELLO of each of its two links has passed, a side sends LINKED."
  function CanSendLinked(n: SN, x: Side): bool requires x < 3 && NShape(n) {
    (n.ph == Starting || n.ph == Started) && HelloBoth(n, x)
  }

  // The start deadline of 300,000 ms.
  function CanDeadline(r: SRules, n: SN, x: Side): bool requires x < 3 && NShape(n) {
    n.ph == Starting && DeadlineCond(r, n, x)
  }

  // What a signal from `from` does to the receiver's node.
  function OnRecv(r: SRules, n: SN, from: Side, sig: Sig): SN requires from < 3 && NShape(n) {
    match sig
    case Linked => if n.ph == Starting || n.ph == Started then n.(got := n.got[from := true]) else n
    case Cancel => if n.ph == Starting then n.(ph := NotStarted) else if n.ph == Started && r.cancelEndsStarted then n.(ph := Over) else n
    case End => if n.ph == Starting then n.(ph := NotStarted) else if n.ph == Started then n.(ph := Over) else n
  }

  lemma TablesDecideSteps(c: SCtx, s: SState, x: Side)
    requires Shape(s) && Honest(c, x)
    ensures CanStart(c.r, s.nodes[x], x) <==> exists s' :: Step(c, s, s', StartGame(x))
    ensures CanDeadline(c.r, s.nodes[x], x) <==> exists s' :: Step(c, s, s', Deadline(x))
  {
    if CanStart(c.r, s.nodes[x], x) {
      var s' := s.(nodes := s.nodes[x := s.nodes[x].(ph := Started, started := true)]);
      assert Step(c, s, s', StartGame(x));
    }
    if CanDeadline(c.r, s.nodes[x], x) {
      var s' := WithPh(s, x, NotStarted).(net := s.net + {Packet(x, P1(x), Cancel), Packet(x, P2(x), Cancel)});
      assert Step(c, s, s', Deadline(x));
    }
  }

  lemma TableDecidesSendLinked(c: SCtx, s: SState, x: Side, y: Side)
    requires Shape(s) && Honest(c, x) && y < 3 && y != x
    ensures CanSendLinked(s.nodes[x], x) <==> exists s' :: Step(c, s, s', SendLinked(x, y))
  {
    if CanSendLinked(s.nodes[x], x) {
      var s' := s.(nodes := s.nodes[x := s.nodes[x].(sent := s.nodes[x].sent[y := true])], net := s.net + {Packet(x, y, Linked)});
      assert Step(c, s, s', SendLinked(x, y));
    }
  }

  lemma RecvIsTable(c: SCtx, s: SState, s': SState, pk: Packet)
    requires Shape(s) && Step(c, s, s', Recv(pk))
    ensures s'.nodes[pk.to] == OnRecv(c.r, s.nodes[pk.to], pk.from, pk.sig)
    ensures forall z :: 0 <= z < 3 && z != pk.to ==> s'.nodes[z] == s.nodes[z]
  {}

  // ---- runs ----

  lemma Ext(c: SCtx, tr: seq<SState>, s': SState, st: SStep)
    requires Run(c, tr) && Shape(tr[|tr| - 1]) && Step(c, tr[|tr| - 1], s', st)
    ensures Run(c, tr + [s'])
  {
    var tr' := tr + [s'];
    forall i | 0 <= i < |tr'| - 1 ensures Shape(tr'[i]) && Next(c, tr'[i], tr'[i + 1]) {
      if i < |tr| - 1 { assert tr'[i] == tr[i] && tr'[i + 1] == tr[i + 1]; }
      else { assert tr'[i] == tr[|tr| - 1] && tr'[i + 1] == s'; }
    }
  }

  const F: seq<bool> := [false, false, false]

  // F4. Sides 0 (host), 1 and 2 (guests), all honest.
  //   1. Every first HELLO passes, on all six link ends.
  //   2. Side 2's session with side 0 has ended, so side 2 sends LINKED only to side 1.
  //      Sides 0 and 1 send LINKED on both links.
  //   3. Side 1 has both LINKEDs and starts: it stores the game and may move.
  //   4. The session between 0 and 2 does not come back. After 300,000 ms side 2 "has not sent
  //      LINKED on both links": it sends CANCEL and ends as `not-started`.
  //   5. Side 0 is still `starting` and ends by rule 8. Side 1 has started and ignores the CANCEL.
  // End: side 1 holds a started, stored game; sides 0 and 2 have none. The spec says of this
  // deadline "No side has started then", and criterion 39 expects "no side keeps a stored record".
  // With `FixedStart`, step 4 is not possible (lemma FixedDeadline), and a CANCEL ends side 1's game.
  function AfterHellos(): SState {
    var n0 := SN(Starting, false, F, F, F);
    SState([n0.(hello := [false, true, true]), n0.(hello := [true, false, true]), n0.(hello := [true, true, false])], {})
  }

  lemma F4_Hellos(c: SCtx) returns (tr: seq<SState>)
    requires c.byz.None?
    ensures Run(c, tr) && tr[|tr| - 1] == AfterHellos()
  {
    var n0 := SN(Starting, false, F, F, F);
    var s := SState([n0, n0, n0], {});
    tr := [s];
    var s1 := s.(nodes := s.nodes[0 := n0.(hello := F[1 := true])]);
    assert Step(c, s, s1, HelloPass(0, 1)); Ext(c, tr, s1, HelloPass(0, 1)); tr := tr + [s1];
    var s2 := s1.(nodes := s1.nodes[0 := n0.(hello := [false, true, true])]);
    assert Step(c, s1, s2, HelloPass(0, 2)) by { assert F[1 := true][2 := true] == [false, true, true]; }
    Ext(c, tr, s2, HelloPass(0, 2)); tr := tr + [s2];
    var s3 := s2.(nodes := s2.nodes[1 := n0.(hello := F[0 := true])]);
    assert Step(c, s2, s3, HelloPass(1, 0)); Ext(c, tr, s3, HelloPass(1, 0)); tr := tr + [s3];
    var s4 := s3.(nodes := s3.nodes[1 := n0.(hello := [true, false, true])]);
    assert Step(c, s3, s4, HelloPass(1, 2)) by { assert F[0 := true][2 := true] == [true, false, true]; }
    Ext(c, tr, s4, HelloPass(1, 2)); tr := tr + [s4];
    var s5 := s4.(nodes := s4.nodes[2 := n0.(hello := F[0 := true])]);
    assert Step(c, s4, s5, HelloPass(2, 0)); Ext(c, tr, s5, HelloPass(2, 0)); tr := tr + [s5];
    var s6 := s5.(nodes := s5.nodes[2 := n0.(hello := [true, true, false])]);
    assert Step(c, s5, s6, HelloPass(2, 1)) by { assert F[0 := true][1 := true] == [true, true, false]; }
    Ext(c, tr, s6, HelloPass(2, 1)); tr := tr + [s6];
    assert s6 == AfterHellos();
  }

  function AfterLinked(): SState {
    var n0 := SN(Starting, false, F, F, F);
    SState([n0.(hello := [false, true, true], sent := [false, true, true]),
            n0.(hello := [true, false, true]),
            n0.(hello := [true, true, false], sent := [false, true, false])],
           {Packet(2, 1, Linked), Packet(0, 1, Linked), Packet(0, 2, Linked)})
  }

  lemma F4_Linked(c: SCtx, tr0: seq<SState>) returns (tr: seq<SState>)
    requires c.byz.None? && Run(c, tr0) && tr0[|tr0| - 1] == AfterHellos()
    ensures Run(c, tr) && tr[|tr| - 1] == AfterLinked()
  {
    tr := tr0;
    var n0 := SN(Starting, false, F, F, F);
    var h0 := [false, true, true]; var h1 := [true, false, true]; var h2 := [true, true, false];
    var s6 := AfterHellos();
    var l21 := Packet(2, 1, Linked); var l01 := Packet(0, 1, Linked); var l02 := Packet(0, 2, Linked);
    var s7 := SState([n0.(hello := h0), n0.(hello := h1), n0.(hello := h2, sent := [false, true, false])], {l21});
    assert Step(c, s6, s7, SendLinked(2, 1)) by { assert F[1 := true] == [false, true, false]; }
    Ext(c, tr, s7, SendLinked(2, 1)); tr := tr + [s7];
    var s8 := s7.(nodes := s7.nodes[0 := n0.(hello := h0, sent := [false, true, false])], net := {l21, l01});
    assert Step(c, s7, s8, SendLinked(0, 1)) by { assert F[1 := true] == [false, true, false]; assert {l21} + {l01} == {l21, l01}; }
    Ext(c, tr, s8, SendLinked(0, 1)); tr := tr + [s8];
    var s9 := s8.(nodes := s8.nodes[0 := n0.(hello := h0, sent := [false, true, true])], net := {l21, l01, l02});
    assert Step(c, s8, s9, SendLinked(0, 2)) by { assert [false, true, false][2 := true] == [false, true, true]; assert {l21, l01} + {l02} == {l21, l01, l02}; }
    Ext(c, tr, s9, SendLinked(0, 2)); tr := tr + [s9];
    assert s9 == AfterLinked();
  }

  lemma F4_OneSideStartsAlone() returns (tr: seq<SState>)
    ensures var c := SCtx(SpecStart, None);
      Run(c, tr) && Shape(tr[|tr| - 1]) &&
      var s := tr[|tr| - 1];
      s.nodes[1].ph == Started && s.nodes[0].ph == NotStarted && s.nodes[2].ph == NotStarted &&
      // every CANCEL has been delivered: nothing in the network can still end side 1's game
      Packet(2, 1, Cancel) in s.net && Step(c, s, s, Recv(Packet(2, 1, Cancel)))
  {
    var c := SCtx(SpecStart, None);
    var n0 := SN(Starting, false, F, F, F);
    var h1 := [true, false, true];
    // 1, 2
    tr := F4_Hellos(c);
    tr := F4_Linked(c, tr);
    var s9 := AfterLinked();
    var l21 := Packet(2, 1, Linked); var l01 := Packet(0, 1, Linked);
    // 3
    var s10 := s9.(nodes := s9.nodes[1 := n0.(hello := h1, got := [true, false, false])]);
    assert Step(c, s9, s10, Recv(l01)) by { assert F[0 := true] == [true, false, false]; }
    Ext(c, tr, s10, Recv(l01)); tr := tr + [s10];
    var s11 := s10.(nodes := s10.nodes[1 := n0.(hello := h1, got := [true, false, true])]);
    assert Step(c, s10, s11, Recv(l21)) by { assert [true, false, false][2 := true] == [true, false, true]; }
    Ext(c, tr, s11, Recv(l21)); tr := tr + [s11];
    var n1 := SN(Started, true, h1, F, [true, false, true]);
    var s12 := s11.(nodes := s11.nodes[1 := n1]);
    assert Step(c, s11, s12, StartGame(1));
    Ext(c, tr, s12, StartGame(1)); tr := tr + [s12];
    // 4
    var n2 := n0.(hello := [true, true, false], sent := [false, true, false]);
    assert s12.nodes[2] == n2 && DeadlineCond(c.r, n2, 2);
    var c20 := Packet(2, 0, Cancel); var c21 := Packet(2, 1, Cancel);
    var s13 := WithPh(s12, 2, NotStarted).(net := s12.net + {c20, c21});
    assert Step(c, s12, s13, Deadline(2));
    Ext(c, tr, s13, Deadline(2)); tr := tr + [s13];
    // 5
    var s14 := WithPh(s13, 0, NotStarted);
    assert Step(c, s13, s14, Recv(c20));
    Ext(c, tr, s14, Recv(c20)); tr := tr + [s14];
    assert Step(c, s14, s14, Recv(c21));
  }

  // The same deliveries with the proposed rules: the CANCEL ends side 1's game.
  lemma F4_FixedCancelEndsStartedGame(c: SCtx, s: SState, s': SState)
    requires Inv(c, s) && c.r == FixedStart && Honest(c, 1) && s.nodes[1].ph == Started
    requires Step(c, s, s', Recv(Packet(2, 1, Cancel)))
    ensures s'.nodes[1].ph == Over
  {}

  // The mutation: without the LINKED rule, the host starts as soon as its own two links have
  // passed a first HELLO, while the link between the guests has never opened.
  lemma NoLinkedRule_HostStartsAlone() returns (tr: seq<SState>)
    ensures var c := SCtx(NoLinkedStart, None);
      Run(c, tr) && Shape(tr[|tr| - 1]) && tr[|tr| - 1].nodes[0].started && !HelloBoth(tr[|tr| - 1].nodes[1], 1)
  {
    var c := SCtx(NoLinkedStart, None);
    var n0 := SN(Starting, false, F, F, F);
    var s := SState([n0, n0, n0], {});
    tr := [s];
    var s1 := s.(nodes := s.nodes[0 := n0.(hello := F[1 := true])]);
    assert Step(c, s, s1, HelloPass(0, 1)); Ext(c, tr, s1, HelloPass(0, 1)); tr := tr + [s1];
    var s2 := s1.(nodes := s1.nodes[0 := n0.(hello := [false, true, true])]);
    assert Step(c, s1, s2, HelloPass(0, 2)) by { assert F[1 := true][2 := true] == [false, true, true]; }
    Ext(c, tr, s2, HelloPass(0, 2)); tr := tr + [s2];
    var s3 := s2.(nodes := s2.nodes[0 := SN(Started, true, [false, true, true], F, F)]);
    assert Step(c, s2, s3, StartGame(0));
    Ext(c, tr, s3, StartGame(0)); tr := tr + [s3];
  }
}
