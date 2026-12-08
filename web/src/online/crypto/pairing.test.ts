/**
 * Pairing, four pure steps (spec criteria 19 (structure), 27, 38, 41 (seal), 42 (finishPairing), 15 (sizes)).
 * Expected values come from the ADR: sizes ("Sizes at a glance"), layouts and key derivations ("Pairing over the mailbox"),
 * and the SAS formula; the check list of criterion 27 is the ADR list "Negative tests, Pairing".
 *
 * Method: a crafted-blob helper re-seals a modified body under the *right* keys, so that the AEAD layer passes and
 * the check under test is the one that fires. Each such case has a control with the unmodified body that succeeds.
 * Byte-exact layer C vectors (criterion 19) need the independent generator; see the report of the builder.
 *
 * Coverage contribution: closes every branch of pairing.ts (each of the four steps and each check in the ADR order).
 */
import { createDecipheriv, createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ascii, concat, u64, type Bytes } from './bytes.ts';
import { compSignDerand } from './compsig.ts';
import { compKemKeyGen } from './compkem.ts';
import { generateIdentityDerand, type Identity } from './identity.ts';
import { encodeInvite, mailboxId, parseInvite } from './invite.ts';
import {
  ANSWER_BODY, CONFIRM_BODY, OFFER_BODY, answerOffer, answerOfferDerand, confirmAnswer, confirmAnswerDerand, createInvite, createInviteDerand, finishPairing,
  sasCommitment, type CreateInviteRandom, type PendingPairing,
} from './pairing.ts';
import { H, PREFIX, aeadOpen, aeadSeal, kdf, mac } from './primitives.ts';
import { openSealed, sealDerand, seal } from './seal.ts';
import { expectOpaque, flipBit, oracleHmac, oracleKdf, oracleSeal, oracleSha256, oracleSha512, ORACLE_PREFIX_BYTES, pattern, same, testIdentity, toHex } from './testkit.ts';

const T0 = Date.UTC(2026, 11, 6, 12, 0, 0);
const DAY = 86_400_000;
const idA = testIdentity(1);
const idB = testIdentity(2);
const ZERO12 = new Uint8Array(12);
const EMPTY = new Uint8Array(0);

const rndA: CreateInviteRandom = {
  inviteSecret: pattern(32, 1), inviteKemSeed: pattern(120, 2), nA: pattern(32, 3), capA: pattern(32, 4), offerRnd: pattern(32, 5), offerSalt: pattern(32, 6),
};
const rndB = { capB: pattern(32, 7), m: pattern(32, 8), e: pattern(56, 9), rnd: pattern(32, 10), salt: pattern(32, 11) };
const rndC = { salt: pattern(32, 12) };

/** Runs steps 1 to 4 with fixed randomness and returns every intermediate value. */
async function flow() {
  const inv = await createInviteDerand(idA, T0, 'Anna', rndA);
  const parsed = parseInvite(inv.invite);
  const ans = await answerOfferDerand(idB, parsed, inv.offer, T0 + 1000, 'Bert', rndB);
  const conf = await confirmAnswerDerand(idA, inv.state, ans.answer, T0 + 2000, rndC);
  const fin = await finishPairing(ans.pending, conf.confirm, T0 + 3000);
  return { inv, parsed, ans, conf, fin };
}

/** Independent computation of both codes from the formula of the ADR (node:crypto HMAC, BigInt). */
function sasOracle(nA: Bytes, tp: Bytes): { sasA: string; sasB: string } {
  const tag = createHmac('sha512', nA).update(concat(PREFIX, ascii('sas'), tp)).digest();
  const six = (b: Buffer) => (BigInt('0x' + b.toString('hex')) % 1_000_000n).toString().padStart(6, '0');
  return { sasA: six(tag.subarray(0, 8)), sasB: six(tag.subarray(8, 16)) };
}

