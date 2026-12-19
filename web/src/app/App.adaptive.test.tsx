// @vitest-environment jsdom
// Adaptive strength in the app, with the fake engine and injected stores: a fresh browser plays adaptive + considerate and says so on the
// engine card and in the address; an old link stays manual and classic; the sheet saves the choice; a finished game writes its record.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearEngines } from '../engines/registry';
import type { EnginesManifest } from '../engines/registry';
import { App } from './App';
import { registerFakeEngine } from './dev-fake';
import { FakeNavigation } from './fake-navigation';
import { decodeMoves, parseHash } from './game-url';
import { browserAdaptiveStore } from '../adaptive/controller';
import { browserGameStore } from '../adaptive/record';
import { browserStrengthStore, memoryStrengthStore } from '../strength/settings';
import type { StrengthStore } from '../strength/settings';
import { WorkerEngine } from '../engines/client';
import { registerEngine } from '../engines/registry';
import { FakeEngineCore, FakeWorker, seeded } from '../engines/testing/fake-engine';
import { StrengthManager } from '../strength/manager';
import { tinyLegalMoves } from '../engines/testing/tiny-moves';
import { applyMove, initialOwners, sideToMove } from '../game/board-state';
import { formatGameFragment } from './game-url';

const TWO_PLAYER_WIN_MOVES = 'BjueYAQ8aAg_hcDnelASb4xh6bQ8EMbjMc6oEQqWMyNxOupNOeKWNpmIOtCIQEdzTXXhkoOsprqJZ5Xp2fVTtcL0kMO328_Ttv6dpMAcbpyDadQdTvDoJlGt0Hk-goaPd-d7OkPp_PPandLU6NR79aN1Qds5joe7qfNOHcODAhmglKvdMM28SFDDwoAgc68h6hSF1dRAE4zYJVD2dEZx-Wl7SSmo96I7pXdNK9qdsbumlI1cmKZe4NDtPEcGcQoDaFNTGptk0Os5pD7fwfNc28A'; // e2e/fixtures.ts TWO_PLAYER_WIN (119 plies, side 0 wins)

vi.mock('./adapters', () => ({ loadManifest: vi.fn() }));

