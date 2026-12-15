/**
 * Continuing a position (spec docs/plans/2026-12-10-online-game.spec.md, "Continuing a position"; owner decisions R4 and R5; criteria 39 and 45).
 * Oracle: the spec's table "Continuing a position" (move number, variant, seats, result, source unchanged) and its rule that a link
 * of two players without `h` always opens the dialog while a link with `h` keeps its behaviour ("web UI, Start dialog"). The expected
 * addresses are written by hand from the link format of docs/web-ui.md ("Game URL"): `#g=v1.<moves>` plus the variant fields, with
 * the first two moves of `wonGame2()`, 3 to 14 and 115 to 102 (physically playable), packed with a Python script written from the spec's
 * "Packed moves" (14 bits each, 7 for `from`, 7 for `to`): 06 3B 9E 60, base64url `BjueYA`; the first move alone: 06 38, `Bjg`.
 * Contribution: every branch of web/src/game/continuation.ts.
 */
import { describe, expect, it } from 'vitest';
import { wonGame2 } from '../engines/testing/won-game';
import { seeded } from '../engines/testing/fake-engine';
import { tinyLegalMoves } from '../engines/testing/tiny-moves';
import { applyMove, initialOwners } from './board-state';
import { makeMove } from '../engines/engine';
import { addressAt, choosablePlies, continueFrom, decideContinuation, defaultStartPly, positionHasOutcome, sideToMoveAt } from './continuation';
import type { PositionSource } from './continuation';
import { controllerSeats, isSupported } from './setup';
import { DEFAULT_VARIANT } from './variant';
import type { Variant } from './variant';

const won = wonGame2(); // 119 plies, ends with a win of side 0 (the helper's own documentation)
const SHORT = won.history.slice(0, 2);
expect(SHORT).toEqual([makeMove(3, 14), makeMove(115, 102)]);
const wonSource: PositionSource = { moves: won.history, variant: DEFAULT_VARIANT };
const shortSource: PositionSource = { moves: SHORT, variant: DEFAULT_VARIANT };
const LONG5: Variant = { jump: 'long', players: 2, camps: 'open', rows: 5 };

describe('plies', () => {
  it('the default ply is the length of the history; one less when that position has an outcome', () => {
    expect(defaultStartPly(shortSource)).toBe(2);
    expect(won.history.length).toBe(119);
    expect(defaultStartPly(wonSource)).toBe(118);
    expect(defaultStartPly({ moves: [], variant: DEFAULT_VARIANT })).toBe(0);
  });
  it('a position with an outcome cannot be chosen, the one before it can (both sides of the boundary)', () => {
    expect(positionHasOutcome(wonSource, 119)).toBe(true);
    expect(positionHasOutcome(wonSource, 118)).toBe(false);
    expect(choosablePlies(wonSource)).toEqual(Array.from({ length: 119 }, (_, i) => i)); // 0 to 118
    expect(() => continueFrom(wonSource, 119, { kind: 'hot-seat' })).toThrow(RangeError);
    expect(continueFrom(wonSource, 118, { kind: 'hot-seat' }).kind).toBe('local');
  });
  it('ply 0 can be chosen and a ply above the length cannot', () => {
    expect(choosablePlies(shortSource)).toEqual([0, 1, 2]);
    expect(() => continueFrom(shortSource, 3, { kind: 'hot-seat' })).toThrow(RangeError);
    expect(() => continueFrom(shortSource, -1, { kind: 'hot-seat' })).toThrow(RangeError);
    expect(() => continueFrom(shortSource, 1.5, { kind: 'hot-seat' })).toThrow(RangeError);
  });
  it('the side to move after k plies alternates from seat 0 (spec: ply 30 is even, so seat 0 moves)', () => {
    expect([0, 1, 2, 30, 41].map(sideToMoveAt)).toEqual([0, 1, 0, 0, 1]);
  });
  it('moves that no piece can play give no outcome and no exception: the engine rejects such a history when the game loads', () => {
    const odd: PositionSource = { moves: [makeMove(1, 2), makeMove(120, 0)], variant: DEFAULT_VARIANT };
    expect(positionHasOutcome(odd, 2)).toBe(false);
    expect(defaultStartPly(odd)).toBe(2);
  });
  it('continueFrom still refuses a game of three players: its seatings and its challenge offer are for two players (P6)', () => {
    expect(() => continueFrom({ moves: [], variant: { jump: 'adjacent', players: 3 } }, 0, { kind: 'hot-seat' })).toThrow(RangeError);
  });
});

