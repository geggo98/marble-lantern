// Vectors.dfy: test vectors from the decision tables of Node.dfy (ledger row A12).
//
// This file is a driver, not part of the proofs. It ENUMERATES small states of one link end,
// feeds each one message to `Receive` (the phase table of Node.dfy) and prints one JSON line per
// case: the state, the message and the verdict. The vectors are the oracle of
// web/src/online/game/dafny-oracle.test.ts, which feeds the same cases to match.ts.
//
// Run (see scripts/online/gen-dafny-vectors.zsh for the whole command):
//   nix shell nixpkgs#dafny -c dafny run --no-verify Vectors.dfy
// Verify (with the other files, as README.md says): `dafny verify *.dfy`. This file needs no
// proof beyond the bounds of its loops and the `expect` that guards every call of `Receive`.
//
// Rule set: `FixedRules(kind)`. The groups are TwoPlayers (this side is side 0, the peer side 1) and
// AiSeat from both ends of its link: the host (this side 0, the peer 1) and the guest (this side 1,
// the peer 0). With the program argument `mesh` the document holds the six groups of Mesh instead,
// one for each ordered pair (this side, peer) of the three sides, with the seats [0, 1, 2] (seat i
// belongs to side i): the rows that only a mesh has (the held move, the tolerance of the sync window,
// a wrong ACK that ends the session, no row 3, RESIGN from L - 2 to L + 2) show up in its verdicts.
// The held `Release` step is not a `Receive`: its vectors have the op `release` and run `Release`
// of Node.dfy. AiSeat has three configs, one for each seat as the guest's:
// guest on seat 0 with the AI on seat 1, guest on 1 with the AI on 2, guest on 2 with the AI on 0;
// the host owns the other two seats.
//
// The board rules are an uninterpreted function in the model. The driver fixes one:
// `Legal(moves, m)` is `m < 3`, so the move 3 is illegal, and the levels 0..2 are well formed,
// the level 3 is not (`LevelOk` with a start ply of 0); a move of the AI seat must have the level 2.
// Everything else (which side is "me", which seat is the peer's) comes from the config.
//
// Origin: ledger row A12 of LEDGER.md ("a stronger check compiles Node.dfy ... and uses it as
// the oracle"), decision of the session of 2026-12-15 to use JSON vectors instead of a JS target.
// Limits: the vectors are exhaustive only within the bounds below (plies 0..4, one ack queue of
// up to two plies, histories of up to three entries over two or three entry values); the model
// has no board rules and no time. The held MOVE and its release (`Release`) are enumerated: `MoveCases`
// and `ReleaseCases`.

include "Node.dfy"

module Vectors {
  import opened Rules
  import opened Node

  // ---- JSON text ----

  function Digit(d: nat): string requires d < 10 { [('0' as int + d) as char] }
  function Itos(n: nat): string decreases n { if n < 10 then Digit(n) else Itos(n / 10) + Digit(n % 10) }
  function Join(xs: seq<string>): string decreases |xs| {
    if xs == [] then "" else if |xs| == 1 then xs[0] else xs[0] + "," + Join(xs[1..])
  }
  function JArr(xs: seq<string>): string { "[" + Join(xs) + "]" }
  function JNats(xs: seq<nat>): string { JArr(seq(|xs|, i requires 0 <= i < |xs| => Itos(xs[i]))) }
  function JBool(b: bool): string { if b then "true" else "false" }
  function JStr(s: string): string { "\"" + s + "\"" }

  function JEntry(e: Entry): string { "[" + Itos(e.move) + "," + Itos(e.level) + "]" }
  function JHist(h: Hist): string { JArr(seq(|h|, i requires 0 <= i < |h| => JEntry(h[i]))) }

  function JMsg(m: Msg): string {
    match m
    case Sync(h) => "{\"t\":\"sync\",\"h\":" + JHist(h) + "}"
    case Ack(n) => "{\"t\":\"ack\",\"n\":" + Itos(n) + "}"
    case MoveMsg(p, e) => "{\"t\":\"move\",\"ply\":" + Itos(p) + ",\"m\":" + Itos(e.move) + ",\"l\":" + Itos(e.level) + "}"
    case Resign(p) => "{\"t\":\"resign\",\"ply\":" + Itos(p) + "}"
  }

  function JMsgs(ms: seq<Msg>): string { JArr(seq(|ms|, i requires 0 <= i < |ms| => JMsg(ms[i]))) }

  function PhaseName(p: Phase): string {
    match p
    case Closed => "closed"
    case Opened => "opened"
    case Merged => "merged"
    case Playing => "playing"
    case Gone => "gone"
  }

