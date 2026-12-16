// @vitest-environment jsdom
// The wiring of the notice of an incoming challenge from the loader to the page's announcer (UI spec, state 7.10: "the page's one announcer gets its sentence once"; "Accessibility", rule 3).
// Review of slice 3: "The notice of 7.10 is never announced. Its only caller passes no `onAnnounce`." The tests of the bridge inject `onAnnounce` themselves and so cannot see a missing wire.
// Oracle: the spec's sentence for 7.10 (the first sentence names the kind of game; "The challenge ends in N seconds"); the notice holds no live region by design, so a screen reader hears it only
// through the announcer of the page, which must exist on every screen (the Play tab, About) and not only on the online pages.
// Here the real loader, the real bridge and the real host of the shell run; the transport and the games are doubles. Contribution: kills "`create()` starts the bridge without `onAnnounce`".
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Activation, OpenOnlineResult } from '../gate.ts';
import { i18n } from '../../i18n/i18n';
import { mount } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';

const NOW = Date.UTC(2026, 11, 16, 10, 0, 0);
const calls = vi.hoisted(() => ({ view: null as unknown as { incoming: unknown[]; game: null; suspended: unknown[] }, listeners: new Set<() => void>() }));
let activationNow: Activation = { kind: 'offline-default', leaderGone: false };
vi.mock('../gate.ts', () => ({
  openOnline: vi.fn(async () => ((activationNow = { kind: 'online' }), { kind: 'ready', online: { mailbox: {} }, store: { contacts: async () => [{ id: 'g', name: 'Grandma' }] } })),
  leaveOnline: vi.fn(),
  activation: () => activationNow,
  onActivation: () => () => undefined,
}));
vi.mock('./network-entry.ts', async (orig) => ({
  ...(await orig<typeof import('./network-entry.ts')>()),
  createPairing: vi.fn(() => ({ start: async () => undefined, close: vi.fn() })),
  startGameBridge: vi.fn(() => () => undefined), // the game screen's bridge needs the app's controller; it has its own tests (game-bridge.test.tsx)
  createOnlineGames: vi.fn(async () => ({
    shutdown: vi.fn(),
    view: () => calls.view,
    subscribe: (l: () => void) => (calls.listeners.add(l), () => void calls.listeners.delete(l)),
    answer: vi.fn(),
  })),
}));

const entry = { contactId: 'g', gameId: 'in-1', variant: { jump: 'adjacent', rows: 4, camps: 'closed' }, players: 2, hostSeat: 0, seat: 1, third: { kind: 'none' }, blocked: null, kind: 'new', start: [], arrivedAt: NOW, answerBy: NOW + 120_000 };
const host = { controller: {} as never, ensureVariant: async () => true, checkPosition: async () => 'playable' as const, chooseMove: async () => 0 };
let m: Mounted;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(NOW));
  vi.resetModules();
  i18n.setLanguage('en');
  calls.view = { incoming: [], game: null, suspended: [] };
  calls.listeners.clear();
  activationNow = { kind: 'offline-default', leaderGone: false };
  m = mount();
});
afterEach(async () => {
  await m.unmount();
  vi.useRealTimers();
});

describe('a challenge that arrives while no lobby shows', () => {
  it('reaches the announcer of the page once: the shell has a polite status region on every screen, and the sentence of the notice stands in it', async () => {
    const { IncomingNoticeHost } = await import('../../online-shell/IncomingNoticeHost');
    const { goOnline, setGameHost } = await import('./load-network');
    await m.render(<IncomingNoticeHost />);
    const region = (): HTMLElement | null => m.host.querySelector('[role="status"]');
    expect(region()).not.toBeNull(); // the region exists before the sentence does, so that a screen reader notices the change
    expect(region()!.textContent).toBe('');
    setGameHost(host);
    await act(async () => void (await goOnline()));
    await act(async () => {
      calls.view = { ...calls.view, incoming: [entry] };
      [...calls.listeners].forEach((l) => l());
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(m.host.querySelector('.ml-ol-toast')).not.toBeNull();
    expect(region()!.textContent).toBe('Grandma challenges you to a new game. Your game against the engine goes on until you accept. The challenge ends in 120 seconds.');
    expect(m.host.querySelector('.ml-ol-toast [aria-live], .ml-ol-toast [role="status"], .ml-ol-toast [role="alert"]')).toBeNull(); // the notice itself holds no live region (design rule 3)
    await act(async () => {
      calls.view = { ...calls.view, incoming: [] };
      [...calls.listeners].forEach((l) => l());
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(m.host.querySelector('.ml-ol-toast')).toBeNull();
    expect(region()!.textContent).toBe(''); // the sentence goes with the notice, so that the next challenge with the same words is announced again
  });
});
