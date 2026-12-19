/**
 * What a row of the finished games says (UI spec, flow 12, states 12.1; criterion 45 and the rule "Kept until `end.at + SAVED_MAX_AGE_MS`").
 * Oracle: the gallery rows of state 12.1 ("Grandma resigned", "You won", "You left", "Neighbour won", "Ended today at 14:05", "Contact deleted"), the game spec, "Retention of saved games" (90 days after the end = 7,776,000,000 ms)
 * and the rules of the board: the winner of a game that ended on the board is the side that filled its goal (`wonGame2()` is a legal game of 119 plies that side 0 wins). Dates and days are those of the
 * time zone of the device (UI spec, "Texts and languages", rule 6); the zones below are fixed in the test.
 * Contribution: every branch of `saved-rows.ts`.
 */
import { describe, expect, it } from 'vitest';
import { encodeMoves } from '../../app/game-url';
import { wonGame2 } from '../../engines/testing/won-game';
import type { OnlineGameRecord } from '../game/types.ts';
import { contactGone, endedDay, keptUntil, namesOf, pliesOf, resultNameOf, resultOf } from './saved-rows';
import { startMoves } from './testing/start-moves';

const DAY = 86_400_000;
const won = wonGame2(); // 119 plies, side 0 wins
const OK = 'MARKERID'.padEnd(43, 'x');
type Seat = OnlineGameRecord['seats'][number];
const LOCAL: Seat = { kind: 'local' };
const contact = (label: string, id: string | null = OK): Seat => ({ kind: 'contact', contactId: id, label });

function record(over: Partial<OnlineGameRecord> = {}): OnlineGameRecord {
  const moves = over.moves ?? encodeMoves(won.history);
  return {
    id: 'AAAAAAAAAAAAAAAAAAAAAA', role: 'host', players: 2, hostSeat: 0, seats: [LOCAL, contact('Grandma')], contactIds: [OK], variant: { jump: 'adjacent', rows: 4, camps: 'closed' },
    kind: 'new', startPly: 0, moves, help: '', pendingHelp: 0, status: 'over', end: { reason: 'board', at: 1_000 }, createdAt: 0, updatedAt: 1_000, ...over,
  };
}
const ended = (reason: NonNullable<OnlineGameRecord['end']>['reason'], over: Partial<OnlineGameRecord> = {}): OnlineGameRecord => record({ end: { reason, at: 1_000 }, ...over });

describe('the result line of a row (state 12.1)', () => {
  it.each([
    ['opponent-resigned', 'opponent_resigned'],
    ['resigned', 'you_resigned'],
    ['left', 'left'],
    ['opponent-left', 'opponent_left'],
    ['desync', 'desync'],
    ['local-error', 'local_error'],
    // R15 (help spec, Part G, "Reasons, view and storage"): the stored reasons of a game that a take-back ended
    ['undone', 'undone'],
    ['opponent-undid', 'opponent_undid'],
  ] as const)('the end %s reads %s', (reason, expected) => {
    expect(resultOf(ended(reason))).toBe(expected);
  });
  it('a game that ended on the board: the winner is the side that filled its goal; "You won" when that is the local seat', () => {
    expect(resultOf(ended('board'))).toBe('won_you'); // the local seat is seat 0, and side 0 wins `wonGame2()`
    expect(resultOf(ended('board', { seats: [contact('Grandma'), LOCAL], role: 'guest', hostSeat: 0 }))).toBe('won_contact'); // the local seat is seat 1
  });
  it('a game that ended on the board at the move limit has no winner, and a position without a win before the limit ends because nobody can move', () => {
    const limit = encodeMoves(startMoves(200));
    expect(resultOf(ended('board', { moves: limit }))).toBe('limit');
    expect(resultOf(ended('board', { moves: encodeMoves(startMoves(199)) }))).toBe('no_moves'); // one ply fewer than the limit: not the limit
  });
});

describe('the end day of a row (the day of the time zone of the device)', () => {
  const NOW = Date.UTC(2026, 11, 16, 12, 0); // 16 Dec 2026, 12:00 UTC
  it('today, yesterday, and a date from the day before yesterday on (both sides of each midnight)', () => {
    const midnight = Date.UTC(2026, 11, 16, 0, 0);
    expect(endedDay(midnight, NOW, 'UTC')).toBe('today');
    expect(endedDay(midnight - 1, NOW, 'UTC')).toBe('yesterday');
    expect(endedDay(midnight - DAY, NOW, 'UTC')).toBe('yesterday');
    expect(endedDay(midnight - DAY - 1, NOW, 'UTC')).toBe('date');
    expect(endedDay(NOW + 1, NOW, 'UTC')).toBe('today'); // an end that a clock set back puts in the future is still today
  });
  it('uses the day of the zone, not of UTC: 18:00 in New York on 15 Dec is 23:00 UTC, which is today when it is 19:30 there', () => {
    const now = Date.UTC(2026, 11, 16, 0, 30); // 15 Dec 19:30 in New York
    const end = Date.UTC(2026, 11, 15, 23, 0); // 15 Dec 18:00 in New York
    expect(endedDay(end, now, 'America/New_York')).toBe('today');
    expect(endedDay(end, now, 'UTC')).toBe('yesterday');
  });
});

