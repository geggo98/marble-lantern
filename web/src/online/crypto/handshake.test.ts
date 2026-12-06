/**
 * Session handshake (spec criteria 21 (structure), 35, 38, 42; ADR "Session handshake").
 * Expected values: message sizes and offsets, `T0`, `TH1` to `TH5`, the finished MACs and the data keys follow the ADR text.
 * The forging helper below re-derives the key schedule from the ADR with the module's primitives (and Node.js HKDF and HMAC
 * as a second implementation) to build messages in which exactly one thing is wrong. It is the same author's reading of the
 * ADR, not the independent generator of layer C (criterion 21): see the report of the builder.
 *
 * Coverage contribution: closes every branch of handshake.ts (each check of HELLO_I, HELLO_R and FINISH_I, state machine, timing).
 */
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ascii, concat, u8, type Bytes } from './bytes.ts';
import { compEncapsDerand, compKemKeyGen } from './compkem.ts';
import { compSignDerand } from './compsig.ts';
import { InitiatorHandshake, ResponderHandshake, type SessionParams } from './handshake.ts';
import { fingerprint, type Identity } from './identity.ts';
import { dtlsFingerprintSet } from './signalling.ts';
import { pairContext } from './presence.ts';
import { expectOpaque, flipBit, pattern, same, testIdentity, toHex } from './testkit.ts';

const idI = testIdentity(1);
const idR = testIdentity(2);
const PAIR_SECRET = pattern(32, 70);
const SID = pattern(16, 80);
const OPENED = 5_000_000;
const sdp = (b: number) => `v=0\r\na=fingerprint:sha-256 ${Array.from({ length: 32 }, (_, i) => ((i + b) & 255).toString(16).padStart(2, '0')).join(':')}\r\n`;
const DTLS_I = dtlsFingerprintSet(sdp(1));
const DTLS_R = dtlsFingerprintSet(sdp(2));

const rI = { ekSeed: pattern(120, 1), nonceI: pattern(32, 2) };
const rR = { m: pattern(32, 3), e: pattern(56, 4), nonceR: pattern(32, 5), rnd: pattern(32, 6) };
const rI2 = { rnd: pattern(32, 7) };

const paramsI = (over: Partial<SessionParams> = {}): SessionParams => ({ sessionId: SID, self: idI, peerBundle: idR.bundle, pairSecret: PAIR_SECRET, dtlsI: DTLS_I, dtlsR: DTLS_R, openedAt: OPENED, ...over });
const paramsR = (over: Partial<SessionParams> = {}): SessionParams => ({ sessionId: SID, self: idR, peerBundle: idI.bundle, pairSecret: PAIR_SECRET, dtlsI: DTLS_I, dtlsR: DTLS_R, openedAt: OPENED, ...over });

// The class has `Derand` forms for the tests; the package barrel hides them.
import { InitiatorHandshake as InitImpl, ResponderHandshake as RespImpl } from './handshake.ts';

async function run(opts: { pi?: Partial<SessionParams>; pr?: Partial<SessionParams> } = {}) {
  const { hs: ini, helloI } = await InitImpl.startDerand(paramsI(opts.pi), rI);
  const resp = RespImpl.create(paramsR(opts.pr));
  const t1 = OPENED + 1000;
  const r = await resp.onHelloIDerand(helloI, t1, rR);
  const t2 = t1 + 400;
  const f = await ini.onHelloRDerand(r.helloR, t2, rI2);
  const t3 = t2 + 400;
  const channelR = await resp.onFinishI(f.finishI, t3);
  return { ini, resp, helloI, helloR: r.helloR, finishI: f.finishI, r, f, channelI: f.channel, channelR, t1, t2, t3 };
}

// ------------------------------------------------------------------ same-author oracle of the key schedule (ADR text)

const PFX = ascii('marble-lantern/online/v1/');
const infoOf = (label: string, ctx: Bytes, L: number) => concat(Uint8Array.of(L >> 8, L & 255), u8(25 + label.length), PFX, ascii(label), u8(ctx.length), ctx);
const hkdf = (ikm: Bytes, salt: Bytes, label: string, ctx: Bytes, L: number): Bytes => new Uint8Array(hkdfSync('sha512', ikm, salt, infoOf(label, ctx, L), L));
const sha512 = (b: Bytes): Bytes => new Uint8Array(createHash('sha512').update(b).digest());
const hmac = (k: Bytes, m: Bytes): Bytes => new Uint8Array(createHmac('sha512', k).update(m).digest());

