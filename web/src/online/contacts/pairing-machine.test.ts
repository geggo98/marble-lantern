/**
 * The pairing machine against the transition table of the P2 spec, "Transitions" (and "Abort", item 4: which text each abort reports).
 * Expected values: each case below names the row of the table that it checks; the commands and texts are copied from the table's "Effects" column,
 * never taken from the machine's output. Boundary cases check both sides of an edge ("deadline - 1" stays, "deadline" ends; "expiresAt + 300,000"
 * stays, "+ 300,001" ends).
 * Coverage contribution: every branch of pairing-machine.ts.
 */
import { describe, expect, it } from 'vitest';
import { UNANSWERED_GRACE_MS, decide, type Command, type Event, type MachineState } from './pairing-machine.ts';

const NOW = 1_000_000;
const base = (o: Partial<MachineState>): MachineState => ({
  side: 'inviter', stage: 'invite', now: NOW, deadline: NOW + 10_000_000, inviteExpiresAt: NOW + 100_000, offerAccepted: false, answerAccepted: false, confirmAccepted: false,
  ownOkAccepted: false, sasMatched: false, peerOkVerified: false, ownOkSealed: false, replaceAgreed: false, contactExists: false, ...o,
});
const A = (o: Partial<MachineState> = {}) => base({ side: 'inviter', ...o });
const B = (o: Partial<MachineState> = {}) => base({ side: 'invitee', stage: 'answered', inviteExpiresAt: null, ...o });
const noRead = { hasOffer: false, answer: 'none', confirm: false, sasOkA: false, sasOkB: false } as const;
const abort = (text: string | null): Command[] => [{ c: 'abort', text: text as never }];

describe('rows of side A', () => {
  it('Preparing, write accepted: the offer counts as accepted', () => {
    expect(decide(A(), { t: 'write', slot: 'offer', outcome: 'accepted' })).toEqual([{ c: 'accept', flag: 'offer' }]);
  });
  it.each(['taken', 'gone', 'bad-capability'] as const)('Preparing or InviteOpen, write final (%s): abort with C11', (outcome) => {
    expect(decide(A(), { t: 'write', slot: 'offer', outcome })).toEqual(abort('C11'));
  });
  it('a retry changes nothing', () => {
    expect(decide(A(), { t: 'write', slot: 'offer', outcome: 'retry' })).toEqual([]);
  });
  it('InviteOpen, a read shows an answer: confirmAnswer', () => {
    expect(decide(A({ offerAccepted: true }), { t: 'read', view: { ...noRead, hasOffer: true, answer: 'other' } })).toEqual([{ c: 'confirm-answer' }]);
  });
  it('confirmAnswer throws: abort with C11', () => {
    expect(decide(A(), { t: 'crypto-failed', step: 'confirm-answer' })).toEqual(abort('C11'));
  });
  it('the invite ends unanswered: stays at expiresAt + 300,000, ends without text at + 300,001', () => {
    const edge = (A().inviteExpiresAt as number) + UNANSWERED_GRACE_MS;
    expect(UNANSWERED_GRACE_MS).toBe(300_000);
    expect(decide(A({ now: edge }), { t: 'read', view: { ...noRead, hasOffer: true } })).toEqual([]);
    expect(decide(A({ now: edge + 1 }), { t: 'read', view: { ...noRead, hasOffer: true } })).toEqual(abort(null));
  });
  it('the deadline: an open invite ends without text, any other record with C11; at deadline - 1 it stays', () => {
    expect(decide(A({ deadline: NOW + 1 }), { t: 'tick' })).toEqual([]);
    expect(decide(A({ deadline: NOW }), { t: 'tick' })).toEqual(abort(null));
    expect(decide(A({ deadline: NOW }), { t: 'read', view: 'retry' })).toEqual(abort(null));
    expect(decide(A({ stage: 'comparing', deadline: NOW + 1 }), { t: 'tick' })).toEqual([]);
    expect(decide(A({ stage: 'comparing', deadline: NOW }), { t: 'tick' })).toEqual(abort('C11'));
  });
  it('ComparingA, write of confirm accepted: entries are accepted', () => {
    expect(decide(A({ stage: 'comparing' }), { t: 'write', slot: 'confirm', outcome: 'accepted' })).toEqual([{ c: 'accept', flag: 'confirm' }]);
  });
  it('a confirm write refused as taken: abort with C11 (criterion 27)', () => {
    expect(decide(A({ stage: 'comparing' }), { t: 'write', slot: 'confirm', outcome: 'taken' })).toEqual(abort('C11'));
  });
  it('ComparingA, a read shows sasOkB and peerOkVerified is false: openSasOk; once verified: nothing again', () => {
    const s = A({ stage: 'comparing', confirmAccepted: true });
    expect(decide(s, { t: 'read', view: { ...noRead, sasOkB: true } })).toEqual([{ c: 'open-sas-ok', slot: 'sasOkB' }]);
    expect(decide({ ...s, peerOkVerified: true }, { t: 'read', view: { ...noRead, sasOkB: true } })).toEqual([]);
    expect(decide(s, { t: 'read', view: noRead })).toEqual([]);
  });
  it('sasMatched and peerOkVerified: seal; not before the peer confirmation (A seals after sasOkB verified)', () => {
    const s = A({ stage: 'comparing', sasMatched: true });
    expect(decide(s, { t: 'peer-ok-verified' })).toEqual([{ c: 'seal-and-write' }]);
    expect(decide({ ...s, peerOkVerified: false }, { t: 'entry', result: 'match' })).toEqual([]); // code check passed, peer confirmation missing
    expect(decide({ ...s, sasMatched: false, peerOkVerified: true }, { t: 'entry', result: 'match' })).toEqual([{ c: 'seal-and-write' }]);
  });
  it('with a contact of the same fingerprint and no consent: ask first, seal after "yes"', () => {
    const s = A({ stage: 'comparing', sasMatched: true, peerOkVerified: true, contactExists: true });
    expect(decide({ ...s, sasMatched: false }, { t: 'entry', result: 'match' })).toEqual([{ c: 'ask-replace' }]);
    expect(decide(s, { t: 'replace', yes: true })).toEqual([{ c: 'store-replace-agreed' }, { c: 'seal-and-write' }]);
    expect(decide(s, { t: 'replace', yes: false })).toEqual(abort('C11'));
    expect(decide({ ...s, replaceAgreed: true }, { t: 'peer-ok-verified' })).toEqual([{ c: 'seal-and-write' }]);
  });
  it('write of sasOkA accepted: activate', () => {
    expect(decide(A({ stage: 'comparing', ownOkSealed: true }), { t: 'write', slot: 'sasOkA', outcome: 'accepted' })).toEqual([{ c: 'accept', flag: 'ownOk' }, { c: 'activate' }]);
  });
  it('a sealed confirmation is not sealed twice', () => {
    expect(decide(A({ stage: 'comparing', sasMatched: true, peerOkVerified: true, ownOkSealed: true }), { t: 'peer-ok-verified' })).toEqual([]);
  });
});

