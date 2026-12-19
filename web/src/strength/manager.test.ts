// The strength manager with a fake game and a fake base engine. Expected values come from the rules (counting.ts table, the K
// schedule, the rung ratings of docs/elo.md), not from running the code: e.g. rating 604 after a first win is 604 + 160 * (1 - 0.5).
import { describe, expect, it, vi } from 'vitest';
import type { AnalysisResult } from '../engines/engine';
import { GameEngine } from '../app/game-engine';
import { browserAdaptiveStore, loadState, saveState, initialState } from '../adaptive/controller';
import { browserGameStore } from '../adaptive/record';
import { presetRatings } from '../adaptive/rungs';
import type { Engine } from '../engines/engine';
import type { HopGainSource } from '../concessions';
import type { GameState } from '../game/game';
import { humanVsEngine, hotSeatVsEngine, withAllEngines, withBoardRows } from '../game/setup';
import { DEFAULT_VARIANT } from '../game/variant';
import type { Variant } from '../game/variant';
import { ConcessionEngine } from '../concessions';
import { StrengthManager, noCountReason, needsWrapper, staircaseSpread } from './manager';
import type { PlannedGame, StrengthDeps } from './manager';
import { memoryStrengthStore, DEFAULT_STRENGTH } from './settings';

const TYPE = '2p-adj-r4';
const unsupported = Object.assign(new Error('no hop gains'), { code: 'unsupported' });

function fakeGame() {
  let state = { history: [] as number[], outcome: null, lastEngine: null, variant: DEFAULT_VARIANT, seats: ['engine', 'human'] } as unknown as GameState;
  const listeners = new Set<(s: GameState) => void>();
  return {
    get state() { return state; },
    subscribe(l: (s: GameState) => void) { listeners.add(l); return () => listeners.delete(l); },
    set(patch: Partial<GameState>) { state = { ...state, ...patch }; for (const l of listeners) l(state); },
    /** The controller replaces the history array on every move and on a reset. */
    play(n: number, extra: Partial<GameState> = {}) { this.set({ history: Array.from({ length: n }, (_, i) => i), outcome: null, ...extra }); },
  };
}

function setup(settings: Partial<typeof DEFAULT_STRENGTH> = {}, extra: Partial<StrengthDeps> = {}) {
  const game = fakeGame();
  const analyseNodes: number[] = [];
  const base = {
    info: { id: 'cpp-wasm', version: 'test', labelKey: 'engine.cppWasm', runtime: 'wasm', language: 'C++', binaryBytes: 0, binaryGzipBytes: 0 },
    analyse: vi.fn(async (_h: readonly number[], _m: unknown, nodes: number) => { analyseNodes.push(nodes); return { moves: [10, 11, 12], scores: [0, -5, -40], position: 0, nodes: 3 * nodes, ms: 1 }; }),
    hopGains: vi.fn(async () => { throw unsupported; }),
    choose: vi.fn(async () => ({ move: 10, score: 0, depth: 1, nodes: 1, ms: 1, raceMove: false, rows1Requests: 0 })),
    newGame: vi.fn(async () => undefined), legalMoves: vi.fn(async () => [10]), outcome: vi.fn(async () => ({ kind: 'ongoing' })),
    init: vi.fn(), dispose: vi.fn(),
  } as unknown as Engine & HopGainSource;
  const proxy = new GameEngine(base);
  const setNodes = vi.fn();
  const adaptive = browserAdaptiveStore(() => null);
  const games = browserGameStore(() => null);
  const settingsStore = memoryStrengthStore(settings);
  let id = 0;
  const m = new StrengthManager({
    game, base, proxy, setNodes, settings: settingsStore, adaptive, games, newId: () => `g${++id}`, newSeed: () => 1,
    now: () => new Date('2026-12-19T10:00:00Z'), ...extra,
  });
  m.attach();
  return { game, base, proxy, setNodes, adaptive, games, m, analyseNodes, settingsStore };
}

const humanSetup = humanVsEngine(1, 2); // the human plays seat 1
const newPlan = (m: StrengthManager, net = false): PlannedGame => m.planNewGame(humanSetup, { netEngine: net, fallbackLevel: 2 });
/** Starts a game as the app does: plan, begin, then the controller's first emit (a fresh history array). */
function startGame(t: ReturnType<typeof setup>, plan = newPlan(t.m)): PlannedGame {
  t.m.begin(plan);
  t.game.play(1);
  return plan;
}
const win = (seat: 0 | 1) => ({ outcome: { kind: 'win', winner: seat } }) as Partial<GameState>;
const rating = (t: ReturnType<typeof setup>): number => loadState(t.adaptive, 'device', TYPE).rating;

