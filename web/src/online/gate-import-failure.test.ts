/**
 * Tests of the consent gate when a dynamic `import()` of `start()` rejects (a chunk that fails to load after a service-worker update).
 * Finding "transport and gate / general", important: the tab stayed in `activating` for good.
 * Oracle: gate.ts start(), the rule for the store and createOnline errors ("an unexpected error: the tab is offline again, the caller sees the error"),
 * and the activation spec: `activating` is shown as "Connecting", a state that ends (docs/plans/2026-12-15-online-ui.spec.md, line 254).
 * Since 2026-12-18 the gate returns the typed failure `network-tier` instead of rejecting (UI spec, "Loading the tiers", item 2, "Typed failure"; criterion 89).
 * Contribution: covers the throw paths of the two `import()` awaits of `start()`; `gate.test.ts` covers `probeConsent()`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// vitest reports a throwing mock factory as an import error whose message starts "There was an error when mocking a module" and names our message as its cause.
const OFFLINE = { kind: 'offline-default', leaderGone: false };
const URL = 'wss://signal.example.test/v2/ws';
const GOOD = { record: { consentVersion: 1, textRevision: 0, language: 'en', acceptedAt: 1, withdrawnAt: null }, settings: { onlineMode: true, hideIp: false, lobbyOnly: false, relayNoticeShown: false } };
const fakeOnline = { state: () => ({ connection: { kind: 'idle' }, contacts: {}, sessions: [] }), subscribe: () => () => undefined, shutdown: () => undefined };

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_ML_SIGNAL_URL', URL);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock('./contacts/store.ts');
  vi.doUnmock('./transport/index.ts');
});

describe('a rejected import() in start()', () => {
  it('the store module that fails to load: the typed failure `network-tier` and the tab is offline again', async () => {
    vi.doMock('./contacts/store.ts', () => {
      throw new Error('Failed to fetch dynamically imported module: store');
    });
    const { openOnline, activation } = await import('./gate.ts');
    expect(await openOnline()).toEqual({ kind: 'failed', reason: 'network-tier' });
    expect(activation(), 'after a rejected import of the store the tab must not stay activating').toEqual(OFFLINE);
  });

  it('the transport module that fails to load: the typed failure `network-tier` and the tab is offline again', async () => {
    vi.doMock('./contacts/store.ts', () => ({ probeConsent: async () => GOOD, openStore: async () => ({ fake: 'store' }) }));
    vi.doMock('./transport/index.ts', () => {
      throw new Error('Failed to fetch dynamically imported module: transport');
    });
    const { openOnline, activation } = await import('./gate.ts');
    expect(await openOnline()).toEqual({ kind: 'failed', reason: 'network-tier' });
    expect(activation(), 'after a rejected import of the transport the tab must not stay activating').toEqual(OFFLINE);
  });

  it('control: with both modules loadable the same setup goes online (the test above fails for the import, not for the setup)', async () => {
    vi.doMock('./contacts/store.ts', () => ({ probeConsent: async () => GOOD, openStore: async () => ({ fake: 'store' }) }));
    vi.doMock('./transport/index.ts', () => ({ createOnline: async () => fakeOnline }));
    const { openOnline, activation } = await import('./gate.ts');
    expect((await openOnline()).kind).toBe('ready');
    expect(activation()).toEqual({ kind: 'online' });
  });
});
