/**
 * The game store of P5 (spec docs/plans/2026-12-10-online-game.spec.md, "Storage" and "Retention of saved games"; criteria 30, 31, 40, 41).
 *
 * Oracle: the P5 spec (the forward-only rule, the record, the numbers: 90 days = 7,776,000,000 ms, 200 saved games, 80 % of the quota,
 * 20 per transaction, a floor of 20, a retry after `QuotaExceededError`), the P2 spec ("Transactions": contact deletion with the player's
 * choice, reset of the identity), owner decisions R6 and R8 of 2026-12-10. Moves are cells only: the store checks the codec, not the rules.
 * Method: `fake-indexeddb` in Node, a fresh factory per test; stored values are read through a raw connection, never through the store.
 * The quota fault is injected by wrapping `IDBObjectStore.prototype.put` of the fake: no hook in production code.
 * Coverage contribution: the games methods of store.ts, `validGame` of records.ts, migration step 2.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeMoves, encodeMoves } from '../../app/game-url';
import { encodeLevels } from '../game/levels.ts';
import type { StoredLevel } from '../game/types.ts';
import { makeMove } from '../../engines/engine';
import { CONSENT_VERSION, ConsentRequiredError, TEXT_REVISION } from '../consent.ts';
import { testIdentity } from '../crypto/testkit.ts';
import {
  DB_NAME, StoreUnavailableError, deleteAllSavedGames, deleteSavedGame, openStore, optIn, optOut, readContacts, readSavedGames, sweepSavedGames,
  type ContactsStore,
} from './store.ts';
import { MIGRATIONS } from './migrations.ts';
import { b64url, type OnlineGameRecord } from './records.ts';
import { contactOf, databaseNames, freshIndexedDb, rawAll, rawGet, rawOpen, rawPut } from './testing.ts';

const DAY = 86_400_000;
const NINETY_DAYS = 90 * DAY; // P5 spec, "Retention of saved games": 7,776,000,000 ms
const NOW = 1_800_000_000_000;
const open: ContactsStore[] = [];
beforeEach(() => freshIndexedDb());
afterEach(() => {
  while (open.length) open.pop()!.close();
  vi.restoreAllMocks();
});
async function store(clockNow = NOW): Promise<ContactsStore> {
  await optIn('en');
  const s = await openStore({ now: () => clockNow, setTimer: () => () => undefined });
  open.push(s);
  await rawPut('contacts', contact); // a record names a stored contact (P5 spec, "Storage"); the tests of the deletion put their own
  return s;
}
const gid = (n: number): string => b64url(Uint8Array.from({ length: 16 }, (_, i) => (i === 15 ? n & 255 : i === 14 ? n >> 8 : 7)));
const cell = (a: number, b: number): number => makeMove(a, b);
const MOVES = [cell(1, 2), cell(120, 0), cell(3, 4), cell(5, 6)];
const contact = contactOf(1);

/** The `help` text for a moves text: 3 "not recorded" for each of the first `startPly` moves, `level` for the others. */
function helpFor(moves: string, startPly: number, level: StoredLevel = 0): string {
  const n = decodeMoves(moves, 1000).length;
  return encodeLevels(Array.from({ length: n }, (_, i): StoredLevel => (i < startPly ? 3 : level)));
}

type Seat = OnlineGameRecord['seats'][number];
const LOCAL: Seat = { kind: 'local' };
const contactSeat = (contactId: string | null, label = 'Ada'): Seat => ({ kind: 'contact', contactId, label });
/** The seats of a game of two, the host on seat 0 and the contact on seat 1, with the index field of the record. */
const withContact = (contactId: string | null, label = 'Ada'): Pick<OnlineGameRecord, 'seats' | 'contactIds'> => ({ seats: [LOCAL, contactSeat(contactId, label)], contactIds: contactId === null ? [] : [contactId] });

function rec(n: number, over: Partial<OnlineGameRecord> = {}): OnlineGameRecord {
  const moves = over.moves ?? encodeMoves(MOVES.slice(0, 2));
  const startPly = over.startPly ?? 0;
  return {
    id: gid(n), role: 'host', players: 2, hostSeat: 0, ...withContact(contact.id), variant: { jump: 'adjacent', rows: 4, camps: 'closed' },
    kind: 'new', startPly: 0, moves, help: helpFor(moves, startPly), pendingHelp: 0, status: 'running', end: null, createdAt: NOW - 1000, updatedAt: NOW, ...over,
  };
}
const saved = (n: number, endAt: number, over: Partial<OnlineGameRecord> = {}): OnlineGameRecord =>
  rec(n, { status: 'over', end: { reason: 'board', at: endAt }, updatedAt: endAt, ...over });

/** A database at version `version` with a record in every store, built by hand as the earlier steps made it. */
async function legacyDatabase(version: 1 | 2, c = contactOf(2)): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, version);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore('meta');
      db.createObjectStore('contacts', { keyPath: 'id' });
      db.createObjectStore('pairings', { keyPath: 'id' });
      db.createObjectStore('seen', { keyPath: 'id' }).createIndex('byTime', 'acceptedAt');
      db.createObjectStore('offerCounts', { keyPath: 'contactId' });
      if (version === 2) db.createObjectStore('games', { keyPath: 'id' }).createIndex('byContact', 'contactId');
      const tx = r.transaction!;
      tx.objectStore('meta').put({ consentVersion: CONSENT_VERSION, textRevision: TEXT_REVISION, language: 'en', acceptedAt: 1, withdrawnAt: null }, 'consent');
      tx.objectStore('meta').put({ onlineMode: true, hideIp: false, lobbyOnly: false, relayNoticeShown: false }, 'settings');
      tx.objectStore('contacts').put(c);
      tx.objectStore('seen').put({ id: 'abc', acceptedAt: 5 });
      tx.objectStore('offerCounts').put({ contactId: c.id, day: 1, count: 2 });
    };
    r.onsuccess = () => { r.result.close(); resolve(); };
    r.onerror = () => reject(r.error);
  });
}

describe('criterion 30 and 32: migrations', () => {
  it('a version-1 database with a record in every store opens with `games` and `byContacts`, and keeps every record', async () => {
    const c = contactOf(2);
    await legacyDatabase(1, c);
    const s = await openStore();
    open.push(s);
    const db = await rawOpen();
    try {
      expect(db.version).toBe(3);
      expect([...db.objectStoreNames].sort()).toEqual(['contacts', 'games', 'meta', 'offerCounts', 'pairings', 'seen']);
      expect(db.transaction('games').objectStore('games').keyPath).toBe('id');
    } finally {
      db.close();
    }
    expect(await rawGet('contacts', c.id)).toEqual(c);
    expect(await rawGet('seen', 'abc')).toEqual({ id: 'abc', acceptedAt: 5 });
    expect(await rawGet('offerCounts', c.id)).toEqual({ contactId: c.id, day: 1, count: 2 });
    expect(await s.listGames()).toEqual([]);
  });
  it('step 3 (criterion 32): a version-2 database keeps every record, loses the index `byContact` and gets `byContacts` on `contactIds`, multi-entry and not unique', async () => {
    const c = contactOf(2);
    await legacyDatabase(2, c);
    // a record of the layout of step 2 (one contact, an AI field): the migration neither changes nor deletes it
    const old = { id: gid(9), contactId: c.id, label: 'Ada', role: 'host', players: 2, hostSeat: 0, ai: null };
    await rawPut('games', old);
    const s = await openStore();
    open.push(s);
    const db = await rawOpen();
    try {
      expect(db.version).toBe(3);
      const g = db.transaction('games').objectStore('games');
      expect([...g.indexNames]).toEqual(['byContacts']);
      expect(g.index('byContacts').keyPath).toBe('contactIds');
      expect(g.index('byContacts').multiEntry).toBe(true);
      expect(g.index('byContacts').unique).toBe(false);
    } finally {
      db.close();
    }
    expect(await rawAll('games')).toEqual([old]);
    expect(await rawGet('contacts', c.id)).toEqual(c);
    expect(await rawGet('offerCounts', c.id)).toEqual({ contactId: c.id, day: 1, count: 2 });
    expect(await s.listGames()).toEqual([]); // the old layout is skipped as invalid (spec, "Storage for three players", Limits)
    expect(s.skippedGames()).toBe(1);
  });
});

