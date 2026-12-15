/**
 * The pure decisions of one game: the merge of histories with levels, the phase table of a session, the answers to MOVE, ACK and a second
 * SYNC, the ply of RESIGN and LEAVE, and the confirmed ply of a co-player.
 *
 * Origin: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Merge with levels", "Moves and ACKs with two peers", "Retries without
 * double processing" and "Confirmed ply and common position", on top of docs/plans/2026-12-10-online-game.spec.md, "Session protocol",
 * "Moves: validation and answers", "Merge of histories" and "Ending a game". The rows follow the decision tables of the Dafny model
 * docs/verification/online-mesh/Node.dfy (`OnMove`, `OnAck`, `OnSync`, `OnResign`) with the rule set `FixedRules(TwoPlayers)`.
 * Rationale: every rule is one function without clock, store or controller, so a test can walk every row of its table. The runner applies
 * the verdicts; it decides nothing that is not in this file.
 * Limits: this build plays games with one link (two players, or an AI seat), so the rows of the held move and of the sync window tolerance (games of three people) are not here.
 * `relateHistories` compares moves and levels, not rules; whether an extension is legal is for `GameController.play(move, 'remote')`.
 */
import type { GameMessage, OverDetail, RejectCode, StoredLevel } from './types.ts';

/**
 * The side that owns each seat: `owner[seat]` is 0 for the host and 1 for the guest, and the host owns the AI seat (spec, "Terms": seat owner). In a game of three
 * people the sides are the seats' players: side 0, 1 and 2 (the model's `Mesh`).
 */
export type SeatOwners = readonly (0 | 1 | 2)[];

/** The history of a game: the moves, and the level of each move (`3` for a move of a start position). Both have one entry per ply. */
export interface History {
  moves: readonly number[];
  levels: readonly StoredLevel[];
}

export type Relation =
  | { kind: 'too-long' }
  | { kind: 'equal'; common: number }
  | { kind: 'peer-ahead'; extension: { moves: number[]; levels: StoredLevel[] }; common: number }
  | { kind: 'local-ahead'; common: number }
  | { kind: 'conflict'; common: number };

/** The length of the longest common prefix of two histories; a history element is equal when move and level are equal. */
export function commonPrefix(a: History, b: History): number {
  const n = Math.min(a.moves.length, b.moves.length);
  let i = 0;
  while (i < n && a.moves[i] === b.moves[i] && a.levels[i] === b.levels[i]) i++;
  return i;
}

/** How the peer's history stands to the local one, by the first matching row of the merge table ("Merge with levels": a history element is a move and its level). */
export function relateHistories(local: History, peer: History, limit: number): Relation {
  if (peer.moves.length > limit) return { kind: 'too-long' };
  const common = commonPrefix(local, peer);
  if (common < local.moves.length && common < peer.moves.length) return { kind: 'conflict', common };
  if (peer.moves.length === local.moves.length) return { kind: 'equal', common };
  if (peer.moves.length > local.moves.length) {
    return { kind: 'peer-ahead', extension: { moves: peer.moves.slice(local.moves.length), levels: peer.levels.slice(local.moves.length) }, common };
  }
  return { kind: 'local-ahead', common };
}

export type SessionPhase = 'before-hello' | 'after-hello' | 'after-sync' | 'playing';

// A copy is allowed in every phase from the one that allowed its original until `over` ("Retries without double processing"): HELLO from the
// start, SYNC from after HELLO, ACK from after SYNC. HELP is allowed from after HELLO. LINKED exists in games of three people only.
const ALLOWED: Record<SessionPhase, readonly GameMessage['type'][]> = {
  'before-hello': ['hello'],
  'after-hello': ['hello', 'sync', 'reject', 'leave', 'help'],
  'after-sync': ['hello', 'sync', 'ack', 'reject', 'leave', 'resign', 'help'],
  playing: ['hello', 'sync', 'move', 'ack', 'resign', 'leave', 'reject', 'help'],
};

