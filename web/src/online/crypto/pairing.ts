/**
 * Pairing over the mailbox: four pure steps and the required SAS comparison (ADR 0006, "Pairing over the mailbox" and D15; spec "Pairing").
 *
 * Origin: every layout, label, key derivation and check order below is the ADR's. Step 1 `createInvite` (A, offer),
 * step 2 `answerOffer` (B, answer), step 3 `confirmAnswer` (A, confirmation), step 4 `finishPairing` (B, finish). Steps 3 and 4 return a `SasComparison`, not a contact; steps 5 to 8 are `confirmSas`, `sealSasOk`, `openSasOk` and `activateContact`, and only the last returns a contact.
 * Rationale: the steps are pure (no I/O, no clock, randomness as named parameters), so P2 stores the returned
 * plain-data state in IndexedDB as it is and the tests drive every check.
 * Limits: a step that throws returns nothing. Failures caused by network input are OnlineCryptoError; a
 * local value of the wrong size is RangeError. The order of the checks inside a step follows the ADR and is
 * not observable through the error.
 */
import { ascii, be64, concat, equalBytes, u32, u64, type Bytes } from './bytes.ts';
import { compKemKeyGen, compDecaps, compEncapsDerand, COMPKEM_CT } from './compkem.ts';
import { compSignDerand, compVerify } from './compsig.ts';
import { fail, guarded, guardedSync } from './errors.ts';
import { BUNDLE_LENGTH, parseBundle, fingerprint, pinBundle, type Identity } from './identity.ts';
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
  name: string;
  fpA: Bytes;
  inviteSecret: Bytes;
  inviteKemSeed: Bytes;
  nA: Bytes;
  capA: Bytes;
  mailboxId: Bytes;
  createdAt: number;
  expiresAt: number;
  offer: Bytes;
}
/** A pending pairing is not a contact: its pair secret is `pendingPairSecret`, so it does not fit a parameter that expects `pairSecret`. */
export interface PendingPairing {
  name: string;
  fpA: Bytes;
  bundleA: Bytes;
  mailboxId: Bytes;
  expiresAt: number;
  ss: Bytes;
  tp: Bytes;
  cA: Bytes;
  pendingPairSecret: Bytes;
  confirmKey: Bytes;
  sasOkKey: Bytes;
  capB: Bytes;
  answer: Bytes;
}
export interface NewContact {
  fp: Bytes;
  bundle: Bytes;
  pairSecret: Bytes;
  name: string;
}
/** Plain data of one pending pairing on one side, from step 3 (A) or step 4 (B) until activation or abort. */
export interface SasComparison {
  role: 'inviter' | 'invitee';
  name: string;
  fpPeer: Bytes;
  bundlePeer: Bytes;
  mailboxId: Bytes;
  deadline: number;
  ss: Bytes;
  tp: Bytes;
  pendingPairSecret: Bytes;
  sasOkKey: Bytes;
  cap: Bytes;
  sasShown: string;
  sasExpected: string;
  wrongEntries: 0 | 1 | 2 | 3;
  sasMatched: boolean;
  confirmBlob: Bytes | null;
  ownOkBlob: Bytes | null;
  peerOkVerified: boolean;
  ended: boolean;
}
export type SasResult = 'match' | 'own' | 'collision' | 'wrong' | 'format' | 'mismatch' | 'expired';

function checkLen(name: string, v: Bytes, n: number): void {
  if (!(v instanceof Uint8Array) || v.length !== n) throw new RangeError(`${name} must be ${n} bytes`);
}
function checkNow(now: number): void {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError('now must be a non-negative safe integer');
}

function checkName(name: string): void {
  if (typeof name !== 'string' || name.length === 0) throw new RangeError('name must be a non-empty string');
}

/** `c_A = H(PREFIX ‖ "sas commit" ‖ n_A)`. */
export const sasCommitment = (nA: Bytes): Bytes => H(concat(PREFIX, ascii('sas commit'), nA));

