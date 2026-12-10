/**
 * The activation of the online mode per page load and per tab (owner decision D8; transport spec, "Activation per page load and per tab";
 * criteria 47 to 50, and the unit half of 54): a page starts offline, only the click takes it online, a stored consent never does, leaving
 * and reloading return to offline, and inside one running session a dropped connection reconnects by itself within the bounded backoff.
 *
 * What is real: `gate.ts`, `consent.ts`, `contacts/store.ts` on `fake-indexeddb`, `transport/index.ts` with its default factories, which
 * call the global `WebSocket`. What is fake: the global `WebSocket` and the other network constructors (counting spies, `testing/network-spies.ts`),
 * the signalling service (`FakeSignalServer`, written from the P3 spec) and time (vitest fake timers for `setTimeout` and `Date`).
 * Expected values: the transport spec (criteria 47 to 50, the state table, "Close codes and reconnect": delays 1, 2, 4 ... s with a factor from 0.8
 * to 1.2, `unreachable` after 10 attempts without `hello`) and owner decision D8. No value comes from the code under test.
 * "Page load" is a fresh module graph (`vi.resetModules`) on the same database: a reload or a second tab. Several test files do not share state.
 * Coverage contribution: the new branches of `gate.ts` (activation states, cancel, end of the instance on its own).
 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Clock, OnlineSettings, StoreChange } from './contract.ts';
import { STORE_CHANNEL } from './contract.ts';
import type { Activation, OpenOnlineResult } from './gate.ts';
import { settle } from './transport/testing/fake-clock.ts';
import { FakeSignalServer } from './transport/testing/fake-server.ts';
import { installNetworkSpies, type NetworkSpies } from './transport/testing/network-spies.ts';

const SIGNAL_URL = 'ws://127.0.0.1:8787/v2/ws';
const FIRST_DELAYS_S = [1, 2, 4, 8, 16, 32, 60, 60, 60, 60]; // spec "Close codes and reconnect", Backoff
const STORE_CHANGES: StoreChange[] = ['consent', 'settings', 'identity', 'contacts', 'pairings', 'deleted'];
const clock: Clock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

let server: FakeSignalServer;
let spies: NetworkSpies;
const pages: { gate: typeof import('./gate.ts') }[] = [];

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

/** A page load: a fresh module graph on the same database. */
async function loadPage(): Promise<{ gate: typeof import('./gate.ts') }> {
  vi.resetModules();
  const page = { gate: await import('./gate.ts') };
  pages.push(page);
  return page;
}

/** Consent given in an earlier page load: the database with a current record, `onlineMode` true and the given settings. */
async function giveConsent(settings: Partial<OnlineSettings> = {}): Promise<void> {
  vi.resetModules();
  const store = await import('./contacts/store.ts');
  await store.optIn('en', clock);
  const s = await store.openStore(clock);
  await s.setSettings({ hideIp: settings.hideIp ?? false, lobbyOnly: settings.lobbyOnly ?? false });
  if (settings.relayNoticeShown) await s.setRelayNoticeShown();
  s.close();
}

/** Lets time and the pending IndexedDB work move on, in real turns of the event loop and fake milliseconds. */
async function advance(ms: number): Promise<void> {
  // in small steps: between two timers the client reads the consent from the store, which needs real turns of the event loop
  const step = ms <= 5000 ? 100 : 1000;
  await settle(10);
  for (let left = ms; left > 0; left -= step) {
    await vi.advanceTimersByTimeAsync(Math.min(step, left));
    await settle(6);
  }
}
async function untilOnline(ready: Extract<OpenOnlineResult, { kind: 'ready' }>): Promise<void> {
  for (let i = 0; i < 100 && ready.online.state().connection.kind !== 'online'; i++) await advance(100);
  expect(ready.online.state().connection.kind).toBe('online');
}
async function click(page: { gate: typeof import('./gate.ts') }): Promise<Extract<OpenOnlineResult, { kind: 'ready' }>> {
  const r = await page.gate.openOnline();
  expect(r.kind).toBe('ready');
  const ready = r as Extract<OpenOnlineResult, { kind: 'ready' }>;
  await untilOnline(ready);
  return ready;
}
const post = async (what: StoreChange): Promise<void> => {
  const ch = new BroadcastChannel(STORE_CHANNEL);
  ch.postMessage(what);
  ch.close();
  await advance(50);
};