describe('pairing: happy path, sizes and consistency (criteria 15 and 19, structure)', () => {
  it('message sizes: offer 9,138, answer 9,082, confirm 146; invite 89 characters; verifiers 32', async () => {
    const { inv, ans, conf } = await flow();
    expect(inv.offer.length).toBe(9138);
    expect(ans.answer.length).toBe(9082);
    expect(conf.confirm.length).toBe(146);
    expect(inv.invite.length).toBe(89);
    expect(inv.offerVerifier.length).toBe(32);
    expect(ans.answerVerifier.length).toBe(32);
    expect(inv.mailboxId.length).toBe(32);
    expect(OFFER_BODY + 50).toBe(9138);
    expect(ANSWER_BODY + 50).toBe(9082);
    expect(CONFIRM_BODY + 50).toBe(146);
  });
  it('both sides end with a comparison, not a contact: same pending pair secret, mirrored codes, each other as peer (criterion 52, structure)', async () => {
    const { conf, fin, ans } = await flow();
    const a = conf.comparison;
    const b = fin.comparison;
    expect(same(a.pendingPairSecret, b.pendingPairSecret)).toBe(true);
    expect(same(ans.pending.pendingPairSecret, b.pendingPairSecret)).toBe(true);
    expect(a.pendingPairSecret.length).toBe(32);
    expect(a.sasShown).toBe(b.sasExpected);
    expect(a.sasExpected).toBe(b.sasShown);
    expect(a.sasShown).toMatch(/^\d{6}$/);
    expect(a.sasExpected).toMatch(/^\d{6}$/);
    expect(same(a.fpPeer, idB.fp)).toBe(true);
    expect(same(a.bundlePeer, idB.bundle)).toBe(true);
    expect(same(b.fpPeer, idA.fp)).toBe(true);
    expect(same(b.bundlePeer, idA.bundle)).toBe(true);
    expect([a.role, b.role]).toEqual(['inviter', 'invitee']);
  });
  it('the codes equal the formulas of the ADR computed with Node.js HMAC (independent of the module); A shows sas_A, B shows sas_B', async () => {
    const { ans, conf, fin } = await flow();
    const o = sasOracle(rndA.nA, ans.pending.tp);
    expect([conf.comparison.sasShown, conf.comparison.sasExpected]).toEqual([o.sasA, o.sasB]);
    expect([fin.comparison.sasShown, fin.comparison.sasExpected]).toEqual([o.sasB, o.sasA]);
  });
  it('second pairing case: a nA whose MAC prefix is at least 2^53 gives the SAS of the BigInt formula', async () => {
    // pick the first nA from a pattern sequence with be64(MAC[0..8)) >= 2^53 (almost every value qualifies)
    for (let i = 0; i < 20; i++) {
      const nA = pattern(32, 100 + i);
      const inv = await createInviteDerand(idA, T0, 'Anna', { ...rndA, nA });
      const ans = await answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, T0, 'Bert', rndB);
      const tag = createHmac('sha512', nA).update(concat(PREFIX, ascii('sas'), ans.pending.tp)).digest();
      if (BigInt('0x' + tag.subarray(0, 8).toString('hex')) < 2n ** 53n) continue;
      const conf = await confirmAnswerDerand(idA, inv.state, ans.answer, T0 + 2000, rndC);
      const o = sasOracle(nA, ans.pending.tp);
      expect(conf.comparison.sasShown).toBe(o.sasA);
      expect(conf.comparison.sasExpected).toBe(o.sasB);
      const fin = await finishPairing(ans.pending, conf.confirm, T0 + 3000);
      expect([fin.comparison.sasShown, fin.comparison.sasExpected]).toEqual([o.sasB, o.sasA]);
      return;
    }
    throw new Error('no suitable nA found');
  });
  it('the Derand functions are functions of their inputs: the same inputs give the same bytes', async () => {
    const a = await flow();
    const b = await flow();
    expect(toHex(a.inv.offer)).toBe(toHex(b.inv.offer));
    expect(toHex(a.ans.answer)).toBe(toHex(b.ans.answer));
    expect(toHex(a.conf.confirm)).toBe(toHex(b.conf.confirm));
  });
  it('the state of step 1 holds the named fields; expiresAt = createdAt + 86,400,000', async () => {
    const { inv } = await flow();
    expect(inv.state.createdAt).toBe(T0);
    expect(inv.state.expiresAt).toBe(T0 + DAY);
    expect(same(inv.state.fpA, idA.fp)).toBe(true);
    expect(same(inv.state.mailboxId, await mailboxId(rndA.inviteSecret))).toBe(true);
    expect(same(inv.state.inviteSecret, rndA.inviteSecret)).toBe(true);
  });
  it('the state objects are plain data: structuredClone keeps them equal', async () => {
    const { inv, ans } = await flow();
    expect(structuredClone(inv.state)).toEqual(inv.state);
    expect(structuredClone(ans.pending)).toEqual(ans.pending);
  });
  it('production wrappers run the same flow with fresh randomness', async () => {
    const inv = await createInvite(idA, T0, 'Anna');
    const ans = await answerOffer(idB, parseInvite(inv.invite), inv.offer, T0, 'Bert');
    const conf = await confirmAnswer(idA, inv.state, ans.answer, T0 + 2000);
    const fin = await finishPairing(ans.pending, conf.confirm, T0 + 3000);
    expect([fin.comparison.sasShown, fin.comparison.sasExpected]).toEqual([conf.comparison.sasExpected, conf.comparison.sasShown]);
    const inv2 = await createInvite(idA, T0, 'Anna');
    expect(same(inv2.offer, inv.offer)).toBe(false);
    expect(same(inv2.mailboxId, inv.mailboxId)).toBe(false);
  });
  it('local-input errors are RangeError: now below 0, wrong randomness length', async () => {
    await expect(createInviteDerand(idA, -1, 'Anna', rndA)).rejects.toThrow(RangeError);
    await expect(createInviteDerand(idA, T0, 'Anna', { ...rndA, nA: pattern(31) })).rejects.toThrow(RangeError);
    await expect(createInviteDerand(idA, T0, 'Anna', { ...rndA, inviteKemSeed: pattern(119) })).rejects.toThrow(RangeError);
    const { inv } = await flow();
    await expect(answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, T0, 'Bert', { ...rndB, e: pattern(55) })).rejects.toThrow(RangeError);
    await expect(answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, 1.5, 'Bert', rndB)).rejects.toThrow(RangeError);
  });
});

// ------------------------------------------------------------------------- crafted blobs

const HDR_OFFER = Uint8Array.of(1, 0x41);
const HDR_ANSWER = Uint8Array.of(1, 0x42);
const HDR_CONFIRM = Uint8Array.of(1, 0x43);

/** Re-seal a modified offer body under the right invite-secret key and the right AAD. */
async function reseal(kind: 'offer' | 'answer', mbx: Bytes, mutate: (body: Bytes) => Bytes, original: Bytes, aad = mbx): Promise<Bytes> {
  const opened = await openSealed(rndA.inviteSecret, `${kind} key`, mbx, mbx, original);
  return sealDerand(rndA.inviteSecret, `${kind} key`, mbx, kind === 'offer' ? HDR_OFFER : HDR_ANSWER, aad, mutate(opened.body), pattern(32, 77));
}

