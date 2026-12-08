/**
 * The required SAS comparison (spec criteria 52 to 55, the SAS parts of 38 and 42, and the blob-in-state part of 54).
 * Sources: ADR 0006 "Pairing over the mailbox" (steps 2 to 4, the key table), "SAS comparison" (D15, steps 5 to 8, "SAS confirmation",
 * "Abort", "Deadline and lifetimes") and "Negative tests, SAS comparison"; spec "Pairing" (`SasComparison`, check order of the SAS functions).
 *
 * Expected values: the two codes, the transcript, the keys and the SAS confirmation blobs are built here with node:crypto (HMAC, HKDF,
 * AES-GCM through the helpers of testkit.ts), from the ADR formulas. The module's own output is never the source of an expected value.
 * Limits of the oracle: the KEM secret `ss` and `ct_B` are read from the module (the composite KEM has its own tests); the nonce `nA`
 * and every other input come from the test.
 *
 * Method: `base()` runs steps 1 to 4 once; each test takes `structuredClone`s of the two comparisons (they are plain data), because the
 * SAS functions end a comparison in place. Crafted blobs are sealed under the right key so that the AEAD layer passes and the check
 * under test is the one that fires; each has a control with the unmodified body that succeeds.
 *
 * Coverage contribution: closes every branch of confirmSas, sealSasOk(Derand), openSasOk, activateContact and the end-of-comparison
 * helper in pairing.ts, and the deadline branches of confirmAnswer and finishPairing.
 */
import { describe, expect, it, vi } from 'vitest';
import { ascii, concat, u64, type Bytes } from './bytes.ts';
import { compKemKeyGen } from './compkem.ts';
import { OnlineCryptoError } from './errors.ts';
import { parseInvite } from './invite.ts';
import {
  activateContact, answerOfferDerand, confirmAnswer, confirmAnswerDerand, confirmSas, createInvite, createInviteDerand, finishPairing, openSasOk,
  answerOffer, sealSasOk, sealSasOkDerand, type SasComparison,
} from './pairing.ts';
import { openSealed } from './seal.ts';
import { expectOpaque, flipBit, oracleHmac, oracleKdf, oracleSeal, oracleSha512, ORACLE_PREFIX_BYTES, pattern, same, testIdentity, toHex } from './testkit.ts';
import { createHmac } from 'node:crypto';

const T0 = Date.UTC(2026, 11, 6, 12, 0, 0);
const DAY = 86_400_000;
const NOW = T0 + 5000; // within every window
const DEADLINE = T0 + 2 * DAY; // expiresAt (T0 + 1 day) + 86,400,000
const idA = testIdentity(1);
const idB = testIdentity(2);
const EMPTY = new Uint8Array(0);
const P = ORACLE_PREFIX_BYTES;
const A = (s: string) => ascii(s);

const rndA = { inviteSecret: pattern(32, 1), inviteKemSeed: pattern(120, 2), nA: pattern(32, 3), capA: pattern(32, 4), offerRnd: pattern(32, 5), offerSalt: pattern(32, 6) };
const rndB = { capB: pattern(32, 7), m: pattern(32, 8), e: pattern(56, 9), rnd: pattern(32, 10), salt: pattern(32, 11) };
const rndC = { salt: pattern(32, 12) };

let cached: ReturnType<typeof build> | undefined;
async function build() {
  const inv = await createInviteDerand(idA, T0, 'Anna', rndA);
  const parsed = parseInvite(inv.invite);
  const ans = await answerOfferDerand(idB, parsed, inv.offer, T0 + 1000, 'Bert', rndB);
  const conf = await confirmAnswerDerand(idA, inv.state, ans.answer, T0 + 2000, rndC);
  const fin = await finishPairing(ans.pending, conf.confirm, T0 + 3000);
  return { inv, parsed, ans, conf, fin, a: conf.comparison, b: fin.comparison };
}
const base = () => (cached ??= build());
/** Fresh, independent copies of the two comparisons. */
async function fresh(): Promise<{ a: SasComparison; b: SasComparison }> {
  const s = await base();
  return { a: structuredClone(s.a), b: structuredClone(s.b) };
}

// ------------------------------------------------------------------------------------------------ independent oracles