describe('plan of a new game', () => {
  it('a fresh store plans adaptive + considerate at level 1 (rating 604: the considerate table: nearest rung is n500, rated 590) with the full ladder bonus', () => {
    const t = setup();
    const p = newPlan(t.m);
    expect(t.m.settings).toEqual({ mode: 'adaptive', style: 'considerate', guest: false });
    expect(p.adaptive).toBe(true);
    expect(p.rung).toBe('n500');
    expect(p.profile).toEqual({ style: 'considerate', nodes: 500, errorBudget: 0, ladderBonus: 15 }); // README of adaptive/: MU_MAX = 15 at the weakest preset
    expect(p.ratingBefore).toBe(presetRatings(TYPE)[0]); // 604, docs/elo.md, section "2p-adj-r4: two players, 4 rows"
  });

  it('manual mode plays the level of the setup in the style chosen; classic style is the plain engine', () => {
    const t = setup({ mode: 'manual', style: 'classic' });
    const p = t.m.planNewGame(humanVsEngine(1, 3), { netEngine: false, fallbackLevel: 2 });
    expect(p.adaptive).toBe(false);
    expect(p.profile).toEqual({ style: 'classic', nodes: 100000, errorBudget: 0, ladderBonus: 0 });
    expect(needsWrapper(p.profile)).toBe(false);
    t.m.begin(p);
    expect(t.proxy.wrapped).toBe(false);
    expect(t.setNodes).toHaveBeenLastCalledWith(100000);
  });

  it('manual + considerate above 20,000 nodes plays classic (the chooser would take seconds)', () => {
    const t = setup({ mode: 'manual', style: 'considerate' });
    expect(t.m.planNewGame(humanVsEngine(1, 2), { netEngine: false, fallbackLevel: 2 }).profile.style).toBe('considerate'); // 20,000: not above
    expect(t.m.planNewGame(humanVsEngine(1, 3), { netEngine: false, fallbackLevel: 2 }).profile.style).toBe('classic'); // 100,000
  });

  it('a net engine, hot seat and a demo plan manual and classic', () => {
    const t = setup();
    const net = newPlan(t.m, true);
    expect(net.adaptive).toBe(false);
    expect(net.profile.style).toBe('classic');
    const hot = t.m.planNewGame(hotSeatVsEngine(2), { netEngine: false, fallbackLevel: 2 });
    expect(hot.adaptive).toBe(false);
    const demo = t.m.planNewGame(withAllEngines(humanSetup, 2), { netEngine: false, fallbackLevel: 2 });
    expect(demo.adaptive).toBe(false);
    expect(demo.profile.style).toBe('classic');
  });

  it('adaptive: the engine in front of the game is a concession engine for considerate, the plain one for a high rung', () => {
    const t = setup();
    t.adaptive.save({ ['device|' + TYPE]: { ...initialState(TYPE), rating: 1227 } }); // 100,000 nodes: classic
    const high = newPlan(t.m);
    expect(high.profile).toEqual({ style: 'classic', nodes: 100000, errorBudget: 0, ladderBonus: 0 });
    t.m.begin(high);
    expect(t.proxy.wrapped).toBe(false);
    t.adaptive.save({});
    t.m.begin(newPlan(t.m));
    expect(t.proxy.wrapped).toBe(true);
  });

  it('the address names the rung and the style that were played, nothing else', () => {
    const t = setup();
    t.m.begin(newPlan(t.m));
    expect(t.m.urlLevel(0)).toEqual({ rung: 'n500' });
    expect(t.m.urlStyle()).toBe('considerate');
    t.m.update({ mode: 'manual', style: 'classic' });
    t.m.begin(newPlan(t.m));
    expect(t.m.urlLevel(2)).toBe(2);
    expect(t.m.urlStyle()).toBeUndefined();
  });
});

