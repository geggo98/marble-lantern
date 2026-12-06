/**
 * Layer A: outside vectors for the primitives (spec criteria 1 to 9; ADR 0006 "Test plan, Layer A").
 * Every expected value comes from a file under vectors/ (NIST ACVP-Server, NIST CAVP, Wycheproof, RFC text);
 * vectors/README.md names source, commit and sha256. Nothing here takes an expected value from the code under test.
 *
 * Coverage contribution (skill coverage-closure): these tests close the branches of primitives.ts, compsig.ts and compkem.ts
 * that the happy path of the protocol tests cannot tell apart from a wrong primitive.
 */
import { describe, expect, it } from 'vitest';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { ed448, x448 } from '@noble/curves/ed448.js';
import { aeadOpen, aeadSeal, hkdfRaw, mac, macVerify, sha256, sha3_256, sha512, sha512_256, shake256 } from './primitives.ts';
import { hex, toHex, same, flipBit } from './testkit.ts';
import { concat } from './bytes.ts';
import acvpMlkem from './vectors/acvp-mlkem1024.json';
import wyMlkem from './vectors/wycheproof-mlkem1024.json';
import acvpMldsa from './vectors/acvp-mldsa87.json';
import wyMldsa from './vectors/wycheproof-mldsa87.json';
import wySmall from './vectors/wycheproof-small.json';
import acvpHash from './vectors/acvp-hash-hmac-aes.json';
import rfc from './vectors/rfc-vectors.json';

type Row = Record<string, any>;

describe('criterion 1: ML-KEM-1024 (ACVP and Wycheproof)', () => {
  it('ACVP keyGen: seed d ‖ z gives ek and dk', () => {
    expect(acvpMlkem.keyGen.length).toBeGreaterThan(0);
    for (const v of acvpMlkem.keyGen as Row[]) {
      const { publicKey, secretKey } = ml_kem1024.keygen(hex(v.d + v.z));
      expect(toHex(publicKey)).toBe(v.ek);
      expect(toHex(secretKey)).toBe(v.dk);
    }
  });
  it('ACVP encapsulation with fixed m gives c and k', () => {
    for (const v of acvpMlkem.encaps as Row[]) {
      const r = ml_kem1024.encapsulate(hex(v.ek), hex(v.m));
      expect(toHex(r.cipherText)).toBe(v.c);
      expect(toHex(r.sharedSecret)).toBe(v.k);
    }
  });
  it('ACVP decapsulation, including implicit rejection', () => {
    expect(acvpMlkem.decaps.length).toBe(10);
    for (const v of acvpMlkem.decaps as Row[]) expect(toHex(ml_kem1024.decapsulate(hex(v.c), hex(v.dk)))).toBe(v.k);
  });
  it('ACVP encapsulation key check: invalid keys are rejected, valid ones accepted', () => {
    const results = (acvpMlkem.ekCheck as Row[]).map((v) => {
      try {
        ml_kem1024.encapsulate(hex(v.ek), new Uint8Array(32));
        return true;
      } catch {
        return false;
      }
    });
    expect(results).toEqual((acvpMlkem.ekCheck as Row[]).map((v) => v.pass));
    expect(results).toContain(false);
    expect(results).toContain(true);
  });
  it('Wycheproof mlkem_1024_test: seed, ek, c and K; malformed seeds are rejected', () => {
    let valid = 0;
    let invalid = 0;
    for (const g of wyMlkem.test as Row[])
      for (const t of g.tests as Row[]) {
        if (t.result === 'valid') {
          const { publicKey, secretKey } = ml_kem1024.keygen(hex(t.seed));
          expect(toHex(publicKey)).toBe(t.ek);
          expect(toHex(ml_kem1024.decapsulate(hex(t.c), secretKey))).toBe(t.K);
          valid++;
        } else {
          expect(() => ml_kem1024.keygen(hex(t.seed))).toThrow();
          invalid++;
        }
      }
    expect(valid).toBeGreaterThan(0);
    expect(invalid).toBeGreaterThan(0);
  });
  it('Wycheproof mlkem_1024_encaps_test: valid vectors match, an unreduced ek throws', () => {
    let invalid = 0;
    for (const g of wyMlkem.encaps as Row[])
      for (const t of g.tests as Row[]) {
        if (t.result === 'valid') {
          const r = ml_kem1024.encapsulate(hex(t.ek), hex(t.m));
          expect(toHex(r.cipherText)).toBe(t.c);
          expect(toHex(r.sharedSecret)).toBe(t.K);
        } else {
          expect(() => ml_kem1024.encapsulate(hex(t.ek), hex(t.m))).toThrow();
          invalid++;
        }
      }
    expect(invalid).toBeGreaterThan(0);
  });
  it('Wycheproof mlkem_1024_keygen_seed_test', () => {
    for (const g of wyMlkem.keygenSeed as Row[])
      for (const t of g.tests as Row[]) {
        const { publicKey, secretKey } = ml_kem1024.keygen(hex(t.seed));
        expect(toHex(publicKey)).toBe(t.ek);
        expect(toHex(secretKey)).toBe(t.dk);
      }
  });
  it('Wycheproof mlkem_1024_semi_expanded_decaps_test: wrong lengths and corrupt keys throw', () => {
    let invalid = 0;
    for (const g of wyMlkem.semiExpandedDecaps as Row[])
      for (const t of g.tests as Row[]) {
        if (t.result === 'valid') expect(toHex(ml_kem1024.decapsulate(hex(t.c), hex(t.dk)))).toBe(t.K);
        else {
          expect(() => ml_kem1024.decapsulate(hex(t.c), hex(t.dk))).toThrow();
          invalid++;
        }
      }
    expect(invalid).toBeGreaterThan(0);
  });
});