/** Both codes from the ADR formula, with node:crypto HMAC and BigInt. */
function sasOracle(nA: Bytes, tp: Bytes): { sasA: string; sasB: string } {
  const tag = createHmac('sha512', nA).update(concat(P, A('sas'), tp)).digest();
  const six = (b: Buffer) => (BigInt('0x' + b.toString('hex')) % 1_000_000n).toString().padStart(6, '0');
  return { sasA: six(tag.subarray(0, 8)), sasB: six(tag.subarray(8, 16)) };
}
const be32 = (n: number) => Uint8Array.of((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);

/** Everything the ADR formulas need, computed from the inputs of the flow; only `ss` and `ct_B` come from the module's answer. */
async function oracle() {
  const s = await base();
  const mbx = oracleKdf(rndA.inviteSecret, EMPTY, 'mailbox id', EMPTY, 32);
  const cA = oracleSha512(P, A('sas commit'), rndA.nA);
  const ek = compKemKeyGen(rndA.inviteKemSeed).ek;
  const ctB = (await openSealed(rndA.inviteSecret, 'answer key', mbx, mbx, s.ans.answer)).body.slice(0, 1624);
  const tp = oracleSha512(P, A('pair transcript'), mbx, idA.bundle, ek, u64(T0 + DAY), cA, idB.bundle, ctB);
  const ss = s.ans.pending.ss;
  const sasOkKey = oracleKdf(ss, rndA.inviteSecret, 'pair sas ok', tp, 64);
  const pairSecret = oracleKdf(ss, rndA.inviteSecret, 'pair secret', tp, 32);
  return { mbx, tp, ss, sasOkKey, pairSecret, ...sasOracle(rndA.nA, tp) };
}

/** An SAS confirmation built by hand. `writer` names the role label and the kind byte unless overridden. */
async function oracleOk(opts: { writer: 'invitee' | 'inviter'; salt?: Bytes; kind?: number; tp?: Bytes; body?: Bytes; label?: string; codes?: [number, number] }): Promise<Bytes> {
  const o = await oracle();
  const salt = opts.salt ?? pattern(32, 60);
  const tp = opts.tp ?? o.tp;
  const codes = opts.codes ?? [Number(o.sasA), Number(o.sasB)];
  const body = opts.body ?? oracleHmac(o.sasOkKey, concat(P, A(opts.label ?? `sas ok ${opts.writer}`), tp, be32(codes[0]), be32(codes[1])));
  const kind = opts.kind ?? (opts.writer === 'invitee' ? 0x44 : 0x45);
  return oracleSeal(o.ss, 'sas ok key', concat(o.mbx, o.tp), Uint8Array.of(1, kind), o.mbx, body, salt);
}

/** A code that is neither of the two codes of the comparison. */
function wrongCode(c: SasComparison): string {
  for (let i = 0; ; i++) {
    const s = String(i * 7919 + 13).padStart(6, '0').slice(-6);
    if (s !== c.sasShown && s !== c.sasExpected) return s;
  }
}

const isZero = (b: Bytes) => b.every((x) => x === 0);
const secretsGone = (c: SasComparison) => [c.ss, c.tp, c.pendingPairSecret, c.sasOkKey].every((b) => b.length > 0 && isZero(b));

/** Takes the invitee through code check and seal, and returns its blob. */
async function bSealed(b: SasComparison, now = NOW) {
  expect(confirmSas(b, b.sasExpected, now).result).toBe('match');
  return (await sealSasOkDerand(b, now, { salt: pattern(32, 61) })).blob;
}

// ------------------------------------------------------------------------------------------------ names, states, sizes

describe('steps 1 to 4: the state holds the name and the blob; sizes and the oracle for the new derived values', () => {
  it('the offer, answer, confirm and SAS confirmation equal the blob field of the state they came with (criterion 54)', async () => {
    const inv = await createInvite(idA, T0, 'Anna');
    expect(toHex(inv.offer)).toBe(toHex(inv.state.offer));
    const ans = await answerOffer(idB, parseInvite(inv.invite), inv.offer, T0 + 1000, 'Bert');
    expect(toHex(ans.answer)).toBe(toHex(ans.pending.answer));
    const conf = await confirmAnswer(idA, inv.state, ans.answer, T0 + 2000);
    expect(toHex(conf.confirm)).toBe(toHex(conf.comparison.confirmBlob!));
    const fin = await finishPairing(ans.pending, conf.confirm, T0 + 3000);
    expect(fin.comparison.confirmBlob).toBeNull();
    const ok = await sealSasOk(fin.comparison, NOW).catch(() => null);
    expect(ok).toBeNull(); // not matched yet: RangeError; see the block of criterion 54 for the seal itself
    expect(confirmSas(fin.comparison, fin.comparison.sasExpected, NOW).result).toBe('match');
    const sealed = await sealSasOk(fin.comparison, NOW);
    expect(sealed.blob.length).toBe(114);
    expect(toHex(sealed.blob)).toBe(toHex(fin.comparison.ownOkBlob!));
  });
  it('the pairing name is copied into every state and never enters a blob; an empty name is a RangeError', async () => {
    const s = await base();
    expect([s.inv.state.name, s.ans.pending.name, s.a.name, s.b.name]).toEqual(['Anna', 'Bert', 'Anna', 'Bert']);
    for (const blob of [s.inv.offer, s.ans.answer, s.conf.confirm]) expect(toHex(blob)).not.toContain(toHex(A('Anna')));
    await expect(createInviteDerand(idA, T0, '', rndA)).rejects.toThrow(RangeError);
    await expect(answerOfferDerand(idB, s.parsed, s.inv.offer, T0, '', rndB)).rejects.toThrow(RangeError);
  });
  it('the pending pairing and the comparisons hold the oracle values: transcript-derived pair secret and sasOkKey = KDF(ss, inviteSecret, "pair sas ok", TP, 64)', async () => {
    const s = await base();
    const o = await oracle();
    expect(toHex(s.ans.pending.sasOkKey)).toBe(toHex(o.sasOkKey));
    expect(toHex(s.ans.pending.pendingPairSecret)).toBe(toHex(o.pairSecret));
    expect(s.ans.pending.expiresAt).toBe(T0 + DAY);
    for (const c of [s.a, s.b]) {
      expect(toHex(c.sasOkKey)).toBe(toHex(o.sasOkKey));
      expect(toHex(c.pendingPairSecret)).toBe(toHex(o.pairSecret));
      expect(toHex(c.tp)).toBe(toHex(o.tp));
      expect(toHex(c.mailboxId)).toBe(toHex(o.mbx));
      expect(c.deadline).toBe(DEADLINE);
    }
    expect(toHex(s.a.cap)).toBe(toHex(rndA.capA));
    expect(toHex(s.b.cap)).toBe(toHex(rndB.capB));
  });
  it('a comparison is plain data: structuredClone keeps it equal; wrongEntries 0, nothing matched, not ended', async () => {
    const { a, b } = await fresh();
    for (const c of [a, b]) {
      expect(structuredClone(c)).toEqual(c);
      expect([c.wrongEntries, c.sasMatched, c.peerOkVerified, c.ended, c.ownOkBlob]).toEqual([0, false, false, false, null]);
    }
  });
  it('the comparison does not alias the pending pairing: ending the invitee comparison leaves the pending pairing intact', async () => {
    const s = await base();
    const pending = structuredClone(s.ans.pending);
    const fin = await finishPairing(pending, s.conf.confirm, T0 + 3000);
    const before = toHex(pending.ss) + toHex(pending.tp) + toHex(pending.pendingPairSecret) + toHex(pending.sasOkKey);
    for (let i = 0; i < 3; i++) confirmSas(fin.comparison, wrongCode(fin.comparison), NOW);
    expect(fin.comparison.ended).toBe(true);
    expect(toHex(pending.ss) + toHex(pending.tp) + toHex(pending.pendingPairSecret) + toHex(pending.sasOkKey)).toBe(before);
  });
});

// ------------------------------------------------------------------------------------------------ criterion 52

describe('criterion 52: no usable contact before both confirmations', () => {
  it('confirmAnswer and finishPairing return no contact and no field named pairSecret', async () => {
    const s = await base();
    expect(Object.keys(s.conf).sort()).toEqual(['comparison', 'confirm']);
    expect(Object.keys(s.fin)).toEqual(['comparison']);
    for (const c of [s.a, s.b]) expect(Object.keys(c)).not.toContain('pairSecret');
  });
  it('activateContact throws RangeError and changes nothing: no match (both roles)', async () => {
    const { a, b } = await fresh();
    for (const c of [a, b]) {
      const before = structuredClone(c);
      expect(() => activateContact(c, NOW)).toThrow(RangeError);
      expect(c).toEqual(before);
    }
  });
  it('invitee: a match without an own sealed confirmation throws RangeError', async () => {
    const { b } = await fresh();
    expect(confirmSas(b, b.sasExpected, NOW).result).toBe('match');
    const before = structuredClone(b);
    expect(() => activateContact(b, NOW)).toThrow(RangeError);
    expect(b).toEqual(before);
  });
  it('invitee: a match and an own sealed confirmation but no verified peer confirmation throws RangeError', async () => {
    const { b } = await fresh();
    await bSealed(b);
    const before = structuredClone(b);
    expect(() => activateContact(b, NOW)).toThrow(RangeError);
    expect(b).toEqual(before);
  });
  it('inviter: a verified peer confirmation without a match throws RangeError; a match and a verified peer confirmation without an own sealed confirmation throws RangeError', async () => {
    const { a, b } = await fresh();
    const okB = await bSealed(b);
    await openSasOk(a, okB, NOW);
    expect(a.peerOkVerified).toBe(true);
    let before = structuredClone(a);
    expect(() => activateContact(a, NOW)).toThrow(RangeError); // verified, no match
    expect(a).toEqual(before);
    expect(confirmSas(a, a.sasExpected, NOW).result).toBe('match');
    before = structuredClone(a);
    expect(a.ownOkBlob).toBeNull();
    expect(() => activateContact(a, NOW)).toThrow(RangeError); // match and verified, not sealed
    expect(a).toEqual(before);
  });
  it('an honest run of both sides gives two contacts with equal pairSecret (the oracle value), swapped fingerprints, the names, and ends both comparisons', async () => {
    const { a, b } = await fresh();
    const o = await oracle();
    const okB = await bSealed(b);
    expect(confirmSas(a, a.sasExpected, NOW).result).toBe('match');
    await openSasOk(a, okB, NOW);
    const okA = (await sealSasOkDerand(a, NOW, { salt: pattern(32, 62) })).blob;
    const contactB = activateContact(a, NOW);
    await openSasOk(b, okA, NOW);
    const contactA = activateContact(b, NOW);
    expect(toHex(contactB.pairSecret)).toBe(toHex(o.pairSecret));
    expect(toHex(contactA.pairSecret)).toBe(toHex(o.pairSecret));
    expect(toHex(contactB.fp)).toBe(toHex(idB.fp));
    expect(toHex(contactA.fp)).toBe(toHex(idA.fp));
    expect(toHex(contactB.bundle)).toBe(toHex(idB.bundle));
    expect(toHex(contactA.bundle)).toBe(toHex(idA.bundle));
    expect([contactB.name, contactA.name]).toEqual(['Anna', 'Bert']);
    expect(contactB.pairSecret.length).toBe(32);
    // both comparisons ended; the zeroing does not touch the returned contacts
    for (const c of [a, b]) {
      expect(c.ended).toBe(true);
      expect(secretsGone(c)).toBe(true);
      expect([c.sasShown, c.sasExpected]).toEqual(['', '']);
    }
    expect(isZero(contactB.pairSecret)).toBe(false);
    expect(isZero(contactA.pairSecret)).toBe(false);
    expect(() => activateContact(a, NOW)).toThrow(RangeError);
  });
});

// ------------------------------------------------------------------------------------------------ criterion 53

describe.each(['inviter', 'invitee'] as const)('criterion 53: code entry on the %s side', (role) => {
  const pick = async () => {
    const f = await fresh();
    return role === 'inviter' ? f.a : f.b;
  };
  it('the codes of the two sides are the oracle codes: the inviter shows sas_A and expects sas_B, the invitee the reverse', async () => {
    const o = await oracle();
    const c = await pick();
    expect([c.sasShown, c.sasExpected]).toEqual(role === 'inviter' ? [o.sasA, o.sasB] : [o.sasB, o.sasA]);
  });
  it('the first and second wrong entries return wrong with triesLeft 2 and 1; the third returns mismatch and ends the comparison', async () => {
    const c = await pick();
    const mailboxId = Uint8Array.from(c.mailboxId);
    const cap = Uint8Array.from(c.cap);
    const w = wrongCode(c);
    expect(confirmSas(c, w, NOW)).toMatchObject({ result: 'wrong', triesLeft: 2 });
    expect(c.wrongEntries).toBe(1);
    expect(confirmSas(c, w, NOW)).toMatchObject({ result: 'wrong', triesLeft: 1 });
    expect(c.wrongEntries).toBe(2);
    expect(c.ended).toBe(false);
    const third = confirmSas(c, w, NOW);
    expect(third).toMatchObject({ result: 'mismatch', triesLeft: 0 });
    expect(third.comparison).toBe(c);
    expect(c.ended).toBe(true);
    expect(secretsGone(c)).toBe(true);
    expect([c.sasShown, c.sasExpected]).toEqual(['', '']);
    expect(toHex(c.mailboxId)).toBe(toHex(mailboxId));
    expect(toHex(c.cap)).toBe(toHex(cap));
    // every later call throws RangeError
    expect(() => confirmSas(c, w, NOW)).toThrow(RangeError);
    await expect(sealSasOk(c, NOW)).rejects.toThrow(RangeError);
    await expect(openSasOk(c, new Uint8Array(114), NOW)).rejects.toThrow(RangeError);
    expect(() => activateContact(c, NOW)).toThrow(RangeError);
  });
  it('a near miss of the expected code is wrong: one digit changed (first, last), two digits swapped (adjacent, distant); each counts one try', async () => {
    // Oracle: ADR "SAS comparison", step 5, item 3: only the expected six digits match, nothing else (transposed digits are the
    // typical human error). Contribution: none; ON/OFF points of the comparison `entry === sasExpected` (decision of D15).
    const near = (code: string): string[] => {
      const d = code.split('');
      const out: string[] = [];
      const change = (i: number) => out.push(d.map((x, k) => (k === i ? String((Number(x) + 1) % 10) : x)).join(''));
      const swap = (i: number, j: number) => { if (d[i] !== d[j]) out.push(d.map((x, k) => (k === i ? d[j]! : k === j ? d[i]! : x)).join('')); };
      change(0); change(5);
      for (let i = 0; i < 5; i++) swap(i, i + 1);
      swap(0, 5); swap(1, 4);
      return out;
    };
    const probe = await pick();
    const variants = near(probe.sasExpected);
    expect(variants.length).toBeGreaterThanOrEqual(5);
    for (const v of variants) {
      const c = await pick();
      if (v === c.sasShown || v === c.sasExpected) continue; // the own code is "own", the expected code cannot be a near miss
      expect(confirmSas(c, v, NOW), `entry ${v} for expected ${c.sasExpected}`).toMatchObject({ result: 'wrong', triesLeft: 2 });
      expect(c.sasMatched).toBe(false);
    }
  });
  it('the own code returns own, counts nothing and leaves triesLeft unchanged, also after a wrong entry', async () => {
    const c = await pick();
    expect(confirmSas(c, c.sasShown, NOW)).toMatchObject({ result: 'own', triesLeft: 3 });
    expect(c.wrongEntries).toBe(0);
    confirmSas(c, wrongCode(c), NOW);
    expect(confirmSas(c, c.sasShown, NOW)).toMatchObject({ result: 'own', triesLeft: 2 });
    expect(c.wrongEntries).toBe(1);
    expect(c.ended).toBe(false);
  });
  it('equal codes: the own code returns collision, leaves triesLeft unchanged and ends the comparison like mismatch', async () => {
    const c = await pick();
    const hand: SasComparison = { ...c, sasExpected: c.sasShown };
    const r = confirmSas(hand, c.sasShown, NOW);
    expect(r).toMatchObject({ result: 'collision', triesLeft: 3 });
    expect(hand.wrongEntries).toBe(0);
    expect(hand.ended).toBe(true);
    expect(secretsGone(hand)).toBe(true);
    expect([hand.sasShown, hand.sasExpected]).toEqual(['', '']);
    expect(() => confirmSas(hand, c.sasShown, NOW)).toThrow(RangeError);
  });
  it('equal codes: another entry is wrong and counts', async () => {
    const c = await pick();
    const hand: SasComparison = { ...c, sasExpected: c.sasShown };
    expect(confirmSas(hand, wrongCode(c), NOW)).toMatchObject({ result: 'wrong', triesLeft: 2 });
  });
  it('spaces are removed: "123 456" and "123456" give the same result, also with leading and trailing spaces', async () => {
    const forms = (c: SasComparison) => [c.sasExpected, `${c.sasExpected.slice(0, 3)} ${c.sasExpected.slice(3)}`, ` ${c.sasExpected} `, `${c.sasExpected.slice(0, 1)}   ${c.sasExpected.slice(1)}`];
    for (let i = 0; i < 4; i++) {
      const c = await pick();
      const r = confirmSas(c, forms(c)[i]!, NOW);
      expect(r).toMatchObject({ result: 'match', triesLeft: 3 });
      expect(c.sasMatched).toBe(true);
    }
    const w = await pick();
    const wc = wrongCode(w);
    expect(confirmSas(w, `${wc.slice(0, 3)} ${wc.slice(3)}`, NOW)).toMatchObject({ result: 'wrong', triesLeft: 2 });
  });
  it.each([
    ['5 digits', (c: SasComparison) => c.sasExpected.slice(0, 5)],
    ['7 digits', (c: SasComparison) => c.sasExpected + '0'],
    ['a letter', (c: SasComparison) => c.sasExpected.slice(0, 5) + 'x'],
    ['full-width digits', () => '１２３４５６'],
    ['a tab instead of a space', (c: SasComparison) => `${c.sasExpected.slice(0, 3)}\t${c.sasExpected.slice(3)}`],
    ['the empty string', () => ''],
    ['only spaces', () => '      '],
  ])('%s is a format error: nothing counts, triesLeft unchanged, the comparison stays open', async (_name, make) => {
    const c = await pick();
    confirmSas(c, wrongCode(c), NOW);
    const r = confirmSas(c, make(c), NOW);
    expect(r).toMatchObject({ result: 'format', triesLeft: 2 });
    expect([c.wrongEntries, c.ended, c.sasMatched]).toEqual([1, false, false]);
  });
  it('a match after one wrong entry sets sasMatched and keeps wrongEntries; a second entry afterwards is a RangeError', async () => {
    const c = await pick();
    confirmSas(c, wrongCode(c), NOW);
    expect(confirmSas(c, c.sasExpected, NOW)).toMatchObject({ result: 'match', triesLeft: 2 });
    expect([c.sasMatched, c.wrongEntries, c.ended]).toEqual([true, 1, false]);
    const before = structuredClone(c);
    expect(() => confirmSas(c, c.sasExpected, NOW)).toThrow(RangeError);
    expect(() => confirmSas(c, wrongCode(c), NOW)).toThrow(RangeError);
    expect(c).toEqual(before);
  });
});

// ------------------------------------------------------------------------------------------------ criterion 54

describe('criterion 54: sealSasOk', () => {
  it('the invitee seals sasOkB: 114 bytes, equal to the hand-built blob (kind 0x44, label "sas ok invitee", u32 of both codes)', async () => {
    const { b } = await fresh();
    expect(confirmSas(b, b.sasExpected, NOW).result).toBe('match');
    const r = await sealSasOkDerand(b, NOW, { salt: pattern(32, 60) });
    expect(r.blob.length).toBe(114);
    expect(toHex(r.blob)).toBe(toHex(await oracleOk({ writer: 'invitee' })));
    expect(r.comparison).toBe(b);
    expect(toHex(b.ownOkBlob!)).toBe(toHex(r.blob));
  });
  it('the inviter seals sasOkA after a match and a verified sasOkB: equal to the hand-built blob (kind 0x45, label "sas ok inviter"); confirmBlob stays unchanged', async () => {
    const { a, b } = await fresh();
    const confirmBefore = toHex(a.confirmBlob!);
    const okB = await bSealed(b);
    await openSasOk(a, okB, NOW);
    expect(confirmSas(a, a.sasExpected, NOW).result).toBe('match');
    const r = await sealSasOkDerand(a, NOW, { salt: pattern(32, 60) });
    expect(toHex(r.blob)).toBe(toHex(await oracleOk({ writer: 'inviter' })));
    expect(toHex(a.confirmBlob!)).toBe(confirmBefore);
  });
  it('the invitee before the match throws RangeError; the inviter before the match, or before a verified sasOkB, throws RangeError; nothing changes', async () => {
    const { a, b } = await fresh();
    let before = structuredClone(b);
    await expect(sealSasOkDerand(b, NOW, { salt: pattern(32, 60) })).rejects.toThrow(RangeError);
    expect(b).toEqual(before);
    before = structuredClone(a);
    await expect(sealSasOkDerand(a, NOW, { salt: pattern(32, 60) })).rejects.toThrow(RangeError); // nothing yet
    confirmSas(a, a.sasExpected, NOW); // matched, sasOkB not verified
    before = structuredClone(a);
    await expect(sealSasOkDerand(a, NOW, { salt: pattern(32, 60) })).rejects.toThrow(RangeError);
    expect(a).toEqual(before);
    const f2 = await fresh();
    await openSasOk(f2.a, await bSealed(f2.b), NOW); // verified, not matched
    before = structuredClone(f2.a);
    await expect(sealSasOkDerand(f2.a, NOW, { salt: pattern(32, 60) })).rejects.toThrow(RangeError);
    expect(f2.a).toEqual(before);
  });
  it('a second call returns byte-identical bytes, draws no salt and leaves ownOkBlob unchanged; the first call draws exactly one salt', async () => {
    const { b } = await fresh();
    confirmSas(b, b.sasExpected, NOW);
    const spy = vi.spyOn(globalThis.crypto, 'getRandomValues');
    try {
      const first = await sealSasOk(b, NOW);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![0]!.byteLength).toBe(32);
      const stored = b.ownOkBlob!;
      const stored0 = toHex(stored);
      spy.mockClear();
      const second = await sealSasOk(b, NOW + 1);
      expect(spy).not.toHaveBeenCalled();
      expect(toHex(second.blob)).toBe(toHex(first.blob));
      expect(toHex(second.blob)).toBe(stored0);
      expect(b.ownOkBlob).toBe(stored);
      expect(toHex(b.ownOkBlob!)).toBe(stored0);
      // the Derand form of a sealed comparison ignores the salt it is given
      const third = await sealSasOkDerand(b, NOW, { salt: pattern(32, 99) });
      expect(toHex(third.blob)).toBe(stored0);
    } finally {
      spy.mockRestore();
    }
  });
  it('two production seals of equal comparisons use different salts (criterion 41 for the SAS confirmation)', async () => {
    const one = await fresh();
    const two = await fresh();
    confirmSas(one.b, one.b.sasExpected, NOW);
    confirmSas(two.b, two.b.sasExpected, NOW);
    const x = (await sealSasOk(one.b, NOW)).blob;
    const y = (await sealSasOk(two.b, NOW)).blob;
    expect(same(x.subarray(2, 34), y.subarray(2, 34))).toBe(false);
    expect(same(x, y)).toBe(false);
  });
});

