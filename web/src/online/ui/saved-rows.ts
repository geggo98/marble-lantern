/**
 * What a row of the list of finished games says, from the stored record: the result line, the end day, how long the game is kept and who it was with.
 *
 * Origin: UI spec, flow 12 (state 12.1, `saved.row.*`) and criterion 45; the game spec, "Retention of saved games" (90 days after the end, `SAVED_MAX_AGE_MS`); the gallery rows ("Grandma resigned", "You won",
 * "You left", "Neighbour won", "Ended today at 14:05", "Contact deleted").
 * Rationale: pure functions of the record, so that the row and its tests share no state with the store or the page. The winner of a game that ended on the board is read from its moves: the store keeps the reason `board`
 * and the moves, not the winner.
 * Limits: for a game of three people the result is the first rank (slice 7 words it fully); a game that ended on the board with neither a win nor the move limit ended because nobody could move (the engine decides
 * that, and the store does not keep it).
 */
import { initialOwners, applyMove, outcomeOf } from '../../game/board-state';
import { SAVED_MAX_AGE_MS } from '../contacts/store.ts';
import { decodeStoredMoves, gameMoveLimit, localSeatOfRecord } from '../contacts/records.ts';
import type { OnlineGameRecord } from '../game/types.ts';
import { variantOf } from './challenge-parts';
import { dayNumber } from './time';

export type RowResult = 'won_you' | 'won_contact' | 'opponent_resigned' | 'you_resigned' | 'left' | 'opponent_left' | 'desync' | 'local_error' | 'undone' | 'opponent_undid' | 'limit' | 'no_moves';

/** The moves of the record (the store keeps only records whose moves decode). */
const movesOf = (rec: OnlineGameRecord): number[] => decodeStoredMoves(rec.moves, gameMoveLimit(rec.variant, rec.players));
export const pliesOf = (rec: OnlineGameRecord): number => movesOf(rec).length;

export function resultOf(rec: OnlineGameRecord): RowResult {
  switch (rec.end?.reason) {
    case 'opponent-resigned':
      return 'opponent_resigned';
    case 'resigned':
      return 'you_resigned';
    case 'left':
      return 'left';
    case 'opponent-left':
      return 'opponent_left';
    case 'desync':
      return 'desync';
    case 'local-error':
      return 'local_error';
    case 'undone':
      return 'undone';
    case 'opponent-undid':
      return 'opponent_undid';
    default: {
      // `board`: who filled its goal, or the move limit, or (the engine knows it, the store does not) nobody could move
      const moves = movesOf(rec);
      const variant = { ...variantOf(rec.variant), players: rec.players };
      const owner = initialOwners(variant);
      for (const m of moves) applyMove(owner, m);
      const outcome = outcomeOf(owner, moves, variant);
      const local = localSeatOfRecord(rec);
      if (outcome?.kind === 'win') return outcome.winner === local ? 'won_you' : 'won_contact';
      if (outcome?.kind === 'ranking') return outcome.ranking[0] === local ? 'won_you' : 'won_contact';
      return outcome?.kind === 'move-limit' ? 'limit' : 'no_moves';
    }
  }
}

/** The end day against the day of `now`, in the time zone of the device: the day itself, the day before, or a date. */
export function endedDay(endAt: number, now: number, timeZone?: string): 'today' | 'yesterday' | 'date' {
  const away = dayNumber(endAt, timeZone) - dayNumber(now, timeZone);
  return away >= 0 ? 'today' : away === -1 ? 'yesterday' : 'date';
}

/** The game stays until 90 days after its end (the retention of the P5 spec; the store's sweep deletes it then). */
export const keptUntil = (rec: OnlineGameRecord): number => (rec.end?.at ?? rec.updatedAt) + SAVED_MAX_AGE_MS;

/** Who the game was with: the labels of the contact seats, in seat order. */
export const namesOf = (rec: OnlineGameRecord): string => rec.seats.flatMap((s) => (s.kind === 'contact' ? [s.label] : [])).join(', ');

/**
 * The name in the result line of a row. A game of three people that a co-player took back, resigned or left names the seat `end.by` (the record keeps it for this), not both contacts (gap G12 of the P6 spec);
 * every other row names the contacts, as `namesOf`. A record of an earlier build has no `by`: it falls back to the contacts.
 */
export function resultNameOf(rec: OnlineGameRecord): string {
  const named = rec.end?.reason === 'opponent-undid' || rec.end?.reason === 'opponent-resigned' || rec.end?.reason === 'opponent-left';
  const seat = named && rec.players === 3 && rec.end?.by !== undefined ? rec.seats[rec.end.by] : undefined;
  return seat?.kind === 'contact' ? seat.label : namesOf(rec);
}

/** A contact of the game was deleted with "Keep the games": its seat has no contact ID, only the label. */
export const contactGone = (rec: OnlineGameRecord): boolean => rec.seats.some((s) => s.kind === 'contact' && s.contactId === null);
