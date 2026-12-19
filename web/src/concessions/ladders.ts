// Ladders: reward a move that gives the human a longer hop chain.
//
// WHAT IT DOES. A "ladder" is a row of pieces that lets the opponent hop far in one move. A very weak human learns to
// build ladders only if the engine's pieces sometimes make them: this term adds a bonus for each step by which a
// move lengthens the human's best hop.
//
// FORMULA (applied in chooser.ts). utility_i = score_i - LAMBDA * D_i + mu * G_i, with G_i the gifted steps
// (hop-metrics.ts) and mu the ladder bonus of the profile in points per step. Here: ladderTerm(mu, G) = mu * G.
//
// EXAMPLE. Two moves with scores 100 and 90 within the tolerance, G = 0 and G = 2, mu = 10: utilities 100 and 90 + 20 = 110;
// the gifting move is played. With mu = 0 the first move is played.
//
// ORIGIN, RATIONALE, LIMITS. PROVISIONAL. The idea is from the plan "adaptive mode" (term mu * G, "Kernidee"): below the weakest
// preset the engine may hand out ladders. Which mu is used at which rating is NOT decided here: the schedule
// "only at the very bottom, fade out within about 100 Elo" lives in layer 3 (web/src/adaptive/profile-for-rating.ts)
// and arrives as ConcessionProfile.ladderBonus. Risk: too much gifting looks like "letting the human win"; the bonus is
// bounded by the tolerance delta of the style, since only allowed moves compete, so it never gives up a win or more
// than delta (or the drawn error budget) of search score.

/** The score term mu * G in points. mu >= 0 is the bonus per gifted step, gifted >= 0 the gifted steps. */
export function ladderTerm(mu: number, gifted: number): number {
  return mu * gifted;
}
