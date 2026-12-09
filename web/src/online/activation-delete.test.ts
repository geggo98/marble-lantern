/**
 * Claim B: `deleteAllOnlineData()` in every activation state (offline-default, activating at each await of `start()`, online leader, online follower)
 * ends with no database `marble-lantern-online`, every instance shut down and every tab in offline-default.
 * Oracle: ADR 0007, "Controls", row "Delete everything" (nothing of the online mode stays on the device, and the tabs end their online mode) and transport spec
 * "Activation per page load and per tab" (a tab without an instance is offline-default). Expected values come from these, not from the code.
 * Contribution: the `mustExist` branch of `open()` in contacts/store.ts (a deletion between the consent check and the versioned open must not re-create the database)
 * and the shutdown paths of gate.ts for a deletion; activation.test.ts checks the 'deleted' change only for an online tab.
 * Harness: as in activation.test.ts (fresh module graph per page load on `fake-indexeddb`, fake timers, counting spies, fake service).
 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Clock } from './contract.ts';
import { settle } from './transport/testing/fake-clock.ts';
import { FakeSignalServer } from './transport/testing/fake-server.ts';
import { installNetworkSpies, type NetworkSpies } from './transport/testing/network-spies.ts';

const SIGNAL_URL = 'ws://127.0.0.1:8787/v2/ws';
const DB = 'marble-lantern-online';
const clock: Clock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

let server: FakeSignalServer;
let spies: NetworkSpies;
type Page = { gate: typeof import('./gate.ts'); store: typeof import('./contacts/store.ts') };
const pages: Page[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(Date.UTC(2026, 11, 8, 12, 0, 0));
  vi.stubEnv('VITE_ML_SIGNAL_URL', SIGNAL_URL);
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  server = new FakeSignalServer(clock);
  spies = installNetworkSpies({ sockets: server.sockets });
});
afterEach(() => {
  for (const p of pages.splice(0)) p.gate.leaveOnline();
  spies.uninstall();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function loadPage(): Promise<Page> {
  vi.resetModules();
  const page = { gate: await import('./gate.ts'), store: await import('./contacts/store.ts') };
  pages.push(page);
  return page;
}
async function giveConsent(): Promise<void> {
  vi.resetModules();
  const store = await import('./contacts/store.ts');
  await store.optIn('en', clock);
  const s = await store.openStore(clock);
  await s.setSettings({ hideIp: false, lobbyOnly: false });
  s.close();
}
async function advance(ms: number): Promise<void> {
  await settle(10);
  for (let left = ms; left > 0; left -= 100) {
    await vi.advanceTimersByTimeAsync(Math.min(100, left));
    await settle(6);
  }
}
const databases = async (): Promise<string[]> => (await indexedDB.databases()).map((d) => d.name ?? '');
async function expectDeletedEverywhere(pagesToCheck: Page[]): Promise<void> {
  await advance(2000);
  expect(await databases(), 'no database is left, none was re-created').not.toContain(DB);
  for (const p of pagesToCheck) expect(p.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: expect.any(Boolean) });
  expect(server.live, 'every socket is closed').toEqual([]);
}

describe('deleteAllOnlineData in every activation state', () => {
  it('offline-default: the database goes, the page stays offline and constructs nothing', async () => {
    await giveConsent();
    const page = await loadPage();
    expect(await databases(), 'control: the database exists before').toContain(DB);
    expect(await page.store.deleteAllOnlineData()).toBe('deleted');
    await expectDeletedEverywhere([page]);
    expect(page.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: false });
    expect(spies.counts.WebSocket).toBe(0);
  });

  it('activating: a deletion after k turns of the event loop, for k = 0 to 40, ends offline with no database and no open socket', async () => {
    const outcomes = new Set<string>();
    for (let k = 0; k <= 40; k++) {
      (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
      server = new FakeSignalServer(clock);
      spies.uninstall();
      spies = installNetworkSpies({ sockets: server.sockets });
      await giveConsent();
      const page = await loadPage();
      const click = page.gate.openOnline();
      await settle(k);
      const state = page.gate.activation().kind;
      void page.store.deleteAllOnlineData();
      const result = await click.catch((e: unknown) => ({ kind: `threw ${String(e)}` }));
      outcomes.add(`${state} -> ${result.kind}`);
      await advance(3000);
      expect(await databases(), `k=${k}: database`).not.toContain(DB);
      expect(page.gate.activation(), `k=${k}: state`).toEqual({ kind: 'offline-default', leaderGone: false });
      expect(server.live, `k=${k}: sockets`).toEqual([]);
      page.gate.leaveOnline();
    }
    // control: the loop passed through the early and the late states of start(), so it did not test only one await
    expect([...outcomes].some((o) => o.startsWith('activating'))).toBe(true);
    expect([...outcomes].some((o) => o.includes('ready') || o.startsWith('online'))).toBe(true);
  }, 120_000);

  it('online leader: the instance shuts down, the socket closes, the page is offline-default and no database remains', async () => {
    await giveConsent();
    const page = await loadPage();
    const ready = await page.gate.openOnline();
    expect(ready.kind).toBe('ready');
    await advance(2000);
    expect(server.live.length, 'control: online').toBe(1);
    expect(await page.store.deleteAllOnlineData()).toBe('deleted');
    await expectDeletedEverywhere([page]);
    if (ready.kind === 'ready') expect(ready.online.state().connection.kind).toBe('off');
  });

  it('online follower: the leader and the follower both end offline-default, with no socket and no database', async () => {
    await giveConsent();
    const leader = await loadPage();
    await leader.gate.openOnline();
    await advance(2000);
    const follower = await loadPage();
    const rf = await follower.gate.openOnline();
    expect(rf.kind).toBe('ready');
    await advance(1000);
    if (rf.kind === 'ready') expect(rf.online.state().connection.kind, 'control: a follower').toBe('follower');
    expect(await follower.store.deleteAllOnlineData()).toBe('deleted');
    await expectDeletedEverywhere([leader, follower]);
  });
});
