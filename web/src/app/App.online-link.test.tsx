// @vitest-environment jsdom
// The link of the offline build to the online version inside the app (footer, menu of the play screen, side column).
// Oracle: the owner's wish of 2026-12-19: "the Pages version must not just disable the online mode, it must point to the online version with a link"; the task: "when it is set, the OFFLINE build
// shows a small notice with a link ...; when unset, nothing is shown" and "the build is byte-identical to today's" (the byte part: scripts/web/build.zsh, check 6d). A signal-URL build is the
// online version itself and never carries the link (vite.config.ts defines the address as '' there; the test stubs it to prove that the app does not depend on that alone).
// Owner decision of 2026-12-27: the link goes straight to the online lobby, `<address>#/online`.
// Contribution: covers the three outcomes of the wiring in App.tsx (no address, address in an offline build, address in a signal-URL build) on the pages that have a footer and on the play screen.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearEngines, registerEngine } from '../engines/registry';
import { REPO_URL } from '../ui/Chrome';
import { App } from './App';
import { registerFakeEngine } from './dev-fake';
import { FakeNavigation } from './fake-navigation';

vi.mock('./adapters', () => ({ loadManifest: vi.fn() }));
vi.mock('../online/ui/local-entry', () => ({ OnlineScreens: () => null, setGameHost: () => undefined }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ONLINE = 'https://play.example.test/marble/';
let host: HTMLElement;
let root: Root;
const q = <T extends Element = HTMLElement>(s: string): T | null => host.querySelector<T>(s);

const noMatchMedia = (small: boolean) =>
  ((query: string) => ({ matches: query.includes('reduced') || (small && query.includes('max-width')), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;

async function open(hash: string): Promise<void> {
  const navigation = new FakeNavigation(hash);
  await act(async () => {
    root.render(<App navigation={navigation} manifestLoader={async () => ({ v: 1, version: 't', engines: {} })} />);
  });
  await act(async () => new Promise((r) => setTimeout(r, 20)));
}

beforeEach(() => {
  window.matchMedia = noMatchMedia(false);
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
  vi.unstubAllGlobals();
});

describe('no address of the online version (the build without ML_ONLINE_APP_URL)', () => {
  it.each(['#/play', '#/about', '#/bench'])('%s shows no link to an online version, only the source link in the footer', async (hash) => {
    vi.stubGlobal('__ML_ONLINE_APP_URL__', '');
    await open(hash);
    expect(q('.ml-online-link')).toBeNull();
    expect([...host.querySelectorAll('.ml-footer a')].map((a) => a.getAttribute('href'))).toEqual([REPO_URL]);
  });
});

describe('an address of the online version (the offline build with ML_ONLINE_APP_URL)', () => {
  beforeEach(() => vi.stubGlobal('__ML_ONLINE_APP_URL__', ONLINE));

  it.each(['#/play', '#/about', '#/bench'])('%s has the link in the footer: the address, noopener noreferrer, no referrer', async (hash) => {
    await open(hash);
    const a = q<HTMLAnchorElement>('.ml-footer .ml-online-link a');
    expect(a?.getAttribute('href')).toBe(`${ONLINE}#/online`);
    expect(a?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(host.querySelectorAll('.ml-footer .ml-online-link')).toHaveLength(1);
    expect(q('.ml-footer .ml-card'), 'the footer holds the inline form, not the card of the menu').toBeNull();
  });
  it('keeps the source link of the footer', async () => {
    await open('#/play');
    expect([...host.querySelectorAll('.ml-footer a')].map((a) => a.getAttribute('href'))).toEqual([REPO_URL, `${ONLINE}#/online`]);
  });
  it('the play screen also has the row in its side column (it is the way to the link on a small screen, where the footer is hidden)', async () => {
    await open('#/play');
    expect(q('.ml-play__side .ml-card.ml-online-link a')?.getAttribute('href')).toBe(`${ONLINE}#/online`);
  });
  it('the menu of a small screen has the row', async () => {
    window.matchMedia = noMatchMedia(true);
    await open('#/play');
    expect(q('.ml-play__side')).toBeNull();
    const menuButton = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-haspopup') === 'dialog')!;
    await act(async () => void menuButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(document.querySelector('#ml-menu .ml-card.ml-online-link a')?.getAttribute('href')).toBe(`${ONLINE}#/online`);
  });
  it('a build that also has the online mode (__ML_SIGNAL__) links to nothing: it is the online version', async () => {
    vi.stubGlobal('__ML_SIGNAL__', true);
    await open('#/play');
    expect(q('.ml-online-link')).toBeNull();
    expect(q('.ml-footer a[href="#/privacy-notice"]')).not.toBeNull(); // the control: the signal-URL footer is there
  });
});