describe('criterion 47: a stored consent does not activate', () => {
  const combos: Partial<OnlineSettings>[] = [];
  for (const hideIp of [false, true]) for (const lobbyOnly of [false, true]) for (const relayNoticeShown of [false, true]) combos.push({ hideIp, lobbyOnly, relayNoticeShown });
  it.each(combos)('with current consent and settings %j, loading the gate and every StoreChange leave the page offline and call no network entry point', async (settings) => {
    await giveConsent(settings);
    const page = await loadPage();
    expect(page.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: false });
    await advance(30_000);
    for (const what of STORE_CHANGES) {
      await post(what);
      expect(page.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: false });
    }
    expect(spies.counts).toEqual({ WebSocket: 0, RTCPeerConnection: 0, fetch: 0, XMLHttpRequest: 0, EventSource: 0, sendBeacon: 0, 'locks.request': 0 });
    expect(server.attempts).toEqual([]);
  });

  it('positive control: the click on the same database opens exactly one socket (a spy that never counts would also read zero)', async () => {
    await giveConsent();
    const page = await loadPage();
    await click(page);
    expect(spies.counts.WebSocket).toBe(1);
  });
});

describe('criterion 48: the states', () => {
  it('with a current consent the click reports activating, then online', async () => {
    await giveConsent();
    const page = await loadPage();
    const seen: Activation[] = [];
    page.gate.onActivation((a) => seen.push(a));
    const ready = await click(page);
    expect(seen).toEqual([{ kind: 'activating' }, { kind: 'online' }]);
    expect(page.gate.activation()).toEqual({ kind: 'online' });
    expect(ready.online.state().connection.kind).toBe('online');
  });

  it('without a consent the click reports activating, then offline-default, and no network entry point is called', async () => {
    vi.resetModules();
    const page = await loadPage(); // no database at all
    const seen: Activation[] = [];
    page.gate.onActivation((a) => seen.push(a));
    expect(await page.gate.openOnline()).toEqual({ kind: 'consent-required' });
    expect(seen).toEqual([{ kind: 'activating' }, { kind: 'offline-default', leaderGone: false }]);
    expect(spies.total()).toBe(0);
  });

  it('a build without a valid signal URL reports activating, then offline-default and imports no store', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', 'http://signal.example.test/');
    const page = await loadPage();
    const seen: Activation[] = [];
    page.gate.onActivation((a) => seen.push(a));
    expect(await page.gate.openOnline()).toEqual({ kind: 'not-configured' });
    expect(seen).toEqual([{ kind: 'activating' }, { kind: 'offline-default', leaderGone: false }]);
    expect(spies.total()).toBe(0);
  });

  it('leaveOnline in online reports leaving, then offline-default, and the socket is closed with code 1000 before it returns', async () => {
    await giveConsent();
    const page = await loadPage();
    await click(page);
    const seen: Activation[] = [];
    page.gate.onActivation((a) => seen.push(a));
    const conn = server.last;
    expect(conn.open).toBe(true);
    page.gate.leaveOnline();
    expect(conn.closedByClient?.code).toBe(1000); // synchronously: nothing awaited since the call
    expect(seen).toEqual([{ kind: 'leaving' }, { kind: 'offline-default', leaderGone: false }]);
    expect(page.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: false });
  });

  it('leaveOnline in offline-default does nothing and reports nothing', async () => {
    const page = await loadPage();
    const seen: Activation[] = [];
    page.gate.onActivation((a) => seen.push(a));
    page.gate.leaveOnline();
    expect(seen).toEqual([]);
  });

  it('leaveOnline during activating ends in offline-default, the pending call reports it, and the instance that is created has no open socket', async () => {
    await giveConsent();
    const page = await loadPage();
    const seen: Activation[] = [];
    page.gate.onActivation((a) => seen.push(a));
    const pending = page.gate.openOnline();
    expect(page.gate.activation()).toEqual({ kind: 'activating' });
    page.gate.leaveOnline();
    expect(page.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: false });
    expect(await pending).toEqual({ kind: 'cancelled' });
    await advance(5000);
    expect(seen.map((a) => a.kind)).toEqual(['activating', 'offline-default']);
    expect(page.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: false });
    expect(server.live).toEqual([]);
  });

  it('a second click while activating shares the first result; a second click while online returns the same instance', async () => {
    await giveConsent();
    const page = await loadPage();
    const [a, b] = await Promise.all([page.gate.openOnline(), page.gate.openOnline()]);
    expect(a.kind).toBe('ready');
    expect(b).toBe(a);
    const c = await page.gate.openOnline();
    expect(c).toBe(a);
    await advance(200);
    expect(spies.counts.WebSocket).toBe(1);
  });

  it('when the consent ends in another tab the instance shuts itself down and the page reports leaving, then offline-default', async () => {
    await giveConsent();
    const page = await loadPage();
    const ready = await click(page);
    const seen: Activation[] = [];
    page.gate.onActivation((a) => seen.push(a));
    const store = await import('./contacts/store.ts');
    await store.optOut(clock); // broadcasts consent and settings
    await advance(500);
    expect(ready.online.state().connection.kind).toBe('off');
    expect(seen).toEqual([{ kind: 'leaving' }, { kind: 'offline-default', leaderGone: false }]);
    expect(server.live).toEqual([]);
  });
});

