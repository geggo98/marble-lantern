/**
 * The pairing runner: executes the commands of the pairing machine against the store, the crypto module, the mailbox port and the clock
 * (P2 spec, "Pairing runner", "Abort", "Activation and replacement", "Pairing API for P6").
 *
 * Origin: ADR 0006, "Pairing over the mailbox" steps 1 to 8, "Writes and retries", "Stored state across tabs", "Pairing states", "Deadline and
 * lifetimes", "Abort"; the P2 spec sections named above. The shared contract, rules K1 to K8, of the P4 spec.
 * Rationale: every step that stores or changes a record holds the pairing's Web Lock, reloads the record, computes, stores it after the forward
 * check and releases the lock; mailbox calls run outside the lock. Every blob is stored before its first send, so a closed page loses nothing.
 * Limits: this file imports nothing from `transport/` (rule K1) and calls no network function. Whether a write was accepted is kept in memory only,
 * so after a reload the runner writes the stored blob once more (a refusal that finds the same bytes counts as accepted, rule K2).
 */
import {
  activateContact, answerOffer, capVerifier, confirmAnswer, confirmSas, finishPairing, generateIdentity, mailboxId as deriveMailboxId, openSasOk, sealSasOk,
  type ParsedInvite,
} from '../crypto/index.ts';
import { ConsentRequiredError, isCurrentConsent } from '../consent.ts';
import { PAIRING_LOCK_PREFIX, MAX_ACTIVE_PAIRINGS_AND_CONTACTS, type Bytes, type Clock, type MailboxPort, type Slot, type WriteAuth } from '../contract.ts';
import { appUrl as defaultAppUrl, buildInviteLink } from './invite.ts';
import { decide, type Command, type Event, type MachineState, type Phase, type ReadView, type Text } from './pairing-machine.ts';
import { encodeQr } from './qr.ts';
import { b64url, readableCapA, type PairingRecord } from './records.ts';
import type { ContactsStore } from './store.ts';

const DAY_MS = 86_400_000;
const POLL_MS = 5_000; // ADR 0006, "Pairing states": a read every 5 s while the invite or SAS screen is visible
const RESET_WAIT_MS = 5_000;
const BACKOFF_MS = [2_000, 4_000, 8_000, 16_000, 32_000, 60_000]; // proposal of the spec
const MAX_STEPS = 12; // a pass makes progress in at most a few steps; the bound stops a loop that a damaged record could cause

export interface PairingView {
  id: string;
  side: 'inviter' | 'invitee';
  name: string;
  phase: Phase;
  link?: string;
  qr?: { version: number; size: number; modules: Uint8Array };
  code?: string;
  acceptsEntries: boolean;
  triesLeft?: 1 | 2 | 3;
  needsReplaceDecision: boolean;
  /** The server refused the write of the offer because its storage for invites is full, and the runner keeps trying (UI spec, gap G8; state 10.3). */
  waitingForServer: boolean;
  deadline: number;
  text?: Text;
}
export type EntryOutcome = 'match' | 'own' | 'wrong' | 'format' | 'mismatch' | 'ended' | 'not-yet';

export interface LockPort {
  run<T>(name: string, fn: () => Promise<T>): Promise<T>;
}
/** Production: the Web Locks API. Where it is missing, a lock per name inside this page only. */
export const browserLocks: LockPort = (() => {
  const chains = new Map<string, Promise<unknown>>();
  return {
    run<T>(name: string, fn: () => Promise<T>): Promise<T> {
      if (typeof navigator !== 'undefined' && navigator.locks) return navigator.locks.request(name, fn);
      const prev = chains.get(name) ?? Promise.resolve();
      const next = prev.then(fn, fn);
      chains.set(name, next.catch(() => undefined));
      return next;
    },
  };
})();

export interface Pairing {
  start(): Promise<void>;
  close(): void;
  createInvite(name: string): Promise<PairingView | 'contact-limit'>;
  answerInvite(invite: ParsedInvite, name: string): Promise<PairingView | 'contact-limit'>;
  list(): PairingView[];
  watch(id: string): () => void;
  enterCode(id: string, typed: string): Promise<EntryOutcome>;
  decideReplace(id: string, replace: boolean): Promise<void>;
  cancel(id: string): Promise<void>;
  resetIdentity(): Promise<void>;
  subscribe(listener: (views: PairingView[]) => void): () => void;
}

const systemClock: Clock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