  function CodeName(c: Code): string {
    match c
    case WrongPly => "WrongPly"
    case NotYourTurn => "NotYourTurn"
    case IllegalMove => "IllegalMove"
    case Conflict => "Conflict"
    case Protocol => "Protocol"
  }

  function JCode(c: Option<Code>): string { if c.None? then "null" else JStr(CodeName(c.v)) }

  function JHeld(h: Option<Held>): string {
    if h.None? then "null"
    else "{\"ply\":" + Itos(h.v.ply) + ",\"m\":" + Itos(h.v.e.move) + ",\"l\":" + Itos(h.v.e.level) + "}"
  }

  function KindName(k: Kind): string {
    match k
    case TwoPlayers => "TwoPlayers"
    case AiSeat => "AiSeat"
    case Mesh => "Mesh"
  }

  // An object from the non-empty field texts; a field that has its default value is left out.
  function JObj(fields: seq<string>): string { "{" + Join(Keep(fields)) + "}" }
  function Keep(fields: seq<string>): seq<string> decreases |fields| {
    if fields == [] then [] else (if fields[0] == "" then [] else [fields[0]]) + Keep(fields[1..])
  }
  function Field(name: string, value: string, present: bool): string { if present then JStr(name) + ":" + value else "" }

  // The link end before the message. Left out when it has its default: `ackQ` [], `hiAck` 0, `mergedLen` 0, `peerSync` [], `held` null.
  function JEndIn(e: End): string {
    JObj([Field("phase", JStr(PhaseName(e.phase)), true), Field("ackQ", JNats(e.ackQ), e.ackQ != []),
          Field("hiAck", Itos(e.hiAck), e.hiAck != 0), Field("mergedLen", Itos(e.mergedLen), e.mergedLen != 0),
          Field("peerSync", JHist(e.peerSync), e.peerSync != []), Field("held", JHeld(e.held), e.held.Some?)])
  }

  // What this side does with the message: the verdict. Left out when it has its default: `bad` null, `over` and `closed` false,
  // `hist` the history before the message, `out` [], `ackQ` [], `hiAck` 0, `held` null.
  function JRes(r: Res, before: Hist): string {
    JObj([Field("bad", JCode(r.bad), r.bad.Some?), Field("over", "true", r.over), Field("closed", "true", r.closed),
          Field("hist", JHist(r.hist), r.hist != before), Field("out", JMsgs(r.out), r.out != []),
          Field("phase", JStr(PhaseName(r.e.phase)), true), Field("ackQ", JNats(r.e.ackQ), r.e.ackQ != []),
          Field("hiAck", Itos(r.e.hiAck), r.e.hiAck != 0), Field("held", JHeld(r.e.held), r.e.held.Some?)])
  }

  // ---- the cases ----

  // Each group names `me` and `peer`, the sides of the two ends of the link. `owner` of the config says which seat
  // each side plays, so the two configs of TwoPlayers are the two turn owners at ply 0.
  datatype Case = Case(op: string, cfg: Config, hist: Hist, e: End, m: Msg)

  function Legal(ms: seq<Move>, m: Move): bool { m < 3 }

  function Configs(k: Kind): seq<Config>
    ensures forall c :: c in Configs(k) ==> WF(c)
  {
    match k
    case TwoPlayers => [Config(TwoPlayers, [0, 1], -1, 0, Legal), Config(TwoPlayers, [1, 0], -1, 0, Legal)]
    // side 0 is the host, side 1 the guest; the AI seat belongs to the host
    case AiSeat => [Config(AiSeat, [1, 0, 0], 1, 0, Legal), Config(AiSeat, [0, 1, 0], 2, 0, Legal), Config(AiSeat, [0, 0, 1], 0, 0, Legal)]
    // three sides; side i plays seat i, so a ply belongs to the side `ply % 3`
    case Mesh => [Config(Mesh, [0, 1, 2], -1, 0, Legal)]
  }

  // The entries of a history: a move and a level. A and B differ in the move, A and C in the level.
  const EntryA: Entry := Entry(0, 0)
  const EntryB: Entry := Entry(1, 0)
  const EntryC: Entry := Entry(0, 1)
  const Alpha: seq<Entry> := [EntryA, EntryB, EntryC]

  // The history of a game that has `n` plies; its entries differ from ply to ply.
  function Canon(n: nat): Hist { seq(n, i => Entry(i % 2, (i / 2) % 2)) }

