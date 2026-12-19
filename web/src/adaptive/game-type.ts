// GAME TYPE: the key under which a rating is kept, and the win rate the adaptive mode aims at.
//
// WHAT IT DOES, IN PLAIN WORDS
//   Every combination of player count, jump rule and house size is a different game with its own strength scale
//   (docs/elo.md, "Terms": `2p-adj-r4`, `2p-adj-r5`, `3p-adj-r4`). A rating earned on one must never be used on another.
//   This file turns a game `Variant` into that key, says which win rate counts as "balanced", and says whether the
//   strength tables of the type were measured.
//
// THE RULE, WITH A WORKED EXAMPLE
//   key    = `<players>p-<adj|long>-r<rows>` plus suffixes `-pass` / `-open` (foreign corners) and `-full` (full ranking)
//            Variant { players: 2, jump: 'adjacent' }                 -> '2p-adj-r4'
//            Variant { players: 3, jump: 'long', rows: 5 }            -> '3p-long-r5'
//            Variant { players: 3, jump: 'adjacent', ranking: 'full'} -> '3p-adj-r4-full'
//   target = 1/2 with two players; 1/3 with three players and one human (the human plays against two engines and wins one
//            game in three when all are equally strong: docs/elo.md, section "The rating model", Luce model).
//
// ORIGIN, RATIONALE, LIMITS
//   Origin: plan "Adaptiver Modus", owner decisions of 2026-12-19 (everything included: 3 players, long hop, 5 rows).
//   Rationale: the field names are those of `Variant` (web/src/game/variant.ts), nothing is invented, so a new field of the
//   variant shows up here as a compile-time reminder only if it is added to `gameTypeOf` on purpose.
//   Limit: only `2p-adj-r4` and `2p-adj-r5` have a calibrated ladder (web/src/skill/estimate.ts, `skillCalibrated`: two
//   players, adjacent jumps, closed corners, 4 or 5 rows; r5 since 2026-12-19, owner decision, measured in docs/elo.md section
//   "Extension 2026-12-19"). Every other key works, but its numbers are flagged "uncalibrated"; the staircase
//   (controller.ts) corrects the error over the games, so this is a weaker start, not a wrong result. Calibrated does not mean
//   every rung is measured: rungs.ts flags the assumed ones `provisional` and the readout calls them "rough".
import { campsOf, rankingOf, rowsOf } from '../game/variant';
import type { Variant } from '../game/variant';

/** The key of a rating scale, e.g. '2p-adj-r4'. See the header for the format. */
export type GameType = string;

/** The key of `variant`. */
export function gameTypeOf(variant: Variant): GameType {
  const camps = campsOf(variant);
  const parts = [`${variant.players}p`, variant.jump === 'long' ? 'long' : 'adj', `r${rowsOf(variant)}`];
  if (camps === 'pass-through') parts.push('pass');
  if (camps === 'open') parts.push('open');
  if (rankingOf(variant) === 'full' && variant.players === 3) parts.push('full');
  return parts.join('-');
}

/** The number of players in the key; 2 for anything that does not start with `3p`. */
export function playersOf(type: GameType): 2 | 3 {
  return type.startsWith('3p') ? 3 : 2;
}

/** The house size in the key: 5 when the key has the part `r5`, else 4. */
export function rowsOfType(type: GameType): 4 | 5 {
  return type.split('-').includes('r5') ? 5 : 4;
}

/** True for the keys of a game that ranks all three seats (`-full`). */
export function isFullRanking(type: GameType): boolean {
  return type.split('-').includes('full');
}

/**
 * The win rate (expected score) of a human at equal strength, which the staircase aims at: 0.5 for two players, 1/3 for three
 * players with one human against two engines.
 */
export function targetWinRate(type: GameType): number {
  return playersOf(type) === 3 ? 1 / 3 : 0.5;
}

/** True only for the ladders that were measured: two players, adjacent jumps, closed corners, 4 or 5 rows. */
export function isCalibrated(type: GameType): boolean {
  return type === '2p-adj-r4' || type === '2p-adj-r5';
}