/**
 * `sas_A = be64(s[0..8)) mod 1,000,000`, `sas_B = be64(s[8..16)) mod 1,000,000`, each as six digits with leading zeros.
 * `BigInt`, no precision loss.
 */
export function sasCodes(s: Bytes): { sasA: string; sasB: string } {
  const six = (v: bigint) => (v % 1_000_000n).toString().padStart(6, '0');
  return { sasA: six(be64(s, 0)), sasB: six(be64(s, 8)) };
}
async function sasOf(nA: Bytes, tp: Bytes): Promise<{ sasA: string; sasB: string }> {
  return sasCodes(await mac(nA, concat(PREFIX, ascii('sas'), tp)));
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

export async function createInviteDerand(id: Identity, now: number, name: string, r: CreateInviteRandom) {
  checkNow(now);
  checkName(name);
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
    name,
    fpA: id.fp,
    inviteSecret: r.inviteSecret,
    inviteKemSeed: r.inviteKemSeed,
    nA: r.nA,
    capA: r.capA,
    mailboxId: mbx,
    createdAt: now,
    expiresAt,
    offer,
  };
  return { invite: encodeInvite(id.fp, r.inviteSecret), mailboxId: mbx, offer, offerVerifier: await capVerifier(r.capA), state };
}

export function createInvite(id: Identity, now: number, name: string) {
  return createInviteDerand(id, now, name, {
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

export async function answerOfferDerand(id: Identity, invite: ParsedInvite, offer: Bytes, now: number, name: string, r: AnswerRandom) {
  checkNow(now);
  checkName(name);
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
    const pendingPairSecret = await kdf(ss, invite.inviteSecret, 'pair secret', tp, 32);
    const confirmKey = await kdf(ss, invite.inviteSecret, 'pair confirm', tp, 64);
    const sasOkKey = await kdf(ss, invite.inviteSecret, 'pair sas ok', tp, 64);
    const pending: PendingPairing = {
      name,
      fpA: invite.fp.slice(),
      bundleA: bundleA.bytes,
      mailboxId: mbx,
      expiresAt,
      ss,
      tp,
      cA,
      pendingPairSecret,
      confirmKey,
      sasOkKey,
      capB: r.capB,
      answer,
    };
    return { answer, answerVerifier: await capVerifier(r.capB), pending };
  });
}

export function answerOffer(id: Identity, invite: ParsedInvite, offer: Bytes, now: number, name: string) {
  return answerOfferDerand(id, invite, offer, now, name, { capB: random(32), m: random(32), e: random(56), rnd: random(32), salt: random(32) });
}

// ---------------------------------------------------------------- step 3

export async function confirmAnswerDerand(id: Identity, state: InviterState, answer: Bytes, now: number, r: { salt: Bytes }) {
  checkNow(now);
  checkLen('salt', r.salt, 32);
  checkLen('inviteSecret', state.inviteSecret, 32);
  checkLen('inviteKemSeed', state.inviteKemSeed, 120);
  checkLen('nA', state.nA, 32);
  checkLen('mailboxId', state.mailboxId, 32);
  return guarded(async () => {
    // 0. pairing deadline
    if (now >= state.expiresAt + DAY_MS) fail();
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

    const pendingPairSecret = await kdf(ss, state.inviteSecret, 'pair secret', tp, 32);
    const confirmKey = await kdf(ss, state.inviteSecret, 'pair confirm', tp, 64);
    const sasOkKey = await kdf(ss, state.inviteSecret, 'pair sas ok', tp, 64);
    const tag = await mac(confirmKey, concat(tp, state.nA));
    confirmKey.fill(0); // kept in memory only for this step (ADR, step 3)
    const confirm = await sealDerand(ss, 'confirm key', concat(mbx, tp), HDR_CONFIRM, mbx, concat(state.nA, tag), r.salt);
    const { sasA, sasB } = await sasOf(state.nA, tp);
    const comparison: SasComparison = {
      role: 'inviter',
      name: state.name,
      fpPeer: fpB,
      bundlePeer: bundleB.bytes,
      mailboxId: mbx.slice(),
      deadline: state.expiresAt + DAY_MS,
      ss,
      tp,
      pendingPairSecret,
      sasOkKey,
      cap: state.capA.slice(),
      sasShown: sasA,
      sasExpected: sasB,
      wrongEntries: 0,
      sasMatched: false,
      confirmBlob: confirm,
      ownOkBlob: null,
      peerOkVerified: false,
      ended: false,
    };
    return { confirm, comparison };
  });
}

export function confirmAnswer(id: Identity, state: InviterState, answer: Bytes, now: number) {
  return confirmAnswerDerand(id, state, answer, now, { salt: random(32) });
}

// ---------------------------------------------------------------- step 4

export async function finishPairing(pending: PendingPairing, confirm: Bytes, now: number) {
  checkNow(now);
  checkLen('ss', pending.ss, 32);
  checkLen('tp', pending.tp, 64);
  checkLen('mailboxId', pending.mailboxId, 32);
  checkLen('confirmKey', pending.confirmKey, 64);
  checkLen('cA', pending.cA, 64);
  checkLen('pendingPairSecret', pending.pendingPairSecret, 32);
  checkLen('sasOkKey', pending.sasOkKey, 64);
  return guarded(async () => {
    // 0. pairing deadline
    if (now >= pending.expiresAt + DAY_MS) fail();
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
    const { sasA, sasB } = await sasOf(nA, pending.tp);
    const comparison: SasComparison = {
      role: 'invitee',
      name: pending.name,
      fpPeer: pending.fpA.slice(),
      bundlePeer: pending.bundleA.slice(),
      mailboxId: mbx.slice(),
      deadline: pending.expiresAt + DAY_MS,
      ss: pending.ss.slice(),
      tp: pending.tp.slice(),
      pendingPairSecret: pending.pendingPairSecret.slice(),
      sasOkKey: pending.sasOkKey.slice(),
      cap: pending.capB.slice(),
      sasShown: sasB,
      sasExpected: sasA,
      wrongEntries: 0,
      sasMatched: false,
      confirmBlob: null,
      ownOkBlob: null,
      peerOkVerified: false,
      ended: false,
    };
    return { comparison };
  });
}

// ---------------------------------------------------------------- steps 5 to 8: code check, SAS confirmations, activation

const THREE_TRIES = 3;
const HDR_SAS_OK_B = Uint8Array.of(0x01, 0x44); // sasOkB, written by the invitee
const HDR_SAS_OK_A = Uint8Array.of(0x01, 0x45); // sasOkA, written by the inviter
const LABEL_SAS_OK_B = concat(PREFIX, ascii('sas ok invitee'));
const LABEL_SAS_OK_A = concat(PREFIX, ascii('sas ok inviter'));

/**
 * Ends a comparison in place: the secrets hold only zero bytes and the codes are empty strings. `mailboxId` and `cap` stay,
 * because P4 deletes the mailbox with the own capability on abort. Every later SAS call with the object throws RangeError.
 */
function endComparison(c: SasComparison): void {
  c.ss.fill(0);
  c.tp.fill(0);
  c.pendingPairSecret.fill(0);
  c.sasOkKey.fill(0);
  c.sasShown = '';
  c.sasExpected = '';
  c.ended = true;
}
/** Check 1 of every SAS function (spec "Pairing"). */
function assertOpen(c: SasComparison): void {
  if (c.ended) throw new RangeError('the comparison has ended');
}
/** Check 2: at the pairing deadline the comparison ends. The caller turns the return value into its own outcome. */
function pastDeadline(c: SasComparison, now: number): boolean {
  checkNow(now);
  if (now < c.deadline) return false;
  endComparison(c);
  return true;
}
const triesLeft = (c: SasComparison): 0 | 1 | 2 | 3 => (THREE_TRIES - c.wrongEntries) as 0 | 1 | 2 | 3;

/** Step 5: checks the code that the user typed from the other device. Synchronous; compares a typed string with a local value. */
export function confirmSas(c: SasComparison, typed: string, now: number): { result: SasResult; triesLeft: 0 | 1 | 2 | 3; comparison: SasComparison } {
  assertOpen(c);
  if (pastDeadline(c, now)) return { result: 'expired', triesLeft: triesLeft(c), comparison: c };
  if (c.sasMatched) throw new RangeError('the code check has passed already');
  const entry = typed.replaceAll(' ', '');
  if (!/^[0-9]{6}$/.test(entry)) return { result: 'format', triesLeft: triesLeft(c), comparison: c };
  if (entry === c.sasShown) {
    if (c.sasExpected !== c.sasShown) return { result: 'own', triesLeft: triesLeft(c), comparison: c };
    const left = triesLeft(c);
    endComparison(c);
    return { result: 'collision', triesLeft: left, comparison: c };
  }
  if (entry === c.sasExpected) {
    c.sasMatched = true;
    return { result: 'match', triesLeft: triesLeft(c), comparison: c };
  }
  c.wrongEntries = (c.wrongEntries + 1) as 1 | 2 | 3;
  if (c.wrongEntries === THREE_TRIES) {
    endComparison(c);
    return { result: 'mismatch', triesLeft: 0, comparison: c };
  }
  return { result: 'wrong', triesLeft: triesLeft(c), comparison: c };
}

/** The MAC input `PREFIX ‖ "sas ok <role of the writer>" ‖ TP ‖ u32(sas_A) ‖ u32(sas_B)` (ADR, "SAS confirmation"). */
function sasOkMessage(c: SasComparison, writer: 'invitee' | 'inviter'): Bytes {
  const sasA = c.role === 'inviter' ? c.sasShown : c.sasExpected;
  const sasB = c.role === 'inviter' ? c.sasExpected : c.sasShown;
  return concat(writer === 'invitee' ? LABEL_SAS_OK_B : LABEL_SAS_OK_A, c.tp, u32(Number(sasA)), u32(Number(sasB)));
}

/**
 * Steps 6 and 7: seals the own SAS confirmation once. A second call returns the stored bytes and uses no salt. The invitee may
 * call it once the code check has passed, the inviter once it has passed and the peer's confirmation has verified.
 */
export async function sealSasOkDerand(c: SasComparison, now: number, r: { salt: Bytes }): Promise<{ blob: Bytes; comparison: SasComparison }> {
  assertOpen(c);
  if (pastDeadline(c, now)) fail();
  if (c.ownOkBlob !== null) return { blob: c.ownOkBlob, comparison: c };
  if (!c.sasMatched || (c.role === 'inviter' && !c.peerOkVerified)) throw new RangeError('the conditions for the own SAS confirmation do not hold');
  checkLen('salt', r.salt, 32);
  const writer = c.role;
  const body = await mac(c.sasOkKey, sasOkMessage(c, writer));
  const blob = await sealDerand(c.ss, 'sas ok key', concat(c.mailboxId, c.tp), writer === 'invitee' ? HDR_SAS_OK_B : HDR_SAS_OK_A, c.mailboxId, body, r.salt);
  c.ownOkBlob = blob;
  return { blob, comparison: c };
}

/** Production wrapper: the salt is drawn only if there is a blob to seal. */
export function sealSasOk(c: SasComparison, now: number) {
  const first = !c.ended && c.ownOkBlob === null;
  return sealSasOkDerand(c, now, { salt: first ? random(32) : new Uint8Array(32) });
}

/** Steps 7 and 8: verifies the peer's SAS confirmation. Any failed check ends the comparison and throws OnlineCryptoError. */
export async function openSasOk(c: SasComparison, blob: Bytes, now: number): Promise<SasComparison> {
  assertOpen(c);
  if (pastDeadline(c, now)) fail();
  if (c.peerOkVerified) throw new RangeError('the peer confirmation has verified already');
  if (c.role === 'invitee' && c.ownOkBlob === null) throw new RangeError('the invitee opens the peer confirmation only after its own');
  try {
    await guarded(async () => {
      const peerHeader = c.role === 'invitee' ? HDR_SAS_OK_A : HDR_SAS_OK_B;
      // 1. AEAD
      const opened = await openSealed(c.ss, 'sas ok key', concat(c.mailboxId, c.tp), c.mailboxId, blob);
      if (!equalBytes(opened.header, peerHeader)) fail();
      // 2. body length
      if (opened.body.length !== 64) fail();
      // 3. MAC (crypto.subtle.verify)
      if (!(await macVerify(c.sasOkKey, opened.body, sasOkMessage(c, c.role === 'invitee' ? 'inviter' : 'invitee')))) fail();
    });
  } catch (e) {
    endComparison(c);
    throw e;
  }
  c.peerOkVerified = true;
  return c;
}

/** Steps 7 and 8: the only function that returns a usable contact. Ends the comparison. */
export function activateContact(c: SasComparison, now: number): NewContact {
  assertOpen(c);
  if (pastDeadline(c, now)) fail();
  if (!c.sasMatched || c.ownOkBlob === null || !c.peerOkVerified) throw new RangeError('the conditions for activation do not hold');
  const contact: NewContact = { fp: c.fpPeer.slice(), bundle: c.bundlePeer.slice(), pairSecret: c.pendingPairSecret.slice(), name: c.name };
  endComparison(c);
  return contact;
}

// ---------------------------------------------------------------- restoring stored state (P2 spec, "Restoring stored pairing state")

const OFFER_BLOB = 9138;
const ANSWER_BLOB = 9082;
const CONFIRM_BLOB = 146;
const SAS_OK_BLOB = 114;

type Plain = Record<string, unknown>;

/** The value must be a plain object with exactly the named own keys, none inherited and none more. */
function plainWithKeys(value: unknown, keys: readonly string[]): Plain {
  if (typeof value !== 'object' || value === null) fail();
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) fail();
  const own = Object.keys(value);
  if (own.length !== keys.length || !keys.every((k) => Object.hasOwn(value, k))) fail();
  return value as Plain;
}
function bytesOf(v: Plain, key: string, n: number): Bytes {
  const b = v[key];
  if (!(b instanceof Uint8Array) || b.length !== n) fail();
  return b.slice();
}
function timeOf(v: Plain, key: string): number {
  const t = v[key];
  if (typeof t !== 'number' || !Number.isSafeInteger(t) || t < 0) fail();
  return t;
}
function nameOf(v: Plain): string {
  const n = v.name;
  if (typeof n !== 'string' || n.length === 0) fail();
  return n;
}
function boolOf(v: Plain, key: string): boolean {
  const b = v[key];
  if (typeof b !== 'boolean') fail();
  return b;
}
function digitsOf(v: Plain, key: string): string {
  const s = v[key];
  if (typeof s !== 'string' || !/^[0-9]{6}$/.test(s)) fail();
  return s;
}