describe('records: what is stored', () => {
  it('stores exactly the fields of the record, with every move', async () => {
    const s = await store();
    expect(await s.putGame(rec(1))).toBe('stored');
    const raw = await rawGet<Record<string, unknown>>('games', gid(1));
    expect(raw).toEqual(rec(1));
    expect(Object.keys(raw!).sort()).toEqual(['contactIds', 'createdAt', 'end', 'help', 'hostSeat', 'id', 'kind', 'moves', 'pendingHelp', 'players', 'role', 'seats', 'startPly', 'status', 'updatedAt', 'variant']);
    expect(await s.getGame(gid(1))).toEqual(rec(1));
  });
  it('refuses to write a record with a field of an identity, key, session or address: the call rejects and nothing is stored', async () => {
    const s = await store();
    for (const extra of [{ pairSecret: new Uint8Array(32) }, { fp: new Uint8Array(32) }, { sessionId: 'x' }, { address: '10.0.0.1' }]) {
      await expect(s.putGame({ ...rec(1), ...extra } as OnlineGameRecord)).rejects.toBeInstanceOf(RangeError);
    }
    expect(await rawAll('games')).toEqual([]);
  });
  it.each<[string, Partial<OnlineGameRecord>]>([
    ['a new game with a start ply', { kind: 'new', startPly: 1 }],
    ['a continued game with start ply 0', { kind: 'continued', startPly: 0 }],
    ['a continued game with start ply moveLimit (200)', { kind: 'continued', startPly: 200 }],
    ['moves shorter than the start ply', { kind: 'continued', startPly: 3 }],
    ['a running game with an end', { end: { reason: 'left', at: 1 } }],
    ['an over game without an end', { status: 'over' }],
    ['an empty label', { seats: [LOCAL, contactSeat(contact.id, '')] }],
    ['a contact ID of the wrong length', { seats: [LOCAL, contactSeat('short')], contactIds: ['short'] }],
    ['more moves than the variant allows', { moves: encodeMoves(Array.from({ length: 201 }, () => cell(1, 2))) }],
  ])('refuses %s', async (_name, change) => {
    const s = await store();
    await expect(s.putGame({ ...rec(1), ...change })).rejects.toBeInstanceOf(RangeError);
  });
  it('stores the levels: the text `help` holds one level per move, 3 "not recorded" for a start position, and `pendingHelp` 0 to 2 (criterion 11)', async () => {
    const s = await store();
    const moves = encodeMoves(MOVES);
    const r = rec(1, { kind: 'continued', startPly: 2, moves, help: encodeLevels([3, 3, 2, 1]), pendingHelp: 2 });
    expect(await s.putGame(r)).toBe('stored');
    expect(await s.getGame(gid(1))).toEqual(r);
  });
  it.each<[string, Partial<OnlineGameRecord>]>([
    // 2 bits per level: the form shows the number of levels to the byte; five moves need two bytes of levels
    ['fewer levels than moves (5 moves, 4 levels)', { moves: encodeMoves([...MOVES, cell(7, 8)]), help: encodeLevels([0, 0, 0, 0]) }],
    ['more levels than moves (2 moves, 5 levels)', { help: encodeLevels([0, 0, 0, 0, 0]) }],
    ['no help text at all for moves', { help: '' }],
    ['a help text that is not canonical base64url', { help: 'IA=' }],
    ['a set padding bit in the levels', { help: 'IQ' }], // 0x21 for two levels
    ['a level 3 at a ply from the start ply on', { help: encodeLevels([0, 3]) }],
    ['a level other than 3 below the start ply', { kind: 'continued', startPly: 1, help: encodeLevels([0, 0]) }],
    ['pendingHelp 3', { pendingHelp: 3 as 0 }],
    ['pendingHelp -1', { pendingHelp: -1 as 0 }],
    ['pendingHelp 1.5', { pendingHelp: 1.5 as 0 }],
  ])('refuses %s: the call rejects and nothing is stored (criterion 11)', async (_name, change) => {
    const s = await store();
    await expect(s.putGame({ ...rec(1), ...change })).rejects.toBeInstanceOf(RangeError);
    expect(await rawAll('games')).toEqual([]);
  });
  it('a record of the layout before this spec (no help, no pendingHelp) is skipped as invalid', async () => {
    const s = await store();
    const { help: _h, pendingHelp: _p, ...old } = rec(3);
    await rawPut('games', old);
    expect(await s.listGames()).toEqual([]);
    expect(s.skippedGames()).toBe(1);
  });
  it('a record of the layout before step 3 (one contactId and label, an `ai` field, no seats) is skipped as invalid', async () => {
    const s = await store();
    const { seats: _s, contactIds: _c, ...rest } = rec(3);
    await rawPut('games', { ...rest, contactId: contact.id, label: 'Ada', ai: null });
    expect(await s.listGames()).toEqual([]);
    expect(s.skippedGames()).toBe(1);
  });
  it('a record without `seats` or without `contactIds` is skipped as invalid (spec: "Validation requires the new keys")', async () => {
    const s = await store();
    const { seats: _s, ...noSeats } = rec(3);
    const { contactIds: _c, ...noIndex } = rec(4);
    await rawPut('games', noSeats);
    await rawPut('games', noIndex);
    expect(await s.listGames()).toEqual([]);
    expect(s.skippedGames()).toBe(2);
  });
  it('accepts a continued game at start ply 1 and 199 (ON points of 1 to moveLimit - 1) and a null contact', async () => {
    const s = await store();
    expect(await s.putGame(rec(1, { kind: 'continued', startPly: 1 }))).toBe('stored');
    expect(await s.putGame(saved(2, NOW, { kind: 'continued', startPly: 199, moves: encodeMoves(Array.from({ length: 199 }, () => cell(1, 2))), ...withContact(null) }))).toBe('stored');
  });
  it('listGames gives newest updatedAt first and skips and counts an invalid record', async () => {
    const s = await store();
    await s.putGame(saved(1, NOW - 5));
    await s.putGame(saved(2, NOW - 1));
    await rawPut('games', { ...rec(3), moves: 5 });
    expect((await s.listGames()).map((g) => g.id)).toEqual([gid(2), gid(1)]);
    expect(s.skippedGames()).toBe(1);
    expect(await s.getGame(gid(3))).toBeNull();
  });
});

