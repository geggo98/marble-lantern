// Considerate and cooperative play: take a slightly worse move if it denies the human fewer steps.
//
// WHAT IT DOES. The classic engine blocks hop chains whenever that wins points. This concession lets the engine choose,
// among the moves that are about as good as the best one, the one that takes the fewest steps away from the human.
// Two styles differ only in how much search score the engine may give up: "considerate" almost none, "cooperative" a lot.
//
// FORMULA (applied in chooser.ts). With best = the highest search score and loss_i = best - score_i:
//   allowed:   loss_i <= delta
//   maximise:  score_i - LAMBDA * D_i      (D_i = denied steps, hop-metrics.ts)
// delta: classic 0, considerate DELTA_CONSIDERATE = 20, cooperative DELTA_COOPERATIVE = 75 points.
// penalty(style) = LAMBDA for considerate and cooperative, 0 for classic.
//
// EXAMPLE. Scores 100 / 95 / 60 with D = 0 / 3 / 0. Considerate (delta 20): moves 0 and 1 are allowed; utilities are
// 100 - 0 = 100 and 95 - 90 = 5; move 0 wins. If the scores were 100 / 95 / 60 with D = 3 / 0 / 0, utilities are 100 - 90 = 10
// and 95: move 1 wins (5 points worse, 3 steps freed). Cooperative (delta 75): a move 70 points worse that denies nothing
// beats the best move that denies 3 steps, because LAMBDA * 3 = 90 > 70; a move 80 points worse is not allowed.
//
// ORIGIN, RATIONALE, LIMITS. PROVISIONAL: DELTA_CONSIDERATE, DELTA_COOPERATIVE and LAMBDA are the first values of the plan.
// The measurement of 2026-12-19 (scripts/web/measure-concessions.md, 2p-adj-r4) kept them: considerate denied 0.26 / 0.28 /
// 0.34 steps per move at 1000 / 5000 / 20000 nodes against 0.37 / 0.30 / 0.35 for a random pick within 20 points and
// 0.40 / 0.36 / 0.40 for classic; cooperative denied 0.10 to 0.14. LAMBDA was not varied, so its effect is known only
// together with delta. DELTA_CONSIDERATE = 20 is the noise limit of a node-limited
// search: scores of one position differ by about 20 points between budgets (engines/analysis.ts, scoreLoss), so a loss
// below 20 is no evidence that a move is worse. DELTA_COOPERATIVE = 75 lies in the plan's range 60 to 90 (about 2.5 steps).
// LAMBDA = 30 is the price of one step of progress (about 30 points per step, analysis.ts): it cancels the one-ply
// value that the engine's own search assigns to taking a step away. Limits: the penalty counts one human move deep; it does
// not know whether a "retreat" (moving a piece backwards) pays for the block (see chooser.ts, section Limits).

import type { PlayStyle } from './profile';

/** Tolerance of the considerate style, in points: the noise limit of the search. PROVISIONAL. */
export const DELTA_CONSIDERATE = 20;

/** Tolerance of the cooperative style, in points. PROVISIONAL. */
export const DELTA_COOPERATIVE = 75;

/** Penalty in points per denied step. PROVISIONAL. */
export const LAMBDA = 30;

/** The tolerance delta of a style in points: how much worse than the best move a move may be and still be considered. */
export function styleDelta(style: PlayStyle): number {
  switch (style) {
    case 'classic':
      return 0;
    case 'considerate':
      return DELTA_CONSIDERATE;
    case 'cooperative':
      return DELTA_COOPERATIVE;
  }
}

/** The penalty in points per denied step of a style (0 for classic: it plays as the search says). */
export function deniedStepPenalty(style: PlayStyle): number {
  return style === 'classic' ? 0 : LAMBDA;
}