/** Checks a value that was read from storage and returns a new, plain `InviterState`; throws OnlineCryptoError otherwise. */
export function restoreInviterState(value: unknown): InviterState {
  return guardedSync(() => {
    const v = plainWithKeys(value, ['name', 'fpA', 'inviteSecret', 'inviteKemSeed', 'nA', 'capA', 'mailboxId', 'createdAt', 'expiresAt', 'offer']);
    const createdAt = timeOf(v, 'createdAt');
    const expiresAt = timeOf(v, 'expiresAt');
    if (expiresAt !== createdAt + DAY_MS) fail();
    return {
      name: nameOf(v),
      fpA: bytesOf(v, 'fpA', 32),
      inviteSecret: bytesOf(v, 'inviteSecret', 32),
      inviteKemSeed: bytesOf(v, 'inviteKemSeed', 120),
      nA: bytesOf(v, 'nA', 32),
      capA: bytesOf(v, 'capA', 32),
      mailboxId: bytesOf(v, 'mailboxId', 32),
      createdAt,
      expiresAt,
      offer: bytesOf(v, 'offer', OFFER_BLOB),
    };
  });
}

/** The same for `PendingPairing`. The bundle must match the pinned fingerprint `fpA`. */
export function restorePendingPairing(value: unknown): PendingPairing {
  return guardedSync(() => {
    const v = plainWithKeys(value, ['name', 'fpA', 'bundleA', 'mailboxId', 'expiresAt', 'ss', 'tp', 'cA', 'pendingPairSecret', 'confirmKey', 'sasOkKey', 'capB', 'answer']);
    const fpA = bytesOf(v, 'fpA', 32);
    const bundle = v.bundleA;
    if (!(bundle instanceof Uint8Array)) fail();
    return {
      name: nameOf(v),
      fpA,
      bundleA: pinBundle(bundle, fpA).bytes,
      mailboxId: bytesOf(v, 'mailboxId', 32),
      expiresAt: timeOf(v, 'expiresAt'),
      ss: bytesOf(v, 'ss', 32),
      tp: bytesOf(v, 'tp', 64),
      cA: bytesOf(v, 'cA', 64),
      pendingPairSecret: bytesOf(v, 'pendingPairSecret', 32),
      confirmKey: bytesOf(v, 'confirmKey', 64),
      sasOkKey: bytesOf(v, 'sasOkKey', 64),
      capB: bytesOf(v, 'capB', 32),
      answer: bytesOf(v, 'answer', ANSWER_BLOB),
    };
  });
}

