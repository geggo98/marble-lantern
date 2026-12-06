/** Byte helpers. No `Buffer`, no `atob`: the module must run in every browser and in a Worker (spec "Module boundaries"). */
import { fail } from './errors.ts';

export type Bytes = Uint8Array;

const ENC = new TextEncoder();

export function ascii(text: string): Bytes {
  return ENC.encode(text);
}

export function concat(...parts: Bytes[]): Bytes {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function u8(n: number): Bytes {
  if (!Number.isInteger(n) || n < 0 || n > 0xff) throw new RangeError('u8 out of range');
  return Uint8Array.of(n);
}

export function u16(n: number): Bytes {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new RangeError('u16 out of range');
  return Uint8Array.of(n >>> 8, n & 0xff);
}

export function u32(n: number): Bytes {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError('u32 out of range');
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}

export function u64(n: number | bigint): Bytes {
  const v = BigInt(n);
  if (v < 0n || v > 0xffffffffffffffffn) throw new RangeError('u64 out of range');
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, v);
  return out;
}

/** `be64`: eight bytes as an unsigned big-endian integer, without loss (ADR "Conventions"). */
export function be64(x: Bytes, offset = 0): bigint {
  return new DataView(x.buffer, x.byteOffset + offset, 8).getBigUint64(0);
}

export function readU32(x: Bytes, offset: number): number {
  return new DataView(x.buffer, x.byteOffset + offset, 4).getUint32(0);
}

/** Bytewise comparison, for public values only (fingerprints, commitments, sorting). MACs go through `macVerify`. */
export function compareBytes(a: Bytes, b: Bytes): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = a[i]! - b[i]!;
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

export function equalBytes(a: Bytes, b: Bytes): boolean {
  return a.length === b.length && compareBytes(a, b) === 0;
}

/** Best-effort zeroisation (ADR "Conventions": JavaScript gives no guarantee). */
export function zeroize(...arrays: (Bytes | undefined | null)[]): void {
  for (const a of arrays) a?.fill(0);
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const INDEX = new Int8Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) INDEX[ALPHABET.charCodeAt(i)] = i;

/** base64url, RFC 4648 section 5, without padding. */
export function b64urlEncode(bytes: Bytes): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += ALPHABET[n >>> 18]! + ALPHABET[(n >>> 12) & 63]! + ALPHABET[(n >>> 6) & 63]! + ALPHABET[n & 63]!;
  }
  if (i + 1 === bytes.length) {
    const n = bytes[i]! << 16;
    out += ALPHABET[n >>> 18]! + ALPHABET[(n >>> 12) & 63]!;
  } else if (i + 2 === bytes.length) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += ALPHABET[n >>> 18]! + ALPHABET[(n >>> 12) & 63]! + ALPHABET[(n >>> 6) & 63]!;
  }
  return out;
}

/** Strict base64url decoder: only the 64 characters of the alphabet, no padding, and the encoding must be canonical (unused bits zero). */
export function b64urlDecodeStrict(text: string): Bytes {
  const len = text.length;
  if (len % 4 === 1) fail();
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    const v = c < 128 ? INDEX[c]! : -1;
    if (v < 0) fail();
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >>> bits) & 0xff;
      acc &= (1 << bits) - 1;
    }
  }
  if (acc !== 0) fail(); // unused trailing bits must be zero: canonical form
  return out;
}

/** BufferSource view for WebCrypto (TypeScript 6 distinguishes ArrayBuffer-backed arrays). */
export function bs(x: Bytes): BufferSource {
  return x as unknown as BufferSource;
}