  // The same for a game of `cfg`: a move of the AI seat has the level 2, so the history is a valid one.
  function CanonFor(cfg: Config, n: nat): Hist
    requires WF(cfg)
  { seq(n, i => Entry(i % 2, if (i % |cfg.owner|) as int == cfg.aiSeat then 2 else (i / 2) % 2)) }

  // All histories of length 0..maxLen over the entries `alpha`.
  function HistsOfLen(alpha: seq<Entry>, n: nat): seq<Hist>
    decreases n
  {
    if n == 0 then [[]] else Extend(HistsOfLen(alpha, n - 1), alpha)
  }
  function Extend(hs: seq<Hist>, alpha: seq<Entry>): seq<Hist> decreases |hs| {
    if hs == [] then [] else Append(hs[0], alpha) + Extend(hs[1..], alpha)
  }
  function Append(h: Hist, alpha: seq<Entry>): seq<Hist> decreases |alpha| {
    if alpha == [] then [] else [h + [alpha[0]]] + Append(h, alpha[1..])
  }
  function HistsUpTo(alpha: seq<Entry>, maxLen: nat): seq<Hist> decreases maxLen {
    if maxLen == 0 then HistsOfLen(alpha, 0) else HistsUpTo(alpha, maxLen - 1) + HistsOfLen(alpha, maxLen)
  }

  // The ack queues: plies of the MOVEs sent on this link that wait for an ACK, oldest first.
  const Queues: seq<seq<nat>> := [[], [0], [0, 1]]
  // A mesh has no row 3, so one non-empty queue shows it.
  function QueuesFor(k: Kind): seq<seq<nat>> { if k == Mesh then [[], [0, 1]] else Queues }

  // The entries of an incoming MOVE: moves 0 and 1 are legal, 3 is not; levels 0, 1 and 2 are well formed, 3 is not.
  const MoveDomain: seq<Entry> := [Entry(0, 0), Entry(0, 1), Entry(0, 2), Entry(0, 3), Entry(1, 0), Entry(1, 1), Entry(1, 2), Entry(1, 3),
                                   Entry(3, 0), Entry(3, 1), Entry(3, 2), Entry(3, 3)]

  // MOVE in a playing session: ply 0..L+2, ack queue empty or not, held move absent or present (TwoPlayers: absent or one held MOVE; Mesh: absent or
  // one of two; only `FixedRules(Mesh)` has rows that read the held move: `FixedRules(TwoPlayers)` has heldRow and heldCopy off,
  // so the TwoPlayers vectors with a held move repeat the cases without one and the two-player oracle ignores `end.held`).
  method MoveCases(cfgs: seq<Config>) returns (cs: seq<Case>)
    requires forall c :: c in cfgs ==> WF(c)
  {
    cs := [];
    for ci := 0 to |cfgs| {
      var heldStates := if cfgs[ci].kind == TwoPlayers then 2 else if cfgs[ci].kind == Mesh then 3 else 1;
      var qs := QueuesFor(cfgs[ci].kind);
      for L := 0 to 5 {
        for qi := 0 to |qs| {
          for hi := 0 to heldStates {
            // none, a held MOVE (0, 0), a held MOVE (1, 0) one ply ahead of the history
            var held := if hi == 0 then None else Some(Held(L + 1, if hi == 1 then Entry(0, 0) else Entry(1, 0)));
            var e := Fresh.(phase := Playing, ackQ := qs[qi], held := held);
            for ply := 0 to L + 3 {
              for mi := 0 to |MoveDomain| {
                cs := cs + [Case("move", cfgs[ci], CanonFor(cfgs[ci], L), e, MoveMsg(ply, MoveDomain[mi]))];
              }
            }
          }
        }
      }
    }
  }

  // ACK after this side's SYNC (merged) and in a playing session.
  method AckCases(cfgs: seq<Config>) returns (cs: seq<Case>)
    requires forall c :: c in cfgs ==> WF(c)
  {
    cs := [];
    for ci := 0 to |cfgs| {
      for k := 0 to 5 {
        for n := 0 to 6 {
          var e := Fresh.(phase := Merged, merged := true, mergedLen := k);
          cs := cs + [Case("ack-merged", cfgs[ci], CanonFor(cfgs[ci], k), e, Ack(n))];
        }
      }
      for hiAck := 0 to 5 {
        var qs := QueuesFor(cfgs[ci].kind);
        for qi := 0 to |qs| {
          for n := 0 to 6 {
            var e := Fresh.(phase := Playing, merged := true, mergedLen := 0, hiAck := hiAck, ackQ := qs[qi]);
            cs := cs + [Case("ack-playing", cfgs[ci], CanonFor(cfgs[ci], 4), e, Ack(n))];
          }
        }
      }
    }
  }