// Games with an AI seat (docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Storage for three players": `players`, `hostSeat` 0 to 2, the move bound
// of the variant with its player count, and the AI seat as an entry of `seats`). Three players: 300 moves on 4 rows, 375 on 5.
describe('records of a game with an AI seat (step 2)', () => {
  const AI = (strength: number): Seat => ({ kind: 'ai', strength });
  const seatsOf = (...seats: Seat[]): Pick<OnlineGameRecord, 'seats' | 'contactIds'> => ({
    seats, contactIds: seats.flatMap((x) => (x.kind === 'contact' && x.contactId !== null ? [x.contactId] : [])),
  });
  const ai = (over: Partial<OnlineGameRecord> = {}): OnlineGameRecord => rec(1, { players: 3, hostSeat: 0, ...seatsOf(LOCAL, contactSeat(contact.id), AI(3)), ...over });
  const walk = (n: number): number[] => Array.from({ length: n }, () => cell(1, 2));
  it('stores and returns a game of three players with its AI seat and strength', async () => {
    const s = await store();
    expect(await s.putGame(ai())).toBe('stored');
    expect(await s.getGame(gid(1))).toEqual(ai());
    expect(await s.putGame(saved(2, NOW, { role: 'guest', players: 3, hostSeat: 2, ...seatsOf(AI(0), LOCAL, contactSeat(contact.id)) }))).toBe('stored'); // one running record at a time
  });
  it.each<[string, Partial<OnlineGameRecord>]>([
    ['three players with two local seats', seatsOf(LOCAL, contactSeat(contact.id), { kind: 'local' })],
    ['two players with an AI seat', { players: 2, hostSeat: 0, ...seatsOf(LOCAL, AI(2)) }],
    ['four players', { players: 4 as 3 }],
    ['one player', { players: 1 as 2, hostSeat: 0, ...seatsOf(LOCAL) }],
    ['the player count as text', { players: '3' as unknown as 3 }],
    ['a host seat that does not exist in a game of two', { players: 2, hostSeat: 2 }],
    ['a host seat 3', { hostSeat: 3 as 2 }],
    ['the AI on the host seat', { hostSeat: 2, ...seatsOf(LOCAL, contactSeat(contact.id), AI(3)) }],
    ['a guest record with the AI on the host seat (the AI belongs to the host, who is a contact)', { role: 'guest', hostSeat: 1, ...seatsOf(LOCAL, AI(2), contactSeat(contact.id)) }],
    ['an AI strength 5', seatsOf(LOCAL, contactSeat(contact.id), AI(5))],
    ['an AI strength -1', seatsOf(LOCAL, contactSeat(contact.id), AI(-1))],
    ['an AI strength 1.5', seatsOf(LOCAL, contactSeat(contact.id), AI(1.5))],
    ['two seats in a game of three', { seats: [LOCAL, contactSeat(contact.id)] }],
    ['no local seat', seatsOf(contactSeat(contact.id), contactSeat(contact.id, 'Bo'), AI(1))],
  ])('refuses %s', async (_name, change) => {
    const s = await store();
    await expect(s.putGame(ai(change))).rejects.toBeInstanceOf(RangeError);
    expect(await rawAll('games')).toEqual([]);
  });
  it('the move bound of the variant with its player count: 300 on 4 rows and 375 on 5 rows are stored, one more is refused; two players keep 200 and 250', async () => {
    const s = await store();
    expect(await s.putGame(ai({ moves: encodeMoves(walk(300)), help: helpFor(encodeMoves(walk(300)), 0) }))).toBe('stored'); // ON point
    await expect(s.putGame(ai({ id: gid(2), moves: encodeMoves(walk(301)), help: helpFor(encodeMoves(walk(301)), 0) }))).rejects.toBeInstanceOf(RangeError); // OFF point
    const five = { jump: 'adjacent', rows: 5, camps: 'closed' } as const;
    expect(await s.putGame(saved(3, NOW, { players: 3, hostSeat: 0, ...seatsOf(LOCAL, contactSeat(contact.id), AI(3)), variant: five, moves: encodeMoves(walk(375)), help: helpFor(encodeMoves(walk(375)), 0) }))).toBe('stored');
    await expect(s.putGame(ai({ id: gid(4), variant: five, moves: encodeMoves(walk(376)), help: helpFor(encodeMoves(walk(376)), 0) }))).rejects.toBeInstanceOf(RangeError);
    await expect(s.putGame(rec(5, { moves: encodeMoves(walk(201)), help: helpFor(encodeMoves(walk(201)), 0) }))).rejects.toBeInstanceOf(RangeError); // two players, 4 rows
  });
  it('a continued game of three starts at ply 1 to 299 on 4 rows: 299 is stored, 300 is refused', async () => {
    const s = await store();
    const moves = encodeMoves(walk(299));
    expect(await s.putGame(ai({ kind: 'continued', startPly: 299, moves, help: helpFor(moves, 299) }))).toBe('stored');
    const m300 = encodeMoves(walk(300));
    await expect(s.putGame(ai({ id: gid(2), kind: 'continued', startPly: 300, moves: m300, help: helpFor(m300, 300) }))).rejects.toBeInstanceOf(RangeError);
  });
  it('forward only reads the moves of a game of three with its own bound: a running record of 250 moves grows to 251 (more than the 200 of two players)', async () => {
    const s = await store();
    const a = encodeMoves(walk(250));
    const b = encodeMoves(walk(251));
    expect(await s.putGame(ai({ moves: a, help: helpFor(a, 0) }))).toBe('stored');
    expect(await s.putGame(ai({ moves: b, help: helpFor(b, 0), updatedAt: NOW + 1 }))).toBe('stored');
    expect((await s.getGame(gid(1)))!.moves).toBe(b);
  });
  it('forward only: a running record keeps its player count, host seat and the kind and strength of every seat; a changed one is refused', async () => {
    const s = await store();
    await s.putGame(ai());
    expect(await s.putGame(ai({ updatedAt: NOW + 1 }))).toBe('stored');
    expect(await s.putGame(ai({ ...seatsOf(LOCAL, AI(3), contactSeat(contact.id)), updatedAt: NOW + 2 }))).toBe('refused'); // the AI moves to seat 1
    expect(await s.putGame(ai({ ...seatsOf(LOCAL, contactSeat(contact.id), AI(4)), updatedAt: NOW + 3 }))).toBe('refused'); // another strength
    expect(await s.putGame(ai({ role: 'host', hostSeat: 1, ...seatsOf(contactSeat(contact.id), LOCAL, AI(3)), updatedAt: NOW + 4 }))).toBe('refused'); // another host seat
    expect(await s.putGame(ai({ players: 2, ...withContact(contact.id), updatedAt: NOW + 5 }))).toBe('refused'); // another player count
    expect((await s.getGame(gid(1)))!.seats).toEqual([LOCAL, contactSeat(contact.id), AI(3)]);
  });
});