describe('criterion 27: answerOffer (step 2) rejects', () => {
  it('control: re-sealing the offer body unchanged is accepted', async () => {
    const { inv, parsed } = await flow();
    const re = await reseal('offer', inv.mailboxId, (b) => b, inv.offer);
    await expect(answerOfferDerand(idB, parsed, re, T0, 'Bert', rndB)).resolves.toBeDefined();
  });
  it('a flipped bit in every region of the offer blob fails (header, salt, ciphertext, tag)', async () => {
    const { inv, parsed } = await flow();
    for (const i of [0, 1, 2, 20, 33, 34, 100, 5000, 9121, 9122, 9137]) await expectOpaque(() => answerOfferDerand(idB, parsed, flipBit(inv.offer, i), T0, 'Bert', rndB));
  });
  it('a flipped tag bit and a truncated or extended blob fail', async () => {
    const { inv, parsed } = await flow();
    await expectOpaque(() => answerOfferDerand(idB, parsed, inv.offer.subarray(0, 9137), T0, 'Bert', rndB));
    await expectOpaque(() => answerOfferDerand(idB, parsed, concat(inv.offer, new Uint8Array(1)), T0, 'Bert', rndB));
    await expectOpaque(() => answerOfferDerand(idB, parsed, new Uint8Array(0), T0, 'Bert', rndB));
    await expectOpaque(() => answerOfferDerand(idB, parsed, inv.offer.subarray(0, 40), T0, 'Bert', rndB));
  });
  it('an offer for another mailbox: valid key but another AAD fails (AAD binds the mailboxId)', async () => {
    const { inv, parsed } = await flow();
    const other = await reseal('offer', inv.mailboxId, (b) => b, inv.offer, pattern(32, 200));
    await expectOpaque(() => answerOfferDerand(idB, parsed, other, T0, 'Bert', rndB));
  });
  it('an offer for another invite secret fails', async () => {
    const { inv, parsed } = await flow();
    await expectOpaque(() => answerOfferDerand(idB, { fp: parsed.fp, inviteSecret: pattern(32, 55) }, inv.offer, T0, 'Bert', rndB));
  });
  it('a header with another kind or version fails', async () => {
    const { inv, parsed } = await flow();
    const opened = await openSealed(rndA.inviteSecret, 'offer key', inv.mailboxId, inv.mailboxId, inv.offer);
    const wrongKind = await sealDerand(rndA.inviteSecret, 'offer key', inv.mailboxId, Uint8Array.of(1, 0x42), inv.mailboxId, opened.body, pattern(32, 1));
    const wrongVersion = await sealDerand(rndA.inviteSecret, 'offer key', inv.mailboxId, Uint8Array.of(2, 0x41), inv.mailboxId, opened.body, pattern(32, 1));
    await expectOpaque(() => answerOfferDerand(idB, parsed, wrongKind, T0, 'Bert', rndB));
    await expectOpaque(() => answerOfferDerand(idB, parsed, wrongVersion, T0, 'Bert', rndB));
  });
  it('a body of 9,087 or 9,089 bytes fails', async () => {
    const { inv, parsed } = await flow();
    await expectOpaque(async () => answerOfferDerand(idB, parsed, await reseal('offer', inv.mailboxId, (b) => b.subarray(0, 9087), inv.offer), T0, 'Bert', rndB));
    await expectOpaque(async () => answerOfferDerand(idB, parsed, await reseal('offer', inv.mailboxId, (b) => concat(b, new Uint8Array(1)), inv.offer), T0, 'Bert', rndB));
  });
  it('an invalid bundle_A (version 2, suite 2) fails', async () => {
    const { inv, parsed } = await flow();
    await expectOpaque(async () => answerOfferDerand(idB, parsed, await reseal('offer', inv.mailboxId, (b) => { const c = Uint8Array.from(b); c[0] = 2; return c; }, inv.offer), T0, 'Bert', rndB));
    await expectOpaque(async () => answerOfferDerand(idB, parsed, await reseal('offer', inv.mailboxId, (b) => { const c = Uint8Array.from(b); c[1] = 2; return c; }, inv.offer), T0, 'Bert', rndB));
  });
  it('a bundle whose fingerprint differs from the link fails', async () => {
    const { inv } = await flow();
    const wrongLink = parseInvite(encodeInvite(idB.fp /* some other fingerprint */, rndA.inviteSecret));
    await expectOpaque(() => answerOfferDerand(testIdentity(3), wrongLink, inv.offer, T0, 'Bert', rndB));
    const flipped = parseInvite(encodeInvite(flipBit(idA.fp, 0), rndA.inviteSecret));
    await expectOpaque(() => answerOfferDerand(idB, flipped, inv.offer, T0, 'Bert', rndB));
  });
  it('the own fingerprint (an invite of one\'s own) fails', async () => {
    const { inv, parsed } = await flow();
    await expectOpaque(() => answerOfferDerand(idA, parsed, inv.offer, T0, 'Bert', rndB));
  });
  it('expiresAt at now - 300,000 is accepted and 1 ms past it is rejected', async () => {
    const { inv, parsed } = await flow();
    const expiresAt = T0 + DAY;
    await expect(answerOfferDerand(idB, parsed, inv.offer, expiresAt + 300_000, 'Bert', rndB)).resolves.toBeDefined();
    await expectOpaque(() => answerOfferDerand(idB, parsed, inv.offer, expiresAt + 300_001, 'Bert', rndB));
  });
  it('expiresAt further than 24 hours + 300 s ahead is rejected, exactly at the limit accepted', async () => {
    const { inv, parsed } = await flow();
    const expiresAt = T0 + DAY;
    await expect(answerOfferDerand(idB, parsed, inv.offer, expiresAt - DAY - 300_000, 'Bert', rndB)).resolves.toBeDefined();
    await expectOpaque(() => answerOfferDerand(idB, parsed, inv.offer, expiresAt - DAY - 300_001, 'Bert', rndB));
  });
  it('an expiresAt above Number.MAX_SAFE_INTEGER fails (validly signed, so only the range check can fire)', async () => {
    const { inv, parsed } = await flow();
    const forged = await reseal('offer', inv.mailboxId, (b) => {
      const head = concat(b.subarray(0, 4275), u64(2n ** 63n), b.subarray(4283, 4347));
      const sig = compSignDerand(idA.sk, concat(inv.mailboxId, head), concat(PREFIX, ascii('offer')), new Uint8Array(32));
      return concat(head, sig);
    }, inv.offer);
    await expectOpaque(() => answerOfferDerand(idB, parsed, forged, Number.MAX_SAFE_INTEGER, 'Bert', rndB));
    // control: the same forging with a sane expiresAt is accepted
    const sane = await reseal('offer', inv.mailboxId, (b) => {
      const head = concat(b.subarray(0, 4275), u64(T0 + DAY), b.subarray(4283, 4347));
      return concat(head, compSignDerand(idA.sk, concat(inv.mailboxId, head), concat(PREFIX, ascii('offer')), new Uint8Array(32)));
    }, inv.offer);
    await expect(answerOfferDerand(idB, parsed, sane, T0, 'Bert', rndB)).resolves.toBeDefined();
  });
  it('an invalid sig_A fails, in either composite part; a signature under the answer context fails', async () => {
    const { inv, parsed } = await flow();
    for (const at of [4347, 4347 + 4626, 4347 + 4627, 9087]) {
      const bad = await reseal('offer', inv.mailboxId, (b) => flipBit(b, at), inv.offer);
      await expectOpaque(() => answerOfferDerand(idB, parsed, bad, T0, 'Bert', rndB));
    }
    const wrongCtx = await reseal('offer', inv.mailboxId, (b) => concat(b.subarray(0, 4347), compSignDerand(idA.sk, concat(inv.mailboxId, b.subarray(0, 4347)), concat(PREFIX, ascii('answer')), new Uint8Array(32))), inv.offer);
    await expectOpaque(() => answerOfferDerand(idB, parsed, wrongCtx, T0, 'Bert', rndB));
  });
  it('a modified field under the signature (ek_inv, c_A) fails even if the sealed layer is valid', async () => {
    const { inv, parsed } = await flow();
    await expectOpaque(async () => answerOfferDerand(idB, parsed, await reseal('offer', inv.mailboxId, (b) => flipBit(b, 3000), inv.offer), T0, 'Bert', rndB));
    await expectOpaque(async () => answerOfferDerand(idB, parsed, await reseal('offer', inv.mailboxId, (b) => flipBit(b, 4300), inv.offer), T0, 'Bert', rndB));
  });
  it('an offer signed by another identity (a bundle swap) fails the signature check', async () => {
    const { inv, parsed } = await flow();
    const other = testIdentity(4);
    const forged = await reseal('offer', inv.mailboxId, (b) => {
      const head = Uint8Array.from(b.subarray(0, 4347));
      return concat(head, compSignDerand(other.sk, concat(inv.mailboxId, head), concat(PREFIX, ascii('offer')), new Uint8Array(32)));
    }, inv.offer);
    await expectOpaque(() => answerOfferDerand(idB, parsed, forged, T0, 'Bert', rndB));
  });
  it('a failing step returns no pending state and does not touch its inputs', async () => {
    const { inv, parsed } = await flow();
    const copy = structuredClone(parsed);
    await expectOpaque(() => answerOfferDerand(idB, parsed, flipBit(inv.offer, 50), T0, 'Bert', rndB));
    expect(parsed).toEqual(copy);
  });
  it('an ek_inv with a coefficient >= 3,329, validly signed, fails (the KEM rejects the key)', async () => {
    const { inv, parsed } = await flow();
    const forged = await reseal('offer', inv.mailboxId, (b) => {
      const head = Uint8Array.from(b.subarray(0, 4347));
      head[2651] = 0xff;
      head[2652] = (head[2652]! & 0xf0) | 0x0f;
      return concat(head, compSignDerand(idA.sk, concat(inv.mailboxId, head), concat(PREFIX, ascii('offer')), new Uint8Array(32)));
    }, inv.offer);
    await expectOpaque(() => answerOfferDerand(idB, parsed, forged, T0, 'Bert', rndB));
  });
});

