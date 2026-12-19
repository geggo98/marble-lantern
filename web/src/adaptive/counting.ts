// COUNTING RULES: which finished game moves the rating, and by how much.
//
// WHAT IT DOES, IN PLAIN WORDS
//   When a game ends (or is abandoned), `classifyResult` says whether it counts for the adaptive rating, what score the
//   human gets (1 = best, 0 = worst), and why. Games that tell nothing about the human's strength do not count: a demo, a
//   hot-seat game, a game where the engine was changed in the middle, and so on.
//
// THE RULES (plan "Phase 1", owner decision 2026-12-19). The first matching row decides, top to bottom.
//
//   | situation                                                         | counts | score (2 players)  |
//   |-------------------------------------------------------------------|--------|--------------------|
//   | demo (no human), hot seat, guest mode                              | no     | -                  |
//   | link-loaded game that came with moves                              | no     | -                  |
//   | sides swapped after move 1                                         | no     | -                  |
//   | strength or engine changed in the middle of the game               | no     | -                  |
//   | win / loss of the human                                            | yes    | 1 / 0              |
//   | draw, move limit, side without a move ("no-moves")                 | yes    | 0.5                |
//   | abandoned before ply 30                                            | no     | -                  |
//   | abandoned at ply >= 30, adjudication score >= +200 for the engine | yes    | 0 (loss)           |
//   | abandoned at ply >= 30, adjudication score <= -200                 | yes    | 1 (win)            |
//   | abandoned at ply >= 30, |score| < 200 or no score                  | no     | -                  |
//   | undo used, a guide on                                              | yes    | as above, FLAGGED  |
//
//   Adjudication unit: `adjudicationScore` is in search points from the point of view of the ENGINE (+ = engine ahead), the
//   unit of `Engine.analyse` (about 30 points per step); 200 points are about 7 steps. It is a plain number from the caller. A
//   race move has no search score (the race table decides), so the caller judges the position after it by a background analysis
//   at GUIDE_NODES (an ordinary search score without the race table; strength/manager.ts `watchRace`) and passes that score,
//   or null when there is none.
//   Worked example: ply 40, the last engine score is +230 -> the human is lost -> counts, score 0, flag `adjudicated`.
//   The same game at ply 29 -> not counted. At score +199 -> not counted. At -200 -> counts as a win (score 1).
//
//   Three players, one human against two engines (target 1/3, game-type.ts):
//     first-winner rules : win = 1, any other result = 0 (a draw/move limit/no-moves scores the TARGET 1/3: no information)
//     full ranking       : rank 1 -> 2/3, rank 2 -> 1/3, rank 3 -> 0   (S = (3 - rank) / 3)
//   Derivation: the update rule is r += K (S - target). The expectation of S at equal strength must equal the target, or
//   the staircase would drift. First-winner: P(win) = 1/3 = target. Full ranking: every rank has probability 1/3, so the
//   mean of the scores is (2/3 + 1/3 + 0) / 3 = 1/3 = target. (The mapping rank 1 -> 1, 2 -> 0.5, 3 -> 0 has mean 0.5 and
//   would push every player up; it is NOT used.) Abandoned three-player games never count: with two engines an engine
//   score does not say who of the three wins.
//
//   One result per game id: the controller keeps the recent ids and ignores a repeat (controller.ts `applyResult`).
//
// ORIGIN, RATIONALE, LIMITS
//   Origin: owner decision of 2026-12-19 ("Zählregeln wie von Fable empfohlen"). Rationale: draws are no information, so
//   they score the neutral value; abandoned games would otherwise let a player dodge every lost game by leaving; undo and
//   guides help the player, but excluding them would leave almost nobody to count, so they count and are marked.
//   Limits: the threshold 200 and the ply 30 are the plan's values, unmeasured. A seat swap or engine change that the UI
//   forbids anyway is still checked here, because a record may come from an older version.
import type { Outcome } from '../game/board-state';
import { isFullRanking, playersOf, targetWinRate } from './game-type';
import type { GameType } from './game-type';

/**
 * How the game ended: a real outcome of a game against engines, or `abandoned` (the player left without finishing). The outcomes `resigned`
 * and `stopped` exist only in online games, which are never rated.
 */
