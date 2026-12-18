// The loader of the network tier (UI spec, "Loading the tiers", item 2; criterion 85; owner decision D8).
// Oracle: spec item 2: "`goOnline()` calls `openOnline()` of `gate.ts` before its first `await`, so the call stays in the task of the click. When `openOnline()` returns `ready`, `goOnline()` imports
// `network-entry.ts` and creates the instances of this activation: one `createPairing({ store, mailbox: online.mailbox })` and one `createOnlineGames(deps)`. Any other result of `openOnline()` loads
// nothing and resolves unchanged. When `onActivation()` reports `offline-default` again, `load-network.ts` disposes the pairing and the games and `session()` returns `null`."
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Activation, OpenOnlineResult } from '../gate.ts';

const calls = vi.hoisted(() => ({ opened: 0, entryLoaded: 0, pairings: [] as unknown[], games: [] as unknown[], gameDeps: [] as Record<string, unknown>[], bridges: [] as { games: unknown; contacts: () => Promise<unknown> }[], gameBridges: [] as Record<string, unknown>[], order: [] as string[] }));
let activationNow: Activation = { kind: 'offline-default', leaderGone: false };
let activationListener: ((a: Activation) => void) | null = null;
let openResult: Promise<OpenOnlineResult>;
vi.mock('../gate.ts', () => ({
  // as the gate: `activating` at once, `online` when the instance is ready (unless the tab left meanwhile)
  openOnline: vi.fn(() => {
    calls.opened++;
    calls.order.push('openOnline');
    activationNow = { kind: 'activating' };
    return openResult.then((r) => {
      if (r.kind === 'ready' && activationNow.kind === 'activating') activationNow = { kind: 'online' };
      return r;
    });
  }),
  leaveOnline: vi.fn(() => calls.order.push('leaveOnline')),
  activation: () => activationNow,
  onActivation: (l: (a: Activation) => void) => ((activationListener = l), () => (activationListener = null)),
}));
/** The network tier as a double that counts its loads; registered again after every `vi.resetModules()`. */
const mockEntry = (): void => void vi.doMock('./network-entry.ts', () => {
  calls.entryLoaded++;
  return {
    createPairing: vi.fn((d: { mailbox: unknown }) => {
      const p = { id: calls.pairings.length, mailbox: d.mailbox, start: vi.fn(async () => void calls.order.push('pairing.start')), close: vi.fn(() => calls.order.push('pairing.close')), resetIdentity: vi.fn() };
      calls.pairings.push(p);
      return p;
    }),
    createOnlineGames: vi.fn(async (d: { online: unknown }) => {
      calls.gameDeps.push(d);
      const g = { id: calls.games.length, online: d.online, shutdown: vi.fn(() => calls.order.push('games.shutdown')), leave: vi.fn(async () => undefined) };
      calls.games.push(g);
      return g;
    }),
    // the bridge of the game screen (slice 4): the slots of the play screen follow the game while it is on the board
    startGameBridge: vi.fn((d: Record<string, unknown>) => {
      calls.gameBridges.push(d);
      calls.order.push('gamebridge.start');
      return () => void calls.order.push('gamebridge.stop');
    }),
    browserBridgeDeps: vi.fn(() => ({ goLobby: vi.fn(), openContactPage: vi.fn(), openNewTab: vi.fn(), href: () => 'https://game.example/', copy: vi.fn() })),
    // the bridge of the notice of an incoming challenge (state 7.10): started with the games, stopped with them
    startNoticeBridge: vi.fn((d: { games: unknown; contacts: () => Promise<unknown> }) => {
      calls.bridges.push(d);
      calls.order.push('bridge.start');
      return () => void calls.order.push('bridge.stop');
    }),
  };
});

const online = { mailbox: { fake: 'mailbox' } } as never;
const contactsOfStore = vi.fn(async () => [{ id: 'g', name: 'Grandma' }]);
const store = { fake: 'store', contacts: contactsOfStore } as never;
const ready: OpenOnlineResult = { kind: 'ready', online, store };

