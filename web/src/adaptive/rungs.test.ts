// Requirements: rungs.ts header, docs/elo.md ladder numbers (quoted by hand below), NODE_LEVELS of Panels.tsx.
import { describe, expect, it } from 'vitest';
import { NODE_LEVELS } from '../ui/Panels';
import { ERROR_BUDGET_LADDER, PRESET_NODES, RUNG_TABLE_VERSION, UNCERTAIN_PM, findRung, hasRungId, levelPositionOfRating, nearestRung, presetRatings, ratingForNodes, ratingOfNodes, rungsOf, strongestRung, weakestRung } from './rungs';
import { update } from './controller';
import type { ControllerState } from './controller';

describe('rung table', () => {
  it('PRESET_NODES is the slider of the UI', () => {
    expect([...PRESET_NODES]).toEqual([...NODE_LEVELS]);
  });
  it('2p-adj-r4 ratings are those of docs/elo.md, section "2p-adj-r4: two players, 4 rows"', () => {
    const r = rungsOf('2p-adj-r4');
    const get = (n: number) => r.find((x) => x.nodes === n && x.errorBudget === 0)!.rating;
    expect([1000, 2236, 5000, 10000, 20000, 44721, 100000].map(get)).toEqual([604, 705, 838, 863, 1000, 1098, 1227]);
    expect(r.find((x) => x.nodes === 500000)!.provisional).toBe(true);
    expect(get(500000)).toBe(1227 + 196);
  });
  it('classic rungs below 1000 nodes are the measured ones of 2026-12-19 (rungs.ts header, point 3), rounded to 5 Elo', () => {
    const get = (n: number) => rungsOf('2p-adj-r4').find((x) => x.nodes === n && x.errorBudget === 0)!;
    expect([50, 100, 200, 500, 707].map((n) => get(n).rating)).toEqual([75, 95, 215, 415, 540]);
    expect([50, 100, 200, 500, 707].map((n) => get(n).pm)).toEqual([64, 63, 61, 60, 88]);
    expect([50, 100, 200, 500, 707].every((n) => !get(n).provisional && !get(n).uncertain)).toBe(true);
  });
  it('classic error-budget rungs: 50 nodes, the measured ladder, ratings from the fit', () => {
    const eb = rungsOf('2p-adj-r4').filter((x) => x.errorBudget > 0);
    expect(eb.map((x) => [x.errorBudget, x.rating])).toEqual([
      [70, -1155], [60, -1085], [55, -995], [50, -955], [45, -760], [40, -610], [35, -495], [30, -350], [25, -235], [20, -115], [16, -55], [12, 35], [3, 280],
    ]);
    expect(eb.every((x) => x.nodes === 50 && !x.provisional && x.style === 'classic')).toBe(true);
    expect(weakestRung('2p-adj-r4')).toMatchObject({ id: 'e70', errorBudget: 70, rating: -1155 });
  });
  it('ERROR_BUDGET_LADDER is the union of the L values of the three style tables', () => {
    expect([...ERROR_BUDGET_LADDER]).toEqual([3, 8, 10, 12, 16, 20, 25, 30, 35, 38, 40, 45, 50, 55, 60, 70]);
  });
  it('style tables of 2p-adj-r4 hold the measured ratings of the styles (header point 3 and 4)', () => {
    const view = (st: 'considerate' | 'cooperative') => rungsOf('2p-adj-r4', st).map((x) => [x.id, x.rating]);
    expect(view('considerate')).toEqual([
      ['e70', -1335], ['e60', -1205], ['e55', -1090], ['e50', -1030], ['e45', -885], ['e40', -755], ['e38', -690], ['e35', -570], ['e30', -445],
      ['e25', -295], ['e20', -185], ['e16', -25], ['e12', 85], ['e10', 125], ['e8', 170], ['n50', 225], ['n100', 250], ['n150', 350], ['n200', 440],
      ['n500', 590], ['n1000', 650], ['n2236', 820], ['n5000', 1000], ['n20000', 1135],
    ]);
    expect(view('cooperative')).toEqual([
      ['e70', -895], ['e60', -710], ['e55', -610], ['e50', -545], ['e45', -420], ['e40', -325], ['e38', -260], ['e35', -215], ['e30', -120],
      ['e25', -70], ['e20', 45], ['n50', 90], ['n100', 115], ['n150', 200], ['n200', 270], ['n500', 450], ['n1000', 540], ['n2236', 735],
      ['n5000', 820], ['n20000', 1000],
    ]);
    expect(rungsOf('2p-adj-r4', 'considerate').every((x) => x.style === 'considerate' && !x.provisional)).toBe(true);
    // the styles are NOT equal to classic at the same budget: considerate 5,000 nodes is rated like classic 20,000
    expect(rungsOf('2p-adj-r4', 'considerate').find((x) => x.id === 'n5000')!.rating).toBe(rungsOf('2p-adj-r4').find((x) => x.id === 'n20000')!.rating);
  });
  it('no rung of the table is flagged uncertain: the largest half-width is 175 (< UNCERTAIN_PM 200)', () => {
    expect(UNCERTAIN_PM).toBe(200);
    for (const st of ['classic', 'considerate', 'cooperative'] as const) {
      const all = rungsOf('2p-adj-r4', st);
      expect(all.every((x) => x.uncertain === (x.pm !== null && x.pm > 200))).toBe(true);
      expect(Math.max(...all.map((x) => x.pm ?? 0))).toBeLessThanOrEqual(175);
      expect(all.some((x) => x.uncertain)).toBe(false);
    }
  });
  it('other scales: every style gets the classic table; the measured r4 weak rungs move by the 1000-node difference and are provisional', () => {
    expect(rungsOf('2p-adj-r5', 'cooperative')).toBe(rungsOf('2p-adj-r5'));
    // 3 players: the measured r4 rungs below 1,000 nodes move by 742 - 604 = 138
    expect(rungsOf('3p-adj-r4').find((x) => x.id === 'e70')!.rating).toBe(-1155 + 138);
    expect(rungsOf('3p-adj-r4').find((x) => x.id === 'n500')!.rating).toBe(415 + 138);
    expect(rungsOf('3p-adj-r4').find((x) => x.id === 'n500')!.provisional).toBe(true);
    // 2p-adj-r5: only the error-budget rungs move, by 635 - 604 = 31 (r5 measured its own node rungs, see below)
    const e12 = rungsOf('2p-adj-r5').find((x) => x.id === 'e12')!;
    expect(e12.rating).toBe(35 + 31);
    expect(e12.provisional).toBe(true);
    expect(e12.pm).toBeNull();
    expect(rungsOf('2p-adj-r5').find((x) => x.id === 'n1000')!.provisional).toBe(false);
  });
  it('rung ids: findRung falls back to another style table; hasRungId knows ids that only some tables have', () => {
    const T = '2p-adj-r4';
    expect(findRung(T, 'n150')!.nodes).toBe(150); // only in the style tables
    expect(findRung(T, 'n150', 'cooperative')!.rating).toBe(200);
    expect(findRung(T, 'n707')!.rating).toBe(540); // only in the classic table
    expect(findRung(T, 'n707', 'considerate')!.style).toBe('classic');
    expect(hasRungId(T, 'e10')).toBe(true); // considerate only
    expect(hasRungId(T, 'e86')).toBe(false); // the old placeholder ladder is gone
    expect(hasRungId(T, 'e7')).toBe(false);
    expect(hasRungId(T, 'n1234')).toBe(false);
  });
  it('3p and r5 use their measured scales (docs/elo.md, sections "3p-adj-r4: three players, 4 rows" and "Extension 2026-12-19")', () => {
    expect(rungsOf('3p-adj-r4').find((x) => x.nodes === 5000)!.rating).toBe(784);
    expect(rungsOf('3p-long-r5').find((x) => x.nodes === 5000)!.rating).toBe(784); // nominal
    expect(rungsOf('2p-adj-r5').find((x) => x.nodes === 500000)!.rating).toBe(1425);
    expect(rungsOf('2p-long-r5').find((x) => x.nodes === 1000)!.rating).toBe(635); // nominal
    expect(rungsOf('2p-long-r4').find((x) => x.nodes === 1000)!.rating).toBe(604); // nominal
  });
  it('ratings are strictly increasing, weakest first', () => {
    for (const t of ['2p-adj-r4', '2p-adj-r5', '3p-adj-r4']) {
      for (const st of ['classic', 'considerate', 'cooperative'] as const) {
        const r = rungsOf(t, st);
        for (let i = 1; i < r.length; i++) expect(r[i]!.rating).toBeGreaterThan(r[i - 1]!.rating);
      }
    }
  });
});