describe('seats and results', () => {
  it('against the engine as Amber: the first k moves, the engine on seat 0, an address with h=1 and the level', () => {
    const c = continueFrom(shortSource, 1, { kind: 'engine', side: 1, level: 2 });
    expect(c).toMatchObject({ kind: 'local', moves: [SHORT[0]] });
    if (c.kind !== 'local') throw new Error('local expected');
    expect(c.setup.seats.map((s) => s.kind)).toEqual(['engine', 'human']);
    expect(c.setup.seats[0]).toEqual({ kind: 'engine', level: 2 });
    expect(c.fragment).toBe('#g=v1.Bjg&h=1&l=2');
  });
  it('against the engine as Blue on a variant: h=0, the variant fields', () => {
    const c = continueFrom({ moves: SHORT, variant: LONG5 }, 2, { kind: 'engine', side: 0, level: 0 });
    if (c.kind !== 'local') throw new Error('local expected');
    expect(c.fragment).toBe('#g=v1.BjueYA&h=0&l=0&j=long&c=open&t=5');
    expect(c.setup.variant).toEqual(LONG5);
    expect(isSupported(c.setup)).toBe(true);
    expect(controllerSeats(c.setup)).toEqual(['human', 'engine']);
  });
  it('two players on this device: two human seats and an address without h and l', () => {
    const c = continueFrom({ moves: SHORT, variant: LONG5 }, 2, { kind: 'hot-seat' });
    if (c.kind !== 'local') throw new Error('local expected');
    expect(controllerSeats(c.setup)).toEqual(['human', 'human']);
    expect(c.fragment).toBe('#g=v1.BjueYA&j=long&c=open&t=5');
    expect(c.moves).toEqual(SHORT);
  });
  it('a challenge: kind new for k = 0 (no start), the first k moves otherwise, the variant of the source, the chosen seat', () => {
    const none = continueFrom({ moves: SHORT, variant: LONG5 }, 0, { kind: 'challenge', side: 1 });
    expect(none).toEqual({ kind: 'challenge', offer: { variant: { jump: 'long', rows: 5, camps: 'open' }, hostSeat: 1, start: [] } });
    const some = continueFrom(shortSource, 2, { kind: 'challenge', side: 0 });
    expect(some).toEqual({ kind: 'challenge', offer: { variant: { jump: 'adjacent', rows: 4, camps: 'closed' }, hostSeat: 0, start: SHORT } });
  });
  it('the source is not changed', () => {
    const moves = [...SHORT];
    const source: PositionSource = { moves, variant: LONG5 };
    const copy = structuredClone(source);
    continueFrom(source, 1, { kind: 'challenge', side: 0 });
    continueFrom(source, 1, { kind: 'hot-seat' });
    addressAt(source, 1);
    expect(source).toEqual(copy);
    const c = continueFrom(source, 2, { kind: 'challenge', side: 0 });
    if (c.kind === 'challenge') c.offer.start.push(99);
    expect(source.moves).toEqual(SHORT);
  });
  it('addressAt cuts the address of the live game to the chosen ply: moves and variant only', () => {
    expect(addressAt({ moves: SHORT, variant: LONG5 }, 2)).toBe('#g=v1.BjueYA&j=long&c=open&t=5');
    expect(addressAt(shortSource, 0)).toBe('#g=v1.');
    expect(() => addressAt(shortSource, 3)).toThrow(RangeError);
  });
});

describe('what opening a link does', () => {
  const link = (extra: object) => ({ moves: SHORT, ...extra });
  it('a link of two players without h always opens the dialog, also of a variant', () => {
    expect(decideContinuation(link({}), { online: false }).opens).toBe('dialog');
    expect(decideContinuation(link({ variant: LONG5 }), { online: false }).opens).toBe('dialog');
  });
  it('a two-player link with h opens the dialog, in every variant (oracle: docs/web-ui.md, "From a game link", and owner decision R4; only a three-player link continues at once)', () => {
    expect(decideContinuation(link({ humanSide: 1, level: 2, variant: LONG5 }), { online: true }).opens).toBe('dialog');
    expect(decideContinuation(link({ humanSide: 1, level: 2 }), { online: true }).opens).toBe('dialog');
  });
  it('a link of three players continues at once and offers nothing', () => {
    const d = decideContinuation({ moves: [], variant: { jump: 'adjacent', players: 3 }, seats: ['human', 'human', 'engine'] }, { online: true });
    expect(d).toEqual({ opens: 'at-once', source: null, plies: [], defaultPly: 0, options: [] });
  });
  it('offers the engine as either side and two players on this device; "challenge" only while the online mode is on', () => {
    const off = decideContinuation(link({}), { online: false });
    expect(off.options).toEqual([{ kind: 'engine', side: 0 }, { kind: 'engine', side: 1 }, { kind: 'hot-seat' }]);
    expect(decideContinuation(link({}), { online: true }).options).toEqual([...off.options, { kind: 'challenge' }]);
  });
  it('carries the source, the plies and the default ply', () => {
    const d = decideContinuation({ moves: won.history }, { online: false });
    expect(d.source).toEqual({ moves: won.history, variant: DEFAULT_VARIANT });
    expect(d.defaultPly).toBe(118);
    expect(d.plies.length).toBe(119);
  });
});

