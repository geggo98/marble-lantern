// @vitest-environment jsdom
// The ways out of the start dialog "New game" (design variant A, approved by the owner on 2026-12-27): "Info" in the head, the row to the online lobby (network build),
// "Benchmark" and the privacy notice (network build) or the link to the network version (offline build with an address) at the end.
// Oracle: the approved design and the owner's requirements of 2026-12-27: following a link never discards a running game (over a running game, leaving the play screen acts like
// "keep my game"); the focus lands on the heading of the target screen; the offline build shows no online text; the dialog of a game link and of a broken link stay unchanged.
// Contribution: covers the wiring of the slots in App.tsx for both builds, the branch "leaving play while the dialog is up" with and without a running game, and the heading focus.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearEngines, registerEngine } from '../engines/registry';
import { manualStrength } from '../strength/testing';
import { App } from './App';
import { registerFakeEngine } from './dev-fake';
import { FakeNavigation } from './fake-navigation';
import { parseHash } from './game-url';

vi.mock('./adapters', () => ({ loadManifest: vi.fn() }));
vi.mock('../online/ui/local-entry', () => ({ OnlineScreens: () => <main className="ml-ol-page"><h1>Lobby</h1></main>, setGameHost: () => undefined }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ONLINE = 'https://play.example.test/marble/';
const file = { path: 'engines/cpp/engine-cpp.wasm', bytes: 1, gzipBytes: 1, sha256: '0'.repeat(64) };
const manifest = { v: 1 as const, version: 't', engines: { 'cpp-wasm': { files: [file], binaryBytes: 1, binaryGzipBytes: 1 } } };
let host: HTMLElement;
let root: Root;
const dialog = (): HTMLElement | null => document.querySelector('.ml-start');
const inDialog = (s: string): HTMLElement | null => document.querySelector(`.ml-start ${s}`);
const links = (): (string | null)[] => [...document.querySelectorAll('.ml-start a')].map((a) => a.getAttribute('href'));
const status = (): string => host.querySelector('.ml-status__who span')?.textContent ?? '';
const plies = (): number => Number(/(\d+)\//.exec(host.querySelector('.ml-status__ply')?.textContent ?? '')?.[1] ?? -1);
const click = async (el: Element, init: MouseEventInit = {}): Promise<void> => {
  await act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })));
};
async function until(condition: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`timeout waiting for: ${what}`);
    await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
  }
}
async function open(hash: string): Promise<FakeNavigation> {
  const navigation = new FakeNavigation(hash);
  await act(async () => {
    root.render(<App navigation={navigation} strengthStore={manualStrength()} manifestLoader={async () => manifest} />);
  });
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
  return navigation;
}
/** What a browser does with a link of the dialog: the click, then the new entry that the app did not write. */
async function follow(nav: FakeNavigation, href: string): Promise<void> {
  await click(inDialog(`a[href="${href}"]`)!);
  await act(async () => nav.userNavigates(href));
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
}
/** A game with one move of the engine, then "New game": the dialog stands over a running game. */
async function newGameOverRunningGame(): Promise<FakeNavigation> {
  const nav = await open('');
  await click(inDialog('[data-choice="begin-no"]')!);
  await until(() => status() === 'Your move' && plies() === 1, 'the engine moved');
  await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'New game')!);
  expect(dialog()).not.toBeNull();
  return nav;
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
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the ways out of the start dialog', () => {
  it('offline build without an address: Info in the head and Benchmark at the end; no online row, no online text', async () => {
    await open('');
    expect(links()).toEqual(['#/about', '#/bench']);
    expect(inDialog('.ml-start__head a')?.textContent).toBe('About');
    expect(inDialog('nav.ml-start__more')?.getAttribute('aria-label')).toBe('More places');
    expect(dialog()!.textContent).not.toContain('Online');
    expect(document.activeElement, 'the focus stays on "Yes, I begin"').toBe(inDialog('[data-choice="begin-yes"]'));
  });
  it('offline build with an address: the link to the lobby of the network version stands before Benchmark', async () => {
    vi.stubGlobal('__ML_ONLINE_APP_URL__', ONLINE);
    await open('');
    expect(links()).toEqual(['#/about', `${ONLINE}#/online`, '#/bench']);
  });
  it('network build: the online row stands between the game mode and the rules, the privacy notice at the end', async () => {
    vi.stubGlobal('__ML_SIGNAL__', true);
    vi.stubGlobal('__ML_ONLINE_APP_URL__', ONLINE);
    await open('');
    expect(links()).toEqual(['#/about', '#/online', '#/bench', '#/privacy-notice']);
    const choices = inDialog('.ml-start__choices')!;
    const row = choices.querySelector('.ml-start__way')!;
    expect(row, 'the row is one of the choices').not.toBeNull();
    expect(row.nextElementSibling?.matches('[data-rules-panel]')).toBe(true);
  });
  it('the dialog of a game link and of a broken link have none of these links', async () => {
    vi.stubGlobal('__ML_SIGNAL__', true);
    await open('#g=v1.&h=0&l=0');
    expect(dialog()?.getAttribute('data-dialog')).toBe('link');
    expect(links()).toEqual([]);
  });
});

