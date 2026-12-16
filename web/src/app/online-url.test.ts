// The address of an online game and of a hot-seat game (spec docs/plans/2026-12-10-online-game.spec.md, criteria 35 and 39, owner decision R4):
// `#g=v1.<history>` with the variant fields and never `h`, `l`, `p`, `s` or `r`; an online game adds one history entry and each later move
// replaces it, a hot-seat game adds one entry per move ("The address of an online game"). The expected strings come from that grammar.
// The App's history listener asks `urlSnapshotOf` and writes a snapshot only when it answers one; these tests drive the same call
// with a real controller, a real `GameUrlSync` and the fake navigation.
import { describe, expect, it } from 'vitest';
import { makeController } from '../online/game/testing/rig';
import { GameUrlSync } from './game-nav';
import { FakeNavigation } from './fake-navigation';
import { urlSnapshotOf, snapshotOf } from './link-setup';
import { formatGameFragment, parseGameFragment } from './game-url';
import { humanVsEngine, humanVsRemote } from '../game/setup';
import { DEFAULT_VARIANT } from '../game/variant';
import type { Variant } from '../game/variant';

import type { ControllerSeat } from '../game/game';

/** The wiring of the App's listener: the setup of the app is the offline one, the controller holds the game. */
async function written(seats: readonly ControllerSeat[], moves: 'remote' | 'engine' | 'human', variant: Variant = DEFAULT_VARIANT): Promise<{ pushes: string[]; replaces: string[] }> {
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
  await controller.newGame({ seats, variant });
  const human = seats.indexOf('human');
  for (let i = 0; i < 4; i++) {
    const move = controller.state.legal[0]!;
    if (moves === 'human' || controller.state.sideToMove === human) await controller.play(move);
    else if (moves === 'remote') await controller.play(move, { remote: controller.state.sideToMove });
    else break;
  }
  return { pushes: nav.pushes, replaces: nav.replaces };
}

describe('the address of an online game', () => {
  it('four moves of an online game write one push (the load) and replace it with each later move, and every address is #g= without h, l, p, s or r', async () => {
    const w = await written(['human', 'remote'], 'remote');
    expect(w.pushes).toHaveLength(1);
    expect(w.replaces).toHaveLength(4); // the four moves; the push is the load of the empty game
    for (const f of [...w.pushes, ...w.replaces]) expect(f).toMatch(/^#g=v1\.[A-Za-z0-9_-]*$/);
  });

  it('four moves of a hot-seat game write one entry per move, without h and l', async () => {
    const w = await written(['human', 'human'], 'human');
    expect(w.replaces).toEqual(['#g=v1.']); // the load of the empty game is the first state
    expect(w.pushes).toHaveLength(4); // one entry per move
    for (const f of [...w.pushes, ...w.replaces]) expect(f).toMatch(/^#g=v1\.[A-Za-z0-9_-]*$/);
  });

  it.each([
    ['online', ['human', 'remote'] as const],
    ['hot seat', ['human', 'human'] as const],
  ])('urlSnapshotOf of a %s game of the long-hop variant: moves and variant without humanSide, level and seats; the address parses back to them (criterion 39)', (_n, seats) => {
    const variant: Variant = { jump: 'long', players: 2 };
    const history = [11, 22, 33];
    const snap = urlSnapshotOf({ history, seats: [...seats], variant }, humanVsEngine(1, 3), 1, 3)!;
    expect(snap.moves).toEqual(history);
    expect(snap.variant).toEqual(variant);
    expect('humanSide' in snap || 'level' in snap || 'seats' in snap).toBe(false);
    const link = parseGameFragment(formatGameFragment(snap));
    expect(link.moves).toEqual(history);
    expect(link.variant).toEqual(variant);
    expect('humanSide' in link || 'level' in link || 'seats' in link).toBe(false);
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

describe('an online game after an offline game (UI slice 4; web UI "Game URL": "An online game loads: pushState: one entry")', () => {
  // Oracle: docs/web-ui.md, table of the history entries ("An online game loads: pushState"; "A move in an online game: replaceState") and the P5 spec, "Interplay with the offline default", rule 2
  // ("the app shell adds one history entry with the address of the online game (pushState), and after each move it replaces that entry's address"). The offline game's entries stay: Back reaches them after the game.
  // Contribution: kills the replace of the offline game's entry by the load of an online game, and a push per move of the online game.
  const offline = { moves: [1, 2], humanSide: 1 as const, level: 2 };
  const online = (moves: number[]) => ({ moves, seatless: 'online' as const });
  it('the load of an online game pushes its entry after an offline game was written; each move of it replaces that entry', () => {
    const nav = new FakeNavigation('');
    const sync = new GameUrlSync(nav);
    sync.observe(offline);
    expect(sync.observe(online([]))).toBe('push'); // the load: the offline entry stays where it is
    expect(sync.observe(online([5]))).toBe('replace');
    expect(sync.observe(online([5, 6]))).toBe('replace');
    expect(nav.pushes).toHaveLength(1);
    expect(nav.hashes).toHaveLength(2); // the page's first entry (which the offline game never wrote: its first state replaced it) and the one entry of the online game
  });
  it('a second online game pushes again: the moves do not extend the first game\'s', () => {
    const nav = new FakeNavigation('');
    const sync = new GameUrlSync(nav);
    sync.observe(online([]));
    sync.observe(online([5, 6]));
    expect(sync.observe(online([]))).toBe('push'); // a new game: fewer moves than the one that is written
    expect(sync.observe(online([7]))).toBe('replace');
  });
  it('a continued online game, which loads with its start position, pushes too', () => {
    const nav = new FakeNavigation('');
    const sync = new GameUrlSync(nav);
    sync.observe(offline);
    expect(sync.observe(online([1, 2, 3]))).toBe('push');
  });
});