describe('result hook', () => {
  it('a win moves the rating by K * (S - 0.5) with K = 160 and appends one record', () => {
    const t = setup();
    startGame(t);
    t.game.play(40, win(1));
    expect(rating(t)).toBe(604 + 160 * 0.5);
    const records = t.games.load();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ counted: true, score: 1, type: TYPE, result: { kind: 'win', winner: 1 } });
    expect(records[0]!.rating).toMatchObject({ before: 604, after: 684, k: 160 });
    const report = t.m.viewFor(DEFAULT_VARIANT).report;
    expect(report).toMatchObject({ counted: true, direction: 'stronger' });
  });

  it('a loss makes the engine weaker; a draw leaves the rating and says unchanged', () => {
    const t = setup();
    startGame(t);
    t.game.play(40, win(0));
    expect(rating(t)).toBe(604 - 80);
    expect(t.m.viewFor(DEFAULT_VARIANT).report?.direction).toBe('weaker');
    startGame(t);
    t.game.play(40, { outcome: { kind: 'draw' } });
    expect(rating(t)).toBe(604 - 80);
    expect(t.m.viewFor(DEFAULT_VARIANT).report?.direction).toBe('same');
  });

  it('counts a win once even after undo and a replayed win in the same game', () => {
    const t = setup();
    startGame(t);
    t.game.play(40, win(1));
    expect(rating(t)).toBe(684);
    t.m.noteUndo();
    t.game.play(38, { outcome: null }); // undo
    t.game.play(40, win(1)); // replayed, won again
    expect(rating(t)).toBe(684);
    expect(t.games.load()).toHaveLength(1);
    expect(t.games.load()[0]!.flags.undos).toBe(0); // the undo came after the result: the record is the result as it stood
  });

  it('an undo before the end is flagged and still counts', () => {
    const t = setup();
    startGame(t);
    t.game.play(10);
    t.m.noteUndo();
    t.game.play(8);
    t.game.play(40, win(1));
    expect(t.games.load()[0]).toMatchObject({ counted: true, flags: { undos: 1 } });
  });

  it('a game loaded from a link with moves never rates', () => {
    const t = setup();
    const p = t.m.planLoad(humanSetup, { rungId: 'n1000', style: 'considerate', level: 0 }, { netEngine: false });
    t.m.begin(p, 6);
    t.game.play(10);
    t.game.play(40, win(1));
    expect(rating(t)).toBe(604); // the stored state is the fresh one
    expect(loadState(t.adaptive, 'device', TYPE).games).toBe(0);
    expect(t.games.load()[0]).toMatchObject({ counted: false, flags: { loaded: true } });
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toMatchObject({ counted: false, reason: 'loaded' });
  });

  it('a link game plays manual: the rung of the link sets the budget, no style means classic', () => {
    const t = setup();
    const withRung = t.m.planLoad(humanSetup, { rungId: 'e55', style: 'considerate', level: 0 }, { netEngine: false });
    expect(withRung.profile).toEqual({ style: 'considerate', nodes: 50, errorBudget: 55, ladderBonus: 0 });
    const old = t.m.planLoad(humanSetup, { rungId: null, style: undefined, level: 2 }, { netEngine: false });
    expect(old.profile).toEqual({ style: 'classic', nodes: 20000, errorBudget: 0, ladderBonus: 0 });
    expect(old.adaptive).toBe(false);
  });

  it('guest mode freezes the rating', () => {
    const t = setup({ guest: true });
    startGame(t);
    t.game.play(40, win(1));
    expect(rating(t)).toBe(604);
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toMatchObject({ counted: false, reason: 'guest' });
  });

  it('a manual game and a net-engine game are recorded but do not rate, with their own reason', () => {
    const t = setup({ mode: 'manual', style: 'classic' });
    startGame(t);
    t.game.play(40, win(1));
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toMatchObject({ counted: false, reason: 'manual' });
    t.m.update({ mode: 'adaptive' });
    startGame(t, newPlan(t.m, true));
    t.game.play(40, win(1));
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toMatchObject({ counted: false, reason: 'net' });
    expect(loadState(t.adaptive, 'device', TYPE).games).toBe(0);
    expect(t.games.load()).toHaveLength(2);
  });

  it('a strength change in the middle of the game, and a swap after move 1, make the game uncounted; a swap at move 1 does not', () => {
    const t = setup();
    startGame(t);
    t.game.play(10);
    t.m.noteChange();
    t.game.play(40, win(1));
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toMatchObject({ counted: false, reason: 'changed' });
    startGame(t); // history length 1
    t.m.noteSwap();
    t.game.play(40, win(1));
    expect(t.m.viewFor(DEFAULT_VARIANT).report?.counted).toBe(true);
    startGame(t);
    t.game.play(5);
    t.m.noteSwap();
    t.game.play(40, win(1));
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toMatchObject({ counted: false, reason: 'swapped' });
  });

  it('a manual switch in the middle of an adaptive game ends its rating; the game then plays the manual strength', () => {
    const t = setup();
    startGame(t);
    t.game.play(10);
    t.m.update({ mode: 'manual', style: 'classic' });
    t.m.switchManual(t.m.planNewGame(humanVsEngine(1, 3), { netEngine: false, fallbackLevel: 3 }));
    expect(t.proxy.wrapped).toBe(false);
    expect(t.setNodes).toHaveBeenLastCalledWith(100000);
    t.game.play(40, win(1));
    expect(rating(t)).toBe(604);
    expect(t.games.load()[0]!.flags.changedMidGame).toBe(true);
  });

  it('an emit of the game that was on before the new one began is not taken for the new game', () => {
    const t = setup();
    startGame(t);
    t.game.play(40, win(1)); // game 1 over, outcome stays in the state
    const before = rating(t);
    t.m.begin(newPlan(t.m));
    t.game.set({ thinking: true } as Partial<GameState>); // patch of the old game (same history array)
    expect(t.games.load()).toHaveLength(1);
    expect(rating(t)).toBe(before);
  });

  it('a demo is not recorded', () => {
    const t = setup();
    t.m.begin(t.m.planNewGame(withAllEngines(humanSetup, 2), { netEngine: false, fallbackLevel: 2 }));
    t.game.play(1);
    t.game.play(40, win(0));
    expect(t.games.load()).toHaveLength(0);
    // no report either: the result card has no reason for "only engines played" (there is no such reason code)
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toBeNull();
    t.m.begin(t.m.planNewGame(withAllEngines(humanSetup, 2), { netEngine: false, fallbackLevel: 2 }));
    t.game.play(40); // an abandoned demo
    t.m.abandonCurrent();
    expect(t.games.load()).toHaveLength(0);
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toBeNull();
  });

  it('the guide level of the game is the highest that was on', () => {
    let level = 0;
    const game = fakeGame();
    const base = { info: {}, analyse: vi.fn(), choose: vi.fn(), newGame: vi.fn() } as unknown as Engine & HopGainSource;
    const games = browserGameStore(() => null);
    const m = new StrengthManager({
      game, base, proxy: new GameEngine(base), setNodes: () => undefined, settings: memoryStrengthStore(), adaptive: browserAdaptiveStore(() => null), games,
      guideLevel: () => level, newId: () => 'x',
    });
    m.attach();
    m.begin(m.planNewGame(humanSetup, { netEngine: false, fallbackLevel: 2 }));
    game.play(1);
    level = 2;
    game.play(2);
    level = 0;
    game.play(40, win(1));
    expect(games.load()[0]!.flags.guideLevel).toBe(2);
  });
});