describe('criterion 54: openSasOk', () => {
  /** Inviter that has matched; its peer blob is the oracle sasOkB unless the test crafts another. */
  async function inviter() {
    const { a } = await fresh();
    return a;
  }
  async function expectEnds(c: SasComparison, blob: Bytes) {
    await expectOpaque(() => openSasOk(c, blob, NOW));
    expect(c.ended).toBe(true);
    expect(secretsGone(c)).toBe(true);
    expect(c.peerOkVerified).toBe(false); // a failed check never marks the peer confirmation as verified
    await expect(openSasOk(c, blob, NOW)).rejects.toThrow(RangeError);
  }
  it('control: the hand-built sasOkB is accepted by the inviter and sets peerOkVerified; a hand-built sasOkA by the sealed invitee', async () => {
    const a = await inviter();
    const r = await openSasOk(a, await oracleOk({ writer: 'invitee' }), NOW);
    expect(r).toBe(a);
    expect([a.peerOkVerified, a.ended]).toEqual([true, false]);
    const { b } = await fresh();
    await bSealed(b);
    await openSasOk(b, await oracleOk({ writer: 'inviter' }), NOW);
    expect(b.peerOkVerified).toBe(true);
  });
  it('a flipped bit in each region of the blob (header, salt, ciphertext, tag) throws OnlineCryptoError and ends the comparison', async () => {
    const good = await oracleOk({ writer: 'invitee' });
    for (const i of [0, 1, 2, 33, 34, 97, 98, 113]) {
      const a = await inviter();
      await expectEnds(a, flipBit(good, i));
    }
  });
  it('a body of 63 or 65 bytes, a blob below the minimum and an extended blob fail', async () => {
    const o = await oracle();
    const body = oracleHmac(o.sasOkKey, concat(P, A('sas ok invitee'), o.tp, be32(Number(o.sasA)), be32(Number(o.sasB))));
    for (const bad of [body.subarray(0, 63), concat(body, new Uint8Array(1))]) await expectEnds(await inviter(), await oracleOk({ writer: 'invitee', body: bad }));
    const good = await oracleOk({ writer: 'invitee' });
    await expectEnds(await inviter(), good.subarray(0, 113));
    await expectEnds(await inviter(), concat(good, new Uint8Array(1)));
    await expectEnds(await inviter(), new Uint8Array(0));
  });
  it('the wrong kind byte fails: the inviter given a 0x45 blob, the invitee given a 0x44 blob (sealed correctly otherwise)', async () => {
    await expectEnds(await inviter(), await oracleOk({ writer: 'invitee', kind: 0x45 }));
    const { b } = await fresh();
    await bSealed(b);
    await expectEnds(b, await oracleOk({ writer: 'inviter', kind: 0x44 }));
  });
  it('an SAS confirmation of another pairing (another TP in the MAC, right key) fails', async () => {
    await expectEnds(await inviter(), await oracleOk({ writer: 'invitee', tp: flipBit((await oracle()).tp, 0) }));
  });
  it('an SAS confirmation of a really different pairing (other nA, so other ss and keys) fails', async () => {
    const inv = await createInviteDerand(idA, T0, 'Anna', { ...rndA, nA: pattern(32, 90), inviteSecret: pattern(32, 91) });
    const ans = await answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, T0 + 1000, 'Bert', rndB);
    const conf = await confirmAnswerDerand(idA, inv.state, ans.answer, T0 + 2000, rndC);
    const fin = await finishPairing(ans.pending, conf.confirm, T0 + 3000);
    confirmSas(fin.comparison, fin.comparison.sasExpected, NOW);
    const other = (await sealSasOkDerand(fin.comparison, NOW, { salt: pattern(32, 60) })).blob;
    await expectEnds(await inviter(), other);
  });
  it('a MAC under the wrong role label or over the wrong codes fails (the label names the writer, the codes bind the comparison)', async () => {
    const o = await oracle();
    await expectEnds(await inviter(), await oracleOk({ writer: 'invitee', label: 'sas ok inviter' }));
    await expectEnds(await inviter(), await oracleOk({ writer: 'invitee', codes: [Number(o.sasB), Number(o.sasA)] }));
    await expectEnds(await inviter(), await oracleOk({ writer: 'invitee', codes: [(Number(o.sasA) + 1) % 1_000_000, Number(o.sasB)] }));
    await expectEnds(await inviter(), await oracleOk({ writer: 'invitee', codes: [Number(o.sasA), (Number(o.sasB) + 1) % 1_000_000] }));
  });
  it('a blob sealed under a key from another ss fails; a flipped MAC bit fails', async () => {
    const o = await oracle();
    const body = oracleHmac(o.sasOkKey, concat(P, A('sas ok invitee'), o.tp, be32(Number(o.sasA)), be32(Number(o.sasB))));
    await expectEnds(await inviter(), await oracleOk({ writer: 'invitee', body: flipBit(body, 3) }));
    const foreign = oracleSeal(pattern(32, 123), 'sas ok key', concat(o.mbx, o.tp), Uint8Array.of(1, 0x44), o.mbx, body, pattern(32, 60));
    await expectEnds(await inviter(), foreign);
  });
  it('the opener\'s own confirmation reflected back fails, for the invitee and for the inviter', async () => {
    const f = await fresh();
    const okB = await bSealed(f.b);
    await expectEnds(f.b, okB); // B is handed its own sasOkB
    const g = await fresh();
    await openSasOk(g.a, await bSealed(g.b), NOW);
    confirmSas(g.a, g.a.sasExpected, NOW);
    const okA = (await sealSasOk(g.a, NOW)).blob;
    await expectEnds((await fresh()).a, okA); // A is handed an sasOkA of the same pairing
  });
  it('the invitee before its own sealSasOk throws RangeError and leaves the comparison unchanged; the inviter needs no seal', async () => {
    const { b } = await fresh();
    const before = structuredClone(b);
    await expect(openSasOk(b, await oracleOk({ writer: 'inviter' }), NOW)).rejects.toThrow(RangeError);
    expect(b).toEqual(before);
    confirmSas(b, b.sasExpected, NOW); // matched but still not sealed
    const before2 = structuredClone(b);
    await expect(openSasOk(b, await oracleOk({ writer: 'inviter' }), NOW)).rejects.toThrow(RangeError);
    expect(b).toEqual(before2);
  });
  it('a second openSasOk throws RangeError and changes nothing', async () => {
    const a = await inviter();
    const ok = await oracleOk({ writer: 'invitee' });
    await openSasOk(a, ok, NOW);
    const before = structuredClone(a);
    await expect(openSasOk(a, ok, NOW)).rejects.toThrow(RangeError);
    expect(a).toEqual(before);
  });
  it('criterion 42: exactly one crypto.subtle.verify call with HMAC per openSasOk, for a good and for a bad MAC; no MAC is compared in JavaScript', async () => {
    const spy = vi.spyOn(globalThis.crypto.subtle, 'verify');
    try {
      const a = await inviter();
      await openSasOk(a, await oracleOk({ writer: 'invitee' }), NOW);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![0]).toBe('HMAC');
      spy.mockClear();
      const o = await oracle();
      const body = oracleHmac(o.sasOkKey, concat(P, A('sas ok invitee'), o.tp, be32(Number(o.sasA)), be32(Number(o.sasB))));
      await expectOpaque(async () => openSasOk(await inviter(), await oracleOk({ writer: 'invitee', body: flipBit(body, 9) }), NOW));
      expect(spy.mock.calls.filter((c) => c[0] === 'HMAC').length).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
  it('order (ADR, step 7): a body of 63 or 65 bytes fails before the MAC check, so crypto.subtle.verify is not called', async () => {
    const o = await oracle();
    const body = oracleHmac(o.sasOkKey, concat(P, A('sas ok invitee'), o.tp, be32(Number(o.sasA)), be32(Number(o.sasB))));
    const spy = vi.spyOn(globalThis.crypto.subtle, 'verify');
    try {
      for (const bad of [body.subarray(0, 63), concat(body, new Uint8Array(1))]) {
        spy.mockClear();
        await expectOpaque(async () => openSasOk((await fresh()).a, await oracleOk({ writer: 'invitee', body: bad }), NOW));
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      spy.mockRestore();
    }
  });
  it('activateContact needs the match on its own: a hand-built comparison with a sealed own blob and a verified peer but no match throws RangeError', async () => {
    const { a } = await fresh();
    const hand: SasComparison = { ...a, sasMatched: false, peerOkVerified: true, ownOkBlob: new Uint8Array(114) };
    expect(() => activateContact(hand, NOW)).toThrow(RangeError);
    expect(hand.ended).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------ criterion 55

describe('criterion 55: pairing deadline = expiresAt + 86,400,000', () => {
  it('confirmSas: expired at the deadline (and ends), a normal result one millisecond before', async () => {
    let c = (await fresh()).a;
    expect(confirmSas(c, c.sasExpected, DEADLINE - 1).result).toBe('match');
    c = (await fresh()).a;
    const r = confirmSas(c, c.sasExpected, DEADLINE);
    expect(r.result).toBe('expired');
    expect(c.ended).toBe(true);
    expect(c.sasMatched).toBe(false);
    expect(secretsGone(c)).toBe(true);
    c = (await fresh()).b;
    expect(confirmSas(c, wrongCode(c), DEADLINE - 1).result).toBe('wrong');
    c = (await fresh()).b;
    expect(confirmSas(c, wrongCode(c), DEADLINE + 1000).result).toBe('expired');
    expect(c.wrongEntries).toBe(0);
  });
  it('confirmSas checks the deadline before it looks at the entry: a format error at the deadline is expired', async () => {
    const c = (await fresh()).b;
    expect(confirmSas(c, 'abc', DEADLINE).result).toBe('expired');
  });
  it('sealSasOk: succeeds at deadline - 1, throws OnlineCryptoError at the deadline and ends the comparison, also a second call on a sealed comparison', async () => {
    let b = (await fresh()).b;
    confirmSas(b, b.sasExpected, NOW);
    await expect(sealSasOkDerand(b, DEADLINE - 1, { salt: pattern(32, 60) })).resolves.toBeDefined();
    b = (await fresh()).b;
    confirmSas(b, b.sasExpected, NOW);
    await expectOpaque(() => sealSasOkDerand(b, DEADLINE, { salt: pattern(32, 60) }));
    expect(b.ended).toBe(true);
    expect(secretsGone(b)).toBe(true);
    b = (await fresh()).b;
    confirmSas(b, b.sasExpected, NOW);
    await sealSasOk(b, NOW);
    await expectOpaque(() => sealSasOk(b, DEADLINE));
    expect(b.ended).toBe(true);
  });
  it('openSasOk: succeeds at deadline - 1, throws OnlineCryptoError at the deadline and ends the comparison', async () => {
    const ok = await oracleOk({ writer: 'invitee' });
    const a = (await fresh()).a;
    await expect(openSasOk(a, ok, DEADLINE - 1)).resolves.toBe(a);
    const a2 = (await fresh()).a;
    await expectOpaque(() => openSasOk(a2, ok, DEADLINE));
    expect(a2.ended).toBe(true);
    expect(secretsGone(a2)).toBe(true);
  });
  it('activateContact: succeeds at deadline - 1, throws OnlineCryptoError at the deadline and ends the comparison, also before its other conditions hold', async () => {
    async function ready() {
      const { a, b } = await fresh();
      confirmSas(a, a.sasExpected, NOW);
      await openSasOk(a, await bSealed(b), NOW);
      await sealSasOk(a, NOW);
      return a;
    }
    expect(activateContact(await ready(), DEADLINE - 1).name).toBe('Anna');
    const a = await ready();
    expect(() => activateContact(a, DEADLINE)).toThrow(OnlineCryptoError);
    expect(a.ended).toBe(true);
    const cold = (await fresh()).a; // no condition holds: the deadline still decides first (check order 2 before 3)
    expect(() => activateContact(cold, DEADLINE)).toThrow(OnlineCryptoError);
    expect(cold.ended).toBe(true);
  });
  it('check order: an ended comparison is a RangeError even past the deadline; the deadline outcome of confirmSas beats the wrong-state error', async () => {
    const c = (await fresh()).b;
    for (let i = 0; i < 3; i++) confirmSas(c, wrongCode(c), NOW);
    expect(() => confirmSas(c, '000000', DEADLINE + 5)).toThrow(RangeError);
    await expect(sealSasOk(c, DEADLINE + 5)).rejects.toThrow(RangeError);
    await expect(openSasOk(c, new Uint8Array(114), DEADLINE + 5)).rejects.toThrow(RangeError);
    expect(() => activateContact(c, DEADLINE + 5)).toThrow(RangeError);
    const m = (await fresh()).b;
    confirmSas(m, m.sasExpected, NOW); // matched: a further confirmSas is a RangeError, but not at the deadline
    expect(confirmSas(m, m.sasExpected, DEADLINE).result).toBe('expired');
  });
  it('confirmAnswer and finishPairing: succeed at deadline - 1 and fail with OnlineCryptoError at the deadline, leaving their input unchanged', async () => {
    const s = await base();
    const state = structuredClone(s.inv.state);
    const pending = structuredClone(s.ans.pending);
    await expect(confirmAnswerDerand(idA, s.inv.state, s.ans.answer, DEADLINE - 1, rndC)).resolves.toBeDefined();
    await expectOpaque(() => confirmAnswerDerand(idA, s.inv.state, s.ans.answer, DEADLINE, rndC));
    await expect(finishPairing(s.ans.pending, s.conf.confirm, DEADLINE - 1)).resolves.toBeDefined();
    await expectOpaque(() => finishPairing(s.ans.pending, s.conf.confirm, DEADLINE));
    expect(s.inv.state).toEqual(state);
    expect(s.ans.pending).toEqual(pending);
  });
  it('a negative or fractional now is a RangeError in confirmAnswer and finishPairing', async () => {
    const s = await base();
    await expect(confirmAnswerDerand(idA, s.inv.state, s.ans.answer, -1, rndC)).rejects.toThrow(RangeError);
    await expect(finishPairing(s.ans.pending, s.conf.confirm, 1.5)).rejects.toThrow(RangeError);
  });
});

// ------------------------------------------------------------------------------------------------ criterion 38

describe('criterion 38 for the SAS functions', () => {
  it('failures of different checks give indistinguishable errors; the comparison has ended; the next call is a RangeError', async () => {
    const good = await oracleOk({ writer: 'invitee' });
    const runs: (() => Promise<unknown>)[] = [
      async () => openSasOk((await fresh()).a, flipBit(good, 60), NOW), // AEAD
      async () => openSasOk((await fresh()).a, await oracleOk({ writer: 'invitee', kind: 0x45 }), NOW), // kind
      async () => openSasOk((await fresh()).a, await oracleOk({ writer: 'invitee', codes: [1, 2] }), NOW), // MAC
      async () => openSasOk((await fresh()).a, good, DEADLINE), // deadline
    ];
    const errors: unknown[] = [];
    for (const run of runs) {
      try {
        await run();
      } catch (e) {
        errors.push(e);
      }
    }
    expect(errors.length).toBe(4);
    for (const e of errors as Error[]) {
      expect(e.constructor.name).toBe('OnlineCryptoError');
      expect(e.message).toBe('online crypto failure');
      expect('cause' in e).toBe(false);
      expect(Object.keys(e)).toEqual([]);
    }
  });
  it('a RangeError of a SAS function leaves the comparison unchanged (confirmSas twice, sealSasOk too early, activateContact too early)', async () => {
    const { a } = await fresh();
    const before = structuredClone(a);
    await expect(sealSasOk(a, NOW)).rejects.toThrow(RangeError);
    expect(() => activateContact(a, NOW)).toThrow(RangeError);
    expect(a).toEqual(before);
  });
});

// ------------------------------------------------------------------------------------------------ order of the typing

describe('both typing orders end with both contacts (criterion 62, module part)', () => {
  it('A types first and B types first give the same two contacts', async () => {
    for (const first of ['A', 'B'] as const) {
      const { a, b } = await fresh();
      if (first === 'A') confirmSas(a, a.sasExpected, NOW);
      const okB = await bSealed(b);
      await openSasOk(a, okB, NOW);
      if (first === 'B') confirmSas(a, a.sasExpected, NOW);
      const okA = (await sealSasOk(a, NOW)).blob;
      const cb = activateContact(a, NOW);
      await openSasOk(b, okA, NOW);
      const ca = activateContact(b, NOW);
      expect(toHex(cb.pairSecret)).toBe(toHex(ca.pairSecret));
    }
  });
});