/**
 * Whether the phase table lets the peer send this message now. Whether a copy is one is for the verdict of its message. LINKED exists in games of three people
 * only (`mesh`): there it is allowed in the phases that allow HELP; in any other game it is never allowed ("Invitation with two guests", rule 9).
 */
export function allowedInPhase(phase: SessionPhase, type: GameMessage['type'], mesh = false): boolean {
  if (type === 'linked') return mesh && ALLOWED[phase].includes('help');
  return ALLOWED[phase].includes(type);
}

export type MoveVerdict = { kind: 'apply' } | { kind: 'copy'; ack: number } | { kind: 'reject'; code: RejectCode; detail: OverDetail };

const reject = (code: RejectCode): MoveVerdict => ({ kind: 'reject', code, detail: code as OverDetail });

/** The seat of a ply: the ply modulo the player count. */
const seatOfPly = (owner: SeatOwners, ply: number): number => ply % owner.length;

/**
 * The first matching row of the MOVE table that does not need the controller (a game with one link: rows 1 to 3 and 5 to 7; `OnMove` of Node.dfy).
 * `owner` binds each seat to a side and `peer` is the side of the link: a seat that the peer does not own is not bound to this link (spec, "Seat binding
 * and validation"). `aiSeat` is the AI seat or `NO_SEAT`; its moves carry the level `ai`.
 */
export function moveVerdict(c: {
  ply: number;
  move: number;
  level: StoredLevel;
  local: History;
  owner: SeatOwners;
  peer: 0 | 1 | 2;
  aiSeat: number;
  ackQueueLength: number;
}): MoveVerdict {
  const length = c.local.moves.length;
  // rows 1 and 2: a ply that this side has, owned by the peer: the same move and level are a copy, anything else a conflict
  if (c.ply < length && c.owner[seatOfPly(c.owner, c.ply)] === c.peer) {
    return c.local.moves[c.ply] === c.move && c.local.levels[c.ply] === c.level ? { kind: 'copy', ack: c.ply + 1 } : reject('conflict');
  }
  if (c.ackQueueLength > 0) return reject('protocol'); // row 3, a game with one link only
  if (c.ply !== length) return reject('wrong-ply');
  const seat = seatOfPly(c.owner, length);
  if (c.owner[seat] !== c.peer) return reject('not-your-turn');
  if (seat === c.aiSeat && c.level !== 2) return reject('protocol'); // a move of the AI seat carries the level ai
  return { kind: 'apply' };
}

/**
 * What an added move of a SYNC or an END must satisfy before `GameController.play` sees it (`ExtVerdict` of Node.dfy): a move of a seat that this
 * side owns is a conflict (a side stores each move of its own seats before it sends it; the host owns the AI seat), and a move of the AI seat whose
 * level is not `ai` is a protocol violation. The legality of the move is for the controller.
 */
export function entryVerdict(c: { ply: number; level: StoredLevel; owner: SeatOwners; me: 0 | 1 | 2; aiSeat: number }): 'ok' | 'conflict' | 'protocol' {
  const seat = seatOfPly(c.owner, c.ply);
  if (c.owner[seat] === c.me) return 'conflict';
  if (seat === c.aiSeat && c.level !== 2) return 'protocol';
  return 'ok';
}

export type AckVerdict = { kind: 'settled' | 'confirmed' | 'copy' | 'violation' };

/**
 * The ACK of the peer. After this side's SYNC: its n must equal this side's length right after the merge. Playing: it must equal ply + 1 of
 * the oldest entry of the ACK queue (confirmed); an n at most the highest accepted n is a copy; anything else is a violation.
 */