async function fresh() {
  vi.resetModules();
  mockEntry();
  return import('./load-network');
}
beforeEach(() => {
  calls.opened = 0;
  calls.entryLoaded = 0;
  calls.pairings = [];
  calls.games = [];
  calls.gameDeps = [];
  calls.bridges = [];
  calls.gameBridges = [];
  calls.order = [];
  activationNow = { kind: 'offline-default', leaderGone: false };
  activationListener = null;
  openResult = Promise.resolve(ready);
});
const host = { controller: {} as never, ensureVariant: async () => true, checkPosition: async () => 'playable' as const, chooseMove: async () => 0 };

describe('goOnline (criterion 85)', () => {
  it('calls openOnline() in the task of the click: before its first await', async () => {
    const { goOnline } = await fresh();
    const p = goOnline();
    expect(calls.opened).toBe(1); // synchronously, before any microtask ran
    expect(calls.entryLoaded).toBe(0);
    await p;
  });
  it.each([{ kind: 'consent-required' }, { kind: 'not-configured' }, { kind: 'cancelled' }, { kind: 'failed', reason: 'store' }, { kind: 'failed', reason: 'shared-origin' }] as OpenOnlineResult[])('a result "%s" loads no chunk of the network tier and comes back unchanged', async (r) => {
    openResult = Promise.resolve(r);
    const { goOnline, session } = await fresh();
    await expect(goOnline()).resolves.toEqual(r);
    expect(calls.entryLoaded).toBe(0);
    expect(calls.pairings).toHaveLength(0);
    expect(session()).toBeNull();
  });
  it('after "ready" it loads the network tier once and creates one pairing with the mailbox of the instance', async () => {
    const { goOnline, session, setGameHost } = await fresh();
    setGameHost(null);
    const r = await goOnline();
    expect(r.kind).toBe('ready');
    expect(calls.entryLoaded).toBe(1);
    expect(calls.pairings).toHaveLength(1);
    expect((calls.pairings[0] as { mailbox: unknown }).mailbox).toBe((online as { mailbox: unknown }).mailbox);
    expect(session()).not.toBeNull();
    expect(session()!.online).toBe(online);
    expect(session()!.store).toBe(store);
  });
  // UI spec, slice 2: the runner picks up the pairings of earlier page loads (an invite that is still open, a comparison that waits) only after `start()`; the stored blob of each is written
  // again once the tab is connected (contacts spec, "Failure modes": "after the next page load and the user's click on Go online"). So the session starts it, once, before it is published.
  it('starts the pairing runner once, before the session is published, and a failure of the start does not stop the session', async () => {
    const a = await fresh();
    const seen: string[] = [];
    a.onSession((s) => seen.push(s === null ? 'null' : `session after ${calls.order.join(',')}`));
    await a.goOnline();
    expect((calls.pairings[0] as { start: ReturnType<typeof vi.fn> }).start).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(['session after openOnline,pairing.start']); // the start comes before the session is published
    await a.goOnline(); // a second click: no second start
    expect((calls.pairings[0] as { start: ReturnType<typeof vi.fn> }).start).toHaveBeenCalledTimes(1);
    activationListener?.({ kind: 'offline-default', leaderGone: false });
    calls.pairings = [];
    const b = await fresh();
    vi.doMock('./network-entry.ts', () => ({
      createPairing: vi.fn(() => ({ start: vi.fn(async () => Promise.reject(new Error('no storage'))), close: vi.fn() })),
      createOnlineGames: vi.fn(),
    }));
    expect((await b.goOnline()).kind).toBe('ready');
    expect(b.session()).not.toBeNull();
  });
  // UI spec, slice 7; help spec, "Invitation with two guests": until the screens of a game of three exist the runner declines such a challenge as `unsupported`; with them the app turns the capability on.
  it('creates the games instance with `threePeople: true`, because the screens of a challenge of three people exist (slice 7)', async () => {
    const a = await fresh();
    a.setGameHost(host);
    await a.goOnline();
    expect(calls.gameDeps).toHaveLength(1);
    expect(calls.gameDeps[0]!.threePeople).toBe(true);
  });
  it('creates one games instance when the app has registered its game host, and none without (the games need the controller of the app)', async () => {
    const a = await fresh();
    a.setGameHost(null);
    await a.goOnline();
    expect(calls.games).toHaveLength(0);
    expect(a.session()!.games).toBeNull();
    activationListener?.({ kind: 'offline-default', leaderGone: false });
    calls.pairings = [];
    const b = await fresh();
    b.setGameHost(host);
    await b.goOnline();
    expect(calls.games).toHaveLength(1);
    expect((calls.games[0] as { online: unknown }).online).toBe(online);
    expect(b.session()!.games).toBe(calls.games[0]);
  });
  it('a second click while the first runs, and a click after "ready", give the same session: one pairing and one games instance per activation', async () => {
    const { goOnline, setGameHost, session } = await fresh();
    setGameHost(host);
    const [r1, r2] = await Promise.all([goOnline(), goOnline()]);
    const r3 = await goOnline();
    expect(calls.pairings).toHaveLength(1);
    expect(calls.games).toHaveLength(1);
    for (const r of [r1, r2, r3]) expect(r.kind === 'ready' && r.session).toBe(session());
  });
  it('tells the listeners of onSession about the session and about its end', async () => {
    const { goOnline, onSession } = await fresh();
    const seen: unknown[] = [];
    onSession((s) => seen.push(s?.online ?? null));
    await goOnline();
    activationNow = { kind: 'offline-default', leaderGone: false };
    activationListener?.(activationNow);
    expect(seen).toEqual([online, null]);
  });
});

