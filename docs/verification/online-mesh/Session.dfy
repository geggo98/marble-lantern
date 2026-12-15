// Session.dfy: one session on one link, with exact message order.
//
// Two honest sides, `a` (side x) and `b` (side y), share one session. The record layer
// delivers each record once and in send order (LEDGER.md row A2), so each direction is a
// FIFO queue. Everything else that happens in the game is the environment of this link:
//   - each side may leave the session at any time (loss, close, rebuild, crash, reload),
//     alone, without the other side noticing; undelivered messages are then never read;
//   - each side may send copies of its messages at any time (R13);
//   - in a mesh, the third side moves whenever its seat is on turn, and each side's history
//     may grow by moves that it learned on its other link (a MOVE of the third side, or any
//     move relayed in a SYNC) at any time.
// `G` is the canonical move list: every move that its seat owner has made, in ply order.
//
// What is proved here (for sessions and games of any length):
//   NoFalseDesync  with `FixedRules`, no honest side ever finds a violation
//   P7             the ACK check of the sync window accepts every ACK of an honest peer that
//                  was still in the session when this side merged, and never needs more than
//                  the one third-seat ply of tolerance
//   P1 (settled)   two ends that are both `Playing` with nothing in flight hold the same
//                  history, up to one ply of the third side that is on its way on another link
// Findings.dfy shows the runs in which `SpecRules` ends an honest game.

include "Node.dfy"

module Session {
  import opened Rules
  import opened Node

  // x is the side of `a`, y the side of `b`.
  datatype Ctx = Ctx(cfg: Config, r: RuleSet, x: Side, y: Side)

  predicate CtxOk(c: Ctx) { WF(c.cfg) && c.x != c.y && c.x < Sides(c.cfg) && c.y < Sides(c.cfg) }

  function FlipC(c: Ctx): Ctx { Ctx(c.cfg, c.r, c.y, c.x) }

  // orig: the first MOVE record of its ply on this session (a copy has orig == false).
  datatype Pkt = Pkt(m: Msg, orig: bool)

  datatype NodeS = NodeS(
    hist: Hist,
    e: End,
    over: bool,        // this side's game is over (it resigned or left, or the peer did)
    acks: set<nat>,    // every n that this side sent in an ACK on this session
    clean: bool)       // ghost: the peer had not left the session when this side merged

  datatype S = S(G: Hist, a: NodeS, b: NodeS, ab: seq<Pkt>, ba: seq<Pkt>, bad: bool)

  function Flip(s: S): S { S(s.G, s.b, s.a, s.ba, s.ab, s.bad) }

  function Pk(ms: seq<Msg>): seq<Pkt> {
    if ms == [] then [] else [Pkt(ms[0], true)] + Pk(ms[1..])
  }

  function AckSet(ms: seq<Msg>): set<nat> {
    if ms == [] then {} else (if ms[0].Ack? then {ms[0].n} else {}) + AckSet(ms[1..])
  }

  // ---- initial states ----

  predicate Init(c: Ctx, s: S)
    requires CtxOk(c)
  {
    Valid(c.cfg, s.G) &&
    IsPrefix(s.a.hist, s.G) && IsPrefix(s.b.hist, s.G) &&
    // a side stores each of its moves before anyone else can know it
    (forall q :: |s.a.hist| <= q < |s.G| ==> OwnerOf(c.cfg, q) != c.x) &&
    (forall q :: |s.b.hist| <= q < |s.G| ==> OwnerOf(c.cfg, q) != c.y) &&
    s.a.e == Fresh && s.b.e == Fresh && !s.a.over && !s.b.over &&
    s.a.acks == {} && s.b.acks == {} && s.ab == [] && s.ba == [] && !s.bad
  }

  // ---- steps of side a (side b takes the same steps on the flipped state) ----

  // The session opens on this side: HELLO, then SYNC with the whole history.
  predicate CanOpen(s: S) { s.a.e.phase == Closed && !s.a.over }
  function OpenA(s: S): S
    requires CanOpen(s)
  {
    s.(a := s.a.(e := Open(s.a.hist).0), ab := s.ab + Pk(Open(s.a.hist).1))
  }