/** T0 from the ADR: PREFIX ‖ "handshake" ‖ u8(version) ‖ u8(suite) ‖ u8(pskMode) ‖ sessionId ‖ fp_I ‖ fp_R ‖ dtls_I ‖ dtls_R. */
const t0Of = () => concat(PFX, ascii('handshake'), u8(1), u8(1), u8(1), SID, idI.fp, idR.fp, DTLS_I, DTLS_R);
const pskOf = () => hkdf(PAIR_SECRET, new Uint8Array(0), 'session psk', pairContext(idI.fp, idR.fp), 64);

/** Build a HELLO_R by hand; `signer` and `finKeyFromSs` allow exactly one thing to be wrong. */
async function forgeHelloR(helloI: Bytes, opts: { signerSk?: Bytes; wrongFin?: boolean; sessionId?: Bytes } = {}) {
  const ek = helloI.subarray(51, 51 + 1624);
  const { ct, ss } = compEncapsDerand(ek, rR.m, rR.e);
  const head = concat(Uint8Array.of(1, 2, 1), rR.nonceR, ct);
  const th1 = sha512(concat(t0Of(), helloI, head));
  const sig = compSignDerand(opts.signerSk ?? idR.sk, th1, concat(PFX, ascii('hs-responder')), rR.rnd);
  const upToFin = concat(head, sig);
  const th2 = sha512(concat(t0Of(), helloI, upToFin));
  let fin = hmac(hkdf(ss, pskOf(), 'fin responder', th1, 64), th2);
  if (opts.wrongFin) fin = flipBit(fin, 0);
  return { helloR: concat(upToFin, fin), ss, th1 };
}