export function ackVerdict(c: { phase: 'after-sync' | 'playing'; n: number; mergedLen: number; hiAck: number; queue: readonly number[] }): AckVerdict {
  if (c.phase === 'after-sync') return { kind: c.n === c.mergedLen ? 'settled' : 'violation' };
  if (c.queue.length > 0 && c.n === c.queue[0]! + 1) return { kind: 'confirmed' };
  if (c.n <= c.hiAck) return { kind: 'copy' };
  return { kind: 'violation' };
}

export type SyncCopyVerdict = { kind: 'ack'; n: number } | { kind: 'keep' } | { kind: 'violation'; code: 'protocol' | 'conflict' };

/** A SYNC after the peer's first one on this session (`OnSync`, the branch for a phase after Opened). */
export function syncCopyVerdict(c: { first: History; local: History; incoming: History; mergedLen: number }): SyncCopyVerdict {
  if (c.incoming.moves.length === c.first.moves.length && commonPrefix(c.incoming, c.first) === c.first.moves.length) return { kind: 'ack', n: c.mergedLen };
  const common = commonPrefix(c.incoming, c.local);
  if (common === c.incoming.moves.length) return { kind: 'keep' }; // a prefix of the local history
  if (common === c.local.moves.length) return { kind: 'violation', code: 'protocol' }; // adds a move
  return { kind: 'violation', code: 'conflict' };
}

/**
 * RESIGN and LEAVE are accepted when their ply is from L - `back` to L (`OnResign` of Node.dfy): `back` is 1 with two players (a local move is in flight),
 * and 2 with an AI seat (the host's move and the AI's move can both be in flight towards the guest; finding F6).
 */
export function acceptedPly(ply: number, length: number, back = 1): boolean {
  return ply + back >= length && ply <= length;
}

/**
 * The confirmed ply of a co-player, on this side: the largest of source 1 (every ply up to and including the co-player's last own move in
 * this side's history), source 2 (the n of an ACK of the co-player that this side accepted) and source 3 (the longest common prefix of a SYNC
 * or END history of the co-player with this side's history), at least the start ply and at most this side's history length. The co-player's own moves
 * are those of the seats it owns; the host owns the AI seat.
 */
export function confirmedPly(c: { start: number; length: number; owner: SeatOwners; peer: 0 | 1; maxAck: number; compared: number }): number {
  let own = 0;
  for (let ply = c.length - 1; ply >= 0; ply--) {
    if (c.owner[seatOfPly(c.owner, ply)] === c.peer) {
      own = ply + 1;
      break;
    }
  }
  return Math.min(c.length, Math.max(c.start, own, c.maxAck, c.compared));
}

/** The common ply: the smallest confirmed ply over all co-players. */
export function commonPly(confirmed: readonly number[]): number {
  return Math.min(...confirmed);
}

// ---- games of three people ----

export type MeshMoveVerdict = MoveVerdict | { kind: 'hold' } | { kind: 'held-copy' };

/**
 * The MOVE table of a game of three people, by the first matching row (`OnMove` of Node.dfy with `FixedRules(Mesh)`: the duplicate rows, no row 3, the held move and
 * the copy of the held move). `held` is the MOVE that this link holds, one ply early.
 */
export function meshMoveVerdict(c: {
  ply: number; move: number; level: StoredLevel; local: History; owner: SeatOwners; me: 0 | 1 | 2; peer: 0 | 1 | 2; held: { ply: number; move: number; level: StoredLevel } | null;
}): MeshMoveVerdict {
  const length = c.local.moves.length;
  // rows 1 and 2: a ply that this side has, owned by the peer: the same move and level are a copy, anything else a conflict
  if (c.ply < length && c.owner[seatOfPly(c.owner, c.ply)] === c.peer) {
    return c.local.moves[c.ply] === c.move && c.local.levels[c.ply] === c.level ? { kind: 'copy', ack: c.ply + 1 } : reject('conflict');
  }
  // no row 3: the ACK queue of this link may hold a ply while the peer has learned this side's move from the third side (finding F2)
  const h = c.held;
  if (h !== null && h.ply === c.ply && h.move === c.move && h.level === c.level) return { kind: 'held-copy' }; // a copy of the held MOVE changes nothing (finding F5)
  // one ply early: the third seat's ply is missing, and the ply of this MOVE is the peer's
  if (c.ply === length + 1 && isThird(c.owner, c.me, c.peer, length) && c.owner[seatOfPly(c.owner, c.ply)] === c.peer && h === null) return { kind: 'hold' };
  if (c.ply !== length) return reject('wrong-ply');
  if (c.owner[seatOfPly(c.owner, length)] !== c.peer) return reject('not-your-turn');
  return { kind: 'apply' };
}