// Games of three people (the same spec part, criterion 32): the record holds both contacts, and the index `byContacts` finds the game from either.
describe('criterion 32: records of a game of three people', () => {
  const second = contactOf(3, 'Bo');
  const people = (over: Partial<OnlineGameRecord> = {}): OnlineGameRecord =>
    rec(1, { players: 3, hostSeat: 0, seats: [LOCAL, contactSeat(contact.id, 'Ada'), contactSeat(second.id, 'Bo')], contactIds: [contact.id, second.id], ...over });
  const peopleSaved = (n: number, endAt: number, over: Partial<OnlineGameRecord> = {}): OnlineGameRecord =>
    people({ id: gid(n), status: 'over', end: { reason: 'board', at: endAt }, updatedAt: endAt, ...over });
  const byContacts = async (id: string): Promise<IDBValidKey[]> => {
    const db = await rawOpen();
    try {
      return await new Promise((resolve, reject) => {
        const r = db.transaction('games').objectStore('games').index('byContacts').getAllKeys(id);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    } finally {
      db.close();
    }
  };
  async function withSecond(): Promise<ContactsStore> {
    const s = await store();
    await rawPut('contacts', second);
    return s;
  }
  it('stores both contacts and every move with its level; the index finds the game from either contact', async () => {
    const s = await withSecond();
    const moves = encodeMoves(MOVES);
    const r = people({ moves, help: encodeLevels([0, 1, 2, 0]), pendingHelp: 1 });
    expect(await s.putGame(r)).toBe('stored');
    expect(await s.getGame(gid(1))).toEqual(r);
    expect(await byContacts(contact.id)).toEqual([gid(1)]);
    expect(await byContacts(second.id)).toEqual([gid(1)]);
  });
  it.each<[string, Partial<OnlineGameRecord>]>([
    ['a contactIds list without the second contact', { contactIds: [contact.id] }],
    ['a contactIds list in another order than the seats', { contactIds: [second.id, contact.id] }],
    ['a contactIds list with a contact that no seat names', { contactIds: [contact.id, second.id, contactOf(4).id] }],
    ['no contactIds field', { contactIds: undefined as unknown as string[] }],
    ['a guest whose host seat is its own local seat', { role: 'guest' }],
  ])('refuses %s', async (_n, change) => {
    const s = await withSecond();
    await expect(s.putGame(people(change))).rejects.toBeInstanceOf(RangeError);
    expect(await rawAll('games')).toEqual([]);
  });
  // The spec, "Ending a three-player game", item "END as a reply in a game of three people": a record with `opponent-resigned` or `opponent-left` answers with "the stored `by`", the seat
  // that ended the game, which is below the player count ("a receiver drops an END whose `by` ... is not below the player count"). Only those two reasons hold one, in a game of three.
  describe('the seat that ended the game, stored with `opponent-resigned` and `opponent-left`', () => {
    const over = (reason: OnlineGameRecord['end'] extends infer E ? (E extends { reason: infer R } ? R : never) : never, by?: unknown): OnlineGameRecord =>
      people({ status: 'over', end: { reason, at: NOW, ...(by === undefined ? {} : { by }) } as OnlineGameRecord['end'] });
    it.each(['opponent-resigned', 'opponent-left'] as const)('a record with %s keeps `by` 0, 1 and 2', async (reason) => {
      const s = await withSecond();
      for (const by of [0, 1, 2] as const) {
        const id = gid(by + 1);
        expect(await s.putGame({ ...over(reason, by), id })).toBe('stored');
        expect((await s.getGame(id))!.end).toEqual({ reason, at: NOW, by });
      }
    });
    it('a record with opponent-left and no `by` stays valid: it is a record of an earlier build, and it gets no reply', async () => {
      const s = await withSecond();
      expect(await s.putGame(over('opponent-left'))).toBe('stored');
      expect((await s.getGame(gid(1)))!.end).toEqual({ reason: 'opponent-left', at: NOW });
    });
    it.each<[string, OnlineGameRecord]>([
      ['by with the reason left', over('left', 1)],
      ['by with the reason board', over('board', 1)],
      ['a `by` that is not below the player count (3)', over('opponent-left', 3)],
      ['a negative `by`', over('opponent-left', -1)],
      ['a `by` that is no integer', over('opponent-resigned', 1.5)],
      ['a `by` that is no number', over('opponent-resigned', '1')],
      ['another key beside `by`', people({ status: 'over', end: { reason: 'opponent-left', at: NOW, by: 1, extra: true } as unknown as OnlineGameRecord['end'] })],
      ['another key without `by`', people({ status: 'over', end: { reason: 'board', at: NOW, extra: 1 } as unknown as OnlineGameRecord['end'] })],
      ['a `by` in a game of two players', rec(1, { status: 'over', end: { reason: 'opponent-left', at: NOW, by: 1 } as OnlineGameRecord['end'] })],
    ])('refuses %s', async (_n, record) => {
      const s = await withSecond();
      await expect(s.putGame(record)).rejects.toBeInstanceOf(RangeError);
      expect(await rawAll('games')).toEqual([]);
    });
  });
  it('a guest record: the host seat is a contact, the local seat another seat', async () => {
    const s = await withSecond();
    expect(await s.putGame(people({ role: 'guest', hostSeat: 1, seats: [contactSeat(contact.id, 'Ada'), contactSeat(second.id, 'Bo'), LOCAL], contactIds: [contact.id, second.id] }))).toBe('stored');
  });
  it('a running game whose co-player was renamed is written again with the new label (the seat\'s label may change, nothing else of it)', async () => {
    const s = await withSecond();
    await s.putGame(people());
    const renamed: Seat[] = [LOCAL, contactSeat(contact.id, 'Ada B.'), contactSeat(second.id, 'Bo')];
    expect(await s.putGame(people({ seats: renamed, updatedAt: NOW + 1 }))).toBe('stored');
    expect((await s.getGame(gid(1)))!.seats).toEqual(renamed);
    // but a seat that names another contact, or has another kind, is another game
    const other = contactOf(5);
    await rawPut('contacts', other);
    expect(await s.putGame(people({ seats: [LOCAL, contactSeat(other.id, 'Ada B.'), contactSeat(second.id, 'Bo')], contactIds: [other.id, second.id], updatedAt: NOW + 2 }))).toBe('refused');
    expect(await s.putGame(people({ seats: [LOCAL, { kind: 'ai', strength: 1 }, contactSeat(second.id, 'Bo')], contactIds: [second.id], updatedAt: NOW + 3 }))).toBe('refused');
  });
  it('a contact that goes (`null`, as after "Keep the games" in another tab) leaves the same game: the record is stored, and the label stays', async () => {
    const s = await withSecond();
    await s.putGame(people());
    const seats: Seat[] = [LOCAL, contactSeat(null, 'Ada'), contactSeat(second.id, 'Bo')];
    expect(await s.putGame(people({ seats, contactIds: [second.id], updatedAt: NOW + 1 }))).toBe('stored');
    expect((await s.getGame(gid(1)))!).toMatchObject({ seats, contactIds: [second.id] });
  });
  it('a record that names a contact that is gone is refused, whichever of the two it is (the deletion may come from another tab)', async () => {
    const s = await withSecond();
    await s.deleteContact(second.id, { games: 'delete' });
    expect(await s.putGame(people())).toBe('refused');
    expect(await rawAll('games')).toEqual([]);
  });
  describe('deleting a contact (spec, "Deleting a contact": the games of three in which it played)', () => {
    async function threeGames(): Promise<ContactsStore> {
      const s = await withSecond();
      await s.putGame(peopleSaved(1, NOW - 10)); // contact and second
      await s.putGame(peopleSaved(2, NOW - 9, { seats: [LOCAL, contactSeat(second.id, 'Bo'), contactSeat(contact.id, 'Ada')], contactIds: [second.id, contact.id] }));
      await s.putGame(saved(3, NOW - 8)); // contact only, a game of two
      await s.putGame(saved(4, NOW - 7, { ...withContact(second.id, 'Bo') })); // second only
      return s;
    }
    it("games: 'delete' deletes every game in which the contact played, a game of three with another contact too, and no other", async () => {
      const s = await threeGames();
      await s.deleteContact(second.id, { games: 'delete' });
      expect((await s.listGames()).map((g) => g.id)).toEqual([gid(3)]);
      expect(await byContacts(contact.id)).toEqual([gid(3)]);
    });
    it("games: 'keep' sets the contact's seat to null, drops it from contactIds, keeps its label and the other contact; the index forgets the deleted contact only", async () => {
      const s = await threeGames();
      await s.deleteContact(second.id, { games: 'keep' });
      expect(await s.getGame(gid(1))).toEqual({ ...peopleSaved(1, NOW - 10), seats: [LOCAL, contactSeat(contact.id, 'Ada'), contactSeat(null, 'Bo')], contactIds: [contact.id] });
      expect(await s.getGame(gid(2))).toEqual({ ...peopleSaved(2, NOW - 9), seats: [LOCAL, contactSeat(null, 'Bo'), contactSeat(contact.id, 'Ada')], contactIds: [contact.id] });
      expect(await s.getGame(gid(4))).toEqual({ ...saved(4, NOW - 7), ...withContact(null, 'Bo') });
      expect(await s.getGame(gid(3))).toEqual(saved(3, NOW - 8));
      expect(await byContacts(second.id)).toEqual([]);
      expect([...(await byContacts(contact.id))].sort()).toEqual([gid(1), gid(2), gid(3)].sort());
    });
    it("games: 'keep' ends a running game of three people as left: without one of its contacts it cannot be resumed", async () => {
      const s = await withSecond();
      await s.putGame(people());
      await s.deleteContact(contact.id, { games: 'keep' });
      expect(await s.getGame(gid(1))).toMatchObject({ status: 'over', end: { reason: 'left', at: NOW }, contactIds: [second.id], seats: [LOCAL, contactSeat(null, 'Ada'), contactSeat(second.id, 'Bo')] });
    });
    it('the reset of the identity sets every contactId of every seat to null and empties contactIds', async () => {
      const s = await threeGames();
      await s.resetIdentity(testIdentity(9));
      const all = await s.listGames();
      expect(all.length).toBe(4);
      expect(all.every((g) => g.contactIds.length === 0 && g.seats.every((x) => x.kind !== 'contact' || x.contactId === null))).toBe(true);
      expect(all.find((g) => g.id === gid(1))!.seats).toEqual([LOCAL, contactSeat(null, 'Ada'), contactSeat(null, 'Bo')]);
    });
  });
});

describe('criterion 31: forward only', () => {
  it('replaces a running record by the same game with the same or more moves, and refuses fewer moves or a changed earlier move', async () => {
    const s = await store();
    await s.putGame(rec(1, { moves: encodeMoves(MOVES.slice(0, 2)) }));
    expect(await s.putGame(rec(1, { moves: encodeMoves(MOVES.slice(0, 2)), updatedAt: NOW + 1 }))).toBe('stored');
    expect(await s.putGame(rec(1, { moves: encodeMoves(MOVES.slice(0, 3)) }))).toBe('stored');
    expect(await s.putGame(rec(1, { moves: encodeMoves(MOVES.slice(0, 2)) }))).toBe('refused');
    expect(await s.putGame(rec(1, { moves: encodeMoves([MOVES[0]!, cell(9, 10), MOVES[2]!]) }))).toBe('refused');
    expect((await s.getGame(gid(1)))!.moves).toBe(encodeMoves(MOVES.slice(0, 3)));
  });
  it('refuses a write that changes the level of a stored ply, at the first, a middle and the last stored ply (criterion 11)', async () => {
    const s = await store();
    const base = rec(1, { moves: encodeMoves(MOVES.slice(0, 3)), help: encodeLevels([0, 1, 2]) });
    await s.putGame(base);
    for (const changed of [[1, 1, 2], [0, 0, 2], [0, 1, 1], [0, 1, 0]] as StoredLevel[][]) {
      expect(await s.putGame({ ...base, help: encodeLevels(changed), updatedAt: NOW + 1 })).toBe('refused');
    }
    expect((await s.getGame(gid(1)))!.help).toBe(encodeLevels([0, 1, 2]));
  });
  it('lets a running record grow with the levels of the added moves, and change `pendingHelp` (criterion 11)', async () => {
    const s = await store();
    await s.putGame(rec(1, { moves: encodeMoves(MOVES.slice(0, 2)), help: encodeLevels([0, 1]), pendingHelp: 0 }));
    expect(await s.putGame(rec(1, { moves: encodeMoves(MOVES.slice(0, 2)), help: encodeLevels([0, 1]), pendingHelp: 2 }))).toBe('stored');
    expect(await s.putGame(rec(1, { moves: encodeMoves(MOVES), help: encodeLevels([0, 1, 2, 0]), pendingHelp: 1 }))).toBe('stored');
    expect(await s.getGame(gid(1))).toMatchObject({ help: encodeLevels([0, 1, 2, 0]), pendingHelp: 1 });
  });
  it.each<[string, Partial<OnlineGameRecord>]>([
    // role and host seat decide which seat is this side's (a host sits on `hostSeat`, a guest does not), so the other side of the same game has other seats too
    ['role and seats (the same game seen from the other side)', { role: 'guest', hostSeat: 0, seats: [contactSeat(contact.id), LOCAL] }],
    ['variant', { variant: { jump: 'long', rows: 4, camps: 'closed' } }],
    ['kind', { kind: 'new', startPly: 0, help: helpFor(encodeMoves(MOVES.slice(0, 2)), 0) }],
    ['startPly', { kind: 'continued', startPly: 2, help: helpFor(encodeMoves(MOVES.slice(0, 2)), 2) }],
    ['createdAt', { createdAt: NOW - 999 }],
  ])('refuses a running record whose %s changes', async (_f, change) => {
    const s = await store();
    await s.putGame(rec(1, { kind: 'continued', startPly: 1 }));
    expect(await s.putGame({ ...rec(1, { kind: 'continued', startPly: 1 }), ...change })).toBe('refused');
  });
  it('lets a running record become over, and then refuses every change of it', async () => {
    const s = await store();
    await s.putGame(rec(1));
    expect(await s.putGame(saved(1, NOW + 5, { moves: encodeMoves(MOVES.slice(0, 3)) }))).toBe('stored');
    expect(await s.putGame(saved(1, NOW + 6, { moves: encodeMoves(MOVES.slice(0, 3)) }))).toBe('refused');
    expect(await s.putGame(rec(1, { moves: encodeMoves(MOVES) }))).toBe('refused');
    expect((await s.getGame(gid(1)))!.end).toEqual({ reason: 'board', at: NOW + 5 });
  });
  it('allows one running record: a second running one is refused, an over one is not, and a running one is allowed again after the first ended', async () => {
    const s = await store();
    expect(await s.putGame(rec(1))).toBe('stored');
    expect(await s.putGame(rec(2))).toBe('refused');
    expect(await s.putGame(saved(3, NOW))).toBe('stored');
    await s.putGame(saved(1, NOW + 1));
    expect(await s.putGame(rec(2))).toBe('stored');
  });
  it('the 201st saved game deletes the oldest by end time, the 200th does not', async () => {
    const s = await store();
    for (let i = 0; i < 200; i++) expect(await s.putGame(saved(i + 1, NOW - 100_000 + i * 10))).toBe('stored');
    expect((await s.listGames()).length).toBe(200);
    expect(await s.putGame(saved(201, NOW))).toBe('stored');
    const ids = (await s.listGames()).map((g) => g.id);
    expect(ids.length).toBe(200);
    expect(ids).not.toContain(gid(1));
    expect(ids).toContain(gid(2));
    expect(ids).toContain(gid(201));
  });
});

describe('criterion 40: retention', () => {
  it('time: a saved game 7,775,999,999 ms after its end stays, one 7,776,000,000 ms after is deleted; a running game stays', async () => {
    const s = await store();
    await s.putGame(saved(1, NOW - (NINETY_DAYS - 1)));
    await s.putGame(saved(2, NOW - NINETY_DAYS));
    await s.putGame(rec(3, { createdAt: 1, updatedAt: 1 }));
    expect(await s.sweepGames(NOW, null)).toBe(1);
    expect((await s.listGames()).map((g) => g.id).sort()).toEqual([gid(1), gid(3)].sort());
  });
  it('count: a sweep deletes the saved games beyond 200, the oldest end first', async () => {
    const s = await store();
    for (let i = 0; i < 205; i++) await rawPut('games', saved(i + 1, NOW - 100_000 + i * 10));
    expect(await s.sweepGames(NOW, null)).toBe(5);
    const ids = (await s.listGames()).map((g) => g.id);
    expect(ids.length).toBe(200);
    expect(ids).not.toContain(gid(5));
    expect(ids).toContain(gid(6));
  });
  const est = (usage: number, quota: number, calls: { n: number }) => async () => {
    calls.n++;
    return { usage, quota };
  };
  async function fifty(s: ContactsStore): Promise<void> {
    for (let i = 0; i < 50; i++) await s.putGame(saved(i + 1, NOW - 50_000 + i * 10));
  }
  it('pressure at 80 %: deletes 20 per transaction, asks the estimate after each, and stops with the 20 newest', async () => {
    const s = await store();
    await fifty(s);
    const sizes: number[] = [];
    const calls = { n: 0 };
    const estimate = async () => {
      sizes.push((await s.listGames()).length);
      calls.n++;
      return { usage: 80, quota: 100 };
    };
    expect(await s.sweepGames(NOW, estimate)).toBe(30);
    expect(sizes).toEqual([50, 30, 20]); // before the first batch, after 20 were deleted, after 10 more; then the floor of 20 holds
    expect(calls.n).toBe(3);
    const left = (await s.listGames()).map((g) => g.id).sort();
    expect(left).toEqual(Array.from({ length: 20 }, (_, i) => gid(31 + i)).sort()); // the 20 newest ends
  });
  it('pressure stops as soon as the estimate falls below 80 %', async () => {
    const s = await store();
    await fifty(s);
    let n = 0;
    const estimate = async () => ({ usage: n++ === 0 ? 85 : 79, quota: 100 });
    expect(await s.sweepGames(NOW, estimate)).toBe(20);
    expect((await s.listGames()).length).toBe(30);
  });
  it.each([
    [8_000, 10_000, true], // ON point: 80 % exactly
    [7_999, 10_000, false], // OFF point: one byte below
    [3, 4, false], // 75 % of a tiny quota: a limit that is a hair below 80 % must not delete
    [4, 5, true], // 80 % of 5
  ])('the 80 %% boundary at the byte: usage %i of quota %i deletes: %s', async (usage, quota, deletes) => {
    const s = await store();
    await fifty(s);
    expect(await s.sweepGames(NOW, async () => ({ usage, quota }))).toBe(deletes ? 30 : 0);
  });
  it('79 % deletes none', async () => {
    const s = await store();
    await fifty(s);
    const calls = { n: 0 };
    expect(await s.sweepGames(NOW, est(79, 100, calls))).toBe(0);
    expect(calls.n).toBe(1);
    expect((await s.listGames()).length).toBe(50);
  });
  it('without an estimate, with a rejecting estimate and with one that reports no quota, only time and count apply', async () => {
    const s = await store();
    await fifty(s);
    expect(await s.sweepGames(NOW, null)).toBe(0);
    expect(await s.sweepGames(NOW, async () => { throw new Error('no'); })).toBe(0);
    expect(await s.sweepGames(NOW, async () => ({}))).toBe(0);
    expect((await s.listGames()).length).toBe(50);
  });
  it('pressure never deletes a running game', async () => {
    const s = await store();
    await s.putGame(rec(99, { createdAt: 1, updatedAt: 1 }));
    for (let i = 0; i < 30; i++) await s.putGame(saved(i + 1, NOW - 50_000 + i * 10));
    await s.sweepGames(NOW, async () => ({ usage: 99, quota: 100 }));
    expect((await s.getGame(gid(99)))!.status).toBe('running');
    expect((await s.listGames()).filter((g) => g.status === 'over').length).toBe(20);
  });
  it('deleteGame deletes a saved game and leaves a running one; deleteAllGames deletes every saved game and leaves the running one', async () => {
    const s = await store();
    await s.putGame(rec(1));
    await s.putGame(saved(2, NOW));
    await s.putGame(saved(3, NOW));
    await s.deleteGame(gid(1));
    expect(await s.getGame(gid(1))).not.toBeNull();
    await s.deleteGame(gid(2));
    expect(await s.getGame(gid(2))).toBeNull();
    await s.deleteAllGames();
    expect((await s.listGames()).map((g) => g.id)).toEqual([gid(1)]);
  });
});

describe('criterion 41: quota', () => {
  function failPuts(times: number): { calls: () => number } {
    const orig = IDBObjectStore.prototype.put;
    let failed = 0;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...a: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'games' && failed < times) {
        failed++;
        throw new DOMException('full', 'QuotaExceededError');
      }
      return orig.apply(this, a);
    });
    return { calls: () => failed };
  }
  it('one QuotaExceededError: the 20 oldest saved games go, and the record is stored', async () => {
    const s = await store();
    for (let i = 0; i < 30; i++) await s.putGame(saved(i + 1, NOW - 50_000 + i * 10));
    const f = failPuts(1);
    expect(await s.putGame(rec(100))).toBe('stored');
    expect(f.calls()).toBe(1);
    expect((await s.getGame(gid(100)))!.status).toBe('running');
    const ids = (await s.listGames()).filter((g) => g.status === 'over').map((g) => g.id);
    expect(ids.sort()).toEqual(Array.from({ length: 10 }, (_, i) => gid(21 + i)).sort());
  });
  it('two failures: `quota`, and the 20 oldest are gone', async () => {
    const s = await store();
    for (let i = 0; i < 30; i++) await s.putGame(saved(i + 1, NOW - 50_000 + i * 10));
    failPuts(2);
    expect(await s.putGame(rec(100))).toBe('quota');
    expect(await s.getGame(gid(100))).toBeNull();
    expect((await s.listGames()).length).toBe(10);
  });
  it('a record that ends a running game and hits the quota twice deletes the running record', async () => {
    const s = await store();
    await s.putGame(rec(1));
    failPuts(2);
    expect(await s.putGame(saved(1, NOW + 1))).toBe('quota');
    expect(await s.getGame(gid(1))).toBeNull();
  });
  it('another error is thrown, not mistaken for the quota', async () => {
    const s = await store();
    const orig = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...a: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'games') throw new DOMException('boom', 'DataError');
      return orig.apply(this, a);
    });
    await expect(s.putGame(rec(1))).rejects.toMatchObject({ name: 'DataError' });
  });
});