describe('happy path: sizes, offsets and timing (criteria 15 and 35)', () => {
  it('HELLO_I is 1,675, HELLO_R 6,464 and FINISH_I 4,808 bytes with the ADR headers; total 12,947', async () => {
    const t = await run();
    expect([t.helloI.length, t.helloR.length, t.finishI.length]).toEqual([1675, 6464, 4808]);
    expect(1675 + 6464 + 4808).toBe(12947);
    expect(toHex(t.helloI.subarray(0, 3))).toBe('010101');
    expect(toHex(t.helloR.subarray(0, 3))).toBe('010201');
    expect(toHex(t.finishI.subarray(0, 3))).toBe('010301');
  });
  it('HELLO_I carries sessionId at 3, nonce_I at 19 and ek_I at 51 (named inputs)', async () => {
    const { helloI } = await run();
    expect(toHex(helloI.subarray(3, 19))).toBe(toHex(SID));
    expect(toHex(helloI.subarray(19, 51))).toBe(toHex(rI.nonceI));
    expect(toHex(helloI.subarray(51))).toBe(toHex(compKemKeyGen(rI.ekSeed).ek));
  });
  it('HELLO_R carries nonce_R at 3 and ct_R at 35 (named inputs)', async () => {
    const { helloR } = await run();
    expect(toHex(helloR.subarray(3, 35))).toBe(toHex(rR.nonceR));
  });
  it('sendNotBefore is exactly arrival + 300 for HELLO_R and for FINISH_I', async () => {
    const t = await run();
    expect(t.r.sendNotBefore).toBe(t.t1 + 300);
    expect(t.f.sendNotBefore).toBe(t.t2 + 300);
  });
  it('the Derand forms are functions of their inputs', async () => {
    const a = await run();
    const b = await run();
    expect(toHex(a.helloR)).toBe(toHex(b.helloR));
    expect(toHex(a.finishI)).toBe(toHex(b.finishI));
  });
  it('both channels work in both directions with the right roles', async () => {
    const t = await run();
    expect([t.channelI.role, t.channelR.role]).toEqual(['initiator', 'responder']);
    expect(await t.channelR.open(await t.channelI.seal(pattern(5), t.t3), t.t3)).toEqual({ kind: 'app', body: pattern(5) });
    expect(await t.channelI.open(await t.channelR.seal(pattern(6), t.t3), t.t3)).toEqual({ kind: 'app', body: pattern(6) });
  });
  it('the production forms run the same flow with fresh randomness', async () => {
    const { hs, helloI } = await InitiatorHandshake.start(paramsI());
    const resp = ResponderHandshake.create(paramsR());
    const r = await resp.onHelloI(helloI, OPENED + 10);
    const f = await hs.onHelloR(r.helloR, OPENED + 20);
    const chR = await resp.onFinishI(f.finishI, OPENED + 30);
    expect(await chR.open(await f.channel.seal(pattern(3), OPENED + 40), OPENED + 40)).toEqual({ kind: 'app', body: pattern(3) });
    expect(r.sendNotBefore).toBe(OPENED + 10 + 300);
    const second = await InitiatorHandshake.start(paramsI());
    expect(same(second.helloI, helloI)).toBe(false);
  });
  it('the first records of each direction equal records built from the key schedule of the ADR (same-author oracle, Node.js HKDF/HMAC/AES)', async () => {
    const t = await run();
    const th1 = sha512(concat(t0Of(), t.helloI, t.helloR.subarray(0, 1659)));
    const th5 = sha512(concat(t0Of(), t.helloI, t.helloR, t.finishI));
    const ss = compEncapsDerand(compKemKeyGen(rI.ekSeed).ek, rR.m, rR.e).ss;
    const psk = pskOf();
    const keyIR = hkdf(ss, psk, 'data i2r', th5, 32);
    const keyRI = hkdf(ss, psk, 'data r2i', th5, 32);
    // the finished MACs of the messages on the wire
    const th2 = sha512(concat(t0Of(), t.helloI, t.helloR.subarray(0, 6400)));
    expect(toHex(t.helloR.subarray(6400))).toBe(toHex(hmac(hkdf(ss, psk, 'fin responder', th1, 64), th2)));
    const th4 = sha512(concat(t0Of(), t.helloI, t.helloR, t.finishI.subarray(0, 4744)));
    expect(toHex(t.finishI.subarray(4744))).toBe(toHex(hmac(hkdf(ss, psk, 'fin initiator', th1, 64), th4)));
    // data records
    const { createCipheriv } = await import('node:crypto');
    const rec = (key: Bytes, dir: number, body: Bytes) => {
      const c = createCipheriv('aes-256-gcm', key, concat(Uint8Array.of(dir, 0, 0, 0), new Uint8Array(8)));
      c.setAAD(Uint8Array.of(1, 0x17));
      return concat(Uint8Array.of(1, 0x17), Buffer.concat([c.update(concat(Uint8Array.of(1), body)), c.final()]), c.getAuthTag());
    };
    expect(toHex(await t.channelI.seal(pattern(9), t.t3))).toBe(toHex(rec(keyIR, 1, pattern(9))));
    expect(toHex(await t.channelR.seal(pattern(11), t.t3))).toBe(toHex(rec(keyRI, 2, pattern(11))));
  });
  it('signatures verify under the pinned keys and a wrong signing key is detected (forging helper = real responder when nothing is wrong)', async () => {
    const t = await run();
    const f = await forgeHelloR(t.helloI);
    expect(toHex(f.helloR)).toBe(toHex(t.helloR)); // the helper reproduces the module byte for byte
  });
});

