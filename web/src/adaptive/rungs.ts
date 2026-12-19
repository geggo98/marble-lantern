// RUNGS: the ladder of engine strengths per game type and play style, and where a rating sits on the strength slider.
//
// WHAT IT DOES, IN PLAIN WORDS
//   A "rung" is one concrete engine setting: a node budget, or (below 50 nodes) 50 nodes plus a deliberate error budget.
//   Each rung has a rating on the Elo scale of its game type AND of its play style: the considerate and the cooperative style
//   play weaker or stronger than the classic engine at the same node budget (the chooser scores every move with the full
//   budget), so each style has its own table. The staircase (controller.ts) works with one continuous rating; this file picks
//   the nearest rung of the player's style, and says where on the slider (preset levels 0..4) a rating lies.
//
// THE RULES, WITH WORKED EXAMPLES
//   1. Classic rungs from 1,000 nodes up are copied from docs/elo.md (classical engine, level 3 = 20,000 nodes = 1000):
//        2p-adj-r4 (docs/elo.md, section "2p-adj-r4: two players, 4 rows"): 1,000 -> 604; 2,236 -> 705; 5,000 -> 838; 10,000 -> 863; 20,000 -> 1000;
//                                          44,721 -> 1098; 100,000 -> 1227        (level 5 was not rated on 4 rows)
//        2p-adj-r5 (docs/elo.md, section "Extension 2026-12-19", refit of 64 edges; rounded to 5 Elo, half-width in brackets):
//                    50 -> -210 (175); 100 -> -175 (174); 200 -> 45 (161); 500 -> 320 (146); 1,000 -> 635 (129);
//                    2,236 -> 785 (164); 5,000 -> 920 (161); 10,000 -> 990 (120); 20,000 -> 1000 (anchor);
//                    44,721 -> 1135 (99); 100,000 -> 1235 (116); 223,607 -> 1335 (135); 500,000 -> 1425 (142)
//                    plus two rungs DERIVED by interpolation (point 2a). The earlier r5 numbers (484 at 1,000 nodes, 1455 at
//                    500,000, rungs below 1,000 moved over from r4) are gone: the 2026-12-19 fit replaced them.
//        3p-adj-r4 (docs/elo.md, section "3p-adj-r4: three players, 4 rows"): 1,000 -> 742; 2,236 -> 750; 5,000 -> 784; 10,000 -> 835; 20,000 -> 1000;
//                                          44,721 -> 1202; 100,000 -> 1238       (Luce scale, one against two)
//      Every other game type uses the table of its nearest measured scale NOMINALLY (3 players -> 3p-adj-r4, 2 players with
//      5 rows -> 2p-adj-r5, all else -> 2p-adj-r4) and is flagged uncalibrated (game-type.ts). 2p-adj-r5 itself is calibrated.
//   2. PROVISIONAL 500,000 nodes where unrated (r4 and 3p): rating of 100,000 nodes + 196 (the 5-row gap 1259 -> 1455 of the
//      first 5-row fit, 2026-11-27; the 5-row table itself has since measured 1235 -> 1425 = 190). r4: 1227 + 196 = 1423.
//   2a. DERIVED RUNGS of 2p-adj-r5 (flagged `provisional`, no `pm`): the measured rungs leave two gaps above 200 Elo, 500 -> 1,000
//      nodes (320 -> 635 = 315, a measured 338 Elo per doubling) and, once the error rungs of point 4 are in, 200 -> 500 nodes
//      (45 -> 320 with e12 at 66 and e3 at 311 between). A rung is added by interpolation between its two measured
//      neighbours: the node budget is the geometric mean rounded to an integer, the rating linear in log(nodes), rounded to 5 Elo
//      (the rule of `ratingForNodes`). n707 (sqrt(500 * 1000) = 707.1): 320 + 0.4996 * 315 = 477.3 -> 475. n316 (sqrt(200 * 500) =
//      316.2): 45 + 0.4994 * 275 = 182.3 -> 180. They were added one at a time, each after the gap test (rungs.test.ts) failed without it. The rating is
//      an assumption about the shape of the curve between two measured points; nothing was played at these budgets on 5 rows.
//   3. MEASURED on 2p-adj-r4 only (on 2p-adj-r5 the classic rungs below 1,000 nodes are the measured ones of point 1 and the r4
//      numbers below are NOT moved over to them; the error-budget rungs and the style tables are, point 5): rungs below 1,000 nodes, the
//      error-budget rungs and the rungs of the two styles on 2p-adj-r4. Measurement: scripts/web/measure-concessions.mts (docs
//      scripts/web/measure-concessions.md), 2026-12-19, seed 7000, 40 games per pairing (20 openings, colours swapped),
//      366 pairings (14,640 games; the finished units of the first run were reused), one weighted least-squares fit with the
//      classic rungs 1000/5000/20000/100000 nodes fixed at point 1, tau = 38 Elo. The +- below is the 95 % half-width of the fit; it does NOT contain the uncertainty of the anchors
//      (docs/elo.md: +-116 at 1,000 nodes, +-86 at 5,000) and grows along chains of neighbouring rungs. Ratings are rounded to
//      5 Elo. Nothing is interpolated: every rung in WEAK_R4 below was played.
//        classic, nodes:        50 -> 75 (+-64); 100 -> 95 (+-63); 200 -> 215 (+-61); 500 -> 415 (+-60); 707 -> 540 (+-88)
//                               (the old table said 213 / 252 / 274 / 444: the 50-node search is 140 Elo weaker than assumed)
//        considerate, nodes:    50 -> 225; 100 -> 250; 150 -> 350; 200 -> 440; 500 -> 590; 1,000 -> 650; 2,236 -> 820;
//                               5,000 -> 1000; 20,000 -> 1135       (+-73 to +-97; classic at 1,000/5,000/20,000: 604/838/1000)
//        cooperative, nodes:    50 -> 90; 100 -> 115; 150 -> 200; 200 -> 270; 500 -> 450; 1,000 -> 540; 2,236 -> 735;
//                               5,000 -> 820; 20,000 -> 1000        (+-71 to +-97)
//      10,000 nodes were not measured for the styles (the steps 5,000 -> 20,000 are 135 and 180 Elo, below the limit of
//      point 5), 44,721 and above are classic by rule (profile-for-rating.ts).
//   4. ERROR-BUDGET RUNGS { nodes: 50, errorBudget: L }, per style (the chooser draws a loss budget b from an exponential law with
//      mean L points and spends it when b exceeds the style tolerance, concessions/chooser.ts). Rung id `e<L>`. The old
//      placeholder ladder L = 10, 20, 35, 55, 86 rated 163 / 113 / 63 / 13 / -37; measured it was 165 / -121 / -482 / -957 /
//      -1263 (+-177 to +-448), and against classic 50 nodes L = 35 scored 1 point in 40 games and L = 55 and 86 none, so they
//      were no steps. The new ladder has L = 3, 5, 8, 12, 16, 20, 25, 30, 35 (measured: about 20 Elo lost per point of L around L = 12 to 25,
//      about 25 to 35 beyond L = 30) plus 38, 40, 45, 50, 55, 60, 70 where a
//      neighbour step would be over 200 Elo. L = 86 (considerate only) and L = 100 were played and rated but are not in the
//      tables: they won no game against a node rung (classic L = 100 played none), so only their usable edges against L = 50
//      to 70 rate them, at -1325 to -1470 (+-178 to +-297); considerate e86 (+-233) and cooperative e100 (+-297) are above
//      UNCERTAIN_PM. The kept chain rungs e50 to e70 hang on neighbours too, so the chain alone does not separate them; the
//      measurement notes (scripts/web/measure-concessions.md) record no further reason. Classic style, kept L of the table (Elo, +-):
//        e70 -1155 (162, chain)  e60 -1085 (160, chain)  e55 -995 (160, chain)  e50 -955 (148, chain)  e45 -760 (140, chain)
//        e40 -610 (130, chain)   e35 -495 (116)  e30 -350 (103)  e25 -235 (96)  e20 -115 (87)  e16 -55 (84)  e12 35 (80)  e3 280 (84)
//      "chain": the rung has no usable edge (p in 0.03 to 0.97) against a node rung, classic or of its style, only against its neighbours
//      e<L'>; its rating hangs on the chain. Rungs of a style that are closer than 40 Elo to a kept rung are left out (classic e5,
//      e8, e38; considerate e3, e5; cooperative e3, e5, e8, e12, e16): they would only be near-duplicates. Considerate and
//      cooperative error rungs have their own ratings (e.g. e35: classic -495, considerate -570, cooperative -215), because
//      the style rule changes what the budget does. No rung has +-200 or more, so `uncertain` is false everywhere in this
//      version; the field exists for later tables (UNCERTAIN_PM).
//   5. THE TABLES. rungsOf(type, style): classic = point 1 + 2 + the classic rungs of points 3 and 4; considerate and
//      cooperative = their own measured list (point 3 and 4), from 50 nodes (and e70) up to 20,000 nodes. Adjacent rungs of one
//      table are at most 195 Elo apart (a test checks 200). On the scales other than 2p-adj-r4 NO style rungs were measured:
//      every style uses the classic table of that scale. On 3p the measured r4 weak rungs (nodes below 1,000 and the error
//      rungs) are moved by the difference of the 1,000-node ratings (+138) and flagged provisional. On 2p-adj-r5 only the
//      error-budget rungs are moved that way (+31 = 635 - 604; they were -120 before the 2026-12-19 fit) and flagged
//      provisional; the 50-node rung there is measured and is 285 Elo BELOW the r4 one (-210 against 75), so the moved
//      error rungs of r5 are probably rated too high by a similar amount and sit among the measured low rungs. Nobody has
//      measured the style tables or the error rungs on r5 yet; the readout says "rough" while they play.
//   6. Nearest rung: the one of the player's style table with the smallest |rating - rung rating|; a tie goes to the weaker
//      rung. Above the highest rung of a style (rating over 1135 considerate, over 1000 cooperative) the classic table serves
//      (nearestRung); that is how it was before the style tables. Below the lowest rung the lowest rung plays.
//      Rung ids stay valid across styles: `n<nodes>` / `e<L>` name node and error budget only, so a link
//      `l=rn5000&y=k` means cooperative at 5,000 nodes. Ids that exist only in some style tables of a game type are valid in
//      links (hasRungId, findRung). On 2p-adj-r4: n707, n10000, n44721, n100000, n500000 and e3 only in the classic table,
//      e8 and e10 only in the considerate one, e12 and e16 in classic and considerate, n150 and e38 in the two style tables.
//   7. Slider position: preset levels 0..4 are the node budgets NODE_LEVELS = 1000, 5000, 20000, 100000, 500000
//      (web/src/ui/Panels.tsx:15). The position is a function of the RATING and uses the classic table, so a considerate
//      rung rated 1000 sits where classic 20,000 nodes sit: the thumb shows strength, not the node budget. Between two
//      classical rungs the node budget is interpolated linearly in log(nodes) over the rating, then `levelPosition` of
//      web/src/skill/calibration.ts maps it to the slider: exactly 0..4 at the preset rungs, fractions between. Below
//      level 0 the position is negative: 50..1,000 nodes use the same log scale (50 nodes = ln(50/1000) / ln(5) = -1.86).
//      Below the 50-node rung (rating 75) the error-budget zone continues at one position unit per (rating of level 1 -
//      rating of level 0) Elo (r4: 838 - 604 = 234).
//
// ORIGIN, RATIONALE, LIMITS
//   Origin: plan "Phase 2" (rungs.ts, slider zone below level 1), "Phase 3/4" (measurement of the styles and the error-budget
//   rungs, 2026-12-19). Rationale: the rung set is small and fixed so that the C++ player pool (`players:jump:rows:nodes`) does
//   not grow; the staircase corrects a wrong table over the games, so a wrong rating costs speed, not the 50 %.
//   2p-adj-r5, 2026-12-19: the classic rungs are the measured ones of docs/elo.md (see point 1). The four lowest (50 to 500 nodes)
//   hang on a few edges and one or two links into the old ladder (after run 1 the single bridge 1,000 : 2,236; run 2 added
//   1,000 : 1,600 and two saturated links, docs/elo.md, section "Links into the old ladder"); with edges of score below 0.05 left out they move by +58 to +93 Elo and the intervals widen to +-216..248
//   (docs/elo.md, "Sensitivity"). No rung reaches the 200 Elo limit of `uncertain` (largest half-width 175), so none is flagged
//   by that rule; the doc and this text carry the caveat instead. Limits: only 2p-adj-r4 has measured style and weak rungs; the human proxy of the denial measurement was a classic
//   1,000-node engine, but the ratings here come from matches against classic engines only. The classic ratings carry the intervals of docs/elo.md
//   (+-86 to +-303 on the low rungs); the weak rungs inherit the +-116 of the 1,000-node anchor on top of their own +-. Every
//   rating changes with every search or evaluation change (RUNG_TABLE_VERSION must then be raised). This file does not know
//   which engine plays a rung; node budget, error budget and style are all it says.
import { levelPosition } from '../skill/calibration';
import type { PlayStyle } from '../concessions/profile';
import { playersOf, rowsOfType } from './game-type';
import type { GameType } from './game-type';