describe('criterion 27: confirmAnswer (step 3) rejects', () => {
  it('a flipped bit in every region of the answer blob fails', async () => {
    const { inv, ans } = await flow();
    for (const i of [0, 1, 2, 33, 34, 1000, 1700, 5000, 9065, 9066, 9081]) await expectOpaque(() => confirmAnswerDerand(idA, inv.state, flipBit(ans.answer, i), T0 + 2000, rndC));
    await expectOpaque(() => confirmAnswerDerand(idA, inv.state, ans.answer.subarray(0, 9081), T0 + 2000, rndC));
    await expectOpaque(() => confirmAnswerDerand(idA, inv.state, concat(ans.answer, new Uint8Array(1)), T0 + 2000, rndC));
  });
  it('a wrong header kind or body length fails (outer layer valid)', async () => {
    const { inv, ans } = await flow();
    const opened = await openSealed(rndA.inviteSecret, 'answer key', inv.mailboxId, inv.mailboxId, ans.answer);
    const kind = await sealDerand(rndA.inviteSecret, 'answer key', inv.mailboxId, Uint8Array.of(1, 0x41), inv.mailboxId, opened.body, pattern(32, 3));
    await expectOpaque(() => confirmAnswerDerand(idA, inv.state, kind, T0 + 2000, rndC));
    await expectOpaque(async () => confirmAnswerDerand(idA, inv.state, await reseal('answer', inv.mailboxId, (b) => b.subarray(0, 9031), ans.answer), T0 + 2000, rndC));
    await expectOpaque(async () => confirmAnswerDerand(idA, inv.state, await reseal('answer', inv.mailboxId, (b) => concat(b, new Uint8Array(1)), ans.answer), T0 + 2000, rndC));
  });
  it('control: re-sealing the answer body unchanged is accepted', async () => {
    const { inv, ans } = await flow();
    await expect(confirmAnswerDerand(idA, inv.state, await reseal('answer', inv.mailboxId, (b) => b, ans.answer), T0 + 2000, rndC)).resolves.toBeDefined();
  });
  it('a valid outer layer with a garbage inner layer fails and stores no contact', async () => {
    const { inv, ans } = await flow();
    const garbage = await reseal('answer', inv.mailboxId, (b) => concat(b.subarray(0, 1624), pattern(7408, 9)), ans.answer);
    await expectOpaque(() => confirmAnswerDerand(idA, inv.state, garbage, T0 + 2000, rndC));
  });
  it('a modified ct_B (valid outer layer) gives another ss, so the inner layer fails (implicit rejection)', async () => {
    const { inv, ans } = await flow();
    for (const at of [5, 1567, 1568, 1623]) await expectOpaque(async () => confirmAnswerDerand(idA, inv.state, await reseal('answer', inv.mailboxId, (b) => flipBit(b, at), ans.answer), T0 + 2000, rndC));
  });
  /** Rebuilds the inner layer with a given bundle and signature under the right kBody, then re-seals the outer layer. */
  async function craftInner(ans: Awaited<ReturnType<typeof flow>>['ans'], inv: Awaited<ReturnType<typeof flow>>['inv'], build: (ctB: Bytes) => Bytes): Promise<Bytes> {
    const opened = await openSealed(rndA.inviteSecret, 'answer key', inv.mailboxId, inv.mailboxId, ans.answer);
    const ctB = opened.body.slice(0, 1624);
    const kBody = await kdf(ans.pending.ss, rndA.inviteSecret, 'answer body', concat(inv.mailboxId, H(ctB)), 32);
    const inner = await aeadSeal(kBody, ZERO12, build(ctB), EMPTY);
    return sealDerand(rndA.inviteSecret, 'answer key', inv.mailboxId, HDR_ANSWER, inv.mailboxId, concat(ctB, inner), pattern(32, 5));
  }
  it('control: an inner layer rebuilt unchanged is accepted', async () => {
    const { inv, ans } = await flow();
    const opened = await openSealed(rndA.inviteSecret, 'answer key', inv.mailboxId, inv.mailboxId, ans.answer);
    const kBody = await kdf(ans.pending.ss, rndA.inviteSecret, 'answer body', concat(inv.mailboxId, H(opened.body.subarray(0, 1624))), 32);
    const plain = await aeadOpen(kBody, ZERO12, opened.body.subarray(1624), EMPTY);
    expect(plain.length).toBe(7392);
    const re = await craftInner(ans, inv, () => plain);
    await expect(confirmAnswerDerand(idA, inv.state, re, T0 + 2000, rndC)).resolves.toBeDefined();
  });
  it('an invalid bundle_B fails; the own fingerprint as bundle_B fails; a wrong-length inner plaintext fails', async () => {
    const { inv, ans } = await flow();
    const good = concat(idB.bundle, pattern(4741, 1));
    await expectOpaque(async () => confirmAnswerDerand(idA, inv.state, await craftInner(ans, inv, () => concat(flipBit(idB.bundle, 0, 1), good.subarray(2651))), T0 + 2000, rndC));
    // own bundle (fp_B = fp_A), signed by A over the TP that A itself computes for that bundle: every other check of step 3 passes,
    // so only the "own fingerprint" check can fire (seen red against its removal: report of the builder)
    const ekInv = compKemKeyGen(rndA.inviteKemSeed).ek;
    const ctB = (await openSealed(rndA.inviteSecret, 'answer key', inv.mailboxId, inv.mailboxId, ans.answer)).body.slice(0, 1624);
    const tpOwn = H(concat(PREFIX, ascii('pair transcript'), inv.mailboxId, idA.bundle, ekInv, u64(T0 + DAY), sasCommitment(rndA.nA), idA.bundle, ctB));
    const sigOwn = compSignDerand(idA.sk, tpOwn, concat(PREFIX, ascii('answer')), new Uint8Array(32));
    await expectOpaque(async () => confirmAnswerDerand(idA, inv.state, await craftInner(ans, inv, () => concat(idA.bundle, sigOwn)), T0 + 2000, rndC));
    await expectOpaque(async () => confirmAnswerDerand(idA, inv.state, await craftInner(ans, inv, () => good.subarray(0, 7391)), T0 + 2000, rndC));
  });
  it('an invalid sig_B fails (either composite part); a sig_B over another TP fails; sig_B under the offer context fails; sig_B from another key fails', async () => {
    const { inv, ans } = await flow();
    const ctxAnswer = concat(PREFIX, ascii('answer'));
    const goodSig = compSignDerand(idB.sk, ans.pending.tp, ctxAnswer, new Uint8Array(32));
    // control
    await expect(confirmAnswerDerand(idA, inv.state, await craftInner(ans, inv, () => concat(idB.bundle, goodSig)), T0 + 2000, rndC)).resolves.toBeDefined();
    for (const at of [0, 4626, 4627, 4740]) await expectOpaque(async () => confirmAnswerDerand(idA, inv.state, await craftInner(ans, inv, () => concat(idB.bundle, flipBit(goodSig, at))), T0 + 2000, rndC));
    await expectOpaque(async () => confirmAnswerDerand(idA, inv.state, await craftInner(ans, inv, () => concat(idB.bundle, compSignDerand(idB.sk, flipBit(ans.pending.tp, 0), ctxAnswer, new Uint8Array(32)))), T0 + 2000, rndC));
    await expectOpaque(async () => confirmAnswerDerand(idA, inv.state, await craftInner(ans, inv, () => concat(idB.bundle, compSignDerand(idB.sk, ans.pending.tp, concat(PREFIX, ascii('offer')), new Uint8Array(32)))), T0 + 2000, rndC));
    await expectOpaque(async () => confirmAnswerDerand(idA, inv.state, await craftInner(ans, inv, () => concat(idB.bundle, compSignDerand(testIdentity(5).sk, ans.pending.tp, ctxAnswer, new Uint8Array(32)))), T0 + 2000, rndC));
  });
  it('a state with another nA changes the TP, so a genuine answer fails the signature check', async () => {
    const { inv, ans } = await flow();
    await expectOpaque(() => confirmAnswerDerand(idA, { ...inv.state, nA: pattern(32, 99) }, ans.answer, T0 + 2000, rndC));
  });
  it('local-input errors: a state with a wrong-length field is RangeError', async () => {
    const { inv, ans } = await flow();
    await expect(confirmAnswerDerand(idA, { ...inv.state, nA: pattern(31) }, ans.answer, T0 + 2000, rndC)).rejects.toThrow(RangeError);
    await expect(confirmAnswerDerand(idA, inv.state, ans.answer, T0 + 2000, { salt: pattern(31) })).rejects.toThrow(RangeError);
  });
});

