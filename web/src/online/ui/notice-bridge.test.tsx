// @vitest-environment jsdom
// The bridge that puts the notice of an incoming challenge into the shell while no lobby shows (UI spec, state 7.10 and criterion 30).
// Oracle: the gallery's state 7.10 (the first sentence names the kind of game; "Show" opens the challenge; "Decline" declines) and ADR 0007, row S19; the view of the online game is the game
// spec's: `incoming` holds at most one entry per contact. The bridge decides nothing about the challenge: "Show" goes to the lobby, where the dialog stands, and "Decline" answers false.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { IncomingNoticeHost } from '../../online-shell/IncomingNoticeHost';
import { onLobbyRequest, setIncomingNotice, setLobbyShowing } from '../../online-shell/incoming-store';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import type { OnlineGamesView } from '../game/types.ts';
import { startNoticeBridge } from './notice-bridge';

const NOW = Date.UTC(2026, 11, 16, 10, 0, 0);
const entry = (extra: Record<string, unknown> = {}) => ({
  contactId: 'g', gameId: 'in-1', variant: { jump: 'adjacent' as const, rows: 4 as const, camps: 'closed' as const }, players: 2 as const, hostSeat: 0 as const, seat: 1 as const, third: { kind: 'none' as const }, blocked: null,
  kind: 'new' as const, start: [] as number[], arrivedAt: NOW, answerBy: NOW + 120_000, ...extra,
});
let m: Mounted;
let view: OnlineGamesView;
let listeners: Set<(v: OnlineGamesView) => void>;
let stop: () => void;
const games = { view: () => view, subscribe: (l: (v: OnlineGamesView) => void) => (listeners.add(l), () => listeners.delete(l)), answer: vi.fn(async () => undefined) };
const set = (v: Partial<OnlineGamesView>): Promise<void> => act(async () => { view = { ...view, ...v }; [...listeners].forEach((l) => l(view)); });
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(NOW));
  i18n.setLanguage('en');
  view = { active: true, connection: { kind: 'online' }, incoming: [], game: null, suspended: [] };
  listeners = new Set();
  games.answer.mockClear();
  m = mount();
  await m.render(<IncomingNoticeHost />);
  stop = startNoticeBridge({ games, contacts: async () => [{ id: 'g', name: 'Grandma' }] });
});
afterEach(async () => {
  await act(async () => {
    stop(); // the bridge clears the notice and the lobby flag, which the mounted host follows
    setIncomingNotice(null);
    setLobbyShowing(false);
  });
  await m.unmount();
  vi.useRealTimers();
});
const flush = (): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

describe('the notice of an incoming challenge outside the lobby (criterion 30)', () => {
  it('shows nothing while nothing has arrived; a challenge that arrives shows the notice with the name of the contact', async () => {
    await flush();
    expect(m.host.querySelector('.ml-ol-toast')).toBeNull();
    await set({ incoming: [entry()] });
    await flush();
    expect(text(m.host)).toContain('Grandma challenges you to a new game.');
    expect(m.host.querySelector('[role="dialog"]')).toBeNull(); // non-modal
  });
  it('"Decline" answers false for that contact; the notice goes when the entry leaves', async () => {
    await set({ incoming: [entry()] });
    await flush();
    await click(byText(m.host, 'button', 'Decline'));
    expect(games.answer).toHaveBeenCalledWith('g', false);
    await set({ incoming: [] });
    await flush();
    expect(m.host.querySelector('.ml-ol-toast')).toBeNull();
  });
  it('"Show" asks for the lobby, where the dialog stands, and goes to its address', async () => {
    const asked = vi.fn();
    const off = onLobbyRequest(asked);
    await set({ incoming: [entry()] });
    await flush();
    await click(byText(m.host, 'button', 'Show'));
    expect(asked).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#/online');
    off();
  });
  it('a continued challenge says so with its ply', async () => {
    await set({ incoming: [entry({ kind: 'continued', start: [1, 2, 3] })] });
    await flush();
    expect(text(m.host)).toContain('Your game against the engine goes on until you accept.');
    expect(text(m.host)).not.toContain('to a new game');
  });
  it('the notice goes while the lobby shows (the dialog stands there) and comes back when it does not', async () => {
    await set({ incoming: [entry()] });
    await flush();
    await act(async () => setLobbyShowing(true));
    expect(m.host.querySelector('.ml-ol-toast')).toBeNull();
    await act(async () => setLobbyShowing(false));
    expect(m.host.querySelector('.ml-ol-toast')).not.toBeNull();
  });
  it('a stopped bridge takes its notice away and hears no more', async () => {
    await set({ incoming: [entry()] });
    await flush();
    await act(async () => stop());
    expect(m.host.querySelector('.ml-ol-toast')).toBeNull();
    await set({ incoming: [entry({ gameId: 'in-2' })] });
    await flush();
    expect(m.host.querySelector('.ml-ol-toast')).toBeNull();
  });
});

// Review of slice 3: the page's announcer gets the sentence of a notice once, also when the notice goes while the lobby shows and comes back (it mounts again then).
// Oracle: UI spec, state 7.10 ("the page's one announcer gets its sentence once"). Contribution: kills "each mount of the notice announces again".
describe('the announcement of the notice', () => {
  const heard: string[] = [];
  let stopAnnouncing: () => void;
  beforeEach(async () => {
    heard.length = 0;
    await act(async () => {
      stop();
      stopAnnouncing = startNoticeBridge({ games, contacts: async () => [{ id: 'g', name: 'Grandma' }], onAnnounce: (s) => heard.push(s) });
    });
  });
  afterEach(async () => act(async () => stopAnnouncing())); // stopping clears the notice, which the mounted host shows
  it('says the sentence of the notice once, with the starting seconds', async () => {
    await set({ incoming: [entry()] });
    await flush();
    expect(heard).toEqual(['Grandma challenges you to a new game. Your game against the engine goes on until you accept. The challenge ends in 120 seconds.']);
  });
  it('says it once although the notice mounts again after the lobby showed in between; a next challenge is announced', async () => {
    await set({ incoming: [entry()] });
    await flush();
    await act(async () => setLobbyShowing(true));
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    await act(async () => setLobbyShowing(false));
    expect(heard).toHaveLength(1);
    await set({ incoming: [] });
    await set({ incoming: [entry({ gameId: 'in-2' })] });
    await flush();
    expect(heard).toHaveLength(2);
  });
});