/** The preset node budgets of the slider (web/src/ui/Panels.tsx NODE_LEVELS); a test keeps this copy in step. */
export const PRESET_NODES = [1000, 5000, 20000, 100000, 500000] as const;

/** Rating gain assumed for 500,000 nodes over 100,000 where unrated (5-row gap 1455 - 1259). */
export const ASSUMED_LEVEL5_GAIN = 196;
/** Version of the tables; stored in the game record so old ratings can be recognised after a table change. */
export const RUNG_TABLE_VERSION = 3;
/** Rungs with a 95 % half-width above this many Elo carry `uncertain: true`. */
export const UNCERTAIN_PM = 200;

export type RungId = string;

export interface Rung {
  id: RungId;
  rating: number;
  nodes: number;
  /** 0 for rungs without error budget. */
  errorBudget: number;
  /** The style table this rung belongs to ('classic' for the classic table). */
  style: PlayStyle;
  /** True when the rating is not copied from docs/elo.md and not measured on this scale (assumed gaps, or measured on 2p-adj-r4 and moved to another scale). */
  provisional: boolean;
  /** True when the 95 % half-width `pm` of a measured rating is above UNCERTAIN_PM Elo. */
  uncertain: boolean;
  /** 95 % half-width of the measurement in Elo (sampling and tau, without the ladder's own uncertainty); null for docs/elo.md ratings. */
  pm: number | null;
  /** Where the rating comes from. */
  source: string;
}