const file = { path: 'engines/cpp/engine-cpp.wasm', bytes: 1, gzipBytes: 1, sha256: '0'.repeat(64) };
const manifest: EnginesManifest = { v: 1, version: 'test', engines: { 'cpp-wasm': { files: [file], binaryBytes: 1, binaryGzipBytes: 1 } } };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const q = <T extends Element = HTMLElement>(selector: string): T | null => document.querySelector<T>(selector);
const all = <T extends Element = HTMLElement>(selector: string): T[] => [...document.querySelectorAll<T>(selector)];
const plies = (): number => Number(/(\d+)\//.exec(q('.ml-status__ply')?.textContent ?? '')?.[1] ?? -1);

async function until(condition: () => boolean, what: string, ms = 5000): Promise<void> {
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
async function humanMove(): Promise<void> {
  const before = plies();
  for (const piece of all('[data-cell][aria-label*="your piece"]')) {
    await click(piece);
    const target = all('[data-cell][aria-label*="target"]')[0];
    if (target) {
      await click(target);
      await until(() => plies() >= before + 2 && !q('.ml-status[data-state="thinking"]'), 'the engine answered');
      return;
    }
  }
  throw new Error('no own piece has a legal move');
}

interface Stores { strength: StrengthStore; adaptive: ReturnType<typeof browserAdaptiveStore>; games: ReturnType<typeof browserGameStore> }
const freshStores = (strength: StrengthStore = browserStrengthStore(() => null)): Stores => ({ strength, adaptive: browserAdaptiveStore(() => null), games: browserGameStore(() => null) });

/** The fake engine of the other tests, but every move it chooses carries this score (engine's point of view), so that an abandoned game can be adjudicated. */
function registerScoringEngine(score: number): void {
  registerEngine({
    id: 'cpp-wasm', labelKey: 'engine.cppWasm', runtime: 'wasm', language: 'C++', isAvailable: () => true,
    create: (context) => {
      const core = new FakeEngineCore(7);
      const inner = (core as unknown as { choose: (h: readonly number[], v: unknown) => object }).choose.bind(core);
      (core as unknown as { choose: unknown }).choose = (h: readonly number[], v: unknown) => ({ ...inner(h, v), score });
      return new WorkerEngine({ info: context.info, assets: { engine: [], manifest: '', tableGz: '' }, createWorker: () => new FakeWorker(core, { chooseDelayMs: 0 }) });
    },
  });
}

/**
 * Like `registerScoringEngine`, but every move it chooses is a race move (score 0: the race table decides) and the analysis that judges
 * such a game (GUIDE_NODES, no move list) answers only after `holdMs`, with the best score -250 for the person on move, so the engine is at
 * +250 and an abandoned game is judged as lost by the person (counting.ts, threshold 200). The other analyses (the skill tracker) answer at once.
 */
function registerRaceEngine(holdMs: number): void {
  registerEngine({
    id: 'cpp-wasm', labelKey: 'engine.cppWasm', runtime: 'wasm', language: 'C++', isAvailable: () => true,
    create: (context) => {
      const core = new FakeEngineCore(7);
      const raw = core as unknown as { choose: (h: readonly number[], v: unknown) => object; analyse: (...a: unknown[]) => unknown };
      const choose = raw.choose.bind(core);
      const analyse = raw.analyse.bind(core);
      raw.choose = (h: readonly number[], v: unknown) => ({ ...choose(h, v), score: 0, raceMove: true });
      raw.analyse = (h: unknown, moves: unknown, nodes: unknown, v: unknown) =>
        nodes === 4000 && moves === null ? { scores: [-300, -250], moves: [10, 11], position: -250, nodes: 1, ms: 1 } : analyse(h, moves, nodes, v);
      class SlowAnalysis extends FakeWorker {
        override postMessage(message: Parameters<FakeWorker['postMessage']>[0], transfer?: Transferable[]): void {
          if (message.type === 'analyse' && message.nodes === 4000 && message.moves === null) setTimeout(() => super.postMessage(message, transfer), holdMs);
          else super.postMessage(message, transfer);
        }
      }
      return new WorkerEngine({ info: context.info, assets: { engine: [], manifest: '', tableGz: '' }, createWorker: () => new SlowAnalysis(core, { chooseDelayMs: 0 }) });
    },
  });
}

async function mount(nav: FakeNavigation, stores: Stores, engineScore?: number, raceHoldMs?: number): Promise<void> {
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduced'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
  clearEngines();
  if (raceHoldMs !== undefined) registerRaceEngine(raceHoldMs);
  else if (engineScore === undefined) registerFakeEngine(0);
  else registerScoringEngine(engineScore);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<App manifestLoader={async () => manifest} navigation={nav} strengthStore={stores.strength} adaptiveStore={stores.adaptive} gameStore={stores.games} />);
  });
  await until(() => !q('.ml-loading') && (q('[data-choice="begin-yes"]') !== null || q('[data-choice]') !== null), 'the dialog');
}
async function startNew(): Promise<void> {
  await click(q('[data-choice="begin-yes"]')!);
  await until(() => all('[data-cell][aria-label*="your piece"]').length > 0, 'the game');
}

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('a fresh browser', () => {
  it('plays adaptive + considerate: the engine card says so and the address names the rung and the style', async () => {
    const nav = new FakeNavigation('');
    await mount(nav, freshStores());
    await startNew();
    expect(q('[data-engine-adaptive]')!.textContent).toBe('Adaptive (currently Beginner) · Considerate'); // rating of level 1 = the 1,000-node rung = position 0
    await humanMove();
    const link = parseHash(nav.hash);
    expect(link.kind).toBe('game');
    if (link.kind !== 'game') return;
    expect(link.link.level).toEqual({ rung: 'n1000' }); // the app's default game is 2p-adj-r5: no style tables there, the classic one serves
    expect(link.link.style).toBe('considerate');
    expect(nav.hash).toMatch(/&l=rn1000&y=c/);
  }, 30_000);

  it('the sheet opens on Adaptive + Considerate and the slider thumb is at the position of the rating', async () => {
    await mount(new FakeNavigation(''), freshStores());
    await startNew();
    await click(all('button').find((b) => b.textContent?.includes('Engine and strength'))!);
    expect(q('[data-strength-mode-option="adaptive"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q('[data-strength-style-option="considerate"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(Number(q<HTMLInputElement>('[data-strength-slider]')!.value)).toBeCloseTo(0, 6); // rating 604 = preset level 0
  }, 30_000);

  it('dragging the slider and pressing Apply saves manual, and the game goes on at that level', async () => {
    const strength = browserStrengthStore(() => null);
    const nav = new FakeNavigation('');
    await mount(nav, freshStores(strength));
    await startNew();
    await humanMove();
    await click(all('button').find((b) => b.textContent?.includes('Engine and strength'))!);
    const slider = q<HTMLInputElement>('[data-strength-slider]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '2');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(q('[data-strength-mode-option="manual"]')!.getAttribute('aria-pressed')).toBe('true');
    await click(q('.ml-sheet__actions .ml-btn--primary')!);
    await until(() => !q('[role="dialog"]'), 'the sheet closed');
    expect(strength.load()).toEqual({ mode: 'manual', style: 'considerate', guest: false });
    await until(() => (q('.ml-engine__level')?.textContent ?? '').includes('Standard'), 'level 3 on the card');
    expect(q('[data-engine-adaptive]')).toBeNull();
    expect(q('[data-engine-style]')!.textContent).toContain('Considerate'); // manual keeps the style; 20,000 nodes is the highest budget it plays with
  }, 30_000);
});

/** A game of the tiny generator, legal for the fake engine. */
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

describe('old links stay manual and classic', () => {
  it('a link with l=2 and no y plays level 3 with the plain engine; the address gains neither a rung nor a style', async () => {
    const link = formatGameFragment({ moves: legalGame(3), humanSide: 1, level: 2 });
    const nav = new FakeNavigation(link);
    await mount(nav, freshStores());
    await until(() => q('[data-choice="link-side-to-move"]') !== null, 'the link dialog');
    await click(q('[data-choice="link-side-to-move"]')!);
    await until(() => all('[data-cell][aria-label*="your piece"]').length > 0, 'the game');
    expect(q('[data-engine-adaptive]')).toBeNull();
    expect(q('.ml-engine__level')!.textContent).toContain('Standard');
    expect(q('[data-engine-style]')).toBeNull();
    expect(nav.hash).not.toMatch(/&l=r|&y=/);
    expect(nav.hash).toMatch(/&l=2/);
  }, 30_000);

  it('a link with a rung and a style plays that rung with that style, manual', async () => {
    const link = formatGameFragment({ moves: legalGame(3), humanSide: 1, level: { rung: 'n5000' }, style: 'considerate' });
    const nav = new FakeNavigation(link);
    await mount(nav, freshStores());
    await until(() => q('[data-choice="link-side-to-move"]') !== null, 'the link dialog');
    await click(q('[data-choice="link-side-to-move"]')!);
    await until(() => all('[data-cell][aria-label*="your piece"]').length > 0, 'the game');
    expect(q('[data-engine-adaptive]')).toBeNull(); // the link carries no adaptive flag
    expect(q('.ml-engine__level')!.textContent).toContain('Casual');
    expect(q('[data-engine-style]')!.textContent).toContain('Considerate');
    expect(nav.hash).toMatch(/&l=rn5000&y=c/);
  }, 30_000);
});

describe('settings of other tests', () => {
  it('memory store default is adaptive + considerate', () => {
    expect(memoryStrengthStore().load()).toEqual({ mode: 'adaptive', style: 'considerate', guest: false });
  });
});

describe('the result card', () => {
  it('says that a game loaded from a link did not count and why; a manual setting shows no such line', async () => {
    const moves = decodeMoves(TWO_PLAYER_WIN_MOVES);
    const link = formatGameFragment({ moves, humanSide: 1, level: 0 });
    await mount(new FakeNavigation(link), freshStores());
    await until(() => q('[data-choice="link-side-to-move"]') !== null || q('[data-choice="broken-new"]') !== null, 'the link dialog');
    await click((q('[data-choice="link-side-to-move"]') ?? q('[data-choice="link-other-side"]'))!);
    await until(() => q('.ml-result') !== null, 'the result card');
    const line = q('[data-result-strength="not-counted"]');
    expect(line!.textContent).toBe('This game did not count: it was loaded from a link.');
  }, 30_000);
});

// Requirement (D2): Back and Forward inside the running game are undo and redo: the game stays adaptive, nothing is abandoned, no record is
// written, and a shorter position is noted as an undo. Only an entry of ANOTHER game ends the running game (abandoned) and loads as a game of its own.
describe('Back and Forward through the entries of the running game', () => {
  const classicAdaptive = (): Stores => freshStores(memoryStrengthStore({ mode: 'adaptive', style: 'classic', guest: false }));
  const humanMoves = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await humanMove(); };

  it('at ply 30 or more Back is an undo: the game stays adaptive, no record is written, the undo is noted', async () => {
    const undo = vi.spyOn(StrengthManager.prototype, 'noteUndo');
    try {
      const stores = classicAdaptive();
      const nav = new FakeNavigation('');
      await mount(nav, stores, 300); // engine score +300 for the engine: an abandoned game would be adjudicated as a loss and recorded
      await startNew();
      await humanMoves(15);
      expect(plies()).toBeGreaterThanOrEqual(30);
      await act(async () => nav.back());
      await until(() => plies() < 30, 'Back loaded the shorter position');
      expect(undo).toHaveBeenCalledTimes(1);
      expect(stores.games.load()).toHaveLength(0);
      expect(q('[data-engine-adaptive]')).not.toBeNull(); // still planned adaptive, not 'loaded'
      await act(async () => nav.forward());
      await until(() => plies() >= 30, 'Forward loaded the longer position');
      expect(undo).toHaveBeenCalledTimes(1); // redo is no undo
      expect(stores.games.load()).toHaveLength(0);
      expect(q('[data-engine-adaptive]')).not.toBeNull();
    } finally {
      undo.mockRestore();
    }
  }, 120_000);

  it('an entry of another game (before "New game") ends the running game as abandoned at ply 30 or more and loads that entry as a game of its own', async () => {
    const stores = classicAdaptive();
    const nav = new FakeNavigation('');
    await mount(nav, stores, 300);
    await click(q('[data-choice="begin-no"]')!); // game A: the engine opens, the person plays the other side
    await until(() => plies() === 1 && all('[data-cell][aria-label*="your piece"]').length > 0, 'game A, engine opened');
    const entryOfA = nav.index;
    await click(all('button').find((b) => b.textContent?.includes('New game'))!);
    await until(() => q('[data-choice="begin-yes"]') !== null, 'the dialog');
    await startNew();
    await humanMoves(15); // game B: 30 plies or more
    expect(stores.games.load()).toHaveLength(0); // A was stopped before ply 30: nothing to record
    await act(async () => {
      const n = nav as unknown as { index: number; fire: () => void };
      n.index = entryOfA; // a jump over many entries, as the history menu of the browser does
      n.fire();
    });
    await until(() => plies() === 1, 'the entry of game A loaded');
    const records = stores.games.load();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ counted: true, score: 0, result: { kind: 'abandoned' }, flags: { adjudicated: true } });
    expect(q('[data-engine-adaptive]')).toBeNull(); // the loaded game plays manual
  }, 120_000);
});

// Gap G2: a new game, and the demo, wait (at most 1.5 s) for the analysis that judges the game that ran when that ended in the race; a second
// request to start during that wait is ignored, so that one click that arrives twice starts one game.
describe('a game that ended in the race, then a new game or the demo', () => {
  const classicAdaptive = (): Stores => freshStores(memoryStrengthStore({ mode: 'adaptive', style: 'classic', guest: false }));
  const play30 = async (): Promise<void> => { for (let i = 0; i < 15; i++) await humanMove(); };

  it('two quick starts from the dialog begin one game, and the game that ran is judged by the analysis (person lost: counted, score 0)', async () => {
    const begin = vi.spyOn(StrengthManager.prototype, 'begin');
    try {
      const stores = classicAdaptive();
      await mount(new FakeNavigation(''), stores, undefined, 300);
      await startNew();
      await play30();
      expect(plies()).toBeGreaterThanOrEqual(30);
      await click(all('button').find((b) => b.textContent?.includes('New game'))!);
      await until(() => q('[data-choice="begin-yes"]') !== null, 'the dialog');
      const before = begin.mock.calls.length;
      await act(async () => {
        const yes = q('[data-choice="begin-yes"]')!;
        yes.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        yes.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); // the second click arrives while the first one waits
      });
      await until(() => plies() < 30 && stores.games.load().length === 1, 'the new game started and the old one was recorded');
      await act(async () => { await new Promise((r) => setTimeout(r, 150)); }); // a second start, if there were one, has begun by now
      expect(begin.mock.calls.length - before).toBe(1);
      expect(stores.games.load()).toHaveLength(1);
      expect(stores.games.load()[0]).toMatchObject({ counted: true, score: 0, result: { kind: 'abandoned' }, flags: { adjudicated: true } });
    } finally {
      begin.mockRestore();
    }
  }, 120_000);

  it('the demo waits for the analysis: the game that ran is adjudicated by the stored score, not recorded as undecided', async () => {
    const stores = classicAdaptive();
    await mount(new FakeNavigation(''), stores, undefined, 300);
    await startNew();
    await play30();
    expect(plies()).toBeGreaterThanOrEqual(30);
    await click(all('button').find((b) => b.textContent?.includes('Engine demo'))!);
    await until(() => stores.games.load().length === 1, 'the game that ran was recorded');
    expect(stores.games.load()[0]).toMatchObject({ counted: true, score: 0, result: { kind: 'abandoned' }, flags: { adjudicated: true } });
  }, 120_000);

  // Requirement (the comment above): one click that arrives twice must start one demo, also while the demo start waits for the analysis.
  it('two quick clicks on the demo start one demo: the game that ran begins one new game and is recorded once', async () => {
    const begin = vi.spyOn(StrengthManager.prototype, 'begin');
    try {
      const stores = classicAdaptive();
      await mount(new FakeNavigation(''), stores, undefined, 300);
      await startNew();
      await play30();
      expect(plies()).toBeGreaterThanOrEqual(30);
      const before = begin.mock.calls.length;
      const demoButton = all('button').find((b) => b.textContent?.includes('Engine demo'))!;
      await act(async () => {
        demoButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        demoButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); // the second click arrives while the first one waits
      });
      await until(() => stores.games.load().length === 1, 'the game that ran was recorded');
      await act(async () => { await new Promise((r) => setTimeout(r, 150)); }); // a second start, if there were one, has begun by now
      expect(begin.mock.calls.length - before).toBe(1);
      expect(stores.games.load()).toHaveLength(1);
    } finally {
      begin.mockRestore();
    }
  }, 120_000);
});
