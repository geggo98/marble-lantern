// Entries that lag behind the game (game-nav.ts, `missed` and `lags`).
// Oracle: the owner's requirement of 2026-12-27: leaving the play screen never takes a move back, and undo and redo through the history stay. So only an entry of the running game that missed moves,
// appended to what it shows, lags; a new or another game does not, and once the game has moved on by a written move the entry is a step back again.
// Contribution: the conditions of `missed` and `lags` that the App tests (App.start-links.test.tsx) cannot reach: a new game while another screen shows, and an address that is written a second time.
import { describe, expect, it } from 'vitest';
import { FakeNavigation } from './fake-navigation';
import { GameUrlSync } from './game-nav';
import { formatGameFragment } from './game-url';

const at = (moves: readonly number[]) => ({ moves, humanSide: 1 as const, level: 2 });
const address = (moves: readonly number[]): string => formatGameFragment(at(moves));
const synced = (moves: readonly number[]): GameUrlSync => {
  const sync = new GameUrlSync(new FakeNavigation(''));
  sync.adopt(at(moves));
  return sync;
};

describe('an entry that missed a move', () => {
  it('lags while the game stands where the missed moves led, one move or two', () => {
    const sync = synced([1]);
    sync.missed([1], [1, 2]);
    expect(sync.lags(address([1]), [1, 2])).toBe(true);
    sync.missed([1, 2], [1, 2, 3]);
    expect(sync.lags(address([1]), [1, 2, 3])).toBe(true);
    expect(sync.lags(address([1]), [1, 2]), 'the game stands elsewhere').toBe(false);
    expect(sync.lags(address([9]), [1, 2, 3]), 'another entry').toBe(false);
  });
  it.each([
    ['a new game', [1], []],
    ['another game of the same length or longer', [1], [7, 8]],
    ['a move that does not start where the entry is', [5], [5, 6]],
  ])('%s is not a missed move', (_what, previous, next) => {
    const sync = synced([1]);
    sync.missed(previous, next);
    expect(sync.lags(address([1]), next)).toBe(false);
  });
  it('an address that is written again can miss a move again', () => {
    const sync = synced([1]);
    sync.missed([1], [1, 2]);
    sync.adopt(at([1])); // undo back to that position
    sync.missed([1], [1, 3]);
    expect(sync.lags(address([1]), [1, 3])).toBe(true);
  });
  it('nothing lags before an address is written, or after the game is forgotten', () => {
    const fresh = new GameUrlSync(new FakeNavigation(''));
    fresh.missed([], [1]);
    expect(fresh.lags('', [1])).toBe(false);
    const sync = synced([1]);
    sync.missed([1], [1, 2]);
    sync.forgetLags();
    expect(sync.lags(address([1]), [1, 2])).toBe(false);
  });
});