type Scale = '2p-adj-r4' | '2p-adj-r5' | '3p-adj-r4';

/**
 * The classical 2p-adj-r5 ladder of 2026-12-19: [nodes, Elo rounded to 5, 95 % half-width], from docs/elo.md section "Extension 2026-12-19"
 * (refit of 64 edges, anchor 20,000 nodes = 1000; the unrounded values are in models/runs/elo-study/r5-low/r5-ladder.json).
 */
const R5_ELO: ReadonlyArray<readonly [number, number, number]> = [
  [50, -210, 175], [100, -175, 174], [200, 45, 161], [500, 320, 146], [1000, 635, 129], [2236, 785, 164], [5000, 920, 161],
  [10000, 990, 120], [20000, 1000, 0], [44721, 1135, 99], [100000, 1235, 116], [223607, 1335, 135], [500000, 1425, 142],
];

/** Rungs of 2p-adj-r5 derived by interpolation between two measured neighbours (header, point 2a): [nodes, neighbour below, neighbour above]. */
const R5_DERIVED: ReadonlyArray<readonly [number, number, number]> = [[316, 200, 500], [707, 500, 1000]];

/** The measured classical ratings: [nodes, rating] (r5: see R5_ELO). */
const MEASURED: Readonly<Record<Scale, ReadonlyArray<readonly [number, number]>>> = {
  '2p-adj-r4': [[1000, 604], [2236, 705], [5000, 838], [10000, 863], [20000, 1000], [44721, 1098], [100000, 1227]],
  '2p-adj-r5': R5_ELO.map(([nodes, rating]) => [nodes, rating] as const),
  '3p-adj-r4': [[1000, 742], [2236, 750], [5000, 784], [10000, 835], [20000, 1000], [44721, 1202], [100000, 1238]],
};

