// Requirement: game-type.ts header (key format, targets 1/2 and 1/3, 2p-adj-r4 and 2p-adj-r5 calibrated) and docs/elo.md "Terms".
import { describe, expect, it } from 'vitest';
import { gameTypeOf, isCalibrated, targetWinRate } from './game-type';

describe('game type', () => {
  it('keys', () => {
    expect(gameTypeOf({ jump: 'adjacent', players: 2 })).toBe('2p-adj-r4');
    expect(gameTypeOf({ jump: 'long', players: 2, rows: 5 })).toBe('2p-long-r5');
    expect(gameTypeOf({ jump: 'long', players: 3, rows: 5 })).toBe('3p-long-r5');
    expect(gameTypeOf({ jump: 'adjacent', players: 3, ranking: 'full' })).toBe('3p-adj-r4-full');
    expect(gameTypeOf({ jump: 'adjacent', players: 2, camps: 'open' })).toBe('2p-adj-r4-open');
    // full ranking with two players plays the same game: same key
    expect(gameTypeOf({ jump: 'adjacent', players: 2, ranking: 'full' })).toBe('2p-adj-r4');
  });
  it('targets', () => {
    expect(targetWinRate('2p-adj-r4')).toBe(0.5);
    expect(targetWinRate('3p-adj-r4')).toBeCloseTo(1 / 3, 15);
  });
  it('only 2p-adj-r4 and 2p-adj-r5 are calibrated (two players, adjacent jumps, closed corners, 4 or 5 rows)', () => {
    expect(isCalibrated('2p-adj-r4')).toBe(true);
    expect(isCalibrated('2p-adj-r5')).toBe(true);
    for (const t of ['2p-long-r4', '2p-long-r5', '3p-adj-r4', '3p-adj-r5', '2p-adj-r4-open', '2p-adj-r5-open', '2p-adj-r5-pass']) expect(isCalibrated(t)).toBe(false);
  });
});
