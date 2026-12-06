/**
 * Layer B: the two composites against the vectors of RFC 10073 and draft-ietf-lamps-pq-composite-kem-24
 * (spec criteria 10, 11, 25, 26, 41 for sign/encaps). Expected values come from vectors/composite.json
 * (lamps-wg repositories, see vectors/README.md) or from the named negative-test sources.
 *
 * Coverage contribution: closes the branches of compsig.ts (both-parts rule, length checks, context binding)
 * and compkem.ts (decapsulation, validation errors).
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { ed448, x448 } from '@noble/curves/ed448.js';
import { compSign, compSignDerand, compSigKeyFromSk, compVerify } from './compsig.ts';
import { compDecaps, compEncaps, compEncapsDerand, compKemKeyGen } from './compkem.ts';
import { ascii, concat } from './bytes.ts';
import { b64, flipBit, hex, pattern, same, toHex } from './testkit.ts';
import composite from './vectors/composite.json';
import wySmall from './vectors/wycheproof-small.json';

const sigV = composite.sig;
const kemV = composite.kem;

describe('criterion 10: composite signature, RFC 10073 vector id-MLDSA87-Ed448-SHAKE256', () => {
  const sk = b64(sigV.sk);
  const pk = b64(sigV.pk);
  const msg = b64(sigV.m);
  const ctx = b64(sigV.ctx);
  it('the vector has the sizes of the ADR (pk 2,649, sk 89, signature 4,741)', () => {
    expect([pk.length, sk.length, b64(sigV.s).length]).toEqual([2649, 89, 4741]);
  });
  it('compSigKeyFromSk gives the vector pk', () => {
    expect(toHex(compSigKeyFromSk(sk))).toBe(toHex(pk));
  });
  it('compVerify accepts s (empty context) and sWithContext (context from the vector)', () => {
    expect(compVerify(pk, msg, b64(sigV.s), new Uint8Array(0))).toBe(true);
    expect(compVerify(pk, msg, b64(sigV.sWithContext), ctx)).toBe(true);
  });
  it('a one-bit change of the message fails', () => {
    expect(compVerify(pk, flipBit(msg, 0), b64(sigV.s), new Uint8Array(0))).toBe(false);
    expect(compVerify(pk, flipBit(msg, msg.length - 1, 7), b64(sigV.sWithContext), ctx)).toBe(false);
  });
  it('a signature with context does not verify under another context, and the reverse', () => {
    expect(compVerify(pk, msg, b64(sigV.sWithContext), new Uint8Array(0))).toBe(false);
    expect(compVerify(pk, msg, b64(sigV.s), ctx)).toBe(false);
  });
});

describe('criterion 25: composite signature rejects (ADR "Negative tests")', () => {
  const sk = pattern(89, 3);
  const pk = compSigKeyFromSk(sk);
  const ctxOffer = ascii('marble-lantern/online/v1/offer');
  const ctxAnswer = ascii('marble-lantern/online/v1/answer');
  const msg = pattern(100, 50);
  const sig = compSignDerand(sk, msg, ctxOffer, new Uint8Array(32));
  const other = compSignDerand(pattern(89, 9), msg, ctxOffer, new Uint8Array(32));

  it('baseline: own signature verifies; sizes are 4,741 bytes', () => {
    expect(sig.length).toBe(4741);
    expect(compVerify(pk, msg, sig, ctxOffer)).toBe(true);
  });
  it('a valid ML-DSA part with an invalid Ed448 part, and the reverse', () => {
    expect(compVerify(pk, msg, concat(sig.subarray(0, 4627), other.subarray(4627)), ctxOffer)).toBe(false);
    expect(compVerify(pk, msg, concat(other.subarray(0, 4627), sig.subarray(4627)), ctxOffer)).toBe(false);
    expect(compVerify(pk, msg, concat(sig.subarray(0, 4627), flipBit(sig.subarray(4627), 3)), ctxOffer)).toBe(false);
    expect(compVerify(pk, msg, concat(flipBit(sig.subarray(0, 4627), 100), sig.subarray(4627)), ctxOffer)).toBe(false);
  });
  it('swapped parts (Ed448 part first, ML-DSA part last) fail', () => {
    expect(compVerify(pk, msg, concat(sig.subarray(4627), sig.subarray(0, 4627)), ctxOffer)).toBe(false);
  });
  it('1 byte short, 1 byte long, empty: false and no exception', () => {
    expect(compVerify(pk, msg, sig.subarray(0, 4740), ctxOffer)).toBe(false);
    expect(compVerify(pk, msg, concat(sig, new Uint8Array(1)), ctxOffer)).toBe(false);
    expect(compVerify(pk, msg, new Uint8Array(0), ctxOffer)).toBe(false);
    expect(compVerify(pk.subarray(0, 2648), msg, sig, ctxOffer)).toBe(false);
  });
  it('the wrong context: an offer signature checked as an answer', () => {
    expect(compVerify(pk, msg, sig, ctxAnswer)).toBe(false);
  });
  it('a plain ML-DSA-87 signature of M without the composite prefix, paired with a plain Ed448 signature', () => {
    const { secretKey } = ml_dsa87.keygen(sk.subarray(0, 32));
    const plain = concat(ml_dsa87.sign(msg, secretKey, { context: ascii('COMPSIG-MLDSA87-Ed448-SHAKE256'), extraEntropy: new Uint8Array(32) }), ed448.sign(msg, sk.subarray(32)));
    expect(plain.length).toBe(4741);
    expect(compVerify(pk, msg, plain, ctxOffer)).toBe(false);
    // even with the empty composite context the stripped signature is not accepted
    expect(compVerify(pk, msg, plain, new Uint8Array(0))).toBe(false);
  });
  it('a signature does not verify under another key, and a context of 256 bytes yields false (verify) or a caller error (sign)', () => {
    expect(compVerify(compSigKeyFromSk(pattern(89, 77)), msg, sig, ctxOffer)).toBe(false);
    expect(compVerify(pk, msg, sig, new Uint8Array(256))).toBe(false);
    expect(() => compSignDerand(sk, msg, new Uint8Array(256), new Uint8Array(32))).toThrow(RangeError);
  });
  it('local-input errors: wrong sk length and wrong rnd length are RangeError', () => {
    expect(() => compSignDerand(sk.subarray(0, 88), msg, ctxOffer, new Uint8Array(32))).toThrow(RangeError);
    expect(() => compSignDerand(sk, msg, ctxOffer, new Uint8Array(31))).toThrow(RangeError);
    expect(() => compSigKeyFromSk(sk.subarray(0, 88))).toThrow(RangeError);
  });
});

describe('criterion 41 (signature part): production compSign is hedged', () => {
  it('two compSign calls on one message give different signatures; both verify', () => {
    const sk = pattern(89, 1);
    const pk = compSigKeyFromSk(sk);
    const m = pattern(10);
    const c = ascii('ctx');
    const a = compSign(sk, m, c);
    const b = compSign(sk, m, c);
    expect(same(a, b)).toBe(false);
    expect(compVerify(pk, m, a, c)).toBe(true);
    expect(compVerify(pk, m, b, c)).toBe(true);
  });
  it('compSignDerand with equal rnd is reproducible, with another rnd it differs (named parameter, not hidden randomness)', () => {
    const sk = pattern(89, 1);
    const m = pattern(10);
    const c = ascii('ctx');
    const z = new Uint8Array(32);
    expect(same(compSignDerand(sk, m, c, z), compSignDerand(sk, m, c, z))).toBe(true);
    expect(same(compSignDerand(sk, m, c, z), compSignDerand(sk, m, c, new Uint8Array(32).fill(1)))).toBe(false);
  });
});

describe('criterion 11: composite KEM, draft-24 vector id-MLKEM1024-X448-SHA3-256', () => {
  const dk = b64(kemV.dk);
  const ek = b64(kemV.ek);
  const c = b64(kemV.c);
  const k = b64(kemV.k);
  it('the vector has the sizes of the ADR (ek 1,624, dk 120, ct 1,624, k 32)', () => {
    expect([ek.length, dk.length, c.length, k.length]).toEqual([1624, 120, 1624, 32]);
  });
  it('compKemKeyGen from the vector dk gives the vector ek', () => {
    expect(toHex(compKemKeyGen(dk).ek)).toBe(toHex(ek));
  });
  it('compDecaps(dk, c) gives k', () => {
    expect(toHex(compDecaps(dk, c))).toBe(toHex(k));
  });
});

describe('criterion 26: composite KEM rejects (ADR "Negative tests")', () => {
  const seed = pattern(120, 5);
  const { ek, dk } = compKemKeyGen(seed);
  const m = pattern(32, 1);
  const e = pattern(56, 9);
  const lowOrder = (wySmall.x448 as any[])[0].tests.filter((t: any) => /^0+$/.test(t.shared)).map((t: any) => hex(t.public));

  it('baseline: encaps then decaps agree; ct is 1,624 bytes, ss 32', () => {
    const r = compEncapsDerand(ek, m, e);
    expect(r.ct.length).toBe(1624);
    expect(r.ss.length).toBe(32);
    expect(same(compDecaps(dk, r.ct), r.ss)).toBe(true);
  });
  it('Wycheproof gives low-order X448 points (all-zero shared secret): at least 3', () => {
    expect(lowOrder.length).toBeGreaterThanOrEqual(3);
    for (const p of lowOrder) expect(p.length).toBe(56);
  });
  it('each low-order X448 point in ek_I is rejected by encaps', () => {
    for (const p of lowOrder) expect(() => compEncapsDerand(concat(ek.subarray(0, 1568), p), m, e)).toThrow();
  });
  it('each low-order X448 point in ct_R is rejected by decaps', () => {
    const r = compEncapsDerand(ek, m, e);
    for (const p of lowOrder) expect(() => compDecaps(dk, concat(r.ct.subarray(0, 1568), p))).toThrow();
  });
  it('an ML-KEM key with a coefficient >= 3,329 is rejected (FIPS 203 section 7.2)', () => {
    const bad = Uint8Array.from(ek);
    bad[0] = 0xff; // first two coefficients: low 12 bits of bytes 0..1 are 0xfff = 4095 >= 3329
    bad[1] = (bad[1]! & 0xf0) | 0x0f;
    expect(() => compEncapsDerand(bad, m, e)).toThrow();
  });
  it('a modified ct_R gives another ss (implicit rejection), a modified E gives another ss', () => {
    const r = compEncapsDerand(ek, m, e);
    expect(same(compDecaps(dk, flipBit(r.ct, 10)), r.ss)).toBe(false);
    expect(same(compDecaps(dk, flipBit(r.ct, 1600)), r.ss)).toBe(false);
  });
  it('wrong lengths: ct of 1,623 or 1,625 bytes throws; local-input sizes are RangeError', () => {
    const r = compEncapsDerand(ek, m, e);
    expect(() => compDecaps(dk, r.ct.subarray(0, 1623))).toThrow();
    expect(() => compDecaps(dk, concat(r.ct, new Uint8Array(1)))).toThrow();
    expect(() => compKemKeyGen(seed.subarray(0, 119))).toThrow(RangeError);
    expect(() => compEncapsDerand(ek.subarray(0, 1623), m, e)).toThrow(RangeError);
    expect(() => compEncapsDerand(ek, m.subarray(0, 31), e)).toThrow(RangeError);
    expect(() => compEncapsDerand(ek, m, e.subarray(0, 55))).toThrow(RangeError);
    expect(() => compDecaps(dk.subarray(0, 119), r.ct)).toThrow(RangeError);
  });
});

describe('criterion 41 (KEM part) and the assembly of EncapsDerand', () => {
  const { ek, dk } = compKemKeyGen(pattern(120, 5));
  it('two production compEncaps calls to one ek give different ct, and each decapsulates', () => {
    const a = compEncaps(ek);
    const b = compEncaps(ek);
    expect(same(a.ct, b.ct)).toBe(false);
    expect(same(compDecaps(dk, a.ct), a.ss)).toBe(true);
    expect(same(compDecaps(dk, b.ct), b.ss)).toBe(true);
  });
  it('EncapsDerand puts the parts together as the draft says: ct = ML-KEM ct ‖ X448(e,5); ss = SHA3-256(mlkemSS ‖ X448(e,pk) ‖ E ‖ pk ‖ label)', () => {
    // Re-assembled here from the standalone primitives, whose own vectors pass in primitives.test.ts (ACVP, RFC 7748)
    const m = pattern(32, 1);
    const e = pattern(56, 9);
    const r = compEncapsDerand(ek, m, e);
    const kem = ml_kem1024.encapsulate(ek.subarray(0, 1568), m);
    const E = x448.getPublicKey(e);
    expect(toHex(r.ct)).toBe(toHex(concat(kem.cipherText, E)));
    const trad = x448.getSharedSecret(e, ek.subarray(1568));
    const input = concat(kem.sharedSecret, trad, E, ek.subarray(1568), ascii('MLKEM1024-X448'));
    expect(toHex(r.ss)).toBe(toHex(new Uint8Array(createHash('sha3-256').update(input).digest()))); // Node.js crypto: independent of noble
  });
});
