// The skill estimate per game variant (docs/web-ui.md, "Skill estimate" and "Game variants").
//
// The calibrations (calibration.json for 4 rows, calibration.r5.json for 5 rows, chosen by calibrationFor in data.ts) were fitted on
// two-player games with the adjacent jump rule and closed corners. Three players have no analysis, so no skill estimate exists.
// For the long hop and the open or pass-through corners (two players) the analysis works, but the node budget that matches a loss
// statistic was never measured for those rules: the estimate uses the table of the house size for lack of a better one and says
// so with `calibrated: false`. The same holds when the table of a size is missing or invalid (calibration null): the 4-row table
// serves and the estimate is flagged. A table of another house size than the game's is never called calibrated.
import { estimateSkill } from './calibration';
import type { Calibration, SkillEstimate } from './calibration';
import { calibrationFor } from './data';
import { MIN_MOVES } from './stats';
import { campsOf, rowsOf } from '../game/variant';
import type { Variant } from '../game/variant';

export type VariantEstimate = SkillEstimate & {
  /** True when the calibration was measured for this variant. False for the long hop: the numbers are a rough guide only. */
  calibrated: boolean;
};

/** Moves are measured and an estimate is offered: two players. */
export const skillEnabled = (variant: Variant): boolean => variant.players === 2;

/** The calibration was measured for this variant: two players with the adjacent jump rule and closed foreign corners, on 4 rows (10 pieces) or 5 rows (15 pieces). */
export const skillCalibrated = (variant: Variant): boolean => variant.players === 2 && variant.jump === 'adjacent' && campsOf(variant) === 'closed';

/**
 * The estimate from the losses of `variant`, or null for a variant without skill measurement (three players). `calibration` is the
 * table of the variant's house size (`calibrationFor(rowsOf(variant))`); null means there is none, then the 4-row table serves,
 * flagged as not calibrated.
 */
export function estimateForVariant(losses: readonly number[], calibration: Calibration | null, variant: Variant): VariantEstimate | null {
  if (!skillEnabled(variant)) return null;
  const table = calibration ?? calibrationFor(4);
  if (!table) return { enough: false, n: losses.length, needed: MIN_MOVES, calibrated: false };
  const own = calibration !== null && (calibration.rows ?? 4) === rowsOf(variant);
  return { ...estimateSkill(losses, table), calibrated: skillCalibrated(variant) && own };
}