describe('a record of a contact that is gone (P5 spec, "Storage": the safety net when the deletion comes from another tab)', () => {
  it("after deleteContact with games 'delete', the write that ends the game as left is refused and the store stays empty; so is a move write", async () => {
    const s = await store();
    expect(await s.putGame(rec(1))).toBe('stored');
    await s.deleteContact(contact.id, { games: 'delete' });
    expect(await s.listGames()).toEqual([]);
    expect(await s.putGame(rec(1, { moves: encodeMoves([...MOVES, cell(7, 8)]) }))).toBe('refused');
    expect(await s.putGame(saved(1, NOW))).toBe('refused');
    expect(await s.listGames()).toEqual([]);
  });
  it('a record with a null contact ID is stored without a contact', async () => {
    const s = await store();
    expect(await s.putGame(saved(5, NOW, withContact(null)))).toBe('stored');
  });
});

describe('contact deletion and reset of the identity (owner decision R6, P2 spec "Transactions")', () => {
  const other = contactOf(2);
  async function withGames(s: ContactsStore): Promise<void> {
    await rawPut('contacts', contact);
    await rawPut('contacts', other);
    await s.putGame(saved(1, NOW - 10));
    await s.putGame(saved(2, NOW - 5));
    await s.putGame(saved(3, NOW - 1, withContact(other.id, 'Bo')));
  }
  const byContact = async (id: string): Promise<IDBValidKey[]> => {
    const db = await rawOpen();
    try {
      return await new Promise((resolve, reject) => {
        const r = db.transaction('games').objectStore('games').index('byContacts').getAllKeys(id);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    } finally {
      db.close();
    }
  };
  it("games: 'delete' deletes that contact's games and no other", async () => {
    const s = await store();
    await withGames(s);
    await s.deleteContact(contact.id, { games: 'delete' });
    expect((await s.listGames()).map((g) => g.id)).toEqual([gid(3)]);
    expect(await rawGet('contacts', contact.id)).toBeUndefined();
  });
  it("games: 'keep' keeps every move, the end and the label, sets contactId to null and leaves the index without the contact", async () => {
    const s = await store();
    await withGames(s);
    await s.deleteContact(contact.id, { games: 'keep' });
    const g1 = await s.getGame(gid(1));
    expect(g1).toEqual({ ...saved(1, NOW - 10), ...withContact(null) });
    expect((await s.getGame(gid(2)))!.seats).toEqual([LOCAL, contactSeat(null)]);
    expect((await s.getGame(gid(3)))!.seats).toEqual([LOCAL, contactSeat(other.id, 'Bo')]);
    expect(await byContact(contact.id)).toEqual([]);
    expect(await byContact(other.id)).toEqual([gid(3)]);
  });
  it('keep ends a running game of the contact as left, because without a contact it cannot be resumed', async () => {
    const s = await store();
    await rawPut('contacts', contact);
    await s.putGame(rec(1));
    await s.deleteContact(contact.id, { games: 'keep' });
    const g = (await s.getGame(gid(1)))!;
    expect(g).toMatchObject({ status: 'over', ...withContact(null), end: { reason: 'left', at: NOW } });
  });
  it('the reset of the identity sets every contactId to null, ends a running game as left and deletes no record', async () => {
    const s = await store();
    await withGames(s);
    await s.putGame(rec(4));
    await s.resetIdentity(testIdentity(9));
    const all = await s.listGames();
    expect(all.length).toBe(4);
    expect(all.every((g) => g.contactIds.length === 0 && g.seats.every((x) => x.kind !== 'contact' || x.contactId === null))).toBe(true);
    expect(all.find((g) => g.id === gid(4))).toMatchObject({ status: 'over', end: { reason: 'left', at: NOW } });
    expect(all.find((g) => g.id === gid(1))).toEqual({ ...saved(1, NOW - 10), ...withContact(null) });
    expect(await byContact(contact.id)).toEqual([]);
  });
  it('a deletion without the choice does not type-check or run: the choice has no default', async () => {
    const s = await store();
    // @ts-expect-error the second argument is required (P2 spec: `deleteContact` has no default for `games`)
    await expect(s.deleteContact(contact.id)).rejects.toBeInstanceOf(RangeError);
  });
});

// ------------------------------------------------------------------------------------------------ without current consent

/*
 * Saved games and contacts while the online mode is off and the data are kept (UI spec docs/plans/2026-12-15-online-ui.spec.md, gaps G1 and G2).
 *
 * Oracle (quoted):
 *  - ADR 0007, "Controls": "while the online mode is off, ... and after withdrawal the only change to the kept data is deleting them."
 *  - UI spec, G1: "standalone `readSavedGames(): Promise<OnlineGameRecord[] | null>` and `readContacts(): Promise<ContactRecord[] | null>`, which open the
 *    existing database as `probeConsent()` does (never create it), read the store `games` or the contacts in a read-only transaction, validate with
 *    `validGame` or `validContact`, close the database, and return `null` when it does not exist".
 *  - UI spec, G2: "standalone `deleteSavedGame(id)` and `deleteAllSavedGames()` that need an existing database, not a current consent, and still
 *    refuse a running game".
 *  - UI spec, state 12.5: the retention sweep, `sweepSavedGames()`, runs where the list is shown, so it needs the same freedom as G2 (the sweep only
 *    deletes). Numbers of the sweep: P5 spec, "Retention of saved games" (90 days, 200 games, 80 %, 20 per transaction, floor of 20).
 *  - UI spec, "Saved games without the online mode", rule 1: the list "sends no request, loads no module of the network tier".
 *  - Least privilege (task rule when the spec is silent): reads and deletes only; no creation or change of games, contacts or keys without consent.
 * Coverage contribution: the standalone functions of store.ts and the unguarded paths of the shared transaction bodies.
 */
describe('without current consent (UI spec G1, G2; ADR 0007 "Controls", row S11 "Keep for later")', () => {
  /** The state of row S11: games stored with consent, then the online mode turned off and the data kept. */
  async function keptData(...games: OnlineGameRecord[]): Promise<ContactsStore> {
    const s = await store();
    for (const g of games) expect(await s.putGame(g)).toBe('stored');
    await optOut();
    return s;
  }
  /** Every store of the database as stored, for "nothing else changed" checks. */
  async function snapshot(): Promise<Record<string, unknown[]>> {
    const out: Record<string, unknown[]> = {};
    for (const name of ['meta', 'contacts', 'pairings', 'seen', 'offerCounts', 'games']) out[name] = await rawAll(name);
    return out;
  }
  const ids = (list: OnlineGameRecord[] | null): string[] => (list ?? []).map((g) => g.id).sort();
  const without = (snap: Record<string, unknown[]>, name: string): Record<string, unknown[]> => ({ ...snap, [name]: [] });

  describe('G1: readSavedGames', () => {
    it('returns null and creates no database when there is none', async () => {
      expect(await readSavedGames()).toBeNull();
      expect(await databaseNames()).toEqual([]);
    });
    it('returns the valid records, newest updatedAt first, and skips a damaged one, with the online mode off', async () => {
      await keptData(saved(1, NOW - 10, { updatedAt: NOW - 10 }), rec(2, { updatedAt: NOW - 5 }), saved(3, NOW));
      await rawPut('games', { id: 'damaged' });
      const meta = await rawGet<{ onlineMode: boolean }>('meta', 'settings');
      expect(meta?.onlineMode).toBe(false); // the state under test is real
      const list = await readSavedGames();
      expect(list!.map((g) => g.id)).toEqual([gid(3), gid(2), gid(1)]); // order of listGames: newest `updatedAt` first
      expect(list![0]).toEqual(saved(3, NOW));
    });
    it('also works while the consent is current', async () => {
      const s = await store();
      await s.putGame(saved(1, NOW));
      expect(ids(await readSavedGames())).toEqual([gid(1)]);
    });
    it('reads in read-only transactions and changes nothing', async () => {
      await keptData(saved(1, NOW), rec(2));
      const before = await snapshot();
      const modes: string[] = [];
      const real = IDBDatabase.prototype.transaction;
      vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...a: Parameters<IDBDatabase['transaction']>) {
        modes.push(String(a[1] ?? 'readonly'));
        return real.apply(this, a);
      });
      expect((await readSavedGames())!.length).toBe(2);
      expect(modes.length).toBeGreaterThan(0); // the spy sees the calls
      expect(modes.every((m) => m === 'readonly')).toBe(true);
      vi.restoreAllMocks();
      expect(await snapshot()).toEqual(before);
    });
    it('returns an empty list, and does not upgrade, for a database of version 1 that has no store `games`', async () => {
      await legacyDatabase(1);
      expect(await readSavedGames()).toEqual([]);
      const db = await rawOpen();
      try {
        expect(db.version).toBe(1);
      } finally {
        db.close();
      }
    });
    it('rejects with StoreUnavailableError "too-new" for a database written by a newer app, and leaves it as it is', async () => {
      await keptData(saved(1, NOW));
      await futureVersion();
      await expect(readSavedGames()).rejects.toMatchObject({ reason: 'too-new' });
      await expect(readSavedGames()).rejects.toBeInstanceOf(StoreUnavailableError);
    });
  });

  describe('G1: readContacts', () => {
    it('returns null and creates no database when there is none', async () => {
      expect(await readContacts()).toBeNull();
      expect(await databaseNames()).toEqual([]);
    });
    it('returns the valid contacts with the online mode off and skips a damaged one', async () => {
      await keptData();
      const second = contactOf(2);
      await rawPut('contacts', second);
      await rawPut('contacts', { id: 'damaged' });
      const list = await readContacts();
      expect(list!.map((c) => c.id).sort()).toEqual([contact.id, second.id].sort());
      expect(list!.find((c) => c.id === second.id)).toEqual(second);
    });
    it('reads in read-only transactions and changes nothing', async () => {
      await keptData();
      const before = await snapshot();
      const modes: string[] = [];
      const real = IDBDatabase.prototype.transaction;
      vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...a: Parameters<IDBDatabase['transaction']>) {
        modes.push(String(a[1] ?? 'readonly'));
        return real.apply(this, a);
      });
      expect((await readContacts())!.length).toBe(1);
      expect(modes.length).toBeGreaterThan(0);
      expect(modes.every((m) => m === 'readonly')).toBe(true);
      vi.restoreAllMocks();
      expect(await snapshot()).toEqual(before);
    });
    it('rejects with StoreUnavailableError "too-new" for a database written by a newer app', async () => {
      await keptData();
      await futureVersion();
      await expect(readContacts()).rejects.toMatchObject({ reason: 'too-new' });
    });
  });

  describe('G2: deleteSavedGame and deleteAllSavedGames', () => {
    it('deleteSavedGame deletes one saved game with the online mode off, leaves the others and a running game, and changes nothing else', async () => {
      await keptData(saved(1, NOW), saved(2, NOW), rec(3));
      const before = await snapshot();
      await deleteSavedGame(gid(1));
      expect((await rawAll<OnlineGameRecord>('games')).map((g) => g.id).sort()).toEqual([gid(2), gid(3)].sort());
      expect(without(await snapshot(), 'games')).toEqual(without(before, 'games')); // consent, settings, identity, contacts untouched
    });
    it('deleteSavedGame refuses a running game', async () => {
      await keptData(rec(1), saved(2, NOW));
      await deleteSavedGame(gid(1));
      expect((await rawGet<OnlineGameRecord>('games', gid(1)))?.status).toBe('running');
    });
    it('deleteSavedGame of an unknown id changes nothing', async () => {
      await keptData(saved(1, NOW));
      await deleteSavedGame(gid(9));
      expect(ids(await readSavedGames())).toEqual([gid(1)]);
    });
    it('deleteAllSavedGames deletes every saved game with the online mode off and leaves a running game and everything else', async () => {
      await keptData(saved(1, NOW), saved(2, NOW), rec(3));
      const before = await snapshot();
      await deleteAllSavedGames();
      expect((await rawAll<OnlineGameRecord>('games')).map((g) => g.id)).toEqual([gid(3)]);
      expect(without(await snapshot(), 'games')).toEqual(without(before, 'games'));
    });
    it('both work while the consent is current', async () => {
      const s = await store();
      await s.putGame(saved(1, NOW));
      await s.putGame(saved(2, NOW));
      await deleteSavedGame(gid(1));
      expect(ids(await readSavedGames())).toEqual([gid(2)]);
      await deleteAllSavedGames();
      expect(await readSavedGames()).toEqual([]);
    });
    it('neither creates a database where there is none', async () => {
      await deleteSavedGame(gid(1));
      await deleteAllSavedGames();
      expect(await databaseNames()).toEqual([]);
    });
    it('deleteSavedGame, deleteAllSavedGames and sweepSavedGames do nothing, and do not upgrade, for a database of version 1 that has no store `games`', async () => {
      await legacyDatabase(1);
      await deleteSavedGame(gid(1));
      await deleteAllSavedGames();
      expect(await sweepSavedGames(NOW, null)).toBe(0);
      const db = await rawOpen();
      try {
        expect(db.version).toBe(1);
      } finally {
        db.close();
      }
    });
    it('both reject with "too-new" for a database written by a newer app and delete nothing', async () => {
      await keptData(saved(1, NOW));
      await futureVersion();
      await expect(deleteSavedGame(gid(1))).rejects.toMatchObject({ reason: 'too-new' });
      await expect(deleteAllSavedGames()).rejects.toMatchObject({ reason: 'too-new' });
      expect(await rawGet('games', gid(1))).toBeDefined();
    });
  });

  describe('sweepSavedGames: the retention of criterion 40 without current consent', () => {
    it('time: a saved game 7,775,999,999 ms after its end stays, one 7,776,000,000 ms after goes; a running game stays', async () => {
      await keptData(saved(1, NOW - (NINETY_DAYS - 1)), saved(2, NOW - NINETY_DAYS), rec(3, { createdAt: 1, updatedAt: 1 }));
      expect(await sweepSavedGames(NOW, null)).toBe(1);
      expect(ids(await readSavedGames())).toEqual([gid(1), gid(3)].sort());
    });
    it('count: 205 saved games shrink to the 200 newest ends', async () => {
      await keptData();
      for (let i = 0; i < 205; i++) await rawPut('games', saved(i + 1, NOW - 100_000 + i * 10));
      expect(await sweepSavedGames(NOW, null)).toBe(5);
      const left = ids(await readSavedGames());
      expect(left.length).toBe(200);
      expect(left).not.toContain(gid(5));
      expect(left).toContain(gid(6));
    });
    it.each([
      [8_000, 10_000, 30], // ON point: 80 % exactly
      [7_999, 10_000, 0], // OFF point: one byte below
    ])('pressure: usage %i of quota %i deletes %i of 50 saved games and keeps the 20 newest', async (usage, quota, deleted) => {
      await keptData();
      for (let i = 0; i < 50; i++) await rawPut('games', saved(i + 1, NOW - 50_000 + i * 10));
      expect(await sweepSavedGames(NOW, async () => ({ usage, quota }))).toBe(deleted);
      expect((await readSavedGames())!.length).toBe(50 - deleted);
      if (deleted > 0) expect(await rawGet('games', gid(31))).toBeDefined();
      if (deleted > 0) expect(await rawGet('games', gid(30))).toBeUndefined();
    });
    it('changes nothing but the games, and creates no database where there is none', async () => {
      expect(await sweepSavedGames(NOW, null)).toBe(0);
      expect(await databaseNames()).toEqual([]);
      await keptData(saved(1, NOW - NINETY_DAYS));
      const before = await snapshot();
      await sweepSavedGames(NOW, null);
      expect(without(await snapshot(), 'games')).toEqual(without(before, 'games'));
    });
    it('rejects with "too-new" for a database written by a newer app and deletes nothing', async () => {
      await keptData(saved(1, NOW - NINETY_DAYS));
      await futureVersion();
      await expect(sweepSavedGames(NOW, null)).rejects.toMatchObject({ reason: 'too-new' });
      expect(await rawGet('games', gid(1))).toBeDefined();
    });
  });

  describe('creation and change still need the current consent', () => {
    it('putGame of an open store rejects with ConsentRequiredError after withdrawal and stores nothing', async () => {
      const s = await keptData(saved(1, NOW));
      const before = await snapshot();
      await expect(s.putGame(saved(2, NOW))).rejects.toBeInstanceOf(ConsentRequiredError);
      await expect(s.putGame(rec(3))).rejects.toBeInstanceOf(ConsentRequiredError);
      expect(await snapshot()).toEqual(before);
    });
    it('the full store keeps its guarded deletes: deleteGame, deleteAllGames and sweepGames reject after withdrawal', async () => {
      const s = await keptData(saved(1, NOW - NINETY_DAYS));
      await expect(s.deleteGame(gid(1))).rejects.toBeInstanceOf(ConsentRequiredError);
      await expect(s.deleteAllGames()).rejects.toBeInstanceOf(ConsentRequiredError);
      await expect(s.sweepGames(NOW, null)).rejects.toBeInstanceOf(ConsentRequiredError);
      expect(await rawGet('games', gid(1))).toBeDefined();
    });
    it('the standalone functions never turn the online mode on, never write the consent and open no store', async () => {
      await keptData(saved(1, NOW));
      const before = await snapshot();
      await readSavedGames();
      await readContacts();
      await deleteSavedGame(gid(9));
      await sweepSavedGames(NOW, null);
      expect(await snapshot()).toEqual(before);
      await expect(openStore()).rejects.toBeInstanceOf(ConsentRequiredError);
    });
  });

  describe('connections', () => {
    it('every standalone function closes its connection: a later upgrade by a newer app is not blocked', async () => {
      const s = await keptData(saved(1, NOW - NINETY_DAYS), saved(2, NOW));
      open.splice(open.indexOf(s), 1);
      s.close(); // the store's own connection would close at versionchange; a leaked standalone one would block the upgrade
      await readSavedGames();
      await readContacts();
      await sweepSavedGames(NOW, null);
      await deleteSavedGame(gid(2));
      await deleteAllSavedGames();
      const outcome = await Promise.race([futureVersion().then(() => 'upgraded'), new Promise((r) => setTimeout(() => r('blocked'), 1500))]);
      expect(outcome).toBe('upgraded');
    });
  });

  describe('no network', () => {
    it('every standalone function runs without a request, a socket or a peer connection', async () => {
      await keptData(saved(1, NOW - NINETY_DAYS), saved(2, NOW));
      const calls: string[] = [];
      const trap = (name: string) => function () { calls.push(name); throw new Error(`${name} must not be called`); };
      vi.stubGlobal('fetch', trap('fetch'));
      vi.stubGlobal('WebSocket', trap('WebSocket'));
      vi.stubGlobal('XMLHttpRequest', trap('XMLHttpRequest'));
      vi.stubGlobal('EventSource', trap('EventSource'));
      vi.stubGlobal('RTCPeerConnection', trap('RTCPeerConnection'));
      vi.stubGlobal('navigator', { ...globalThis.navigator, sendBeacon: trap('sendBeacon') });
      try {
        await readSavedGames();
        await readContacts();
        await sweepSavedGames(NOW, null);
        await deleteSavedGame(gid(2));
        await deleteAllSavedGames();
      } finally {
        vi.unstubAllGlobals();
      }
      expect(calls).toEqual([]);
    });
  });
});

/** Another tab of a newer app upgraded the database: a version beyond the last step of this code. */
async function futureVersion(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, MIGRATIONS.length + 1);
    r.onsuccess = () => {
      r.result.close();
      resolve();
    };
    r.onerror = () => reject(r.error);
  });
}