// Requirement (D1, counting.ts table: "sides swapped after move 1" does not count; a swap at ply 0 or 1 counts): the result is judged
// for the seat the person plays AFTER the swap, and the concession engine is kind to that seat.
// Merge of the online mode (outcome kinds `resigned` and `stopped`, seat `remote`) with the adaptive mode. Requirement: the rating and the
// game records are about the person against the engine (counting.ts: "hot seat: two humans share the device"); a game with a person at a
// remote seat is no engine game, so it never rates and writes no record. Oracle: counting.ts header, rows of the table.
// Contribution: pins the branch of `onState` that ignores a game with a remote seat; no coverage gap (regression of the merge).
describe('an online game on the controller', () => {
  it.each([
    ['resigned', { kind: 'resigned', side: 0 }],
    ['stopped', { kind: 'stopped' }],
    ['a win', { kind: 'win', winner: 1 }],
  ])('%s is not rated and writes no record, although an engine game was begun before', (_name, outcome) => {
    const t = setup();
    startGame(t);
    t.game.play(40, { seats: ['remote', 'human'], outcome } as unknown as Partial<GameState>);
    expect(t.games.load()).toHaveLength(0);
    expect(rating(t)).toBe(604);
  });
});

describe('side swap at ply 0 or 1', () => {
  it.each([0, 1])('swap at ply %i: the win of the NEW seat 0 counts as a win (684 = 604 + 160 * 0.5), not as a loss (524)', (ply) => {
    const t = setup();
    t.m.begin(newPlan(t.m)); // the person plays seat 1
    if (ply === 1) t.game.play(1);
    t.m.noteSwap(0); // the person now plays seat 0
    t.game.play(40, win(0));
    expect(rating(t)).toBe(604 + 160 * 0.5);
    expect(t.games.load()[0]).toMatchObject({ counted: true, score: 1, flags: { swapped: false } });
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toMatchObject({ counted: true, direction: 'stronger' });
  });

  it('the loss of the new seat is a loss: the seat the person left winning does not help', () => {
    const t = setup();
    startGame(t);
    t.m.noteSwap(0);
    t.game.play(40, win(1)); // seat 1 is the engine now
    expect(rating(t)).toBe(604 - 80);
  });

  it('the concession engine is retargeted to the new seat; after move 1 it is not (the game is not counted anyway)', () => {
    const spy = vi.spyOn(ConcessionEngine.prototype, 'setHumanSeats');
    try {
      const t = setup();
      startGame(t);
      expect(t.proxy.wrapped).toBe(true);
      t.m.noteSwap(0);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenLastCalledWith([0]);
      t.game.play(5);
      t.m.noteSwap(1);
      expect(spy).toHaveBeenCalledTimes(1);
      t.game.play(40, win(1));
      expect(t.m.viewFor(DEFAULT_VARIANT).report).toMatchObject({ counted: false, reason: 'swapped' });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('abandoned games (counting.ts: from ply 30, by the last engine score)', () => {
  const engineScore = (score: number): Partial<GameState> => ({ lastEngine: { move: 1, score, depth: 1, nodes: 1, ms: 1, raceMove: false, rows1Requests: 0, side: 0 } });

  it.each([
    [230, 'loss', 604 - 80],
    [200, 'loss', 604 - 80],
    [-200, 'win', 604 + 80],
    [-230, 'win', 604 + 80],
  ])('ply 40, engine score %i is adjudicated as a %s for the person', (score, _what, expected) => {
    const t = setup();
    startGame(t);
    t.game.play(40, engineScore(score));
    t.m.begin(newPlan(t.m)); // a new game starts: the old one is abandoned
    expect(rating(t)).toBe(expected);
    expect(t.games.load()[0]).toMatchObject({ counted: true, result: { kind: 'abandoned', plies: 40 }, flags: { adjudicated: true } });
  });

  it.each([
    ['score +199', 40, 199],
    ['score -199', 40, -199],
    ['ply 29', 29, 500],
  ])('%s: not counted', (_what, plies, score) => {
    const t = setup();
    startGame(t);
    t.game.play(plies, engineScore(score));
    t.m.abandonCurrent();
    expect(rating(t)).toBe(604);
    expect(loadState(t.adaptive, 'device', TYPE).games).toBe(0);
  });

  it('is judged once: a second abandon does nothing', () => {
    const t = setup();
    startGame(t);
    t.game.play(40, engineScore(300));
    t.m.abandonCurrent();
    t.m.abandonCurrent();
    t.m.begin(newPlan(t.m));
    expect(t.games.load()).toHaveLength(1);
  });

  it('a score left over from the game before is not used', () => {
    const t = setup();
    startGame(t);
    t.game.play(40, engineScore(300));
    t.game.play(40, win(1)); // game 1 over, lastEngine stays in the state
    t.m.begin(newPlan(t.m));
    t.game.play(35); // the engine made no move in the new game
    t.m.abandonCurrent();
    expect(loadState(t.adaptive, 'device', TYPE).games).toBe(1); // only game 1
  });

  it('a game that has not started (begin without a first emit) leaves no record', () => {
    const t = setup();
    t.m.begin(newPlan(t.m));
    t.m.abandonCurrent();
    expect(t.games.load()).toHaveLength(0);
  });
});

// Requirement (D4): counting.ts says that the caller passes an adjudication score for a race move (the engine's own score of a race move is 0:
// no information). The manager asks the analysis of the position after the engine's race move, in the background, from the engine's point of
// view: the mover of that position is the person, so the engine's score is minus the best score of the analysis. >= +200 for the engine is a loss
// of the person (counting.ts: ply >= 30, threshold 200): rating 604 - 160 * 0.5 = 524. A new game waits for it at most 1.5 s; pagehide uses what is stored.
describe('abandoned game that ended in the race (adjudication by analysis)', () => {
  const raceMove = { lastEngine: { move: 1, score: 0, depth: 1, nodes: 1, ms: 1, raceMove: true, rows1Requests: 0, side: 0 } } as Partial<GameState>;
  const quietMove = { lastEngine: { move: 1, score: 0, depth: 1, nodes: 1, ms: 1, raceMove: false, rows1Requests: 0, side: 0 } } as Partial<GameState>;
  const result = (...scores: number[]): AnalysisResult => ({ moves: scores.map((_, i) => 10 + i), scores, position: Math.max(...scores), nodes: 1, ms: 1 });
  const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  type AnalyseFn = NonNullable<StrengthDeps['analyse']>;

  it('a new game waits for the analysis: the person to move has best -250, so the engine is +250 and the person lost', async () => {
    const analyse = vi.fn<AnalyseFn>(async () => result(-300, -250));
    const t = setup({}, { analyse });
    startGame(t);
    t.game.play(40, raceMove);
    expect(analyse).toHaveBeenCalledTimes(1);
    expect(analyse.mock.calls[0]![2]).toBe(4000); // GUIDE_NODES
    expect(analyse.mock.calls[0]![0]).toEqual(t.game.state.history); // the position after the engine's move
    await t.m.whenAdjudicated(1500);
    t.m.begin(newPlan(t.m));
    expect(rating(t)).toBe(604 - 80);
    expect(t.games.load()[0]).toMatchObject({ counted: true, score: 0, result: { kind: 'abandoned', plies: 40 }, flags: { adjudicated: true } });
  });

  it('a better score for the person (-250 for the engine) is a win for the person', async () => {
    const t = setup({}, { analyse: async () => result(250, 100) });
    startGame(t);
    t.game.play(40, raceMove);
    await t.m.whenAdjudicated(1500);
    t.m.begin(newPlan(t.m));
    expect(rating(t)).toBe(604 + 80);
  });

  it('pagehide cannot wait: it uses the stored score once the analysis has finished', async () => {
    const t = setup({}, { analyse: async () => result(-300, -250) });
    startGame(t);
    t.game.play(40, raceMove);
    await flush();
    expect(t.m.adjudicationPending()).toBe(false);
    t.m.abandonCurrent();
    expect(rating(t)).toBe(604 - 80);
  });

  it('pagehide before the analysis has answered: no score, not counted (as before)', () => {
    const t = setup({}, { analyse: () => new Promise<AnalysisResult>(() => undefined) });
    startGame(t);
    t.game.play(40, raceMove);
    expect(t.m.adjudicationPending()).toBe(true);
    t.m.abandonCurrent();
    expect(rating(t)).toBe(604);
    expect(t.games.load()[0]).toMatchObject({ counted: false });
  });

  it('an analysis that fails: not counted, and the game is recorded as not counted', async () => {
    const t = setup({}, { analyse: async () => { throw new Error('engine gone'); } });
    startGame(t);
    t.game.play(40, raceMove);
    await t.m.whenAdjudicated(1500);
    t.m.begin(newPlan(t.m));
    expect(rating(t)).toBe(604);
    expect(t.games.load()[0]).toMatchObject({ counted: false, result: { kind: 'abandoned' } });
  });

  it('waits at most the given time for a slow analysis, then aborts it', async () => {
    let signal: AbortSignal | undefined;
    const t = setup({}, { analyse: (_h, _m, _n, s) => { signal = s; return new Promise<AnalysisResult>(() => undefined); } });
    startGame(t);
    t.game.play(40, raceMove);
    const started = Date.now();
    await t.m.whenAdjudicated(30);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(signal?.aborted).toBe(true);
    expect(t.m.adjudicationPending()).toBe(false);
  });

  it('a new game aborts a running analysis and a late answer is not used for the next game', async () => {
    let signal: AbortSignal | undefined;
    let answer: (r: AnalysisResult) => void = () => undefined;
    const t = setup({}, { analyse: (_h, _m, _n, s) => { signal = s; return new Promise<AnalysisResult>((res) => { answer = res; }); } });
    startGame(t);
    t.game.play(40, raceMove);
    t.m.begin(newPlan(t.m));
    expect(signal?.aborted).toBe(true);
    startGame(t);
    t.game.play(40, quietMove);
    answer(result(-300, -250)); // the answer for game 1 arrives late
    await flush();
    t.m.abandonCurrent();
    expect(rating(t)).toBe(604); // game 2 is undecided: its own engine score is 0, not the stale +250
  });

  it('below ply 30 nothing is waited for: an abandoned game is not judged there', () => {
    const t = setup({}, { analyse: () => new Promise<AnalysisResult>(() => undefined) });
    startGame(t);
    t.game.play(29, raceMove);
    expect(t.m.adjudicationPending()).toBe(false);
  });

  it('an engine move that is no race move starts no analysis and counts by its own score', () => {
    const analyse = vi.fn<AnalyseFn>(async () => result(0));
    const t = setup({}, { analyse });
    startGame(t);
    t.game.play(40, { lastEngine: { ...quietMove.lastEngine!, score: 230 } });
    expect(analyse).not.toHaveBeenCalled();
    t.m.abandonCurrent();
    expect(rating(t)).toBe(604 - 80);
  });

  it('a game that ends by its outcome stops the analysis and records the result once', async () => {
    let signal: AbortSignal | undefined;
    const t = setup({}, { analyse: (_h, _m, _n, s) => { signal = s; return new Promise<AnalysisResult>(() => undefined); } });
    startGame(t);
    t.game.play(40, raceMove);
    t.game.play(41, win(1));
    expect(signal?.aborted).toBe(true);
    expect(rating(t)).toBe(604 + 80);
  });
});

// Requirement (N4): an engine that cannot score moves (a server engine: analyse rejects with `unsupported`) gets no style and no adaptive
// strength, because the concession engine needs analyse. This is a capability (`canAnalyse`), not a list of engine names.
describe('an engine that cannot analyse', () => {
  it('plans a new game manual and classic even when the settings say adaptive + considerate; no wrapper stands in front of it', () => {
    const t = setup({}, { canAnalyse: () => false });
    const p = newPlan(t.m);
    expect(t.m.settings).toMatchObject({ mode: 'adaptive', style: 'considerate' });
    expect(p.adaptive).toBe(false);
    expect(p.profile).toEqual({ style: 'classic', nodes: 20000, errorBudget: 0, ladderBonus: 0 }); // level 2 = 20,000 nodes
    t.m.begin(p);
    expect(t.proxy.wrapped).toBe(false);
  });

  it('a link with a style and a rung with an error budget also plays classic without budget', () => {
    const t = setup({}, { canAnalyse: () => false });
    const p = t.m.planLoad(humanSetup, { rungId: 'n5000', style: 'considerate', level: 2 }, { netEngine: false });
    expect(p.profile).toMatchObject({ style: 'classic', errorBudget: 0, ladderBonus: 0 });
    expect(needsWrapper(p.profile)).toBe(false);
  });

  it('the same settings plan adaptive again once the engine can analyse', () => {
    let can = false;
    const t = setup({}, { canAnalyse: () => can });
    expect(newPlan(t.m).adaptive).toBe(false);
    can = true;
    expect(newPlan(t.m).adaptive).toBe(true);
  });

  // Requirement: a game on such an engine in adaptive mode says "the engine cannot adapt" (reason 'server'), not "you set the strength by hand".
  it("the result of a game on it in adaptive mode has the reason 'server'; in Manual mode it stays 'manual'", () => {
    const t = setup({}, { canAnalyse: () => false });
    startGame(t);
    t.game.play(40, win(1));
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toMatchObject({ counted: false, reason: 'server' });
    expect(loadState(t.adaptive, 'device', TYPE).games).toBe(0);
    t.m.update({ mode: 'manual' }); // the person chose the strength by hand: that is the reason, whatever the engine
    startGame(t);
    t.game.play(40, win(1));
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toMatchObject({ counted: false, reason: 'manual' });
  });

  it('an engine that takes over in the middle of an adaptive game ends the concession engine and the rating of that game', () => {
    const t = setup();
    startGame(t);
    t.game.play(10);
    expect(t.proxy.wrapped).toBe(true);
    t.m.netEngineIn(); // what the app calls for a net engine and for an engine that cannot analyse
    expect(t.proxy.wrapped).toBe(false);
    t.game.play(40, win(1));
    expect(rating(t)).toBe(604);
    expect(t.m.viewFor(DEFAULT_VARIANT).report).toMatchObject({ counted: false, reason: 'changed' });
  });
});

describe('view', () => {
  it('"last 20: n won" and the spread appear from 10 counted games only', () => {
    const t = setup();
    for (let i = 0; i < 9; i++) {
      startGame(t);
      t.game.play(40, win(i % 2 === 0 ? 1 : 0)); // 5 wins, 4 losses
    }
    let v = t.m.viewFor(DEFAULT_VARIANT);
    expect(v.games).toBe(9);
    expect(v.recent).toBeNull();
    expect(v.spread).toBeNull();
    startGame(t);
    t.game.play(40, win(1)); // 6 wins in 10
    v = t.m.viewFor(DEFAULT_VARIANT);
    expect(v.games).toBe(10);
    expect(v.recent).toEqual({ n: 10, won: 6 });
    expect(v.spread).toBe(60); // sqrt(48 * 0.25 / (2 * ln10 / 1600)) = 64.6, shown rounded to 10
  });

  it('the slider position follows the rating: 0 at 604, 1 at 838, 2 at 1000, 3 at 1227 (docs/elo.md), fractional between, negative below the 50-node rung', () => {
    const t = setup();
    const at = (r: number): number => {
      saveState(t.adaptive, 'device', TYPE, { ...initialState(TYPE), rating: r });
      t.m.update({}); // a new version of the view
      return t.m.viewFor(DEFAULT_VARIANT).next.levelPosition;
    };
    expect(at(604)).toBeCloseTo(0, 6);
    expect(at(838)).toBeCloseTo(1, 6);
    expect(at(1000)).toBeCloseTo(2, 6);
    expect(at(1227)).toBeCloseTo(3, 6);
    const mid = at(919);
    expect(mid).toBeGreaterThan(1);
    expect(mid).toBeLessThan(2);
    expect(at(300)).toBeLessThan(0);
  });

  it('an uncalibrated variant says so; the standard game is calibrated', () => {
    const t = setup();
    expect(t.m.viewFor(DEFAULT_VARIANT).calibrated).toBe(true);
    expect(t.m.viewFor({ jump: 'long', players: 2 }).calibrated).toBe(false);
    // 2026-12-19: the 5-row standard game is calibrated too; long hop, open or pass-through corners and three players are not
    expect(t.m.viewFor({ jump: 'adjacent', players: 2, rows: 5 }).calibrated).toBe(true);
    expect(t.m.viewFor({ jump: 'long', players: 2, rows: 5 }).calibrated).toBe(false);
    expect(t.m.viewFor({ jump: 'adjacent', players: 2, rows: 5, camps: 'open' }).calibrated).toBe(false);
    expect(t.m.viewFor({ jump: 'adjacent', players: 3, rows: 5 }).calibrated).toBe(false);
  });

  it('a fresh profile on a 5-row game plans from the r5 table: level 1 is 1,000 nodes = 635 (docs/elo.md, Extension 2026-12-19), not the 604 of 4 rows', () => {
    const t = setup();
    const five = withBoardRows(humanSetup, 5);
    const p = t.m.planNewGame(five, { netEngine: false, fallbackLevel: 2 });
    expect(p.type).toBe('2p-adj-r5');
    expect(p.adaptive).toBe(true);
    expect(p.ratingBefore).toBe(635);
    expect(p.rung).toBe('n1000'); // r5 has no style tables: considerate plays the classic table, nearest rung to 635 is 1,000 nodes
    expect(p.profile).toEqual({ style: 'considerate', nodes: 1000, errorBudget: 0, ladderBonus: 15 });
    // the same fresh profile on 4 rows starts at 604 and, in the considerate table, at the 500-node rung (test above)
    expect(newPlan(t.m).ratingBefore).toBe(604);
  });

  it('"rough" is on for a calibrated type exactly while the next rung is assumed or derived; never on an uncalibrated type', () => {
    // a fresh manager per call: the view is cached per game type
    const at = (type: string, rating: number, variant: Variant) => {
      const t = setup({ style: 'classic' });
      saveState(t.adaptive, 'device', type, { ...initialState(type), rating });
      return t.m.viewFor(variant).rough;
    };
    const R5: Variant = { jump: 'adjacent', players: 2, rows: 5 };
    expect(at('2p-adj-r5', 635, R5)).toBe(false); // n1000: measured
    expect(at('2p-adj-r5', 475, R5)).toBe(true); // n707: derived by interpolation
    expect(at('2p-adj-r5', 320, R5)).toBe(false); // n500: measured
    expect(at('2p-adj-r5', 311, R5)).toBe(true); // e3 (280 + 31 moved from r4) is exactly 311: provisional
    expect(at('2p-adj-r5', -90, R5)).toBe(true); // e20 moved over from r4: provisional
    expect(at(TYPE, 604, DEFAULT_VARIANT)).toBe(false);
    expect(at(TYPE, 1500, DEFAULT_VARIANT)).toBe(true); // 500,000 nodes on r4 is rated by an assumed gap
    // uncalibrated: the "uncalibrated" notice covers it, "rough" stays off even though the rung is provisional
    expect(at('2p-long-r4', 1500, { jump: 'long', players: 2 })).toBe(false);
  });

  it('staircaseSpread is the stationary spread of the update rule: 65 Elo at K = 48', () => {
    expect(staircaseSpread(48)).toBeCloseTo(64.6, 0);
  });
});

// Gap G3: the app asks whether the game that runs is over, to decide that a position of it that is loaded again is a new game.
describe('gameFinished', () => {
  it('is true before any game, false while one runs, true once its result is recorded', () => {
    const t = setup();
    expect(t.m.gameFinished()).toBe(true);
    startGame(t);
    expect(t.m.gameFinished()).toBe(false);
    t.game.play(40, win(1));
    expect(t.games.load()).toHaveLength(1);
    expect(t.m.gameFinished()).toBe(true);
  });
  it('is true after a game that was dropped', () => {
    const t = setup();
    startGame(t);
    t.m.abandonCurrent(); // ply 1: below ply 30, nothing recorded, the game is over
    expect(t.m.gameFinished()).toBe(true);
  });
});

describe('no-count reason codes', () => {
  it.each([
    ['hot seat: two humans share the device', 'hotseat'], ['guest mode: the rating is frozen', 'guest'],
    ['game loaded from a link with moves', 'loaded'], ['sides swapped after move 1', 'swapped'], ['strength or engine changed during the game', 'changed'],
    // the manager never judges a game below ply 30 (abandonCurrent), so that text has no reason code of its own
    ['abandoned before ply 30', 'other'],
    ['abandoned without an engine score', 'undecided'], ['abandoned, score within +-200: undecided', 'undecided'],
    ['abandoned three-player game: an engine score does not say who wins', 'three'], ['something else', 'other'],
  ])('%s -> %s', (text, code) => {
    expect(noCountReason(text)).toBe(code);
  });
});

describe('simulation: 30 games against a person who wins with a fixed probability', () => {
  /** Seeded generator for the person's results (mulberry32). */
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };

  it('a person who wins 80 % pushes the rating up; the engine setting changes between games and never within one', async () => {
    const t = setup();
    const random = rng(7);
    const nodesPerGame: number[][] = [];
    const ratings: number[] = [];
    let wins = 0;
    for (let g = 0; g < 30; g++) {
      const plan = newPlan(t.m);
      t.m.begin(plan);
      t.game.play(1);
      const seen: number[] = [];
      for (let move = 0; move < 5; move++) {
        t.analyseNodes.length = 0;
        await t.proxy.choose([], undefined, DEFAULT_VARIANT);
        seen.push(...t.analyseNodes);
        t.game.play(2 + move); // moves are played; the rating must not be read for the engine again
        expect(rating(t)).toBe(ratings[g - 1] ?? 604); // unchanged during the game
      }
      nodesPerGame.push(seen);
      const human = random() < 0.8;
      if (human) wins++;
      t.game.play(40, win(human ? 1 : 0));
      ratings.push(rating(t));
    }
    expect(wins).toBeGreaterThan(18); // the seeded run is a real 80 % person, not a fluke
    expect(ratings[29]!).toBeGreaterThan(604); // the engine got stronger
    expect(ratings[29]!).toBeGreaterThan(ratings[4]!); // and kept going
    expect(loadState(t.adaptive, 'device', TYPE).games).toBe(30);
    // within a game one node budget only (the plan's); across the games more than one
    for (const seen of nodesPerGame) expect(new Set(seen).size).toBeLessThanOrEqual(1);
    const budgets = new Set(nodesPerGame.flat());
    expect(budgets.size).toBeGreaterThan(1);
    // the node budget of the engine was set once per game, at its start
    expect(t.setNodes).toHaveBeenCalledTimes(30);
  });

  it('a person who wins 20 % pulls the rating down to the weakest rung and the clamp is reported', () => {
    const t = setup();
    const random = rng(11);
    for (let g = 0; g < 30; g++) {
      startGame(t);
      t.game.play(40, win(random() < 0.2 ? 1 : 0));
    }
    const v = t.m.viewFor(DEFAULT_VARIANT);
    expect(v.rating).toBeLessThan(604);
    expect(v.clamped === 'weakest' || v.rating < 560).toBe(true);
  });
});