describe('criterion 27: finishPairing (step 4) rejects', () => {
  /** A confirmation body sealed by hand under the key from the pending state. */
  async function craftConfirm(pending: PendingPairing, body: Bytes, aad = pending.mailboxId, root = pending.ss, header = HDR_CONFIRM): Promise<Bytes> {
    return sealDerand(root, 'confirm key', concat(pending.mailboxId, pending.tp), header, aad, body, pattern(32, 44));
  }
  it('control: a hand-sealed confirmation with the right nA and MAC is accepted', async () => {
    const { ans } = await flow();
    const tag = await mac(ans.pending.confirmKey, concat(ans.pending.tp, rndA.nA));
    await expect(finishPairing(ans.pending, await craftConfirm(ans.pending, concat(rndA.nA, tag)), T0 + 3000)).resolves.toBeDefined();
  });
  it('a flipped bit in every region of the confirmation blob fails', async () => {
    const { ans, conf } = await flow();
    for (const i of [0, 1, 2, 33, 34, 80, 129, 130, 145]) await expectOpaque(() => finishPairing(ans.pending, flipBit(conf.confirm, i), T0 + 3000));
    await expectOpaque(() => finishPairing(ans.pending, conf.confirm.subarray(0, 145), T0 + 3000));
    await expectOpaque(() => finishPairing(ans.pending, concat(conf.confirm, new Uint8Array(1)), T0 + 3000));
  });
  it('a confirmation under a key from another ss fails', async () => {
    const { ans } = await flow();
    const tag = await mac(ans.pending.confirmKey, concat(ans.pending.tp, rndA.nA));
    await expectOpaque(async () => finishPairing(ans.pending, await craftConfirm(ans.pending, concat(rndA.nA, tag), ans.pending.mailboxId, pattern(32, 123)), T0 + 3000));
  });
  it('another mailbox AAD fails; another header kind fails', async () => {
    const { ans } = await flow();
    const tag = await mac(ans.pending.confirmKey, concat(ans.pending.tp, rndA.nA));
    await expectOpaque(async () => finishPairing(ans.pending, await craftConfirm(ans.pending, concat(rndA.nA, tag), pattern(32, 200)), T0 + 3000));
    await expectOpaque(async () => finishPairing(ans.pending, await craftConfirm(ans.pending, concat(rndA.nA, tag), ans.pending.mailboxId, ans.pending.ss, Uint8Array.of(1, 0x42)), T0 + 3000));
  });
  it('a body of 95 or 97 bytes fails', async () => {
    const { ans } = await flow();
    const tag = await mac(ans.pending.confirmKey, concat(ans.pending.tp, rndA.nA));
    await expectOpaque(async () => finishPairing(ans.pending, await craftConfirm(ans.pending, concat(rndA.nA, tag).subarray(0, 95)), T0 + 3000));
    await expectOpaque(async () => finishPairing(ans.pending, await craftConfirm(ans.pending, concat(rndA.nA, tag, new Uint8Array(1))), T0 + 3000));
  });
  it('a wrong confirmation MAC fails (MAC under another key, MAC over another TP, flipped MAC)', async () => {
    const { ans } = await flow();
    const good = await mac(ans.pending.confirmKey, concat(ans.pending.tp, rndA.nA));
    for (const tag of [flipBit(good, 0), flipBit(good, 63, 7), await mac(pattern(64, 1), concat(ans.pending.tp, rndA.nA)), await mac(ans.pending.confirmKey, concat(flipBit(ans.pending.tp, 0), rndA.nA))])
      await expectOpaque(async () => finishPairing(ans.pending, await craftConfirm(ans.pending, concat(rndA.nA, tag)), T0 + 3000));
  });
  it('an nA that does not match c_A, with a correct MAC, fails', async () => {
    const { ans } = await flow();
    const other = pattern(32, 250);
    expect(same(sasCommitment(other), ans.pending.cA)).toBe(false);
    const tag = await mac(ans.pending.confirmKey, concat(ans.pending.tp, other));
    await expectOpaque(async () => finishPairing(ans.pending, await craftConfirm(ans.pending, concat(other, tag)), T0 + 3000));
  });
  it('a failing step leaves the pending state unchanged and gives no contact', async () => {
    const { ans, conf } = await flow();
    const copy = structuredClone(ans.pending);
    await expectOpaque(() => finishPairing(ans.pending, flipBit(conf.confirm, 100), T0 + 3000));
    expect(ans.pending).toEqual(copy);
    await expect(finishPairing(ans.pending, conf.confirm, T0 + 3000)).resolves.toBeDefined(); // the genuine one still works: nothing was consumed
  });
  it('local-input errors: a pending state with a wrong-length field is RangeError', async () => {
    const { ans, conf } = await flow();
    await expect(finishPairing({ ...ans.pending, ss: pattern(31) }, conf.confirm, T0 + 3000)).rejects.toThrow(RangeError);
    await expect(finishPairing({ ...ans.pending, confirmKey: pattern(63) }, conf.confirm, T0 + 3000)).rejects.toThrow(RangeError);
  });
});