describe('the notice of an incoming challenge (state 7.10)', () => {
  it('starts one bridge with the games instance and the contacts of the store, after the session exists, and none without a games instance', async () => {
    const a = await fresh();
    a.setGameHost(null);
    await a.goOnline();
    expect(calls.bridges).toHaveLength(0);
    activationListener?.({ kind: 'offline-default', leaderGone: false });
    const b = await fresh();
    b.setGameHost(host);
    await b.goOnline();
    await b.goOnline(); // a second click: the same session, no second bridge
    expect(calls.bridges).toHaveLength(1);
    expect(calls.bridges[0]!.games).toBe(calls.games[0]);
    await expect(calls.bridges[0]!.contacts()).resolves.toEqual([{ id: 'g', name: 'Grandma' }]);
  });
  it('stops the bridge before the games shut down when the tab returns to offline-default', async () => {
    const { goOnline, setGameHost } = await fresh();
    setGameHost(host);
    await goOnline();
    calls.order = [];
    activationNow = { kind: 'offline-default', leaderGone: false };
    activationListener?.(activationNow);
    expect(calls.order).toEqual(['gamebridge.stop', 'bridge.stop', 'pairing.close', 'games.shutdown']);
  });
  it('an activation that ended while the games instance was created starts no bridge', async () => {
    const { goOnline, setGameHost } = await fresh();
    vi.doMock('./network-entry.ts', () => ({
      createPairing: vi.fn(() => ({ start: vi.fn(async () => undefined), close: vi.fn() })),
      createOnlineGames: vi.fn(async () => {
        activationNow = { kind: 'offline-default', leaderGone: false };
        return { shutdown: vi.fn() };
      }),
      startNoticeBridge: vi.fn(() => void calls.order.push('bridge.start')),
    }));
    setGameHost(host);
    await goOnline();
    expect(calls.order).not.toContain('bridge.start');
  });
});

