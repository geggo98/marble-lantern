/**
 * `seal` and `openSealed`: the only functions that encrypt a blob under a salted key (ADR 0006, "Conventions", D3).
 *
 * Origin: `seal(root, label, ctx, header, extraAad, body)` draws `salt = random(32)`, derives
 * `k = KDF(root, salt, label, ctx, 32)` and returns `header ‖ salt ‖ AEAD(k, 00 × 12, body, header ‖ salt ‖ extraAad)`.
 * Rationale: every AES-GCM key used with the all-zero nonce must be fresh for exactly one message; the salt makes it so.
 * Limits: `seal` accepts no salt and no key and caches nothing. `sealDerand` is for tests and the generator only.
 */
import { concat, type Bytes } from './bytes.ts';
import { fail } from './errors.ts';
import { aeadOpen, aeadSeal, kdf } from './primitives.ts';
import { random } from './random.ts';

const ZERO_NONCE = new Uint8Array(12);
export const SEAL_OVERHEAD = 34 + 16;

export async function sealDerand(root: Bytes, label: string, ctx: Bytes, header: Bytes, extraAad: Bytes, body: Bytes, salt: Bytes): Promise<Bytes> {
  if (salt.length !== 32) throw new RangeError('salt must be 32 bytes');
  if (header.length !== 2) throw new RangeError('header must be 2 bytes');
  const k = await kdf(root, salt, label, ctx, 32);
  const head = concat(header, salt);
  const out = concat(head, await aeadSeal(k, ZERO_NONCE, body, concat(head, extraAad)));
  k.fill(0);
  return out;
}

/** Production wrapper: the salt is drawn here, by this function. */
export function seal(root: Bytes, label: string, ctx: Bytes, header: Bytes, extraAad: Bytes, body: Bytes): Promise<Bytes> {
  return sealDerand(root, label, ctx, header, extraAad, body, random(32));
}

/** Opens a blob. The caller checks the 2-byte header value; it is authenticated as part of the AAD. */
export async function openSealed(root: Bytes, label: string, ctx: Bytes, extraAad: Bytes, blob: Bytes): Promise<{ header: Bytes; body: Bytes }> {
  if (blob.length < SEAL_OVERHEAD) fail();
  const head = blob.subarray(0, 34);
  const k = await kdf(root, blob.subarray(2, 34), label, ctx, 32);
  try {
    const body = await aeadOpen(k, ZERO_NONCE, blob.subarray(34), concat(head, extraAad));
    return { header: blob.slice(0, 2), body };
  } finally {
    k.fill(0);
  }
}
