// Requirements: src/skill/data.ts header (one table per house size, `rows` must match, invalid means null and never a throw),
// docs/web-ui.md "Calibration". Expected values are written from the rules or computed by hand from calibration.r5.json
// (smoothed column), not taken from the output of the code under test.
import { describe, expect, it } from 'vitest';
import r4 from './calibration.json';
import r5 from './calibration.r5.json';
import { estimateSkill, nodesForStat } from './calibration';
import { calibrationFor, parseCalibration } from './data';
import { estimateForVariant } from './estimate';
import type { Variant } from '../game/variant';

const FIVE: Variant = { jump: 'adjacent', players: 2, rows: 5 };
const FOUR: Variant = { jump: 'adjacent', players: 2 };

describe('calibrationFor', () => {
  it('4 rows is calibration.json (no rows field), 5 rows is calibration.r5.json (rows: 5)', () => {
    expect(calibrationFor(4)).not.toBeNull();
    expect(calibrationFor(4)!.engine.version).toBe('3ac176f');
    expect(calibrationFor(4)!.rows).toBeUndefined();
    const five = calibrationFor(5)!;
    expect(five.rows).toBe(5);
    expect(five.engine.version).toBe('588b248');
    // 13 rungs from 50 to 500,000 nodes, the same budgets as the 4-row ladder
    expect(five.ladder.map((r) => r.nodes)).toEqual([50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000]);
    expect(five.resolvedUpTo).toBe(50000);
    expect(five.ladder.every((r) => r.games === 16)).toBe(true);
  });

  it('the two tables differ (a loss in points means another strength with 15 pieces)', () => {
    expect(calibrationFor(5)!.ladder[0]!.smoothed).not.toBe(calibrationFor(4)!.ladder[0]!.smoothed);
  });
});

describe('parseCalibration', () => {
  it('rejects a file whose rows field names the other size, in both directions', () => {
    expect(parseCalibration({ ...r4, rows: 4 }, 5)).toBeNull();
    expect(parseCalibration(r4, 5)).toBeNull(); // an absent field means 4 rows
    expect(parseCalibration(r5, 4)).toBeNull();
    expect(parseCalibration({ ...r5, rows: 4 }, 5)).toBeNull();
    expect(parseCalibration(r5, 5)).not.toBeNull();
    expect(parseCalibration(r4, 4)).not.toBeNull();
  });

  it('returns null for anything that is not a calibration and never throws', () => {
    const bad: unknown[] = [
      null, undefined, 5, 'x', [], {}, { ...r5, v: 2 }, { ...r5, ladder: [] }, { ...r5, ladder: [r5.ladder[0]] },
      { ...r5, ladder: [...r5.ladder].reverse() }, // not ascending
      { ...r5, ladder: r5.ladder.map((r, i) => (i === 3 ? { ...r, smoothed: 'x' } : r)) },
      { ...r5, resolvedUpTo: 12345 }, // no rung of that budget
      { ...r5, analysisNodes: undefined }, { ...r5, statistic: null },
    ];
    for (const b of bad) expect(() => parseCalibration(b, 5)).not.toThrow();
    for (const b of bad) expect(parseCalibration(b, 5)).toBeNull();
  });
});

describe('the skill estimate on 5 rows', () => {
  // 20 moves that each lose 11 points: the statistic is exactly 11 (mean of capped losses, cap 200). In the 5-row smoothed ladder
  // 11 lies between 2,000 nodes (12.61) and 5,000 nodes (10.18). Piecewise linear in log(nodes):
  //   t = (12.61 - 11) / (12.61 - 10.18) = 0.66255;  nodes = 2000 * (5000 / 2000) ^ t = 3670.
  const losses = Array.from({ length: 20 }, () => 11);
  const t = (12.61 - 11) / (12.61 - 10.18);
  const expected = Math.exp(Math.log(2000) + t * (Math.log(5000) - Math.log(2000)));

  it('maps the mean loss to nodes through the r5 table (hand computation above)', () => {
    const e = estimateSkill(losses, calibrationFor(5)!);
    if (!e.enough) throw new Error('expected an estimate');
    expect(e.stat).toBe(11);
    expect(e.clamp).toBeNull();
    expect(e.nodes).toBeCloseTo(expected, 6);
    expect(Math.round(e.nodes)).toBe(3670);
  });

  it('the 4-row table maps the same losses elsewhere, so using it for a 5-row game would be a wrong number', () => {
    const e4 = estimateSkill(losses, calibrationFor(4)!);
    if (!e4.enough) throw new Error('expected an estimate');
    expect(Math.abs(e4.nodes - expected)).toBeGreaterThan(300);
  });

  it('estimateForVariant is calibrated with the table of its own size, and flags another table, a missing one and the long hop', () => {
    const own = estimateForVariant(losses, calibrationFor(5), FIVE)!;
    expect(own.calibrated).toBe(true);
    if (!own.enough) throw new Error('expected an estimate');
    expect(own.nodes).toBeCloseTo(expected, 6);
    expect(estimateForVariant(losses, calibrationFor(4), FIVE)!.calibrated).toBe(false); // a 4-row table for a 5-row game
    expect(estimateForVariant(losses, calibrationFor(5), FOUR)!.calibrated).toBe(false); // and the other way round
    const missing = estimateForVariant(losses, null, FIVE)!; // no table: the 4-row table serves, flagged
    expect(missing.calibrated).toBe(false);
    if (!missing.enough) throw new Error('expected an estimate');
    expect(missing.nodes).toBeCloseTo(nodesForStat(11, calibrationFor(4)!.ladder.filter((r) => r.nodes <= 50000).map((r) => ({ nodes: r.nodes, stat: r.smoothed }))).nodes, 6);
    expect(estimateForVariant(losses, calibrationFor(5), { ...FIVE, jump: 'long' })!.calibrated).toBe(false);
    expect(estimateForVariant(losses, calibrationFor(5), { ...FIVE, camps: 'open' })!.calibrated).toBe(false);
    expect(estimateForVariant(losses, calibrationFor(5), { jump: 'adjacent', players: 3, rows: 5 })).toBeNull();
  });

  it('too few moves: no estimate, still a flag', () => {
    expect(estimateForVariant([1, 2], calibrationFor(5), FIVE)).toMatchObject({ enough: false, calibrated: true });
  });
});