describe('criterion 49: after leaving, only a click connects', () => {
  it('over 10 minutes with a service that accepts every socket, and with every browser event, no entry point is called; a new click opens one socket', async () => {
    await giveConsent();
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const added: string[] = [];
    const removed: string[] = [];
    vi.stubGlobal('addEventListener', (n: string, f: () => void) => (added.push(n), win.addEventListener(n, f)));
    vi.stubGlobal('removeEventListener', (n: string, f: () => void) => (removed.push(n), win.removeEventListener(n, f)));
    vi.stubGlobal('document', {
      get visibilityState() {
        return doc.visibilityState;
      },
      addEventListener: (n: string, f: () => void) => (added.push(`document:${n}`), doc.addEventListener(n, f)),
      removeEventListener: (n: string, f: () => void) => (removed.push(`document:${n}`), doc.removeEventListener(n, f)),
    });
    const page = await loadPage();
    await click(page);
    expect(added).toEqual(expect.arrayContaining(['online', 'document:visibilitychange'])); // control: the browser events were wired while online
    page.gate.leaveOnline();
    const after = { ...spies.counts };
    for (let i = 0; i < 10; i++) {
      await advance(60_000);
      win.dispatchEvent(new Event('online'));
      win.dispatchEvent(new Event('focus'));
      doc.dispatchEvent(new Event('visibilitychange'));
      await post(STORE_CHANGES[i % STORE_CHANGES.length]!);
    }
    for (const what of STORE_CHANGES) await post(what);
    expect(spies.counts).toEqual(after);
    expect(removed).toEqual(expect.arrayContaining(['online', 'document:visibilitychange'])); // the listeners went with the instance
    expect(page.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: false });
    const second = await page.gate.openOnline();
    expect(second.kind).toBe('ready');
    await advance(2000);
    expect(spies.counts.WebSocket).toBe(after.WebSocket + 1);
  });
});

