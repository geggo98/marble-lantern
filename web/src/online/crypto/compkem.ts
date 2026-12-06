/**
 * Composite ML-KEM `id-MLKEM1024-X448-SHA3-256` (draft-ietf-lamps-pq-composite-kem-24), assembled from noble's
 * ML-KEM-1024, X448 and SHA3-256, never from noble's `hybrid.js` (ADR 0006, D2).
 *
 * Origin: ek = mlkemEK ‖ x448PK; dk = mlkemSeed(64) ‖ x448SK(56); ct = mlkemCT ‖ E;
 * ss = SHA3-256(mlkemSS ‖ tradSS ‖ E ‖ x448PK ‖ "MLKEM1024-X448").
 * Rationale: the draft's vector covers key generation and decapsulation; the assembly of `EncapsDerand` is
 * checked by layer C alone.
 * Limits: noble rejects an invalid ML-KEM encapsulation key (FIPS 203 section 7.2) and low-order X448 points
 * by throwing; every caller maps that to a protocol failure.
 */
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { x448 } from '@noble/curves/ed448.js';
import { ascii, concat, type Bytes } from './bytes.ts';
import { random } from './random.ts';
import { sha3_256 } from './primitives.ts';

export const COMPKEM_EK = 1624;
export const COMPKEM_DK = 120;
export const COMPKEM_CT = 1624;
const MLKEM_EK = 1568;
const MLKEM_CT = 1568;
const LABEL = ascii('MLKEM1024-X448');

/** `KeyGen(seed120)`: the seed is the private key (`dk`) of the draft. */
export function compKemKeyGen(seed: Bytes): { ek: Bytes; dk: Bytes } {
  if (seed.length !== COMPKEM_DK) throw new RangeError('composite KEM seed must be 120 bytes');
  const { publicKey } = ml_kem1024.keygen(seed.subarray(0, 64));
  return { ek: concat(publicKey, x448.getPublicKey(seed.subarray(64))), dk: Uint8Array.from(seed) };
}

/** `EncapsDerand(ek, m32, e56)`: `m` is the FIPS 203 message, `e` the X448 ephemeral secret. */
export function compEncapsDerand(ek: Bytes, m: Bytes, e: Bytes): { ct: Bytes; ss: Bytes } {
  if (ek.length !== COMPKEM_EK) throw new RangeError('composite encapsulation key must be 1,624 bytes');
  if (m.length !== 32) throw new RangeError('m must be 32 bytes');
  if (e.length !== 56) throw new RangeError('e must be 56 bytes');
  const mlkemEk = ek.subarray(0, MLKEM_EK);
  const x448Pk = ek.subarray(MLKEM_EK);
  const { cipherText, sharedSecret } = ml_kem1024.encapsulate(mlkemEk, m);
  const E = x448.getPublicKey(e);
  const tradSS = x448.getSharedSecret(e, x448Pk); // throws on a low-order point and on an all-zero secret
  return { ct: concat(cipherText, E), ss: sha3_256(concat(sharedSecret, tradSS, E, x448Pk, LABEL)) };
}

/** Production wrapper: `Encaps(ek) = EncapsDerand(ek, random(32), random(56))`. */
export function compEncaps(ek: Bytes): { ct: Bytes; ss: Bytes } {
  return compEncapsDerand(ek, random(32), random(56));
}

export function compDecaps(dk: Bytes, ct: Bytes): Bytes {
  if (dk.length !== COMPKEM_DK) throw new RangeError('composite decapsulation key must be 120 bytes');
  if (ct.length !== COMPKEM_CT) throw new Error('bad ciphertext length');
  const { secretKey } = ml_kem1024.keygen(dk.subarray(0, 64));
  const mlkemSS = ml_kem1024.decapsulate(ct.subarray(0, MLKEM_CT), secretKey);
  const x448Sk = dk.subarray(64);
  const x448Pk = x448.getPublicKey(x448Sk);
  const E = ct.subarray(MLKEM_CT);
  const tradSS = x448.getSharedSecret(x448Sk, E);
  return sha3_256(concat(mlkemSS, tradSS, E, x448Pk, LABEL));
}
