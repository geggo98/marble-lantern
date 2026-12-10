/**
 * The pure rules of the invitation: the answer window, glare, the rate stamps and the bounds of the incoming table
 * (spec "Rules of the invitation", rules 2, 3, 5 and 9; "Bounds and timeouts").
 */
import { describe, expect, it } from 'vitest';
import { ANSWER_WINDOW_MS, HOST_ANSWER_WAIT_MS, RateStamps, answerCounts, keepsOwnChallenge } from './invitation';

describe('answerCounts: the host counts an ACCEPT or DECLINE only less than 130,000 ms after `sent` (R3; rule 5)', () => {
  it('the guest has 120,000 ms; the host waits 10,000 ms more: 129,999 ms counts, 130,000 ms does not', () => {
    expect(ANSWER_WINDOW_MS).toBe(120_000);
    expect(HOST_ANSWER_WAIT_MS).toBe(130_000);
    expect(answerCounts(1000, 1000 + 129_999)).toBe(true);
    expect(answerCounts(1000, 1000 + 130_000)).toBe(false);
  });
  it('an answer before the challenge left cannot count', () => {
    expect(answerCounts(1000, 999)).toBe(false);
  });
});

describe('keepsOwnChallenge (glare): the side with the smaller fingerprint keeps its own challenge', () => {
  const fp = (...b: number[]): Uint8Array => Uint8Array.from(b);
  it('smaller byte decides, compared byte by byte', () => {
    expect(keepsOwnChallenge(fp(1, 9), fp(2, 0))).toBe(true);
    expect(keepsOwnChallenge(fp(2, 0), fp(1, 9))).toBe(false);
    expect(keepsOwnChallenge(fp(1, 1), fp(1, 2))).toBe(true);
    expect(keepsOwnChallenge(fp(1, 2), fp(1, 1))).toBe(false);
  });
});

describe('RateStamps: at most one per contact and kind per interval', () => {
  it('10,000 ms: allowed at 10,000 and not at 9,999; kinds and contacts are separate', () => {
    const r = new RateStamps(10_000);
    expect(r.take('a', 'decline', 0)).toBe(true);
    expect(r.take('a', 'decline', 9_999)).toBe(false);
    expect(r.take('a', 'decline', 10_000)).toBe(true);
    expect(r.take('a', 'prompt', 10_001)).toBe(true);
    expect(r.take('b', 'decline', 10_001)).toBe(true);
  });
  it('a refused take does not move the stamp', () => {
    const r = new RateStamps(10_000);
    r.take('a', 'x', 0);
    r.take('a', 'x', 9_000);
    expect(r.take('a', 'x', 10_000)).toBe(true);
  });
  it('holds one stamp per contact and kind, so a peer cannot grow the table', () => {
    const r = new RateStamps(10_000);
    for (let i = 0; i < 1000; i++) r.take('a', 'x', i * 20_000);
    expect(r.size).toBe(1);
  });
});
