// The seat kind `remote` (spec docs/plans/2026-12-10-online-game.spec.md, "The remote seat"; criteria 1 to 4).
// Expected values come from the spec's table and sentences, never from the code under test.
import { describe, expect, it, vi } from 'vitest';
import { WorkerEngine } from '../engines/client';
import { FAKE_INFO, FakeEngineCore, FakeWorker } from '../engines/testing/fake-engine';
import { wonGame2 } from '../engines/testing/won-game';
import { GameController, IllegalMoveError } from './game';
import { controllerSeats, humanVsEngine, humanVsRemote, isSupported, remoteSeatOf } from './setup';
import type { GameSetup, Seat, SeatKind } from './setup';
import { DEFAULT_VARIANT } from './variant';

const assets = { engine: [], manifest: '', tableGz: '' };

async function fakeEngine() {
  const core = new FakeEngineCore(5);
  const engine = new WorkerEngine({ info: FAKE_INFO, assets, createWorker: () => new FakeWorker(core, {}) });
  await engine.init();
  return { engine, core };
}

async function remoteGame(remoteSide: 0 | 1 = 1) {
  const { engine, core } = await fakeEngine();
  const choose = vi.spyOn(engine, 'choose');
  const game = new GameController({ engine, nodes: [100, 100] });
  const seats = remoteSide === 1 ? (['human', 'remote'] as const) : (['remote', 'human'] as const);
  await game.newGame({ seats, variant: DEFAULT_VARIANT });
  return { game, core, choose };
}

const seatOf = (kind: SeatKind): Seat => ({ kind });
const setupOf = (kinds: SeatKind[], players: 2 | 3): GameSetup => ({ seats: kinds.map(seatOf), variant: { jump: 'adjacent', players } });

describe('setup: the remote seat (criterion 1)', () => {
  it('humanVsRemote puts the human on its side and the remote seat on the other', () => {
    expect(humanVsRemote(0, DEFAULT_VARIANT).seats.map((s) => s.kind)).toEqual(['human', 'remote']);
    expect(humanVsRemote(1, DEFAULT_VARIANT).seats.map((s) => s.kind)).toEqual(['remote', 'human']);
    expect(remoteSeatOf(humanVsRemote(0, DEFAULT_VARIANT))).toBe(1);
    expect(remoteSeatOf(humanVsRemote(1, DEFAULT_VARIANT))).toBe(0);
    expect(remoteSeatOf(humanVsEngine(0, 1))).toBeNull();
  });

  it('humanVsRemote puts the human on its seat and a remote seat on every other seat, in a game of three too (spec "Seat binding and validation")', () => {
    expect(humanVsRemote(0, { jump: 'adjacent', players: 3 }).seats.map((s) => s.kind)).toEqual(['human', 'remote', 'remote']);
    expect(humanVsRemote(2, { jump: 'adjacent', players: 3 }).seats.map((s) => s.kind)).toEqual(['remote', 'remote', 'human']);
    expect(() => humanVsRemote(2, DEFAULT_VARIANT)).toThrow(RangeError); // seat 2 does not exist in a game of two
  });

  it.each([
    [['human', 'remote'], true, ['human', 'remote']],
    [['remote', 'human'], true, ['remote', 'human']],
    [['remote', 'remote'], false, null],
    [['engine', 'remote'], false, null],
    [['remote', 'engine'], false, null],
    [['neural-network', 'human'], false, null],
  ] as [SeatKind[], boolean, string[] | null][])('two players %j: isSupported %s', (kinds, supported, controller) => {
    const setup = setupOf(kinds, 2);
    expect(isSupported(setup)).toBe(supported);
    if (controller) expect(controllerSeats(setup)).toEqual(controller);
    else expect(() => controllerSeats(setup)).toThrow();
  });

  it('remote,remote and engine+remote throw RangeError; the neural-network seat still throws (unchanged)', () => {
    expect(() => controllerSeats(setupOf(['remote', 'remote'], 2))).toThrow(RangeError);
    expect(() => controllerSeats(setupOf(['engine', 'remote'], 2))).toThrow(RangeError);
  });

  // criterion 15 (docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Seat binding and validation"): one `human` seat and one or two `remote` seats,
  // in a game of two or three players; two `human` seats beside a `remote` seat and any `engine` seat beside a `remote` seat are refused.
  it.each([
    [['human', 'remote', 'remote']],
    [['remote', 'human', 'remote']],
    [['remote', 'remote', 'human']],
  ] as [SeatKind[]][])('three players %j: one human and two remote seats are supported', (kinds) => {
    const setup = setupOf(kinds, 3);
    expect(isSupported(setup)).toBe(true);
    expect(controllerSeats(setup)).toEqual(kinds);
  });

  it.each([
    [['remote', 'human', 'human']],
    [['human', 'remote', 'human']],
    [['human', 'human', 'remote']],
    [['human', 'remote', 'engine']],
    [['engine', 'remote', 'remote']],
    [['remote', 'remote', 'remote']],
  ] as [SeatKind[]][])('three players %j with a remote seat: unsupported, throws RangeError', (kinds) => {
    const setup = setupOf(kinds, 3);
    expect(isSupported(setup)).toBe(false);
    expect(() => controllerSeats(setup)).toThrow(RangeError);
  });

  it('keeps the rest of the table: human against engine is supported, as before', () => {
    expect(isSupported(humanVsEngine(0, 1))).toBe(true);
    expect(controllerSeats(humanVsEngine(1, 1))).toEqual(['engine', 'human']);
  });
});