/**
 * The same for `SasComparison`. Besides shape and sizes it checks the order of steps 5 to 8 (ADR 0006): a live comparison has 0 to 2
 * wrong entries and has not ended; an own confirmation exists only after the code check; the inviter seals only after the peer's
 * confirmation verified; the invitee opens the peer's confirmation only after it sealed its own.
 */
export function restoreComparison(value: unknown): SasComparison {
  return guardedSync(() => {
    const v = plainWithKeys(value, [
      'role', 'name', 'fpPeer', 'bundlePeer', 'mailboxId', 'deadline', 'ss', 'tp', 'pendingPairSecret', 'sasOkKey', 'cap', 'sasShown', 'sasExpected',
      'wrongEntries', 'sasMatched', 'confirmBlob', 'ownOkBlob', 'peerOkVerified', 'ended',
    ]);
    const role = v.role;
    if (role !== 'inviter' && role !== 'invitee') fail();
    const fpPeer = bytesOf(v, 'fpPeer', 32);
    const bundle = v.bundlePeer;
    if (!(bundle instanceof Uint8Array)) fail();
    const wrongEntries = v.wrongEntries;
    if (wrongEntries !== 0 && wrongEntries !== 1 && wrongEntries !== 2) fail();
    if (v.ended !== false) fail();
    const sasMatched = boolOf(v, 'sasMatched');
    const peerOkVerified = boolOf(v, 'peerOkVerified');
    const rawConfirm = v.confirmBlob;
    const confirmBlob = role === 'inviter' ? bytesOf(v, 'confirmBlob', CONFIRM_BLOB) : rawConfirm === null ? null : fail();
    const rawOwn = v.ownOkBlob;
    const ownOkBlob = rawOwn === null ? null : bytesOf(v, 'ownOkBlob', SAS_OK_BLOB);
    if (ownOkBlob !== null && !sasMatched) fail();
    if (role === 'inviter' && ownOkBlob !== null && !peerOkVerified) fail();
    if (role === 'invitee' && peerOkVerified && ownOkBlob === null) fail();
    return {
      role,
      name: nameOf(v),
      fpPeer,
      bundlePeer: pinBundle(bundle, fpPeer).bytes,
      mailboxId: bytesOf(v, 'mailboxId', 32),
      deadline: timeOf(v, 'deadline'),
      ss: bytesOf(v, 'ss', 32),
      tp: bytesOf(v, 'tp', 64),
      pendingPairSecret: bytesOf(v, 'pendingPairSecret', 32),
      sasOkKey: bytesOf(v, 'sasOkKey', 64),
      cap: bytesOf(v, 'cap', 32),
      sasShown: digitsOf(v, 'sasShown'),
      sasExpected: digitsOf(v, 'sasExpected'),
      wrongEntries,
      sasMatched,
      confirmBlob,
      ownOkBlob,
      peerOkVerified,
      ended: false,
    };
  });
}