describe('2p-adj-r5 table (docs/elo.md, section "Extension 2026-12-19", values rounded to 5 Elo)', () => {
  const T5 = '2p-adj-r5';
  const get = (n: number) => rungsOf(T5).find((x) => x.nodes === n && x.errorBudget === 0)!;
  // [nodes, Elo, 95 % half-width] of the table in docs/elo.md, as printed there (1426 +- 142 rounds to 1425, and so on)
  const DOC: ReadonlyArray<readonly [number, number, number]> = [
    [500000, 1426, 142], [223607, 1334, 135], [100000, 1233, 116], [44721, 1134, 99], [20000, 1000, 0], [10000, 988, 120], [5000, 920, 161],
    [2236, 783, 164], [1000, 634, 129], [500, 320, 146], [200, 46, 161], [100, -177, 174], [50, -211, 175],
  ];
  const round5 = (x: number): number => Math.round(x / 5) * 5;

  it('the 13 classical rungs are the doc table rounded to 5 Elo, measured (not provisional), with the half-width of the doc as pm', () => {
    for (const [nodes, elo, hw] of DOC) {
      expect(get(nodes).rating, `${nodes} nodes`).toBe(round5(elo));
      expect(get(nodes).provisional).toBe(false);
      expect(get(nodes).pm).toBe(hw === 0 ? null : hw);
    }
    // the anchor and the five presets
    expect(presetRatings(T5)).toEqual([635, 920, 1000, 1235, 1425]);
  });
  it('the old numbers are gone: no 484 at 1,000 nodes, nothing of the r4 loss-derived low rungs', () => {
    expect(get(1000).rating).not.toBe(484);
    expect(rungsOf(T5).some((x) => x.rating === 415 - 120)).toBe(false);
    expect(rungsOf(T5).find((x) => x.errorBudget === 0 && x.nodes === 50)!.rating).toBe(-210); // r4 says 75: the 5-row 50-node engine is much weaker
  });
  it('no rung is "uncertain": the rule is half-width > 200 and the largest half-width of the final fit is 175', () => {
    expect(rungsOf(T5).every((x) => x.uncertain === (x.pm !== null && x.pm > UNCERTAIN_PM))).toBe(true);
    expect(Math.max(...rungsOf(T5).map((x) => x.pm ?? 0))).toBe(175);
    expect(rungsOf(T5).some((x) => x.uncertain)).toBe(false);
  });
  it('n707 and n316 are interpolated between measured neighbours (log(nodes)), rounded to 5, flagged provisional with no pm', () => {
    const lerp = (lo: number, hi: number, nodes: number): number => {
      const a = get(lo);
      const b = get(hi);
      return round5(a.rating + ((Math.log(nodes) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * (b.rating - a.rating));
    };
    for (const [nodes, lo, hi, want] of [[707, 500, 1000, 475], [316, 200, 500, 180]] as const) {
      const r = get(nodes);
      expect(r.rating).toBe(lerp(lo, hi, nodes));
      expect(r.rating).toBe(want); // 320 + 0.4996 * 315 = 477.3 -> 475; 45 + 0.4994 * 275 = 182.3 -> 180
      expect(r.provisional).toBe(true);
      expect(r.pm).toBeNull();
      expect(r.source).toContain('derived');
    }
  });
  it('the error-budget rungs stay derived from r4 (moved by 31) and provisional', () => {
    const eb = rungsOf(T5).filter((x) => x.errorBudget > 0);
    expect(eb.map((x) => [x.errorBudget, x.rating])).toEqual([
      [70, -1155 + 31], [60, -1085 + 31], [55, -995 + 31], [50, -955 + 31], [45, -760 + 31], [40, -610 + 31], [35, -495 + 31], [30, -350 + 31],
      [25, -235 + 31], [20, -115 + 31], [16, -55 + 31], [12, 35 + 31], [3, 280 + 31],
    ].sort((a, b) => a![0]! - b![0]!).reverse());
    expect(eb.every((x) => x.provisional && x.pm === null && !x.uncertain)).toBe(true);
  });
  // The adjacent-gap test of the r4 tables (<= 200), kept honest on r5: the measured rungs alone break it (500 -> 1,000 nodes is 315
  // Elo, and e12 -> e3 is 245), so n707 and then n316 were added by interpolation (rungs.ts header, point 2a). Without them:
  // n500 -> n1000 = 315 and e12 -> e3 = 245.
  it('adjacent rungs of the classic r5 table are at most 200 Elo apart', () => {
    const r = rungsOf(T5);
    for (let i = 1; i < r.length; i++) expect(r[i]!.rating - r[i - 1]!.rating, `${r[i - 1]!.id} -> ${r[i]!.id}`).toBeLessThanOrEqual(200);
  });
  it('without the two derived rungs the gap would be 315 and 245: they are needed, not decoration', () => {
    expect(get(1000).rating - get(500).rating).toBe(315);
    const e = (L: number) => rungsOf(T5).find((x) => x.errorBudget === L)!.rating;
    expect(e(3) - e(12)).toBe(245);
  });
  it('RUNG_TABLE_VERSION was raised by the new r5 table', () => {
    expect(RUNG_TABLE_VERSION).toBeGreaterThanOrEqual(3);
  });
  it('a fresh r5 profile (level 1) starts on the 1,000-node rung at 635', () => {
    expect(ratingOfNodes(T5, 1000)).toBe(635);
    expect(nearestRung(T5, 635).id).toBe('n1000');
    expect(nearestRung(T5, 480).id).toBe('n707');
    expect(nearestRung(T5, 475).id).toBe('n707');
  });
});

describe('nearest rung', () => {
  it('picks the closest; a tie goes to the weaker', () => {
    expect(nearestRung('2p-adj-r4', 1000).nodes).toBe(20000);
    expect(nearestRung('2p-adj-r4', 1040).nodes).toBe(20000); // 40 from 1000, 58 from 1098
    expect(nearestRung('2p-adj-r4', 1060).nodes).toBe(44721);
    expect(nearestRung('2p-adj-r4', 1049).nodes).toBe(20000); // midpoint of 1000 and 1098: tie -> weaker
    expect(nearestRung('2p-adj-r4', 1049.5).nodes).toBe(44721);
    expect(nearestRung('2p-adj-r4', 99999).nodes).toBe(500000);
    expect(nearestRung('2p-adj-r4', -9999)).toEqual(weakestRung('2p-adj-r4'));
    expect(strongestRung('2p-adj-r4').nodes).toBe(500000);
  });
  it('is style-aware: 604 is 1,000 nodes for classic, 500 nodes for considerate (590 is 14 away, 650 is 46), 1,000 nodes for cooperative (540 is 64 away, 735 is 131)', () => {
    expect(nearestRung('2p-adj-r4', 604).id).toBe('n1000');
    expect(nearestRung('2p-adj-r4', 604, 'considerate').id).toBe('n500');
    expect(nearestRung('2p-adj-r4', 604, 'cooperative').id).toBe('n1000');
  });
  it('a rating above the highest rung of a style is served by the classic table; below the lowest rung, the lowest rung plays', () => {
    expect(nearestRung('2p-adj-r4', 1135, 'considerate').id).toBe('n20000'); // the top rung itself, still the style
    expect(nearestRung('2p-adj-r4', 1136, 'considerate')).toMatchObject({ id: 'n44721', style: 'classic' }); // just above the top (1135): 38 from 1098
    expect(nearestRung('2p-adj-r4', 1140, 'considerate')).toMatchObject({ id: 'n44721', style: 'classic' }); // 42 from 1098, 87 from 1227
    expect(nearestRung('2p-adj-r4', 1050, 'cooperative')).toMatchObject({ id: 'n44721', style: 'classic' }); // above 1000: 48 from 1098, 50 from 1000
    expect(nearestRung('2p-adj-r4', -5000, 'cooperative').id).toBe('e70');
    expect(nearestRung('2p-adj-r4', -5000, 'considerate')).toMatchObject({ id: 'e70', rating: -1335 });
  });
});

describe('slider position', () => {
  it('preset ratings map to 0..4', () => {
    for (const t of ['2p-adj-r4', '2p-adj-r5', '3p-adj-r4']) {
      presetRatings(t).forEach((r, i) => expect(levelPositionOfRating(t, r)).toBeCloseTo(i, 9));
    }
  });
  it('between presets: halfway in rating between 1000 and 5000 nodes is half in log(nodes)... position by log interpolation', () => {
    // r4: 2236 nodes (705) is a rung: position = ln(2.236) / ln(5) = 0.5 (2236 = 1000 * sqrt 5)
    expect(levelPositionOfRating('2p-adj-r4', 705)).toBeCloseTo(0.5, 3);
    // midway in rating between 5000 (838) and 10000 (863): log nodes midway = ln(5000)+0.5 ln 2; position = 1 + that / ln 4
    expect(levelPositionOfRating('2p-adj-r4', 850.5)).toBeCloseTo(1 + (0.5 * Math.LN2) / Math.log(4), 9);
  });
  it('below level 0: negative; the 50-node rung (75) is ln(50/1000)/ln 5 = -1.8614; error-budget zone goes further down by 1 unit per 234 Elo', () => {
    expect(levelPositionOfRating('2p-adj-r4', 603)).toBeLessThan(0);
    expect(levelPositionOfRating('2p-adj-r4', 75)).toBeCloseTo(Math.log(0.05) / Math.log(5), 9);
    expect(levelPositionOfRating('2p-adj-r4', 75 - 117)).toBeCloseTo(Math.log(0.05) / Math.log(5) - 0.5, 9);
    // the lowest rung is e70 at -1155: 75 + 1155 = 1230 Elo below the 50-node rung
    expect(levelPositionOfRating('2p-adj-r4', -1e9)).toBeCloseTo(Math.log(0.05) / Math.log(5) - 1230 / 234, 9);
  });
  it('monotone in the rating', () => {
    for (const t of ['2p-adj-r4', '2p-adj-r5', '3p-adj-r4']) {
      let prev = -Infinity;
      for (let r = -300; r <= 1700; r += 7) {
        const p = levelPositionOfRating(t, r);
        expect(p).toBeGreaterThanOrEqual(prev);
        prev = p;
      }
    }
  });
});

describe('ratingForNodes', () => {
  it('is the rung rating at a rung, log-interpolated between, clamped outside', () => {
    expect(ratingForNodes('2p-adj-r4', 20000)).toBe(1000);
    // 7071 = sqrt(5000*10000) -> halfway between 838 and 863
    expect(ratingForNodes('2p-adj-r4', Math.sqrt(5000 * 10000))).toBeCloseTo(850.5, 6);
    expect(ratingForNodes('2p-adj-r4', 1)).toBe(75); // the 50-node rung
    expect(ratingForNodes('2p-adj-r4', 1e9)).toBe(1227 + 196);
  });
});

describe('staircase over the style ladders', () => {
  const STYLES = ['classic', 'considerate', 'cooperative'] as const;
  const T = '2p-adj-r4';

  it.each(STYLES)('adjacent rungs of the %s table are at most 200 Elo apart', (st) => {
    const r = rungsOf(T, st);
    for (let i = 1; i < r.length; i++) expect(r[i]!.rating - r[i - 1]!.rating, `${r[i - 1]!.id} -> ${r[i]!.id}`).toBeLessThanOrEqual(200);
  });
  it('the style tables end where the classic table takes over without a jump: top rung to the next classic rung is at most 200', () => {
    const classic = rungsOf(T);
    for (const st of ['considerate', 'cooperative'] as const) {
      const top = rungsOf(T, st).at(-1)!;
      const next = classic.find((x) => x.rating > top.rating)!; // classic rung above the style's top
      expect(next.rating - top.rating).toBeLessThanOrEqual(200);
    }
  });

  /** The REAL controller update() against a seeded synthetic player; returns the rating of the rung played in every game. */
  function rungRatings(style: (typeof STYLES)[number], strength: number, games: number, seed: number): number[] {
    let a = seed >>> 0;
    const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    let state: ControllerState = { rating: 604, games: 0, version: 2, seen: [], clamped: null };
    const out: number[] = [];
    for (let i = 0; i < games; i++) {
      const rung = nearestRung(T, state.rating, style).rating;
      out.push(rung);
      const p = 1 / (1 + 10 ** ((rung - strength) / 400));
      state = update(state, rnd() < p ? 1 : 0, T);
    }
    return out;
  }
  it.each(STYLES)('simulated %s staircase: after the K schedule (5 games) consecutive rungs are never more than 200 Elo apart', (st) => {
    for (const strength of [-900, -300, 100, 500, 900, 1200]) {
      const played = rungRatings(st, strength, 600, 17 + strength + 1000);
      for (let i = 6; i < played.length; i++) expect(Math.abs(played[i]! - played[i - 1]!), `strength ${strength}, game ${i}`).toBeLessThanOrEqual(200);
    }
  });
  it('the staircase of a style visits several rungs and stays within the style table (or the classic fallback above it)', () => {
    const played = rungRatings('cooperative', 700, 600, 5);
    expect(new Set(played).size).toBeGreaterThan(1);
    const known = new Set([...rungsOf(T, 'cooperative'), ...rungsOf(T)].map((x) => x.rating));
    expect(played.every((x) => known.has(x))).toBe(true);
  });
});
