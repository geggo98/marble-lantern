// Hop metrics: how many steps a candidate move takes away from the human, or gives to the human.
//
// WHAT IT DOES. A measurement, not a choice. For every candidate move of the engine it asks: could the human advance less
// (denied) or more (gifted) with the human's best single move after this move than before it? "Steps" are the distance gain
// of one move, a whole hop chain counting as one move (HopGainReport in ../engines/hop-gains.ts).
//
// FORMULA. With before_h = best gain of human seat h now and after_i_h = the same after candidate move i:
//   D_i = sum over human seats h of max(0, before_h - after_i_h)    denied steps
//   G_i = sum over human seats h of max(0, after_i_h - before_h)    gifted steps
// Each seat is clamped on its own, then summed: with three players a loss for one human seat is not offset by a gain
// for the other.
//
// EXAMPLE. Two players, human seat 1, before = [0, 5]. Move A leaves the chain intact: after = [0, 5], D = 0, G = 0.
// Move B blocks it: after = [0, 2], D = 3, G = 0. Move C lengthens it: after = [0, 7], D = 0, G = 2.
// Three players, human seats 1 and 2, before = [0, 5, 4], after = [0, 3, 6]: D = 2 (seat 1), G = 2 (seat 2).
//
// ORIGIN, RATIONALE, LIMITS. The definition is the plan "adaptive mode", section "Kernidee". A search that scores a move
// by search value alone sees a block only through the evaluation of the opponent's next reply, so it blocks by accident;
// D makes the denial visible so that ../concessions/considerate.ts can price it. The measure covers ONE move of the human
// (one ply); it does not see two-move combinations. It is a static measurement of the position: it neither knows whether
// the human will find the chain nor whether the block is the only way to avoid a loss (the search score covers that).
// Nothing here is tuned; the numbers that weigh D and G are in considerate.ts and ladders.ts and are provisional.

import type { HopGainReport } from '../engines/hop-gains';

/** Denied and gifted steps of one candidate move. */
export interface HopMetric {
  /** Denied steps D, 0 or more. */
  denied: number;
  /** Gifted steps G, 0 or more. */
  gifted: number;
}

/** The metrics of every measured move, keyed by the move code. */
export type HopMetrics = ReadonlyMap<number, HopMetric>;

/**
 * Computes D and G for each move of the report, summed over `humanSeats`. A seat outside the report (index >= report.seats
 * or negative) is an error: it would silently count as 0.
 */
export function hopMetrics(report: HopGainReport, humanSeats: readonly number[]): HopMetrics {
  for (const h of humanSeats) {
    if (!Number.isInteger(h) || h < 0 || h >= report.seats) {
      throw new RangeError(`human seat ${h} is not in 0..${report.seats - 1}`);
    }
  }
  const result = new Map<number, HopMetric>();
  report.moves.forEach((move, i) => {
    let denied = 0;
    let gifted = 0;
    for (const h of humanSeats) {
      const a = report.after[i]?.[h];
      const b = report.before[h];
      if (a === undefined || b === undefined) throw new RangeError(`hop report is incomplete for move ${i}, seat ${h}`);
      const delta = a - b;
      if (delta < 0) denied += -delta;
      else gifted += delta;
    }
    result.set(move, { denied, gifted });
  });
  return result;
}