describe('reload and new tab (D8; the unit half of criterion 54)', () => {
  it('a reload of an online page starts offline: no socket within 30 s and after every browser event, then one click opens one socket', async () => {
    await giveConsent();
    const first = await loadPage();
    await click(first);
    first.gate.leaveOnline(); // the closed page: its instance ends and its lock is released, so nothing stale is left to become the leader
    const before = spies.counts.WebSocket;
    const locksBefore = spies.counts['locks.request'];
    expect(locksBefore).toBeGreaterThan(0); // control: the click of the first page asked for the lock
    const reloaded = await loadPage();
    expect(reloaded.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: false });
    await advance(30_000);
    for (const what of STORE_CHANGES.filter((w) => w !== 'deleted')) await post(what); // `deleted` would end instances: checked in its own test
    expect(spies.counts.WebSocket).toBe(before);
    expect(spies.counts['locks.request']).toBe(locksBefore);
    await click(reloaded);
    expect(spies.counts.WebSocket).toBe(before + 1);
  });

  it('a second tab that opens while the first is online starts in offline-default and constructs nothing', async () => {
    await giveConsent();
    const first = await loadPage();
    await click(first);
    const before = { ...spies.counts };
    const second = await loadPage();
    await advance(30_000);
    expect(second.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: false });
    expect(spies.counts).toEqual(before);
    expect(first.gate.activation()).toEqual({ kind: 'online' }); // its own activation changes nothing in the other tab
  });
});

describe('criterion 51: a follower whose leader ended reports `leaderGone`', () => {
  it('the follower ends in offline-default with leaderGone true and opens no socket; a tab that left on its own click has leaderGone false', async () => {
    await giveConsent();
    const a = await loadPage();
    await click(a);
    const b = await loadPage();
    const rb = await b.gate.openOnline();
    expect(rb.kind).toBe('ready');
    if (rb.kind !== 'ready') return;
    await advance(1000);
    expect(rb.online.state().connection.kind).toBe('follower');
    const seen: Activation[] = [];
    b.gate.onActivation((x) => seen.push(x));
    const sockets = spies.counts.WebSocket;
    a.gate.leaveOnline(); // the leader's tab ends
    await advance(2000);
    expect(b.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: true });
    expect(seen.at(-1)).toEqual({ kind: 'offline-default', leaderGone: true });
    expect(spies.counts.WebSocket).toBe(sockets);
    // the next click of the user starts a normal session; leaving by own click reports false
    await click(b);
    b.gate.leaveOnline();
    expect(b.gate.activation()).toEqual({ kind: 'offline-default', leaderGone: false });
  });
});

describe('criterion 50: inside one running session a drop reconnects by itself, within the backoff', () => {
  it('after close 1006 a new socket opens within 0.8 to 1.2 s, with no click, and the page stays online', async () => {
    await giveConsent();
    const page = await loadPage();
    const ready = await click(page);
    const first = server.last;
    const t0 = Date.now();
    server.closeFromServer(first, 1006);
    await advance(799);
    expect(server.conns).toHaveLength(1);
    await advance(1200 - 799 + 5);
    expect(server.conns).toHaveLength(2);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(800);
    await advance(500 + 3000); // the connect delay of the new connection
    expect(ready.online.state().connection.kind).toBe('online');
    expect(page.gate.activation()).toEqual({ kind: 'online' });
  });

  it('after the 10th attempt without hello no socket opens within 10 minutes; retryNow reconnects', async () => {
    await giveConsent();
    const page = await loadPage();
    const ready = await click(page);
    server.opts.refuseUpgrade = true;
    server.closeFromServer(server.last, 1006);
    const total = FIRST_DELAYS_S.reduce((a, b) => a + b, 0) * 1.2 + 5; // the latest moment of the 10th attempt
    await advance(total * 1000);
    expect(spies.counts.WebSocket).toBe(1 + 10);
    expect(ready.online.state().connection.kind).toBe('unreachable');
    await advance(600_000);
    expect(spies.counts.WebSocket).toBe(1 + 10);
    // a need that starts while `unreachable` starts no attempt either (spec "Close codes and reconnect")
    const releases = [ready.online.need('lobby'), ready.online.need('game'), ready.online.mailbox.needPairing()];
    await advance(600_000);
    expect(spies.counts.WebSocket).toBe(1 + 10);
    expect(ready.online.state().connection.kind).toBe('unreachable');
    for (const r of releases) r();
    server.opts.refuseUpgrade = false;
    ready.online.retryNow();
    await advance(1000 + 3000); // the connect delay
    expect(spies.counts.WebSocket).toBe(1 + 10 + 1);
    expect(ready.online.state().connection.kind).toBe('online');
  });
});