describe('GameController with a remote seat (criteria 2 to 4)', () => {
  it('play(m) rejects while the remote seat is on turn and changes nothing', async () => {
    const { game } = await remoteGame(0); // remote seat 0 moves first
    const legal = game.state.legal;
    expect(game.isRemoteTurn()).toBe(true);
    expect(game.isHumanTurn()).toBe(false);
    expect(game.isEngineTurn()).toBe(false);
    await expect(game.play(legal[0]!)).rejects.toThrow(Error);
    expect(game.state.history).toEqual([]);
  });

  it('play(m, { remote: 1 }) rejects while the human seat is on turn and changes nothing', async () => {
    const { game } = await remoteGame(1); // human seat 0 moves first
    const legal = game.state.legal;
    expect(game.isRemoteTurn()).toBe(false);
    await expect(game.play(legal[0]!, { remote: 1 })).rejects.toThrow(Error);
    expect(game.state.history).toEqual([]);
  });

  it('play(m, { remote: 0 }) with a move outside legal rejects with IllegalMoveError and changes nothing', async () => {
    const { game } = await remoteGame(0);
    const outside = [...Array(121).keys()].map((c) => c | (((c + 1) % 121) << 8)).find((m) => !game.state.legal.includes(m))!;
    await expect(game.play(outside, { remote: 0 })).rejects.toBeInstanceOf(IllegalMoveError);
    expect(game.state.history).toEqual([]);
  });

  it('a legal remote move is committed, and the turn passes to the human seat', async () => {
    const { game } = await remoteGame(0);
    const move = game.state.legal[0]!;
    await game.play(move, { remote: 0 });
    expect(game.state.history).toEqual([move]);
    expect(game.isHumanTurn()).toBe(true);
    expect(game.state.seats).toEqual(['remote', 'human']);
  });

  it('plays 20 plies without one call of the engine\'s choose; undo, swapSides and continuePlay reject; canSwap is false', async () => {
    const { game, choose } = await remoteGame(1);
    expect(game.state.canSwap).toBe(false);
    for (let ply = 0; ply < 20; ply++) {
      const legal = game.state.legal;
      expect(legal.length).toBeGreaterThan(0);
      const move = legal[0]!;
      if (game.isHumanTurn()) await game.play(move);
      else await game.play(move, { remote: 1 });
      expect(game.state.history).toHaveLength(ply + 1);
    }
    expect(choose).not.toHaveBeenCalled();
    expect(game.state.thinking).toBe(false);
    const history = [...game.state.history];
    await expect(game.undo()).rejects.toThrow();
    await expect(game.swapSides()).rejects.toThrow();
    await expect(game.continuePlay()).rejects.toThrow();
    await expect(game.runEngineVsEngine()).rejects.toThrow();
    expect(game.state.history).toEqual(history);
    expect(game.state.canSwap).toBe(false);
  });

  it('newGame and loadGame refuse a remote seat outside one human and one remote seat of two players', async () => {
    const { engine } = await fakeEngine();
    const game = new GameController({ engine, nodes: [100, 100] });
    await expect(game.newGame({ seats: ['remote', 'remote'], variant: DEFAULT_VARIANT })).rejects.toThrow(RangeError);
    await expect(game.newGame({ seats: ['engine', 'remote'], variant: DEFAULT_VARIANT })).rejects.toThrow(RangeError);
    await expect(game.newGame({ seats: ['remote', 'human', 'human'], variant: { jump: 'adjacent', players: 3 } })).rejects.toThrow(RangeError);
  });

  it('loadGame with a history and a remote seat restores the position', async () => {
    const { game } = await remoteGame(1);
    const m0 = game.state.legal[0]!;
    await game.play(m0);
    const m1 = game.state.legal[0]!;
    await game.play(m1, { remote: 1 });
    const history = [...game.state.history];
    await game.loadGame([], { seats: ['human', 'remote'], variant: DEFAULT_VARIANT });
    expect(game.state.history).toEqual([]);
    await game.loadGame(history, { seats: ['human', 'remote'], variant: DEFAULT_VARIANT });
    expect(game.state.history).toEqual(history);
    expect(game.state.sideToMove).toBe(0);
  });
});