interface Entry {
  id: string;
  side: 'inviter' | 'invitee';
  name: string;
  mailboxId: Bytes;
  stage: 'invite' | 'reading-offer' | 'answered' | 'comparing';
  invite?: ParsedInvite; // B, in memory only, until the answered record is stored
  offer: boolean; // written in this run
  answer: boolean;
  confirm: boolean;
  ownOk: boolean;
  ended: boolean;
  added: boolean;
  text?: Text;
  needsReplace: boolean;
  /** The last write of the offer was refused with `mailbox_full` and has not been accepted since (gap G8). */
  serverFull: boolean;
  deadline: number;
  /** The inviter's open invite only: the invite's `expiresAt`. From the first millisecond after it the inviter ends the invite (owner decision R16). */
  inviteExpiresAt?: number;
  link?: string;
  qr?: PairingView['qr'];
  code?: string;
  wrongEntries: number;
  sasMatched: boolean;
  watchers: number;
  releaseNeed?: () => void;
  cancelPoll?: () => void;
  cancelRetry?: () => void;
  retryAt: number;
  attempt: number;
  chain: Promise<void>;
  /** A pass that is queued and has not started: a further request joins it instead of queueing a second pass. */
  queued?: { wantRead: boolean };
  /** A pass is running: its requests wait for the connection, so a connection that appears needs no second pass. */
  running?: boolean;
  /** An abort has decided to end the pairing and has not yet deleted the record: the view stays as it was, without entries, until the record is gone. */
  closingView?: PairingView;
}

