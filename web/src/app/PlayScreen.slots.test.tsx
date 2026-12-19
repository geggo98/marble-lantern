// @vitest-environment jsdom
// The slots of the play screen (UI spec, "Online parts inside eager components", rule 2 and the slot table; criteria 33, 35, 36, 41, 68 and 84): the app passes `usePlaySlots()` to `PlayScreen`, and each slot's
// content stands where the table names it. The engine is the fake engine; the slots are static nodes, as the network tier sets them.
// Oracle: the slot table ("PlayScreen, in the row above the board", "below the action bar", "in place of ActionBar", "while `allowed` is false it renders no AdvantageBar and no Explain this position and
// places `line` where the strip stands", "the board's moves go to playLocal", "the play screen reports the help level that its guide level shows"); criterion 84 ("with every optional prop absent ... render as before P6").
// Contribution: kills a slot that is ignored or placed wrongly, a strip that stays while `allowed` is false, a move that goes to the controller, and a level that is not reported.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearEngines } from '../engines/registry';
import { App } from './App';
import { registerFakeEngine } from './dev-fake';
import { FakeNavigation } from './fake-navigation';
import { humanVsEngine } from '../game/setup';
import { setPlaySlots } from '../online-shell/play-slots';
import type { PlaySlots } from '../online-shell/play-slots';

