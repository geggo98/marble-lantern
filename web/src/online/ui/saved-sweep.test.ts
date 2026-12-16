// @vitest-environment jsdom
/**
 * The sweep that runs when the local tier loads, and the number that the notice of state 12.5 names (UI spec, flow 12, state 12.5 and criterion 53).
 * Oracle: the P5 spec, "Retention of saved games": a game goes 90 days after its end (7,776,000,000 ms), at most 200 stay (the oldest go), and under storage pressure (usage at or above 80 % of the quota) the oldest go
 * in batches of 20 with a floor of the newest 20; the notice says "ran short of storage" (gallery 12.5), so it names only the games that pressure deleted. It shows once per page load; a sweep that fails counts 0 (UI spec,
 * state 12.5); a database that does not exist counts 0 (gap G2).
 * Contribution: `saved-sweep.ts` (the pressure count, the memo of one sweep per page load, the once of the notice).
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readSavedGames } from '../contacts/store.ts';
import { freshIndexedDb } from '../contacts/testing.ts';
import { resetSweepForTests, startSweep, sweepNoticeOnce } from './saved-sweep';
import { savedRecord, seed } from './testing/saved-games';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 16, 12, 0);
const fresh = (n: number): ReturnType<typeof savedRecord> => savedRecord(n, NOW - n * 1000);
const old = (n: number): ReturnType<typeof savedRecord> => savedRecord(n, NOW - 90 * DAY - n * 1000); // ended 90 days ago and a little more: past the limit
const clock = (): number => NOW;
const pressured = async (): Promise<{ usage: number; quota: number }> => ({ usage: 80, quota: 100 }); // exactly 80 %: the rule applies from there
beforeEach(() => {
  freshIndexedDb();
  resetSweepForTests();
});

describe('the count that the notice names: only the games that storage pressure deleted', () => {
  it('a game older than 90 days goes, and the notice names none (the age is not a shortage of storage)', async () => {
    await seed([old(1), old(2), fresh(3)]);
    expect(await startSweep({ now: clock, estimate: null })).toBe(0);
    expect(((await readSavedGames()) ?? []).map((r) => r.id)).toHaveLength(1); // the two old games are gone: the sweep ran
  });
  it('under pressure the oldest go in batches of 20, and the newest 20 stay; the notice names them', async () => {
    await seed(Array.from({ length: 30 }, (_, i) => fresh(i + 1)));
    expect(await startSweep({ now: clock, estimate: pressured })).toBe(10);
    expect((await readSavedGames())!).toHaveLength(20);
  });
  it('a store at 79 % of its quota is not under pressure (both sides of the 80 % boundary)', async () => {
    await seed(Array.from({ length: 30 }, (_, i) => fresh(i + 1)));
    expect(await startSweep({ now: clock, estimate: async () => ({ usage: 79, quota: 100 }) })).toBe(0);
    expect((await readSavedGames())!).toHaveLength(30);
  });
  it('the 201st game goes by the count rule, which is no pressure: 0 named', async () => {
    await seed(Array.from({ length: 201 }, (_, i) => fresh(i + 1)));
    expect(await startSweep({ now: clock, estimate: null })).toBe(0);
    expect((await readSavedGames())!).toHaveLength(200);
  });
  it('age, count and pressure together: only the pressure part is named', async () => {
    await seed([old(300), old(301), ...Array.from({ length: 205 }, (_, i) => fresh(i + 1))]); // 2 old, 205 fresh: the count rule takes 5
    expect(await startSweep({ now: clock, estimate: pressured })).toBe(180); // 200 stay after age and count; pressure takes 180 of them above the floor of 20
    expect((await readSavedGames())!).toHaveLength(20);
  });
});

describe('the 90 days are exact (the ON and OFF points of the age rule: the store deletes at `now - end >= 90 days`)', () => {
  const thirty = (): ReturnType<typeof savedRecord>[] => Array.from({ length: 30 }, (_, i) => fresh(i + 1));
  it('a game that ended exactly 90 days ago is deleted by its age, so the pressure part is 10 of the 11 that the sweep took', async () => {
    await seed([...thirty(), savedRecord(99, NOW - 90 * DAY)]);
    expect(await startSweep({ now: clock, estimate: pressured })).toBe(10);
    expect((await readSavedGames())!).toHaveLength(20);
  });
  it('a game one millisecond younger stays by its age, so storage pressure takes it with the 10 others: 11 named', async () => {
    await seed([...thirty(), savedRecord(99, NOW - 90 * DAY + 1)]);
    expect(await startSweep({ now: clock, estimate: pressured })).toBe(11);
    expect((await readSavedGames())!).toHaveLength(20);
  });
});

describe('one sweep per page load; a failure counts 0; no database counts 0', () => {
  it('runs once: the second call returns the first result and asks the storage estimate once', async () => {
    await seed(Array.from({ length: 30 }, (_, i) => fresh(i + 1)));
    const estimate = vi.fn(pressured);
    const first = await startSweep({ now: clock, estimate });
    const calls = estimate.mock.calls.length;
    expect(await startSweep({ now: clock, estimate })).toBe(first);
    expect(estimate.mock.calls.length).toBe(calls);
  });
  it('a sweep that rejects counts 0', async () => {
    await seed([fresh(1)]);
    expect(await startSweep({ now: clock, estimate: null, sweep: async () => Promise.reject(new Error('quota')) })).toBe(0);
  });
  it('a database that does not exist counts 0 and creates none', async () => {
    expect(await startSweep({ now: clock, estimate: pressured })).toBe(0);
    expect((await (indexedDB as unknown as { databases(): Promise<unknown[]> }).databases()).length).toBe(0);
  });
});

describe('the notice shows once per page load', () => {
  it('names the count the first time and 0 afterwards', async () => {
    await seed(Array.from({ length: 30 }, (_, i) => fresh(i + 1)));
    await startSweep({ now: clock, estimate: pressured });
    expect(await sweepNoticeOnce()).toBe(10);
    expect(await sweepNoticeOnce()).toBe(0);
  });
  it('is 0 when nothing was deleted for pressure, and then it may still be asked again later without a number', async () => {
    await seed([fresh(1)]);
    await startSweep({ now: clock, estimate: null });
    expect(await sweepNoticeOnce()).toBe(0);
  });
});
