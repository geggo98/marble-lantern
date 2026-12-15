// Rules.dfy: the vocabulary of the model.
//
// Moves, help levels, histories, the three kinds of online game, and who owns which seat.
// The rules of the board game are NOT modelled: `Config.legal` is an arbitrary function value
// on move lists. Every theorem quantifies over all such functions, so `legal` is an
// uninterpreted predicate that all honest sides of one model state share (LEDGER.md, row A1).
//
// Source: docs/plans/2026-12-14-online-help-and-three-players.spec.md, sections "Terms",
// "Seat binding and validation", "Game messages", "The level of a move".

module Rules {
  type Move = nat
  // 0 none, 1 targets, 2 ai; 3 "not recorded" marks the moves of a start position.
  type Level = nat
  datatype Entry = Entry(move: Move, level: Level)
  type Hist = seq<Entry>
  type Side = nat

  datatype Option<T> = None | Some(v: T)

  // TwoPlayers: two sides, two seats. AiSeat: two sides (0 host, 1 guest), three seats, the
  // host owns its own seat and the AI seat. Mesh: three sides, three seats, three links.
  datatype Kind = TwoPlayers | AiSeat | Mesh

  datatype Config = Config(
    kind: Kind,
    owner: seq<Side>,   // seat -> seat owner ("Terms": the side whose MOVE is the only source of a seat's moves)
    aiSeat: int,        // -1 for none
    startPly: nat,      // length of the start position; 0 for a new game
    legal: (seq<Move>, Move) -> bool)   // the board rules: may this move follow these moves?

  predicate WF(cfg: Config) {
    match cfg.kind
    case TwoPlayers =>
      |cfg.owner| == 2 && cfg.aiSeat == -1 &&
      ((cfg.owner[0] == 0 && cfg.owner[1] == 1) || (cfg.owner[0] == 1 && cfg.owner[1] == 0))
    case AiSeat =>
      |cfg.owner| == 3 && 0 <= cfg.aiSeat < 3 && cfg.owner[cfg.aiSeat] == 0 &&
      (forall s :: 0 <= s < 3 ==> cfg.owner[s] <= 1) &&
      // exactly one seat belongs to the guest (side 1)
      ((cfg.owner[0] == 1 && cfg.owner[1] == 0 && cfg.owner[2] == 0) ||
       (cfg.owner[0] == 0 && cfg.owner[1] == 1 && cfg.owner[2] == 0) ||
       (cfg.owner[0] == 0 && cfg.owner[1] == 0 && cfg.owner[2] == 1))
    case Mesh =>
      |cfg.owner| == 3 && cfg.aiSeat == -1 &&
      (forall s :: 0 <= s < 3 ==> cfg.owner[s] <= 2) &&
      cfg.owner[0] != cfg.owner[1] && cfg.owner[0] != cfg.owner[2] && cfg.owner[1] != cfg.owner[2]
  }

  function Players(cfg: Config): nat { |cfg.owner| }

  // Number of sides (devices) of the game.
  function Sides(cfg: Config): nat { if cfg.kind == Mesh then 3 else 2 }

  // Seat 0 moves first, then 1, then 2; the seat of a ply is the ply modulo the player count.
  function SeatOf(cfg: Config, ply: nat): nat
    requires WF(cfg)
  { ply % |cfg.owner| }

  function OwnerOf(cfg: Config, ply: nat): Side
    requires WF(cfg)
  { cfg.owner[ply % |cfg.owner|] }

  // The form of a level at a ply ("Game messages", list of malformed bodies).
  predicate LevelOk(cfg: Config, ply: nat, l: Level)
    requires WF(cfg)
  {
    if ply < cfg.startPly then l == 3
    else l <= 2 && (ply % |cfg.owner| == cfg.aiSeat ==> l == 2)
  }

  // The moves of a history without their levels. The board rules do not see help levels.
  function Moves(h: Hist): seq<Move> {
    seq(|h|, i requires 0 <= i < |h| => h[i].move)
  }

  // What `GameController.play` and the codec check for one move on top of `prefix`.
  predicate EntryOk(cfg: Config, prefix: Hist, e: Entry)
    requires WF(cfg)
  { cfg.legal(Moves(prefix), e.move) && LevelOk(cfg, |prefix|, e.level) }

  predicate Valid(cfg: Config, h: Hist)
    requires WF(cfg)
  { forall p :: 0 <= p < |h| ==> EntryOk(cfg, h[..p], h[p]) }

  predicate IsPrefix<T(==)>(a: seq<T>, b: seq<T>) { |a| <= |b| && a == b[..|a|] }

  lemma PrefixTrans<T>(a: seq<T>, b: seq<T>, c: seq<T>)
    requires IsPrefix(a, b) && IsPrefix(b, c)
    ensures IsPrefix(a, c)
  {}

  lemma PrefixOfSame<T>(a: seq<T>, b: seq<T>, g: seq<T>)
    requires IsPrefix(a, g) && IsPrefix(b, g)
    ensures IsPrefix(a, b) || IsPrefix(b, a)
    ensures |a| <= |b| ==> IsPrefix(a, b)
  {}

  lemma ValidPrefix(cfg: Config, h: Hist, k: nat)
    requires WF(cfg) && Valid(cfg, h) && k <= |h|
    ensures Valid(cfg, h[..k])
  {
    forall p | 0 <= p < k ensures EntryOk(cfg, h[..k][..p], h[..k][p]) {
      assert h[..k][..p] == h[..p];
    }
  }

  lemma ValidAppend(cfg: Config, h: Hist, e: Entry)
    requires WF(cfg) && Valid(cfg, h) && EntryOk(cfg, h, e)
    ensures Valid(cfg, h + [e])
  {
    var h' := h + [e];
    forall p | 0 <= p < |h'| ensures EntryOk(cfg, h'[..p], h'[p]) {
      if p < |h| { assert h'[..p] == h[..p]; } else { assert h'[..p] == h; }
    }
  }

  // ---- seat structure ----

  // In a mesh, three plies in a row belong to three different sides.
  lemma MeshRow(cfg: Config, q: nat)
    requires WF(cfg) && cfg.kind == Mesh
    ensures OwnerOf(cfg, q) != OwnerOf(cfg, q + 1)
    ensures OwnerOf(cfg, q) != OwnerOf(cfg, q + 2)
    ensures OwnerOf(cfg, q + 1) != OwnerOf(cfg, q + 2)
    ensures OwnerOf(cfg, q) <= 2
  {}

  // Without a mesh there are only the sides 0 and 1.
  lemma TwoSides(cfg: Config, q: nat)
    requires WF(cfg) && cfg.kind != Mesh
    ensures OwnerOf(cfg, q) == 0 || OwnerOf(cfg, q) == 1
  {}

  lemma TwoPlayersRow(cfg: Config, q: nat)
    requires WF(cfg) && cfg.kind == TwoPlayers
    ensures OwnerOf(cfg, q) != OwnerOf(cfg, q + 1)
  {}

  // With an AI seat, the guest (side 1) owns exactly one of three plies in a row,
  // and the host (side 0) at least one of two.
  lemma AiSeatRow(cfg: Config, q: nat)
    requires WF(cfg) && cfg.kind == AiSeat
    ensures OwnerOf(cfg, q) == 1 || OwnerOf(cfg, q + 1) == 1 || OwnerOf(cfg, q + 2) == 1
    ensures OwnerOf(cfg, q) == 0 || OwnerOf(cfg, q + 1) == 0
  {}
}