export type GameEnd = Exclude<Outcome, { kind: 'resigned' } | { kind: 'stopped' }> | { kind: 'abandoned' };

/** An abandoned game counts only from this ply on (inclusive). */
export const ADJUDICATION_MIN_PLIES = 30;
/** Engine score (points) at which an abandoned game is decided: >= +200 loss for the human, <= -200 win. */
export const ADJUDICATION_THRESHOLD = 200;

export interface CountingInput {
  type: GameType;
  end: GameEnd;
  /** The seat of the one human (0 moves first). */
  humanSeat: number;
  /** Plies played when the game ended. */
  plies: number;
  /** Score of the last engine move, from the engine's point of view (for a race move: the analysis of the position after it); null when there is none. Only used for abandoned games. */
  adjudicationScore: number | null;
  demo: boolean;
  hotSeat: boolean;
  guest: boolean;
  /** The game was loaded from a link that carried moves. */
  loadedWithMoves: boolean;
  /** The human's side was swapped after move 1. */
  sideSwapped: boolean;
  /** The strength or the engine was changed during the game. */
  changedMidGame: boolean;
  /** Number of undos used. */
  undos: number;
  /** Guide level that was on during the game; 0 = none. */
  guideLevel: number;
}

export interface ResultFlags {
  undo: boolean;
  guide: boolean;
  adjudicated: boolean;
}

export interface Classification {
  counts: boolean;
  /** 0..1; for three players one of 0, 1/3, 2/3, 1. Meaningless when `counts` is false (then 0). */
  score: number;
  reason: string;
  flags: ResultFlags;
}

const no = (reason: string, flags: ResultFlags): Classification => ({ counts: false, score: 0, reason, flags });

/** Classifies a finished or abandoned game. See the header for the rows. */
export function classifyResult(input: CountingInput): Classification {
  const flags: ResultFlags = { undo: input.undos > 0, guide: input.guideLevel > 0, adjudicated: false };
  if (input.demo) return no('demo: no human plays', flags);
  if (input.hotSeat) return no('hot seat: two humans share the device', flags);
  if (input.guest) return no('guest mode: the rating is frozen', flags);
  if (input.loadedWithMoves) return no('game loaded from a link with moves', flags);
  if (input.sideSwapped) return no('sides swapped after move 1', flags);
  if (input.changedMidGame) return no('strength or engine changed during the game', flags);

  const players = playersOf(input.type);
  const target = targetWinRate(input.type);
  const end = input.end;

  switch (end.kind) {
    case 'win': {
      const won = end.winner === input.humanSeat;
      return { counts: true, score: won ? 1 : 0, reason: won ? 'win' : 'loss', flags };
    }
    case 'ranking': {
      const rank = end.ranking.indexOf(input.humanSeat as 0 | 1 | 2) + 1; // 1..3; 0 + 1 would mean "not in the list"
      if (rank < 1) return no('human seat not in the ranking', flags);
      if (players === 3 && !isFullRanking(input.type)) return { counts: true, score: rank === 1 ? 1 : 0, reason: `rank ${rank}`, flags };
      return { counts: true, score: (3 - rank) / 3, reason: `rank ${rank} (${end.reason})`, flags };
    }
    case 'draw':
    case 'move-limit':
    case 'no-moves':
      // two players: 0.5; three players: the target 1/3 (no information)
      return { counts: true, score: target, reason: end.kind, flags };
    case 'abandoned': {
      if (players === 3) return no('abandoned three-player game: an engine score does not say who wins', flags);
      if (input.plies < ADJUDICATION_MIN_PLIES) return no(`abandoned before ply ${ADJUDICATION_MIN_PLIES}`, flags);
      const s = input.adjudicationScore;
      if (s === null || !Number.isFinite(s)) return no('abandoned without an engine score', flags);
      const adjudicated = { ...flags, adjudicated: true };
      if (s >= ADJUDICATION_THRESHOLD) return { counts: true, score: 0, reason: 'abandoned, adjudicated as a loss', flags: adjudicated };
      if (s <= -ADJUDICATION_THRESHOLD) return { counts: true, score: 1, reason: 'abandoned, adjudicated as a win', flags: adjudicated };
      return no(`abandoned, score within +-${ADJUDICATION_THRESHOLD}: undecided`, flags);
    }
  }
}
