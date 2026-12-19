// Tests of layer 2. Expected values come from the formulas in the file headers (D, G, delta, lambda, mu, budget), worked out by hand
// on tiny inputs, never from the output of the functions under test.
import { describe, expect, it } from 'vitest';

import { SCORE } from '../engines/analysis';
import type { AnalysisResult, Engine } from '../engines/engine';
import type { HopGainReport } from '../engines/hop-gains';

import { chooseMove } from './chooser';
import type { ChooserInput } from './chooser';
import { ConcessionEngine } from './concession-engine';
import { DELTA_CONSIDERATE, DELTA_COOPERATIVE, LAMBDA } from './considerate';
import { drawBudget, effectiveLoss, mulberry32, RACE_MOVE_POINTS } from './error-budget';
import { hopMetrics } from './hop-metrics';
import { classicProfile } from './profile';
import type { ConcessionProfile } from './profile';

const MOVES = [10, 20, 30];
const rng = (): number => 0.5;
/** Report for MOVES with human seat 1: before 5; after-gains chosen to give the stated D and G. */
const report = (afterSeat1: number[], before = 5): HopGainReport => ({
  moves: MOVES, seats: 2, before: [0, before], after: afterSeat1.map((a) => [0, a]),
});
const input = (o: Partial<ChooserInput> & { scores: number[]; profile: ConcessionProfile }): ChooserInput => ({
  moves: MOVES, humanSeats: [1], rng, ...o,
});
const considerate: ConcessionProfile = { style: 'considerate', nodes: 100, errorBudget: 0, ladderBonus: 0 };
const cooperative: ConcessionProfile = { ...considerate, style: 'cooperative' };

describe('constants (requirement: plan Kernidee, owner brief)', () => {
  it('has the provisional values', () => {
    expect([DELTA_CONSIDERATE, DELTA_COOPERATIVE, LAMBDA]).toEqual([20, 75, 30]);
  });
});

describe('hopMetrics (requirement: D = max(0, before - after), G = max(0, after - before), summed over human seats)', () => {
  it('two players, one human seat', () => {
    // before 5; after 5 / 2 / 7 -> D 0/3/0, G 0/0/2
    const m = hopMetrics(report([5, 2, 7]), [1]);
    expect([10, 20, 30].map((k) => m.get(k))).toEqual([
      { denied: 0, gifted: 0 }, { denied: 3, gifted: 0 }, { denied: 0, gifted: 2 },
    ]);
  });
  it('three players, two human seats: each seat clamped separately, then summed', () => {
    // seats 1,2 human; before [0,5,4]; after move 10: [0,3,6] -> D 2 (seat 1), G 2 (seat 2); seat 0 ignored
    const r: HopGainReport = { moves: [10], seats: 3, before: [0, 5, 4], after: [[9, 3, 6]] };
    expect(hopMetrics(r, [1, 2]).get(10)).toEqual({ denied: 2, gifted: 2 });
    expect(hopMetrics(r, [2]).get(10)).toEqual({ denied: 0, gifted: 2 });
  });
  it('rejects a seat outside the report instead of counting 0', () => {
    expect(() => hopMetrics(report([5, 5, 5]), [2])).toThrow(RangeError);
  });
});

