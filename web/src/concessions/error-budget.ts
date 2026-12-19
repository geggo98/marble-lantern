// Error budget: let the engine throw away a random amount of search score on purpose.
//
// WHAT IT DOES. For the weakest rungs even the smallest node budget plays too well. Per move the engine may lose b points
// of search score against its best move, where b is drawn at random. Many small mistakes and a rare large one, like a human.
//
// FORMULA. b = -L * ln(1 - u) with u uniform in [0, 1) from a seeded generator: an exponential distribution with mean L
// (ConcessionProfile.errorBudget, points). If b exceeds the style tolerance, the chooser plays the move with the
// largest loss that is at most b (it spends the budget); otherwise the style rule applies (chooser.ts). In the race band (race table scores, |score| in [SCORE.raceBase, SCORE.mateBound)) a loss is measured
// in race moves and converted: effectiveLoss = (best - score) / SCORE.raceUnit * RACE_MOVE_POINTS (see below).
//
// EXAMPLE. L = 60: P(b > 60) = e^-1 = 37 %, P(b > 180) = e^-3 = 5 %. In the race band with RACE_MOVE_POINTS = 60 a move that
// is one race move slower (score 200 lower) counts as a loss of 60 points, so with b = 90 it is allowed and with b = 40 not.
//
// MEASURED (2026-12-19, scripts/web/measure-concessions.md; 2p-adj-r4, seed 7000, 40 games per pairing, 50 nodes): the loss budget
// L costs about 20 Elo per point around L = 12 to 25 and 25 to 35 Elo per point from L = 30 to 50. Classic style: L = 3 -> 280,
// 12 -> 35, 20 -> -115, 35 -> -495, 50 -> -955 (Elo on the rungs.ts scale, +-80 to +-150, 95 %); considerate and cooperative styles have their
// own ratings (L = 35: -570 and -215), because the style rule decides when a drawn budget is spent. The old
// guess (50 Elo per rung step from L = 10 to 86) was wrong: against classic 50 nodes, considerate L = 35 scored 1 point in 40 games
// and L = 55 and 86 scored none. The rated ladder
// is in web/src/adaptive/rungs.ts. Caveat: the ratings come from games against classic engines; the denial rates of the same run used a
// classic 1000-node engine as the human proxy, not a person.
//
// ORIGIN, RATIONALE, LIMITS. PROVISIONAL (plan "Kernidee" and "Phase 4"); RACE_MOVE_POINTS is not measured by that run (L is); The exponential law gives a memoryless, always positive loss with one parameter, which the
// staircase of layer 3 can set. Choice for the race band (engines/analysis.ts): one race move of difference is worth
// SCORE.raceUnit = 200 points inside the band, but 200 ordinary points would be about 7 steps of progress; one race move
// (one hop or step of the last piece) is about 2 steps, so RACE_MOVE_POINTS = 60. Without the conversion a budget of
// 60 points could never cost a single race move and the race end would be played perfectly. A loss between an ordinary and a
// race score (or involving a mate score) is not converted: the bands are not comparable, so the raw difference counts and
// mate scores are protected by the guard in chooser.ts. Randomness only through the generator passed in: no Math.random,
// so a game is reproducible from its seed.

import { SCORE, scoreBand } from '../engines/analysis';

/** Points of ordinary score that one race move of difference counts as. PROVISIONAL. */
export const RACE_MOVE_POINTS = 60;

/** A generator of uniform numbers in [0, 1). */
export type Rng = () => number;

/** mulberry32: a small deterministic 32-bit generator (public domain, Tommy Ettinger). The same seed gives the same sequence. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One budget b >= 0 from an exponential distribution with the given mean (0 for a mean of 0; consumes one number of `rng` otherwise). */
export function drawBudget(rng: Rng, meanLoss: number): number {
  if (meanLoss <= 0) return 0;
  return -meanLoss * Math.log(1 - rng());
}

/**
 * The loss of playing `played` instead of `best`, in comparable points, never negative. Both in the race band with the same
 * sign: converted by RACE_MOVE_POINTS per SCORE.raceUnit. Otherwise the raw difference.
 */
export function effectiveLoss(best: number, played: number): number {
  const raw = Math.max(0, best - played);
  if (scoreBand(best) === 'race' && scoreBand(played) === 'race' && Math.sign(best) === Math.sign(played)) {
    return (raw / SCORE.raceUnit) * RACE_MOVE_POINTS;
  }
  return raw;
}