describe('how long a game is kept and who it was with', () => {
  it('is kept until 90 days after its end: 7,776,000,000 ms', () => {
    expect(keptUntil(record({ end: { reason: 'board', at: 5_000 } }))).toBe(5_000 + 7_776_000_000);
    expect(keptUntil(record({ end: { reason: 'board', at: 5_000 } }))).toBe(5_000 + 90 * DAY);
  });
  it('names the contact of the seats by the label, and says whether a contact is gone (its ID is null: "Keep the games")', () => {
    expect(namesOf(record())).toBe('Grandma');
    expect(contactGone(record())).toBe(false);
    const gone = record({ seats: [LOCAL, contact('Neighbour', null)], contactIds: [] });
    expect(namesOf(gone)).toBe('Neighbour');
    expect(contactGone(gone)).toBe(true);
  });
  it('counts the plies of the record', () => {
    expect(pliesOf(record())).toBe(119);
    expect(pliesOf(record({ moves: '' }))).toBe(0);
  });
});

// G12 (UI spec, "API gaps"): the name in the result line of a game of three that a co-player took back is the label of the seat `end.by`.
// Oracle: seat order of `seats` (seat 0 is the first entry); the contacts of the row are named in seat order (`namesOf`); the other endings keep the contacts, as the P6 spec words them.
// Contribution: both operands of the condition and the fallback of `resultNameOf`.
describe('the name in the result line (gap G12)', () => {
  const three = (end: OnlineGameRecord['end'], seats: Seat[] = [LOCAL, contact('Grandma', 'A'.padEnd(43, 'a')), contact('Office', 'B'.padEnd(43, 'b'))]): OnlineGameRecord =>
    record({ players: 3, seats, end });
  it.each([
    [1, 'Grandma'],
    [2, 'Office'],
  ] as const)('a game of three that seat %s took back names that seat', (by, name) => {
    expect(resultNameOf(three({ reason: 'opponent-undid', at: 1_000, by, undoPly: 1 }))).toBe(name);
  });
  // Oracle: help spec, "Ending a three-player game" (`by` is the seat that resigned or left) and UI spec G12 ("as it does for `opponent_resigned` and `opponent_left` of a game of three").
  // Contribution: the two further reasons of the condition of `resultNameOf`.
  it.each([
    ['opponent-resigned', 1, 'Grandma'],
    ['opponent-resigned', 2, 'Office'],
    ['opponent-left', 1, 'Grandma'],
    ['opponent-left', 2, 'Office'],
  ] as const)('a game of three that ended by %s of seat %s names that seat', (reason, by, name) => {
    expect(resultNameOf(three({ reason, at: 1_000, by }))).toBe(name);
  });
  it.each(['opponent-resigned', 'opponent-left'] as const)('a game of three with %s and no `by` (an earlier build) names the contacts', (reason) => {
    expect(resultNameOf(three({ reason, at: 1_000 }))).toBe('Grandma, Office');
  });
  it.each(['opponent-resigned', 'opponent-left'] as const)('a game of two with %s names its contact', (reason) => {
    expect(resultNameOf(ended(reason, { end: { reason, at: 1_000 } }))).toBe('Grandma');
  });
  it('a game of three without `by` (a record of an earlier build) names the contacts', () => {
    expect(resultNameOf(three({ reason: 'opponent-undid', at: 1_000, undoPly: 1 }))).toBe('Grandma, Office');
  });
  it('another ending of a game of three names the contacts, also with a `by`', () => {
    expect(resultNameOf(three({ reason: 'resigned', at: 1_000, by: 2 }))).toBe('Grandma, Office');
  });
  it('a game of two names its contact', () => {
    expect(resultNameOf(ended('opponent-undid', { end: { reason: 'opponent-undid', at: 1_000, undoPly: 1 } }))).toBe('Grandma');
  });
  it('a `by` that is not a contact seat falls back to the contacts', () => {
    expect(resultNameOf(three({ reason: 'opponent-undid', at: 1_000, by: 0, undoPly: 1 }))).toBe('Grandma, Office');
  });
});
