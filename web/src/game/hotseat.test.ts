/**
 * `hotSeat(variant)`: two players on one device (spec docs/plans/2026-12-10-online-game.spec.md, "Module layout" row `setup.ts`, and
 * "Code that must follow the decisions": "also `hotSeat(variant)` with two human seats"; criterion 39).
 * Oracle: the spec's sentences: two `human` seats in a game of two players, no engine involved, history one entry per move.
 * Contribution: `hotSeat`, the two-human branch of `isSupported`, `controllerSeats` for it.
 */
import { describe, expect, it, vi } from 'vitest';
import { WorkerEngine } from '../engines/client';
import { FAKE_INFO, FakeEngineCore, FakeWorker } from '../engines/testing/fake-engine';
import { GameController } from './game';
import { controllerSeats, hotSeat, isSupported } from './setup';
import { DEFAULT_VARIANT } from './variant';

describe('hotSeat', () => {
  it('has two human seats, keeps the variant, and the controller takes it', () => {
    const v = { jump: 'long', players: 2, rows: 5 } as const;
    const s = hotSeat(v);
    expect(s.seats.map((x) => x.kind)).toEqual(['human', 'human']);
    expect(s.variant).toEqual(v);
    expect(isSupported(s)).toBe(true);
    expect(controllerSeats(s)).toEqual(['human', 'human']);
  });
  it('is for two players only', () => {
    expect(() => hotSeat({ jump: 'adjacent', players: 3 })).toThrow(RangeError);
  });
  it('plays 10 plies by two human seats without a single call of the engine to choose a move; swap stays off', async () => {
    const core = new FakeEngineCore(5);
    const engine = new WorkerEngine({ info: FAKE_INFO, assets: { engine: [], manifest: '', tableGz: '' }, createWorker: () => new FakeWorker(core, {}) });
    await engine.init();
    const choose = vi.spyOn(engine, 'choose');
    const game = new GameController({ engine, nodes: [100, 100] });
    await game.newGame({ seats: controllerSeats(hotSeat(DEFAULT_VARIANT)), variant: DEFAULT_VARIANT });
    for (let i = 0; i < 10; i++) await game.play(game.state.legal[0]!);
    expect(game.state.history.length).toBe(10);
    expect(choose).not.toHaveBeenCalled();
    expect(game.state.canSwap).toBe(false);
  });
});
