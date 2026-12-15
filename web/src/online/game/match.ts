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
 * Limits: this build plays two players, so the rows of the held move and of the sync window tolerance (games of three people) are not here.
 * `relateHistories` compares moves and levels, not rules; whether an extension is legal is for `GameController.play(move, 'remote')`.
 */
import type { GameMessage, OverDetail, RejectCode, Seat, StoredLevel } from './types.ts';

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

/** Whether the phase table lets the peer send this message now. Whether a copy is one is for the verdict of its message. */
export function allowedInPhase(phase: SessionPhase, type: GameMessage['type']): boolean {
  return ALLOWED[phase].includes(type);
}

export type MoveVerdict = { kind: 'apply' } | { kind: 'copy'; ack: number } | { kind: 'reject'; code: RejectCode; detail: OverDetail };

const reject = (code: RejectCode): MoveVerdict => ({ kind: 'reject', code, detail: code as OverDetail });

/** The first matching row of the MOVE table that does not need the controller (a game with one link: rows 1 to 3, 5 and 6; `OnMove` of Node.dfy). */
export function moveVerdict(c: {
  ply: number;
  move: number;
  level: StoredLevel;
  local: History;
  peerSeat: Seat;
  players: 2 | 3;
  remoteOnTurn: boolean;
  ackQueueLength: number;
}): MoveVerdict {
  const length = c.local.moves.length;
  // rows 1 and 2: a ply that this side has, owned by the peer: the same move and level are a copy, anything else a conflict
  if (c.ply < length && c.ply % c.players === c.peerSeat) {
    return c.local.moves[c.ply] === c.move && c.local.levels[c.ply] === c.level ? { kind: 'copy', ack: c.ply + 1 } : reject('conflict');
  }
  if (c.ackQueueLength > 0) return reject('protocol'); // row 3, a game with one link only
  if (c.ply !== length) return reject('wrong-ply');
  if (!c.remoteOnTurn) return reject('not-your-turn');
  return { kind: 'apply' };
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

/** RESIGN and LEAVE are accepted when their ply is L, or L - 1 while a local move is in flight (two players). */
export function acceptedPly(ply: number, length: number): boolean {
  return ply === length || (length > 0 && ply === length - 1);
}

/**
 * The confirmed ply of a co-player, on this side: the largest of source 1 (every ply up to and including the co-player's last own move in
 * this side's history), source 2 (the n of an ACK of the co-player that this side accepted) and source 3 (the longest common prefix of a SYNC
 * or END history of the co-player with this side's history), at least the start ply and at most this side's history length.
 */
export function confirmedPly(c: { start: number; length: number; peerSeat: Seat; players: 2 | 3; maxAck: number; compared: number }): number {
  let own = 0;
  for (let ply = c.length - 1; ply >= 0; ply--) {
    if (ply % c.players === c.peerSeat) {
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
