/**
 * The hints predicate (spec docs/plans/2026-12-10-online-game.spec.md, "Hints and analysis": "The rule holds from the phase `starting` until
 * the phase `over`, also in `waiting-for-opponent` and while a move is unconfirmed"; criterion 46, the predicate part).
 * Contribution: `hintsAllowed` and `LIVE_PHASES`.
 */
import { describe, expect, it } from 'vitest';
import { hintsAllowed } from './hints-policy';
import type { OnlineGamePhase } from './hints-policy';

describe('hintsAllowed', () => {
  it.each<[OnlineGamePhase, boolean]>([
    ['challenging', true],
    ['starting', false],
    ['syncing', false],
    ['playing', false],
    ['waiting-for-opponent', false],
    ['over', true],
  ])('phase %s: %s', (phase, allowed) => {
    expect(hintsAllowed({ phase })).toBe(allowed);
  });
  it('no online game: allowed', () => {
    expect(hintsAllowed(null)).toBe(true);
  });
  it('does not depend on anything else of the view (an unconfirmed move, the turn)', () => {
    const view = { phase: 'playing' as const, turn: 'local', unconfirmed: true };
    expect(hintsAllowed(view)).toBe(false);
  });
});
