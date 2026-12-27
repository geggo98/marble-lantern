// @vitest-environment jsdom
// The shell of the online mode inside the app (UI spec, "Online parts inside eager components" and flows 1 and 9; criteria 1, 11 (DOM part), 56 and 84 (`privacyRow`)).
// Oracle: criterion 11: "An offline build has no tab 'Online'"; criterion 1: "the chip says 'Offline'"; criterion 56: layer 3 opens from the footer; state 9.1: the menu row "Online privacy"
// in every page of a signal-URL build; "With every optional prop absent ... render as before P6". The local tier is replaced by a double that records when it loads.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearEngines, registerEngine } from '../engines/registry';
import { App } from './App';
import { registerFakeEngine } from './dev-fake';
import { FakeNavigation } from './fake-navigation';
import { humanVsEngine } from '../game/setup';
import { setIncomingNotice } from '../online-shell/incoming-store';

vi.mock('./adapters', () => ({ loadManifest: vi.fn() }));
const loaded = vi.hoisted(() => ({ routes: [] as string[], hosts: [] as unknown[] }));
vi.mock('../online/ui/local-entry', () => {
  return {
    OnlineScreens: ({ route }: { route: string }) => (loaded.routes.push(route), <div data-testid="online-screens" data-route={route} />),
    setGameHost: (h: unknown) => void loaded.hosts.push(h),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
const q = <T extends Element = HTMLElement>(s: string): T | null => host.querySelector<T>(s);

async function open(hash: string, initialSetup?: ReturnType<typeof humanVsEngine>): Promise<FakeNavigation> {
  const navigation = new FakeNavigation(hash);
  await act(async () => {
    root.render(<App navigation={navigation} manifestLoader={async () => ({ v: 1, version: 't', engines: {} })} {...(initialSetup ? { initialSetup } : {})} />);
  });
  await act(async () => new Promise((r) => setTimeout(r, 20)));
  return navigation;
}

beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduced'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
  localStorage.setItem('ml.start-choice', '{"v":3,"rows":4}');
  clearEngines();
  registerFakeEngine(0);
  registerEngine({ id: 'java-wasmgc', labelKey: 'engine.javaWasmGc', runtime: 'wasm-gc', language: 'Java', isAvailable: () => false, create: () => { throw new Error('unavailable'); } });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  loaded.routes = [];
  loaded.hosts = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('an offline build (__ML_SIGNAL__ is false; criterion 11, DOM part)', () => {
  it('has no tab "Online", no chip, no footer link to layer 3 and no menu row; the page looks as before P6', async () => {
    await open('#/play');
    expect(q('a[href="#/online"]')).toBeNull();
    expect(q('.ml-ol-chip')).toBeNull();
    expect(q('a[href="#/privacy-notice"]')).toBeNull();
    expect(q('a[href="#/online/privacy"]')).toBeNull();
    expect(q('.ml-badge')?.textContent).toBe('offline'); // the old badge of the static build
    expect([...host.querySelectorAll('.ml-nav__link')].map((a) => a.textContent)).toEqual(['Play', 'Benchmark', 'About']);
  });
  it('the About page has no link to layer 3', async () => {
    await open('#/about');
    await vi.waitFor(() => expect(q('.ml-page')).not.toBeNull());
    expect(q('a[href="#/privacy-notice"]')).toBeNull();
  });
  it('has no place for the notice of an incoming challenge: a notice that something sets is not drawn', async () => {
    await open('#/play');
    await act(async () => setIncomingNotice(<p data-testid="the-notice">A challenge</p>));
    expect(q('[data-testid="the-notice"]')).toBeNull();
    await act(async () => setIncomingNotice(null));
  });
  it('treats #/online as an unknown address: the play screen, and the local tier never loads', async () => {
    await open('#/online');
    expect(q('[data-testid="online-screens"]')).toBeNull();
    expect(loaded.routes).toEqual([]); // no online screen was ever rendered
    expect(q('.ml-play')).not.toBeNull();
  });
});

describe('a signal-URL build (__ML_SIGNAL__ is true)', () => {
  beforeEach(() => vi.stubGlobal('__ML_SIGNAL__', true));

  it('shows the chip "Offline" in place of the old badge, the tab "Online" between Play and Benchmark, and the footer link; nothing of the online mode loads at start (criterion 1)', async () => {
    await open('#/play');
    expect(q('.ml-ol-chip')?.textContent).toBe('Offline');
    expect(q('.ml-header .ml-badge:not(.ml-ol-chip)')).toBeNull(); // the chip replaces the badge (open question 4, recommendation)
    expect([...host.querySelectorAll('.ml-nav__link')].map((a) => a.textContent)).toEqual(['Play', 'Online', 'Benchmark', 'About']);
    expect(q('.ml-footer a[href="#/privacy-notice"]')?.textContent).toBe('Privacy notice and imprint');
    expect(q('.ml-footer a[href="#/privacy-notice"]')?.getAttribute('target')).toBeNull(); // the app routes the notice itself: same tab (the join page alone opens a new one)
    expect(loaded.routes).toEqual([]); // no online screen was ever rendered
  });
  it('shows the row "Online privacy" in the side column of the play screen (state 9.1)', async () => {
    await open('#/play');
    expect(q('.ml-play__side a[href="#/online/privacy"]')?.textContent).toBe('Online privacy');
  });
  it('shows the row "Online privacy" in the menu of a small screen (state 9.1)', async () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes('reduced') || query.includes('max-width'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    await open('#/play');
    expect(q('.ml-play__side')).toBeNull(); // no side column on a small screen
    const menuButton = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-haspopup') === 'dialog')!;
    await act(async () => void menuButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(document.querySelector('#ml-menu a[href="#/online/privacy"]')?.textContent).toBe('Online privacy');
  });
  it.each([
    ['#/online', 'lobby'],
    ['#/online/privacy', 'privacy'],
    ['#/online/games', 'games'],
    ['#/privacy-notice', 'notice'],
  ])('%s opens the online screens with the route %s; the local tier loads then', async (hash, route) => {
    await open(hash);
    await vi.waitFor(() => expect(q('[data-testid="online-screens"]')?.getAttribute('data-route')).toBe(route));
    expect(loaded.routes.length).toBeGreaterThan(0);
    expect(q('.ml-play')).toBeNull();
  });
  // Review finding of the browser test of slice 5 (criterion 67: "Each page has exactly one element with role="status""): the online screens have their own announcer, so the region of the shell must not stand beside it.
  // Oracle: criterion 67. Contribution: kills a shell that keeps its region on the online screens (two regions on every page of the Online tab).
  it('the online screens have one polite region, theirs: the shell holds none beside it, and the play screen keeps the region of the shell', async () => {
    await open('#/online');
    await vi.waitFor(() => expect(q('[data-testid="online-screens"]')).not.toBeNull());
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(0); // the double of the screens draws no announcer; the real one draws one
    await act(async () => root.unmount());
    root = createRoot(host);
    await open('#/play');
    expect(host.querySelectorAll('[role="status"]').length).toBeGreaterThan(0);
  });
  // Slice 3 held the host back (review finding 1) because "Accept" would have replaced the offline game while no screen showed the online game. Slice 4 has that screen (the slots of `PlayScreen`),
  // so the app lends its host again. Oracle: UI spec, "Loading the tiers", item 2 ("the game screen of slice 3 or 4 lends the host"), "Build order" ("each entry point appears only with the slice that fills it").
  // Contribution: kills a build that keeps `GAME_SCREEN_BUILT` off, and one that lends the host on the play screen alone (the games instance is created only after the local tier has the host).
  it('lends its game host to the online code once the local tier has loaded: the controller of the page and the three hooks of the engine; the play screen alone lends nothing', async () => {
    await open('#/play');
    expect(loaded.hosts).toEqual([]);
    await act(async () => root.unmount());
    root = createRoot(host);
    await open('#/online');
    await vi.waitFor(() => expect(loaded.hosts.length).toBeGreaterThan(0));
    const h = loaded.hosts.at(-1) as { controller: { state: unknown }; ensureVariant: unknown; checkPosition: unknown; chooseMove: unknown };
    expect(h.controller.state).toBeDefined();
    expect([typeof h.ensureVariant, typeof h.checkPosition, typeof h.chooseMove]).toEqual(['function', 'function', 'function']);
  });
  it('the flag of the game screen is on in slice 4, and the host is built from the controller of the page and the three hooks of the engine', async () => {
    const { GAME_SCREEN_BUILT, gameHostOf } = await import('./online-host');
    expect(GAME_SCREEN_BUILT).toBe(true);
    const controller = { state: {} } as never;
    const h = gameHostOf(controller, { legalMoves: async () => [], outcome: async () => ({ kind: 'ongoing' }) });
    expect(h.controller).toBe(controller);
  });
  it('shows the notice of an incoming challenge over the play screen, and takes it away again (state 7.10, criterion 30)', async () => {
    await open('#/play');
    await act(async () => setIncomingNotice(<p data-testid="the-notice">A challenge</p>));
    expect(q('[data-testid="the-notice"]')).not.toBeNull();
    expect(q('.ml-play')).not.toBeNull(); // the page behind it stays
    await act(async () => setIncomingNotice(null));
    expect(q('[data-testid="the-notice"]')).toBeNull();
  });
  it('the About page links to layer 3 (criterion 56); an offline build does not', async () => {
    await open('#/about');
    await vi.waitFor(() => expect(q('.ml-page a[href="#/privacy-notice"]')?.textContent).toBe('Privacy notice and imprint'));
  });
  it('the tab is current on #/online and not on the play screen', async () => {
    await open('#/online');
    expect(q('.ml-nav__link[href="#/online"]')?.getAttribute('aria-current')).toBe('page');
    expect(q('.ml-nav__link[href="#/play"]')?.getAttribute('aria-current')).toBeNull();
  });
  it('the tab is not current on the play screen and not on "Online privacy" or layer 3', async () => {
    for (const hash of ['#/play', '#/online/privacy', '#/privacy-notice']) {
      await act(async () => root.unmount());
      root = createRoot(host);
      await open(hash);
      expect(q('.ml-nav__link[href="#/online"]')?.getAttribute('aria-current'), hash).toBeNull();
    }
  });
  it('leaving a running game for the Online tab keeps the address of the tab: the app does not write the game into it', async () => {
    const nav = await open('#/play', humanVsEngine(1, 2));
    await vi.waitFor(() => expect(q('.ml-play')).not.toBeNull());
    const replaces = nav.replaces.length;
    await act(async () => nav.userNavigates('#/online'));
    await vi.waitFor(() => expect(q('[data-testid="online-screens"]')).not.toBeNull());
    expect(nav.hash).toBe('#/online');
    expect(nav.replaces.length).toBe(replaces);
  });
  it('a click on the tab changes the route without a reload, and a click on the brand returns to the play screen', async () => {
    const nav = await open('#/play');
    expect(q('[data-testid="online-screens"]')).toBeNull();
    nav.entries[nav.index]!.hash = '#/online';
    await act(async () => window.dispatchEvent(new HashChangeEvent('hashchange')));
    await vi.waitFor(() => expect(q('[data-testid="online-screens"]')).not.toBeNull());
    nav.entries[nav.index]!.hash = '#/play';
    await act(async () => window.dispatchEvent(new HashChangeEvent('hashchange')));
    expect(q('[data-testid="online-screens"]')).toBeNull();
  });
});
