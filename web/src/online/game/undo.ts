/**
 * The take-back point of an online game: where Undo takes the game back to.
 *
 * Origin: docs/plans/2026-12-14-online-help-and-three-players.spec.md, Part G, "What the side that takes back does" (R15 of 2026-12-18).
 * Rationale: the runner, the game of three people and the play screen must agree on k, and only one function decides it.
 * Limits: seat i mod players moves at ply i, as in `runner.ts` (a game has no skipped seat); the function sees counts, not moves.
 */
import type { Seat } from './types.ts';

/**
 * The ply k of the local seat's last own move at or after `startPly`, or `null` when there is none. The take-back goes back to k moves: that move and every one after it are taken back,
 * and the local seat is on turn in the position after the take-back.
 */
export function undoPoint(c: { players: 2 | 3; localSeat: Seat; startPly: number; length: number }): number | null {
  for (let ply = c.length - 1; ply >= c.startPly; ply--) if (ply % c.players === c.localSeat) return ply;
  return null;
}
