// criterion 5: an online game has no link (spec "The remote seat", last bullet).
import { describe, expect, it } from 'vitest';
import { formatGameFragment, GameUrlError } from '../app/game-url';

describe('formatGameFragment with a remote seat', () => {
  it('throws GameUrlError with the reason field', () => {
    for (const seats of [['human', 'remote'], ['remote', 'human']] as const) {
      try {
        formatGameFragment({ moves: [], seats });
        expect.unreachable('no link for an online game');
      } catch (e) {
        expect(e).toBeInstanceOf(GameUrlError);
        expect((e as GameUrlError).reason).toBe('field');
      }
    }
  });
  it('keeps the link of seats without a remote seat', () => {
    expect(formatGameFragment({ moves: [], seats: ['human', 'engine'] })).toBe('#g=v1.');
  });
});
