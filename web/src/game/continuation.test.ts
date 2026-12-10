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
  it('refuses a game of three players', () => {
    expect(() => continueFrom({ moves: [], variant: { jump: 'adjacent', players: 3 } }, 0, { kind: 'hot-seat' })).toThrow(RangeError);
    expect(() => addressAt({ moves: [], variant: { jump: 'adjacent', players: 3 } }, 0)).toThrow(RangeError);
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
