/**
 * Presence: pair context, tokens, padding tokens, connection IDs and the subscription set
 * (spec criteria 20 (structure), 33; ADR "Pair keys and presence tokens").
 * Expected values: tokens come from Node.js HKDF (independent of WebCrypto's HKDF in the module) fed with `Info` bytes that this file
 * builds by the formula of the ADR; the set sizes and the window instants are the ADR's examples.
 *
 * Coverage contribution: closes the branches of presence.ts (window edges on both sides of midnight, padding, empty set, sorting).
 */
import { hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ascii, compareBytes, concat, u16, u32, type Bytes } from './bytes.ts';
import { connectionId, pairContext, paddingToken, presenceToken, subscriptionSet, utcDay } from './presence.ts';
import { flipBit, pattern, same, testIdentity, toHex } from './testkit.ts';

const PREFIX = ascii('marble-lantern/online/v1/');
/** Info(label, ctx, L) written out again from the ADR formula: u16(L) ‖ u8(25 + len(label)) ‖ PREFIX ‖ label ‖ u8(len(ctx)) ‖ ctx. */
function infoByAdr(label: string, ctx: Bytes, L: number): Bytes {
  return concat(u16(L), Uint8Array.of(25 + label.length), PREFIX, ascii(label), Uint8Array.of(ctx.length), ctx);
}
const hkdf = (ikm: Bytes, label: string, ctx: Bytes, L: number): Bytes => new Uint8Array(hkdfSync('sha512', ikm, new Uint8Array(0), infoByAdr(label, ctx, L), L));

const idA = testIdentity(1);
const idB = testIdentity(2);
const secret = pattern(32, 50);
const ctx = pairContext(idA.fp, idB.fp);
const at = (h: number, m: number, s: number, ms: number, day = 20793) => day * 86_400_000 + ((h * 60 + m) * 60 + s) * 1000 + ms;

describe('pair context and tokens', () => {
  it('pairContext is min ‖ max, bytewise, and the same for both roles (criterion 33)', () => {
    const lo = compareBytes(idA.fp, idB.fp) < 0 ? idA.fp : idB.fp;
    const hi = lo === idA.fp ? idB.fp : idA.fp;
    expect(toHex(pairContext(idA.fp, idB.fp))).toBe(toHex(concat(lo, hi)));
    expect(toHex(pairContext(idB.fp, idA.fp))).toBe(toHex(concat(lo, hi)));
    expect(ctx.length).toBe(64);
  });
  it('pairContext is bytewise, not by length or by an unsigned-vs-signed mix-up: 0x80.. sorts after 0x7f..', () => {
    const a = new Uint8Array(32).fill(0x80);
    const b = new Uint8Array(32).fill(0x7f);
    expect(toHex(pairContext(a, b))).toBe(toHex(concat(b, a)));
  });
  it('token(d) = HKDF-SHA-512(pairSecret, "", Info("presence", pairCtx ‖ u32(d), 16), 16) with Node.js as the second HKDF', async () => {
    for (const d of [0, 1, 20793, 0xffffffff]) expect(toHex(await presenceToken(secret, ctx, d))).toBe(toHex(hkdf(secret, 'presence', concat(ctx, u32(d)), 16)));
  });
  it('padding token and connection ID follow the ADR formulas', async () => {
    const inst = idA.installSecret;
    expect(toHex(await paddingToken(inst, 20793, 3))).toBe(toHex(hkdf(inst, 'presence padding', concat(u32(20793), u16(3)), 16)));
    expect(toHex(await connectionId(inst, 20793))).toBe(toHex(hkdf(inst, 'connection id', u32(20793), 16)));
  });
  it('equal tokens on both sides of a pair; different tokens for other days, other pairs and other secrets', async () => {
    const aSide = await presenceToken(secret, pairContext(idA.fp, idB.fp), 20793);
    const bSide = await presenceToken(secret, pairContext(idB.fp, idA.fp), 20793);
    expect(same(aSide, bSide)).toBe(true);
    expect(aSide.length).toBe(16);
    expect(same(aSide, await presenceToken(secret, ctx, 20794))).toBe(false);
    expect(same(aSide, await presenceToken(secret, ctx, 20792))).toBe(false);
    expect(same(aSide, await presenceToken(secret, pairContext(idA.fp, testIdentity(3).fp), 20793))).toBe(false);
    expect(same(aSide, await presenceToken(flipBit(secret, 0), ctx, 20793))).toBe(false);
  });
  it('connection IDs of two days differ, are 16 bytes, and differ from padding tokens', async () => {
    const a = await connectionId(idA.installSecret, 20793);
    const b = await connectionId(idA.installSecret, 20794);
    expect(a.length).toBe(16);
    expect(same(a, b)).toBe(false);
    expect(same(a, await paddingToken(idA.installSecret, 20793, 0))).toBe(false);
  });
  it('caller errors: wrong-length secrets are RangeError', () => {
    expect(() => presenceToken(secret.subarray(1), ctx, 1)).toThrow(RangeError);
    expect(() => presenceToken(secret, ctx.subarray(1), 1)).toThrow(RangeError);
    expect(() => paddingToken(secret.subarray(1), 1, 1)).toThrow(RangeError);
    expect(() => connectionId(secret.subarray(1), 1)).toThrow(RangeError);
    expect(() => pairContext(idA.fp.subarray(1), idB.fp)).toThrow(RangeError);
  });
});

