// SessionInv.dfy: the inductive invariant of Session.dfy, in three parts.
//
//   Base   per side: histories are prefixes of the canonical list G; a side holds all of its
//          own moves; the bookkeeping of the sync window
//   Chan   per direction: what the queue from one side to the other can hold, and in which order
//   Queue  per direction: the sender's ACK queue against the ACKs in flight and the MOVEs that
//          the receiver has not answered yet
// Each part is stated for the direction a -> b; the invariant holds it for both directions.

include "Session.dfy"

module SessionInv {
  import opened Rules
  import opened Node
  import opened Session

  ghost predicate NoOwn(cfg: Config, side: Side, lo: nat, hi: nat)
    requires WF(cfg)
  { forall q: nat :: lo <= q < hi ==> OwnerOf(cfg, q) != side }

  // ---- Base ----

  opaque ghost predicate Base(c: Ctx, s: S)
    requires CtxOk(c)
  {
    var a := s.a; var b := s.b; var e := a.e;
    && Valid(c.cfg, s.G)
    && !s.bad
    && IsPrefix(a.hist, s.G)
    // a side holds every move of its own seats (it stores a move before it sends it)
    && NoOwn(c.cfg, c.x, |a.hist|, |s.G|)
    && (a.over ==> e.phase == Gone)
    && (e.phase == Closed ==> e == Fresh && a.acks == {} && s.ab == [])
    && (e.phase != Closed ==> IsPrefix(e.sync, a.hist))
    && (forall n :: n in a.acks ==> n <= |a.hist|)
    && (e.merged ==> e.mergedLen in a.acks && |e.sync| <= e.mergedLen && |e.peerSync| <= e.mergedLen
                     && e.peerSync == b.e.sync && b.e.phase != Closed)
    && (!e.merged ==> a.acks == {})
    && (e.phase == Merged || e.phase == Playing ==> e.merged)
    && (e.phase == Opened || e.phase == Closed ==> !e.merged)
    && (e.phase == Playing ==> b.e.merged)
    && (e.held.Some? ==>
          e.phase == Playing && c.cfg.kind == Mesh && e.held.v.ply == |a.hist| + 1 && e.held.v.ply < |s.G|
          && s.G[e.held.v.ply] == e.held.v.e && Third(c.cfg, c.x, c.y, |a.hist|) && OwnerOf(c.cfg, e.held.v.ply) == c.y)
    && (e.phase != Playing && e.phase != Gone ==> e.ackQ == [])
    && (e.merged && b.e.phase != Gone ==> a.clean)
    // without a mesh, a side in a session learns moves only on this session
    && (c.cfg.kind != Mesh && e.phase == Opened ==> a.hist == e.sync)
    && (c.cfg.kind != Mesh && e.merged ==> e.mergedLen == (if |e.sync| >= |e.peerSync| then |e.sync| else |e.peerSync|))
    // the sync window: no own move from this side's SYNC until the peer's ACK
    && (e.phase == Opened || e.phase == Merged ==> NoOwn(c.cfg, c.x, |e.sync|, |s.G|))
    && (e.merged ==> NoOwn(c.cfg, c.x, |e.sync|, e.mergedLen)
                     && (a.clean ==> NoOwn(c.cfg, c.y, |b.e.sync|, e.mergedLen)))
  }

  // ---- Chan ----

  // The MOVE of ply q is on its way before position i, or the receiver holds it.
  ghost predicate Wit(s: S, q: nat, i: nat)
    requires i <= |s.ab|
  {
    (s.b.e.held.Some? && s.b.e.held.v.ply == q) ||
    exists j :: 0 <= j < i && s.ab[j].orig && s.ab[j].m.MoveMsg? && s.ab[j].m.ply == q
  }

  ghost predicate PktOk(c: Ctx, s: S, p: Pkt)
    requires CtxOk(c)
  {
    match p.m
    case Sync(h) => h == s.a.e.sync && s.a.e.phase != Closed
    case Ack(n) => n in s.a.acks
    case MoveMsg(q, en) => q < |s.a.hist| && s.a.hist[q] == en && OwnerOf(c.cfg, q) == c.x && s.b.e.merged
    case Resign(r) => r <= |s.a.hist|
  }

