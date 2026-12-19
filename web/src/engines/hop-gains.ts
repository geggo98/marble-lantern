// The hop-gain report: how far each seat could advance with its single best move. A static measurement of the position,
// no search; the Java and C++ engines compute it with the real move generator, so it holds for every variant (long hop,
// 5 rows, 3 players). Layer 1 offers it; the concessions of layer 2 read it (concessions/hop-metrics.ts).

/** Result of Engine.hopGains. */
export interface HopGainReport {
  /** The moves that were measured: the argument of hopGains, or all legal moves in the order of legalMoves. */
  moves: number[];
  /** Number of seats (2 or 3); the length of every inner array. */
  seats: number;
  /**
   * Before any of the moves: for each seat the largest distance gain (single-agent distance of the start cell minus that of the
   * landing cell; steps and whole hop chains count as one move) of any legal move of that seat in the CURRENT position, as if
   * it were that seat's turn. 0 when no move advances. Not capped.
   */
  before: number[];
  /** after[i][seat]: the same measurement in the position after moves[i] was played (the seat that moved gets its next turn's value). */
  after: number[][];
}