describe('chooseMove', () => {
  it('classic returns the argmax, even with D info (requirement: classic + budget 0 = best score)', () => {
    expect(chooseMove(input({ scores: [60, 100, 95], profile: classicProfile(100), hop: report([5, 5, 0]) }))).toBe(1);
  });
  it('classic ties go to the lowest index', () => {
    expect(chooseMove(input({ scores: [90, 100, 100], profile: classicProfile(100) }))).toBe(1);
  });
  it('considerate: fewer denied steps among moves within 20 points (scores 100/95/60, D 0/3/0 -> move 0; D 3/0/0 -> move 1)', () => {
    expect(chooseMove(input({ scores: [100, 95, 60], profile: considerate, hop: report([5, 2, 5]) }))).toBe(0);
    // utilities: 0 - 90 = -90 vs -5 - 0 = -5
    expect(chooseMove(input({ scores: [100, 95, 60], profile: considerate, hop: report([2, 5, 5]) }))).toBe(1);
  });
  it('considerate: delta is inclusive at 20 and excludes 25', () => {
    // move 1 denies nothing, move 0 denies 3 (penalty 90): at loss 20 move 1 is allowed, at loss 25 not.
    const hop = report([2, 5, 5]);
    expect(chooseMove(input({ scores: [100, 80, 0], profile: considerate, hop }))).toBe(1);
    expect(chooseMove(input({ scores: [100, 75, 0], profile: considerate, hop }))).toBe(0);
  });
  it('cooperative: a 70-point worse move that denies nothing beats the best that denies 3 (90 > 70), an 80-point worse one is out', () => {
    const hop = report([2, 5, 5]);
    expect(chooseMove(input({ scores: [100, 30, 0], profile: cooperative, hop }))).toBe(1);
    expect(chooseMove(input({ scores: [100, 20, 0], profile: cooperative, hop }))).toBe(0);
  });
  it('cooperative: delta 75 is inclusive', () => {
    const hop = report([2, 5, 5]);
    expect(chooseMove(input({ scores: [100, 25, 0], profile: cooperative, hop }))).toBe(1); // loss exactly 75
    expect(chooseMove(input({ scores: [100, 24, 0], profile: cooperative, hop }))).toBe(0); // loss 76
  });
  it('mate guard: a forced win is played even if another move denies fewer steps', () => {
    const win = SCORE.mate - 3;
    expect(chooseMove(input({ scores: [win, win - 1, 0], profile: cooperative, hop: report([0, 5, 5]) }))).toBe(0);
    // the faster mate is the best score, and wins over the slower one
    expect(chooseMove(input({ scores: [win - 2, win, 0], profile: cooperative, hop: report([0, 5, 5]) }))).toBe(1);
  });
  it('ladder bonus picks the gifting move only when mu > 0 (scores 100/90, G 0/2, mu 10 -> 100 vs 110)', () => {
    const hop = report([5, 7, 5]);
    const scores = [100, 90, 0];
    expect(chooseMove(input({ scores, profile: { ...considerate, style: 'considerate', ladderBonus: 0 }, hop }))).toBe(0);
    expect(chooseMove(input({ scores, profile: { ...considerate, ladderBonus: 10 }, hop }))).toBe(1);
  });
  it('no hop report: no penalty, the considerate style plays the best score', () => {
    expect(chooseMove(input({ scores: [100, 95, 60], profile: considerate }))).toBe(0);
    expect(chooseMove(input({ scores: [100, 95, 60], profile: considerate, hop: null }))).toBe(0);
  });
  it('error budget: reproducible per seed, differs across seeds in the choice distribution', () => {
    const profile: ConcessionProfile = { style: 'classic', nodes: 100, errorBudget: 50, ladderBonus: 0 };
    const run = (seed: number): number[] => {
      const r = mulberry32(seed);
      return Array.from({ length: 200 }, () => chooseMove(input({ scores: [100, 60, 20], profile, rng: r })));
    };
    expect(run(7)).toEqual(run(7));
    expect(run(7)).not.toEqual(run(8));
    // sometimes below the best, sometimes the best
    const picks = new Set(run(7));
    expect(picks.has(0)).toBe(true);
    expect(picks.size).toBeGreaterThan(1);
  });
  it('error budget: with a fixed generator value the budget decides the allowed set (u = 0.5, L = 100 -> b = 69.3)', () => {
    const profile: ConcessionProfile = { style: 'classic', nodes: 100, errorBudget: 100, ladderBonus: 0 };
    // losses 0/40/80, b = 100 * ln 2 = 69.3: allowed {0, 1}; the budget is spent on the largest loss -> move 1.
    expect(chooseMove(input({ scores: [100, 60, 20], profile }))).toBe(1);
    // loss 80 would need b >= 80: with L = 100 and u = 0.5 it is out, so never move 2.
    expect(chooseMove(input({ scores: [100, 60, 20], profile, rng: () => 0.9 }))).toBe(2); // u = 0.9 -> b = 230
  });
  it('rejects empty and mismatched input', () => {
    expect(() => chooseMove(input({ moves: [], scores: [], profile: considerate }))).toThrow(RangeError);
    expect(() => chooseMove(input({ scores: [1, 2], profile: considerate }))).toThrow(RangeError);
  });
});

