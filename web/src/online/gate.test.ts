/**
 * Tests of the consent gate `openOnline` (spec "Consent gate", criterion 5) and of its signal URL rule.
 * `contacts/store.ts` and `transport/index.ts` are replaced by counting doubles, so the tests see what the gate imports and calls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = { storeLoaded: 0, transportLoaded: 0, probe: 0, open: 0, create: [] as string[] };
let probeResult: { record: unknown; settings: unknown } | null = null;
let openError: unknown = null;
let createdState: 'idle' | 'off' = 'idle';
let probeError: unknown = null;
let holdProbe = false;
const heldProbes: { resolve: (m: typeof probeResult) => void; reject: (e: unknown) => void }[] = [];
const fakeOnline = { fake: 'online', state: () => ({ connection: { kind: createdState }, contacts: {}, sessions: [] }), subscribe: () => () => undefined, shutdown: () => undefined };
vi.mock('./contacts/store.ts', () => {
  calls.storeLoaded++;
  return {
    probeConsent: async () => {
      calls.probe++;
      if (probeError) throw probeError;
      if (holdProbe) return new Promise((resolve, reject) => heldProbes.push({ resolve, reject }));
      return probeResult;
    },
    openStore: async () => {
      calls.open++;
      if (openError) throw openError;
      return { fake: 'store' };
    },
  };
});
vi.mock('./transport/index.ts', () => {
  calls.transportLoaded++;
  return { createOnline: async (d: { signalUrl: string }) => (calls.create.push(d.signalUrl), fakeOnline) };
});

const GOOD = { record: { consentVersion: 1, textRevision: 0, language: 'en', acceptedAt: 1, withdrawnAt: null }, settings: { onlineMode: true, hideIp: false, lobbyOnly: false, relayNoticeShown: false } };

beforeEach(() => {
  calls.storeLoaded = calls.transportLoaded = calls.probe = calls.open = 0;
  calls.create = [];
  probeResult = GOOD;
  openError = null;
  createdState = 'idle';
  probeError = null;
  holdProbe = false;
  heldProbes.length = 0;
  vi.resetModules();
});
afterEach(() => void vi.unstubAllEnvs());

async function gate() {
  return import('./gate.ts');
}

describe('the signal URL rule (criterion 5)', () => {
  const bad: [string, unknown][] = [
    ['an empty string', ''],
    ['undefined', undefined],
    ['an http: URL', 'http://signal.example.test/v2/ws'],
    ['a ws: URL with another host', 'ws://example.test/'],
    ['a wss: URL with a user name', 'wss://user@signal.example.test/v2/ws'],
    ['a wss: URL with a password', 'wss://user:pw@signal.example.test/v2/ws'],
    ['text that is no URL', 'not a url'],
    ['a number', 42],
  ];
  it.each(bad)('rejects %s', async (_n, value) => {
    const { isValidSignalUrl } = await gate();
    expect(isValidSignalUrl(value)).toBe(false);
  });
  it.each(['wss://signal.example.test/v2/ws', 'ws://127.0.0.1:8787/v2/ws', 'ws://localhost:8787/v2/ws'])('accepts %s', async (u) => {
    const { isValidSignalUrl } = await gate();
    expect(isValidSignalUrl(u)).toBe(true);
  });
  it('a ws: URL on a host that merely starts with localhost or 127.0.0.1 is rejected', async () => {
    const { isValidSignalUrl } = await gate();
    expect(isValidSignalUrl('ws://localhost.example.test/')).toBe(false);
    expect(isValidSignalUrl('ws://127.0.0.10/')).toBe(false);
  });
});

describe('openOnline', () => {
  it.each(['', 'http://signal.example.test/', 'ws://example.test/', 'wss://u:p@signal.example.test/v2/ws'])('returns not-configured for %j and imports nothing', async (url) => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', url);
    const { openOnline } = await gate();
    expect(await openOnline()).toEqual({ kind: 'not-configured' });
    expect(calls.storeLoaded + calls.transportLoaded + calls.probe).toBe(0);
  });

  it('returns not-configured when the variable is not set at all', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', undefined as unknown as string);
    const { openOnline } = await gate();
    expect(await openOnline()).toEqual({ kind: 'not-configured' });
    expect(calls.storeLoaded + calls.transportLoaded).toBe(0);
  });

  it('without a current consent it returns consent-required and has imported nothing under transport/', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', 'wss://signal.example.test/v2/ws');
    for (const meta of [null, { ...GOOD, record: null }, { ...GOOD, settings: { ...GOOD.settings, onlineMode: false } }, { ...GOOD, record: { ...GOOD.record, withdrawnAt: 3 } }, { ...GOOD, record: { ...GOOD.record, consentVersion: 2 } }]) {
      probeResult = meta;
      const { openOnline } = await gate();
      expect(await openOnline()).toEqual({ kind: 'consent-required' });
    }
    expect(calls.probe).toBe(5);
    expect(calls.transportLoaded).toBe(0);
    expect(calls.open).toBe(0);
    expect(calls.create).toEqual([]);
  });

  it('with a current consent it opens the store, imports the transport once and calls createOnline with the signal URL', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', 'wss://signal.example.test/v2/ws');
    const { openOnline } = await gate();
    const r = await openOnline();
    expect(r).toEqual({ kind: 'ready', online: fakeOnline, store: { fake: 'store' } });
    expect(calls.create).toEqual(['wss://signal.example.test/v2/ws']);
    expect(calls.open).toBe(1);
  });

  it('a store that refuses with ConsentRequiredError gives consent-required; another error is thrown', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', 'wss://signal.example.test/v2/ws');
    const { ConsentRequiredError } = await import('./consent.ts');
    openError = new ConsentRequiredError();
    const { openOnline } = await gate();
    expect(await openOnline()).toEqual({ kind: 'consent-required' });
    openError = new Error('database broke');
    await expect(openOnline()).rejects.toThrow('database broke');
  });

  it('an instance that createOnline returns already shut down (the consent ended meanwhile) gives consent-required and leaves the page offline', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', 'wss://signal.example.test/v2/ws');
    createdState = 'off';
    const { openOnline, activation } = await gate();
    expect(await openOnline()).toEqual({ kind: 'consent-required' });
    expect(activation()).toEqual({ kind: 'offline-default', leaderGone: false });
  });

  it('an unexpected error of the store leaves the page offline and reaches the caller', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', 'wss://signal.example.test/v2/ws');
    openError = new Error('database broke');
    const { openOnline, activation } = await gate();
    await expect(openOnline()).rejects.toThrow('database broke');
    expect(activation()).toEqual({ kind: 'offline-default', leaderGone: false });
  });
});

// Finding "transport and gate / general", important: if an await of start() that has no guard rejects, the tab stayed in `activating` for good.
// Oracle: spec docs/plans/2026-12-15-online-ui.spec.md, state "activating" (line 254: "`activation().kind === 'activating'` shows the same" as "Connecting",
// a state that ends); the gate's own rule for the store and createOnline errors (an unexpected error: "the tab is offline again, the caller sees the error", gate.ts start()).
// Contribution: covers the throw paths of the three unguarded awaits of `start()` (store import, `probeConsent()`, transport import).
describe('an unexpected failure before the instance exists (activation never hangs in `activating`)', () => {
  const OFFLINE = { kind: 'offline-default', leaderGone: false };
  const URL = 'wss://signal.example.test/v2/ws';

  it('probeConsent() that rejects: the error reaches the caller, the tab is offline again, and a second click starts a new run', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', URL);
    probeError = new Error('Connection to Indexed Database server lost');
    const { openOnline, activation } = await gate();
    await expect(openOnline()).rejects.toThrow('Connection to Indexed Database server lost');
    expect(activation(), 'after a rejected probeConsent() the tab must not stay activating').toEqual(OFFLINE);
    probeError = null;
    const r = await openOnline();
    expect(calls.probe, 'the second click must run the probe again, not return the rejected promise of the first').toBe(2);
    expect(r.kind).toBe('ready');
  });

  it('a ConsentRequiredError from probeConsent() keeps its meaning: consent-required, tab offline', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', URL);
    const { ConsentRequiredError } = await import('./consent.ts');
    probeError = new ConsentRequiredError();
    const { openOnline, activation } = await gate();
    expect(await openOnline()).toEqual({ kind: 'consent-required' });
    expect(activation()).toEqual(OFFLINE);
  });

  it('a failure of a click that leaveOnline() withdrew does not reset the newer activation that followed it', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', URL);
    holdProbe = true;
    const { openOnline, leaveOnline, activation } = await gate();
    const first = openOnline();
    await vi.waitFor(() => expect(heldProbes.length).toBe(1)); // the first probe is in flight
    leaveOnline(); // withdraws the first click
    expect(activation()).toEqual(OFFLINE);
    const second = openOnline(); // a newer click
    await vi.waitFor(() => expect(heldProbes.length).toBe(2));
    expect(activation()).toEqual({ kind: 'activating' });
    heldProbes[0]!.reject(new Error('late failure of the withdrawn click'));
    await first.catch(() => undefined);
    expect(activation(), 'the failed first click must not set the second click offline').toEqual({ kind: 'activating' });
    heldProbes[1]!.resolve(GOOD);
    expect((await second).kind).toBe('ready');
    expect(activation()).toEqual({ kind: 'online' });
  });
});

// Contribution: kills the mutant "the outer catch of start() sets the tab offline whatever its state": a failure of openStore() already set it offline in `back()`, so the listeners must see one transition.
describe('a failed click announces the return to offline once', () => {
  it('openStore() that fails unexpectedly: activating, then offline-default, nothing more', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', 'wss://signal.example.test/v2/ws');
    openError = new Error('database broke');
    const { openOnline, onActivation } = await gate();
    const seen: string[] = [];
    onActivation((a) => seen.push(a.kind));
    await expect(openOnline()).rejects.toThrow('database broke');
    expect(seen).toEqual(['activating', 'offline-default']);
  });
  it('probeConsent() that rejects: activating, then offline-default, nothing more', async () => {
    vi.stubEnv('VITE_ML_SIGNAL_URL', 'wss://signal.example.test/v2/ws');
    probeError = new Error('Connection to Indexed Database server lost');
    const { openOnline, onActivation } = await gate();
    const seen: string[] = [];
    onActivation((a) => seen.push(a.kind));
    await expect(openOnline()).rejects.toThrow('Connection to Indexed');
    expect(seen).toEqual(['activating', 'offline-default']);
  });
});