  // Every own move of the sender below the ply of packet i that the receiver lacks is ahead of
  // packet i in the queue, or held by the receiver.
  ghost predicate Horizon(c: Ctx, s: S, i: nat)
    requires CtxOk(c) && i < |s.ab|
  {
    var p := s.ab[i];
    match p.m
    case MoveMsg(q, _) =>
      if p.orig then (forall t: nat :: |s.b.hist| <= t < q && OwnerOf(c.cfg, t) == c.x ==> Wit(s, t, i))
      else (q < |s.b.hist| || Wit(s, q, i))
    case Resign(r) => forall t: nat :: |s.b.hist| <= t < r && OwnerOf(c.cfg, t) == c.x ==> Wit(s, t, i)
    case _ => true
  }

  function AckVals(ch: seq<Pkt>): seq<nat> {
    if ch == [] then [] else (if ch[0].m.Ack? then [ch[0].m.n] else []) + AckVals(ch[1..])
  }

  function OrigPlies(ch: seq<Pkt>): seq<nat> {
    if ch == [] then [] else (if ch[0].m.MoveMsg? && ch[0].orig then [ch[0].m.ply] else []) + OrigPlies(ch[1..])
  }

  ghost predicate ChanPk(c: Ctx, s: S)
    requires CtxOk(c)
  { forall i :: 0 <= i < |s.ab| ==> PktOk(c, s, s.ab[i]) }

  // The receiver has read nothing yet: the SYNC comes first.
  ghost predicate ChanFirst(c: Ctx, s: S) {
    (s.b.e.phase == Closed || s.b.e.phase == Opened) && s.a.e.phase != Closed ==> |s.ab| > 0 && s.ab[0].m == Sync(s.a.e.sync)
  }

  // The receiver has not read the sender's first ACK yet: it is the ACK of the SYNC, and
  // every MOVE comes after it.
  ghost predicate ChanAck(c: Ctx, s: S) {
    s.b.e.phase == Closed || s.b.e.phase == Opened || s.b.e.phase == Merged ==>
      && (s.a.e.merged ==> AckVals(s.ab) != [] && AckVals(s.ab)[0] == s.a.e.mergedLen)
      && (!s.a.e.merged ==> AckVals(s.ab) == [])
      && (forall i :: 0 <= i < |s.ab| && s.ab[i].m.MoveMsg? ==> exists j :: 0 <= j < i && s.ab[j].m.Ack?)
  }

  // First MOVEs come in ply order, after every copy of a lower ply, and above a held MOVE.
  ghost predicate ChanOrd(c: Ctx, s: S) {
    && (forall i, j :: 0 <= i < j < |s.ab| && s.ab[j].orig && s.ab[j].m.MoveMsg? && s.ab[i].m.MoveMsg? ==> s.ab[i].m.ply < s.ab[j].m.ply)
    && (s.b.e.held.Some? ==> forall j :: 0 <= j < |s.ab| && s.ab[j].orig && s.ab[j].m.MoveMsg? ==> s.b.e.held.v.ply < s.ab[j].m.ply)
  }

  ghost predicate ChanHor(c: Ctx, s: S)
    requires CtxOk(c)
  { s.b.e.phase != Gone && s.b.e.merged ==> forall i :: 0 <= i < |s.ab| ==> Horizon(c, s, i) }

  // A RESIGN that the receiver will read after its merge: the sender made no own move
  // between its SYNC and the RESIGN, and none after it.
  ghost predicate ChanRes(c: Ctx, s: S)
    requires CtxOk(c)
  {
    && (!s.b.e.merged ==> forall i :: 0 <= i < |s.ab| && s.ab[i].m.Resign? ==> NoOwn(c.cfg, c.x, |s.a.e.sync|, s.ab[i].m.ply))
    // the sender of a RESIGN makes no move after it
    && (forall i :: 0 <= i < |s.ab| && s.ab[i].m.Resign? ==> s.a.over && NoOwn(c.cfg, c.x, s.ab[i].m.ply, |s.G|))
  }