/** The section of docs/elo.md that holds the classical ratings of a scale. */
const ELO_SECTION: Readonly<Record<Scale, string>> = {
  '2p-adj-r4': '2p-adj-r4: two players, 4 rows',
  '2p-adj-r5': 'Extension 2026-12-19',
  '3p-adj-r4': '3p-adj-r4: three players, 4 rows',
};

/** [id, nodes, error budget L, Elo on 2p-adj-r4 rounded to 5, 95 % half-width, tied to the ladder by a direct edge (false: only through neighbouring error rungs)] */
type Weak = readonly [string, number, number, number, number, boolean];

/**
 * THE MEASURED RUNGS of 2p-adj-r4 (header, point 3), weakest first, one list per style table. The classic list holds the
 * rungs below 1000 nodes; the two style lists also hold their rungs at 1000 nodes and above. Taken from the fit of
 * scripts/web/measure-concessions.mts (result file: header, point 3); ratings are NOT interpolated.
 */
const WEAK_R4: Record<PlayStyle, readonly Weak[]> = {
  classic: [
    ['e70', 50, 70, -1155, 162, false],
    ['e60', 50, 60, -1085, 160, false],
    ['e55', 50, 55, -995, 160, false],
    ['e50', 50, 50, -955, 148, false],
    ['e45', 50, 45, -760, 140, false],
    ['e40', 50, 40, -610, 130, false],
    ['e35', 50, 35, -495, 116, true],
    ['e30', 50, 30, -350, 103, true],
    ['e25', 50, 25, -235, 96, true],
    ['e20', 50, 20, -115, 87, true],
    ['e16', 50, 16, -55, 84, true],
    ['e12', 50, 12, 35, 80, true],
    ['n50', 50, 0, 75, 64, true],
    ['n100', 100, 0, 95, 63, true],
    ['n200', 200, 0, 215, 61, true],
    ['e3', 50, 3, 280, 84, true],
    ['n500', 500, 0, 415, 60, true],
    ['n707', 707, 0, 540, 88, true],
  ],
  considerate: [
    ['e70', 50, 70, -1335, 175, false],
    ['e60', 50, 60, -1205, 168, false],
    ['e55', 50, 55, -1090, 161, false],
    ['e50', 50, 50, -1030, 157, false],
    ['e45', 50, 45, -885, 145, false],
    ['e40', 50, 40, -755, 139, false],
    ['e38', 50, 38, -690, 138, false],
    ['e35', 50, 35, -570, 125, true],
    ['e30', 50, 30, -445, 108, true],
    ['e25', 50, 25, -295, 101, true],
    ['e20', 50, 20, -185, 85, true],
    ['e16', 50, 16, -25, 80, true],
    ['e12', 50, 12, 85, 77, true],
    ['e10', 50, 10, 125, 75, true],
    ['e8', 50, 8, 170, 76, true],
    ['n50', 50, 0, 225, 73, true],
    ['n100', 100, 0, 250, 79, true],
    ['n150', 150, 0, 350, 86, true],
    ['n200', 200, 0, 440, 77, true],
    ['n500', 500, 0, 590, 75, true],
    ['n1000', 1000, 0, 650, 85, true],
    ['n2236', 2236, 0, 820, 97, true],
    ['n5000', 5000, 0, 1000, 95, true],
    ['n20000', 20000, 0, 1135, 87, true],
  ],
  cooperative: [
    ['e70', 50, 70, -895, 147, false],
    ['e60', 50, 60, -710, 136, false],
    ['e55', 50, 55, -610, 134, false],
    ['e50', 50, 50, -545, 118, true],
    ['e45', 50, 45, -420, 110, false],
    ['e40', 50, 40, -325, 101, true],
    ['e38', 50, 38, -260, 102, true],
    ['e35', 50, 35, -215, 83, true],
    ['e30', 50, 30, -120, 82, true],
    ['e25', 50, 25, -70, 79, true],
    ['e20', 50, 20, 45, 76, true],
    ['n50', 50, 0, 90, 71, true],
    ['n100', 100, 0, 115, 78, true],
    ['n150', 150, 0, 200, 83, true],
    ['n200', 200, 0, 270, 73, true],
    ['n500', 500, 0, 450, 75, true],
    ['n1000', 1000, 0, 540, 89, true],
    ['n2236', 2236, 0, 735, 97, true],
    ['n5000', 5000, 0, 820, 88, true],
    ['n20000', 20000, 0, 1000, 84, true],
  ],
};
const STYLES_AS_LISTED: readonly PlayStyle[] = ['classic', 'considerate', 'cooperative'];

