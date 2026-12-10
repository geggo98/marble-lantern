// An online game writes no address: no `#g=`, no history entry per move, however the moves reach the controller
// (spec docs/plans/2026-12-10-online-game.spec.md, "Interplay with the offline default", table row "the game in the URL" and rule 2).
// The App's history listener asks `urlSnapshotOf` and writes a snapshot only when it answers one; this test drives the same call
// with a real controller, a real `GameUrlSync` and the fake navigation.
import { describe, expect, it } from 'vitest';
import { makeController } from '../online/game/testing/rig';
import { GameUrlSync } from './game-nav';
import { FakeNavigation } from './fake-navigation';
import { urlSnapshotOf, snapshotOf } from './link-setup';
import { humanVsEngine, humanVsRemote } from '../game/setup';
import { DEFAULT_VARIANT } from '../game/variant';
import type { ControllerSeat } from '../game/game';

/** The wiring of the App's listener: the setup of the app is the offline one, the controller holds the game. */
async function written(seats: readonly ControllerSeat[], moves: 'remote' | 'engine'): Promise<{ pushes: string[]; replaces: string[] }> {
  const { controller } = await makeController();
  const nav = new FakeNavigation('');
  const sync = new GameUrlSync(nav);
  const appSetup = humanVsEngine(1, 3); // what `setupRef` holds while an online game runs: an offline setup
  let seen = controller.state.history;
  controller.subscribe((state) => {
    if (state.history === seen) return;
    seen = state.history;
    const snap = urlSnapshotOf(state, appSetup, 1, 3);
    if (snap) sync.observe(snap);
  });
  await controller.newGame({ seats, variant: DEFAULT_VARIANT });
  const human = seats.indexOf('human');
  for (let i = 0; i < 4; i++) {
    const move = controller.state.legal[0]!;
    if (controller.state.sideToMove === human) await controller.play(move);
    else if (moves === 'remote') await controller.play(move, 'remote');
    else break;
  }
  return { pushes: nav.pushes, replaces: nav.replaces };
}

describe('the address of an online game', () => {
  it('four moves of an online game write neither a push nor a replace', async () => {
    const w = await written(['human', 'remote'], 'remote');
    expect(w.pushes).toEqual([]);
    expect(w.replaces).toEqual([]);
  });

  it('control: the same moves against the engine do write the address', async () => {
    const w = await written(['human', 'engine'], 'engine');
    expect(w.pushes.length + w.replaces.length).toBeGreaterThan(0);
    expect(w.pushes.concat(w.replaces).every((f) => f.startsWith('#g='))).toBe(true);
  });

  it('a setup with a remote seat has no snapshot: it would be a link that continues the game against the engine', () => {
    expect(() => snapshotOf([], humanVsRemote(1, DEFAULT_VARIANT), 1, 3)).toThrow(RangeError);
  });
});