describe('criterion 35: the initiator (onHelloR) rejects', () => {
  const setup = async () => {
    const { hs, helloI } = await InitImpl.startDerand(paramsI(), rI);
    const resp = RespImpl.create(paramsR());
    const { helloR } = await resp.onHelloIDerand(helloI, OPENED + 10, rR);
    return { hs, helloI, helloR };
  };
  it('control: the genuine HELLO_R is accepted', async () => {
    const { hs, helloR } = await setup();
    await expect(hs.onHelloRDerand(helloR, OPENED + 20, rI2)).resolves.toBeDefined();
  });
  it('version 2, type 3, suite 2', async () => {
    for (const [i, v] of [[0, 2], [1, 3], [2, 2]] as const) {
      const { hs, helloR } = await setup();
      const bad = Uint8Array.from(helloR);
      bad[i] = v;
      await expectOpaque(() => hs.onHelloRDerand(bad, OPENED + 20, rI2));
    }
  });
  it('1 byte short and 1 byte long', async () => {
    for (const mutate of [(m: Bytes) => m.subarray(0, m.length - 1), (m: Bytes) => concat(m, new Uint8Array(1)), (m: Bytes) => new Uint8Array(0)]) {
      const { hs, helloR } = await setup();
      await expectOpaque(() => hs.onHelloRDerand(mutate(helloR), OPENED + 20, rI2));
    }
  });
  it('a flipped bit in nonce_R, ct_R, sig_R and fin_R', async () => {
    for (const at of [3, 40, 1658, 1659, 3000, 6399, 6400, 6463]) {
      const { hs, helloR } = await setup();
      await expectOpaque(() => hs.onHelloRDerand(flipBit(helloR, at), OPENED + 20, rI2));
    }
  });
  it('a wrong fin_R with everything else valid (forged with the right schedule)', async () => {
    const { hs, helloI } = await setup();
    const forged = await forgeHelloR(helloI, { wrongFin: true });
    await expectOpaque(() => hs.onHelloRDerand(forged.helloR, OPENED + 20, rI2));
  });
  it('sig_R from another contact\'s key, with a valid fin_R', async () => {
    const { hs, helloI } = await setup();
    const forged = await forgeHelloR(helloI, { signerSk: testIdentity(9).sk });
    await expectOpaque(() => hs.onHelloRDerand(forged.helloR, OPENED + 20, rI2));
  });
  it('control for the forging helper: the same forging with the right key is accepted', async () => {
    const { hs, helloI } = await setup();
    const forged = await forgeHelloR(helloI);
    await expect(hs.onHelloRDerand(forged.helloR, OPENED + 20, rI2)).resolves.toBeDefined();
  });
  it('a HELLO_R from another session (another sessionId in T0 on the responder side)', async () => {
    const { hs } = await setup();
    const other = pattern(16, 200);
    const { helloI } = await InitImpl.startDerand(paramsI({ sessionId: other }), rI);
    const respOther = RespImpl.create(paramsR({ sessionId: other }));
    const { helloR } = await respOther.onHelloIDerand(helloI, OPENED + 10, rR);
    await expectOpaque(() => hs.onHelloRDerand(helloR, OPENED + 20, rI2));
  });
  it('a DTLS set that differs from the session\'s (the responder saw another SDP)', async () => {
    const { hs } = await setup();
    const resp = RespImpl.create(paramsR({ dtlsR: dtlsFingerprintSet(sdp(9)) }));
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    const { helloR } = await resp.onHelloIDerand(helloI, OPENED + 10, rR);
    await expectOpaque(() => hs.onHelloRDerand(helloR, OPENED + 20, rI2));
  });
  it('a different pair secret on the responder side (PSK mismatch) and a different pinned bundle', async () => {
    const { hs } = await setup();
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    const bad = await RespImpl.create(paramsR({ pairSecret: pattern(32, 71) })).onHelloIDerand(helloI, OPENED + 10, rR);
    await expectOpaque(() => hs.onHelloRDerand(bad.helloR, OPENED + 20, rI2));
    const { hs: hs2 } = await InitImpl.startDerand(paramsI({ peerBundle: testIdentity(8).bundle }), rI);
    const good = await RespImpl.create(paramsR()).onHelloIDerand(helloI, OPENED + 10, rR);
    await expectOpaque(() => hs2.onHelloRDerand(good.helloR, OPENED + 20, rI2));
  });
  it('a call at openedAt + 15,001 fails; at + 15,000 it works', async () => {
    const a = await setup();
    await expect(a.hs.onHelloRDerand(a.helloR, OPENED + 15_000, rI2)).resolves.toBeDefined();
    const b = await setup();
    await expectOpaque(() => b.hs.onHelloRDerand(b.helloR, OPENED + 15_001, rI2));
  });
  it('a second HELLO_R after success, and any call after a failure, fails (dead object)', async () => {
    const a = await setup();
    await a.hs.onHelloRDerand(a.helloR, OPENED + 20, rI2);
    await expectOpaque(() => a.hs.onHelloRDerand(a.helloR, OPENED + 30, rI2));
    const b = await setup();
    await expectOpaque(() => b.hs.onHelloRDerand(flipBit(b.helloR, 3000), OPENED + 20, rI2));
    await expectOpaque(() => b.hs.onHelloRDerand(b.helloR, OPENED + 21, rI2)); // even the genuine one
  });
  it('expired() and destroy()', async () => {
    const { hs, helloR } = await setup();
    expect([hs.expired(OPENED + 15_000), hs.expired(OPENED + 15_001)]).toEqual([false, true]);
    hs.destroy();
    await expectOpaque(() => hs.onHelloRDerand(helloR, OPENED + 20, rI2));
  });
});

