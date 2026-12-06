/**
 * Pairing over the mailbox, four pure steps (ADR 0006, "Pairing over the mailbox"; spec "Pairing").
 *
 * Origin: every layout, label, key derivation and check order below is the ADR's. Step 1 `createInvite` (A, offer),
 * step 2 `answerOffer` (B, answer), step 3 `confirmAnswer` (A, confirmation), step 4 `finishPairing` (B, finish).
 * Rationale: the steps are pure (no I/O, no clock, randomness as named parameters), so P2 stores the returned
 * plain-data state in IndexedDB as it is and the tests drive every check.
 * Limits: a step that throws returns nothing. Failures caused by network input are OnlineCryptoError; a
 * local value of the wrong size is RangeError. The order of the checks inside a step follows the ADR and is
 * not observable through the error.
 */
import { ascii, be64, concat, equalBytes, u64, type Bytes } from './bytes.ts';
import { compKemKeyGen, compDecaps, compEncapsDerand, COMPKEM_CT } from './compkem.ts';
import { compSignDerand, compVerify } from './compsig.ts';
import { fail, guarded } from './errors.ts';
import { BUNDLE_LENGTH, parseBundle, fingerprint, type Identity } from './identity.ts';
import { capVerifier, encodeInvite, mailboxId, type ParsedInvite } from './invite.ts';
import { H, PREFIX, aeadOpen, aeadSeal, kdf, mac, macVerify } from './primitives.ts';
import { random } from './random.ts';
import { openSealed, sealDerand } from './seal.ts';

export const OFFER_BODY = 9088;
export const ANSWER_BODY = 9032;
export const CONFIRM_BODY = 96;
const OFFER_SIGNED = 4347; // bundle_A (2,651) ‖ ek_inv (1,624) ‖ expiresAt (8) ‖ c_A (64)
const DAY_MS = 86_400_000;
const SKEW_MS = 300_000;
const HDR_OFFER = Uint8Array.of(0x01, 0x41);
const HDR_ANSWER = Uint8Array.of(0x01, 0x42);
const HDR_CONFIRM = Uint8Array.of(0x01, 0x43);
const CTX_OFFER = concat(PREFIX, ascii('offer'));
const CTX_ANSWER = concat(PREFIX, ascii('answer'));
const ZERO_NONCE = new Uint8Array(12);
const EMPTY = new Uint8Array(0);

export interface InviterState {
  fpA: Bytes;
  inviteSecret: Bytes;
  inviteKemSeed: Bytes;
  nA: Bytes;
  capA: Bytes;
  mailboxId: Bytes;
  createdAt: number;
  expiresAt: number;
}
export interface PendingPairing {
  fpA: Bytes;
  bundleA: Bytes;
  mailboxId: Bytes;
  ss: Bytes;
  tp: Bytes;
  cA: Bytes;
  pairSecret: Bytes;
  confirmKey: Bytes;
  capB: Bytes;
}
export interface NewContact {
  fp: Bytes;
  bundle: Bytes;
  pairSecret: Bytes;
}

function checkLen(name: string, v: Bytes, n: number): void {
  if (!(v instanceof Uint8Array) || v.length !== n) throw new RangeError(`${name} must be ${n} bytes`);
}
function checkNow(now: number): void {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError('now must be a non-negative safe integer');
}

/** `c_A = H(PREFIX ‖ "sas commit" ‖ n_A)`. */
export const sasCommitment = (nA: Bytes): Bytes => H(concat(PREFIX, ascii('sas commit'), nA));

/** `sas = be64(MAC(n_A, PREFIX ‖ "sas" ‖ TP)[0..8)) mod 1,000,000`, six digits with leading zeros. `BigInt`, no precision loss. */
export function sasFromMac(macBytes: Bytes): string {
  return (be64(macBytes) % 1_000_000n).toString().padStart(6, '0');
}
async function sasOf(nA: Bytes, tp: Bytes): Promise<string> {
  return sasFromMac(await mac(nA, concat(PREFIX, ascii('sas'), tp)));
}

function transcript(mbx: Bytes, bundleA: Bytes, ekInv: Bytes, expiresAt: Bytes, cA: Bytes, bundleB: Bytes, ctB: Bytes): Bytes {
  return H(concat(PREFIX, ascii('pair transcript'), mbx, bundleA, ekInv, expiresAt, cA, bundleB, ctB));
}

// ---------------------------------------------------------------- step 1

export interface CreateInviteRandom {
  inviteSecret: Bytes; // 32
  inviteKemSeed: Bytes; // 120
  nA: Bytes; // 32
  capA: Bytes; // 32
  offerRnd: Bytes; // 32
  offerSalt: Bytes; // 32
}

