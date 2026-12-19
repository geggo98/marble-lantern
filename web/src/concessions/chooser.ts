// The chooser: composes the concessions into one move choice. Pure: same input, same move.
//
// WHAT IT DOES. Takes the scores of all candidate moves (Engine.analyse), optionally the hop report, and picks a move that
// is about as good as the best one but kinder to the human or deliberately a little worse.
//
// FORMULA.
//   best    = max score
//   b       = drawBudget(rng, errorBudget) when errorBudget > 0, else 0 (one draw per call)
//   loss_i  = effectiveLoss(best, score_i)
//   style rule (b <= styleDelta(style)):
//     allowed = { i : loss_i <= styleDelta(style) }
//     pick    = argmax over allowed of  -loss_i - LAMBDA(style) * D_i + mu * G_i
//   budget rule (b > styleDelta(style)): the engine SPENDS the budget on purpose.
//     allowed = { i : loss_i <= b }
//     pick    = the allowed move with the largest loss_i; among equal losses argmax of  - LAMBDA(style) * D_i + mu * G_i
//   ties    -> the lowest move index.
// For ordinary scores -effectiveLoss equals score_i - best, a constant apart from score_i. D and G: hop-metrics.ts.
//
// EXAMPLE. Scores 100 / 95 / 60, D = 0 / 3 / 0, style considerate: allowed = {0, 1} (losses 0, 5; 40 > 20), utilities
// 0 and -5 - 90 = -95: move 0. Style classic, errorBudget 0, any D: the loss limit is 0, move 0.
// Budget rule: scores 100 / 60 / 20, drawn b = 69.3: losses 0 / 40 / 80, allowed {0, 1}, the largest loss is 40: move 1.
// (Under the style rule alone the budget would change nothing for 'classic': utility -loss always prefers the best move.
// The owner brief leaves this open; this file decides that a drawn budget is spent, see the open question in the report.)
//
// GUARDS.
//   1. Win guard: if the best score is in the mate band and positive (a forced win), the move with the best score is
//      played, no concession (never throw a win away). A forced loss (negative mate) gets no guard: all moves lose
//      and the normal rule applies.
//   2. No retreat unless the best move retreats: LIMIT, not implemented. It needs the distance sum of the mover before
//      and after each move; the inputs (scores, hop report) do not carry it, and this layer must not invent inputs. A later phase can
//      add an optional field `retreats` to ChooserInput and exclude retreating moves from `allowed` unless the best one retreats.
//      Until then the larger of the style tolerance delta (at most 75 points, about 2.5 steps) and the drawn error budget
//      (unbounded) limits the damage of a retreat.
//
// ORIGIN, RATIONALE, LIMITS. PROVISIONAL: the numbers are in considerate.ts, ladders.ts and error-budget.ts. Without a hop
// report (the engine cannot export it) D = G = 0: the styles then only differ by delta and the error budget, with no
// preference for the human's benefit. For three players the scores are paranoid scores (analysis.ts); they are only
// compared with each other, so differences work as for two players but the calibration of the points is rougher.

import type { HopGainReport } from '../engines/hop-gains';

import { deniedStepPenalty, styleDelta } from './considerate';
import { drawBudget, effectiveLoss } from './error-budget';
import type { Rng } from './error-budget';
import { hopMetrics } from './hop-metrics';
import { ladderTerm } from './ladders';
import type { ConcessionProfile } from './profile';
import { SCORE } from '../engines/analysis';

export interface ChooserInput {
  /** The candidate moves (Engine.analyse: `moves`). Not empty. */
  moves: readonly number[];
  /** One score per move, same order, from the mover's point of view. */
  scores: readonly number[];
  /** Hop-gain report of these moves (or of more moves; matched by move code); absent: no D and no G. */
  hop?: HopGainReport | null;
  /** Seats of the human players; D and G are summed over them. */
  humanSeats: readonly number[];
  profile: ConcessionProfile;
  /** The generator for the error budget; used only when profile.errorBudget > 0. */
  rng: Rng;
}

/** Element i of a non-empty array whose length was checked. */
const at = (a: readonly number[], i: number): number => {
  const v = a[i];
  if (v === undefined) throw new RangeError(`index ${i} out of range`);
  return v;
};

/** The index in `moves` of the move to play. */
export function chooseMove(input: ChooserInput): number {
  const { moves, scores, hop, humanSeats, profile, rng } = input;
  if (moves.length === 0) throw new RangeError('chooseMove: no moves');
  if (scores.length !== moves.length) throw new RangeError('chooseMove: scores and moves differ in length');

  let bestIndex = 0;
  for (let i = 1; i < scores.length; i++) if (at(scores, i) > at(scores, bestIndex)) bestIndex = i;
  const best = at(scores, bestIndex);

  // Guard 1: a forced win is played as it is.
  if (best >= SCORE.mateBound) return bestIndex;

  const budget = drawBudget(rng, profile.errorBudget);
  const delta = Math.max(styleDelta(profile.style), budget);
  const spend = budget > styleDelta(profile.style);
  const lambda = deniedStepPenalty(profile.style);
  const metrics = hop ? hopMetrics(hop, humanSeats) : null;

  let chosen = bestIndex;
  let chosenUtility = -Infinity;
  for (let i = 0; i < scores.length; i++) {
    const loss = effectiveLoss(best, at(scores, i));
    if (loss > delta) continue;
    const m = metrics?.get(at(moves, i));
    const kindness = -lambda * (m?.denied ?? 0) + ladderTerm(profile.ladderBonus, m?.gifted ?? 0);
    const utility = spend ? loss * 1e9 + kindness : kindness - loss;
    if (utility > chosenUtility) {
      chosenUtility = utility;
      chosen = i;
    }
  }
  return chosen;
}