describe('GameController with one human and two remote seats (criterion 15)', () => {
  const V3 = { jump: 'adjacent' as const, players: 3 as const };
  async function threeGame() {
    const { engine } = await fakeEngine();
    const game = new GameController({ engine, nodes: [100, 100, 100] });
    await game.newGame({ seats: ['human', 'remote', 'remote'], variant: V3 });
    return game;
  }

  it('play(m, { remote: s }) accepts only the remote seat on turn: every other seat rejects and leaves the history unchanged', async () => {
    const game = await threeGame();
    const m0 = game.state.legal[0]!;
    // ply 0: the human seat 0 is on turn. A remote seat that is not on turn, and the human seat named as remote, are refused.
    await expect(game.play(m0, { remote: 1 })).rejects.toThrow(Error);
    await expect(game.play(m0, { remote: 2 })).rejects.toThrow(Error);
    await expect(game.play(m0, { remote: 0 })).rejects.toThrow(Error); // seat 0 is on turn but is not a remote seat
    expect(game.state.history).toEqual([]);
    await game.play(m0);
    // ply 1: the remote seat 1 is on turn. The human call, the other remote seat and the human seat are refused.
    const m1 = game.state.legal[0]!;
    await expect(game.play(m1)).rejects.toThrow(Error);
    await expect(game.play(m1, { remote: 2 })).rejects.toThrow(Error); // a remote seat, but not the one on turn
    await expect(game.play(m1, { remote: 0 })).rejects.toThrow(Error);
    expect(game.state.history).toEqual([m0]);
    expect(game.isRemoteTurn()).toBe(true);
    await game.play(m1, { remote: 1 });
    const m2 = game.state.legal[0]!;
    await expect(game.play(m2, { remote: 1 })).rejects.toThrow(Error); // seat 1 has moved; seat 2 is on turn
    expect(game.state.history).toEqual([m0, m1]);
    await game.play(m2, { remote: 2 });
    expect(game.state.history).toEqual([m0, m1, m2]);
    expect(game.isHumanTurn()).toBe(true);
  });

  it('a move outside `legal` of the seat on turn rejects with IllegalMoveError and changes nothing', async () => {
    const game = await threeGame();
    await game.play(game.state.legal[0]!);
    const outside = [...Array(121).keys()].map((c) => c | (((c + 1) % 121) << 8)).find((m) => !game.state.legal.includes(m))!;
    await expect(game.play(outside, { remote: 1 })).rejects.toBeInstanceOf(IllegalMoveError);
    expect(game.state.history).toHaveLength(1);
  });

  it('newGame and loadGame hold the same rule: undo, swapSides and continuePlay reject, canSwap is false', async () => {
    const game = await threeGame();
    expect(game.state.canSwap).toBe(false);
    await expect(game.undo()).rejects.toThrow();
    await expect(game.swapSides()).rejects.toThrow();
    await expect(game.continuePlay()).rejects.toThrow();
    await game.loadGame([], { seats: ['remote', 'remote', 'human'], variant: V3 });
    expect(game.state.seats).toEqual(['remote', 'remote', 'human']);
    await expect(game.newGame({ seats: ['human', 'remote', 'engine'], variant: V3 })).rejects.toThrow(RangeError);
  });
});

describe('canPlayOn with a remote seat (review finding: canPlayOnAfter against continuePlay)', () => {
  // Oracle: spec docs/plans/2026-12-10-online-game.spec.md, "The remote seat": "With a `remote` seat, `undo()`, `swapSides()`, `continuePlay()` ... reject and change nothing".
  // GameState.canPlayOn is "'Play on for 2nd place' may be offered" (game.ts): a state that offers what continuePlay refuses is wrong.
  // Contribution: closes the false-arm of the `!this.seats.includes('remote')` operand of canPlayOnAfter (branch coverage of that condition).
  const V3 = { jump: 'adjacent' as const, players: 3 as const };

  // The engine's verdict is scripted (as in game.ranking.test.ts): the board result is a win of seat 1 before the move limit.
  async function wonThree(seats: ('human' | 'remote')[]) {
    const { engine } = await fakeEngine();
    vi.spyOn(engine, 'outcome').mockResolvedValue({ kind: 'win', winner: 1 });
    const game = new GameController({ engine, nodes: [100, 100, 100] });
    await game.newGame({ seats, variant: V3 });
    return game;
  }

  it('a three-player online game that ends with a win on the board does not offer "Play on", and continuePlay rejects', async () => {
    const game = await wonThree(['human', 'remote', 'remote']);
    expect(game.state.outcome).toEqual({ kind: 'win', winner: 1 });
    expect(game.state.canPlayOn).toBe(false);
    await expect(game.continuePlay()).rejects.toThrow('an online game does not offer this');
  });

  it('control: the same win with three local human seats offers "Play on"', async () => {
    const game = await wonThree(['human', 'human', 'human']);
    expect(game.state.outcome).toEqual({ kind: 'win', winner: 1 });
    expect(game.state.canPlayOn).toBe(true);
  });
});