// Criterion 21 and Part E of docs/plans/2026-12-14-online-help-and-three-players.spec.md: "An address with `p=3` and without `s` opens
// "Continue this game?", like a two-player link without `h`." Oracle for the plies: the P5 spec, "Continuing a position", row "Move number"
// (from 0 to the length of H; the default is the length of H, one less if that position has an outcome; a position with an outcome cannot be
// chosen) and the move limits of the spec's "The CHALLENGE" ("`moveLimit` is 300 for three players on 4 rows and 375 on 5 rows").
// Contribution: the three-player branches of `positionHasOutcome`, `choosablePlies`, `defaultStartPly`, `addressAt` and `decideContinuation`
// (the removed `players !== 2` refusals); the 4-row and 5-row limit as ON and OFF points.
describe('a position of three players (an address with p=3 and without s)', () => {
  const THREE: Variant = { jump: 'adjacent', players: 3 };
  const THREE5: Variant = { jump: 'long', players: 3, camps: 'open', rows: 5 };
  /** A physically playable game of `count` plies in turn order, from a seeded random walk (the first winner would end it earlier; the tests below would then fail on their plies). */
  function playable(count: number, variant: Variant): number[] {
    const random = seeded(4);
    const owner = initialOwners(variant);
    const moves: number[] = [];
    for (let i = 0; i < count; i++) {
      const legal = tinyLegalMoves(owner, i % variant.players, variant);
      const move = legal[Math.floor(random() * legal.length)]!;
      applyMove(owner, move);
      moves.push(move);
    }
    return moves;
  }
  const three = (count: number, variant: Variant = THREE): PositionSource => ({ moves: playable(count, variant), variant });

  it('opens the dialog: the source, every ply from 0 to the length and the length as default', () => {
    const source = three(3);
    const d = decideContinuation({ moves: source.moves, variant: THREE }, { online: false });
    expect(d.opens).toBe('dialog');
    expect(d.source).toEqual(source);
    expect(d.plies).toEqual([0, 1, 2, 3]);
    expect(d.defaultPly).toBe(3);
  });
  it('the dialog of a link with the foreign-corner, jump and house fields keeps the variant of the link', () => {
    const d = decideContinuation({ moves: playable(2, THREE5), variant: THREE5 }, { online: false });
    expect(d.opens).toBe('dialog');
    expect(d.source?.variant).toEqual(THREE5);
  });
  it('offers "Challenge a contact" while the online mode is on and nothing else, because the seatings against the engine are two-player ones', () => {
    expect(decideContinuation({ moves: [], variant: THREE }, { online: true }).options).toEqual([{ kind: 'challenge' }]);
    expect(decideContinuation({ moves: [], variant: THREE }, { online: false }).options).toEqual([]);
  });
  it('an empty history is a position too: ply 0 of 0', () => {
    const d = decideContinuation({ moves: [], variant: THREE }, { online: false });
    expect(d).toMatchObject({ opens: 'dialog', plies: [0], defaultPly: 0 });
  });
  it('a link that names its seats still continues at once, also with the online mode on', () => {
    const link = { moves: [], variant: THREE, seats: ['human', 'engine', 'engine'] as const };
    expect(decideContinuation(link, { online: true }).opens).toBe('at-once');
    expect(decideContinuation(link, { online: false }).opens).toBe('at-once');
  });
  it('the move limit is 300 plies on 4 rows: ply 299 has no outcome, ply 300 has, and the default steps back from it', () => {
    const at299 = three(299);
    const at300 = three(300);
    expect(positionHasOutcome(at299, 299)).toBe(false);
    expect(positionHasOutcome(at300, 299)).toBe(false);
    expect(positionHasOutcome(at300, 300)).toBe(true);
    expect(defaultStartPly(at299)).toBe(299);
    expect(defaultStartPly(at300)).toBe(299);
    expect(choosablePlies(at300)).toEqual(Array.from({ length: 300 }, (_, i) => i)); // 0 to 299
    expect(decideContinuation({ moves: at300.moves, variant: THREE }, { online: false }).defaultPly).toBe(299);
  });
  it('the move limit is 375 plies on 5 rows (ON and OFF point of the other board)', () => {
    const at374 = three(374, THREE5);
    const at375 = three(375, THREE5);
    expect(positionHasOutcome(at374, 374)).toBe(false);
    expect(positionHasOutcome(at375, 375)).toBe(true);
    expect(defaultStartPly(at375)).toBe(374);
  });
  it('the address of a position keeps `p=3` and the variant fields, never `s`, `h`, `l` or `r` (Part E: the address of a game of three)', () => {
    expect(addressAt({ moves: SHORT, variant: THREE }, 0)).toBe('#g=v1.&p=3');
    expect(addressAt({ moves: SHORT, variant: THREE }, 1)).toBe('#g=v1.Bjg&p=3'); // `Bjg` = the first move alone, see the header
    expect(addressAt({ moves: SHORT, variant: THREE5 }, 2)).toBe('#g=v1.BjueYA&j=long&p=3&c=open&t=5');
    expect(() => addressAt({ moves: SHORT, variant: THREE }, 3)).toThrow(RangeError);
  });
});
