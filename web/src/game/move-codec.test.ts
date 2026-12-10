// packMoves / unpackMoves (spec "Packed moves"; criterion 5). The vectors come from the spec's SYNC example,
// derived by hand: the moves 1->2 and 120->0 pack to the bits 0000001 0000010 1111000 0000000 + 4 padding bits.
import { describe, expect, it } from 'vitest';
import { makeMove } from '../engines/engine';
import { packMoves, unpackMoves } from './move-codec';

describe('move-codec', () => {
  it('packs the SYNC example of the spec to 02 0B C0 00', () => {
    expect(Array.from(packMoves([makeMove(1, 2), makeMove(120, 0)]))).toEqual([0x02, 0x0b, 0xc0, 0x00]);
  });

  it('unpacks the example back, given the count', () => {
    expect(unpackMoves(Uint8Array.from([0x02, 0x0b, 0xc0, 0x00]), 2)).toEqual([makeMove(1, 2), makeMove(120, 0)]);
  });

  it('packs no move to no bytes, and 250 moves to ceil(14*250/8) = 438 bytes', () => {
    expect(packMoves([])).toHaveLength(0);
    expect(packMoves(Array.from({ length: 250 }, (_, i) => makeMove(i % 121, (i + 1) % 121)))).toHaveLength(438);
  });

  it('rejects bytes of another length than the count needs (one short, one long)', () => {
    expect(() => unpackMoves(Uint8Array.from([0x02, 0x0b, 0xc0]), 2)).toThrow(RangeError);
    expect(() => unpackMoves(Uint8Array.from([0x02, 0x0b, 0xc0, 0x00, 0x00]), 2)).toThrow(RangeError);
  });

  it('rejects a cell of 121 (from and to) and non-zero padding bits', () => {
    expect(() => unpackMoves(packRaw((121 << 7) | 0), 1)).toThrow(RangeError);
    expect(() => unpackMoves(packRaw((0 << 7) | 121), 1)).toThrow(RangeError);
    expect(() => unpackMoves(Uint8Array.from([0x00, 0x00, 0x01]), 1)).toThrow(RangeError); // padding bit set
    expect(unpackMoves(packRaw((120 << 7) | 120), 1)).toEqual([makeMove(120, 120)]); // 120 is the ON point
  });

  it('round-trips generated move lists', () => {
    for (let n = 0; n < 40; n++) {
      const moves = Array.from({ length: n }, (_, i) => makeMove((i * 37) % 121, (i * 53 + 7) % 121));
      expect(unpackMoves(packMoves(moves), n)).toEqual(moves);
    }
  });
});

/** One 14-bit value into two bytes, left aligned, written by hand. */
function packRaw(value14: number): Uint8Array {
  const v = value14 << 2; // 14 bits left aligned in 16
  return Uint8Array.from([(v >> 8) & 255, v & 255]);
}