/** The L values of the error-budget rungs of any style table, ascending. */
export const ERROR_BUDGET_LADDER: readonly number[] = [...new Set(STYLES_AS_LISTED.flatMap((s) => WEAK_R4[s].filter((w) => w[2] > 0).map((w) => w[2])))].sort((a, b) => a - b);

/** The measured scale whose table a game type uses (nominally when it is not that scale itself). */
export function scaleOf(type: GameType): Scale {
  if (playersOf(type) === 3) return '3p-adj-r4';
  return rowsOfType(type) === 5 ? '2p-adj-r5' : '2p-adj-r4';
}

const tableCache = new Map<string, readonly Rung[]>();

/** Rung of the measured weak end / style list. `shift` moves it to another scale (difference of the 1000-node ratings). */
function weakRung(w: Weak, style: PlayStyle, shift: number): Rung {
  const [id, nodes, errorBudget, elo, pm, direct] = w;
  const onR4 = shift === 0;
  return {
    id, nodes, errorBudget, style, rating: elo + shift, provisional: !onR4, uncertain: onR4 && pm > UNCERTAIN_PM, pm: onR4 ? pm : null,
    source: (onR4 ? '' : `2p-adj-r4 measurement moved by ${shift} Elo (difference of the 1000-node ratings); `) +
      `measure-concessions 2026-12-19, seed 7000, 40 games per pairing, ${direct ? 'tied to the ladder by a direct edge' : 'tied to the ladder through neighbouring error rungs only (chain)'}`,
  };
}

