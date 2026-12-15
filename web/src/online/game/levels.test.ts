/**
 * The packed levels: 2 bits each, in move order, zero-padded to whole bytes, in the wire layout of SYNC and END and in the stored `help` text
 * (docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Game messages" and "Storage of the levels").
 * Oracle: the spec's example ("the levels pack as the bits 00 10 and four zero bits": the byte 0x20) and a Python packer
 * (levels [0, 1, 2, 2, 1] -> bytes 1A 40), both outside the code under test; the sizes: 375 moves -> 94 bytes, 126 characters (the spec: "A game of 375 moves needs 126 characters").
 * Contribution: `packLevels`, `unpackLevels`, `encodeLevels`, `decodeLevels`, `levelsLength`.
 */
import { describe, expect, it } from 'vitest';
import { decodeLevels, encodeLevels, levelsLength, packLevels, unpackLevels } from './levels';
import type { StoredLevel } from './types';

describe('packLevels and unpackLevels', () => {
  it('[none, ai] packs as the byte 0x20 (the example of the spec)', () => {
    expect([...packLevels([0, 2])]).toEqual([0x20]);
    expect(unpackLevels(Uint8Array.from([0x20]), 2)).toEqual([0, 2]);
  });
  it('[none, targets, ai, ai, targets] packs as 1A 40 (Python)', () => {
    expect([...packLevels([0, 1, 2, 2, 1])]).toEqual([0x1a, 0x40]);
    expect(unpackLevels(Uint8Array.from([0x1a, 0x40]), 5)).toEqual([0, 1, 2, 2, 1]);
  });
  it('the value 3 (not recorded) packs in the same two bits', () => {
    expect([...packLevels([3, 3, 3, 3])]).toEqual([0xff]);
    expect(unpackLevels(Uint8Array.from([0xff]), 4)).toEqual([3, 3, 3, 3]);
  });
  it('no level, no byte; four levels one byte; five levels two bytes', () => {
    expect([levelsLength(0), levelsLength(1), levelsLength(4), levelsLength(5), levelsLength(375)]).toEqual([0, 1, 1, 2, 94]);
    expect(packLevels([])).toHaveLength(0);
  });
  it('a length that does not fit n, and a set padding bit, are refused', () => {
    expect(unpackLevels(Uint8Array.from([0x20]), 5)).toBeNull(); // 5 levels need 2 bytes
    expect(unpackLevels(Uint8Array.from([0x20, 0]), 2)).toBeNull(); // 2 levels need 1 byte
    expect(unpackLevels(Uint8Array.from([0x21]), 2)).toBeNull(); // the last padding bit
    expect(unpackLevels(Uint8Array.from([0x30]), 2)).not.toBeNull(); // 3 is a level, not padding
    expect(unpackLevels(Uint8Array.from([0x18, 0x01]), 5)).toBeNull(); // padding of the last byte
  });
});

describe('encodeLevels and decodeLevels (the stored text)', () => {
  it('[none, ai] is IA and [none, targets, ai, ai, targets] is GkA (base64url of 20 and 1A 40)', () => {
    expect(encodeLevels([0, 2])).toBe('IA');
    expect(encodeLevels([0, 1, 2, 2, 1])).toBe('GkA');
    expect(decodeLevels('IA', 2)).toEqual([0, 2]);
    expect(decodeLevels('GkA', 5)).toEqual([0, 1, 2, 2, 1]);
  });
  it('no level is the empty text', () => {
    expect(encodeLevels([])).toBe('');
    expect(decodeLevels('', 0)).toEqual([]);
  });
  it('375 levels need 126 characters (the spec)', () => {
    expect(encodeLevels(new Array<StoredLevel>(375).fill(2))).toHaveLength(126);
  });
  it('a text that is not canonical base64url, or that does not hold exactly n levels, is refused', () => {
    expect(decodeLevels('IA=', 2)).toBeNull();
    expect(decodeLevels('I+', 2)).toBeNull();
    expect(decodeLevels('IB', 2)).toBeNull(); // spare bits of the last character
    expect(decodeLevels('IA', 5)).toBeNull();
    expect(decodeLevels('GkA', 2)).toBeNull();
    expect(decodeLevels('IA', 1)).toBeNull(); // 1 level in one byte 0x20: the bits after the first level are padding and not zero
  });
});
