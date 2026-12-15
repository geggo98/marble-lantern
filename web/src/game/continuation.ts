/**
 * Continuing a position: the pure side of "Continue this game?" (docs/plans/2026-12-10-online-game.spec.md, "Game URL and continuing
 * a position"; owner decisions R4 and R5 of 2026-12-10). A continuation starts a new game from the first k moves of a source: the game on
 * the board, a saved online game or a game link. The player chooses the seats: against the engine as either side, two players on one device,
 * or a challenge to a contact. The source stays unchanged: every function here only reads it and returns new values.
 *
 * Rationale: the same answers serve the local game, the list of saved games and the challenge, so no screen decides them on its own. The
 * dialog and the controller calls belong to the app shell.
 * Limits: whether a position has an outcome is read from the board (a win or the move limit). A position in which the side to move has no
 * legal move needs the engine and is not detected here, and neither is a history that no piece can play (it counts as having no outcome); `controller.loadGame` and the engine's `legalMoves` still check the moves.
 */
import { formatGameFragment, formatOnlineFragment } from '../app/game-url';
import type { GameLink } from '../app/game-url';
import { applyMove, initialOwners, outcomeOf, sideToMove } from './board-state';
import type { Side } from './board-state';
import { humanVsEngine, hotSeat, withBoardRows, withForeignCamps } from './setup';
import type { GameSetup } from './setup';
import { campsOf, rowsOf } from './variant';
import type { BoardRows, ForeignCamps, JumpRule, Variant } from './variant';

/** A position to continue: the moves from the start position and the variant of the game, of two or three players. */
export interface PositionSource {
  moves: readonly number[];
  variant: Variant;
}

export type ContinueAs =
  /** The person plays `side` against the engine, which plays the other side. */
  | { kind: 'engine'; side: Side; level: number }
  | { kind: 'hot-seat' }
  /** A challenge to a contact; the person is the host and plays `side`. */
  | { kind: 'challenge'; side: Side };

export interface ChallengeOffer {
  variant: { jump: JumpRule; rows: BoardRows; camps: ForeignCamps };
  hostSeat: Side;
  /** The start position: [] for a new game (k = 0), the first k moves otherwise. */
  start: number[];
}

export type Continuation =
  /** A new local game: `controller.loadGame(moves, { seats, variant })` with the setup's seats, and a new history entry with `fragment`. */
  | { kind: 'local'; setup: GameSetup; moves: number[]; fragment: string }
  | { kind: 'challenge'; offer: ChallengeOffer };

/** The seatings of a continuation, and its challenge offer, are for two players; three players continue only through the dialog's step control (P6). */
function requireTwoPlayers(source: PositionSource): void {
  if (source.variant.players !== 2) throw new RangeError('only a game of two players can be continued here');
}

/** Whether the position after the first `ply` moves is over by the rules of the board: a win or the move limit. */
export function positionHasOutcome(source: PositionSource, ply: number): boolean {
  const moves = source.moves.slice(0, ply);
  const owner = initialOwners(source.variant);
  try {
    for (const m of moves) applyMove(owner, m);
  } catch (e) {
    if (e instanceof RangeError) return false; // a move that no piece can make: the engine's check of the history rejects it when the game loads
    throw e;
  }
  return outcomeOf(owner, moves, source.variant) !== null;
}

/** The plies the player may choose, from 0 to the length of the history; a position with an outcome cannot be chosen. */
export function choosablePlies(source: PositionSource): number[] {
  const out: number[] = [];
  for (let k = 0; k <= source.moves.length; k++) if (!positionHasOutcome(source, k)) out.push(k);
  return out;
}

/** The default start ply: the length of the history, or one less when that position has an outcome. */
export function defaultStartPly(source: PositionSource): number {
  const n = source.moves.length;
  return n > 0 && positionHasOutcome(source, n) ? n - 1 : n;
}

/** The side to move after `ply` moves of a game of two players (three players: `ply % 3`, not a `Side`). */
export const sideToMoveAt = (ply: number): Side => sideToMove(ply);

/**
 * The game from the first `ply` moves of the source, with the seats of `as`. Throws RangeError for a ply that cannot be chosen or a source
 * that is not a game of two players. The source is not changed.
 */
export function continueFrom(source: PositionSource, ply: number, as: ContinueAs): Continuation {
  requireTwoPlayers(source);
  if (!Number.isInteger(ply) || ply < 0 || ply > source.moves.length) throw new RangeError(`ply ${ply} is outside 0 to ${source.moves.length}`);
  if (positionHasOutcome(source, ply)) throw new RangeError(`the position after ${ply} moves has an outcome`);
  const moves = source.moves.slice(0, ply);
  const { variant } = source;
  switch (as.kind) {
    case 'engine': {
      const setup = withBoardRows(withForeignCamps(humanVsEngine(as.side, as.level, variant.jump), campsOf(variant)), rowsOf(variant));
      const link: GameLink = { moves, humanSide: as.side, level: as.level, variant };
      return { kind: 'local', setup, moves, fragment: formatGameFragment(link) };
    }
    case 'hot-seat':
      return { kind: 'local', setup: hotSeat(variant), moves, fragment: formatOnlineFragment({ moves, variant }) };
    case 'challenge':
      return { kind: 'challenge', offer: { variant: { jump: variant.jump, rows: rowsOf(variant), camps: campsOf(variant) }, hostSeat: as.side, start: moves } };
  }
}

/** The address of the position after the first `ply` moves, for a new tab: moves and variant only ("From a live game"). */
export function addressAt(source: PositionSource, ply: number): string {
  if (!Number.isInteger(ply) || ply < 0 || ply > source.moves.length) throw new RangeError(`ply ${ply} is outside 0 to ${source.moves.length}`);
  return formatOnlineFragment({ moves: source.moves.slice(0, ply), variant: source.variant });
}

export type ContinueOption = { kind: 'engine'; side: Side } | { kind: 'hot-seat' } | { kind: 'challenge' };

export interface ContinueDecision {
  /** `dialog`: open "Continue this game?"; `at-once`: continue the link as before, without asking. */
  opens: 'dialog' | 'at-once';
  source: PositionSource | null;
  /** The plies to choose from and the default; empty and 0 when `source` is null. */
  plies: number[];
  defaultPly: number;
  /** The seatings that the dialog offers; "Challenge a contact" only while the online mode is on. */
  options: ContinueOption[];
}

/**
 * What opening a game link does. A link of two players always opens the dialog, with or without `h` and in every variant (owner decision R4:
 * opening a link asks how to continue; docs/web-ui.md, "From a game link"). A link of three players that names its seats (`s`) continues at
 * once; one without `s`, the address of an online game of three (docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Part E",
 * criterion 21), opens the dialog like a two-player link without `h`. Its seatings: only "Challenge a contact" while the online mode is on;
 * the seatings against the engine of the dialog are two-player ones, and the spec fixes none for three players (P6).
 */
export function decideContinuation(link: GameLink, ctx: { online: boolean }): ContinueDecision {
  const variant = link.variant ?? { jump: 'adjacent' as const, players: 2 as const };
  if (variant.players === 3 && link.seats !== undefined) return { opens: 'at-once', source: null, plies: [], defaultPly: 0, options: [] };
  const source: PositionSource = { moves: link.moves, variant };
  const options: ContinueOption[] = variant.players === 2 ? [{ kind: 'engine', side: 0 }, { kind: 'engine', side: 1 }, { kind: 'hot-seat' }] : [];
  if (ctx.online) options.push({ kind: 'challenge' });
  return { opens: 'dialog', source, plies: choosablePlies(source), defaultPly: defaultStartPly(source), options };
}