describe('rows of side B', () => {
  it('ReadingOffer, the read shows an offer: answerOffer; no offer: "invalid or expired invite"', () => {
    const s = B({ stage: 'reading-offer' });
    expect(decide(s, { t: 'read', view: { ...noRead, hasOffer: true } })).toEqual([{ c: 'answer-offer' }]);
    expect(decide(s, { t: 'read', view: noRead })).toEqual(abort('invalid-invite'));
    expect(decide(s, { t: 'read', view: 'gone' })).toEqual(abort('invalid-invite'));
    expect(decide(s, { t: 'crypto-failed', step: 'answer-offer' })).toEqual(abort('invalid-invite'));
  });
  it('Answered, write final taken: "invite already used"; gone or bad capability: "invalid or expired invite"', () => {
    expect(decide(B(), { t: 'write', slot: 'answer', outcome: 'taken' })).toEqual(abort('invite-used'));
    expect(decide(B(), { t: 'write', slot: 'answer', outcome: 'gone' })).toEqual(abort('invalid-invite'));
    expect(decide(B(), { t: 'write', slot: 'answer', outcome: 'bad-capability' })).toEqual(abort('invalid-invite'));
    expect(decide(B(), { t: 'write', slot: 'answer', outcome: 'accepted' })).toEqual([{ c: 'accept', flag: 'answer' }]);
  });
  it('Answered, a read gone: before the answer was accepted "invalid or expired invite", after it C11', () => {
    expect(decide(B({ answerAccepted: false }), { t: 'read', view: 'gone' })).toEqual(abort('invalid-invite'));
    expect(decide(B({ answerAccepted: true }), { t: 'read', view: 'gone' })).toEqual(abort('C11'));
  });
  it('Answered, a read shows confirm: only if the answer was accepted in this run or the read shows B\'s own answer', () => {
    const view = { ...noRead, confirm: true, answer: 'other' as const };
    expect(decide(B({ answerAccepted: false }), { t: 'read', view })).toEqual([]);
    expect(decide(B({ answerAccepted: true }), { t: 'read', view })).toEqual([{ c: 'finish-pairing' }]);
    expect(decide(B({ answerAccepted: false }), { t: 'read', view: { ...view, answer: 'own' } })).toEqual([{ c: 'finish-pairing' }]);
    expect(decide(B({ answerAccepted: true }), { t: 'read', view: noRead })).toEqual([]);
  });
  it('finishPairing throws: C11', () => {
    expect(decide(B(), { t: 'crypto-failed', step: 'finish-pairing' })).toEqual(abort('C11'));
  });
  it('ComparingB, sasMatched: seal; write of sasOkB accepted: waiting; a read of sasOkA only after sasOkB was accepted', () => {
    const s = B({ stage: 'comparing', sasMatched: true });
    expect(decide({ ...s, sasMatched: false }, { t: 'entry', result: 'match' })).toEqual([{ c: 'seal-and-write' }]);
    expect(decide({ ...s, ownOkSealed: true }, { t: 'write', slot: 'sasOkB', outcome: 'accepted' })).toEqual([{ c: 'accept', flag: 'ownOk' }]);
    const waiting = { ...s, ownOkSealed: true, ownOkAccepted: true };
    expect(decide(waiting, { t: 'read', view: { ...noRead, sasOkA: true } })).toEqual([{ c: 'open-sas-ok', slot: 'sasOkA' }]);
    expect(decide({ ...waiting, ownOkAccepted: false }, { t: 'read', view: { ...noRead, sasOkA: true } })).toEqual([]);
    expect(decide({ ...waiting, peerOkVerified: true }, { t: 'read', view: { ...noRead, sasOkA: true } })).toEqual([]);
  });
  it('Waiting, sasOkA verified: activate (no delete)', () => {
    expect(decide(B({ stage: 'comparing', sasMatched: true, ownOkSealed: true, ownOkAccepted: true }), { t: 'peer-ok-verified' })).toEqual([{ c: 'activate' }]);
  });
  it('an activation that waited for the consent of a replacement goes on at the next tick', () => {
    const waiting = B({ stage: 'comparing', sasMatched: true, ownOkSealed: true, ownOkAccepted: true, peerOkVerified: true });
    expect(decide(waiting, { t: 'tick' })).toEqual([{ c: 'activate' }]);
    expect(decide({ ...waiting, peerOkVerified: false }, { t: 'tick' })).toEqual([]);
    expect(decide(A({ stage: 'comparing', ownOkSealed: true, ownOkAccepted: true }), { t: 'tick' })).toEqual([{ c: 'activate' }]);
    expect(decide(A({ stage: 'comparing', ownOkSealed: true, ownOkAccepted: false }), { t: 'tick' })).toEqual([]);
  });
  it('"yes" after the contact appeared late: store the decision and activate', () => {
    const s = B({ stage: 'comparing', sasMatched: true, ownOkSealed: true, ownOkAccepted: true, peerOkVerified: true, contactExists: true });
    expect(decide(s, { t: 'replace', yes: true })).toEqual([{ c: 'store-replace-agreed' }, { c: 'activate' }]);
    const a = A({ stage: 'comparing', sasMatched: true, ownOkSealed: true, ownOkAccepted: true, peerOkVerified: true, contactExists: true });
    expect(decide(a, { t: 'replace', yes: true })).toEqual([{ c: 'store-replace-agreed' }, { c: 'activate' }]);
  });
});