  // A local move, or on the host a move of the AI seat.
  predicate CanLocal(c: Ctx, s: S, en: Entry)
    requires CtxOk(c)
  {
    !s.a.over && MayMove(s.a.e) && s.a.hist == s.G && OwnerOf(c.cfg, |s.G|) == c.x && EntryOk(c.cfg, s.G, en)
  }
  function LocalA(c: Ctx, s: S, en: Entry): S
    requires CtxOk(c) && CanLocal(c, s, en)
  {
    var (e', out) := AfterLocal(s.a.e, |s.G|, en);
    s.(G := s.G + [en], a := s.a.(hist := s.G + [en], e := e'), ab := s.ab + Pk(out))
  }

  // The third side of a mesh moves. It is not modelled as a node: it moves whenever its seat
  // is on turn, which is more than the real third side can do.
  predicate CanThird(c: Ctx, s: S, en: Entry)
    requires CtxOk(c)
  {
    c.cfg.kind == Mesh && Third(c.cfg, c.x, c.y, |s.G|) && EntryOk(c.cfg, s.G, en)
  }
  function ThirdMove(s: S, en: Entry): S { s.(G := s.G + [en]) }

  // This side learns the next move of G outside this session: in a mesh on its other link, in
  // any game on an earlier or later session of this link while it is not in this one.
  predicate CanAdvance(c: Ctx, s: S)
    requires CtxOk(c)
  {
    !s.a.over && |s.a.hist| < |s.G| && (c.cfg.kind == Mesh || !InSession(s.a.e.phase))
  }
  function AdvanceA(c: Ctx, s: S): S
    requires CtxOk(c) && CanAdvance(c, s)
  {
    var h := s.a.hist + [s.G[|s.a.hist|]];
    var res := Release(c.cfg, c.x, c.y, h, s.a.e);
    s.(a := s.a.(hist := res.hist, e := res.e, acks := s.a.acks + AckSet(res.out)),
       ab := s.ab + Pk(res.out), bad := s.bad || res.bad.Some?)
  }

  // This side handles the next message of the session.
  predicate CanDeliver(s: S) { InSession(s.a.e.phase) && s.ba != [] }
  function DeliverA(c: Ctx, s: S): S
    requires CtxOk(c) && CanDeliver(s)
  {
    var res := Receive(c.cfg, c.r, c.x, c.y, s.a.hist, s.a.e, s.ba[0].m);
    var clean := if s.a.e.phase == Opened && s.ba[0].m.Sync? then s.b.e.phase != Gone else s.a.clean;
    s.(a := NodeS(res.hist, res.e, s.a.over || res.over, s.a.acks + AckSet(res.out), clean),
       ab := s.ab + Pk(res.out), ba := s.ba[1..], bad := s.bad || res.bad.Some?)
  }

  // This side leaves the session: loss, close, "Rebuild connection", crash or reload.
  // Its stored history stays; everything it knew about the session is gone.
  // (A side that never opens the session is a side that never takes the step Open.)
  predicate CanLeave(s: S) { InSession(s.a.e.phase) }
  function LeaveA(s: S): S { s.(a := s.a.(e := s.a.e.(phase := Gone, held := None))) }

  // R13: a copy of a MOVE of an own seat, with the stored move and level.
  predicate CanResendMove(c: Ctx, s: S, q: nat)
    requires CtxOk(c)
  { s.a.e.phase == Playing && q < |s.a.hist| && OwnerOf(c.cfg, q) == c.x }
  function ResendMoveA(s: S, q: nat): S
    requires q < |s.a.hist|
  { s.(ab := s.ab + [Pkt(MoveMsg(q, s.a.hist[q]), false)]) }

  // R13: a copy of this session's SYNC, with the bytes of the first one.
  predicate CanResendSync(s: S) { InSession(s.a.e.phase) }
  function ResendSyncA(s: S): S { s.(ab := s.ab + [Pkt(Sync(s.a.e.sync), false)]) }

  // R13: a copy of an ACK that this side sent on this session.
  predicate CanResendAck(s: S, n: nat) { InSession(s.a.e.phase) && n in s.a.acks }
  function ResendAckA(s: S, n: nat): S { s.(ab := s.ab + [Pkt(Ack(n), false)]) }

  // RESIGN or LEAVE with the length of the sender's history; the sender's game is over.
  predicate CanResign(s: S) { InSession(s.a.e.phase) && !s.a.over }
  function ResignA(s: S): S {
    s.(a := s.a.(e := s.a.e.(phase := Gone, held := None), over := true), ab := s.ab + [Pkt(Resign(|s.a.hist|), true)])
  }

  datatype Step =
    | SOpen | SLocal(en: Entry) | SThird(en: Entry) | SAdvance | SDeliver | SLeave
    | SResendMove(q: nat) | SResendSync | SResendAck(n: nat) | SResign

  predicate Enabled(c: Ctx, s: S, st: Step)
    requires CtxOk(c)
  {
    match st
    case SOpen => CanOpen(s)
    case SLocal(en) => CanLocal(c, s, en)
    case SThird(en) => CanThird(c, s, en)
    case SAdvance => CanAdvance(c, s)
    case SDeliver => CanDeliver(s)
    case SLeave => CanLeave(s)
    case SResendMove(q) => CanResendMove(c, s, q)
    case SResendSync => CanResendSync(s)
    case SResendAck(n) => CanResendAck(s, n)
    case SResign => CanResign(s)
  }

  function Do(c: Ctx, s: S, st: Step): S
    requires CtxOk(c) && Enabled(c, s, st)
  {
    match st
    case SOpen => OpenA(s)
    case SLocal(en) => LocalA(c, s, en)
    case SThird(en) => ThirdMove(s, en)
    case SAdvance => AdvanceA(c, s)
    case SDeliver => DeliverA(c, s)
    case SLeave => LeaveA(s)
    case SResendMove(q) => ResendMoveA(s, q)
    case SResendSync => ResendSyncA(s)
    case SResendAck(n) => ResendAckA(s, n)
    case SResign => ResignA(s)
  }

  // One step of the system: a step of side a, or the same step of side b.
  ghost predicate Next(c: Ctx, s: S, s': S)
    requires CtxOk(c)
  {
    exists st: Step ::
      (Enabled(c, s, st) && s' == Do(c, s, st)) ||
      (Enabled(FlipC(c), Flip(s), st) && s' == Flip(Do(FlipC(c), Flip(s), st)))
  }
}

// =====================================================================================
// SessionPause: the sync pause of 2026-12-15 as a layer over the model above.
//
// Source: the owner decision of 2026-12-15, built in web/src/online/game/mesh-game.ts
// (`#holdSync`, `#waitForPeerStart`, `#resumeSync`, `#syncExpired`; commits ae38e60 to
// 979aac6), and rule 9 of "Invitation with two guests" (a side that has not started applies
// nothing; a first SYNC that carries moves it lacks waits, with the messages behind it).
//
// The layer adds to each side whether it has started and whether it holds the peer's SYNC,
// and splits the end of a session by a timer from the other ends:
//   PHold       a side that has not started holds the first SYNC at the head of its queue
//   PStart      the side starts (the LINKED rule of Start.dfy, here an environment step)
//   PExpire     the sync window (15,000 ms) expired: enabled only while `WindowRuns`
//   PCapExpire  the start window (300,000 ms) that replaces the window at the peer end
//               expired: enabled only while `CapRuns`
// Time is not modelled. A timer is an event that may happen at any time while it is enabled;
// which of the two windows is longer is not modelled either (LEDGER.md, row A16).
// Every step of the layer is a step of `Session.Next` on the state `s`, or leaves `s` as it
// is, so every result about `Session.Next` holds for the layer too (SessionPauseProof.dfy).
// =====================================================================================

module SessionPause {
  import opened Rules
  import opened Node
  import opened Session

  datatype PNode = PNode(started: bool, holding: bool)

  datatype PS = PS(s: S, pa: PNode, pb: PNode)

  function PFlip(p: PS): PS { PS(Flip(p.s), p.pb, p.pa) }

  // Either side may start as started or not; nothing is held yet.
  predicate PInit(c: Ctx, p: PS)
    requires CtxOk(c)
  {
    Init(c, p.s) && !p.pa.holding && !p.pb.holding
  }

  // Rule 9 restricts the steps of a side that has not started: no local move, no move learned
  // elsewhere, no MOVE handled (it waits), and a first SYNC that carries moves the side lacks
  // is not handled (it is held). A held SYNC blocks the queue behind it.
  predicate OldOk(p: PS, st: Step) {
    match st
    case SLocal(_) => p.pa.started
    case SAdvance => p.pa.started
    case SDeliver =>
      !p.pa.holding && p.s.ba != [] &&
      (p.pa.started || (!p.s.ba[0].m.MoveMsg? && !HoldsSync(false, p.s.a.hist, p.s.a.e, p.s.ba[0].m)))
    case _ => true
  }

  datatype PStep = Old(st: Step) | PHold | PStart | PExpire | PCapExpire

  predicate PEnabled(c: Ctx, p: PS, st: PStep)
    requires CtxOk(c)
  {
    match st
    case Old(o) => Enabled(c, p.s, o) && OldOk(p, o)
    case PHold => !p.pa.holding && p.s.ba != [] && HoldsSync(p.pa.started, p.s.a.hist, p.s.a.e, p.s.ba[0].m)
    case PStart => !p.pa.started
    case PExpire => WindowRuns(c.r, p.s.a.e, p.pa.holding)
    case PCapExpire => CapRuns(c.r, p.s.a.e)
  }

  // A side whose session ends drops what it held (`l.waiting = []` when the session detaches).
  function PDo(c: Ctx, p: PS, st: PStep): PS
    requires CtxOk(c) && PEnabled(c, p, st)
  {
    match st
    case Old(o) =>
      var s' := Do(c, p.s, o);
      PS(s', p.pa.(holding := p.pa.holding && s'.a.e.phase == Opened), p.pb)
    case PHold => p.(pa := p.pa.(holding := true))
    case PStart => p.(pa := PNode(true, false))
    case PExpire => PS(LeaveA(p.s), p.pa.(holding := false), p.pb)
    case PCapExpire => PS(LeaveA(p.s), p.pa.(holding := false), p.pb)
  }

  ghost predicate PNext(c: Ctx, p: PS, p': PS)
    requires CtxOk(c)
  {
    exists st: PStep ::
      (PEnabled(c, p, st) && p' == PDo(c, p, st)) ||
      (PEnabled(FlipC(c), PFlip(p), st) && p' == PFlip(PDo(FlipC(c), PFlip(p), st)))
  }

  ghost predicate PRun(c: Ctx, tr: seq<PS>)
    requires CtxOk(c)
  {
    |tr| > 0 && PInit(c, tr[0]) && forall i :: 0 <= i < |tr| - 1 ==> PNext(c, tr[i], tr[i + 1])
  }
}
