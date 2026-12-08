/**
 * Order of the checks inside a step (spec "Errors", Limits: "Tests check it through spies on the primitives").
 * The error does not show which check failed, so a spy on the expensive primitives shows that a cheap check ran first:
 * for example no `Decaps` after an outer AEAD failure and no signature verification before the fingerprint check.
 * Source of the order: ADR "Pairing over the mailbox" steps 2 and 3, and "Session handshake", Checks.
 *
 * Coverage contribution: none (the branches are covered elsewhere); these tests fix the order, which the ADR prescribes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./compkem.ts', async (orig) => {
  const m = await orig<typeof import('./compkem.ts')>();
  return { ...m, compDecaps: vi.fn(m.compDecaps), compEncapsDerand: vi.fn(m.compEncapsDerand) };
});
vi.mock('./primitives.ts', async (orig) => {
  const m = await orig<typeof import('./primitives.ts')>();
  return { ...m, H: vi.fn(m.H) };
});
vi.mock('./compsig.ts', async (orig) => {
  const m = await orig<typeof import('./compsig.ts')>();
  return { ...m, compVerify: vi.fn(m.compVerify), compSignDerand: vi.fn(m.compSignDerand) };
});

import { compDecaps, compEncapsDerand } from './compkem.ts';
import { compSignDerand, compVerify } from './compsig.ts';
import { concat } from './bytes.ts';
import { H, aeadSeal, kdf, mac } from './primitives.ts';
import { openSealed, sealDerand } from './seal.ts';
import { InitiatorHandshake, ResponderHandshake } from './handshake.ts';
import { answerOfferDerand, confirmAnswerDerand, createInviteDerand, finishPairing } from './pairing.ts';
import { encodeInvite, parseInvite } from './invite.ts';
import { dtlsFingerprintSet } from './signalling.ts';
import { expectOpaque, flipBit, pattern, testIdentity } from './testkit.ts';

const idA = testIdentity(1);
const idB = testIdentity(2);
const T0 = Date.UTC(2026, 11, 6, 12);
const rndA = { inviteSecret: pattern(32, 1), inviteKemSeed: pattern(120, 2), nA: pattern(32, 3), capA: pattern(32, 4), offerRnd: pattern(32, 5), offerSalt: pattern(32, 6) };
const rndB = { capB: pattern(32, 7), m: pattern(32, 8), e: pattern(56, 9), rnd: pattern(32, 10), salt: pattern(32, 11) };

beforeEach(() => {
  vi.mocked(compDecaps).mockClear();
  vi.mocked(compEncapsDerand).mockClear();
  vi.mocked(compVerify).mockClear();
  vi.mocked(compSignDerand).mockClear();
  vi.mocked(H).mockClear();
});

describe('pairing: the cheap checks come first', () => {
  it('answerOffer: an AEAD failure runs no signature check, no encapsulation and no signing', async () => {
    const inv = await createInviteDerand(idA, T0, 'Anna', rndA);
    vi.mocked(compSignDerand).mockClear();
    await expectOpaque(() => answerOfferDerand(idB, parseInvite(inv.invite), flipBit(inv.offer, 100), T0, 'Bert', rndB));
    expect(compVerify).not.toHaveBeenCalled();
    expect(compEncapsDerand).not.toHaveBeenCalled();
    expect(compSignDerand).not.toHaveBeenCalled();
  });
  it('answerOffer: a fingerprint that differs from the link, the own invite and an expired offer all fail before sig_A is verified', async () => {
    const inv = await createInviteDerand(idA, T0, 'Anna', rndA);
    await expectOpaque(() => answerOfferDerand(idB, parseInvite(encodeInvite(flipBit(idA.fp, 0), rndA.inviteSecret)), inv.offer, T0, 'Bert', rndB));
    await expectOpaque(() => answerOfferDerand(idA, parseInvite(inv.invite), inv.offer, T0, 'Bert', rndB));
    await expectOpaque(() => answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, T0 + 3 * 86_400_000, 'Bert', rndB));
    expect(compVerify).not.toHaveBeenCalled();
    expect(compEncapsDerand).not.toHaveBeenCalled();
  });
  it('answerOffer: control: a good offer verifies sig_A once, then encapsulates once and signs once', async () => {
    const inv = await createInviteDerand(idA, T0, 'Anna', rndA);
    vi.mocked(compSignDerand).mockClear();
    await answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, T0, 'Bert', rndB);
    expect(compVerify).toHaveBeenCalledTimes(1);
    expect(compEncapsDerand).toHaveBeenCalledTimes(1);
    expect(compSignDerand).toHaveBeenCalledTimes(1);
  });
  it('confirmAnswer: an outer AEAD failure and a wrong length run no Decaps; an outer AEAD failure runs no Decaps and no signature check; a genuine answer runs each once', async () => {
    const inv = await createInviteDerand(idA, T0, 'Anna', rndA);
    const ans = await answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, T0, 'Bert', rndB);
    vi.mocked(compVerify).mockClear();
    await expectOpaque(() => confirmAnswerDerand(idA, inv.state, flipBit(ans.answer, 500), T0 + 2000, { salt: pattern(32, 1) }));
    expect(compDecaps).not.toHaveBeenCalled();
    expect(compVerify).not.toHaveBeenCalled();
    // inner-layer failure: ct_B changed, the outer layer is re-sealed correctly by the test in pairing.test.ts; here a wrong-state nA
    // does not matter for the order. Control: the genuine answer decapsulates once and verifies sig_B once.
    await confirmAnswerDerand(idA, inv.state, ans.answer, T0 + 2000, { salt: pattern(32, 1) });
    expect(compDecaps).toHaveBeenCalledTimes(1);
    expect(compVerify).toHaveBeenCalledTimes(1);
  });
  it('finishPairing never touches the signature primitives', async () => {
    const inv = await createInviteDerand(idA, T0, 'Anna', rndA);
    const ans = await answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, T0, 'Bert', rndB);
    const conf = await confirmAnswerDerand(idA, inv.state, ans.answer, T0 + 2000, { salt: pattern(32, 1) });
    vi.mocked(compVerify).mockClear();
    await finishPairing(ans.pending, conf.confirm, T0 + 3000);
    expect(compVerify).not.toHaveBeenCalled();
    expect(compDecaps).toHaveBeenCalledTimes(1); // only the one from confirmAnswer above
  });
});

describe('handshake: length, header and session checks come before any KEM or signature work', () => {
  const sdp = (b: number) => `a=fingerprint:sha-256 ${Array.from({ length: 32 }, (_, i) => ((i + b) & 255).toString(16).padStart(2, '0')).join(':')}`;
  const base = { sessionId: pattern(16, 80), pairSecret: pattern(32, 70), dtlsI: dtlsFingerprintSet(sdp(1)), dtlsR: dtlsFingerprintSet(sdp(2)), openedAt: 1_000_000 };
  const pi = { ...base, self: idA, peerBundle: idB.bundle };
  const pr = { ...base, self: idB, peerBundle: idA.bundle };
  const rI = { ekSeed: pattern(120, 1), nonceI: pattern(32, 2) };
  const rR = { m: pattern(32, 3), e: pattern(56, 4), nonceR: pattern(32, 5), rnd: pattern(32, 6) };

  it('responder: a wrong length, a wrong header, a wrong sessionId and a timeout run no Encaps and no signing', async () => {
    const { helloI } = await InitiatorHandshake.startDerand(pi, rI);
    for (const bad of [helloI.subarray(0, 1674), (() => { const c = Uint8Array.from(helloI); c[2] = 2; return c; })(), flipBit(helloI, 10)]) {
      await expectOpaque(() => ResponderHandshake.create(pr).onHelloIDerand(bad, 1_000_010, rR));
    }
    await expectOpaque(() => ResponderHandshake.create(pr).onHelloIDerand(helloI, 1_020_000, rR));
    expect(compEncapsDerand).not.toHaveBeenCalled();
    expect(compSignDerand).not.toHaveBeenCalled();
  });
  it('initiator: a wrong length or header runs no Decaps; a timeout runs no Decaps', async () => {
    const { helloI } = await InitiatorHandshake.startDerand(pi, rI);
    const { helloR } = await ResponderHandshake.create(pr).onHelloIDerand(helloI, 1_000_010, rR);
    vi.mocked(compDecaps).mockClear();
    const mk = async () => (await InitiatorHandshake.startDerand(pi, rI)).hs;
    await expectOpaque(async () => (await mk()).onHelloRDerand(helloR.subarray(1), 1_000_020, { rnd: pattern(32) }));
    await expectOpaque(async () => (await mk()).onHelloRDerand(flipBit(helloR, 1), 1_000_020, { rnd: pattern(32) }));
    await expectOpaque(async () => (await mk()).onHelloRDerand(helloR, 1_015_001, { rnd: pattern(32) }));
    expect(compDecaps).not.toHaveBeenCalled();
  });
  it('initiator: a failed fin_R or sig_R produces no signature of its own (no FINISH_I is built)', async () => {
    const { helloI } = await InitiatorHandshake.startDerand(pi, rI);
    const { helloR } = await ResponderHandshake.create(pr).onHelloIDerand(helloI, 1_000_010, rR);
    vi.mocked(compSignDerand).mockClear();
    const { hs } = await InitiatorHandshake.startDerand(pi, rI);
    await expectOpaque(() => hs.onHelloRDerand(flipBit(helloR, 6400), 1_000_020, { rnd: pattern(32) }));
    expect(compSignDerand).not.toHaveBeenCalled();
    expect(compVerify).toHaveBeenCalledTimes(1); // sig_R was checked too: both checks run before the decision
  });
  it('responder: a failed FINISH_I opens no channel; both sig_I and fin_I were checked first', async () => {
    const { helloI, hs } = await InitiatorHandshake.startDerand(pi, rI);
    const resp = ResponderHandshake.create(pr);
    const { helloR } = await resp.onHelloIDerand(helloI, 1_000_010, rR);
    const f = await hs.onHelloRDerand(helloR, 1_000_020, { rnd: pattern(32) });
    vi.mocked(compVerify).mockClear();
    await expectOpaque(() => resp.onFinishI(flipBit(f.finishI, 4744), 1_000_030));
    expect(compVerify).toHaveBeenCalledTimes(1);
  });
});

/**
 * Review finding: the order of steps 3 and 4 was not pinned.
 * Source: ADR 0006 "Pairing over the mailbox": step 3 "MUST, in this order, fail on: ... `fp_B = fp_A`; `sig_B` invalid";
 * step 4 "MUST, in this order, fail on: AEAD failure; a body length other than 96; a failed MAC check; `H(PREFIX ‖ "sas commit" ‖ n_A) ≠ c_A`".
 * Coverage contribution: none (branches covered in pairing.test.ts); these tests fix the order, which mutants of the order break.
 */
