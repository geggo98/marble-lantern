/**
 * Composite ML-DSA `id-MLDSA87-Ed448-SHAKE256` (RFC 10073), assembled from noble parts (ADR 0006, D1).
 *
 * Origin: RFC 10073: M' = Prefix ‖ Label ‖ len(ctx) ‖ ctx ‖ SHAKE256(M, 64); ML-DSA-87 signs M' with context = Label,
 * pure Ed448 (empty context) signs M'; signature = mldsaSig ‖ tradSig; valid only if both parts verify.
 * Rationale: the prefix and the label make a stripped part useless as a stand-alone signature.
 * Limits: noble does not run in constant time. `compVerify` never throws and returns false for malformed input.
 */
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { ed448 } from '@noble/curves/ed448.js';
import { ascii, concat, u8, type Bytes } from './bytes.ts';
import { random } from './random.ts';
import { shake256 } from './primitives.ts';

const PREFIX_C = ascii('CompositeAlgorithmSignatures2025');
const LABEL = ascii('COMPSIG-MLDSA87-Ed448-SHAKE256');

export const COMPSIG_PK = 2649;
export const COMPSIG_SK = 89;
export const COMPSIG_SIG = 4741;
const MLDSA_PK = 2592;
const MLDSA_SIG = 4627;

function mPrime(msg: Bytes, ctx: Bytes): Bytes {
  if (ctx.length > 255) throw new RangeError('ctx longer than 255 bytes');
  return concat(PREFIX_C, LABEL, u8(ctx.length), ctx, shake256(msg, 64));
}

/** Public key `mldsaPK ‖ edPK` from the 89-byte private key `mldsaSeed ‖ edSK`. */
export function compSigKeyFromSk(sk: Bytes): Bytes {
  if (sk.length !== COMPSIG_SK) throw new RangeError('composite private key must be 89 bytes');
  const { publicKey } = ml_dsa87.keygen(sk.subarray(0, 32));
  return concat(publicKey, ed448.getPublicKey(sk.subarray(32)));
}

/** `SignDerand(sk, M, ctx, rnd32)`: `rnd32` is passed to noble as `extraEntropy`; all zeros gives the deterministic mode of FIPS 204. */
export function compSignDerand(sk: Bytes, msg: Bytes, ctx: Bytes, rnd32: Bytes): Bytes {
  if (sk.length !== COMPSIG_SK) throw new RangeError('composite private key must be 89 bytes');
  if (rnd32.length !== 32) throw new RangeError('rnd must be 32 bytes');
  const m = mPrime(msg, ctx);
  const { secretKey } = ml_dsa87.keygen(sk.subarray(0, 32));
  const mldsaSig = ml_dsa87.sign(m, secretKey, { context: LABEL, extraEntropy: rnd32 });
  const edSig = ed448.sign(m, sk.subarray(32));
  return concat(mldsaSig, edSig);
}

/** Production wrapper: `Sign(sk, M, ctx) = SignDerand(sk, M, ctx, random(32))`. */
export function compSign(sk: Bytes, msg: Bytes, ctx: Bytes): Bytes {
  return compSignDerand(sk, msg, ctx, random(32));
}

/** True only if both parts verify. False for every malformed input; never throws. */
export function compVerify(pk: Bytes, msg: Bytes, sig: Bytes, ctx: Bytes): boolean {
  try {
    if (pk.length !== COMPSIG_PK || sig.length !== COMPSIG_SIG) return false;
    const m = mPrime(msg, ctx);
    const a = ml_dsa87.verify(sig.subarray(0, MLDSA_SIG), m, pk.subarray(0, MLDSA_PK), { context: LABEL });
    const b = ed448.verify(sig.subarray(MLDSA_SIG), m, pk.subarray(MLDSA_PK));
    return a && b;
  } catch {
    return false;
  }
}