describe('the bridge of the game screen (UI slice 4; spec, "Online parts inside eager components")', () => {
  // Oracle: the slot table: "Filled by (network tier)": the network tier fills the slots while an online game is loaded; the instance exists once per activation, with the games instance, and goes with it.
  // Contribution: kills a build without the bridge, one that starts it without a games instance, one that passes the wrong controller, and one that leaves it running after "Go offline".
  const hostWithController = { ...host, controller: { state: { seats: [] }, subscribe: () => () => undefined } as never };
  it('starts one bridge with the games, the online instance, the store and the controller of the host, once per session', async () => {
    const { goOnline, setGameHost } = await fresh();
    setGameHost(hostWithController);
    await goOnline();
    await goOnline();
    expect(calls.gameBridges).toHaveLength(1);
    const d = calls.gameBridges[0]!;
    expect(d.games).toBe(calls.games[0]);
    expect(d.online).toBe(online);
    expect(d.store).toBe(store);
    expect(d.controller).toBe(hostWithController.controller);
    expect(typeof d.goLobby).toBe('function'); // the browser's way to the online screens comes with it
  });
  it('starts none without a games instance (no host lent)', async () => {
    const { goOnline, setGameHost } = await fresh();
    setGameHost(null);
    await goOnline();
    expect(calls.gameBridges).toHaveLength(0);
  });
  it('stops with the games when the tab returns to offline-default, before the notice bridge', async () => {
    const { goOnline, setGameHost } = await fresh();
    setGameHost(hostWithController);
    await goOnline();
    calls.order = [];
    activationNow = { kind: 'offline-default', leaderGone: false };
    activationListener?.(activationNow);
    expect(calls.order.indexOf('gamebridge.stop')).toBe(0);
    expect(calls.order.indexOf('gamebridge.stop')).toBeLessThan(calls.order.indexOf('games.shutdown'));
  });
});

describe('the end of an activation', () => {
  it('disposes the pairing and the games when the tab returns to offline-default, and session() is null; the next click creates a new set', async () => {
    const { goOnline, session, setGameHost } = await fresh();
    setGameHost(host);
    await goOnline();
    const first = session();
    activationNow = { kind: 'offline-default', leaderGone: false };
    activationListener?.(activationNow);
    expect((calls.pairings[0] as { close: () => void }).close).toHaveBeenCalledTimes(1);
    expect((calls.games[0] as { shutdown: () => void }).shutdown).toHaveBeenCalledTimes(1);
    expect(session()).toBeNull();
    await goOnline();
    expect(calls.pairings).toHaveLength(2);
    expect(calls.games).toHaveLength(2);
    expect(session()).not.toBe(first);
  });
  // Oracle: the dismissed cards are memory of this activation (dismissed-cards.ts, "Limits"); a new activation starts with every card open. Contribution: kills "dispose() keeps the closed cards".
  it('forgets the closed cards of challenges when the tab returns to offline-default', async () => {
    const { goOnline, setGameHost } = await fresh();
    const { dismissCard, isDismissed } = await import('./dismissed-cards');
    setGameHost(host);
    await goOnline();
    dismissCard('game-1');
    expect(isDismissed('game-1')).toBe(true);
    activationNow = { kind: 'offline-default', leaderGone: false };
    activationListener?.(activationNow);
    expect(isDismissed('game-1')).toBe(false);
  });
  it('an activation that ended while the network tier was loading creates nothing', async () => {
    const { goOnline, session } = await fresh();
    const pending = goOnline();
    activationNow = { kind: 'offline-default', leaderGone: false }; // the tab went offline again meanwhile
    const r = await pending;
    expect(r.kind).toBe('cancelled');
    expect(calls.pairings).toHaveLength(0);
    expect(session()).toBeNull();
  });
  it('an activation that ended while the games instance was created ends what was created', async () => {
    const { goOnline, session, setGameHost } = await fresh();
    vi.doMock('./network-entry.ts', () => ({
      createPairing: vi.fn(() => {
        const p = { start: vi.fn(async () => undefined), close: vi.fn(() => calls.order.push('pairing.close')) };
        calls.pairings.push(p);
        return p;
      }),
      createOnlineGames: vi.fn(async () => {
        activationNow = { kind: 'offline-default', leaderGone: false }; // the tab leaves while the games load
        const g = { shutdown: vi.fn(() => calls.order.push('games.shutdown')) };
        calls.games.push(g);
        return g;
      }),
    }));
    setGameHost(host);
    const r = await goOnline();
    expect(r.kind).toBe('cancelled');
    expect(session()).toBeNull();
    expect(calls.order).toEqual(expect.arrayContaining(['pairing.close', 'games.shutdown']));
  });
  it('goOffline() stops the games before it leaves, so that no game is left without its connection', async () => {
    const { goOnline, goOffline, setGameHost } = await fresh();
    setGameHost(host);
    await goOnline();
    calls.order = [];
    goOffline();
    expect(calls.order).toEqual(['games.shutdown', 'leaveOnline']);
  });
  it('goOffline() without a session only leaves', async () => {
    const { goOffline } = await fresh();
    goOffline();
    expect(calls.order).toEqual(['leaveOnline']);
  });
});

