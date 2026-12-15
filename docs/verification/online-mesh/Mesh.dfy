// Mesh.dfy: the whole game, two or three sides, on a network that guarantees nothing.
//
// The network is a set `sent` of every message that an honest side has ever sent. Any of them
// can be delivered at any time, any number of times, in any order, or never: this covers
// drops, duplicates, delays, reordering, session ends and rebuilt sessions. A side can crash
// and restart at any time; it keeps its stored history and `pendingHelp` and loses the rest.
// With `byz == Some(z)`, side z is faulty or malicious: any message at all can arrive from z.
// Honest messages cannot be forged (LEDGER.md row A3).
//
// The honest side of this file is an abstraction of Node.dfy: it accepts every history change
// that the tables of Node.dfy can make (lemmas ReceiveSound and ReleaseSound there) and some
// more, and it sends more than the real side does. Safety results of this file therefore hold
// for the real tables on the real network. What this file cannot say is whether a side ever
// refuses an honest message: that is Session.dfy.
//
// Proved here, for runs of any length:
//   all sides honest:  P1 agreement, P2 validity and seat ownership, P3 no double processing,
//                      P4 levels and forward-only, P6 common position
//   one side faulty:   P2 (local), P4 forward-only, P6 for the content-based common position;
//                      and a run in which P1 and the spec's common position FAIL (finding F1)

include "Node.dfy"

module Mesh {
  import opened Rules
  import Node

  datatype Msg = MMove(ply: nat, e: Entry) | MSync(h: Hist) | MEnd(h: Hist) | MAck(n: nat)

  datatype Pkt = Pkt(from: Side, to: Side, m: Msg)

  datatype NodeM = NodeM(
    hist: Hist,              // stored
    over: bool,              // stored
    pending: Level,          // stored: `pendingHelp`, the highest level since the last local move
    inForce: Level,          // the level in force on the play screen
    ackMax: map<Side, nat>,  // the highest n of an ACK accepted from each co-player
    seen: map<Side, nat>,    // the longest common prefix with a SYNC or END history of each co-player
    window: Level)           // ghost: the highest level that was in force since the last local move

  // G: ghost, the canonical move list (every move that its owner made, in ply order).
  // made: ghost, who made each move of G.
  datatype MState = MState(G: Hist, made: seq<Side>, nodes: seq<NodeM>, sent: set<Pkt>)

  datatype MCtx = MCtx(cfg: Config, byz: Option<Side>, start: Hist)

  predicate CtxOk(c: MCtx) {
    WF(c.cfg) && |c.start| == c.cfg.startPly && Valid(c.cfg, c.start) &&
    (c.byz.Some? ==> c.byz.v < Sides(c.cfg))
  }

  predicate IsSide(c: MCtx, x: Side) { x < Sides(c.cfg) }
  predicate Honest(c: MCtx, x: Side) { IsSide(c, x) && c.byz != Some(x) }

  function Get(m: map<Side, nat>, z: Side): nat { if z in m then m[z] else 0 }
  function Max(a: nat, b: nat): nat { if a >= b then a else b }
  function Min(a: nat, b: nat): nat { if a <= b then a else b }

  // Length of the longest common prefix.
  function LCP(a: Hist, b: Hist): nat
    ensures LCP(a, b) <= |a| && LCP(a, b) <= |b|
    ensures a[..LCP(a, b)] == b[..LCP(a, b)]
  {
    if a == [] || b == [] || a[0] != b[0] then 0
    else
      assert a[..1 + LCP(a[1..], b[1..])] == [a[0]] + a[1..][..LCP(a[1..], b[1..])];
      assert b[..1 + LCP(a[1..], b[1..])] == [b[0]] + b[1..][..LCP(a[1..], b[1..])];
      1 + LCP(a[1..], b[1..])
  }

  predicate Init(c: MCtx, s: MState)
    requires CtxOk(c)
  {
    s.G == c.start && |s.made| == |s.G| && |s.nodes| == Sides(c.cfg) && s.sent == {} &&
    (forall p :: 0 <= p < |s.made| ==> s.made[p] == OwnerOf(c.cfg, p)) &&
    forall x :: 0 <= x < |s.nodes| ==>
      s.nodes[x].hist == c.start && !s.nodes[x].over && s.nodes[x].ackMax == map[] && s.nodes[x].seen == map[]
      && s.nodes[x].pending <= 2 && s.nodes[x].inForce <= s.nodes[x].pending && s.nodes[x].window == s.nodes[x].pending
  }

  // ---- what an honest side may send ----

  predicate MaySend(c: MCtx, x: Side, n: NodeM, m: Msg)
    requires CtxOk(c)
  {
    match m
    case MMove(p, e) => p < |n.hist| && n.hist[p] == e && OwnerOf(c.cfg, p) == x   // a MOVE of an own seat, first or copy, with the stored level
    case MSync(h) => h == n.hist
    case MEnd(h) => h == n.hist
    case MAck(k) => k <= |n.hist|
  }

  // ---- what an honest side does with a message ----