describe('error-budget', () => {
  it('mean of drawBudget over 20000 draws is within 3 % of L (exponential law, mean L)', () => {
    const r = mulberry32(12345);
    const L = 80;
    let sum = 0;
    for (let i = 0; i < 20000; i++) sum += drawBudget(r, L);
    expect(Math.abs(sum / 20000 - L) / L).toBeLessThan(0.03);
  });
  it('budget is 0 for mean 0 and never negative', () => {
    expect(drawBudget(rng, 0)).toBe(0);
    const r = mulberry32(1);
    for (let i = 0; i < 1000; i++) expect(drawBudget(r, 10)).toBeGreaterThanOrEqual(0);
  });
  it('closed form: u = 0.5 gives L * ln 2', () => {
    expect(drawBudget(() => 0.5, 100)).toBeCloseTo(100 * Math.LN2, 10);
  });
  it('mulberry32 is deterministic and in [0, 1)', () => {
    const a = mulberry32(42), b = mulberry32(42);
    for (let i = 0; i < 100; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
  it('race band: one race move (200 points) of loss counts as RACE_MOVE_POINTS (60); ordinary and mixed differences stay raw', () => {
    expect(RACE_MOVE_POINTS).toBe(60);
    expect(effectiveLoss(6000, 5800)).toBe(60);
    expect(effectiveLoss(6000, 5400)).toBe(180);
    expect(effectiveLoss(100, 70)).toBe(30);
    expect(effectiveLoss(6000, 100)).toBe(5900); // race vs ordinary: not converted
    expect(effectiveLoss(10, 50)).toBe(0); // never negative
  });
  it('race band: a budget of 70 allows a one-move-slower race move (60) but not two (120)', () => {
    const profile: ConcessionProfile = { style: 'classic', nodes: 1, errorBudget: 100, ladderBonus: 0 };
    // u = 0.5 -> b = 69.3. Only the allowed set is observable through a penalty: use considerate-like D via hop.
    const hop = report([2, 5, 5]);
    const p = { ...profile, style: 'cooperative' as const, errorBudget: 100 }; // delta = max(75, 69.3) = 75, lambda 30
    // scores 6000 / 5800 / 5600: losses (converted) 0 / 60 / 120; move 0 denies 3 (-90), move 1 denies 0 (-60) -> move 1; move 2 out.
    expect(chooseMove(input({ scores: [6000, 5800, 5600], profile: p, hop }))).toBe(1);
  });
});

// A fake inner engine: records which method was called.
function fakeEngine(opts: { scores: number[]; hop?: HopGainReport | 'absent' | 'unsupported' | 'error' }) {
  const calls: string[] = [];
  const analysis: AnalysisResult = { scores: opts.scores, moves: MOVES, position: Math.max(...opts.scores), nodes: 77, ms: 1 };
  const engine = {
    info: { id: 'cpp-wasm' },
    init: async () => ({}),
    newGame: async () => { calls.push('newGame'); },
    legalMoves: async () => MOVES,
    choose: async () => { calls.push('choose'); return { move: 99, score: 1, depth: 5, nodes: 1, ms: 1, raceMove: false, rows1Requests: 0 }; },
    analyse: async () => { calls.push('analyse'); return analysis; },
    outcome: async () => ({ kind: 'ongoing' }),
    dispose: () => { calls.push('dispose'); },
    ...(opts.hop === 'absent' || opts.hop === undefined ? {} : {
      hopGains: async () => {
        calls.push('hopGains');
        if (opts.hop === 'unsupported') throw Object.assign(new Error('x'), { code: 'unsupported' });
        if (opts.hop === 'error') throw new Error('boom');
        return opts.hop as HopGainReport;
      },
    }),
  };
  return { engine: engine as unknown as Engine, calls };
}

describe('ConcessionEngine', () => {
  it('classic, budget 0, bonus 0: delegates choose to the inner engine', async () => {
    const { engine, calls } = fakeEngine({ scores: [1, 2, 3] });
    const ce = new ConcessionEngine(engine, [1], classicProfile(100), 1);
    expect((await ce.choose([])).move).toBe(99);
    expect(calls).toEqual(['choose']);
  });
  it('considerate: uses analyse + hopGains and returns the chosen move with its score', async () => {
    const { engine, calls } = fakeEngine({ scores: [100, 95, 60], hop: report([2, 5, 5]) });
    const ce = new ConcessionEngine(engine, [1], considerate, 1);
    const r = await ce.choose([]);
    expect(calls).toEqual(['analyse', 'hopGains']);
    // move 0 denies 3 steps (-90), move 1 (loss 5) denies 0 -> move 20 with score 95
    expect([r.move, r.score, r.depth, r.nodes, r.raceMove, r.rows1Requests]).toEqual([20, 95, 0, 77, false, 0]);
  });
  it('hopGains absent or unsupported: no penalty, best move; other errors propagate', async () => {
    for (const hop of ['absent', 'unsupported'] as const) {
      const { engine } = fakeEngine({ scores: [100, 95, 60], hop });
      expect((await new ConcessionEngine(engine, [1], considerate, 1).choose([])).move).toBe(10);
    }
    const { engine } = fakeEngine({ scores: [100, 95, 60], hop: 'error' });
    await expect(new ConcessionEngine(engine, [1], considerate, 1).choose([])).rejects.toThrow('boom');
  });
  it('setHumanSeats: the engine is kind to the new seat (D and G are summed over the human seats of hop-metrics.ts)', async () => {
    // report: only seat 1 loses steps with move 10 (before 5, after 2); for seat 0 nothing changes, so D = 0 for every move
    const { engine } = fakeEngine({ scores: [100, 95, 60], hop: report([2, 5, 5]) });
    const ce = new ConcessionEngine(engine, [1], considerate, 1);
    expect((await ce.choose([])).move).toBe(20); // protects seat 1: move 10 denies 3 steps
    ce.setHumanSeats([0]);
    expect((await ce.choose([])).move).toBe(10); // seat 0 loses nothing with any move: the best move
  });
  it('error budget: same seed, same sequence of choices', async () => {
    const profile: ConcessionProfile = { style: 'cooperative', nodes: 1, errorBudget: 60, ladderBonus: 0 };
    const play = async (seed: number): Promise<number[]> => {
      const { engine } = fakeEngine({ scores: [100, 70, 40], hop: report([2, 5, 5]) });
      const ce = new ConcessionEngine(engine, [1], profile, seed);
      const out: number[] = [];
      for (let i = 0; i < 30; i++) out.push((await ce.choose([])).move);
      return out;
    };
    expect(await play(5)).toEqual(await play(5));
  });
  it('delegates the other methods', async () => {
    const { engine, calls } = fakeEngine({ scores: [1, 2, 3] });
    const ce = new ConcessionEngine(engine, [1], considerate, 1);
    expect(await ce.legalMoves([])).toEqual(MOVES);
    expect((await ce.analyse([], null, 10)).nodes).toBe(77);
    ce.dispose();
    expect(calls).toEqual(['analyse', 'dispose']);
    await expect(ce.features([])).rejects.toMatchObject({ code: 'unsupported' });
  });
});
