// The contract between the three layers of the adaptive mode (docs/web-ui.md, section "Adaptive strength and play style").
//
//   layer 1  the algorithm        Java/C++ search and evaluation, unchanged; `Engine.choose` plays classically
//   layer 2  concessions          this directory: how the engine plays WORSE or NICER than it could, as pure functions
//   layer 3  adaptive learning    web/src/adaptive: which concessions a player needs, learned from results
//
// Layer 3 knows layer 2 only through this ConcessionProfile; layer 2 knows nothing about ratings, games or results.
// Reading order for a newcomer: the algorithm first, then each concession on its own, then the learning.

/** How the engine treats the opponent's hop chains. */
export type PlayStyle =
  /** The real `Engine.choose`: no concession; a node-limited alpha-beta that blocks hop chains when that wins points. */
  | 'classic'
  /** Among moves that are about as good, take the one that denies the opponent the fewest steps (tolerance DELTA_CONSIDERATE). */
  | 'considerate'
  /** Like considerate, but pays up to DELTA_COOPERATIVE points of search score for the flow of the game. */
  | 'cooperative';

/** A complete description of how weak or how nice the engine plays one game. All fields are plain data. */
export interface ConcessionProfile {
  style: PlayStyle;
  /** Node budget of the search that scores the moves (and of `choose` for the classic style). */
  nodes: number;
  /**
   * Mean search-score loss the engine may throw away per move on purpose (points, ~30 per step; 0 = none). Per move the
   * allowed loss is drawn from an exponential distribution with this mean (error-budget.ts).
   */
  errorBudget: number;
  /** Bonus in points per step by which a move LENGTHENS the opponent's best hop (ladders.ts); 0 = off. */
  ladderBonus: number;
}

/** The profile that changes nothing: the classic engine at a node budget. */
export const classicProfile = (nodes: number): ConcessionProfile => ({ style: 'classic', nodes, errorBudget: 0, ladderBonus: 0 });
