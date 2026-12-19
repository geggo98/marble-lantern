// The committed calibrations, one per house size, written by scripts/web/calibrate-skill.zsh --aggregate (--rows 5 for the second):
//   calibration.json     4 rows (10 pieces), no `rows` field (written before the 5-row table existed)
//   calibration.r5.json  5 rows (15 pieces), `"rows": 5`
//
// ORIGIN, RATIONALE, LIMITS
//   Origin: owner decision of 2026-12-19 to calibrate the 5-row game too (the default board of a fresh browser); the single
//   `CALIBRATION` constant became `calibrationFor(rows)`. Rationale: a loss in points means a different strength with 15 pieces
//   than with 10 (docs/web-ui.md, "Skill estimate"), so each size needs its own table. A file whose `rows` does not match the size
//   asked for is refused: serving the 4-row table as the 5-row one would be a silent wrong number. Limit: an invalid file yields
//   null (the caller treats the size as uncalibrated); the loader never throws.
import data4 from './calibration.json';
import data5 from './calibration.r5.json';
import type { Calibration } from './calibration';
import type { BoardRows } from '../game/variant';

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * `raw` as the calibration for `rows` house rows, or null when it is not one: wrong shape, a ladder that is empty, not ascending or
 * has a non-number, a `resolvedUpTo` that is no rung, or a `rows` field that names another size (an absent field means 4 rows).
 */
export function parseCalibration(raw: unknown, rows: BoardRows): Calibration | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const c = raw as Record<string, unknown>;
  if (c.v !== 1) return null;
  if ((c.rows === undefined ? 4 : c.rows) !== rows) return null;
  const st = c.statistic as Record<string, unknown> | undefined;
  if (!st || !isNum(st.cap) || typeof st.name !== 'string') return null;
  if (!isNum(c.analysisNodes) || !isNum(c.resolvedUpTo)) return null;
  if (!Array.isArray(c.ladder) || c.ladder.length < 2) return null;
  let prev = 0;
  for (const r of c.ladder as Record<string, unknown>[]) {
    if (typeof r !== 'object' || r === null) return null;
    if (![r.nodes, r.moves, r.games, r.stat, r.median, r.se, r.smoothed].every(isNum)) return null;
    if ((r.nodes as number) <= prev) return null;
    prev = r.nodes as number;
  }
  if (!(c.ladder as { nodes: number }[]).some((r) => r.nodes === c.resolvedUpTo)) return null;
  return raw as Calibration;
}

const cache = new Map<BoardRows, Calibration | null>();

/** The calibration of a house size, or null when there is none (then the size is uncalibrated). */
export function calibrationFor(rows: BoardRows): Calibration | null {
  if (!cache.has(rows)) cache.set(rows, parseCalibration(rows === 5 ? data5 : data4, rows));
  return cache.get(rows)!;
}