vi.mock('./adapters', () => ({ loadManifest: vi.fn() }));
vi.mock('../online/ui/local-entry', () => ({ OnlineScreens: () => null, setGameHost: () => undefined }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const file = { path: 'engines/cpp/engine-cpp.wasm', bytes: 1, gzipBytes: 1, sha256: '0'.repeat(64) };
const manifest = { v: 1 as const, version: 'test', engines: { 'cpp-wasm': { files: [file], binaryBytes: 1, binaryGzipBytes: 1 } } };

let host: HTMLElement;
let root: Root;
const q = <T extends Element = HTMLElement>(s: string): T | null => host.querySelector<T>(s);
const all = <T extends Element = HTMLElement>(s: string): T[] => [...host.querySelectorAll<T>(s)];
const settle = (): Promise<void> => act(async () => new Promise((r) => setTimeout(r, 30)));
const click = (el: Element): Promise<void> => act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
const media = (wide: boolean) =>
  (window.matchMedia = ((query: string) => ({ matches: query.includes('reduced') || (!wide && query.includes('max-width')), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia);

async function open(wide = true): Promise<void> {
  media(wide);
  const navigation = new FakeNavigation('#/play');
  await act(async () => {
    root.render(<App navigation={navigation} manifestLoader={async () => manifest} initialSetup={humanVsEngine(1, 2)} />);
  });
  await settle();
  // the fake engine is ready and has made its first move (the human is seat 1)
  await vi.waitFor(() => expect(q('.ml-status__who span')?.textContent).toBe('Your move'), { timeout: 4000 });
}
const set = (slots: PlaySlots): Promise<void> => act(async () => setPlaySlots(slots));
const order = (a: Element, b: Element): boolean => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => {
  vi.stubGlobal('__ML_SIGNAL__', true);
  localStorage.setItem('ml.start-choice', '{"v":3,"rows":4}');
  localStorage.removeItem('ml.guide-level');
  clearEngines();
  registerFakeEngine(0);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => {
    setPlaySlots(null); // the mounted screen subscribes to the slots, so the reset belongs in act
    root.unmount();
  });
  host.remove();
  vi.unstubAllGlobals();
});

describe('with no slot set (criterion 84)', () => {
  it('the screen has no online part: no strip, no note, no card "Players", no badge', async () => {
    await open();
    expect(q('[data-slot]')).toBeNull();
    expect(q('.ml-seats')).toBeNull(); // two players against the engine: as before
    expect(q('.ml-play__adv')).not.toBeNull();
    expect([...all('.ml-controls button')].map((b) => b.textContent)).toContain('New game');
  });
});

describe('the class of an online game (the phone grid gives the strip and the note rows of their own)', () => {
  it('main carries ml-play--online while an online game owns the board, and not otherwise', async () => {
    await open();
    expect(q('main.ml-play')!.classList.contains('ml-play--online')).toBe(false);
    await set({ game: { live: true } });
    expect(q('main.ml-play')!.classList.contains('ml-play--online')).toBe(true);
    await set({});
    expect(q('main.ml-play')!.classList.contains('ml-play--online')).toBe(false);
  });
});

describe('the result card of an online game on a phone (criterion 43: the end actions stay reachable)', () => {
  it('stands in a row of its own and not over the board; the main gets ml-play--result', async () => {
    await open(false);
    await set({ game: { live: false }, result: <div data-slot="result">card</div> });
    const card = q('[data-slot="result"]')!;
    expect(card.closest('.ml-play__result')).not.toBeNull();
    expect(card.closest('.ml-play__notice')).toBeNull(); // not the overlay of the board
    expect(q('main.ml-play')!.classList.contains('ml-play--result')).toBe(true);
  });
  it('on a wide screen it stands in the side column and the class is absent', async () => {
    await open(true);
    await set({ game: { live: false }, result: <div data-slot="result">card</div> });
    expect(q('.ml-play__side')!.contains(q('[data-slot="result"]'))).toBe(true);
    expect(q('main.ml-play')!.classList.contains('ml-play--result')).toBe(false);
  });
});

describe('the strip, the note, the action bar and the menu rows', () => {
  const nodes: PlaySlots = {
    strip: <div data-slot="strip">strip</div>,
    note: <div data-slot="note">note</div>,
    actionBar: <div data-slot="actionbar">bar</div>,
    menuRows: <div data-slot="menurows">row</div>,
    game: { live: true },
  };
  it('puts the strip between the status line and the board', async () => {
    await open();
    await set(nodes);
    const strip = q('[data-slot="strip"]')!;
    expect(order(q('.ml-status')!, strip)).toBe(true);
    expect(order(strip, q('.ml-play__boardwrap')!)).toBe(true);
  });
  it('puts the note below the action bar, the action bar in place of Undo (New game stays after it), and the menu rows after the privacy row (wide)', async () => {
    await open();
    await set(nodes);
    const side = q('.ml-play__side')!;
    expect(side.contains(q('[data-slot="actionbar"]'))).toBe(true);
    expect(order(q('[data-slot="actionbar"]')!, q('[data-slot="note"]')!)).toBe(true);
    expect([...side.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Undo'); // an online game has no Undo
    const newGame = [...side.querySelectorAll('button')].find((b) => b.textContent === 'New game')!; // criterion 41: it asks first, so it stays
    expect(order(q('[data-slot="actionbar"]')!, newGame)).toBe(true);
    expect([...side.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Swap sides');
    expect(order(q('a[href="#/online/privacy"]')!, q('[data-slot="menurows"]')!)).toBe(true);
  });
  it('on a small screen: the action bar holds the slot in place of Undo and keeps New game, and the menu holds the rows', async () => {
    await open(false);
    await set(nodes);
    const bar = q('.ml-actionbar')!;
    expect(bar.querySelector('[data-slot="actionbar"]')).not.toBeNull();
    expect([...bar.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['New game', 'Menu']);
    await click(bar.querySelector('button[aria-haspopup="dialog"]')!);
    const menu = document.querySelector('#ml-menu')!;
    expect(menu.querySelector('[data-slot="menurows"]')).not.toBeNull();
    expect(menu.textContent).not.toContain('Swap sides');
  });
});

describe('the status line, the card "Players", the guides line and the move list', () => {
  it('shows the status text of the slot, and the app\'s own text without it', async () => {
    await open();
    const own = q('.ml-status__who span')!.textContent;
    await set({ statusText: 'Checking that both boards match …' });
    expect(q('.ml-status__who span')!.textContent).toBe('Checking that both boards match …');
    await set({});
    expect(q('.ml-status__who span')!.textContent).toBe(own);
  });
  it('shows the card "Players" in a game of two when a badge is set, with the names and badges of the slots', async () => {
    await open();
    await set({ seatBadge: (s) => <span data-slot={`badge-${s}`}>badge {s}</span>, seatName: (s) => (s === 0 ? 'Grandma' : 'You') });
    const rows = all('.ml-seats__row');
    expect(rows.map((r) => r.querySelector('span:not([data-slot])')?.textContent)).toEqual(['Grandma', 'You']);
    expect(rows[0]!.querySelector('[data-slot="badge-0"]')).not.toBeNull();
    expect(rows[1]!.querySelector('[data-slot="badge-1"]')).not.toBeNull();
  });
  it('puts the guides line inside the card "Move guides"', async () => {
    await open();
    await set({ guidesLine: <p data-slot="guides-line">line</p> });
    expect(q('.ml-guides-card')!.contains(q('[data-slot="guides-line"]'))).toBe(true);
  });
  it('puts the mark and the note into the move list', async () => {
    await open();
    await set({ moveMark: (i) => <b data-slot={`mark-${i}`}>KI</b>, moveListNote: <p data-slot="list-note">note</p> });
    expect(q('.ml-moves')!.contains(q('[data-slot="list-note"]'))).toBe(true);
    const moves = all('.ml-moves__move');
    expect(moves.length).toBeGreaterThan(0); // the engine has moved
    expect(moves[0]!.querySelector('[data-slot="mark-0"]')).not.toBeNull();
  });
});

describe('engine output (criterion 35)', () => {
  it('while `allowed` is false: no advantage strip and no "Explain this position"; the line stands where the strip stands', async () => {
    await open();
    expect(q('.ml-play__adv > *')).not.toBeNull();
    expect(host.textContent).toContain('Explain this position');
    await set({ engineOutput: { allowed: false, line: <p data-slot="strip-line">In an online game, the advantage bar …</p> } });
    const adv = q('.ml-play__adv')!;
    expect(adv.querySelector('[data-slot="strip-line"]')).not.toBeNull();
    expect(adv.children).toHaveLength(1); // the line only: no bar next to it
    expect(host.textContent).not.toContain('Explain this position');
  });
  it('while `allowed` is true: the strip and the card are back, and the line is gone', async () => {
    await open();
    await set({ engineOutput: { allowed: false, line: <p data-slot="strip-line">line</p> } });
    await set({ engineOutput: { allowed: true, line: <p data-slot="strip-line">line</p> } });
    expect(q('[data-slot="strip-line"]')).toBeNull();
    expect(host.textContent).toContain('Explain this position');
  });
});

describe('the new game button and the help level', () => {
  // the slots of these tests are the ones the bridge produces: `actionBar` is always set while an online game owns the board (the review of slice 4 found tests without it, a configuration that never occurs)
  const bar = <button type="button" data-slot="action-bar">End game</button>;
  for (const wide of [true, false]) {
    it(`${wide ? 'wide' : 'phone'}: with the action bar of the game set, "New game" stays, calls the slot first, and the dialog opens only when the slot lets it proceed`, async () => {
      await open(wide);
      let proceed: (() => void) | null = null;
      await set({ newGame: (p) => void (proceed = p), game: { live: true }, actionBar: bar });
      expect(q('[data-slot="action-bar"]')).not.toBeNull(); // the bar of the game stands
      const buttons = all('button').filter((b) => b.textContent === 'New game');
      expect(buttons, all('button').map((b) => b.textContent).join('|')).toHaveLength(1);
      await click(buttons[0]!);
      expect(proceed).not.toBeNull();
      expect(document.querySelector('[role="dialog"]')).toBeNull(); // not yet
      await act(async () => proceed!());
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    });
  }
  it('reports the help level of the guide level at mount and at every change: targets, then ai', async () => {
    await open();
    const reported: string[] = [];
    await set({ reportHelp: async (l) => void reported.push(l) });
    expect(reported.at(-1)).toBe('targets'); // the stored default of the guide level is "targets"
    await click(q('input[data-guides-level="eval"]')!);
    expect(reported.at(-1)).toBe('ai');
    await click(q('input[data-guides-level="none"]')!);
    expect(reported.at(-1)).toBe('none');
  });
});

describe('the board\'s moves go to the slot, not to the controller', () => {
  it('a tap on a piece and a target calls playMove with the move; the game on the controller does not change', async () => {
    await open();
    const played: number[] = [];
    await set({ playMove: async (m) => void played.push(m) });
    const before = all('.ml-moves__move').length;
    const piece = all('[data-cell][aria-label*="your piece"]')[0]!;
    await click(piece);
    const target = all('[data-cell][aria-label*="target"]')[0]!;
    await click(target);
    expect(played).toHaveLength(1);
    expect(Number.isInteger(played[0])).toBe(true);
    await settle();
    expect(all('.ml-moves__move').length).toBe(before); // the slot did not play it on the controller
  });
});

describe('a board that takes no move (criterion 68)', () => {
  it('carries the inert class while the slot says so, and takes the tap again when it does not', async () => {
    await open();
    expect(q('.ml-board__svg')!.classList.contains('is-inert')).toBe(false);
    await set({ boardInert: true });
    expect(q('.ml-board__svg')!.classList.contains('is-inert')).toBe(true);
    await set({ boardInert: false });
    expect(q('.ml-board__svg')!.classList.contains('is-inert')).toBe(false);
  });
});

describe('the one polite region (criterion 67)', () => {
  // other polite regions of the page (the shell's announcer, the update notice) are empty here: what is said stands in exactly one of them
  const said = (): string[] => all('.ml-visually-hidden[role="status"]').map((e) => e.textContent ?? '').filter((x) => x !== '');
  it('says the sentence of the slot when it changes, in one region only', async () => {
    await open();
    await set({ announcement: 'Grandma now plays with AI help.' });
    expect(said()).toEqual(['Grandma now plays with AI help.']);
    await set({ announcement: 'Sync' });
    expect(said()).toEqual(['Sync']);
  });
  it('without a sentence it says the last move, as before', async () => {
    await open();
    expect(said()).toHaveLength(1);
    expect(said()[0]).toMatch(/: \w+ to \w+/); // "announce_move": the engine made the first move
    await set({ announcement: 'Sync' });
    await set({});
    expect(said()).toEqual(['Sync']); // a sentence that is gone does not wipe what was said: the region changes only for a new sentence or a new move
  });
});