// Finding "transport and gate / security", medium: a page restored from the back/forward cache came back online without a click.
// Oracle: owner decision D8 as written in ADR 0007, controls table, row "Go online, Go offline": "offline after every page load, a reload and a new tab included; not stored";
// a restore from the cache is a page load without a request for the page, and the tab must show `offline-default` ("Go online") again. The pair is the one of the finding:
// `pagehide` with `persisted` closes every socket before the page is frozen; `pageshow` with `persisted` is the second guard. A page that is merely unloaded (`persisted: false`) needs neither.
// Contribution: covers the two listeners that `watch()` registers; the gate itself is unchanged.
describe('a page restored from the back/forward cache is offline again (owner decision D8)', () => {
  const target = new EventTarget();
  const send = (type: 'pagehide' | 'pageshow', persisted: boolean): void => void target.dispatchEvent(Object.assign(new Event(type), { persisted }));
  const added: [string, EventListenerOrEventListenerObject][] = [];
  beforeEach(() => {
    vi.stubGlobal('addEventListener', (type: string, l: EventListenerOrEventListenerObject) => {
      added.push([type, l]);
      target.addEventListener(type, l);
    });
  });
  afterEach(() => {
    for (const [t, l] of added.splice(0)) target.removeEventListener(t, l);
    vi.unstubAllGlobals();
  });

  it('a persisted pagehide of an online tab stops the games and leaves, like "Go offline"', async () => {
    const { goOnline, setGameHost } = await fresh();
    setGameHost(host);
    await goOnline();
    calls.order = [];
    send('pagehide', true);
    expect(calls.order).toEqual(['games.shutdown', 'leaveOnline']);
  });
  it('a persisted pageshow of a tab that is still online leaves (the second guard)', async () => {
    const { goOnline, setGameHost } = await fresh();
    setGameHost(host);
    await goOnline();
    calls.order = [];
    send('pageshow', true);
    expect(calls.order).toEqual(['games.shutdown', 'leaveOnline']);
  });
  it('a pagehide or pageshow of a page that is not in the cache leaves nothing: the first pageshow of every load has persisted false', async () => {
    const { goOnline } = await fresh();
    await goOnline();
    calls.order = [];
    send('pagehide', false);
    send('pageshow', false);
    expect(calls.order).toEqual([]);
  });
  it('the listeners are registered once, however often the user clicks "Go online"', async () => {
    const { goOnline } = await fresh();
    await goOnline();
    await goOnline();
    expect(added.map(([t]) => t).sort()).toEqual(['pagehide', 'pageshow']);
  });
  it('before the first click nothing listens: the module registers no listener at import', async () => {
    await fresh();
    expect(added).toEqual([]);
  });
});

