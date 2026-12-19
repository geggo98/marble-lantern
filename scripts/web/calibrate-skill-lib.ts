// The pure parts of scripts/web/calibrate-skill.mts (flags, file names, the ladder from unit files, the random-mover figure), kept apart so
// that web/tooling/calibrate-skill.test.ts can test them without an engine. No engine, no file access.
import { isotonicNonIncreasing, ladderViolations, resolvedTop } from '../../web/src/skill/calibration';
import type { LadderRung } from '../../web/src/skill/calibration';
import { cappedLoss, lossStat } from '../../web/src/skill/stats';
import { DEFAULT_VARIANT, withRows } from '../../web/src/game/variant';
import type { BoardRows, Variant } from '../../web/src/game/variant';

/** `--rows`: 4 or 5; null for anything else (including "4.0" and ""). */
export function parseRows(text: string): BoardRows | null {
  return text === '4' ? 4 : text === '5' ? 5 : null;
}

/** The game that is calibrated: two players, adjacent jumps, closed corners, `rows` rows. For 4 rows it equals DEFAULT_VARIANT. */
export function variantForRows(rows: BoardRows): Variant {
  return withRows({ ...DEFAULT_VARIANT }, rows);
}

/** One finished (budget, game) of the ladder. 4 rows keeps the name of the first calibration; other sizes carry the rows in the name. */
export function unitName(rows: BoardRows, nodes: number, game: number): string {
  return rows === 4 ? `r${nodes}-g${game}.json` : `rows${rows}-r${nodes}-g${game}.json`;
}

/** The files of a work directory that are ladder units of this board size (and no other size). */
export function unitPattern(rows: BoardRows): RegExp {
  return rows === 4 ? /^r\d+-g\d+\.json$/ : new RegExp(`^rows${rows}-r\\d+-g\\d+\\.json$`);
}

/** One finished game of the random-mover measurement. */
export function randomUnitName(rows: BoardRows, game: number): string {
  return `rm-rows${rows}-g${game}.json`;
}

export function randomUnitPattern(rows: BoardRows): RegExp {
  return new RegExp(`^rm-rows${rows}-g\\d+\\.json$`);
}

/** `--shard i/n` (0 <= i < n): this process does every n-th unit of the todo list, starting at i. Null for a bad value. */
export function parseShard(text: string): { index: number; count: number } | null {
  const m = /^(\d+)\/(\d+)$/.exec(text);
  if (!m) return null;
  const index = Number(m[1]);
  const count = Number(m[2]);
  return count >= 1 && index < count ? { index, count } : null;
}

/** The units of shard `index` of `count`: positions index, index + count, ... of the list. The shards together cover the list once. */
export function shardOf<T>(todo: readonly T[], index: number, count: number): T[] {
  return todo.filter((_, i) => i % count === index);
}

/** What one unit file holds that the aggregation needs. `moves` is flattened [ply, loss, ply, loss, ...]. */
export interface UnitLike {
  nodes: number;
  moves: number[];
}

export interface RawRung {
  nodes: number;
  games: number;
  moves: number;
  stat: number;
  median: number;
  se: number;
}

/**
 * The raw ladder: per budget (ascending) the statistic of stats.ts over the losses of all its units, and the standard error from the spread of the
 * capped losses (the moves of one game are not independent, so it is optimistic). `only` restricts the budgets; null keeps all.
 */
export function rawLadder(units: readonly UnitLike[], only: readonly number[] | null): RawRung[] {
  const byRung = new Map<number, UnitLike[]>();
  for (const u of units) if (only === null || only.includes(u.nodes)) byRung.set(u.nodes, [...(byRung.get(u.nodes) ?? []), u]);
  const nodesList = [...byRung.keys()].sort((a, b) => a - b);
  return nodesList.map((nodes) => {
    const us = byRung.get(nodes)!;
    const losses = us.flatMap((u) => u.moves.filter((_, i) => i % 2 === 1));
    const s = lossStat(losses)!;
    const variance = losses.reduce((a, l) => a + (cappedLoss(l) - s.mean) ** 2, 0) / Math.max(1, s.n - 1);
    return { nodes, games: us.length, moves: s.n, stat: s.mean, median: s.median, se: Math.sqrt(variance / s.n) };
  });
}

export const round2 = (x: number): number => Math.round(x * 100) / 100;

export interface Ladder {
  ladder: LadderRung[];
  violations: number;
  resolvedUpTo: number;
  nodes: number[];
}

/** The smoothed ladder as calibration.json stores it: isotonic fit weighted by the number of moves, two decimals, `resolvedUpTo`. */
export function buildLadder(raw: readonly RawRung[]): Ladder {
  const smoothed = isotonicNonIncreasing(raw.map((r) => r.stat), raw.map((r) => r.moves));
  const ladder: LadderRung[] = raw.map((r, i) => ({
    nodes: r.nodes, moves: r.moves, games: r.games, stat: round2(r.stat), median: round2(r.median), se: round2(r.se), smoothed: round2(smoothed[i]!),
  }));
  const nodes = raw.map((r) => r.nodes);
  return {
    ladder,
    violations: ladderViolations(raw.map((r) => r.stat)),
    resolvedUpTo: resolvedTop(nodes, smoothed, raw.map((r) => r.se)),
    nodes,
  };
}

/** The figure of a random mover: mean of the capped losses of all its moves, median, standard error (moves treated as independent), count. */
export function randomMoverStat(losses: readonly number[]): { moves: number; stat: number; median: number; se: number } | null {
  const s = lossStat(losses);
  if (!s) return null;
  const variance = losses.reduce((a, l) => a + (cappedLoss(l) - s.mean) ** 2, 0) / Math.max(1, s.n - 1);
  return { moves: s.n, stat: s.mean, median: s.median, se: Math.sqrt(variance / s.n) };
}

/** The distinct values of a list, ascending, as a number when there is one and as an array of numbers when there are several (never a joined string). */
export function oneOrMany(values: readonly number[]): number | number[] {
  const distinct = [...new Set(values)].sort((a, b) => a - b);
  return distinct.length === 1 ? distinct[0]! : distinct;
}

export interface Rise {
  from: number;
  to: number;
  /** Increase of the raw statistic from `from` to `to` (points, positive). */
  diff: number;
  /** The increase in standard errors of the difference, sqrt(se_from^2 + se_to^2); the moves of a game are not independent, so this is optimistic. */
  z: number;
}

/** The neighbouring pair of the raw ladder whose statistic rises most with the budget (in points), or null if the raw ladder never rises. */
export function largestRise(raw: readonly RawRung[]): Rise | null {
  let best: Rise | null = null;
  for (let i = 1; i < raw.length; i++) {
    const diff = raw[i]!.stat - raw[i - 1]!.stat;
    if (diff > 0 && (best === null || diff > best.diff)) {
      best = { from: raw[i - 1]!.nodes, to: raw[i]!.nodes, diff, z: diff / Math.hypot(raw[i - 1]!.se, raw[i]!.se) };
    }
  }
  return best;
}
