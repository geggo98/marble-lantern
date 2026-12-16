// @vitest-environment jsdom
// "Continue this game?" with the step control and "Two players on this device" in the app (UI spec, flow 11 and "StartDialog in the eager shell"; criteria 51 (the part of the offline build) and 80).
// Oracle: the game spec, "Continuing a position": the player chooses the start ply k (default: the length of the history), the new game is a copy of the first k moves, against the engine "the address carries `h` and
// `l`; for two players on this device it carries neither"; the source link keeps its history entry; a link of three players has no such seatings. The histories are legal games of the tiny generator.
// Contribution: the wiring of `steps` and `onTwoPlayers` in `App.tsx` (the seats and the cut history of each button).
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearEngines } from '../engines/registry';
import type { EnginesManifest } from '../engines/registry';
import { seeded } from '../engines/testing/fake-engine';
import { tinyLegalMoves } from '../engines/testing/tiny-moves';
import { applyMove, initialOwners, sideToMove } from '../game/board-state';
import { App } from './App';
import { registerFakeEngine } from './dev-fake';
import { FakeNavigation } from './fake-navigation';
import { formatGameFragment, formatOnlineFragment, parseHash } from './game-url';

vi.mock('./adapters', () => ({ loadManifest: vi.fn() }));
const file = { path: 'engines/cpp/engine-cpp.wasm', bytes: 1, gzipBytes: 1, sha256: '0'.repeat(64) };
const manifest: EnginesManifest = { v: 1, version: 'test', engines: { 'cpp-wasm': { files: [file], binaryBytes: 1, binaryGzipBytes: 1 } } };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const q = <T extends Element = HTMLElement>(selector: string): T | null => document.querySelector<T>(selector);
const status = (): string => q('.ml-status__who span')?.textContent ?? '';
const plies = (): number => Number(/(\d+)\//.exec(q('.ml-status__ply')?.textContent ?? '')?.[1] ?? -1);
const dialog = (): HTMLElement | null => q('[role="dialog"]');
const choice = (name: string): HTMLElement => q(`[data-choice="${name}"]`)!;
const out = (): string => q('output.ml-start__stepper-value')?.textContent ?? '';

async function until(condition: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`timeout waiting for: ${what}`);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
}
async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}
async function mount(nav: FakeNavigation): Promise<void> {
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduced'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
  localStorage.setItem('ml.start-choice', '{"v":3,"rows":4}');
  clearEngines();
  registerFakeEngine(0);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<App manifestLoader={async () => manifest} navigation={nav} />);
  });
}
afterEach(async () => {
  localStorage.clear();
  await act(async () => root.unmount());
  host.remove();
});

function legalGame(plies: number, seed = 4): number[] {
  const random = seeded(seed);
  const owner = initialOwners();
  const moves: number[] = [];
  for (let i = 0; i < plies; i++) {
    const legal = tinyLegalMoves(owner, sideToMove(i));
    const move = legal[Math.floor(random() * legal.length)]!;
    applyMove(owner, move);
    moves.push(move);
  }
  return moves;
}
/** The address of an online game or of a saved game: moves and variant, no `h` and no `l`. */
const linkOf = (n: number): { moves: number[]; hash: string } => {
  const moves = legalGame(n);
  return { moves, hash: formatOnlineFragment({ moves, variant: { jump: 'adjacent', players: 2 } }) };
};
const movesOf = (hash: string): number[] => [...(parseHash(hash) as unknown as { link: { moves: number[] } }).link.moves];