  // While the sender plays, each of its moves that the receiver lacks is on its way.
  ghost predicate ChanWit(c: Ctx, s: S)
    requires CtxOk(c)
  {
    s.a.e.phase == Playing && s.b.e.phase != Gone ==>
      forall q: nat :: |s.b.hist| <= q < |s.G| && OwnerOf(c.cfg, q) == c.x ==> Wit(s, q, |s.ab|)
  }

  opaque ghost predicate Chan(c: Ctx, s: S)
    requires CtxOk(c)
  {
    ChanPk(c, s) && ChanFirst(c, s) && ChanAck(c, s) && ChanOrd(c, s) && ChanHor(c, s) && ChanRes(c, s) && ChanWit(c, s)
  }

  // ---- Queue ----

  function Pend(held: Option<Held>, ch: seq<Pkt>): seq<nat> {
    (if held.Some? then [held.v.ply] else []) + OrigPlies(ch)
  }

  // The sender's ACK state after it has handled a list of ACKs: its ACK queue, the highest
  // accepted n, and whether its link end is `Playing` by then.
  datatype DR = DR(q: seq<nat>, hi: nat, playing: bool)

  function Drain(q: seq<nat>, hi: nat, acks: seq<nat>): Option<DR>
    decreases |acks|
  {
    if acks == [] then Some(DR(q, hi, true))
    else
      var n := acks[0];
      if q != [] && n == q[0] + 1 then Drain(q[1..], if n > hi then n else hi, acks[1..])
      else if n <= hi then Drain(q, hi, acks[1..])
      else None
  }

  function Virt(e: End, acks: seq<nat>): Option<DR> {
    if e.phase == Playing then Drain(e.ackQ, e.hiAck, acks)
    else if acks == [] then Some(DR([], 0, false))
    else Drain([], acks[0], acks[1..])
  }

  // v: the sender's ACK state after it has handled everything that is in flight to it.
  ghost predicate QueueOk(c: Ctx, s: S, v: DR)
    requires CtxOk(c)
  {
    var a := s.a; var b := s.b;
    // the ACK queue then holds exactly the MOVEs that the receiver has not answered
    && (b.e.phase != Gone ==> v.q == Pend(b.e.held, s.ab))
    // every ACK that the receiver has sent is at most the highest accepted n: sending it again is a copy
    && (forall n :: n in b.acks ==> v.playing && n <= v.hi)
    && (v.q != [] ==> forall n :: n in b.acks ==> n <= v.q[0])
    // every own move below the oldest waiting MOVE is acknowledged: its copy gets a copy of an ACK
    && (v.playing ==> forall p: nat :: p < |a.hist| && OwnerOf(c.cfg, p) == c.x && (v.q == [] || p < v.q[0]) ==> p + 1 <= v.hi)
    && (v.q != [] ==> forall p: nat :: v.q[0] <= p < |a.hist| && OwnerOf(c.cfg, p) == c.x ==> p in v.q)
    && (forall t :: t in v.q ==> t < |a.hist|)
    && Increasing(v.q)
  }

  opaque ghost predicate Queue(c: Ctx, s: S)
    requires CtxOk(c)
  {
    s.a.e.phase != Gone ==>
      var v := Virt(s.a.e, AckVals(s.ba));
      v.Some? && QueueOk(c, s, v.v)
  }

  // ---- the invariant ----

  ghost predicate Inv(c: Ctx, s: S)
    requires CtxOk(c)
  {
    && Base(c, s) && Base(FlipC(c), Flip(s))
    && Chan(c, s) && Chan(FlipC(c), Flip(s))
    && Queue(c, s) && Queue(FlipC(c), Flip(s))
  }

  lemma InitInv(c: Ctx, s: S)
    requires CtxOk(c) && Init(c, s)
    ensures Inv(c, s)
  {
    reveal Base(); reveal Chan(); reveal Queue();
  }
}