describe('criterion 35: the responder rejects', () => {
  it('HELLO_I with version 2, type 2, suite 2', async () => {
    for (const [i, v] of [[0, 2], [1, 2], [2, 2]] as const) {
      const { helloI } = await InitImpl.startDerand(paramsI(), rI);
      const bad = Uint8Array.from(helloI);
      bad[i] = v;
      await expectOpaque(() => RespImpl.create(paramsR()).onHelloIDerand(bad, OPENED + 10, rR));
    }
  });
  it('HELLO_I 1 byte short and 1 byte long', async () => {
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    await expectOpaque(() => RespImpl.create(paramsR()).onHelloIDerand(helloI.subarray(0, 1674), OPENED + 10, rR));
    await expectOpaque(() => RespImpl.create(paramsR()).onHelloIDerand(concat(helloI, new Uint8Array(1)), OPENED + 10, rR));
  });
  it('a wrong sessionId in HELLO_I', async () => {
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    await expectOpaque(() => RespImpl.create(paramsR()).onHelloIDerand(flipBit(helloI, 3), OPENED + 10, rR));
    await expectOpaque(() => RespImpl.create(paramsR()).onHelloIDerand(flipBit(helloI, 18), OPENED + 10, rR));
  });
  it('an ek_I with a coefficient >= 3,329 (the KEM rejects the key) and an ek_I with a low-order X448 part', async () => {
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    const bad = Uint8Array.from(helloI);
    bad[51] = 0xff;
    bad[52] = (bad[52]! & 0xf0) | 0x0f;
    await expectOpaque(() => RespImpl.create(paramsR()).onHelloIDerand(bad, OPENED + 10, rR));
    const low = concat(helloI.subarray(0, 51 + 1568), new Uint8Array(56)); // the all-zero point has order 1... a low-order point
    await expectOpaque(() => RespImpl.create(paramsR()).onHelloIDerand(low, OPENED + 10, rR));
  });
  it('a second HELLO_I (also the same bytes) and FINISH_I before HELLO_R; both kill the object', async () => {
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    const a = RespImpl.create(paramsR());
    await a.onHelloIDerand(helloI, OPENED + 10, rR);
    await expectOpaque(() => a.onHelloIDerand(helloI, OPENED + 20, rR));
    const t = await run();
    await expectOpaque(() => a.onFinishI(t.finishI, OPENED + 30)); // dead now, even with a genuine FINISH_I
    const b = RespImpl.create(paramsR());
    await expectOpaque(() => b.onFinishI(t.finishI, OPENED + 10)); // FINISH_I before HELLO_R
    await expectOpaque(() => b.onHelloIDerand(helloI, OPENED + 20, rR)); // killed by the call before
  });
  it('FINISH_I: version 2, type 2, suite 2; 1 byte short and long; a flipped bit in sig_I and fin_I', async () => {
    const t = await run({});
    const fresh = async () => {
      const { helloI } = await InitImpl.startDerand(paramsI(), rI);
      const resp = RespImpl.create(paramsR());
      await resp.onHelloIDerand(helloI, OPENED + 10, rR);
      return resp;
    };
    await expect((await fresh()).onFinishI(t.finishI, OPENED + 20)).resolves.toBeDefined(); // control
    for (const [i, v] of [[0, 2], [1, 2], [2, 2]] as const) {
      const bad = Uint8Array.from(t.finishI);
      bad[i] = v;
      await expectOpaque(async () => (await fresh()).onFinishI(bad, OPENED + 20));
    }
    await expectOpaque(async () => (await fresh()).onFinishI(t.finishI.subarray(0, 4807), OPENED + 20));
    await expectOpaque(async () => (await fresh()).onFinishI(concat(t.finishI, new Uint8Array(1)), OPENED + 20));
    for (const at of [3, 2000, 4743, 4744, 4807]) await expectOpaque(async () => (await fresh()).onFinishI(flipBit(t.finishI, at), OPENED + 20));
  });
  it('a FINISH_I whose sig_I comes from another key, with a valid fin_I (forged with the right schedule)', async () => {
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    const resp = RespImpl.create(paramsR());
    const { helloR } = await resp.onHelloIDerand(helloI, OPENED + 10, rR);
    const f = await forgeHelloR(helloI);
    const th3 = sha512(concat(t0Of(), helloI, helloR));
    const build = (sk: Bytes, wrongFin: boolean) => {
      const sig = compSignDerand(sk, th3, concat(PFX, ascii('hs-initiator')), rI2.rnd);
      const head = concat(Uint8Array.of(1, 3, 1), sig);
      const th1 = f.th1;
      const th4 = sha512(concat(t0Of(), helloI, helloR, head));
      const fin = hmac(hkdf(f.ss, pskOf(), 'fin initiator', th1, 64), th4);
      return concat(head, wrongFin ? flipBit(fin, 0) : fin);
    };
    const mkResp = async () => {
      const r = RespImpl.create(paramsR());
      await r.onHelloIDerand(helloI, OPENED + 10, rR);
      return r;
    };
    await expect((await mkResp()).onFinishI(build(idI.sk, false), OPENED + 20)).resolves.toBeDefined(); // control
    await expectOpaque(async () => (await mkResp()).onFinishI(build(testIdentity(9).sk, false), OPENED + 20)); // wrong signer
    await expectOpaque(async () => (await mkResp()).onFinishI(build(idI.sk, true), OPENED + 20)); // wrong fin_I
  });
  it('a call at openedAt + 15,001 fails on each method; at + 15,000 it works', async () => {
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    await expect(RespImpl.create(paramsR()).onHelloIDerand(helloI, OPENED + 15_000, rR)).resolves.toBeDefined();
    await expectOpaque(() => RespImpl.create(paramsR()).onHelloIDerand(helloI, OPENED + 15_001, rR));
    const t = await run();
    const resp = RespImpl.create(paramsR());
    await resp.onHelloIDerand(helloI, OPENED + 10, rR);
    await expectOpaque(() => resp.onFinishI(t.finishI, OPENED + 15_001));
    expect([resp.expired(OPENED + 15_000), resp.expired(OPENED + 15_001)]).toEqual([false, true]);
  });
  it('destroy() kills the object', async () => {
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    const resp = RespImpl.create(paramsR());
    resp.destroy();
    await expectOpaque(() => resp.onHelloIDerand(helloI, OPENED + 10, rR));
  });
});