describe('criterion 2: ML-DSA-87 (ACVP and Wycheproof), through the options the module uses', () => {
  it('ACVP keyGen from seed', () => {
    for (const v of acvpMldsa.keyGen as Row[]) {
      const { publicKey, secretKey } = ml_dsa87.keygen(hex(v.seed));
      expect(toHex(publicKey)).toBe(v.pk);
      expect(toHex(secretKey)).toBe(v.sk);
    }
  });
  it('ACVP deterministic signing with context (extraEntropy: 32 zero bytes)', () => {
    expect(acvpMldsa.sigGenDeterministic.length).toBeGreaterThan(0);
    for (const v of acvpMldsa.sigGenDeterministic as Row[]) {
      const sig = ml_dsa87.sign(hex(v.message), hex(v.sk), { context: hex(v.context), extraEntropy: new Uint8Array(32) });
      expect(toHex(sig)).toBe(v.signature);
    }
  });
  it('ACVP hedged signing with the given rnd passed as extraEntropy', () => {
    expect(acvpMldsa.sigGenHedged.length).toBeGreaterThan(0);
    for (const v of acvpMldsa.sigGenHedged as Row[]) {
      const sig = ml_dsa87.sign(hex(v.message), hex(v.sk), { context: hex(v.context), extraEntropy: hex(v.rnd) });
      expect(toHex(sig)).toBe(v.signature);
    }
  });
  it('ACVP sigVer, including malformed signatures', () => {
    const got = (acvpMldsa.sigVer as Row[]).map((v) => {
      try {
        return ml_dsa87.verify(hex(v.signature), hex(v.message), hex(v.pk), { context: hex(v.context) });
      } catch {
        return false;
      }
    });
    expect(got).toEqual((acvpMldsa.sigVer as Row[]).map((v) => v.pass));
    expect(got).toContain(true);
    expect(got).toContain(false);
  });
  it('Wycheproof sign_seed: deterministic signatures from the 32-byte seed', () => {
    let n = 0;
    for (const g of wyMldsa.signSeed as Row[]) {
      const { secretKey, publicKey } = ml_dsa87.keygen(hex(g.privateSeed));
      expect(toHex(publicKey)).toBe(g.publicKey);
      for (const t of g.tests as Row[]) {
        const opts = { context: hex(t.ctx), extraEntropy: new Uint8Array(32) };
        if (t.result === 'valid') {
          expect(toHex(ml_dsa87.sign(hex(t.msg), secretKey, opts))).toBe(t.sig);
          n++;
        } else expect(() => ml_dsa87.sign(hex(t.msg), secretKey, opts)).toThrow(); // InvalidContext (too long)
      }
    }
    expect(n).toBeGreaterThan(0);
  });
  it('Wycheproof verify: valid signatures verify, every invalid one fails', () => {
    let valid = 0;
    let invalid = 0;
    for (const g of wyMldsa.verify as Row[])
      for (const t of g.tests as Row[]) {
        let ok = false;
        try {
          ok = ml_dsa87.verify(hex(t.sig), hex(t.msg), hex(g.publicKey), { context: hex(t.ctx) });
        } catch {
          ok = false;
        }
        if (t.result === 'valid') {
          expect(ok).toBe(true);
          valid++;
        } else {
          expect(ok).toBe(false);
          invalid++;
        }
      }
    expect(valid).toBeGreaterThan(0);
    expect(invalid).toBeGreaterThan(0);
  });
});