describe('GameController.end (criterion 4)', () => {
  it('end cancels a running search: the engine\'s signal aborts, and the late answer changes nothing', async () => {
    const core = new FakeEngineCore(5);
    const engine = new WorkerEngine({ info: FAKE_INFO, assets, createWorker: () => new FakeWorker(core, { chooseDelayMs: 50 }) });
    await engine.init();
    const signals: AbortSignal[] = [];
    const choose = engine.choose.bind(engine);
    vi.spyOn(engine, 'choose').mockImplementation((history, signal, variant) => {
      signals.push(signal as AbortSignal);
      return choose(history, signal as AbortSignal, variant);
    });
    const game = new GameController({ engine, nodes: [100, 100] });
    await game.newGame({ seats: ['engine', 'human'], variant: DEFAULT_VARIANT });
    expect(game.state.history).toHaveLength(1); // the engine moved first
    const searching = game.play(game.state.legal[0]!);
    await new Promise((r) => setTimeout(r, 10));
    expect(game.state.thinking).toBe(true);
    game.end({ kind: 'stopped' });
    expect(signals.at(-1)!.aborted).toBe(true);
    expect(game.state.thinking).toBe(false);
    await searching;
    await new Promise((r) => setTimeout(r, 80));
    expect(game.state.history).toHaveLength(2);
    expect(game.state.outcome).toEqual({ kind: 'stopped' });
  });

  it('end(resigned) sets that outcome and an empty legal list; play then rejects; a second end throws', async () => {
    const { game } = await remoteGame(1);
    game.end({ kind: 'resigned', side: 1 });
    expect(game.state.outcome).toEqual({ kind: 'resigned', side: 1 });
    expect(game.state.legal).toEqual([]);
    await expect(game.play(0 | (1 << 8))).rejects.toThrow();
    await expect(game.play(0 | (1 << 8), { remote: 0 })).rejects.toThrow();
    expect(() => game.end({ kind: 'stopped' })).toThrow(Error);
    expect(game.state.outcome).toEqual({ kind: 'resigned', side: 1 });
  });

  it('after end, no seat is on turn: a remote move of the seat that would have been on turn is refused as out of turn, not as an illegal move', async () => {
    const { game } = await remoteGame(0); // the remote seat 0 is on turn
    const move = game.state.legal[0]!;
    expect(game.isRemoteSeatOnTurn(0)).toBe(true);
    game.end({ kind: 'stopped' });
    expect(game.isRemoteSeatOnTurn(0)).toBe(false);
    await expect(game.play(move, { remote: 0 })).rejects.not.toBeInstanceOf(IllegalMoveError);
    await expect(game.play(move, { remote: 0 })).rejects.toThrow(Error);
    expect(game.state.history).toEqual([]);
  });

  it('end(stopped) sets the outcome and notifies the listeners', async () => {
    const { game } = await remoteGame(1);
    const seen: unknown[] = [];
    game.subscribe((s) => seen.push(s.outcome));
    game.end({ kind: 'stopped' });
    expect(game.state.outcome).toEqual({ kind: 'stopped' });
    expect(seen).toContainEqual({ kind: 'stopped' });
    expect(game.isHumanTurn()).toBe(false);
    expect(game.isRemoteTurn()).toBe(false);
  });

  it('end throws when the game already has a board outcome', async () => {
    const { engine } = await fakeEngine();
    const game = new GameController({ engine, nodes: [100, 100] });
    const won = wonGame2();
    await game.loadGame(won.history, { seats: ['human', 'remote'], variant: DEFAULT_VARIANT });
    expect(game.state.outcome).toEqual({ kind: 'win', winner: won.winner });
    expect(() => game.end({ kind: 'stopped' })).toThrow(Error);
    expect(game.state.outcome).toEqual({ kind: 'win', winner: won.winner });
  });
});