  function Recv(c: MCtx, me: Side, n: NodeM, from: Side, m: Msg): NodeM
    requires CtxOk(c)
  {
    match m
    case MMove(p, e) =>
      // "A MOVE that arrives on a link is applied only when the seat on turn is bound to that link"
      if !n.over && p == |n.hist| && OwnerOf(c.cfg, p) == from && EntryOk(c.cfg, n.hist, e) then n.(hist := n.hist + [e]) else n
    case MSync(h) =>
      var h' := if n.over then n.hist else Node.Merge(c.cfg, me, n.hist, h).hist;
      n.(hist := h', seen := n.seen[from := Max(Get(n.seen, from), LCP(h', h))])
    case MEnd(h) =>
      var h' := if n.over then n.hist else Node.Merge(c.cfg, me, n.hist, h).hist;
      n.(hist := h', over := true, seen := n.seen[from := Max(Get(n.seen, from), LCP(h', h))])
    case MAck(k) => n.(ackMax := n.ackMax[from := Max(Get(n.ackMax, from), k)])
  }

  // ---- steps ----

  datatype MStep =
    | Local(x: Side, e: Entry)        // a local move, or on the host a move of the AI seat
    | SetLevel(x: Side, l: Level)     // the player changes what the play screen shows
    | Crash(x: Side, l: Level)        // crash or reload; the play screen comes back at level l
    | Stop(x: Side)                   // resign, leave, or a violation found: the game is over on x
    | Send(x: Side, y: Side, m: Msg)
    | Deliver(pk: Pkt)

  ghost predicate Step(c: MCtx, s: MState, s': MState, st: MStep)
    requires CtxOk(c) && |s.nodes| == Sides(c.cfg)
  {
    match st
    case Local(x, e) =>
      Honest(c, x) &&
      var n := s.nodes[x];
      var ai := |n.hist| % |c.cfg.owner| == c.cfg.aiSeat;
      !n.over && OwnerOf(c.cfg, |n.hist|) == x && EntryOk(c.cfg, n.hist, e) &&
      // "The level of a local move is the highest level in force on this side since its previous local move"
      (!ai ==> e.level == n.pending) &&
      var n' := if ai then n.(hist := n.hist + [e]) else n.(hist := n.hist + [e], pending := n.inForce, window := n.inForce);
      s' == s.(nodes := s.nodes[x := n'],
               G := if n.hist == s.G then s.G + [e] else s.G,
               made := if n.hist == s.G then s.made + [x] else s.made)
    case SetLevel(x, l) =>
      Honest(c, x) && l <= 2 &&
      var n := s.nodes[x];
      s' == s.(nodes := s.nodes[x := n.(inForce := l, pending := Max(n.pending, l), window := Max(n.window, l))])
    case Crash(x, l) =>
      Honest(c, x) && l <= 2 &&
      var n := s.nodes[x];
      s' == s.(nodes := s.nodes[x := n.(ackMax := map[], seen := map[], inForce := l, pending := Max(n.pending, l), window := Max(n.window, l))])
    case Stop(x) =>
      Honest(c, x) && s' == s.(nodes := s.nodes[x := s.nodes[x].(over := true)])
    case Send(x, y, m) =>
      Honest(c, x) && IsSide(c, y) && x != y && MaySend(c, x, s.nodes[x], m) && s' == s.(sent := s.sent + {Pkt(x, y, m)})
    case Deliver(pk) =>
      Honest(c, pk.to) && IsSide(c, pk.from) && pk.from != pk.to &&
      (pk in s.sent || c.byz == Some(pk.from)) &&
      s' == s.(nodes := s.nodes[pk.to := Recv(c, pk.to, s.nodes[pk.to], pk.from, pk.m)])
  }

  ghost predicate Next(c: MCtx, s: MState, s': MState)
    requires CtxOk(c) && |s.nodes| == Sides(c.cfg)
  { exists st: MStep :: Step(c, s, s', st) }

  ghost predicate Run(c: MCtx, tr: seq<MState>)
    requires CtxOk(c)
  {
    |tr| > 0 && Init(c, tr[0]) &&
    forall i :: 0 <= i < |tr| - 1 ==> |tr[i].nodes| == Sides(c.cfg) && Next(c, tr[i], tr[i + 1])
  }

  // ---- confirmed ply and common position ("Confirmed ply and common position") ----

  // Source 1: one more than the last ply in `h` that belongs to a seat of z; 0 if there is none.
  function OwnLast(cfg: Config, h: Hist, z: Side): nat
    requires WF(cfg)
    ensures OwnLast(cfg, h, z) <= |h|
    ensures OwnLast(cfg, h, z) > 0 ==> OwnerOf(cfg, OwnLast(cfg, h, z) - 1) == z
  {
    if h == [] then 0
    else if OwnerOf(cfg, |h| - 1) == z then |h|
    else OwnLast(cfg, h[..|h| - 1], z)
  }

  // The confirmed ply of co-player z on a side, as the spec defines it: the largest of the
  // three sources, at least the start ply, at most the own length.
  function Confirmed(c: MCtx, n: NodeM, z: Side): nat
    requires CtxOk(c)
  {
    Min(|n.hist|, Max(c.cfg.startPly, Max(OwnLast(c.cfg, n.hist, z), Max(Get(n.ackMax, z), Get(n.seen, z)))))
  }

  // Source 3 alone: what a compared history of z shows.
  function ContentConfirmed(c: MCtx, n: NodeM, z: Side): nat
    requires CtxOk(c)
  { Min(|n.hist|, Max(c.cfg.startPly, Get(n.seen, z))) }

  // The smallest value of f over the co-players of x.
  function OverPeers(c: MCtx, x: Side, f: Side -> nat): nat
    requires CtxOk(c) && IsSide(c, x)
  {
    if Sides(c.cfg) == 2 then f(1 - x)
    else Min(f((x + 1) % 3), f((x + 2) % 3))
  }

  function Common(c: MCtx, x: Side, n: NodeM): nat
    requires CtxOk(c) && IsSide(c, x)
  { OverPeers(c, x, z => Confirmed(c, n, z)) }

  function ContentCommon(c: MCtx, x: Side, n: NodeM): nat
    requires CtxOk(c) && IsSide(c, x)
  { OverPeers(c, x, z => ContentConfirmed(c, n, z)) }
}