// The failure of an activation click (owner's answer to open question 22, 2026-12-18; criterion 89).
// Oracle: UI spec, "Loading the tiers", item 2, "Typed failure": "`goOnline()` returns the same `failed` result when its own `import()` of `network-entry.ts` fails. Both call sites show the result in the strip with
// its reason, and with 'Try again'"; the row "a failed Go online": "the line stays until the next activation click or page load"; criterion 89: "the tab is `offline-default`; 'Try again' calls `goOnline()` once from the click;
// no chunk of the network tier loads before a later `ready`".
// Contribution: covers `activationFailure()`, `onActivationFailure()`, the clearing at the next click, and the `network-tier` result of a network-entry that does not load.
describe('a failed activation click', () => {
  const failedStore: OpenOnlineResult = { kind: 'failed', reason: 'store' };
  it('is remembered with its reason until the next activation click; no failure before the first click', async () => {
    openResult = Promise.resolve(failedStore);
    const { goOnline, activationFailure } = await fresh();
    expect(activationFailure()).toBeNull();
    await goOnline();
    expect(activationFailure()).toBe('store');
  });
  it('the next activation click clears it at once, before its own result, and a later `ready` leaves none', async () => {
    openResult = Promise.resolve(failedStore);
    const { goOnline, activationFailure } = await fresh();
    await goOnline();
    openResult = Promise.resolve(ready);
    const second = goOnline();
    expect(activationFailure(), 'cleared synchronously, in the task of the click').toBeNull();
    await second;
    expect(activationFailure()).toBeNull();
  });
  it('a click that fails again with another reason shows the new reason', async () => {
    openResult = Promise.resolve(failedStore);
    const { goOnline, activationFailure } = await fresh();
    await goOnline();
    openResult = Promise.resolve({ kind: 'failed', reason: 'consent-probe' });
    await goOnline();
    expect(activationFailure()).toBe('consent-probe');
  });
  it('a result that is not a failure sets none: consent-required, not-configured and cancelled', async () => {
    const { goOnline, activationFailure } = await fresh();
    for (const r of [{ kind: 'consent-required' }, { kind: 'not-configured' }, { kind: 'cancelled' }] as OpenOnlineResult[]) {
      openResult = Promise.resolve(r);
      await goOnline();
      expect(activationFailure(), r.kind).toBeNull();
    }
  });
  it('tells the listeners of onActivationFailure once when it is set and once when the next click clears it', async () => {
    openResult = Promise.resolve(failedStore);
    const { goOnline, onActivationFailure, activationFailure } = await fresh();
    const seen: unknown[] = [];
    const stop = onActivationFailure(() => seen.push(activationFailure()));
    await goOnline();
    expect(seen).toEqual(['store']);
    openResult = Promise.resolve(ready);
    await goOnline();
    expect(seen).toEqual(['store', null]);
    stop();
    openResult = Promise.resolve(failedStore);
    await goOnline();
    expect(seen, 'a listener that stopped hears nothing').toEqual(['store', null]);
  });
  it('a click with no failure to clear tells nobody', async () => {
    const { goOnline, onActivationFailure } = await fresh();
    const seen: unknown[] = [];
    onActivationFailure(() => seen.push('called'));
    await goOnline();
    expect(seen).toEqual([]);
  });
  it('a network-entry that does not load: `network-tier`, no session, the tab leaves, the failure is remembered, and a later click with a loadable entry is `ready`', async () => {
    const { goOnline, session, activationFailure } = await fresh();
    vi.doMock('./network-entry.ts', () => {
      throw new Error('Failed to fetch dynamically imported module: network-entry');
    });
    const r = await goOnline();
    expect(r).toEqual({ kind: 'failed', reason: 'network-tier' });
    expect(session()).toBeNull();
    expect(calls.order, 'the tab goes offline again, so that "Try again" starts a new activation').toContain('leaveOnline');
    expect(activationFailure()).toBe('network-tier');
    mockEntry();
    const retry = await goOnline();
    expect(retry.kind).toBe('ready');
    expect(activationFailure()).toBeNull();
    expect(session()).not.toBeNull();
  });
  it('a second click that waits for the same failing network-entry gets the same failure', async () => {
    const { goOnline, session } = await fresh();
    vi.doMock('./network-entry.ts', () => {
      throw new Error('Failed to fetch dynamically imported module: network-entry');
    });
    const [a, b] = await Promise.all([goOnline(), goOnline()]);
    expect(a).toEqual({ kind: 'failed', reason: 'network-tier' });
    expect(b, 'the second click is not left hanging or rejected: it fails the same way').toEqual({ kind: 'failed', reason: 'network-tier' });
    expect(session()).toBeNull();
  });
});