function buildTable(scale: Scale, style: PlayStyle): readonly Rung[] {
  const rungs: Rung[] = [];
  const r1000 = MEASURED[scale].find(([n]) => n === 1000)![1];
  const shift = r1000 - MEASURED['2p-adj-r4'].find(([n]) => n === 1000)![1];
  if (style === 'classic') {
    if (scale === '2p-adj-r5') {
      for (const [nodes, rating, pm] of R5_ELO) {
        rungs.push({
          id: `n${nodes}`, rating, nodes, errorBudget: 0, style, provisional: false, uncertain: pm > UNCERTAIN_PM, pm: pm === 0 ? null : pm,
          source: 'docs/elo.md, section "Extension 2026-12-19" (refit of 64 edges, anchor 20,000 nodes = 1000, rounded to 5 Elo)',
        });
      }
      for (const [nodes, below, above] of R5_DERIVED) {
        const lo = rungs.find((r) => r.nodes === below)!;
        const hi = rungs.find((r) => r.nodes === above)!;
        const t = (Math.log(nodes) - Math.log(lo.nodes)) / (Math.log(hi.nodes) - Math.log(lo.nodes));
        rungs.push({
          id: `n${nodes}`, rating: Math.round((lo.rating + t * (hi.rating - lo.rating)) / 5) * 5, nodes, errorBudget: 0, style, provisional: true, uncertain: false, pm: null,
          source: `derived: interpolated in log(nodes) between ${lo.nodes} and ${hi.nodes} nodes, not played (rungs.ts header, point 2a)`,
        });
      }
    } else {
      for (const [nodes, rating] of MEASURED[scale]) {
        rungs.push({ id: `n${nodes}`, rating, nodes, errorBudget: 0, style, provisional: false, uncertain: false, pm: null, source: `docs/elo.md, section "${ELO_SECTION[scale]}"` });
      }
      if (!rungs.some((r) => r.nodes === 500000)) {
        const top = rungs[rungs.length - 1]!;
        rungs.push({ id: 'n500000', rating: top.rating + ASSUMED_LEVEL5_GAIN, nodes: 500000, errorBudget: 0, style, provisional: true, uncertain: false, pm: null, source: `${top.source} + ${ASSUMED_LEVEL5_GAIN} (5-row gap)` });
      }
    }
  }
  // on 2p-adj-r5 the node rungs of the weak list are measured on r5 itself (above); only its error-budget rungs are moved over from r4
  for (const w of WEAK_R4[style]) if (scale !== '2p-adj-r5' || w[2] > 0) rungs.push(weakRung(w, style, shift));
  return rungs.sort((a, b) => a.rating - b.rating);
}

/**
 * All rungs of a game type in the table of `style`, weakest first. Only 2p-adj-r4 has style tables of its own; on every other
 * scale each style gets the classic table (nominally, see the header).
 */
export function rungsOf(type: GameType, style: PlayStyle = 'classic'): readonly Rung[] {
  const scale = scaleOf(type);
  const s: PlayStyle = scale === '2p-adj-r4' ? style : 'classic';
  const key = `${scale}|${s}`;
  let t = tableCache.get(key);
  if (!t) tableCache.set(key, (t = buildTable(scale, s)));
  return t;
}

const STYLE_ORDER: readonly PlayStyle[] = ['classic', 'considerate', 'cooperative'];