describe('criterion 3: X448 (RFC 7748 and Wycheproof)', () => {
  it('RFC 7748 section 5.2: two function vectors', () => {
    for (const v of rfc.rfc7748.function) expect(toHex(x448.scalarMult(hex(v.scalar), hex(v.u)))).toBe(v.out);
  });
  it('RFC 7748 section 5.2: 1 and 1,000 iterations', () => {
    let k = hex(rfc.rfc7748.iterations.start);
    let u = hex(rfc.rfc7748.iterations.start);
    for (let i = 1; i <= 1000; i++) {
      const next = x448.scalarMult(k, u);
      u = k;
      k = next;
      if (i === 1) expect(toHex(k)).toBe(rfc.rfc7748.iterations.after1);
    }
    expect(toHex(k)).toBe(rfc.rfc7748.iterations.after1000);
  });
  it('RFC 7748 section 6.2: Diffie-Hellman', () => {
    const d = rfc.rfc7748.dh;
    expect(toHex(x448.getPublicKey(hex(d.a)))).toBe(d.A);
    expect(toHex(x448.getPublicKey(hex(d.b)))).toBe(d.B);
    expect(toHex(x448.getSharedSecret(hex(d.a), hex(d.B)))).toBe(d.K);
    expect(toHex(x448.getSharedSecret(hex(d.b), hex(d.A)))).toBe(d.K);
  });
  it('Wycheproof x448: valid results match; low-order and non-canonical inputs are rejected or give the listed result', () => {
    let rejected = 0;
    let checked = 0;
    for (const g of wySmall.x448 as Row[])
      for (const t of g.tests as Row[]) {
        let out: Uint8Array | null = null;
        try {
          out = x448.getSharedSecret(hex(t.private), hex(t.public));
        } catch {
          out = null;
        }
        if (t.result === 'valid') {
          expect(out && toHex(out)).toBe(t.shared);
          checked++;
        } else if (t.result === 'acceptable') {
          if (out !== null) expect(toHex(out)).toBe(t.shared); // library may accept; then it must agree
        } else {
          expect(out).toBeNull();
          rejected++;
        }
        if (/^0+$/.test(t.shared)) expect(out).toBeNull(); // an all-zero shared secret (low-order input) must be rejected (ADR "Primitives")
      }
    expect(checked).toBeGreaterThan(100);
    expect(rejected).toBeGreaterThanOrEqual(0);
  });
});

