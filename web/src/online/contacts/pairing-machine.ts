/**
 * The pairing machine: a pure decision function over the transition table of the P2 spec, section "Transitions".
 *
 * Origin: ADR 0006, "Pairing over the mailbox" steps 1 to 8, "Abort", "Errors" (the message table), "Deadline and lifetimes", "Writes and
 * retries"; the P2 spec, "Transitions" and "Abort". Each branch below names the row of the table that it implements.
 * Rationale: no I/O, no clock and no crypto here. The runner reads the stored record, turns what it saw into an `Event`, runs `decide` and executes
 * the commands. So every rule of the table is tested without a store, a network or a key.
 * Limits: the machine knows only the flags it is given. Whether a write was accepted in this run is the runner's memory, not the record's.
 */
import type { SasResult } from '../crypto/index.ts';
import type { Slot } from '../contract.ts';

export type Text = 'C6' | 'C7' | 'C8' | 'C9' | 'C10' | 'C11' | 'invalid-invite' | 'invite-used' | 'invite-expired';
export type Phase = 'preparing' | 'invite-open' | 'reading-offer' | 'answered' | 'comparing' | 'waiting' | 'added' | 'ended';

export interface MachineState {
  side: 'inviter' | 'invitee';
  stage: 'invite' | 'reading-offer' | 'answered' | 'comparing';
  now: number;
  deadline: number; // the pairing deadline of the record
  inviteExpiresAt: number | null; // A's invite only
  offerAccepted: boolean; // in this run
  answerAccepted: boolean;
  confirmAccepted: boolean; // A: acceptsEntries
  ownOkAccepted: boolean;
  sasMatched: boolean;
  peerOkVerified: boolean;
  ownOkSealed: boolean;
  replaceAgreed: boolean;
  contactExists: boolean; // a contact with the peer's fingerprint exists
}

export type ReadView =
  | 'gone'
  | 'retry'
  | { hasOffer: boolean; answer: 'none' | 'own' | 'other'; confirm: boolean; sasOkB: boolean; sasOkA: boolean };

export type Event =
  | { t: 'tick' }
  | { t: 'write'; slot: Slot; outcome: 'accepted' | 'taken' | 'gone' | 'bad-capability' | 'retry' }
  | { t: 'read'; view: ReadView }
  | { t: 'crypto-failed'; step: 'confirm-answer' | 'answer-offer' | 'finish-pairing' | 'open-sas-ok' }
  | { t: 'entry'; result: SasResult }
  | { t: 'replace'; yes: boolean }
  | { t: 'peer-ok-verified' }
  | { t: 'cancel' };

export type Command =
  | { c: 'abort'; text: Text | null }
  | { c: 'accept'; flag: 'offer' | 'answer' | 'confirm' | 'ownOk' }
  | { c: 'confirm-answer' }
  | { c: 'answer-offer' }
  | { c: 'finish-pairing' }
  | { c: 'open-sas-ok'; slot: 'sasOkA' | 'sasOkB' }
  | { c: 'seal-and-write' }
  | { c: 'ask-replace' }
  | { c: 'store-replace-agreed' }
  | { c: 'activate' };

const abort = (text: Text | null): Command[] => [{ c: 'abort', text }];

/** The seal step of ADR 0006, steps 6 and 7: after the code check; the inviter also after the peer's confirmation; and, with a contact of the same fingerprint, after the user's consent. */
function canSeal(s: MachineState): boolean {
  if (!s.sasMatched || s.ownOkSealed) return false;
  if (s.side === 'inviter' && !s.peerOkVerified) return false;
  return !s.contactExists || s.replaceAgreed;
}

function afterCodeOrConsent(s: MachineState): Command[] {
  if (s.sasMatched && s.contactExists && !s.replaceAgreed) return [{ c: 'ask-replace' }];
  return canSeal(s) ? [{ c: 'seal-and-write' }] : [];
}