export async function createInviteDerand(id: Identity, now: number, r: CreateInviteRandom) {
  checkNow(now);
  checkLen('inviteSecret', r.inviteSecret, 32);
  checkLen('inviteKemSeed', r.inviteKemSeed, 120);
  checkLen('nA', r.nA, 32);
  checkLen('capA', r.capA, 32);
  const mbx = await mailboxId(r.inviteSecret);
  const { ek } = compKemKeyGen(r.inviteKemSeed);
  const expiresAt = now + DAY_MS;
  const signed = concat(id.bundle, ek, u64(expiresAt), sasCommitment(r.nA));
  const sigA = compSignDerand(id.sk, concat(mbx, signed), CTX_OFFER, r.offerRnd);
  const body = concat(signed, sigA);
  const offer = await sealDerand(r.inviteSecret, 'offer key', mbx, HDR_OFFER, mbx, body, r.offerSalt);
  const state: InviterState = {
    fpA: id.fp,
    inviteSecret: r.inviteSecret,
    inviteKemSeed: r.inviteKemSeed,
    nA: r.nA,
    capA: r.capA,
    mailboxId: mbx,
    createdAt: now,
    expiresAt,
  };
  return { invite: encodeInvite(id.fp, r.inviteSecret), mailboxId: mbx, offer, offerVerifier: await capVerifier(r.capA), state };
}

export function createInvite(id: Identity, now: number) {
  return createInviteDerand(id, now, {
    inviteSecret: random(32),
    inviteKemSeed: random(120),
    nA: random(32),
    capA: random(32),
    offerRnd: random(32),
    offerSalt: random(32),
  });
}

// ---------------------------------------------------------------- step 2

export interface AnswerRandom {
  capB: Bytes; // 32
  m: Bytes; // 32
  e: Bytes; // 56
  rnd: Bytes; // 32
  salt: Bytes; // 32
}

export async function answerOfferDerand(id: Identity, invite: ParsedInvite, offer: Bytes, now: number, r: AnswerRandom) {
  checkNow(now);
  checkLen('capB', r.capB, 32);
  checkLen('m', r.m, 32);
  checkLen('e', r.e, 56);
  checkLen('rnd', r.rnd, 32);
  checkLen('salt', r.salt, 32);
  return guarded(async () => {
    const mbx = await mailboxId(invite.inviteSecret);
    // 1. AEAD (the header is part of the AAD and checked next)
    const opened = await openSealed(invite.inviteSecret, 'offer key', mbx, mbx, offer);
    if (!equalBytes(opened.header, HDR_OFFER)) fail();
    const body = opened.body;
    // 2. body length
    if (body.length !== OFFER_BODY) fail();
    // 3. bundle_A valid
    const bundleA = parseBundle(body.subarray(0, BUNDLE_LENGTH));
    // 4. fingerprint equals the one from the link
    if (!equalBytes(fingerprint(bundleA.bytes), invite.fp)) fail();
    // 5. own invite
    if (equalBytes(invite.fp, id.fp)) fail();
    // 6. expiry window
    const exp = be64(body, 4275);
    if (exp > BigInt(Number.MAX_SAFE_INTEGER)) fail();
    const expiresAt = Number(exp);
    if (now > expiresAt + SKEW_MS || expiresAt > now + DAY_MS + SKEW_MS) fail();
    // 7. sig_A
    if (!compVerify(bundleA.compSigPk, concat(mbx, body.subarray(0, OFFER_SIGNED)), body.subarray(OFFER_SIGNED), CTX_OFFER)) fail();

    const ekInv = body.subarray(2651, 4275);
    const cA = body.slice(4283, 4347);
    const { ct, ss } = compEncapsDerand(ekInv, r.m, r.e);
    const tp = transcript(mbx, bundleA.bytes, ekInv, u64(expiresAt), cA, id.bundle, ct);
    const sigB = compSignDerand(id.sk, tp, CTX_ANSWER, r.rnd);
    const kBody = await kdf(ss, invite.inviteSecret, 'answer body', concat(mbx, H(ct)), 32);
    const inner = await aeadSeal(kBody, ZERO_NONCE, concat(id.bundle, sigB), EMPTY);
    kBody.fill(0);
    const answer = await sealDerand(invite.inviteSecret, 'answer key', mbx, HDR_ANSWER, mbx, concat(ct, inner), r.salt);
    const pairSecret = await kdf(ss, invite.inviteSecret, 'pair secret', tp, 32);
    const confirmKey = await kdf(ss, invite.inviteSecret, 'pair confirm', tp, 64);
    const pending: PendingPairing = { fpA: invite.fp.slice(), bundleA: bundleA.bytes, mailboxId: mbx, ss, tp, cA, pairSecret, confirmKey, capB: r.capB };
    return { answer, answerVerifier: await capVerifier(r.capB), pending };
  });
}

