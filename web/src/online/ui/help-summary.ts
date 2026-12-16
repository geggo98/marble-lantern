/**
 * How many moves of each seat were made with AI help (the line "[name]: AI help in [m] of [n] moves" of the result card and of a saved game).
 *
 * Origin: help spec docs/plans/2026-12-14-online-help-and-three-players.spec.md, "What each side shows" (the summary per person) and "The level of a move" (0 none, 1 targets, 2 ai, 3 not recorded);
 * UI spec criterion 43. Seat s makes the plies i with i mod players = s (the seat on move after `i` plies; a game of two or three without a seat that is out).
 * Rationale: the moves of a start position carry the level 3 and are nobody's help: they count in neither number.
 * Limits: full ranking, in which a seat that is out is skipped, is a three-player rule that no online game has yet.
 */
export interface SeatHelp {
  seat: number;
  /** Moves of the seat with the level ai. */
  ai: number;
  /** Moves of the seat that were recorded (level 0 to 2). */
  moves: number;
}

export function helpSummary(levels: readonly number[], players: number): SeatHelp[] {
  const out: SeatHelp[] = Array.from({ length: players }, (_, seat) => ({ seat, ai: 0, moves: 0 }));
  levels.forEach((level, ply) => {
    if (level === 3) return;
    const entry = out[ply % players]!;
    entry.moves++;
    if (level === 2) entry.ai++;
  });
  return out;
}
