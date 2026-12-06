/**
 * Identity, bundle and fingerprint (ADR 0006, "Identity bundle and fingerprint"; spec "Stored identity").
 *
 * Origin: bundle = `01 01 ‖ compSigPk` (2,651 bytes); `fp = SHA-512/256(PREFIX ‖ "fingerprint" ‖ bundle)`; the stored
 * identity layout is the spec's: version `01`, sk (89), installSecret (32), bundle (2,651) = 2,773 bytes.
 * Rationale: one byte string for P2 to store; a damaged record fails at load, not at the first signature.
 * Limits: nothing checks `installSecret`. Loading costs one ML-DSA-87 key generation.
 */
import { ascii, concat, equalBytes, u8, type Bytes } from './bytes.ts';
import { compSigKeyFromSk, COMPSIG_PK, COMPSIG_SK } from './compsig.ts';
import { fail, guardedSync } from './errors.ts';
import { PREFIX, sha512_256 } from './primitives.ts';
import { random } from './random.ts';

export interface Identity {
  bundle: Bytes; // 2,651
  fp: Bytes; // 32
  sk: Bytes; // 89
  installSecret: Bytes; // 32
}
export interface Bundle {
  bytes: Bytes;
  compSigPk: Bytes;
}

export const BUNDLE_LENGTH = 2651;
export const IDENTITY_LENGTH = 2773;
const FP_LABEL = ascii('fingerprint');

export function encodeBundle(compSigPk: Bytes): Bytes {
  if (compSigPk.length !== COMPSIG_PK) throw new RangeError('composite public key must be 2,649 bytes');
  return concat(Uint8Array.of(0x01, 0x01), compSigPk);
}

/** Network input: exact length 2,651, version 0x01, suite 0x01. */
export function parseBundle(bytes: Bytes): Bundle {
  if (!(bytes instanceof Uint8Array) || bytes.length !== BUNDLE_LENGTH || bytes[0] !== 0x01 || bytes[1] !== 0x01) fail();
  return { bytes: Uint8Array.from(bytes), compSigPk: bytes.slice(2) };
}

export function fingerprint(bundle: Bytes): Bytes {
  return sha512_256(concat(PREFIX, FP_LABEL, bundle));
}

/** Parse, then compare the fingerprint with the one the user pinned (from the link or the contact list). */
export function pinBundle(bytes: Bytes, expectedFp: Bytes): Bundle {
  const b = parseBundle(bytes);
  if (!equalBytes(fingerprint(b.bytes), expectedFp)) fail();
  return b;
}

function build(sk: Bytes, installSecret: Bytes): Identity {
  const bundle = encodeBundle(compSigKeyFromSk(sk));
  return { bundle, fp: fingerprint(bundle), sk: Uint8Array.from(sk), installSecret: Uint8Array.from(installSecret) };
}

export function generateIdentityDerand(r: { mldsaSeed: Bytes; edSK: Bytes; installSecret: Bytes }): Identity {
  if (r.mldsaSeed.length !== 32 || r.edSK.length !== 57 || r.installSecret.length !== 32) throw new RangeError('identity randomness has the wrong length');
  return build(concat(r.mldsaSeed, r.edSK), r.installSecret);
}

/** Draws `mldsaSeed` (32), `edSK` (57) and `installSecret` (32). */
export async function generateIdentity(): Promise<Identity> {
  return generateIdentityDerand({ mldsaSeed: random(32), edSK: random(57), installSecret: random(32) });
}

export function serialiseIdentity(id: Identity): Bytes {
  return concat(u8(0x01), id.sk, id.installSecret, id.bundle);
}

/** Parses the stored identity, re-derives the public key from `sk` and throws on any mismatch. */
export function loadIdentity(bytes: Bytes): Identity {
  return guardedSync(() => {
    if (!(bytes instanceof Uint8Array) || bytes.length !== IDENTITY_LENGTH || bytes[0] !== 0x01) fail();
    const sk = bytes.slice(1, 1 + COMPSIG_SK);
    const installSecret = bytes.slice(90, 122);
    const bundle = parseBundle(bytes.subarray(122)).bytes;
    const derived = encodeBundle(compSigKeyFromSk(sk));
    if (!equalBytes(derived, bundle)) fail();
    return { bundle, fp: fingerprint(bundle), sk, installSecret };
  });
}
