/**
 * The packed levels of a history: 2 bits each, in move order, zero-padded to whole bytes. The wire layout of SYNC and END, and the text of
 * the stored `help` field (base64url of those bytes).
 *
 * Origin: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Game messages" (the levels of SYNC) and "Storage of the levels".
 * Rationale: one layout for the wire and the store needs one packer and one parser.
 * Limits: the parsers check the form (length, zero padding), not whether a level fits its ply; `3` "not recorded" is a form-valid level.
 */
import { base64urlDecode, base64urlEncode } from '../../game/base64url';
import type { StoredLevel } from './types.ts';

/** The bytes that hold `n` levels. */
export const levelsLength = (n: number): number => Math.ceil(n / 4);

export function packLevels(levels: readonly number[]): number[] {
  const out = new Array<number>(levelsLength(levels.length)).fill(0);
  levels.forEach((l, i) => {
    out[i >> 2]! |= (l & 3) << (6 - 2 * (i & 3));
  });
  return out;
}

/** The `n` levels in `b`, or null when the length is wrong or a padding bit is set. */
export function unpackLevels(b: Uint8Array, n: number): StoredLevel[] | null {
  if (b.length !== levelsLength(n)) return null;
  const out: StoredLevel[] = [];
  for (let i = 0; i < n; i++) out.push(((b[i >> 2]! >> (6 - 2 * (i & 3))) & 3) as StoredLevel);
  for (let i = n; i < b.length * 4; i++) if (((b[i >> 2]! >> (6 - 2 * (i & 3))) & 3) !== 0) return null;
  return out;
}

export const encodeLevels = (levels: readonly number[]): string => base64urlEncode(Uint8Array.from(packLevels(levels)));

/** The `n` levels of a stored text, or null when it is not canonical base64url, has the wrong length or has a padding bit set. */
export function decodeLevels(text: string, n: number): StoredLevel[] | null {
  const bytes = base64urlDecode(text);
  return bytes === null ? null : unpackLevels(bytes, n);
}
