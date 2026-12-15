/**
 * The address of an online game and of a position without seats (spec docs/plans/2026-12-10-online-game.spec.md, "The address of an online
 * game"; criteria 5 and 39; owner decision R4 of 2026-12-10).
 * Oracle: the spec's grammar `#g=v1.<history>[&j=long][&c=pass|open][&t=5]` with no `h`, `l`, `p`, `s`, `r` and no other field, and
 * its rule that a link with a `remote` seat is refused by `formatGameFragment`. The strings are written by hand from that grammar;
 * the moves [1 to 2, 120 to 0] are the SYNC example of the spec (bytes 02 0B C0 00, base64url `AgvAAA`).
 * Contribution: `formatOnlineFragment`; the strictness of `parseGameFragment` is pinned for the new links.
 */
import { describe, expect, it } from 'vitest';
import { makeMove } from '../engines/engine';
import { GameUrlError, formatGameFragment, formatOnlineFragment, parseGameFragment, parseHash } from './game-url';
import type { Variant } from '../game/variant';

const MOVES = [makeMove(1, 2), makeMove(120, 0)];
const base: Variant = { jump: 'adjacent', players: 2 };

describe('formatOnlineFragment', () => {
  it.each<[string, Variant, string]>([
    ['the default variant', base, '#g=v1.AgvAAA'],
    ['long hops', { ...base, jump: 'long' }, '#g=v1.AgvAAA&j=long'],
    ['pass-through corners', { ...base, camps: 'pass-through' }, '#g=v1.AgvAAA&c=pass'],
    ['open corners', { ...base, camps: 'open' }, '#g=v1.AgvAAA&c=open'],
    ['five rows', { ...base, rows: 5 }, '#g=v1.AgvAAA&t=5'],
    ['everything', { jump: 'long', players: 2, camps: 'pass-through', rows: 5 }, '#g=v1.AgvAAA&j=long&c=pass&t=5'],
  ])('writes %s with moves and variant only', (_n, variant, expected) => {
    const fragment = formatOnlineFragment({ moves: MOVES, variant });
    expect(fragment).toBe(expected);
    expect(fragment).not.toMatch(/&[hlpsr]=/);
  });
  it('writes the empty game', () => {
    expect(formatOnlineFragment({ moves: [], variant: base })).toBe('#g=v1.');
  });
  it('parses back to the same moves and variant, with no humanSide, level or seats', () => {
    const link = parseGameFragment(formatOnlineFragment({ moves: MOVES, variant: { jump: 'long', players: 2, camps: 'open', rows: 5 } }));
    expect(link).toEqual({ moves: MOVES, variant: { jump: 'long', players: 2, camps: 'open', rows: 5 } });
    expect('humanSide' in link || 'level' in link || 'seats' in link).toBe(false);
    expect(parseHash(formatOnlineFragment({ moves: MOVES, variant: base }))).toEqual({ kind: 'game', link: { moves: MOVES } });
  });
  // criterion 21 (docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Part E"): `#g=v1.<history>&p=3` with the variant fields and without `s`, `h`, `l`, `r`
  it.each<[string, Variant, string]>([
    ['three players', { jump: 'adjacent', players: 3 }, '#g=v1.AgvAAA&p=3'],
    ['three players with long hops, pass-through corners and five rows', { jump: 'long', players: 3, camps: 'pass-through', rows: 5 }, '#g=v1.AgvAAA&j=long&p=3&c=pass&t=5'],
    ['three players with open corners', { jump: 'adjacent', players: 3, camps: 'open' }, '#g=v1.AgvAAA&p=3&c=open'],
  ])('writes a game of %s with moves and variant only, and never s, h, l or r', (_n, variant, expected) => {
    const fragment = formatOnlineFragment({ moves: MOVES, variant });
    expect(fragment).toBe(expected);
    expect(fragment).not.toMatch(/&[hlsr]=/);
  });
  it('the address of a game of three parses back to the same moves and variant, with no humanSide, level or seats', () => {
    const variant: Variant = { jump: 'long', players: 3, camps: 'open', rows: 5 };
    const link = parseGameFragment(formatOnlineFragment({ moves: MOVES, variant }));
    expect(link).toEqual({ moves: MOVES, variant });
    expect('humanSide' in link || 'level' in link || 'seats' in link).toBe(false);
    expect(parseHash('#g=v1.AgvAAA&p=3')).toEqual({ kind: 'game', link: { moves: MOVES, variant: { jump: 'adjacent', players: 3 } } });
  });
  it('a game of three keeps its move bound: 300 moves on 4 rows parse, 301 are broken; 375 and 376 on 5 rows', () => {
    const many = (n: number): number[] => Array.from({ length: n }, () => makeMove(1, 2));
    expect(parseGameFragment(formatOnlineFragment({ moves: many(300), variant: { jump: 'adjacent', players: 3 } })).moves).toHaveLength(300);
    expect(() => parseGameFragment(formatOnlineFragment({ moves: many(301), variant: { jump: 'adjacent', players: 3 } }))).toThrow(GameUrlError);
    expect(parseGameFragment(formatOnlineFragment({ moves: many(375), variant: { jump: 'adjacent', players: 3, rows: 5 } })).moves).toHaveLength(375);
    expect(() => parseGameFragment(formatOnlineFragment({ moves: many(376), variant: { jump: 'adjacent', players: 3, rows: 5 } }))).toThrow(GameUrlError);
  });
});

describe('seats stay out of every address (criterion 5)', () => {
  it('formatGameFragment refuses a link with a remote seat, with reason field', () => {
    for (const seats of [['human', 'remote'], ['remote', 'human']] as const) {
      try {
        formatGameFragment({ moves: MOVES, seats });
        throw new Error('no error');
      } catch (e) {
        expect(e).toBeInstanceOf(GameUrlError);
        expect((e as GameUrlError).reason).toBe('field');
      }
    }
  });
  it.each(['&h=0&r=x', '&seat=remote', '&s=hr', '&g=1', '&h=r', '&h=2', '&l=', '&=1', '&p=2'])('parse stays strict: %s is broken', (tail) => {
    expect(() => parseGameFragment(`#g=v1.AgvAAA${tail}`)).toThrow(GameUrlError);
  });
  it('a link with h and l keeps parsing as before', () => {
    expect(parseGameFragment('#g=v1.AgvAAA&h=1&l=2')).toEqual({ moves: MOVES, humanSide: 1, level: 2 });
  });
});