/** The rung with this id: from the table of `style`, else from the first table that has it (the id names node and error budget, which do not depend on the style). */
export function findRung(type: GameType, id: RungId, style: PlayStyle = 'classic'): Rung | undefined {
  for (const s of [style, ...STYLE_ORDER]) {
    const r = rungsOf(type, s).find((x) => x.id === id);
    if (r) return r;
  }
  return undefined;
}

/** True when some style table of the game type has a rung with this id (what a game link may name). */
export const hasRungId = (type: GameType, id: RungId): boolean => findRung(type, id) !== undefined;

export const weakestRung = (type: GameType): Rung => rungsOf(type)[0]!;
export const strongestRung = (type: GameType): Rung => rungsOf(type)[rungsOf(type).length - 1]!;

const nearestIn = (rungs: readonly Rung[], rating: number): Rung => {
  let best = rungs[0]!;
  for (const r of rungs) if (Math.abs(r.rating - rating) < Math.abs(best.rating - rating)) best = r;
  return best;
};

/**
 * The rung nearest to `rating` in the table of `style`; a tie goes to the weaker one. A rating above the highest rung of a style
 * table (below that, the style's own rungs) is served by the classic table. Below the lowest rung the lowest rung is taken.
 */
export function nearestRung(type: GameType, rating: number, style: PlayStyle = 'classic'): Rung {
  const own = rungsOf(type, style);
  if (style !== 'classic' && rating > own[own.length - 1]!.rating) return nearestIn(rungsOf(type), rating);
  return nearestIn(own, rating);
}

/** Rating of the classic rung with exactly `nodes` nodes and no error budget. Throws for a budget that is not a rung. */
export function ratingOfNodes(type: GameType, nodes: number): number {
  const r = rungsOf(type).find((x) => x.errorBudget === 0 && x.nodes === nodes);
  if (!r) throw new Error(`no rung with ${nodes} nodes`);
  return r.rating;
}

/** The preset ratings (levels 0..4) of a game type. */
export const presetRatings = (type: GameType): number[] => PRESET_NODES.map((n) => ratingOfNodes(type, n));

/** The classical rungs, weakest first (error-budget rungs left out). */
const classicRungs = (type: GameType): Rung[] => rungsOf(type).filter((r) => r.errorBudget === 0);

/** Rating for an arbitrary node budget: linear in log(nodes) between the classical rungs, clamped to them. Used for the start rating from a skill estimate. */
export function ratingForNodes(type: GameType, nodes: number): number {
  const c = classicRungs(type);
  const first = c[0]!;
  const last = c[c.length - 1]!;
  if (nodes <= first.nodes) return first.rating;
  if (nodes >= last.nodes) return last.rating;
  for (let i = 0; i + 1 < c.length; i++) {
    const a = c[i]!;
    const b = c[i + 1]!;
    if (nodes <= b.nodes) {
      const t = (Math.log(nodes) - Math.log(a.nodes)) / (Math.log(b.nodes) - Math.log(a.nodes));
      return a.rating + t * (b.rating - a.rating);
    }
  }
  return last.rating;
}

/**
 * Position of a rating on the slider: 0..4 at the preset rungs, fractional between, negative below level 0. A rating beyond the
 * table is clamped to it. Monotone in the rating.
 */
export function levelPositionOfRating(type: GameType, rating: number): number {
  const rungs = rungsOf(type);
  const lo = rungs[0]!.rating;
  const hi = rungs[rungs.length - 1]!.rating;
  const r = Math.min(hi, Math.max(lo, rating));
  const c = classicRungs(type);
  const first = c[0]!; // the 50-node rung
  if (r < first.rating) {
    // error-budget zone: continue at one position unit per (level-1 rating - level-0 rating)
    const [r0, r1] = presetRatings(type);
    return levelPosition(first.nodes, PRESET_NODES) - (first.rating - r) / (r1! - r0!);
  }
  let logNodes = Math.log(c[c.length - 1]!.nodes);
  for (let i = 0; i + 1 < c.length; i++) {
    const a = c[i]!;
    const b = c[i + 1]!;
    if (r <= b.rating) {
      const t = (r - a.rating) / (b.rating - a.rating);
      logNodes = Math.log(a.nodes) + t * (Math.log(b.nodes) - Math.log(a.nodes));
      break;
    }
  }
  return levelPosition(Math.exp(logNodes), PRESET_NODES);
}