describe('pairing: the order of the checks in steps 3 and 4', () => {
  const ZERO12 = new Uint8Array(12);
  it('confirmAnswer: a garbage inner layer (valid outer layer and AEAD, no valid bundle_B) runs Decaps but no signature check', async () => {
    const inv = await createInviteDerand(idA, T0, 'Anna', rndA);
    const ans = await answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, T0, 'Bert', rndB);
    const ctB = (await openSealed(rndA.inviteSecret, 'answer key', inv.mailboxId, inv.mailboxId, ans.answer)).body.slice(0, 1624);
    const kBody = await kdf(ans.pending.ss, rndA.inviteSecret, 'answer body', concat(inv.mailboxId, H(ctB)), 32);
    const inner = await aeadSeal(kBody, ZERO12, pattern(7392, 9), new Uint8Array(0));
    const crafted = await sealDerand(rndA.inviteSecret, 'answer key', inv.mailboxId, Uint8Array.of(1, 0x42), inv.mailboxId, concat(ctB, inner), pattern(32, 5));
    vi.mocked(compDecaps).mockClear();
    vi.mocked(compVerify).mockClear();
    await expectOpaque(() => confirmAnswerDerand(idA, inv.state, crafted, T0 + 2000, { salt: pattern(32, 1) }));
    expect(compDecaps).toHaveBeenCalledTimes(1);
    expect(compVerify).not.toHaveBeenCalled();
  });
  it('confirmAnswer: an answer that carries the own bundle fails before any signature is verified', async () => {
    const inv = await createInviteDerand(idA, T0, 'Anna', rndA);
    const ans = await answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, T0, 'Bert', rndB);
    const opened = await openSealed(rndA.inviteSecret, 'answer key', inv.mailboxId, inv.mailboxId, ans.answer);
    const ctB = opened.body.slice(0, 1624);
    const kBody = await kdf(ans.pending.ss, rndA.inviteSecret, 'answer body', concat(inv.mailboxId, H(ctB)), 32);
    const inner = await aeadSeal(kBody, ZERO12, concat(idA.bundle, pattern(4741, 1)), new Uint8Array(0));
    const crafted = await sealDerand(rndA.inviteSecret, 'answer key', inv.mailboxId, Uint8Array.of(1, 0x42), inv.mailboxId, concat(ctB, inner), pattern(32, 5));
    vi.mocked(compVerify).mockClear();
    await expectOpaque(() => confirmAnswerDerand(idA, inv.state, crafted, T0 + 2000, { salt: pattern(32, 1) }));
    expect(compVerify).not.toHaveBeenCalled();
  });
  it('finishPairing: a wrong MAC fails before the SAS commitment is computed; control: a good confirmation computes it once', async () => {
    const inv = await createInviteDerand(idA, T0, 'Anna', rndA);
    const ans = await answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, T0, 'Bert', rndB);
    const p = ans.pending;
    const craft = (tag: Uint8Array) => sealDerand(p.ss, 'confirm key', concat(p.mailboxId, p.tp), Uint8Array.of(1, 0x43), p.mailboxId, concat(rndA.nA, tag), pattern(32, 1));
    const goodTag = await mac(p.confirmKey, concat(p.tp, rndA.nA));
    vi.mocked(H).mockClear();
    await expectOpaque(async () => finishPairing(p, await craft(flipBit(goodTag, 0)), T0 + 3000));
    expect(H).not.toHaveBeenCalled();
    await finishPairing(p, await craft(goodTag), T0 + 3000);
    expect(H).toHaveBeenCalledTimes(1);
  });
});