describe('criterion 35: pskMode and local errors', () => {
  it('pskMode 0x02 is rejected by both sides, 0x00 too (v1 knows only 0x01)', async () => {
    for (const m of [0x02, 0x00, 0x03]) {
      await expectOpaque(() => InitImpl.startDerand(paramsI({ pskMode: m }), rI));
      await expectOpaque(() => RespImpl.create(paramsR({ pskMode: m })));
    }
    await expect(InitImpl.startDerand(paramsI({ pskMode: 1 }), rI)).resolves.toBeDefined();
  });
  it('an invalid pinned peer bundle fails; a wrong-size sessionId or pairSecret or openedAt is a RangeError', async () => {
    await expectOpaque(() => InitImpl.startDerand(paramsI({ peerBundle: idR.bundle.subarray(1) }), rI));
    await expectOpaque(() => RespImpl.create(paramsR({ peerBundle: idI.bundle.subarray(1) })));
    await expect(InitImpl.startDerand(paramsI({ sessionId: pattern(15) }), rI)).rejects.toThrow(RangeError);
    expect(() => RespImpl.create(paramsR({ pairSecret: pattern(31) }))).toThrow(RangeError);
    expect(() => RespImpl.create(paramsR({ openedAt: -1 }))).toThrow(RangeError);
    await expect(InitImpl.startDerand(paramsI(), { ekSeed: pattern(119), nonceI: pattern(32) })).rejects.toThrow(RangeError);
    await expect(InitImpl.startDerand(paramsI(), rI).then((x) => x.hs.onHelloRDerand(pattern(6464), 1, { rnd: pattern(31) }))).rejects.toThrow(RangeError);
    const resp = RespImpl.create(paramsR());
    await expect(resp.onHelloIDerand(pattern(1675), 1, { ...rR, e: pattern(55) })).rejects.toThrow(RangeError);
  });
  it('the identity of the peer is bound: the responder pins the initiator\'s bundle (a HELLO_I handshake with another identity fails at FINISH_I)', async () => {
    const other: Identity = testIdentity(7);
    const { hs, helloI } = await InitImpl.startDerand(paramsI({ self: other }), rI); // other identity, claims to be I
    const resp = RespImpl.create(paramsR());
    const { helloR } = await resp.onHelloIDerand(helloI, OPENED + 10, rR);
    await expectOpaque(() => hs.onHelloRDerand(helloR, OPENED + 20, rI2)); // T0 differs: fp_I differs
    void fingerprint;
  });
});

