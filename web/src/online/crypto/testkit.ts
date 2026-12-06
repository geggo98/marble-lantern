/** Helpers for the tests of this directory. Not part of the package API; the static check of criterion 40 skips it like the tests. */
import { equalBytes, type Bytes } from './bytes.ts';

export function hex(text: string | undefined | null): Bytes {
  const s = (text ?? '').replace(/\s+/g, '');
  if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) throw new Error('bad hex in test fixture');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}

export function toHex(b: Bytes): string {
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
}

export function b64(text: string): Bytes {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function filled(n: number, v: number): Bytes {
  return new Uint8Array(n).fill(v);
}

/** Deterministic byte pattern of a given length: `(seed + i) mod 256`. Only for inputs whose value does not matter. */
export function pattern(n: number, seed = 0): Bytes {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (seed + i) & 0xff;
  return out;
}

export const same = equalBytes;

/** Flip one bit of a copy. */
export function flipBit(b: Bytes, byte: number, bit = 0): Bytes {
  const c = Uint8Array.from(b);
  c[byte] = c[byte]! ^ (1 << bit);
  return c;
}

import { generateIdentityDerand, type Identity } from './identity.ts';

/** A deterministic identity: the three random inputs are patterns that differ per `n`. Public key generation costs a few ms. */
export function testIdentity(n: number): Identity {
  return generateIdentityDerand({ mldsaSeed: pattern(32, 10 * n + 1), edSK: pattern(57, 10 * n + 2), installSecret: pattern(32, 10 * n + 3) });
}

/** Assert that a promise or function fails with the opaque error and nothing else. */
export async function expectOpaque(run: () => unknown): Promise<void> {
  let caught: unknown;
  try {
    await run();
  } catch (e) {
    caught = e;
  }
  const { OnlineCryptoError } = await import('./errors.ts');
  if (!(caught instanceof OnlineCryptoError)) throw new Error(`expected OnlineCryptoError, got ${String(caught)}`);
  if (caught.message !== 'online crypto failure') throw new Error('message differs');
  if ('cause' in caught) throw new Error('error has a cause');
  if (Object.keys(caught).length !== 0) throw new Error('error has own enumerable properties');
}

// ------------------------------------------------------------------ independent oracles written from the ADR (node:crypto)

import { createCipheriv, createHash, createHmac, hkdfSync } from 'node:crypto';
import { concat as cat } from './bytes.ts';

const ORACLE_PREFIX = new TextEncoder().encode('marble-lantern/online/v1/');
/** ADR "Conventions": `Info(label, ctx, L) = u16(L) ‖ u8(25 + len(label)) ‖ PREFIX ‖ label ‖ u8(len(ctx)) ‖ ctx`. */
export function oracleInfo(label: string, ctx: Bytes, L: number): Bytes {
  const l = new TextEncoder().encode(label);
  return cat(Uint8Array.of(L >> 8, L & 255), Uint8Array.of(25 + l.length), ORACLE_PREFIX, l, Uint8Array.of(ctx.length), ctx);
}
/** HKDF-SHA-512 of node:crypto with the ADR's info. */
export const oracleKdf = (ikm: Bytes, salt: Bytes, label: string, ctx: Bytes, L: number): Bytes => new Uint8Array(hkdfSync('sha512', ikm, salt, oracleInfo(label, ctx, L), L));
export const oracleSha512 = (...parts: Bytes[]): Bytes => new Uint8Array(createHash('sha512').update(cat(...parts)).digest());
export const oracleSha256 = (b: Bytes): Bytes => new Uint8Array(createHash('sha256').update(b).digest());
export const oracleHmac = (k: Bytes, m: Bytes): Bytes => new Uint8Array(createHmac('sha512', k).update(m).digest());
export const ORACLE_PREFIX_BYTES = ORACLE_PREFIX;

/** ADR "Conventions": `header ‖ salt ‖ AEAD(KDF(root, salt, label, ctx, 32), 0^12, body, header ‖ salt ‖ extraAad)`, built with node:crypto. */
export function oracleSeal(root: Bytes, label: string, ctx: Bytes, header: Bytes, extraAad: Bytes, body: Bytes, salt: Bytes): Bytes {
  const key = oracleKdf(root, salt, label, ctx, 32);
  const c = createCipheriv('aes-256-gcm', key, new Uint8Array(12));
  c.setAAD(cat(header, salt, extraAad));
  const ct = Buffer.concat([c.update(body), c.final()]);
  return cat(header, salt, new Uint8Array(ct), new Uint8Array(c.getAuthTag()));
}