export function decide(s: MachineState, ev: Event): Command[] {
  if (ev.t === 'cancel') return abort('C11'); // row "any stored state ... P6 calls cancel"
  // Owner decision R16 (2026-12-18): the inviter refuses an invite older than 24 hours by its own clock, at a load, at a read and when a timer fires,
  // also when an answer waits. It replaces the earlier rule "5 minutes after the expiry, if unanswered". The invitee keeps its 300 s skew window (crypto module).
  if ((ev.t === 'tick' || ev.t === 'read') && s.stage === 'invite' && s.inviteExpiresAt !== null && s.now > s.inviteExpiresAt) return abort('invite-expired');
  if ((ev.t === 'tick' || ev.t === 'read') && s.now >= s.deadline) {
    // rows "the invite ends unanswered" (A, no text) and "any stored state: the deadline" (C11)
    return abort(s.side === 'inviter' && s.stage === 'invite' ? null : 'C11');
  }
  switch (ev.t) {
    case 'tick':
      return tick(s);
    case 'write':
      return written(s, ev.slot, ev.outcome);
    case 'read':
      return read(s, ev.view);
    case 'crypto-failed':
      if (ev.step === 'answer-offer') return abort('invalid-invite'); // row "B, ReadingOffer: answerOffer throws"
      return abort('C11'); // rows "confirmAnswer throws", "finishPairing throws", "a failed check of openSasOk"
    case 'entry':
      switch (ev.result) {
        case 'match':
          return afterCodeOrConsent({ ...s, sasMatched: true });
        case 'mismatch':
          return abort('C8');
        case 'collision':
        case 'expired':
          return abort('C11');
        default:
          return []; // own, wrong, format: the record and the field handle these
      }
    case 'replace':
      if (!ev.yes) return abort('C11');
      return [{ c: 'store-replace-agreed' }, ...afterReplace(s)];
    case 'peer-ok-verified':
      if (s.side === 'invitee') return [{ c: 'activate' }]; // row "B, Waiting: a read shows sasOkA"
      return afterCodeOrConsent({ ...s, peerOkVerified: true }); // row "A, ComparingA: sasMatched and peerOkVerified"
  }
}

/** After "yes": the step that waited for the user's consent goes on. */
function afterReplace(s: MachineState): Command[] {
  const agreed = { ...s, replaceAgreed: true };
  if (agreed.sasMatched && agreed.peerOkVerified && agreed.ownOkSealed && (s.side === 'invitee' || s.ownOkAccepted)) return [{ c: 'activate' }];
  return canSeal(agreed) ? [{ c: 'seal-and-write' }] : [];
}

/** A load, a use of the record or the deadline timer: write the stored blob of the state again, or go on where the record stands. */
function tick(s: MachineState): Command[] {
  if (s.stage === 'comparing') {
    if (s.side === 'invitee' && s.peerOkVerified && s.ownOkSealed) return [{ c: 'activate' }]; // an activation that waited for the consent of a replacement
    if (s.side === 'inviter' && s.ownOkSealed && s.ownOkAccepted) return [{ c: 'activate' }];
  }
  return [];
}

function written(s: MachineState, slot: Slot, outcome: 'accepted' | 'taken' | 'gone' | 'bad-capability' | 'retry'): Command[] {
  if (outcome === 'retry') return [];
  if (outcome === 'accepted') {
    switch (slot) {
      case 'offer':
        return [{ c: 'accept', flag: 'offer' }];
      case 'answer':
        return [{ c: 'accept', flag: 'answer' }];
      case 'confirm':
        return [{ c: 'accept', flag: 'confirm' }];
      case 'sasOkB':
        return [{ c: 'accept', flag: 'ownOk' }];
      case 'sasOkA':
        return [{ c: 'accept', flag: 'ownOk' }, { c: 'activate' }]; // row "A, ComparingA: write of sasOkA accepted"
    }
  }
  // a final refusal
  if (slot === 'answer') return abort(outcome === 'taken' ? 'invite-used' : 'invalid-invite'); // rows "B, Answered: write final"
  return abort('C11');
}

function read(s: MachineState, v: ReadView): Command[] {
  if (v === 'retry') return [];
  if (v === 'gone') {
    if (s.stage === 'reading-offer') return abort('invalid-invite');
    if (s.stage === 'answered' && !s.answerAccepted) return abort('invalid-invite'); // "a read gone before the answer was accepted"
    return abort('C11');
  }
  switch (s.stage) {
    case 'reading-offer':
      return v.hasOffer ? [{ c: 'answer-offer' }] : abort('invalid-invite');
    case 'invite':
      if (v.answer !== 'none') return [{ c: 'confirm-answer' }];
      return [];
    case 'answered':
      return v.confirm && (s.answerAccepted || v.answer === 'own') ? [{ c: 'finish-pairing' }] : [];
    case 'comparing':
      if (s.side === 'inviter') return v.sasOkB && !s.peerOkVerified ? [{ c: 'open-sas-ok', slot: 'sasOkB' }] : [];
      return s.ownOkAccepted && v.sasOkA && !s.peerOkVerified ? [{ c: 'open-sas-ok', slot: 'sasOkA' }] : [];
  }
}