/** n contacts with distinct pair secrets. */
function contacts(n: number): { pairSecret: Bytes; pairCtx: Bytes }[] {
  return Array.from({ length: n }, (_, i) => ({ pairSecret: pattern(32, 3 * i + 1), pairCtx: pairContext(idA.fp, testIdentity(10 + (i % 3)).fp) }));
}
// Distinct pairCtx values are not needed for the set arithmetic; pair secrets differ, so the tokens differ.

describe('criterion 33: subscription sets (ADR "Subscription")', () => {
  const self = { installSecret: idA.installSecret };
  const sizes: [number, number, number][] = [[1, 8, 16], [7, 8, 16], [8, 8, 16], [9, 16, 32], [100, 104, 208]];
  it.each(sizes)('n = %i contacts gives %i tokens, and %i inside the midnight window', async (n, normal, window) => {
    const cs = contacts(n);
    expect((await subscriptionSet(self, cs, at(12, 0, 0, 0), false)).length).toBe(normal);
    expect((await subscriptionSet(self, cs, at(23, 50, 0, 0), false)).length).toBe(window);
    expect((await subscriptionSet(self, cs, at(0, 9, 59, 999), false)).length).toBe(window);
  });
  it('window edges: 23:49:59.999 one day, 23:50:00.000 two days, 00:09:59.999 two days, 00:10:00.000 one day', async () => {
    const cs = contacts(8);
    expect((await subscriptionSet(self, cs, at(23, 49, 59, 999), false)).length).toBe(8);
    expect((await subscriptionSet(self, cs, at(23, 50, 0, 0), false)).length).toBe(16);
    expect((await subscriptionSet(self, cs, at(0, 9, 59, 999), false)).length).toBe(16);
    expect((await subscriptionSet(self, cs, at(0, 10, 0, 0), false)).length).toBe(8);
  });
  it('the set at 23:50:00.000 holds the tokens of days d and d + 1 for every contact (and only those, for n = 8)', async () => {
    const cs = contacts(8);
    const got = (await subscriptionSet(self, cs, at(23, 50, 0, 0), false)).map(toHex).sort();
    const want: string[] = [];
    for (const c of cs) for (const d of [20793, 20794]) want.push(toHex(await presenceToken(c.pairSecret, c.pairCtx, d)));
    expect(got).toEqual(want.sort());
  });
  it('at 00:09:59.999 the set holds days d and d - 1', async () => {
    const cs = contacts(8);
    const got = (await subscriptionSet(self, cs, at(0, 9, 59, 999), false)).map(toHex).sort();
    const want: string[] = [];
    for (const c of cs) for (const d of [20793, 20792]) want.push(toHex(await presenceToken(c.pairSecret, c.pairCtx, d)));
    expect(got).toEqual(want.sort());
  });
  it('padding slots j = 0 .. k-1 appear with the same window rule: n = 7 gives one padding slot', async () => {
    const cs = contacts(7);
    const got = (await subscriptionSet(self, cs, at(12, 0, 0, 0), false)).map(toHex);
    expect(got).toContain(toHex(await paddingToken(idA.installSecret, 20793, 0)));
    expect(got).not.toContain(toHex(await paddingToken(idA.installSecret, 20793, 1)));
    const inWindow = (await subscriptionSet(self, cs, at(23, 55, 0, 0), false)).map(toHex);
    expect(inWindow).toContain(toHex(await paddingToken(idA.installSecret, 20793, 0)));
    expect(inWindow).toContain(toHex(await paddingToken(idA.installSecret, 20794, 0)));
  });
  it('n = 100: four padding slots, all present, none beyond', async () => {
    const cs = contacts(100);
    const got = (await subscriptionSet(self, cs, at(12, 0, 0, 0), false)).map(toHex);
    for (let j = 0; j < 4; j++) expect(got).toContain(toHex(await paddingToken(idA.installSecret, 20793, j)));
    expect(got).not.toContain(toHex(await paddingToken(idA.installSecret, 20793, 4)));
  });
  it.each([8, 100])('n = %i: the set is equal at 23:59:59.999 and at 00:00:00.000 (nothing changes at midnight)', async (n) => {
    const cs = contacts(n);
    const before = (await subscriptionSet(self, cs, at(23, 59, 59, 999), false)).map(toHex);
    const after = (await subscriptionSet(self, cs, at(0, 0, 0, 0, 20794), false)).map(toHex);
    expect(after).toEqual(before);
    expect(before.length % 8).toBe(0);
  });
  it('the set is sorted bytewise ascending and has no duplicates for these inputs', async () => {
    const set = await subscriptionSet(self, contacts(100), at(23, 55, 0, 0), false);
    for (let i = 1; i < set.length; i++) expect(compareBytes(set[i - 1]!, set[i]!)).toBeLessThan(0);
  });
  it('empty for n = 0 and for "appear offline"', async () => {
    expect(await subscriptionSet(self, [], at(12, 0, 0, 0), false)).toEqual([]);
    expect(await subscriptionSet(self, contacts(8), at(12, 0, 0, 0), true)).toEqual([]);
    expect(await subscriptionSet(self, contacts(100), at(23, 55, 0, 0), true)).toEqual([]);
  });
  it('rejects an unsafe time (caller error)', async () => {
    await expect(subscriptionSet(self, contacts(1), -1, false)).rejects.toThrow(RangeError);
  });
  it('utcDay and the window agree at day 0 (day - 1 would be -1: the u32 encoder rejects it, a caller error)', async () => {
    await expect(subscriptionSet(self, contacts(1), 0, false)).rejects.toThrow(RangeError);
    expect(utcDay(0)).toBe(0);
  });
});
