// PROFILE FOR RATING: turns the rating of the staircase into the concrete engine setting for one game.
//
// WHAT IT DOES, IN PLAIN WORDS
//   Picks the nearest rung of the user's play style for a rating (rungs.ts: each style has its own measured table), takes node
//   budget and error budget from it, takes the play style from the user's
//   setting, and adds the "ladder gift" (the engine builds hop paths for the human) only for the very weakest players,
//   fading out fast as the rating rises. It also says where the thumb of the strength slider belongs.
//   The output is a `ConcessionProfile` (web/src/concessions/profile.ts), the only thing layer 3 hands to layer 2. This file
//   names no engine internals: no search, no evaluation, no chooser.
//
// THE RULES, WITH WORKED EXAMPLES (2p-adj-r4: weakest preset = level 1 = 1,000 nodes = rating 604)
//   mu(rating) = MU_MAX * clamp(1 - (rating - R0) / MU_FADE_ELO, 0, 1)      R0 = rating of the weakest preset
//        rating 604 or lower -> 15 points; 654 -> 15 * (1 - 50/100) = 7.5; 704 or higher -> 0.
//        mu is only used when the style is 'considerate' or 'cooperative'; the classic style never gets a gift.
//   Rungs above level 3 (more than CLASSIC_ABOVE_NODES = 20,000 nodes) always play style 'classic': the concession chooser
//        needs one analysis of all moves per move and is too slow there (plan "Phase 3" guessed about 1 s at 20,000 nodes;
//        measured on 2026-12-19: 677 ms per move at 20,000 nodes against 10 ms classic, on a loaded machine,
//        scripts/web/measure-concessions.md).
//        rating 1098 (44,721 nodes) -> style 'classic' whatever the user chose.
//   Error-budget rungs carry `errorBudget` L; the node budget there is 50.
//   The rung comes from the table of the chosen style: rating 604 with style considerate is the 500-node rung (rated 590), not
//   the 1,000-node one (650); with style classic it is 1,000 nodes (604). Above the highest rung of a style (rating over 1135
//   considerate, over 1000 cooperative) the classic table serves, see `nearestRung`.
//
// ORIGIN, RATIONALE, LIMITS
//   Origin: owner, 2026-12-19: "Leitern nur bei ganz schwachen Spielern, schnell abregeln". MU_MAX = 15 points per step
//   (half of the 30 points of one step) and MU_FADE_ELO = 100 are PROVISIONAL and untested: the measurement of 2026-12-19
//   (scripts/web/measure-concessions.md) played every engine with a ladder bonus of 0. The pure curve belongs to layer 2 (concessions/ladders.ts, written elsewhere); to stay independent this
//   file holds its own copy of the SCHEDULE (rating -> mu). If ladders.ts names a different curve, this schedule wins for the
//   profile: layer 2 only receives the number.
import type { ConcessionProfile, PlayStyle } from '../concessions/profile';
import { levelPositionOfRating, nearestRung, presetRatings } from './rungs';
import type { RungId } from './rungs';
import type { GameType } from './game-type';

/** PROVISIONAL: ladder bonus in points per step at or below the weakest preset rating. */
export const MU_MAX = 15;
/** Elo above the weakest preset rating at which the bonus has fallen to 0. */
export const MU_FADE_ELO = 100;
/** Above this node budget (level 3) the style is always classic. */
export const CLASSIC_ABOVE_NODES = 20000;

/** The ladder bonus for a rating of a game type. */
export function ladderBonusFor(type: GameType, rating: number): number {
  const r0 = presetRatings(type)[0]!;
  const t = 1 - (rating - r0) / MU_FADE_ELO;
  return MU_MAX * Math.min(1, Math.max(0, t));
}

export interface RatedProfile {
  profile: ConcessionProfile;
  rung: RungId;
  /** Slider position: 0..4 at the preset levels, fractional between, negative below level 0. */
  levelPosition: number;
}

/** The setting for one game at `rating`, in the play style the user chose. */
export function profileForRating(type: GameType, rating: number, style: PlayStyle): RatedProfile {
  const rung = nearestRung(type, rating, style);
  const high = rung.nodes > CLASSIC_ABOVE_NODES;
  const effective: PlayStyle = high ? 'classic' : style;
  return {
    profile: {
      style: effective,
      nodes: rung.nodes,
      errorBudget: rung.errorBudget,
      ladderBonus: effective === 'classic' ? 0 : ladderBonusFor(type, rating),
    },
    rung: rung.id,
    levelPosition: levelPositionOfRating(type, rating),
  };
}
