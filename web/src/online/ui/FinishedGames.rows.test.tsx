// @vitest-environment jsdom
/**
 * The row "Finished games" in the lobby and on "Online privacy", and the route of the list (UI spec, "Saved games without the online mode", rules 2 and 3; criteria 44, 79; gallery states 11.9 and 4.1).
 * Oracle: rule 3: "The lobby shows the row 'Finished games' with the count in every state, not only in a connected leader tab"; "Online privacy shows the same row while the online mode is off and games are stored"
 * with the text "Finished games · [n] games on this device"; criterion 79: the row shows in each state of the lobby while the database holds a game with the status over, on "Online privacy" while the mode is off
 * with kept data, and nowhere when the database does not exist; the list of rule 1 works with the mode on, off with the data kept and paused after a material change (criterion 44), without a request.
 * Contribution: the `finished` props of `Lobby` and `OnlinePrivacyPage` and the route `games` of `OnlineScreens`.
 */
import 'fake-indexeddb/auto';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { flush, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { CONSENT_VERSION } from '../consent.ts';
import { freshIndexedDb, rawGet, rawPut } from '../contacts/testing.ts';
import { optOut } from '../contacts/store.ts';
import { leaveOnline } from '../gate.ts';
import { Lobby } from './Lobby';
import type { LobbyProps } from './Lobby';
import { OnlinePrivacyPage } from './OnlinePrivacyPage';
import type { PrivacyPageProps } from './OnlinePrivacyPage';
import { OnlineScreens } from './local-entry';
import { resetSweepForTests } from './saved-sweep';
import { savedRecord, seed } from './testing/saved-games';

const createOnline = vi.hoisted(() => vi.fn());
vi.mock('../transport/index.ts', () => ({ ConsentRequiredError: class extends Error {}, createOnline }));

let m: Mounted;
beforeEach(() => {
  freshIndexedDb();
  resetSweepForTests();
  createOnline.mockClear();
  vi.stubEnv('VITE_ML_SIGNAL_URL', 'ws://127.0.0.1:8787/v2/ws');
  m = mount();
  i18n.setLanguage('en');
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  window.location.hash = '';
});
afterEach(async () => {
  await act(async () => {
    leaveOnline(); // the mounted screens subscribe to the gate, so the teardown update belongs in act
  });
  await m.unmount();
  vi.unstubAllEnvs();
  i18n.setLanguage('en');
});

/** Waits until the page has read the device (a page that has not is `aria-busy`). */
async function settle(): Promise<void> {
  await flush();
  for (let i = 0; i < 200 && m.host.querySelector('main[aria-busy="true"]'); i++) await act(async () => new Promise((r) => setTimeout(r, 10)));
  await flush();
}
const link = (host: ParentNode): HTMLAnchorElement | null => host.querySelector<HTMLAnchorElement>('a[href="#/online/games"]');

describe('the row in the lobby (criterion 79: each state of the lobby)', () => {
  const base: LobbyProps = { strip: <div />, contacts: [{ id: 'a', name: 'Grandma', hidePresence: false }], presenceMode: 'offline', presence: {}, follower: false };
  // the states of rule 3: offline (1.2, 1.4), activating, online (4.1), follower (1.5), leader gone (1.6), not connected (3.4, 10.1, 10.5); the row does not depend on any of them
  const states: [string, Partial<LobbyProps>][] = [
    ['offline', { presenceMode: 'offline' }],
    ['activating', { presenceMode: 'not-connected' }],
    ['online', { presenceMode: 'live', presence: { a: 'online' as never } }],
    ['follower', { presenceMode: 'live', follower: true }],
    ['not connected', { presenceMode: 'not-connected' }],
    ['no contacts yet', { contacts: [] }],
  ];
  it.each(states)('shows the row with its count in the state "%s"', async (_name, over) => {
    await m.render(<Lobby {...base} {...over} finished={{ count: 12 }} />);
    const a = link(m.host)!;
    expect(a).not.toBeNull();
    expect(text(a)).toContain('Finished games');
    expect(text(a)).toContain('12 games on this device');
    expect(a.classList.contains('ml-ol-row--link')).toBe(true);
  });
  it('stands between the buttons of the invite and the switch "Show me online only in the lobby" (gallery 11.9)', async () => {
    await m.render(<Lobby {...base} invite={{ onInvite: () => undefined, onPaste: () => undefined }} lobbyOnly={{ checked: false, onChange: () => undefined }} finished={{ count: 12 }} />);
    const order = [...m.host.querySelectorAll('.ml-ol-col:last-child button, .ml-ol-col:last-child a.ml-ol-row, .ml-ol-col:last-child .ml-ol-row')].map((e) => text(e).slice(0, 14));
    expect(order.indexOf('Finished games')).toBeGreaterThan(order.findIndex((s) => s.startsWith('Paste')));
    expect(order.indexOf('Finished games')).toBeLessThan(order.findIndex((s) => s.startsWith('Show me')));
  });
  it('says "1 game" for one and "12 Spiele" in German', async () => {
    await m.render(<Lobby {...base} finished={{ count: 1 }} />);
    expect(text(link(m.host))).toContain('1 game on this device');
    await act(async () => i18n.setLanguage('de')); // the mounted view follows the language
    await m.render(<Lobby {...base} finished={{ count: 12 }} />);
    expect(text(link(m.host))).toBe('Beendete Spiele12 Spiele auf diesem Gerät');
  });
  it('shows no row without finished games: not for `null`, not for none given', async () => {
    await m.render(<Lobby {...base} finished={null} />);
    expect(link(m.host)).toBeNull();
    await m.render(<Lobby {...base} />);
    expect(link(m.host)).toBeNull();
  });
});

describe('the row on "Online privacy" (state 2.10 with kept games)', () => {
  const props: PrivacyPageProps = { mode: 'off', settings: null, strip: null, iosRisk: false, relayMode: 'ws', deleted: false, canReset: false, onSwitch: () => undefined, onSetting: () => undefined, onReview: () => undefined, onDeleteAll: () => undefined, onReset: () => undefined };
  it('shows "Finished games · 3 games on this device" as a link while the mode is off and games are kept', async () => {
    await m.render(<OnlinePrivacyPage {...props} finished={3} />);
    expect(text(link(m.host))).toBe('Finished games · 3 games on this device');
  });
  it.each(['on', 'paused', 'nothing'] as const)('shows no such row in the mode "%s"', async (mode) => {
    await m.render(<OnlinePrivacyPage {...props} mode={mode} settings={{ hideIp: false, lobbyOnly: false }} finished={3} />);
    expect(link(m.host)).toBeNull();
  });
  it('shows no row without finished games (0)', async () => {
    await m.render(<OnlinePrivacyPage {...props} finished={0} />);
    expect(link(m.host)).toBeNull();
  });
});

describe('the route "Finished games" works on the device alone (criterion 44)', () => {
  const GAME = savedRecord(1, Date.now() - 3600_000);
  const open = async (route: 'lobby' | 'privacy' | 'games'): Promise<void> => {
    await m.render(<OnlineScreens route={route} />);
    await settle();
  };
  it('lists the games with the online mode on, in an offline tab: no request, no activation', async () => {
    await seed([GAME]);
    await open('games');
    expect(text(m.host.querySelector('h1'))).toBe('Finished games');
    expect(m.host.querySelectorAll('ul.ml-ol-games > li')).toHaveLength(1);
    expect(createOnline).not.toHaveBeenCalled();
  });
  it('lists the games with the online mode off and the data kept', async () => {
    await seed([GAME]);
    await act(async () => optOut()); // the mounted lobby reads the same store meanwhile
    await open('games');
    expect(m.host.querySelectorAll('ul.ml-ol-games > li')).toHaveLength(1);
    expect(createOnline).not.toHaveBeenCalled();
  });
  it('lists the games when the consent text changed and the mode is paused', async () => {
    await seed([GAME]);
    const record = (await rawGet<{ consentVersion: number }>('meta', 'consent'))!;
    await rawPut('meta', { ...record, consentVersion: CONSENT_VERSION - 1 }, 'consent');
    await open('games');
    expect(m.host.querySelectorAll('ul.ml-ol-games > li')).toHaveLength(1);
  });
  it('shows the empty list where no database exists, and no layer 1', async () => {
    await open('games');
    expect(text(m.host.querySelector('h2'))).toBe('No finished games yet');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it('the offline lobby of a player with finished games shows the row with the count; the page "Online privacy" with the mode off shows it too', async () => {
    await seed([GAME, savedRecord(2, Date.now() - 7200_000, {}, 'Office', 2)]);
    await open('lobby');
    expect(text(link(m.host))).toContain('2 games on this device');
    await act(async () => optOut()); // the mounted lobby reads the same store meanwhile
    await open('privacy');
    expect(text(link(m.host))).toBe('Finished games · 2 games on this device');
  });
  it('shows no row where the database does not exist, or holds no finished game (a running game is no finished game)', async () => {
    await open('privacy');
    expect(link(m.host)).toBeNull();
    await seed([savedRecord(3, Date.now(), { status: 'running', end: null })]);
    await open('lobby');
    expect(link(m.host)).toBeNull();
  });
  it('the notice of state 12.5 names the games that storage pressure deleted, once per page load', async () => {
    const estimate = vi.fn(async () => ({ usage: 90, quota: 100 }));
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { estimate } });
    try {
      await seed(Array.from({ length: 30 }, (_, i) => savedRecord(i + 1, Date.now() - (i + 1) * 1000)));
      resetSweepForTests(); // the sweep of this page load starts now, on the games that the test planted
      await open('lobby'); // another page of the online screens opens first: it does not use up the notice
      await open('games');
      for (let i = 0; i < 100 && !m.host.querySelector('.ml-ol-msg'); i++) await act(async () => new Promise((r) => setTimeout(r, 10))); // the sweep reads and deletes through the fake database
      expect(estimate).toHaveBeenCalled();
      expect(text(m.host.querySelector('.ml-ol-msg'))).toContain('the 10 oldest finished games');
      await open('lobby'); // the same screens, another page and back: the notice belonged to the first visit
      await open('games');
      await flush();
      expect(m.host.querySelector('.ml-ol-msg')).toBeNull();
      await m.unmount();
      m = mount();
      await open('games'); // the screens open again in the same page load: no second notice
      expect(m.host.querySelector('.ml-ol-msg')).toBeNull();
    } finally {
      delete (navigator as unknown as { storage?: unknown }).storage;
    }
  });
});
