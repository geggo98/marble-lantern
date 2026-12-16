// What the app lends to the online game (UI spec docs/plans/2026-12-15-online-ui.spec.md, "Loading the tiers", item 2; game spec docs/plans/2026-12-10-online-game.spec.md, "API for P6", rules 4 and 13):
// `ensureVariant` says whether an engine plays the variant, `checkPosition` replays a start position with the engine under the variant.
// Oracle: the game spec: "If the host's call returns `false`, then `challenge()` returns `unsupported`"; rule 13: "`illegal`, a history that the engine rejects, and `finished`, a position with an outcome";
// the engine contract (`engines/engine.ts`): `legalMoves` rejects "for a variant that it cannot play" (code unsupported), `outcome` rejects an illegal history and answers `ongoing`, `win`, `draw` or
// `ranking`. The engine is a double that answers by those rules; the app's own engine is tested elsewhere.
import { describe, expect, it, vi } from 'vitest';
import type { EngineOutcome } from '../engines/engine';
import type { Variant } from '../game/variant';
import { gameHostOf } from './online-host';

const LONG: Variant = { jump: 'long', players: 2, rows: 4 };
const engine = (over: { legal?: (h: readonly number[], v?: Variant) => Promise<number[]>; outcome?: (h: readonly number[], v?: Variant) => Promise<EngineOutcome> } = {}) => ({
  legalMoves: vi.fn(over.legal ?? (async () => [1])),
  outcome: vi.fn(over.outcome ?? (async (): Promise<EngineOutcome> => ({ kind: 'ongoing' }))),
});
const controller = { marker: 'controller' } as never;

describe('the game host of the app', () => {
  it('lends the controller of the app and three functions', () => {
    const h = gameHostOf(controller, engine());
    expect(h.controller).toBe(controller);
    expect([typeof h.ensureVariant, typeof h.checkPosition, typeof h.chooseMove]).toEqual(['function', 'function', 'function']);
  });
  it('ensureVariant: true when the engine can list the moves of the first position under that variant; the variant goes to the engine', async () => {
    const e = engine();
    await expect(gameHostOf(controller, e).ensureVariant(LONG)).resolves.toBe(true);
    expect(e.legalMoves).toHaveBeenCalledWith([], LONG);
  });
  it('ensureVariant: false when the engine rejects the variant (unsupported) or fails', async () => {
    const e = engine({ legal: async () => Promise.reject(Object.assign(new Error('no'), { code: 'unsupported' })) });
    await expect(gameHostOf(controller, e).ensureVariant(LONG)).resolves.toBe(false);
  });
  it('checkPosition: playable for a history that goes on; the moves and the variant go to the engine', async () => {
    const e = engine();
    await expect(gameHostOf(controller, e).checkPosition(LONG, [3, 4])).resolves.toBe('playable');
    expect(e.outcome).toHaveBeenCalledWith([3, 4], LONG);
  });
  it.each<EngineOutcome>([{ kind: 'win', winner: 0 }, { kind: 'draw' }, { kind: 'ranking', ranking: [0, 1, 2] }])('checkPosition: finished for a position with an outcome (%j)', async (outcome) => {
    await expect(gameHostOf(controller, engine({ outcome: async () => outcome })).checkPosition(LONG, [3])).resolves.toBe('finished');
  });
  it('checkPosition: illegal when the engine rejects the history', async () => {
    const e = engine({ outcome: async () => Promise.reject(Object.assign(new Error('bad'), { code: 'illegal-history' })) });
    await expect(gameHostOf(controller, e).checkPosition(LONG, [9, 9])).resolves.toBe('illegal');
  });
  it('chooseMove: the AI seat of a game of three needs slice 7, so it rejects (the game then ends as a local error)', async () => {
    await expect(gameHostOf(controller, engine()).chooseMove(LONG, [], 2)).rejects.toThrow();
  });
});