describe.each([
  ['#/about', 'About'],
  ['#/bench', 'Benchmark'],
  ['#/online', 'Lobby'],
  ['#/privacy-notice', 'Lobby'],
])('following %s', (href, heading) => {
  beforeEach(() => vi.stubGlobal('__ML_SIGNAL__', true));

  it('before the first game: the screen shows with the focus on its heading; the way back asks again', async () => {
    const nav = await open('');
    await follow(nav, href);
    expect(dialog()).toBeNull();
    await until(() => document.activeElement?.tagName === 'H1', 'the focus on the heading');
    expect(document.activeElement?.textContent).toBe(heading);
    await act(async () => nav.userNavigates('#/play'));
    expect(dialog()?.getAttribute('data-dialog')).toBe('begin');
  });
  it('over a running game: the game is kept; the Play tab shows it without the dialog', async () => {
    const nav = await newGameOverRunningGame();
    await follow(nav, href);
    await act(async () => nav.userNavigates('#/play'));
    expect(dialog()).toBeNull();
    expect(plies()).toBe(1);
    expect(parseHash(nav.hash)).toMatchObject({ kind: 'game' });
  });
});

describe('a running game and the history', () => {
  it('Back after a link returns to the game at the position it had, not to an older one', async () => {
    const nav = await newGameOverRunningGame();
    const current = nav.hash;
    nav.replace('#g=v1.&h=1&l=2'); // the entry holds an older position, as after an engine move that came while the dialog stood
    await follow(nav, '#/about');
    expect(nav.hashes.at(-2), 'the entry left behind holds the current position').toBe(current);
    await act(async () => nav.back());
    await act(async () => void (await new Promise((r) => setTimeout(r, 30)))); // a travel to an older position would load it now
    expect(dialog()).toBeNull();
    expect(nav.hash, 'the entry holds the current position, not the older one').toBe(current);
    expect(plies()).toBe(1);
  });
  it('before the first game a link writes no game into the address: Back shows "New game" again', async () => {
    const nav = await open('');
    await follow(nav, '#/about');
    await act(async () => nav.back());
    expect(nav.hash).toBe('');
    expect(dialog()?.getAttribute('data-dialog')).toBe('begin');
  });
  it('a header tab during a game, without the dialog, moves no focus to the heading', async () => {
    const nav = await newGameOverRunningGame();
    await click(inDialog('[data-choice="begin-keep"]')!);
    const tab = host.querySelector<HTMLElement>('.ml-nav__link[href="#/about"]')!;
    tab.focus();
    await act(async () => nav.userNavigates('#/about'));
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(document.activeElement).toBe(tab);
  });
  it('the dialog of a pasted game link is not "kept away": it still asks after a visit to another screen', async () => {
    const nav = await newGameOverRunningGame();
    await click(inDialog('[data-choice="begin-keep"]')!);
    await act(async () => nav.userNavigates('#g=v1.&h=0&l=0'));
    expect(dialog()?.getAttribute('data-dialog')).toBe('link');
    await act(async () => nav.userNavigates('#/about'));
    await act(async () => nav.userNavigates('#/play'));
    expect(dialog()?.getAttribute('data-dialog')).toBe('link');
  });
  it('a click that opens a new tab leaves the dialog and the address as they are', async () => {
    const nav = await newGameOverRunningGame();
    const before = nav.replaces.length;
    await click(inDialog('a[href="#/about"]')!, { ctrlKey: true });
    expect(dialog()).not.toBeNull();
    expect(nav.replaces).toHaveLength(before);
  });
  it('the link to the network version keeps the running game too', async () => {
    vi.stubGlobal('__ML_ONLINE_APP_URL__', ONLINE);
    await newGameOverRunningGame();
    await click(inDialog(`a[href="${ONLINE}#/online"]`)!);
    await until(() => dialog() === null, 'the dialog closes as with "keep my game"');
    expect(plies()).toBe(1);
  });
});