export function answerOffer(id: Identity, invite: ParsedInvite, offer: Bytes, now: number) {
  return answerOfferDerand(id, invite, offer, now, { capB: random(32), m: random(32), e: random(56), rnd: random(32), salt: random(32) });
}

// ---------------------------------------------------------------- step 3

export async function confirmAnswerDerand(id: Identity, state: InviterState, answer: Bytes, r: { salt: Bytes }) {
  checkLen('salt', r.salt, 32);
  checkLen('inviteSecret', state.inviteSecret, 32);
  checkLen('inviteKemSeed', state.inviteKemSeed, 120);
  checkLen('nA', state.nA, 32);
  checkLen('mailboxId', state.mailboxId, 32);
  return guarded(async () => {
    const mbx = state.mailboxId;
    // 1. outer AEAD
    const opened = await openSealed(state.inviteSecret, 'answer key', mbx, mbx, answer);
    if (!equalBytes(opened.header, HDR_ANSWER)) fail();
    const body = opened.body;
    // 2. body length
    if (body.length !== ANSWER_BODY) fail();
    // 3. Decaps
    const ctB = body.subarray(0, COMPKEM_CT);
    const ss = compDecaps(state.inviteKemSeed, ctB);
    // 4. inner AEAD under kBody
    const kBody = await kdf(ss, state.inviteSecret, 'answer body', concat(mbx, H(ctB)), 32);
    const inner = await aeadOpen(kBody, ZERO_NONCE, body.subarray(COMPKEM_CT), EMPTY);
    kBody.fill(0);
    // 5. bundle_B valid
    const bundleB = parseBundle(inner.subarray(0, BUNDLE_LENGTH));
    // 6. not our own fingerprint
    const fpB = fingerprint(bundleB.bytes);
    if (equalBytes(fpB, state.fpA)) fail();
    // 7. sig_B over the TP that A computes
    const { ek } = compKemKeyGen(state.inviteKemSeed);
    const tp = transcript(mbx, id.bundle, ek, u64(state.expiresAt), sasCommitment(state.nA), bundleB.bytes, ctB);
    if (!compVerify(bundleB.compSigPk, tp, inner.subarray(BUNDLE_LENGTH), CTX_ANSWER)) fail();

    const pairSecret = await kdf(ss, state.inviteSecret, 'pair secret', tp, 32);
    const confirmKey = await kdf(ss, state.inviteSecret, 'pair confirm', tp, 64);
    const tag = await mac(confirmKey, concat(tp, state.nA));
    const confirm = await sealDerand(ss, 'confirm key', concat(mbx, tp), HDR_CONFIRM, mbx, concat(state.nA, tag), r.salt);
    const sas = await sasOf(state.nA, tp);
    const contact: NewContact = { fp: fpB, bundle: bundleB.bytes, pairSecret };
    return { confirm, contact, sas };
  });
}

export function confirmAnswer(id: Identity, state: InviterState, answer: Bytes) {
  return confirmAnswerDerand(id, state, answer, { salt: random(32) });
}

// ---------------------------------------------------------------- step 4

export async function finishPairing(pending: PendingPairing, confirm: Bytes) {
  checkLen('ss', pending.ss, 32);
  checkLen('tp', pending.tp, 64);
  checkLen('mailboxId', pending.mailboxId, 32);
  checkLen('confirmKey', pending.confirmKey, 64);
  checkLen('cA', pending.cA, 64);
  return guarded(async () => {
    const mbx = pending.mailboxId;
    // 1. AEAD under the key from the stored ss and TP
    const opened = await openSealed(pending.ss, 'confirm key', concat(mbx, pending.tp), mbx, confirm);
    if (!equalBytes(opened.header, HDR_CONFIRM)) fail();
    // 2. body length
    if (opened.body.length !== CONFIRM_BODY) fail();
    const nA = opened.body.subarray(0, 32);
    // 3. confirmation MAC (crypto.subtle.verify)
    if (!(await macVerify(pending.confirmKey, opened.body.subarray(32), concat(pending.tp, nA)))) fail();
    // 4. SAS commitment
    if (!equalBytes(sasCommitment(nA), pending.cA)) fail();
    const contact: NewContact = { fp: pending.fpA, bundle: pending.bundleA, pairSecret: pending.pairSecret };
    return { contact, sas: await sasOf(nA, pending.tp) };
  });
}