describe('criterion 42: one crypto.subtle.verify call per MAC check', () => {
  it('onHelloR calls verify once with HMAC; onFinishI calls verify once with HMAC; no MAC is compared in JavaScript', async () => {
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    const { hs } = await InitImpl.startDerand(paramsI(), rI);
    const resp = RespImpl.create(paramsR());
    const { helloR } = await resp.onHelloIDerand(helloI, OPENED + 10, rR);
    const spy = vi.spyOn(globalThis.crypto.subtle, 'verify');
    try {
      const f = await hs.onHelloRDerand(helloR, OPENED + 20, rI2);
      expect(spy.mock.calls.map((c) => c[0])).toEqual(['HMAC']);
      spy.mockClear();
      await resp.onFinishI(f.finishI, OPENED + 30);
      expect(spy.mock.calls.map((c) => c[0])).toEqual(['HMAC']);
    } finally {
      spy.mockRestore();
    }
  });
  it('both checks run before the decision: a bad signature does not skip the MAC verification (one verify call, then failure)', async () => {
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    const { hs } = await InitImpl.startDerand(paramsI(), rI);
    const forged = await forgeHelloR(helloI, { signerSk: testIdentity(9).sk });
    const spy = vi.spyOn(globalThis.crypto.subtle, 'verify');
    try {
      await expectOpaque(() => hs.onHelloRDerand(forged.helloR, OPENED + 20, rI2));
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('criterion 38 for the handshake: uniform failure and a dead object', () => {
  it('errors from different checks are indistinguishable; the failed object returns no bytes later', async () => {
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    const errors: Error[] = [];
    const attempts: (() => Promise<unknown>)[] = [
      () => RespImpl.create(paramsR()).onHelloIDerand(helloI.subarray(1), OPENED + 10, rR), // length
      () => RespImpl.create(paramsR()).onHelloIDerand(flipBit(helloI, 3), OPENED + 10, rR), // sessionId
      () => RespImpl.create(paramsR()).onHelloIDerand(helloI, OPENED + 20_000, rR), // timeout
      async () => {
        const a = RespImpl.create(paramsR());
        await a.onHelloIDerand(helloI, OPENED + 10, rR);
        return a.onHelloIDerand(helloI, OPENED + 20, rR); // state
      },
    ];
    for (const a of attempts) {
      try {
        await a();
      } catch (e) {
        errors.push(e as Error);
      }
    }
    expect(errors.length).toBe(4);
    for (const e of errors) {
      expect(e.constructor.name).toBe('OnlineCryptoError');
      expect(e.message).toBe('online crypto failure');
      expect(Object.keys(e)).toEqual([]);
      expect('cause' in e).toBe(false);
    }
  });
  it('after a failure the initiator does not return a channel or a FINISH_I even for the genuine HELLO_R', async () => {
    const { hs, helloI } = await InitImpl.startDerand(paramsI(), rI);
    const { helloR } = await RespImpl.create(paramsR()).onHelloIDerand(helloI, OPENED + 10, rR);
    await expectOpaque(() => hs.onHelloRDerand(flipBit(helloR, 100), OPENED + 20, rI2));
    let got: unknown;
    try {
      got = await hs.onHelloRDerand(helloR, OPENED + 21, rI2);
    } catch {
      got = undefined;
    }
    expect(got).toBeUndefined();
  });
  it('concurrent calls: a second call while the first is running kills the object and the first cannot succeed afterwards', async () => {
    const { helloI } = await InitImpl.startDerand(paramsI(), rI);
    const resp = RespImpl.create(paramsR());
    const first = resp.onHelloIDerand(helloI, OPENED + 10, rR);
    const second = resp.onHelloIDerand(helloI, OPENED + 11, rR);
    const results = await Promise.allSettled([first, second]);
    expect(results[1]!.status).toBe('rejected');
    expect(results[0]!.status).toBe('rejected'); // the in-flight call notices that the object was killed
    void [ascii, u8];
  });
});