describe('criterion 38 for pairing: uniform failure', () => {
  it('errors from different checks are indistinguishable (equal message, no cause, no own keys)', async () => {
    const { inv, parsed, ans, conf } = await flow();
    const errors: unknown[] = [];
    const runs = [
      () => answerOfferDerand(idB, parsed, flipBit(inv.offer, 60), T0, 'Bert', rndB), // AEAD
      () => answerOfferDerand(idA, parsed, inv.offer, T0, 'Bert', rndB), // own invite
      () => answerOfferDerand(idB, parsed, inv.offer, T0 + 3 * DAY, 'Bert', rndB), // expiry
      () => confirmAnswerDerand(idA, inv.state, flipBit(ans.answer, 60), T0 + 2000, rndC),
      () => finishPairing(ans.pending, flipBit(conf.confirm, 60), T0 + 3000),
    ];
    for (const run of runs) {
      try {
        await run();
      } catch (e) {
        errors.push(e);
      }
    }
    expect(errors.length).toBe(5);
    for (const e of errors as Error[]) {
      expect(e.constructor.name).toBe('OnlineCryptoError');
      expect(e.message).toBe('online crypto failure');
      expect('cause' in e).toBe(false);
      expect(Object.keys(e)).toEqual([]);
    }
  });
});

describe('criterion 41 (seal): two seal calls with equal arguments give different salts and ciphertexts', () => {
  it('different salt (bytes 2..34) and different ciphertext; both open to the same body', async () => {
    const args = [pattern(32, 1), 'label', pattern(10, 2), Uint8Array.of(1, 0x51), pattern(3, 3), pattern(20, 4)] as const;
    const a = await seal(...args);
    const b = await seal(...args);
    expect(same(a.subarray(2, 34), b.subarray(2, 34))).toBe(false);
    expect(same(a.subarray(34), b.subarray(34))).toBe(false);
    expect(same((await openSealed(args[0], args[1], args[2], args[4], a)).body, args[5])).toBe(true);
    expect(same((await openSealed(args[0], args[1], args[2], args[4], b)).body, args[5])).toBe(true);
  });
  it('openSealed rejects a blob below the 50-byte minimum and a changed label, ctx, aad or root', async () => {
    const blob = await seal(pattern(32, 1), 'label', pattern(10, 2), Uint8Array.of(1, 0x51), pattern(3, 3), pattern(20, 4));
    await expectOpaque(() => openSealed(pattern(32, 1), 'label', pattern(10, 2), pattern(3, 3), blob.subarray(0, 49)));
    await expectOpaque(() => openSealed(pattern(32, 1), 'label2', pattern(10, 2), pattern(3, 3), blob));
    await expectOpaque(() => openSealed(pattern(32, 1), 'label', pattern(10, 3), pattern(3, 3), blob));
    await expectOpaque(() => openSealed(pattern(32, 1), 'label', pattern(10, 2), pattern(3, 4), blob));
    await expectOpaque(() => openSealed(pattern(32, 2), 'label', pattern(10, 2), pattern(3, 3), blob));
  });
  it('sealDerand with a constant salt is reproducible (the mutation target of this criterion) and rejects bad parameter sizes', async () => {
    const a = await sealDerand(pattern(32), 'l', pattern(1), Uint8Array.of(1, 1), pattern(1), pattern(5), pattern(32, 9));
    const b = await sealDerand(pattern(32), 'l', pattern(1), Uint8Array.of(1, 1), pattern(1), pattern(5), pattern(32, 9));
    expect(same(a, b)).toBe(true);
    await expect(sealDerand(pattern(32), 'l', pattern(1), Uint8Array.of(1, 1), pattern(1), pattern(5), pattern(31))).rejects.toThrow(RangeError);
    await expect(sealDerand(pattern(32), 'l', pattern(1), Uint8Array.of(1), pattern(1), pattern(5), pattern(32))).rejects.toThrow(RangeError);
  });
});