/** Whether the seat of `ply` belongs to the third side: neither this side nor the peer of the link. */
const isThird = (owner: SeatOwners, me: 0 | 1 | 2, peer: 0 | 1 | 2, ply: number): boolean => owner[seatOfPly(owner, ply)] !== me && owner[seatOfPly(owner, ply)] !== peer;

export type MeshAckVerdict = AckVerdict | { kind: 'close' };

/** The ACK of a peer in a game of three people (`OnAck` of Node.dfy with `FixedRules(Mesh)`): the sync window accepts a third-seat ply of tolerance and a wrong n closes the session. */
export function meshAckVerdict(c: { phase: 'after-sync' | 'playing'; n: number; mergedLen: number; hiAck: number; queue: readonly number[]; owner: SeatOwners; me: 0 | 1 | 2; peer: 0 | 1 | 2 }): MeshAckVerdict {
  if (c.phase === 'after-sync') {
    // this side's length right after the merge, one higher (the third side's ply is in flight on the other link) or one lower (it came in by a SYNC of the third side)
    const m = c.mergedLen;
    const ok = c.n === m || (c.n === m + 1 && isThird(c.owner, c.me, c.peer, m)) || (m > 0 && c.n === m - 1 && isThird(c.owner, c.me, c.peer, c.n));
    return { kind: ok ? 'settled' : 'close' };
  }
  return ackVerdict({ phase: 'playing', n: c.n, mergedLen: c.mergedLen, hiAck: c.hiAck, queue: c.queue });
}

export type HeldVerdict = { kind: 'keep' } | { kind: 'ack'; n: number } | { kind: 'apply' } | { kind: 'reject'; code: RejectCode; detail: OverDetail };

/**
 * The held MOVE after this side's history grew, by a MOVE or a merge on another link (`Release` of Node.dfy): a ply below the length is compared like a duplicate, the
 * ply at the length goes through the rows that follow the held row, and one ahead of the length stays held. Whether an `apply` is legal is for the controller.
 */
export function heldVerdict(c: { held: { ply: number; move: number; level: StoredLevel }; local: History; owner: SeatOwners; peer: 0 | 1 | 2 }): HeldVerdict {
  const length = c.local.moves.length;
  const h = c.held;
  if (h.ply < length) {
    return c.local.moves[h.ply] === h.move && c.local.levels[h.ply] === h.level ? { kind: 'ack', n: h.ply + 1 } : { kind: 'reject', code: 'conflict', detail: 'conflict' };
  }
  if (h.ply === length) return c.owner[seatOfPly(c.owner, h.ply)] !== c.peer ? { kind: 'reject', code: 'not-your-turn', detail: 'not-your-turn' } : { kind: 'apply' };
  return { kind: 'keep' };
}

/**
 * The confirmed ply of a co-player in a game of three people, after a desync: source 3 only, the longest prefix of this side's history that a SYNC or END history of the
 * co-player was compared to hold, at least the start ply and at most this side's length (`ContentConfirmed` of Mesh.dfy; finding F1: an ACK or the co-player's own moves
 * name a length, not content, so they cannot count when a co-player may have sent different moves to the two others).
 */
export function meshConfirmedPly(c: { start: number; length: number; compared: number }): number {
  return Math.min(c.length, Math.max(c.start, c.compared));
}
