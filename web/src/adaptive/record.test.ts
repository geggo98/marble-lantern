// Requirements: record.ts header (key ml.games.v1, newest 200 records, moves of the newest 50, strict loading, memory fallback).
import { describe, expect, it } from 'vitest';
import { GAMES_KEY, GAMES_MAX, MOVES_MAX, appendGame, browserGameStore, parseGames, serializeGames, trimRecords } from './record';
import type { GameRecord } from './record';

const rec = (i: number, withMoves = true): GameRecord => ({
  v: 1, id: `g${i}`, profile: 'p1', type: '2p-adj-r4', date: '2026-12-19T10:00:00.000Z',
  seats: [{ kind: 'human', profile: 'p1' }, { kind: 'engine', engine: 'cpp-wasm', engineVersion: 'abc', style: 'classic', rung: 'n5000', nodes: 5000, errorBudget: 0 }],
  result: { kind: 'win', winner: 0, plies: 80, distances: [0, 12] },
  flags: { undos: 0, guideLevel: 0, swapped: false, loaded: false, changedMidGame: false, adjudicated: false, guest: false },
  counted: true, score: 1, rating: { before: 1000, after: 1080, k: 160, tableVersion: 1 },
  ...(withMoves ? { moves: `g=v1;${i}` } : {}),
});
const fake = (): Storage => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 } as Storage;
};

describe('serialisation', () => {
  it('round-trips and carries the version', () => {
    const list = [rec(1), rec(2, false)];
    const text = serializeGames(list);
    expect(JSON.parse(text).v).toBe(1);
    expect(parseGames(text)).toEqual(list);
  });
  it('201st record drops the oldest', () => {
    const list = Array.from({ length: GAMES_MAX + 1 }, (_, i) => rec(i));
    const back = parseGames(serializeGames(list));
    expect(back).toHaveLength(200);
    expect(back[0]!.id).toBe('g1');
    expect(back[199]!.id).toBe('g200');
  });
  it('moves only for the newest 50: with 55 records the 5 oldest lose their moves, records stay', () => {
    const back = parseGames(serializeGames(Array.from({ length: 55 }, (_, i) => rec(i))));
    expect(back).toHaveLength(55);
    expect(MOVES_MAX).toBe(50);
    expect(back.slice(0, 5).every((r) => r.moves === undefined)).toBe(true);
    expect(back.slice(5).every((r) => typeof r.moves === 'string')).toBe(true);
  });
  it('trimRecords does not change its input', () => {
    const list = Array.from({ length: 60 }, (_, i) => rec(i));
    trimRecords(list);
    expect(list[0]!.moves).toBe('g=v1;0');
  });
});

describe('loading is strict and never throws', () => {
  it('garbage gives an empty list', () => {
    for (const t of [null, '', '{', 'null', '[]', '{"v":2,"games":[]}', '{"v":1}', '{"v":1,"games":"x"}']) expect(parseGames(t)).toEqual([]);
  });
  it('a malformed record is dropped, the valid ones stay', () => {
    const bad = [{ ...rec(1), v: 2 }, { ...rec(2), score: 'x' }, { ...rec(3), seats: [] }, { ...rec(4), result: { kind: 'nonsense', plies: 1 } }, 5, null, { ...rec(6), flags: {} }];
    const text = JSON.stringify({ v: 1, games: [rec(0), ...bad, rec(9)] });
    expect(parseGames(text).map((r) => r.id)).toEqual(['g0', 'g9']);
  });
});

describe('browserGameStore', () => {
  it('saves under ml.games.v1 and another store reads it back', () => {
    const s = fake();
    appendGame(browserGameStore(() => s), rec(1));
    expect(GAMES_KEY).toBe('ml.games.v1');
    expect(s.getItem(GAMES_KEY)).not.toBeNull();
    expect(browserGameStore(() => s).load()).toEqual([rec(1)]);
  });
  it('appending 201 records keeps 200', () => {
    const storage = fake();
    const store = browserGameStore(() => storage);
    for (let i = 0; i < 201; i++) appendGame(store, rec(i, false));
    const all = store.load();
    expect(all).toHaveLength(200);
    expect(all[0]!.id).toBe('g1');
  });
  it('malformed JSON in storage gives an empty store without throwing', () => {
    const s = fake();
    s.setItem(GAMES_KEY, '{not json');
    expect(browserGameStore(() => s).load()).toEqual([]);
  });
  it('keeps working in memory when storage is missing or throws', () => {
    for (const storage of [() => null, () => { throw new Error('blocked'); }]) {
      const store = browserGameStore(storage);
      expect(store.load()).toEqual([]);
      appendGame(store, rec(1));
      expect(store.load()).toEqual([rec(1)]);
    }
    const full: Storage = { ...fake(), getItem: () => null, setItem: () => { throw new Error('quota'); } };
    const store = browserGameStore(() => full);
    store.save([rec(2)]); // must not throw
  });
});

// Requirement (D5): after a failed write the memory copy stays the truth; a stale stored value must not overwrite it.
describe('lost writes (ml.games.v1)', () => {
  const failing = (stored: string | null, getThrows = false): Storage => ({
    getItem: () => { if (getThrows) throw new Error('blocked'); return stored; },
    setItem: () => { throw new Error('quota'); },
  }) as unknown as Storage;
  it('setItem throws, getItem works: the next load returns the unsaved record', () => {
    const store = browserGameStore(() => failing(serializeGames([rec(1)])));
    appendGame(store, rec(2));
    expect(store.load().map((r) => r.id)).toEqual(['g1', 'g2']);
    appendGame(store, rec(3));
    expect(store.load().map((r) => r.id)).toEqual(['g1', 'g2', 'g3']);
  });
  it('setItem and getItem throw: the memory copy serves as before', () => {
    const store = browserGameStore(() => failing(null, true));
    appendGame(store, rec(2));
    expect(store.load().map((r) => r.id)).toEqual(['g2']);
  });
});