describe('rows of both sides', () => {
  const entry = (result: Extract<Event, { t: 'entry' }>['result']) => decide(A({ stage: 'comparing' }), { t: 'entry', result });
  it('mismatch: C8; collision and expired: C11; own, wrong and format: nothing for the machine', () => {
    expect(entry('mismatch')).toEqual(abort('C8'));
    expect(entry('collision')).toEqual(abort('C11'));
    expect(entry('expired')).toEqual(abort('C11'));
    for (const r of ['own', 'wrong', 'format'] as const) expect(entry(r)).toEqual([]);
  });
  it('cancel aborts with C11 in every state', () => {
    for (const s of [A(), A({ stage: 'comparing' }), B(), B({ stage: 'comparing' }), B({ stage: 'reading-offer' })]) expect(decide(s, { t: 'cancel' })).toEqual(abort('C11'));
  });
  it('a read gone, in any stored state after the offer: C11', () => {
    expect(decide(A({ offerAccepted: true }), { t: 'read', view: 'gone' })).toEqual(abort('C11'));
    expect(decide(A({ stage: 'comparing' }), { t: 'read', view: 'gone' })).toEqual(abort('C11'));
    expect(decide(B({ stage: 'comparing', answerAccepted: true }), { t: 'read', view: 'gone' })).toEqual(abort('C11'));
  });
  it('a failed check of openSasOk: C11', () => {
    expect(decide(A({ stage: 'comparing' }), { t: 'crypto-failed', step: 'open-sas-ok' })).toEqual(abort('C11'));
  });
  it('a retry read changes nothing', () => {
    expect(decide(B({ stage: 'comparing' }), { t: 'read', view: 'retry' })).toEqual([]);
  });
  it('a tick of a healthy record before its deadline does nothing', () => {
    expect(decide(A({ offerAccepted: true }), { t: 'tick' })).toEqual([]);
  });
});
