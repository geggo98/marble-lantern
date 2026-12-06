/**
 * Hashes, HKDF, HMAC and AES-256-GCM (ADR 0006, "Conventions" and "Primitives").
 *
 * Origin: ADR 0006, "Conventions": `H` = SHA-512, `KDF` = HKDF-SHA-512, `MAC` = HMAC-SHA-512,
 * `AEAD` = AES-256-GCM, the `Info` encoding and the PREFIX string.
 * Rationale: HKDF, HMAC and AES-GCM run in the browser's native code (WebCrypto); the hashes come from noble
 * because WebCrypto lacks SHA-512/256 and SHA-3.
 * Limits: `globalThis.crypto.subtle` is read at call time, so a test can spy on `verify`.
 */
import { sha256 as nobleSha256, sha512 as nobleSha512, sha512_256 as nobleSha512_256 } from '@noble/hashes/sha2.js';
import { sha3_256 as nobleSha3_256, shake256 as nobleShake256 } from '@noble/hashes/sha3.js';
import { ascii, bs, concat, u16, u8, type Bytes } from './bytes.ts';
import { fail } from './errors.ts';

/** `PREFIX`: the 25-byte ASCII string of the ADR. */
export const PREFIX: Bytes = ascii('marble-lantern/online/v1/');

export const sha512 = (m: Bytes): Bytes => nobleSha512(m);
export const sha512_256 = (m: Bytes): Bytes => nobleSha512_256(m);
export const sha256 = (m: Bytes): Bytes => nobleSha256(m);
export const sha3_256 = (m: Bytes): Bytes => nobleSha3_256(m);
export const shake256 = (m: Bytes, outLen: number): Bytes => nobleShake256(m, { dkLen: outLen });

/** `H(x)` of the ADR. */
export const H = sha512;

/** `Info(label, ctx, L) = u16(L) ‖ u8(25 + len(label)) ‖ PREFIX ‖ label ‖ u8(len(ctx)) ‖ ctx`. */
export function info(label: string, ctx: Bytes, length: number): Bytes {
  const l = ascii(label);
  if (l.length > 230) throw new RangeError('label longer than 230 bytes');
  if (ctx.length > 255) throw new RangeError('ctx longer than 255 bytes');
  return concat(u16(length), u8(25 + l.length), PREFIX, l, u8(ctx.length), ctx);
}

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

/** HKDF-SHA-512 (RFC 5869) with raw `info`. An empty salt is the empty byte string. */
export async function hkdfRaw(ikm: Bytes, salt: Bytes, infoBytes: Bytes, length: number): Promise<Bytes> {
  if (!Number.isInteger(length) || length < 1 || length > 255 * 64) throw new RangeError('HKDF length out of range');
  const key = await subtle().importKey('raw', bs(ikm), 'HKDF', false, ['deriveBits']);
  const bits = await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-512', salt: bs(salt), info: bs(infoBytes) }, key, length * 8);
  return new Uint8Array(bits);
}

/** `KDF(ikm, salt, label, ctx, L)` of the ADR. */
export function kdf(ikm: Bytes, salt: Bytes, label: string, ctx: Bytes, length: number): Promise<Bytes> {
  return hkdfRaw(ikm, salt, info(label, ctx, length), length);
}

async function hmacKey(k: Bytes, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return subtle().importKey('raw', bs(k), { name: 'HMAC', hash: 'SHA-512' }, false, [usage]);
}

/** `MAC(k, m)`: HMAC-SHA-512, 64 bytes. */
export async function mac(k: Bytes, m: Bytes): Promise<Bytes> {
  return new Uint8Array(await subtle().sign('HMAC', await hmacKey(k, 'sign'), bs(m)));
}

/** MAC check. Always `crypto.subtle.verify`; no byte comparison in JavaScript (ADR "Conventions"). */
export async function macVerify(k: Bytes, tag: Bytes, m: Bytes): Promise<boolean> {
  return subtle().verify('HMAC', await hmacKey(k, 'verify'), bs(tag), bs(m));
}

async function aesKey(key: Bytes, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  if (key.length !== 32) throw new RangeError('AES key must be 32 bytes');
  return subtle().importKey('raw', bs(key), 'AES-GCM', false, [usage]);
}

/** `AEAD(k, n, p, a)`: AES-256-GCM, 12-byte nonce, 16-byte tag appended. */
export async function aeadSeal(key: Bytes, nonce: Bytes, plaintext: Bytes, aad: Bytes): Promise<Bytes> {
  if (nonce.length !== 12) throw new RangeError('nonce must be 12 bytes');
  const out = await subtle().encrypt({ name: 'AES-GCM', iv: bs(nonce), additionalData: bs(aad), tagLength: 128 }, await aesKey(key, 'encrypt'), bs(plaintext));
  return new Uint8Array(out);
}

/** Opens `ciphertext ‖ tag`. Fails with the opaque error on any mismatch. */
export async function aeadOpen(key: Bytes, nonce: Bytes, ciphertext: Bytes, aad: Bytes): Promise<Bytes> {
  if (nonce.length !== 12) throw new RangeError('nonce must be 12 bytes');
  try {
    const out = await subtle().decrypt({ name: 'AES-GCM', iv: bs(nonce), additionalData: bs(aad), tagLength: 128 }, await aesKey(key, 'decrypt'), bs(ciphertext));
    return new Uint8Array(out);
  } catch {
    return fail();
  }
}