  // A SYNC after the peer's first one: this side's history and the incoming one are histories of up to two
  // entries over A, B, C; the peer's first one is a history of up to two entries over A, B.
  // `mergedLen` is 9, a value that is no history length here.
  method SyncCopyCases(cfgs: seq<Config>) returns (cs: seq<Case>)
    requires forall c :: c in cfgs ==> WF(c)
  {
    var hs := HistsUpTo(Alpha, 2);
    var firsts := HistsUpTo([EntryA, EntryB], 2);
    cs := [];
    // the decision does not read the seats, so one config is enough
    for ci := 0 to (if |cfgs| == 0 then 0 else 1) {
      for fi := 0 to |firsts| {
        for li := 0 to |hs| {
          for ii := 0 to |hs| {
            var e := Fresh.(phase := Merged, merged := true, mergedLen := 9, peerSync := firsts[fi]);
            cs := cs + [Case("sync-copy", cfgs[ci], hs[li], e, Sync(hs[ii]))];
          }
        }
      }
    }
  }

  // The first SYNC of the peer (this side has sent its own): the merge. Histories of up to two entries over
  // A, B, C and of three entries over A, B; plus the local history with one illegal or one ill-levelled entry on top.
  method MergeCases(cfgs: seq<Config>) returns (cs: seq<Case>)
    requires forall c :: c in cfgs ==> WF(c)
  {
    var hs := HistsUpTo(Alpha, 2) + HistsOfLen([EntryA, EntryB], 3);
    var bad := [Entry(3, 0), Entry(0, 3), Entry(0, 2)];
    cs := [];
    for ci := 0 to |cfgs| {
      for li := 0 to |hs| {
        var e := Fresh.(phase := Opened, sync := hs[li]);
        for pi := 0 to |hs| {
          cs := cs + [Case("merge", cfgs[ci], hs[li], e, Sync(hs[pi]))];
        }
        for bi := 0 to |bad| {
          cs := cs + [Case("merge", cfgs[ci], hs[li], e, Sync(hs[li] + [bad[bi]]))];
        }
      }
    }
  }

  // RESIGN (and LEAVE, which has the same ply rule): ply 0..L+2 in the sync window's second half and in a playing session.
  method ResignCases(cfgs: seq<Config>) returns (cs: seq<Case>)
    requires forall c :: c in cfgs ==> WF(c)
  {
    cs := [];
    for ci := 0 to |cfgs| {
      for ph := 0 to 2 {
        var phase := if ph == 0 then Merged else Playing;
        for L := 0 to 5 {
          var e := Fresh.(phase := phase, merged := true, mergedLen := L);
          for ply := 0 to L + 3 {
            cs := cs + [Case("resign", cfgs[ci], CanonFor(cfgs[ci], L), e, Resign(ply))];
          }
        }
      }
    }
  }

  // The held MOVE after this side's history grew (`Release`): a held MOVE of ply 0..L+2 over the history of L plies, with each entry of the
  // MOVE domain. The message of the case is the held MOVE itself, for the reader of the vector.
  method ReleaseCases(cfgs: seq<Config>) returns (cs: seq<Case>)
    requires forall c :: c in cfgs ==> WF(c)
  {
    cs := [];
    for ci := 0 to |cfgs| {
      for L := 0 to 5 {
        for ply := 0 to L + 3 {
          for mi := 0 to |MoveDomain| {
            var e := Fresh.(phase := Playing, held := Some(Held(ply, MoveDomain[mi])));
            cs := cs + [Case("release", cfgs[ci], CanonFor(cfgs[ci], L), e, MoveMsg(ply, MoveDomain[mi]))];
          }
        }
      }
    }
  }

  // The phase table: the message that is fully valid in a playing session, in each phase.
  // `allowed` is whether the verdict is no violation.
  method PhaseCases(cfgs: seq<Config>, peer: Side) returns (cs: seq<Case>)
    requires forall c :: c in cfgs ==> WF(c)
  {
    cs := [];
    for ci := 0 to |cfgs| {
      var cfg := cfgs[ci];
      // the smallest length of 2 or more at which the peer is on turn
      var L := 2;
      while L < 6 && OwnerOf(cfg, L) != peer
        invariant 2 <= L <= 6
        decreases 6 - L
      { L := L + 1; }
      var hist := CanonFor(cfg, L);
      for ph := 0 to 3 {
        var phase := if ph == 0 then Opened else if ph == 1 then Merged else Playing;
        var e := Fresh.(phase := phase, merged := true, mergedLen := L, hiAck := L, peerSync := hist, sync := hist);
        cs := cs + [Case("phase-sync", cfg, hist, e, Sync(hist))];
        cs := cs + [Case("phase-ack", cfg, hist, e, Ack(L))];
        cs := cs + [Case("phase-move", cfg, hist, e, MoveMsg(L, Entry(0, if (L % |cfg.owner|) as int == cfg.aiSeat then 2 else 0)))];
        cs := cs + [Case("phase-resign", cfg, hist, e, Resign(L))];
      }
    }
  }