describe('the dialog of a game link of two players has the step control and "Two players on this device" (criterion 80, the part of an offline build)', () => {
  it('shows "Ply 6 of 6", Back and Forward, and the new button; no "Challenge a contact" (the online mode is not part of this build)', async () => {
    const { hash } = linkOf(6);
    await mount(new FakeNavigation(hash));
    expect(dialog()!.textContent).toContain('Continue this game?');
    expect(out()).toBe('Ply 6 of 6');
    expect(choice('link-two').textContent).toBe('Two players on this device');
    expect([...document.querySelectorAll('button')].some((b) => b.textContent === 'Challenge a contact')).toBe(false);
  });

  it('"Continue as the other side" after stepping back to ply 3 loads the first 3 moves and the engine, on the side that was the other one at ply 3', async () => {
    const { moves, hash } = linkOf(6);
    const nav = new FakeNavigation(hash);
    await mount(nav);
    for (let i = 0; i < 3; i++) await click(choice('step-back'));
    expect(out()).toBe('Ply 3 of 6');
    await click(choice('link-other-side')); // at ply 3 the side on move is 1, so "the other side" is side 0: the engine (side 1) is on move and answers at once
    await until(() => plies() === 4 && status() === 'Your move', 'the engine answered the cut position');
    const written = movesOf(nav.hash);
    expect(written.slice(0, 3)).toEqual(moves.slice(0, 3)); // the position that the player chose, not the whole link
    expect(parseHash(nav.hash)).toMatchObject({ kind: 'game', link: { humanSide: 0 } });
    expect(nav.entries).toHaveLength(1); // the entry of the link becomes the entry of this game, as before
  });

  it('"Continue as the side on move" at the chosen ply plays the side that is on move there', async () => {
    const { moves, hash } = linkOf(6);
    const nav = new FakeNavigation(hash);
    await mount(nav);
    await click(choice('step-back')); // ply 5: side 1 is on move
    await click(choice('link-side-to-move'));
    await until(() => plies() === 5 && status() === 'Your move', 'position of ply 5 loaded');
    expect(movesOf(nav.hash)).toEqual(moves.slice(0, 5));
    expect(parseHash(nav.hash)).toMatchObject({ kind: 'game', link: { humanSide: 1 } }); // the person plays the side on move at ply 5, which is side 1
  });

  it('state 11.3: continuing against the engine is an offline game with all analysis: the address carries `h` and `l`, the card "Explain this position" works, and nothing of the online play screen shows', async () => {
    // Oracle: gallery state 11.3 and the game spec, "Hints and analysis" (column "In a finished game and in a continuation") and "Continuing a position": a continuation against the engine is an offline
    // game; its address carries `h` and `l`; the card "Explain this position" works on it as on any game; the engine help is not limited, because the limit belongs to a live online game.
    // Contribution: the branch of `startSetup` that a link's continuation takes (the engine seat), seen from the screen; the `h`/`l` part of the written address.
    const { hash } = linkOf(6);
    const nav = new FakeNavigation(hash);
    await mount(nav);
    await click(choice('step-back'));
    await click(choice('link-side-to-move'));
    await until(() => plies() === 5 && status() === 'Your move', 'position of ply 5 loaded');
    const link = (parseHash(nav.hash) as unknown as { link: { humanSide?: number; level?: number } }).link;
    expect(link.humanSide).toBe(1); // `h`: the person plays the side that was on move at ply 5
    expect(link.level).toBeTypeOf('number'); // `l`: the strength of the engine
    expect(nav.hash).toMatch(/&h=1/);
    expect(nav.hash).toMatch(/&l=\d+/);
    expect(q('[data-explain-card]')).not.toBeNull();
    expect(q('[data-explain-card]')!.hasAttribute('data-disabled')).toBe(false); // "Explain this position" works on the continued game
    expect(document.querySelectorAll('a[data-explain-link]')).toHaveLength(5);
    expect(q('.ml-play--online')).toBeNull(); // no online play screen, no limit of the engine output
    expect(q('.ml-ol-strip, .ml-ol-conn')).toBeNull();
  });

  it('"Two players on this device" starts a game of two human seats from the chosen ply, with an address without `h` and `l`, and the engine does not move', async () => {
    const { moves, hash } = linkOf(6);
    const nav = new FakeNavigation(hash);
    await mount(nav);
    await click(choice('step-back'));
    await click(choice('step-back')); // ply 4
    await click(choice('link-two'));
    await until(() => plies() === 4, 'the position of ply 4 loaded');
    expect(dialog()).toBeNull();
    expect(nav.hash).toBe(formatOnlineFragment({ moves: moves.slice(0, 4), variant: { jump: 'adjacent', players: 2 } }));
    expect(nav.hash).not.toMatch(/&[hl]=/);
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(plies()).toBe(4); // two humans: nobody answers for the side on move
    expect(status()).not.toBe('');
  });

  it('a link with `h` keeps its dialog: no step control and no "Two players on this device" (the spec names the links without `h`)', async () => {
    const moves = legalGame(6);
    await mount(new FakeNavigation(formatGameFragment({ moves, humanSide: 1, level: 2 })));
    expect(dialog()!.textContent).toContain('Continue this game?');
    expect(q('output.ml-start__stepper-value')).toBeNull();
    expect(q('[data-choice="link-two"]')).toBeNull();
    expect(choice('link-side-to-move')).not.toBeNull();
  });

  it('a link of three players has no step control and no "Two players" (the seatings of the step control are for two players)', async () => {
    const nav = new FakeNavigation('#g=v1.&p=3');
    await mount(nav);
    expect(dialog()!.textContent).toContain('Continue this game?');
    expect(q('output.ml-start__stepper-value')).toBeNull();
    expect(q('[data-choice="link-two"]')).toBeNull();
  });
});