describe('criterion 4: Ed448 pure mode (RFC 8032 and Wycheproof)', () => {
  it('RFC 8032 section 7.4: key, signature and verification, including the vector with context foo', () => {
    expect(rfc.rfc8032Ed448.length).toBe(9);
    for (const v of rfc.rfc8032Ed448 as Row[]) {
      const opts = v.ctx ? { context: hex(v.ctx) } : undefined;
      expect(toHex(ed448.getPublicKey(hex(v.sk)))).toBe(v.pk);
      const sig = ed448.sign(hex(v.msg), hex(v.sk), opts);
      expect(toHex(sig)).toBe(v.sig);
      expect(ed448.verify(sig, hex(v.msg), hex(v.pk), opts)).toBe(true);
    }
    expect((rfc.rfc8032Ed448 as Row[]).some((v) => v.ctx === '666f6f')).toBe(true);
  });
  it('RFC 8032: a signature with context does not verify without it', () => {
    const v = (rfc.rfc8032Ed448 as Row[]).find((x) => x.ctx)!;
    expect(ed448.verify(hex(v.sig), hex(v.msg), hex(v.pk))).toBe(false);
  });
  it('Wycheproof ed448: valid verifies; invalid (malleable, wrong lengths) fails', () => {
    let valid = 0;
    let invalid = 0;
    for (const g of wySmall.ed448 as Row[])
      for (const t of g.tests as Row[]) {
        let ok = false;
        try {
          ok = ed448.verify(hex(t.sig), hex(t.msg), hex(g.publicKey.pk));
        } catch {
          ok = false;
        }
        if (t.result === 'valid') {
          expect(ok).toBe(true);
          valid++;
        } else if (t.result === 'invalid') {
          expect(ok).toBe(false);
          invalid++;
        }
      }
    expect(valid).toBeGreaterThan(0);
    expect(invalid).toBeGreaterThan(0);
  });
});