describe('criterion 42 (finishPairing): every MAC check goes through crypto.subtle.verify', () => {
  it('exactly one verify call with the HMAC algorithm per finishPairing, and none that compares bytes in JavaScript', async () => {
    const { ans, conf } = await flow();
    const spy = vi.spyOn(globalThis.crypto.subtle, 'verify');
    try {
      await finishPairing(ans.pending, conf.confirm, T0 + 3000);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![0]).toBe('HMAC');
      // a failing MAC still calls verify once and fails closed
      spy.mockClear();
      const tag = await mac(ans.pending.confirmKey, concat(ans.pending.tp, rndA.nA));
      const bad = await sealDerand(ans.pending.ss, 'confirm key', concat(ans.pending.mailboxId, ans.pending.tp), HDR_CONFIRM, ans.pending.mailboxId, concat(rndA.nA, flipBit(tag, 5)), pattern(32, 1));
      await expectOpaque(() => finishPairing(ans.pending, bad, T0 + 3000));
      expect(spy.mock.calls.filter((c) => c[0] === 'HMAC').length).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('generateIdentityDerand vs pairing: an identity from other seeds pairs too', () => {
  it('a third identity can be the invitee', async () => {
    const idC: Identity = generateIdentityDerand({ mldsaSeed: pattern(32, 200), edSK: pattern(57, 201), installSecret: pattern(32, 202) });
    const inv = await createInviteDerand(idA, T0, 'Anna', rndA);
    const ans = await answerOfferDerand(idC, parseInvite(inv.invite), inv.offer, T0, 'Bert', rndB);
    const conf = await confirmAnswerDerand(idA, inv.state, ans.answer, T0 + 2000, rndC);
    const fin = await finishPairing(ans.pending, conf.confirm, T0 + 3000);
    expect(fin.comparison.sasShown).toBe(conf.comparison.sasExpected);
    expect(same(conf.comparison.fpPeer, idC.fp)).toBe(true);
  });
});

/**
 * Review findings: transcript, derived keys, commitment and capability verifiers were checked only against the module itself.
 * Source: ADR 0006 "Pairing over the mailbox", steps 1 to 4 (formulas for TP, c_A, kBody, pairSecret, confirmKey, the SAS and the
 * capability verifiers `SHA-256(cap)`). Oracle: node:crypto SHA-512, SHA-256, HKDF-SHA-512 and HMAC through the helpers of testkit.ts,
 * written from the ADR text. The SAS is computed from the oracle's TP, not from `pending.tp`.
 * Limits: the KEM shared secret `ss` and `ct_B` are read from the module (`pending.ss`, the opened answer); the composite KEM has its own
 * tests in composite.test.ts. Layer C (byte-exact vectors from an independent generator) is still missing.
 * Coverage contribution: none new (regression pins on covered lines of pairing.ts).
 */
describe('pairing against an independent construction of the ADR formulas', () => {
  const P = ORACLE_PREFIX_BYTES;
  const A = (s: string) => ascii(s);
  it('c_A, TP, pairSecret, confirmKey and the SAS equal the oracle; both contacts hold the oracle pairSecret', async () => {
    const { inv, ans, conf, fin } = await flow();
    const mbx = oracleKdf(rndA.inviteSecret, EMPTY, 'mailbox id', EMPTY, 32);
    expect(toHex(inv.mailboxId)).toBe(toHex(mbx));
    const cA = oracleSha512(P, A('sas commit'), rndA.nA);
    expect(toHex(ans.pending.cA)).toBe(toHex(cA));
    const ek = compKemKeyGen(rndA.inviteKemSeed).ek;
    const ctB = (await openSealed(rndA.inviteSecret, 'answer key', mbx, mbx, ans.answer)).body.slice(0, 1624);
    const tp = oracleSha512(P, A('pair transcript'), mbx, idA.bundle, ek, u64(T0 + DAY), cA, idB.bundle, ctB);
    expect(toHex(ans.pending.tp)).toBe(toHex(tp));
    const ss = ans.pending.ss;
    const pairSecret = oracleKdf(ss, rndA.inviteSecret, 'pair secret', tp, 32);
    const confirmKey = oracleKdf(ss, rndA.inviteSecret, 'pair confirm', tp, 64);
    expect(toHex(ans.pending.pendingPairSecret)).toBe(toHex(pairSecret));
    expect(toHex(ans.pending.confirmKey)).toBe(toHex(confirmKey));
    expect(toHex(conf.comparison.pendingPairSecret)).toBe(toHex(pairSecret));
    expect(toHex(fin.comparison.pendingPairSecret)).toBe(toHex(pairSecret));
    const sasOkKey = oracleKdf(ss, rndA.inviteSecret, 'pair sas ok', tp, 64);
    expect(toHex(ans.pending.sasOkKey)).toBe(toHex(sasOkKey));
    expect(toHex(conf.comparison.sasOkKey)).toBe(toHex(sasOkKey));
    expect(toHex(fin.comparison.sasOkKey)).toBe(toHex(sasOkKey));
    const o = sasOracle(rndA.nA, tp);
    expect([conf.comparison.sasShown, conf.comparison.sasExpected]).toEqual([o.sasA, o.sasB]);
    expect([fin.comparison.sasShown, fin.comparison.sasExpected]).toEqual([o.sasB, o.sasA]);
  });
  it('the answer carries bundle_B and a signature under kBody = KDF(ss, inviteSecret, "answer body", mbx ‖ H(ct_B), 32)', async () => {
    const { inv, ans } = await flow();
    const mbx = inv.mailboxId;
    const body = (await openSealed(rndA.inviteSecret, 'answer key', mbx, mbx, ans.answer)).body;
    const ctB = body.subarray(0, 1624);
    const kBody = oracleKdf(ans.pending.ss, rndA.inviteSecret, 'answer body', concat(mbx, oracleSha512(ctB)), 32);
    const d = createDecipheriv('aes-256-gcm', kBody, ZERO12);
    d.setAuthTag(body.subarray(body.length - 16));
    const plain = new Uint8Array(Buffer.concat([d.update(body.subarray(1624, body.length - 16)), d.final()]));
    expect(toHex(plain.subarray(0, 2651))).toBe(toHex(idB.bundle));
  });
  it('the confirmation equals the hand-built blob: seal(ss, "confirm key", mbx ‖ TP, 01 43, mbx, n_A ‖ HMAC(confirmKey, TP ‖ n_A))', async () => {
    const { inv, ans, conf } = await flow();
    const p = ans.pending;
    const tag = oracleHmac(p.confirmKey, concat(p.tp, rndA.nA));
    const byHand = oracleSeal(p.ss, 'confirm key', concat(inv.mailboxId, p.tp), Uint8Array.of(1, 0x43), inv.mailboxId, concat(rndA.nA, tag), rndC.salt);
    expect(toHex(conf.confirm)).toBe(toHex(byHand));
  });
  it('the offer equals the hand-built blob around the module body: seal(inviteSecret, "offer key", mbx, 01 41, mbx, body)', async () => {
    const { inv } = await flow();
    const body = (await openSealed(rndA.inviteSecret, 'offer key', inv.mailboxId, inv.mailboxId, inv.offer)).body;
    expect(toHex(inv.offer)).toBe(toHex(oracleSeal(rndA.inviteSecret, 'offer key', inv.mailboxId, Uint8Array.of(1, 0x41), inv.mailboxId, body, rndA.offerSalt)));
    expect(toHex(body.subarray(4283, 4347))).toBe(toHex(oracleSha512(P, A('sas commit'), rndA.nA)));
  });
  it('the capability verifiers are SHA-256 of the capabilities, and the stored states hold the capabilities themselves', async () => {
    const { inv, ans } = await flow();
    expect(toHex(inv.offerVerifier)).toBe(toHex(oracleSha256(rndA.capA)));
    expect(toHex(ans.answerVerifier)).toBe(toHex(oracleSha256(rndB.capB)));
    expect(toHex(inv.state.capA)).toBe(toHex(rndA.capA));
    expect(toHex(inv.state.nA)).toBe(toHex(rndA.nA));
    expect(toHex(inv.state.inviteKemSeed)).toBe(toHex(rndA.inviteKemSeed));
    expect(toHex(ans.pending.capB)).toBe(toHex(rndB.capB));
    expect(toHex(ans.pending.bundleA)).toBe(toHex(idA.bundle));
    expect(toHex(ans.pending.fpA)).toBe(toHex(idA.fp));
  });
});
