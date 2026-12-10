/**
 * The pure decisions of one game: the merge of histories, the phase table of a session, the answer to a MOVE and the ply of RESIGN and LEAVE.
 *
 * Origin: docs/plans/2026-12-10-online-game.spec.md, "Session protocol", "Moves: validation and answers", "Merge of histories", "Ending a game".
 * Rationale: every rule is one function without clock, store or controller, so a test can walk every row of its table.
 * The runner applies the verdicts; it decides nothing that is not in this file.
 * Limits: `relateHistories` compares moves, not rules. Whether an extension is legal is for `GameController.play(move, 'remote')`.
 */
import type { GameMessage, OverDetail, RejectCode } from './types.ts';

export type Relation =
  | { kind: 'too-long' }
  | { kind: 'equal' }
  | { kind: 'peer-ahead'; extension: number[] }
  | { kind: 'local-ahead' }
  | { kind: 'conflict' };

/** How the peer's history `peer` stands to the local one, by the first matching row of the merge table. */
export function relateHistories(local: readonly number[], peer: readonly number[], limit: number): Relation {
  if (peer.length > limit) return { kind: 'too-long' };
  const common = Math.min(local.length, peer.length);
  for (let i = 0; i < common; i++) if (local[i] !== peer[i]) return { kind: 'conflict' };
  if (peer.length === local.length) return { kind: 'equal' };
  if (peer.length > local.length) return { kind: 'peer-ahead', extension: peer.slice(local.length) };
  return { kind: 'local-ahead' };
}

export type SessionPhase = 'before-hello' | 'after-hello' | 'after-sync' | 'playing';

const ALLOWED: Record<SessionPhase, readonly GameMessage['type'][]> = {
  'before-hello': ['hello'],
  'after-hello': ['sync', 'reject', 'leave'],
  'after-sync': ['ack', 'reject', 'leave', 'resign'],
  playing: ['move', 'resign', 'leave', 'reject'],
};

/** Whether the phase table lets the peer send this message now; `localMoveWaiting` allows an ACK in `playing`. */
export function allowedInPhase(phase: SessionPhase, type: GameMessage['type'], localMoveWaiting: boolean): boolean {
  if (phase === 'playing' && type === 'ack') return localMoveWaiting;
  return ALLOWED[phase].includes(type);
}

export type MoveVerdict = { kind: 'apply' } | { kind: 'reject'; code: RejectCode; detail: OverDetail };

/** The first matching row of the table of "Moves: validation and answers" that does not need the controller. */
export function moveVerdict(c: { ply: number; length: number; localMoveWaiting: boolean; remoteOnTurn: boolean }): MoveVerdict {
  if (c.localMoveWaiting) return { kind: 'reject', code: 'protocol', detail: 'protocol' };
  if (c.ply !== c.length) return { kind: 'reject', code: 'wrong-ply', detail: 'wrong-ply' };
  if (!c.remoteOnTurn) return { kind: 'reject', code: 'not-your-turn', detail: 'not-your-turn' };
  return { kind: 'apply' };
}

/** RESIGN and LEAVE are accepted when their ply is L, or L - 1 while a local move is in flight. */
export function acceptedPly(ply: number, length: number): boolean {
  return ply === length || (length > 0 && ply === length - 1);
}
