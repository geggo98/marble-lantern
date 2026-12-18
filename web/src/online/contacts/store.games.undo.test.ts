/**
 * The stored end of a game that a take-back ended (help spec docs/plans/2026-12-14-online-help-and-three-players.spec.md, Part G, "Reasons, view and storage"; criterion 57).
 *
 * Oracle: the table row "stored record, `end.undoPly`": an integer for the reasons `undone` and `opponent-undid` only; on load `startPly` <= `undoPly` <= the number of `moves`, and for
 * `undone` `undoPly` < the number of `moves`; a record that fails is skipped as invalid. The seat `by` that Part G, rule 6, needs for the reply in a game of three people is kept for
 * `opponent-undid` as for `opponent-resigned` and `opponent-left` (spec, "Ending a three-player game").
 * Method: `fake-indexeddb` in Node; a record that fails is refused by `putGame` with a RangeError and never written. The game has 4 moves and `startPly` 1 (a continued game).
 * Coverage contribution: the branch of `validGame` (records.ts) that reads `end.undoPly`: its range, its reason and its key count.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeMoves } from '../../app/game-url';
import { makeMove } from '../../engines/engine';
import { encodeLevels } from '../game/levels.ts';
import type { StoredLevel } from '../game/types.ts';
import { b64url, type OnlineGameRecord } from './records.ts';
import { openStore, optIn, type ContactsStore } from './store.ts';
import { contactOf, freshIndexedDb, rawAll, rawPut } from './testing.ts';

const NOW = 1_800_000_000_000;
const open: ContactsStore[] = [];
beforeEach(() => freshIndexedDb());
afterEach(() => {
  while (open.length) open.pop()!.close();
});
const contact = contactOf(1);
const second = contactOf(3, 'Bo');
const gid = (n: number): string => b64url(Uint8Array.from({ length: 16 }, (_, i) => (i === 15 ? n : 7)));
const MOVES = [makeMove(1, 2), makeMove(120, 0), makeMove(3, 4), makeMove(5, 6)];
const HELP = encodeLevels([3, 0, 0, 0] as StoredLevel[]); // startPly 1: the first move is "not recorded"
type End = NonNullable<OnlineGameRecord['end']>;

const two = (end: unknown): OnlineGameRecord => ({
  id: gid(1), role: 'host', players: 2, hostSeat: 0, seats: [{ kind: 'local' }, { kind: 'contact', contactId: contact.id, label: 'Ada' }], contactIds: [contact.id],
  variant: { jump: 'adjacent', rows: 4, camps: 'closed' }, kind: 'continued', startPly: 1, moves: encodeMoves(MOVES), help: HELP, pendingHelp: 0, status: 'over', end: end as End,
  createdAt: NOW - 1000, updatedAt: NOW,
});
const three = (end: unknown): OnlineGameRecord => ({
  ...two(end), players: 3, seats: [{ kind: 'local' }, { kind: 'contact', contactId: contact.id, label: 'Ada' }, { kind: 'contact', contactId: second.id, label: 'Bo' }], contactIds: [contact.id, second.id],
});
async function store(): Promise<ContactsStore> {
  await optIn('en');
  const s = await openStore({ now: () => NOW, setTimer: () => () => undefined });
  open.push(s);
  await rawPut('contacts', contact);
  await rawPut('contacts', second);
  return s;
}

describe('criterion 57: end.undoPly of a game that a take-back ended', () => {
  it.each([1, 2, 3])('undone with undoPly %i (startPly 1 to moves - 1) is stored and read back', async (undoPly) => {
    const s = await store();
    expect(await s.putGame(two({ reason: 'undone', at: NOW, undoPly }))).toBe('stored');
    expect((await s.getGame(gid(1)))!.end).toEqual({ reason: 'undone', at: NOW, undoPly });
  });

  it.each([1, 2, 3, 4])('opponent-undid with undoPly %i (startPly 1 to moves) is stored: the receiver may never have got the moves that were taken back', async (undoPly) => {
    const s = await store();
    expect(await s.putGame(two({ reason: 'opponent-undid', at: NOW, undoPly }))).toBe('stored');
    expect((await s.getGame(gid(1)))!.end).toEqual({ reason: 'opponent-undid', at: NOW, undoPly });
  });

  it.each<[string, unknown]>([
    ['undone with undoPly below startPly (0)', { reason: 'undone', at: NOW, undoPly: 0 }],
    ['undone with undoPly equal to the number of moves (4)', { reason: 'undone', at: NOW, undoPly: 4 }],
    ['undone with undoPly above the number of moves (5)', { reason: 'undone', at: NOW, undoPly: 5 }],
    ['undone without undoPly', { reason: 'undone', at: NOW }],
    ['opponent-undid with undoPly below startPly (0)', { reason: 'opponent-undid', at: NOW, undoPly: 0 }],
    ['opponent-undid with undoPly above the number of moves (5)', { reason: 'opponent-undid', at: NOW, undoPly: 5 }],
    ['opponent-undid without undoPly', { reason: 'opponent-undid', at: NOW }],
    ['undoPly that is no integer', { reason: 'undone', at: NOW, undoPly: 1.5 }],
    ['undoPly that is no number', { reason: 'undone', at: NOW, undoPly: '2' }],
    ['undoPly with the reason board', { reason: 'board', at: NOW, undoPly: 2 }],
    ['undoPly with the reason resigned', { reason: 'resigned', at: NOW, undoPly: 2 }],
    ['another key beside undoPly', { reason: 'undone', at: NOW, undoPly: 2, extra: true }],
    ['by with the reason undone (this side took back; its seat is its own)', { reason: 'undone', at: NOW, undoPly: 2, by: 0 }],
    ['a `by` in a game of two players', { reason: 'opponent-undid', at: NOW, undoPly: 2, by: 1 }],
  ])('refuses %s', async (_n, end) => {
    const s = await store();
    await expect(s.putGame(two(end))).rejects.toBeInstanceOf(RangeError);
    expect(await rawAll('games')).toEqual([]);
  });

  it('a game of three people keeps the seat that took back with opponent-undid, for the reply of Part G, rule 6', async () => {
    const s = await store();
    for (const by of [1, 2] as const) {
      const id = gid(by);
      expect(await s.putGame({ ...three({ reason: 'opponent-undid', at: NOW, undoPly: 2, by }), id })).toBe('stored');
      expect((await s.getGame(id))!.end).toEqual({ reason: 'opponent-undid', at: NOW, undoPly: 2, by });
    }
  });

  it.each<[string, unknown]>([
    ['a `by` that is not below the player count (3)', { reason: 'opponent-undid', at: NOW, undoPly: 2, by: 3 }],
    ['a `by` that is no integer', { reason: 'opponent-undid', at: NOW, undoPly: 2, by: 0.5 }],
  ])('a game of three people refuses %s', async (_n, end) => {
    const s = await store();
    await expect(s.putGame(three(end))).rejects.toBeInstanceOf(RangeError);
  });
});
