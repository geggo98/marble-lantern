// Requirement source for every expectation: the counting table in the header of counting.ts (plan Phase 1, owner decision 2026-12-19).
import { describe, expect, it } from 'vitest';
import { ADJUDICATION_MIN_PLIES, classifyResult } from './counting';
import type { CountingInput } from './counting';

const base = (over: Partial<CountingInput> = {}): CountingInput => ({
  type: '2p-adj-r4', end: { kind: 'win', winner: 0 }, humanSeat: 0, plies: 80, adjudicationScore: null,
  demo: false, hotSeat: false, guest: false, loadedWithMoves: false, sideSwapped: false, changedMidGame: false, undos: 0, guideLevel: 0, ...over,
});
const abandoned = (plies: number, score: number | null, over: Partial<CountingInput> = {}) => base({ end: { kind: 'abandoned' }, plies, adjudicationScore: score, ...over });

describe('counting table, two players', () => {
  it('row: win counts, score 1', () => {
    expect(classifyResult(base())).toMatchObject({ counts: true, score: 1 });
  });
  it('row: loss counts, score 0 (human is seat 1, seat 0 won)', () => {
    expect(classifyResult(base({ humanSeat: 1 }))).toMatchObject({ counts: true, score: 0 });
  });
  it.each([{ kind: 'draw' as const }, { kind: 'move-limit' as const }, { kind: 'no-moves' as const, side: 1 as const }])('row: %j scores 0.5', (end) => {
    expect(classifyResult(base({ end }))).toMatchObject({ counts: true, score: 0.5 });
  });
  it('row: demo, hot seat, guest do not count', () => {
    for (const over of [{ demo: true }, { hotSeat: true }, { guest: true }]) expect(classifyResult(base(over)).counts).toBe(false);
  });
  it('row: link-loaded game with moves, side swap, strength/engine change do not count', () => {
    for (const over of [{ loadedWithMoves: true }, { sideSwapped: true }, { changedMidGame: true }]) expect(classifyResult(base(over)).counts).toBe(false);
  });
  it('row: undo and guide count and are flagged', () => {
    const c = classifyResult(base({ undos: 2, guideLevel: 1 }));
    expect(c).toMatchObject({ counts: true, score: 1, flags: { undo: true, guide: true, adjudicated: false } });
    expect(classifyResult(base()).flags).toEqual({ undo: false, guide: false, adjudicated: false });
  });
  it('a not-counted game keeps its flags and gives a reason', () => {
    const c = classifyResult(base({ demo: true, undos: 1 }));
    expect(c.reason).not.toBe('');
    expect(c.flags.undo).toBe(true);
  });
});

describe('abandoned games: adjudication', () => {
  it('rows: score +230 at ply 40 is a loss, -230 a win, both flagged adjudicated', () => {
    expect(classifyResult(abandoned(40, 230))).toMatchObject({ counts: true, score: 0, flags: { adjudicated: true } });
    expect(classifyResult(abandoned(40, -230))).toMatchObject({ counts: true, score: 1, flags: { adjudicated: true } });
  });
  it('threshold boundaries: +199 not counted, +200 loss; -199 not counted, -200 win', () => {
    expect(classifyResult(abandoned(40, 199)).counts).toBe(false);
    expect(classifyResult(abandoned(40, 200))).toMatchObject({ counts: true, score: 0 });
    expect(classifyResult(abandoned(40, -199)).counts).toBe(false);
    expect(classifyResult(abandoned(40, -200))).toMatchObject({ counts: true, score: 1 });
  });
  it('ply boundary: ply 29 not counted even with a decisive score, ply 30 counts', () => {
    expect(ADJUDICATION_MIN_PLIES).toBe(30);
    expect(classifyResult(abandoned(29, 500)).counts).toBe(false);
    expect(classifyResult(abandoned(30, 500))).toMatchObject({ counts: true, score: 0 });
  });
  it('no score: not counted', () => {
    expect(classifyResult(abandoned(60, null)).counts).toBe(false);
  });
  it('the exclusions still win over a decisive abandoned game', () => {
    expect(classifyResult(abandoned(60, 500, { demo: true })).counts).toBe(false);
  });
});

describe('three players, one human, target 1/3', () => {
  const three = (over: Partial<CountingInput>) => base({ type: '3p-adj-r4', humanSeat: 1, ...over });
  it('first-winner: win 1, loss 0, draw and move limit 1/3 (the target: no information)', () => {
    expect(classifyResult(three({ end: { kind: 'win', winner: 1 } })).score).toBe(1);
    expect(classifyResult(three({ end: { kind: 'win', winner: 2 } })).score).toBe(0);
    expect(classifyResult(three({ end: { kind: 'move-limit' } })).score).toBeCloseTo(1 / 3, 12);
    expect(classifyResult(three({ end: { kind: 'draw' } })).score).toBeCloseTo(1 / 3, 12);
  });
  it('full ranking: rank 1 -> 2/3, rank 2 -> 1/3, rank 3 -> 0, and the mean at equal strength is the target 1/3', () => {
    const scores = [[1, 0, 2], [0, 1, 2], [0, 2, 1]].map((ranking) =>
      classifyResult(three({ type: '3p-adj-r4-full', end: { kind: 'ranking', ranking: ranking as [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2], reason: 'complete' } })).score);
    // human seat 1 is rank 1, 2, 3 in the three rankings
    expect(scores[0]).toBeCloseTo(2 / 3, 12);
    expect(scores[1]).toBeCloseTo(1 / 3, 12);
    expect(scores[2]).toBeCloseTo(0, 12);
    expect((scores[0]! + scores[1]! + scores[2]!) / 3).toBeCloseTo(1 / 3, 12);
  });
  it('a ranking game of first-winner type scores 1 for first place, else 0', () => {
    expect(classifyResult(three({ end: { kind: 'ranking', ranking: [1, 0, 2], reason: 'complete' } })).score).toBe(1);
    expect(classifyResult(three({ end: { kind: 'ranking', ranking: [0, 1, 2], reason: 'complete' } })).score).toBe(0);
  });
  it('abandoned three-player games never count; hot seat does not count', () => {
    expect(classifyResult(three({ end: { kind: 'abandoned' }, plies: 90, adjudicationScore: 900 })).counts).toBe(false);
    expect(classifyResult(three({ hotSeat: true })).counts).toBe(false);
  });
});