export function createPairing(deps: { store: ContactsStore; mailbox: MailboxPort; clock?: Clock; locks?: LockPort; appUrl?: string }): Pairing {
  const { store, mailbox } = deps;
  const clock = deps.clock ?? systemClock;
  const locks = deps.locks ?? browserLocks;
  const entries = new Map<string, Entry>();
  const listeners = new Set<(v: PairingView[]) => void>();
  const deferredDeletes: { mailboxId: Bytes; cap: Bytes }[] = [];
  let cancelDeadline: (() => void) | undefined;
  const offs: (() => void)[] = [];
  let closed = false;

  // ------------------------------------------------------------------------------------------ views
  function viewOf(e: Entry): PairingView {
    if (e.closingView) return e.closingView;
    const comparing = e.stage === 'comparing' && !e.ended;
    const accepts = comparing && !e.sasMatched && (e.side === 'invitee' || e.confirm);
    let phase: Phase;
    if (e.added) phase = 'added';
    else if (e.ended) phase = 'ended';
    else if (e.stage === 'invite') phase = e.offer ? 'invite-open' : 'preparing';
    else if (e.stage === 'reading-offer') phase = 'reading-offer';
    else if (e.stage === 'answered') phase = 'answered';
    else phase = e.side === 'invitee' && e.ownOk ? 'waiting' : 'comparing';
    const v: PairingView = {
      id: e.id, side: e.side, name: e.name, phase, acceptsEntries: accepts, needsReplaceDecision: e.needsReplace && !e.ended, waitingForServer: e.serverFull, deadline: e.deadline,
    };
    if (phase === 'invite-open' && e.link !== undefined) {
      v.link = e.link;
      if (e.qr) v.qr = e.qr;
    }
    if (comparing && e.code !== undefined) {
      v.code = e.code;
      if (!e.sasMatched) v.triesLeft = (3 - e.wrongEntries) as 1 | 2 | 3;
    }
    const text = e.text ?? (comparing && e.sasMatched ? 'C9' : undefined);
    if (text !== undefined) v.text = text;
    return v;
  }
  function emit(): void {
    if (closed) return;
    const views = [...entries.values()].map(viewOf);
    for (const l of [...listeners]) l(views);
  }

  // ------------------------------------------------------------------------------------------ small helpers
  const locked = <T>(id: string, fn: () => Promise<T>): Promise<T> => locks.run(PAIRING_LOCK_PREFIX + id, fn);

  function fromRecord(rec: PairingRecord, existing?: Entry): Entry {
    const base: Entry = existing ?? {
      id: rec.id, side: 'inviter', name: '', mailboxId: new Uint8Array(0), stage: 'invite', offer: false, answer: false, confirm: false, ownOk: false, ended: false, added: false,
      needsReplace: false, serverFull: false, deadline: 0, wrongEntries: 0, sasMatched: false, watchers: 0, retryAt: 0, attempt: 0, chain: Promise.resolve(),
    };
    if (rec.kind === 'invite') {
      Object.assign(base, { side: 'inviter', name: rec.invite.name, mailboxId: rec.invite.mailboxId, stage: 'invite', deadline: rec.invite.expiresAt + DAY_MS, inviteExpiresAt: rec.invite.expiresAt });
      if (base.link === undefined) {
        try {
          base.link = buildInviteLink(deps.appUrl ?? defaultAppUrl(), rec.invite.fpA, rec.invite.inviteSecret);
          base.qr = encodeQr(base.link);
        } catch {
          /* a link above 300 bytes or a QR above version 13: the link stays unshown */
        }
      }
    } else if (rec.kind === 'answered') {
      Object.assign(base, { side: 'invitee', name: rec.pending.name, mailboxId: rec.pending.mailboxId, stage: 'answered', deadline: rec.pending.expiresAt + DAY_MS });
    } else {
      const c = rec.comparison;
      base.inviteExpiresAt = undefined;
      Object.assign(base, {
        side: c.role, name: c.name, mailboxId: c.mailboxId, stage: 'comparing', deadline: c.deadline, code: c.sasShown, wrongEntries: c.wrongEntries, sasMatched: c.sasMatched,
      });
      base.link = undefined;
      base.qr = undefined;
    }
    return base;
  }

  async function load(e: Entry): Promise<PairingRecord | 'gone' | 'invalid'> {
    const p = await store.pairing(e.id);
    if (p === null) return 'gone';
    return p.record ?? 'invalid';
  }

  async function machineState(e: Entry, rec: PairingRecord | null): Promise<MachineState> {
    const now = clock.now();
    const base = {
      side: e.side, stage: e.stage, now, deadline: e.stage === 'reading-offer' ? Infinity : e.deadline, inviteExpiresAt: null as number | null, offerAccepted: e.offer, answerAccepted: e.answer, confirmAccepted: e.confirm,
      ownOkAccepted: e.ownOk, sasMatched: false, peerOkVerified: false, ownOkSealed: false, replaceAgreed: false, contactExists: false,
    };
    if (rec?.kind === 'invite') base.inviteExpiresAt = rec.invite.expiresAt;
    if (rec?.kind === 'comparing') {
      const c = rec.comparison;
      const contacts = await store.contacts();
      return { ...base, sasMatched: c.sasMatched, peerOkVerified: c.peerOkVerified, ownOkSealed: c.ownOkBlob !== null, replaceAgreed: rec.replaceAgreed, contactExists: contacts.some((k) => k.id === b64url(c.fpPeer)) };
    }
    return base;
  }

  /** The first instant at which the timer must run a pass of `e`: the end of the pairing, or for the inviter's open invite the first millisecond after its `expiresAt` (R16). */
  const dueAt = (e: Entry): number => (e.inviteExpiresAt === undefined ? e.deadline : Math.min(e.deadline, e.inviteExpiresAt + 1));

  function armDeadline(): void {
    cancelDeadline?.();
    cancelDeadline = undefined;
    if (closed) return;
    let min = Infinity;
    const now = clock.now();
    for (const e of entries.values()) if (!e.ended && dueAt(e) > now) min = Math.min(min, dueAt(e)); // one that is due is being ended by its pass
    if (min === Infinity) return;
    cancelDeadline = clock.setTimer(min - now, () => {
      cancelDeadline = undefined;
      const due = [...entries.values()].filter((e) => !e.ended && clock.now() >= dueAt(e));
      void Promise.all(due.map((e) => drive(e, false))).then(armDeadline);
    });
  }

  function scheduleRetry(e: Entry, notBefore: number): void {
    const now = clock.now();
    const wait = Math.max(notBefore - now, BACKOFF_MS[Math.min(e.attempt, BACKOFF_MS.length - 1)]!);
    e.attempt++;
    e.retryAt = now + wait;
    e.cancelRetry?.();
    e.cancelRetry = clock.setTimer(wait, () => {
      e.cancelRetry = undefined;
      void drive(e, false);
    });
  }

  function stopEntry(e: Entry): void {
    e.cancelPoll?.();
    e.cancelRetry?.();
    e.cancelPoll = e.cancelRetry = undefined;
    e.releaseNeed?.();
    e.releaseNeed = undefined;
    e.invite = undefined;
  }

  // ------------------------------------------------------------------------------------------ abort
  const capOfRecord = (p: { record: PairingRecord | null; raw: unknown }): Bytes | null =>
    p.record ? (p.record.kind === 'invite' ? p.record.invite.capA : p.record.kind === 'comparing' && p.record.comparison.role === 'inviter' ? p.record.comparison.cap : null) : readableCapA(p.raw as never);

  /** Sends the one delete of the inviter's mailbox; an unknown result is kept for the next connection. */
  function sendDelete(e: Entry, cap: Bytes | null): void {
    if (e.side !== 'inviter' || cap === null) return;
    const mbx = e.mailboxId;
    void mailbox.deleteOnce(mbx, cap).then(
      (r) => {
        if (r.kind === 'unknown') deferredDeletes.push({ mailboxId: mbx, cap });
      },
      () => deferredDeletes.push({ mailboxId: mbx, cap }),
    );
  }

  async function abort(e: Entry, text: Text | null): Promise<void> {
    if (e.ended) return;
    await requireConsent(); // after withdrawal nothing is sent and nothing ends: ADR 0007, "What the app never does" item 1
    if (e.ended) return;
    // `ended` stops every other step at once; the view shows the end only after the record is gone (ADR 0006, "Abort": effect 2, the delete, before effect 4, the text),
    // so `list()` never shows an ended pairing that the store still holds and that still counts as a slot.
    e.closingView = { ...viewOf(e), acceptsEntries: false };
    e.text = text ?? undefined; // the text and the end appear together: a view never shows "ended" without its text
    e.ended = true;
    stopEntry(e);
    let deleted = false;
    try {
      let cap: Bytes | null = null;
      try {
        const p = await store.pairing(e.id);
        if (p) cap = capOfRecord(p);
      } catch {
        /* the record cannot be read: no delete */
      }
      sendDelete(e, cap);
      try {
        await locked(e.id, () => store.deletePairing(e.id));
        deleted = true;
      } catch (err) {
        if (err instanceof ConsentRequiredError) throw err; // the pairing did not end: the record stays and the caller learns it
        /* the store is closed: the record stays until the data are deleted */
      }
    } finally {
      // PF1: a failed delete leaves the record stored, so the view stays frozen (model variant `Proposed`, step Show): "ended" only when the record is gone
      if (deleted) e.closingView = undefined;
    }
    emit();
    armDeadline();
  }

  // ------------------------------------------------------------------------------------------ command execution
  type Ctx = { slots?: Record<Slot, Bytes | null> };

  async function execute(e: Entry, cmds: Command[], ctx: Ctx): Promise<'again' | 'stop'> {
    let again = false;
    for (const cmd of cmds) {
      if (e.ended) return 'stop';
      switch (cmd.c) {
        case 'abort':
          await abort(e, cmd.text);
          return 'stop';
        case 'accept':
          if (cmd.flag === 'offer') e.offer = true;
          else if (cmd.flag === 'answer') e.answer = true;
          else if (cmd.flag === 'confirm') e.confirm = true;
          else e.ownOk = true;
          e.attempt = 0;
          emit();
          again = true;
          break;
        case 'confirm-answer': {
          const out = await stepConfirmAnswer(e, ctx);
          if (out === 'stop') return 'stop';
          again = true;
          break;
        }
        case 'answer-offer': {
          const out = await stepAnswerOffer(e, ctx);
          if (out === 'stop') return 'stop';
          again = true;
          break;
        }
        case 'finish-pairing': {
          const out = await stepFinish(e, ctx);
          if (out === 'stop') return 'stop';
          again = true;
          break;
        }
        case 'open-sas-ok': {
          const out = await stepOpenSasOk(e, cmd.slot, ctx);
          if (out === 'stop') return 'stop';
          again = true;
          break;
        }
        case 'seal-and-write': {
          const out = await stepSeal(e);
          if (out === 'stop') return 'stop';
          again = true;
          break;
        }
        case 'ask-replace':
          e.needsReplace = true;
          emit();
          break;
        case 'store-replace-agreed': {
          const out = await stepReplaceAgreed(e);
          if (out === 'stop') return 'stop';
          e.needsReplace = false;
          emit();
          again = true;
          break;
        }
        case 'activate': {
          const out = await stepActivate(e);
          if (out === 'stop') return 'stop';
          break;
        }
      }
    }
    return again ? 'again' : 'stop';
  }

  /** Stores `next` after the forward check; an unexpected refusal ends the pairing. */
  async function put(e: Entry, next: PairingRecord): Promise<boolean> {
    const r = await store.putPairing(next);
    if (r === 'stored') {
      fromRecord(next, e);
      emit();
      return true;
    }
    return false;
  }

  async function stepConfirmAnswer(e: Entry, ctx: Ctx): Promise<'ok' | 'stop'> {
    const answer = ctx.slots?.answer;
    if (!answer) return 'stop';
    let failed = false;
    let stored = true;
    await locked(e.id, async () => {
      const rec = await load(e);
      if (rec === 'gone' || rec === 'invalid') {
        stored = false;
        return;
      }
      if (rec.kind !== 'invite') return; // another tab has done step 3
      try {
        const { comparison } = await confirmAnswer(await store.identity(), rec.invite, answer, clock.now());
        stored = await put(e, { id: rec.id, kind: 'comparing', comparison, replaceAgreed: false });
      } catch (err) {
        if (err instanceof ConsentRequiredError) throw err;
        failed = true;
      }
    });
    if (failed || !stored) {
      await abort(e, 'C11'); // row "A, InviteOpen: confirmAnswer throws"
      return 'stop';
    }
    return 'ok';
  }

  async function stepAnswerOffer(e: Entry, ctx: Ctx): Promise<'ok' | 'stop'> {
    const offer = ctx.slots?.offer;
    const invite = e.invite;
    if (!offer || !invite) return 'stop';
    let result: Awaited<ReturnType<typeof answerOffer>>;
    try {
      result = await answerOffer(await store.identity(), invite, offer, clock.now(), e.name);
    } catch (err) {
      if (err instanceof ConsentRequiredError) throw err;
      await abort(e, 'invalid-invite');
      return 'stop';
    }
    const rec: PairingRecord = { id: e.id, kind: 'answered', pending: result.pending };
    // PF2: an abort that ended the entry while the answer was computed has found no record to delete; storing one now would bring the cancelled pairing back after a reload
    const outcome = await locked(e.id, async () => (e.ended ? ('ended' as const) : store.putPairing(rec)));
    if (outcome === 'ended') return 'stop';
    if (outcome === 'limit') {
      await abort(e, 'C11');
      return 'stop';
    }
    if (outcome === 'stored') fromRecord(rec, e);
    else {
      // 'exists': another tab stored an answer first. Discard ours and show the stored pairing (ADR 0006, step 2).
      const stored = await locked(e.id, () => load(e));
      if (stored === 'gone' || stored === 'invalid') {
        await abort(e, 'C11');
        return 'stop';
      }
      fromRecord(stored, e);
    }
    e.invite = undefined; // forget the invite
    emit();
    return 'ok';
  }

  async function stepFinish(e: Entry, ctx: Ctx): Promise<'ok' | 'stop'> {
    const confirm = ctx.slots?.confirm;
    if (!confirm) return 'stop';
    let failed = false;
    await locked(e.id, async () => {
      const rec = await load(e);
      if (rec === 'gone' || rec === 'invalid') {
        failed = true;
        return;
      }
      if (rec.kind !== 'answered') return;
      try {
        const { comparison } = await finishPairing(rec.pending, confirm, clock.now());
        if (!(await put(e, { id: rec.id, kind: 'comparing', comparison, replaceAgreed: false }))) failed = true;
      } catch (err) {
        if (err instanceof ConsentRequiredError) throw err;
        failed = true;
      }
    });
    if (failed) {
      await abort(e, 'C11');
      return 'stop';
    }
    return 'ok';
  }

  async function stepOpenSasOk(e: Entry, slot: 'sasOkA' | 'sasOkB', ctx: Ctx): Promise<'ok' | 'stop'> {
    const blob = ctx.slots?.[slot];
    if (!blob) return 'stop';
    let failed = false;
    let followUp: Command[] = [];
    await locked(e.id, async () => {
      const rec = await load(e);
      if (rec === 'gone' || rec === 'invalid' || rec.kind !== 'comparing') {
        failed = rec === 'gone' || rec === 'invalid';
        return;
      }
      if (rec.comparison.peerOkVerified) return;
      try {
        const comparison = await openSasOk(rec.comparison, blob, clock.now());
        if (!(await put(e, { ...rec, comparison }))) {
          failed = true;
          return;
        }
        followUp = decide(await machineState(e, { ...rec, comparison }), { t: 'peer-ok-verified' });
      } catch (err) {
        if (err instanceof ConsentRequiredError) throw err;
        failed = true;
      }
    });
    if (failed) {
      await abort(e, 'C11');
      return 'stop';
    }
    return (await execute(e, followUp, ctx)) === 'stop' && e.ended ? 'stop' : 'ok';
  }

  async function stepSeal(e: Entry): Promise<'ok' | 'stop'> {
    let failed = false;
    await locked(e.id, async () => {
      const rec = await load(e);
      if (rec === 'gone' || rec === 'invalid' || rec.kind !== 'comparing') {
        failed = rec === 'gone' || rec === 'invalid';
        return;
      }
      try {
        const { comparison } = await sealSasOk(rec.comparison, clock.now());
        if (!(await put(e, { ...rec, comparison }))) failed = true;
      } catch (err) {
        if (err instanceof ConsentRequiredError) throw err;
        failed = true;
      }
    });
    if (failed) {
      await abort(e, 'C11');
      return 'stop';
    }
    return 'ok';
  }

  async function stepReplaceAgreed(e: Entry): Promise<'ok' | 'stop'> {
    let failed = false;
    await locked(e.id, async () => {
      const rec = await load(e);
      if (rec === 'gone' || rec === 'invalid' || rec.kind !== 'comparing') {
        failed = true;
        return;
      }
      if (!(await put(e, { ...rec, replaceAgreed: true }))) failed = true;
    });
    if (failed) {
      await abort(e, 'C11');
      return 'stop';
    }
    return 'ok';
  }

  async function stepActivate(e: Entry): Promise<'ok' | 'stop'> {
    const res: { outcome: 'added' | 'replaced' | 'needs-replace' | 'gone' | 'failed' } = { outcome: 'failed' };
    await locked(e.id, async () => {
      const rec = await load(e);
      if (rec === 'gone') {
        res.outcome = 'gone';
        return;
      }
      if (rec === 'invalid' || rec.kind !== 'comparing') return;
      try {
        const now = clock.now();
        const contact = activateContact(rec.comparison, now);
        res.outcome = await store.activate(rec.id, contact, now, rec.replaceAgreed);
      } catch (err) {
        if (err instanceof ConsentRequiredError) throw err;
        res.outcome = 'failed';
      }
    });
    const outcome = res.outcome;
    if (outcome === 'added' || outcome === 'replaced') {
      e.added = true;
      e.ended = true;
      e.text = 'C10';
      stopEntry(e);
      emit();
      armDeadline();
      return 'stop';
    }
    if (outcome === 'needs-replace') {
      e.needsReplace = true; // a contact of this person appeared after the code check: ask again (spec, "Activation and replacement")
      emit();
      return 'stop';
    }
    if (outcome === 'gone') {
      e.ended = true;
      stopEntry(e);
      emit();
      return 'stop';
    }
    await abort(e, 'C11');
    return 'stop';
  }

  // ------------------------------------------------------------------------------------------ one pass
  function writeFor(rec: PairingRecord, e: Entry): { slot: Slot; blob: Bytes; auth: () => Promise<WriteAuth> } | null {
    if (rec.kind === 'invite') return e.offer ? null : { slot: 'offer', blob: rec.invite.offer, auth: async () => ({ verifier: await capVerifier(rec.invite.capA) }) };
    if (rec.kind === 'answered') return e.answer ? null : { slot: 'answer', blob: rec.pending.answer, auth: async () => ({ verifier: await capVerifier(rec.pending.capB) }) };
    const c = rec.comparison;
    if (c.role === 'inviter' && !e.confirm && c.confirmBlob) return { slot: 'confirm', blob: c.confirmBlob, auth: async () => ({ cap: c.cap }) };
    if (c.ownOkBlob && !e.ownOk) return { slot: c.role === 'inviter' ? 'sasOkA' : 'sasOkB', blob: c.ownOkBlob, auth: async () => ({ cap: c.cap }) };
    return null;
  }

  const eq = (a: Bytes | null, b: Bytes): boolean => a !== null && a.length === b.length && a.every((x, i) => x === b[i]);

  async function pass(e: Entry, wantRead: boolean): Promise<void> {
    for (let step = 0; step < MAX_STEPS && !e.ended && !closed; step++) {
      let rec: PairingRecord | null = null;
      if (e.stage !== 'reading-offer') {
        const loaded = await load(e);
        if (loaded === 'gone') {
          // another tab ended or finished this pairing
          e.ended = true;
          stopEntry(e);
          emit();
          armDeadline();
          return;
        }
        if (loaded === 'invalid') {
          await abort(e, 'C11'); // "pairing failed"
          return;
        }
        rec = loaded;
        fromRecord(rec, e);
      }
      const state = await machineState(e, rec);
      // deadline, and the activation that waited for a decision
      if ((await execute(e, decide(state, { t: 'tick' }), {})) === 'stop' && e.ended) return;
      if (e.ended) return;
      if (e.needsReplace) return; // waits for decideReplace
      // a stored blob that was not accepted in this run is written again
      if (rec !== null && clock.now() >= e.retryAt) {
        const w = writeFor(rec, e);
        if (w) {
          const auth = await w.auth();
          if (e.ended) return; // PF3: an abort that ended the entry while the verifier was computed has sent its delete; ADR 0006, "Abort", effect 3: send nothing else
          const out = await mailbox.write(e.mailboxId, w.slot, w.blob, auth);
          const kind = out.kind === 'accepted' ? 'accepted' : out.kind === 'final' ? out.reason : 'retry';
          if (out.kind === 'retry') scheduleRetry(e, out.notBefore);
          if (w.slot === 'offer') {
            const full = out.kind === 'retry' && out.full === true;
            if (e.serverFull !== full) {
              e.serverFull = full;
              emit(); // the screen of state 10.3 follows the flag
            }
          }
          const r = await execute(e, decide(await machineState(e, rec), { t: 'write', slot: w.slot, outcome: kind }), {});
          if (e.ended) return;
          if (kind === 'retry') return;
          if (r === 'again') continue;
        }
      }
      if (!wantRead && !(e.stage === 'reading-offer')) return;
      if (clock.now() < e.retryAt) return;
      // read the mailbox once
      const out = await mailbox.read(e.mailboxId);
      let view: ReadView;
      let slots: Record<Slot, Bytes | null> | undefined;
      if (out.kind === 'gone') view = 'gone';
      else if (out.kind === 'retry') {
        view = 'retry';
        scheduleRetry(e, out.notBefore);
      } else {
        slots = out.slots;
        const answer = slots.answer === null ? 'none' : rec?.kind === 'answered' && eq(slots.answer, rec.pending.answer) ? 'own' : 'other';
        view = { hasOffer: slots.offer !== null, answer, confirm: slots.confirm !== null, sasOkA: slots.sasOkA !== null, sasOkB: slots.sasOkB !== null };
      }
      const cmds = decide(await machineState(e, rec), { t: 'read', view });
      const r = await execute(e, cmds, { slots });
      if (e.ended) return;
      if (r !== 'again') return;
      wantRead = false; // the next round writes what the step stored; the poll reads again
    }
  }

  /** Runs a pass after the previous pass of this entry; errors of a step show as C11 on the view and never escape. */
  function drive(e: Entry, wantRead: boolean): Promise<void> {
    // At an activation the start and the first `onAvailable` both ask for a pass: one queued pass serves both (spec 45: one read per open invite)
    if (e.queued) {
      e.queued.wantRead ||= wantRead;
      return e.chain;
    }
    const job = { wantRead };
    e.queued = job;
    e.chain = e.chain.then(async () => {
      e.queued = undefined;
      e.running = true;
      try {
        await pass(e, job.wantRead);
      } catch (err) {
        if (err instanceof ConsentRequiredError) {
          // B11: after a withdrawal nothing ends (ADR 0007, "What the app never does", item 1) and the record stays, so the view must not say "ended":
          // it stays frozen without entries, as after a failed delete (PF1). `e.ended` stops the entry; an abort that threw has frozen the view already.
          e.closingView ??= { ...viewOf(e), acceptsEntries: false };
          e.ended = true;
          stopEntry(e);
        } else if (!e.ended) e.text = 'C11'; // for example QuotaExceededError: the step failed before any blob was sent
        emit();
      } finally {
        e.running = false;
      }
    });
    return e.chain;
  }

  function startPoll(e: Entry): void {
    e.cancelPoll = clock.setTimer(POLL_MS, () => {
      e.cancelPoll = undefined;
      if (e.watchers === 0 || e.ended) return;
      void drive(e, true).then(() => {
        if (e.watchers > 0 && !e.ended && e.cancelPoll === undefined) startPoll(e);
      });
    });
  }

  async function flushDeletes(): Promise<void> {
    const todo = deferredDeletes.splice(0);
    await Promise.all(todo.map((d) => mailbox.deleteOnce(d.mailboxId, d.cap).catch(() => undefined))); // once: a result of any kind drops it
  }

  async function checkSlots(): Promise<boolean> {
    const used = await store.usedSlots();
    return used < MAX_ACTIVE_PAIRINGS_AND_CONTACTS;
  }
  async function requireConsent(): Promise<void> {
    const { record, settings } = await store.consent();
    if (!isCurrentConsent(record, settings)) throw new ConsentRequiredError();
  }
  function adopt(e: Entry): void {
    entries.set(e.id, e);
    armDeadline();
    emit();
  }

  // ------------------------------------------------------------------------------------------ the API
  return {
    async start() {
      await requireConsent();
      offs.push(
        mailbox.onAvailable(() => {
          void flushDeletes();
          for (const e of entries.values()) {
            if (e.ended) continue;
            e.cancelRetry?.();
            e.cancelRetry = undefined;
            e.retryAt = 0; // a connection is there: no reason to wait for the backoff
            e.attempt = 0;
            if (!e.running) void drive(e, true); // a running pass has its requests queued for this connection
          }
        }),
        store.onChange((what) => {
          if (what === 'pairings') void reconcile();
        }),
      );
      await reconcile();
      for (const e of entries.values()) if (!e.ended && !e.running && !e.queued) void drive(e, true); // `reconcile` already drove the entries it found
    },
    close() {
      closed = true;
      cancelDeadline?.();
      for (const e of entries.values()) stopEntry(e);
      for (const o of offs.splice(0)) o();
      listeners.clear();
    },
    async createInvite(name) {
      if (typeof name !== 'string' || name.length === 0) throw new RangeError('name must be a non-empty string');
      await requireConsent();
      if (!(await checkSlots())) return 'contact-limit';
      const { createInvite } = await import('../crypto/index.ts');
      const { state } = await createInvite(await store.identity(), clock.now(), name);
      const rec: PairingRecord = { id: b64url(state.mailboxId), kind: 'invite', invite: state };
      const outcome = await locked(rec.id, () => store.putPairing(rec));
      if (outcome === 'limit') return 'contact-limit';
      if (outcome !== 'stored') throw new RangeError('an invite with this mailbox ID exists');
      const e = fromRecord(rec);
      adopt(e);
      const release = mailbox.needPairing();
      try {
        await drive(e, false);
      } finally {
        release();
      }
      return viewOf(e);
    },
    async answerInvite(invite, name) {
      if (typeof name !== 'string' || name.length === 0) throw new RangeError('name must be a non-empty string');
      await requireConsent();
      const mbx = await deriveMailboxId(invite.inviteSecret);
      const id = b64url(mbx);
      // a pairing of this invite that already runs counts in the used slots itself: it is no new slot, so it comes before the limit
      const known = entries.get(id);
      if (known && !known.ended) return viewOf(known);
      if (!(await checkSlots())) return 'contact-limit';
      const e: Entry = {
        id, side: 'invitee', name, mailboxId: mbx, stage: 'reading-offer', invite, offer: false, answer: false, confirm: false, ownOk: false, ended: false, added: false, needsReplace: false, serverFull: false,
        deadline: 0, wrongEntries: 0, sasMatched: false, watchers: 0, retryAt: 0, attempt: 0, chain: Promise.resolve(),
      };
      adopt(e);
      const release = mailbox.needPairing();
      try {
        await drive(e, true);
      } finally {
        release();
      }
      return viewOf(e);
    },
    list: () => [...entries.values()].map(viewOf),
    watch(id) {
      const e = entries.get(id);
      if (!e) return () => undefined;
      e.watchers++;
      if (e.watchers === 1) {
        e.releaseNeed = mailbox.needPairing();
        startPoll(e);
        void drive(e, true);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        e.watchers--;
        if (e.watchers === 0) {
          e.cancelPoll?.();
          e.cancelPoll = undefined;
          e.releaseNeed?.();
          e.releaseNeed = undefined;
        }
      };
    },
    async enterCode(id, typed) {
      await requireConsent(); // after withdrawal no entry is counted
      const e = entries.get(id);
      if (!e || e.ended) return 'ended';
      if (e.side === 'inviter' && !e.confirm) return 'not-yet'; // criterion 32: not before the confirmation was accepted in this run
      let result: ReturnType<typeof confirmSas>['result'] | 'bad-record' = 'bad-record';
      let endedCap: Bytes | null = null;
      await locked(id, async () => {
        if (e.ended) return; // another entry ended the comparison while this call waited for the lock
        const rec = await load(e);
        if (rec === 'gone' || rec === 'invalid' || rec.kind !== 'comparing') return;
        if (rec.comparison.sasMatched) {
          result = 'match';
          return;
        }
        const c = rec.comparison;
        const out = confirmSas(c, typed, clock.now());
        result = out.result;
        if (e.ended) {
          // PF4: an abort ended the entry while the record was loaded; it sent the one delete and deletes the record itself (ADR 0006, "Abort", effect 1)
          result = 'bad-record';
          return;
        }
        if (out.result === 'match' || out.result === 'wrong') {
          if (!(await put(e, { ...rec, comparison: c }))) result = 'bad-record';
        } else if (out.result === 'mismatch' || out.result === 'collision' || out.result === 'expired') {
          // An ended comparison is never stored: the record goes in this lock section, so no later entry can count against it (ADR 0006, step 5).
          const cap = capOfRecord({ record: rec, raw: null });
          await store.deletePairing(id);
          endedCap = cap;
          // An abort that decided during the delete keeps its text (the comment of `abort`); its read found no record, so the delete below stays the only one.
          if (!e.ended) e.text = out.result === 'mismatch' ? 'C8' : 'C11';
          e.ended = true;
          stopEntry(e);
        }
      });
      if (result === 'bad-record') {
        await abort(e, 'C11');
        return 'ended';
      }
      if (e.ended && (result === 'mismatch' || result === 'collision' || result === 'expired')) {
        sendDelete(e, endedCap);
        emit();
        armDeadline();
        return result === 'mismatch' ? 'mismatch' : 'ended';
      }
      if (!e.ended) e.text = result === 'own' ? 'C6' : result === 'wrong' ? 'C7' : undefined; // an abort that decided during the put keeps its text C11
      emit();
      if (result === 'match' && e.sasMatched === false) {
        const rec = await load(e);
        if (rec !== 'gone' && rec !== 'invalid') fromRecord(rec, e);
      }
      const cmds = decide(await machineState(e, await (async () => { const r = await load(e); return r === 'gone' || r === 'invalid' ? null : r; })()), { t: 'entry', result });
      const state = await execute(e, cmds, {});
      if (state === 'again' && !e.ended) void drive(e, true);
      switch (result) {
        case 'match':
          return 'match';
        case 'own':
          return 'own';
        case 'wrong':
          return 'wrong';
        case 'format':
          return 'format';
        default:
          return 'ended';
      }
    },
    async decideReplace(id, replace) {
      await requireConsent();
      const e = entries.get(id);
      if (!e || e.ended) return;
      const rec = await load(e);
      const state = await machineState(e, rec === 'gone' || rec === 'invalid' ? null : rec);
      await execute(e, decide(state, { t: 'replace', yes: replace }), {});
      if (replace && !e.ended) {
        e.needsReplace = false;
        emit();
        void drive(e, true);
      }
    },
    async cancel(id) {
      await requireConsent();
      const e = entries.get(id);
      if (!e || e.ended) return;
      await abort(e, 'C11');
    },
    async resetIdentity() {
      await requireConsent();
      const all = await store.pairings();
      const deletes: Promise<unknown>[] = [];
      for (const p of all) {
        const cap = capOfRecord(p);
        const mbx = p.record ? (p.record.kind === 'invite' ? p.record.invite.mailboxId : p.record.kind === 'answered' ? p.record.pending.mailboxId : p.record.comparison.mailboxId) : null;
        if (cap && mbx) deletes.push(mailbox.deleteOnce(mbx, cap).catch(() => undefined));
      }
      await new Promise<void>((resolve) => {
        const cancel = clock.setTimer(RESET_WAIT_MS, resolve);
        void Promise.allSettled(deletes).then(() => {
          cancel();
          resolve();
        });
      });
      await store.resetIdentity(await generateIdentity());
      for (const e of entries.values()) {
        e.ended = true;
        e.text = undefined;
        stopEntry(e);
      }
      emit();
      armDeadline();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  /** Loads the records of the store that this runner does not know yet (written by another tab) and starts them. */
  async function reconcile(): Promise<void> {
    const all = await store.pairings();
    for (const p of all) {
      const known = entries.get(p.id);
      if (known) continue;
      if (!p.record) {
        // a damaged record: end it as "pairing failed"; A deletes only if a 32-byte capA can be read
        const e: Entry = { id: p.id, side: 'inviter', name: '', mailboxId: new Uint8Array(0), stage: 'invite', offer: false, answer: false, confirm: false, ownOk: false, ended: false, added: false, needsReplace: false, serverFull: false, deadline: 0, wrongEntries: 0, sasMatched: false, watchers: 0, retryAt: 0, attempt: 0, chain: Promise.resolve() };
        const raw = p.raw as { invite?: { mailboxId?: unknown }; comparison?: { mailboxId?: unknown; role?: unknown } };
        const mbx = raw.invite?.mailboxId ?? raw.comparison?.mailboxId;
        if (mbx instanceof Uint8Array && mbx.length === 32) e.mailboxId = mbx;
        e.side = readableCapA(p.raw) !== null && e.mailboxId.length === 32 ? 'inviter' : 'invitee';
        entries.set(e.id, e);
        await abort(e, 'C11');
        continue;
      }
      entries.set(p.id, fromRecord(p.record));
      if (started()) void drive(entries.get(p.id)!, true);
    }
    armDeadline();
    emit();
  }
  function started(): boolean {
    return offs.length > 0;
  }
}