  // How the peer's history stands to this side's, by the first matching row of `Merge` (the prefix predicate of Rules.dfy).
  function Rel(hist: Hist, peer: Hist): string {
    if IsPrefix(peer, hist) then (if |peer| == |hist| then "equal" else "local-ahead")
    else if IsPrefix(hist, peer) then "peer-ahead"
    else "conflict"
  }

  function JRel(c: Case): string {
    if c.op == "merge" && c.m.Sync? then ",\"rel\":" + JStr(Rel(c.hist, c.m.h)) else ""
  }

  function Line(id: nat, c: Case, r: Res): string {
    "{\"id\":" + Itos(id) + ",\"op\":" + JStr(c.op) + ",\"owner\":" + JNats(c.cfg.owner) + ",\"ai\":" + (if c.cfg.aiSeat < 0 then "-1" else Itos(c.cfg.aiSeat as nat)) +
    ",\"hist\":" + JHist(c.hist) + ",\"end\":" + JEndIn(c.e) + ",\"msg\":" + JMsg(c.m) + JRel(c) + ",\"res\":" + JRes(r, c.hist) + "}"
  }

  // The output is one JSON document: {"schema":..., "groups":[{"rules":"FixedRules(TwoPlayers)", "me":0, "peer":1, "vectors":[...]}, ...]}.
  // The groups: TwoPlayers; AiSeat as the host (me 0, peer 1); AiSeat as the guest (me 1, peer 0). With the program argument `mesh`: the six ordered pairs of Mesh.
  datatype GroupSpec = GroupSpec(kind: Kind, me: Side, peer: Side)

  method Main(args: seq<string>) {
    var mesh := |args| > 1 && args[1] == "mesh";
    var groups := if mesh
      then [GroupSpec(Mesh, 0, 1), GroupSpec(Mesh, 0, 2), GroupSpec(Mesh, 1, 0), GroupSpec(Mesh, 1, 2), GroupSpec(Mesh, 2, 0), GroupSpec(Mesh, 2, 1)]
      else [GroupSpec(TwoPlayers, 0, 1), GroupSpec(AiSeat, 0, 1), GroupSpec(AiSeat, 1, 0)];
    var id := 0;
    print "{\"schema\":\"dafny-node-vectors-v1\",\"groups\":[\n";
    for ki := 0 to |groups| {
      var k := groups[ki].kind;
      var Me := groups[ki].me;
      var Peer := groups[ki].peer;
      var cfgs := Configs(k);
      var r := FixedRules(k);
      var m1 := MoveCases(cfgs);
      var m2 := AckCases(cfgs);
      // a SYNC after the first one does not read the seats, so only the first group has its vectors (AiSeat would repeat them)
      var m3: seq<Case> := [];
      if k == TwoPlayers { m3 := SyncCopyCases(cfgs); }  // (Mesh would repeat them for every group, so it has none)
      var m4 := MergeCases(cfgs);
      var m5 := ResignCases(cfgs);
      var m6 := PhaseCases(cfgs, Peer);
      var m7: seq<Case> := [];
      if k == Mesh { m7 := ReleaseCases(cfgs); }
      var all := m1 + m2 + m3 + m4 + m5 + m6 + m7;
      print (if ki == 0 then "" else ",\n"), "{\"rules\":\"FixedRules(", KindName(k), ")\",\"me\":", Me, ",\"peer\":", Peer, ",\"vectors\":[\n";
      for i := 0 to |all| {
        var c := all[i];
        expect WF(c.cfg) && InSession(c.e.phase), "driver built a case outside the model's preconditions";
        var res := if c.op == "release" then Release(c.cfg, Me, Peer, c.hist, c.e) else Receive(c.cfg, r, Me, Peer, c.hist, c.e, c.m);
        print (if i == 0 then "" else ",\n"), Line(id, c, res);
        id := id + 1;
      }
      print "\n]}";
    }
    print "\n]}\n";
  }
}