describe('criteria 5 and 6: SHA-2 and SHA-3 (ACVP)', () => {
  it('SHA-512', () => {
    for (const v of acvpHash.sha512 as Row[]) expect(toHex(sha512(hex(v.msg).subarray(0, v.len / 8)))).toBe(v.md);
  });
  it('SHA-512/256', () => {
    for (const v of acvpHash.sha512_256 as Row[]) expect(toHex(sha512_256(hex(v.msg).subarray(0, v.len / 8)))).toBe(v.md);
  });
  it('SHA3-256', () => {
    for (const v of acvpHash.sha3_256 as Row[]) expect(toHex(sha3_256(hex(v.msg).subarray(0, v.len / 8)))).toBe(v.md);
  });
  it('SHAKE256 with the requested output length', () => {
    for (const v of acvpHash.shake256 as Row[]) expect(toHex(shake256(hex(v.msg).subarray(0, v.len / 8), v.outLen / 8))).toBe(v.md);
  });
  it('SHA-256 (used for capability verifiers): NIST example "abc"', () => {
    // FIPS 180-4 / NIST example value for SHA-256("abc")
    expect(toHex(sha256(new TextEncoder().encode('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('criterion 7: HMAC-SHA-512 through mac and macVerify', () => {
  it('RFC 4231 test cases 1 to 4, 6 and 7', async () => {
    for (const v of rfc.rfc4231HmacSha512 as Row[]) expect(toHex(await mac(hex(v.key), hex(v.data)))).toBe(v.mac);
  });
  it('ACVP HMAC-SHA2-512 (tags may be shorter than 64 bytes: prefix compare)', async () => {
    for (const v of acvpHash.hmacSha512 as Row[]) expect(toHex(await mac(hex(v.key), hex(v.msg))).startsWith(v.mac)).toBe(true);
  });
  it('Wycheproof hmac_sha512: valid tags verify, modified tags fail', async () => {
    let valid = 0;
    let invalid = 0;
    for (const g of wySmall.hmacSha512 as Row[])
      for (const t of g.tests as Row[]) {
        if (g.tagSize !== 512) continue; // macVerify is used with full 64-byte tags only
        let ok = false;
        try {
          ok = await macVerify(hex(t.key), hex(t.tag), hex(t.msg));
        } catch {
          ok = false;
        }
        expect(ok).toBe(t.result === 'valid');
        if (t.result === 'valid') valid++;
        else invalid++;
      }
    expect(valid).toBeGreaterThan(0);
    expect(invalid).toBeGreaterThan(0);
  });
});

describe('criterion 8: HKDF-SHA-512 through hkdfRaw', () => {
  it('Wycheproof hkdf_sha512, including the empty salt', async () => {
    let emptySalt = 0;
    let n = 0;
    for (const g of wySmall.hkdfSha512 as Row[])
      for (const t of g.tests as Row[]) {
        if (t.result !== 'valid') continue;
        const out = await hkdfRaw(hex(t.ikm), hex(t.salt), hex(t.info), t.size);
        expect(toHex(out)).toBe(t.okm);
        if (t.salt === '') emptySalt++;
        n++;
      }
    expect(emptySalt).toBeGreaterThan(0);
    expect(n).toBeGreaterThan(20);
  });
  it('rejects an output length of 0 and of more than 255 * 64 bytes (caller error)', async () => {
    await expect(hkdfRaw(new Uint8Array(1), new Uint8Array(0), new Uint8Array(0), 0)).rejects.toThrow(RangeError);
    await expect(hkdfRaw(new Uint8Array(1), new Uint8Array(0), new Uint8Array(0), 255 * 64 + 1)).rejects.toThrow(RangeError);
  });
});

describe('criterion 9: AES-256-GCM through aeadSeal and aeadOpen', () => {
  it('NIST CAVP encrypt: 96-bit nonce, 128-bit tag', async () => {
    expect(acvpHash.aesGcm.encrypt.length).toBeGreaterThan(0);
    for (const v of acvpHash.aesGcm.encrypt as Row[]) {
      const out = await aeadSeal(hex(v.key), hex(v.iv), hex(v.pt), hex(v.aad));
      expect(toHex(out)).toBe(v.ct + v.tag);
    }
  });
  it('NIST CAVP decrypt: valid ones open, FAIL ones are rejected', async () => {
    let fails = 0;
    for (const v of acvpHash.aesGcm.decrypt as Row[]) {
      const p = aeadOpen(hex(v.key), hex(v.iv), concat(hex(v.ct), hex(v.tag)), hex(v.aad));
      if (v.pass) expect(toHex(await p)).toBe(v.pt);
      else {
        await expect(p).rejects.toMatchObject({ message: 'online crypto failure' });
        fails++;
      }
    }
    expect(fails).toBeGreaterThan(0);
  });
  it('Wycheproof aes_gcm: valid vectors, tag failures', async () => {
    let invalid = 0;
    for (const g of wySmall.aesGcm as Row[])
      for (const t of g.tests as Row[]) {
        const sealed = concat(hex(t.ct), hex(t.tag));
        if (t.result === 'valid') {
          expect(toHex(await aeadSeal(hex(t.key), hex(t.iv), hex(t.msg), hex(t.aad)))).toBe(toHex(sealed));
          expect(toHex(await aeadOpen(hex(t.key), hex(t.iv), sealed, hex(t.aad)))).toBe(t.msg);
        } else {
          await expect(aeadOpen(hex(t.key), hex(t.iv), sealed, hex(t.aad))).rejects.toThrow();
          invalid++;
        }
      }
    expect(invalid).toBeGreaterThan(0);
  });
  it('a one-bit change of ciphertext, tag or AAD fails; a wrong key length is a caller error', async () => {
    const key = new Uint8Array(32).fill(7);
    const nonce = new Uint8Array(12);
    const sealed = await aeadSeal(key, nonce, new Uint8Array([1, 2, 3]), new Uint8Array([9]));
    expect(same(await aeadOpen(key, nonce, sealed, new Uint8Array([9])), new Uint8Array([1, 2, 3]))).toBe(true);
    for (let i = 0; i < sealed.length; i++) await expect(aeadOpen(key, nonce, flipBit(sealed, i), new Uint8Array([9]))).rejects.toThrow();
    await expect(aeadOpen(key, nonce, sealed, new Uint8Array([8]))).rejects.toThrow();
    await expect(aeadSeal(new Uint8Array(16), nonce, new Uint8Array(0), new Uint8Array(0))).rejects.toThrow(RangeError);
  });
});
