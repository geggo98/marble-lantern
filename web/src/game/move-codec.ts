// The compact move encoding: 14 bits per move, the 7 bits of `from` and then the 7 bits of `to`, one big-endian bit stream,
// zero bits pad it to whole bytes. It is the payload of the game URL before base64url and the move list of the online
// game messages (docs/plans/2026-12-10-online-game.spec.md, "Packed moves").
// Rationale: one codec for the URL and the network keeps both byte layouts the same.
// Limits: `unpackMoves` is strict (exact length, cells 0 to 120, zero padding) and throws RangeError; it does not check legality.
import { CELL_COUNT } from '../board/cells';
import { makeMove, moveFrom, moveTo } from '../engines/engine';

export const BITS_PER_MOVE = 14;

/** The bytes needed for `count` moves. */
export const packedLength = (count: number): number => Math.ceil((count * BITS_PER_MOVE) / 8);

export function packMoves(moves: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(packedLength(moves.length));
  let bit = 0;
  for (const move of moves) {
    const value = (moveFrom(move) << 7) | moveTo(move);
    for (let i = BITS_PER_MOVE - 1; i >= 0; i--, bit++) {
      if ((value >>> i) & 1) bytes[bit >>> 3]! |= 0x80 >>> (bit & 7);
    }
  }
  return bytes;
}

/** The `count` moves in `bytes`; throws RangeError for a wrong length, a cell above 120 or a padding bit that is set. */
export function unpackMoves(bytes: Uint8Array, count: number): number[] {
  if (bytes.length !== packedLength(count)) throw new RangeError(`${bytes.length} bytes do not hold ${count} moves`);
  const moves: number[] = [];
  let bit = 0;
  for (let n = 0; n < count; n++) {
    let value = 0;
    for (let i = 0; i < BITS_PER_MOVE; i++, bit++) value = (value << 1) | ((bytes[bit >>> 3]! >>> (7 - (bit & 7))) & 1);
    const from = value >>> 7;
    const to = value & 127;
    if (from >= CELL_COUNT || to >= CELL_COUNT) throw new RangeError(`move ${n + 1} names a cell above ${CELL_COUNT - 1}`);
    moves.push(makeMove(from, to));
  }
  for (; bit < bytes.length * 8; bit++) {
    if ((bytes[bit >>> 3]! >>> (7 - (bit & 7))) & 1) throw new RangeError('padding bits are not zero');
  }
  return moves;
}
