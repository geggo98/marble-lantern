/**
 * The rules of signalling blobs that need state (spec "Signalling acceptance").
 *
 * Origin: ADR 0006, "Signalling blobs" (type table, seen-set), "Roles and glare", "Session handshake" (the 2 s spacing); the
 * 15 minutes of the `seq` table, the order of the checks and the glare exceptions are the transport spec's.
 * Rationale: every check that costs no storage comes first; `acceptOffer` stores the session ID only for an offer that it
 * accepts (contract rule K5), so a dropped `0x01` changes no stored state.
 * Limits: the `seq` table lives in memory; after a reload a replayed app message with a fresh `sentAt` passes again, and a
 * replayed `0x01` stays dropped, because the seen-set is stored. The stateless checks run in the crypto module (`openSignal`).
 */
import type { Bytes, OfferDecision, StorePort } from '../contract.ts';
import { utcDay, type SignalMessage } from '../crypto/index.ts';

export const SEQ_MEMORY_MS = 15 * 60_000;
const SEQ_SWEEP_MS = 60_000;
export const CHALLENGE_WINDOW_MS = 60_000;
export const OFFER_SPACING_MS = 2_000;
export const MAX_SESSIONS = 3;

export interface SessionView {
  role: 'initiator' | 'responder';
  /** I sent its `0x01` and has no `0x02` yet. */
  awaitingAnswer: boolean;
  /** I: an own `0x06` without an answer. R: a restart is being handled. */
  restartPending: boolean;
}
export interface AcceptanceQueries {
  now(): number;
  /** A live session by contact and session ID. */
  session(contactId: string, sessionId: Bytes): SessionView | undefined;
  liveWithContact(contactId: string): boolean;
  /** This side's own `0x01` to the contact that has no `0x02` yet. */
  ownPendingOffer(contactId: string): { sessionId: Bytes } | undefined;
  /** True when this side's fingerprint is the smaller one. */
  ownFpSmaller(contactId: string): boolean;
  hidePresence(contactId: string): boolean;
  /** Every live or open session, the own pending offer included. */
  sessionCount(): number;
}
export type Decision = { kind: 'drop' } | { kind: 'ok' } | { kind: 'offer'; yieldGlare: boolean };

const DROP: Decision = { kind: 'drop' };
const hexOf = (b: Bytes): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const same = (a: Bytes, b: Bytes): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export class Acceptance {
  readonly #q: AcceptanceQueries;
  readonly #store: Pick<StorePort, 'acceptOffer'>;
  readonly #seq = new Map<string, { seq: number; at: number }>();
  readonly #expect = new Map<string, { sessionId: Bytes; acceptedAt: number }>();
  readonly #reconnect = new Set<string>();
  readonly #lastOffer = new Map<string, number>();
  #seqSweptAt = 0;
  #pendingAccepts = 0;
  /** Contacts whose `acceptOffer` has not returned yet (spec "Sessions at a time": at most one session per contact, pending offers included). */
  readonly #pendingContacts = new Set<string>();

  /** Accepts that wait for the store (spec "Sessions at a time": they count toward the 3 sessions, so `connect()` counts them too). */
  get pendingAccepts(): number {
    return this.#pendingAccepts;
  }

  /** True while an offer of this contact waits for the store. */
  acceptingFor(contactId: string): boolean {
    return this.#pendingContacts.has(contactId);
  }

  constructor(q: AcceptanceQueries, store: Pick<StorePort, 'acceptOffer'>) {
    this.#q = q;
    this.#store = store;
  }

  /** P5: the local player accepted a challenge of this contact. */
  expectOffer(contactId: string, sessionId: Bytes, acceptedAt: number): void {
    this.#expect.set(contactId, { sessionId: Uint8Array.from(sessionId), acceptedAt });
  }
  /** P5: a game with this contact runs, so a new session of it is accepted without a new challenge. */
  allowReconnect(contactId: string, allowed: boolean): void {
    if (allowed) this.#reconnect.add(contactId);
    else this.#reconnect.delete(contactId);
  }

  async check(contactId: string, m: SignalMessage): Promise<Decision> {
    const now = this.#q.now();
    this.#sweepSeq(now);
    const key = `${contactId}:${hexOf(m.sessionId)}`;
    const isPresence = m.type === 0x09 || m.type === 0x0a;
    if (!isPresence) {
      const last = this.#seq.get(key);
      if (last !== undefined && now - last.at <= SEQ_MEMORY_MS && m.seq <= last.seq) return DROP;
    }
    const view = this.#q.session(contactId, m.sessionId);
    let result: Decision = { kind: 'ok' };
    switch (m.type) {
      case 0x01: {
        const r = await this.#offer(contactId, m, now, view);
        if (r.kind === 'drop') return r;
        result = r;
        break;
      }
      case 0x02:
        if (!view || view.role !== 'initiator' || !view.awaitingAnswer) return DROP;
        break;
      case 0x03:
      case 0x04:
      case 0x05:
        if (!view) return DROP;
        break;
      case 0x06:
        if (!view || view.role !== 'responder' || view.restartPending) return DROP;
        break;
      case 0x07:
        if (!view || view.role !== 'initiator' || !view.restartPending) return DROP;
        break;
      case 0x08:
        if (!view || view.role !== 'initiator') return DROP;
        break;
      default:
        break; // 0x09, 0x0A: the rules of presence; 0x10 to 0x1F: the general rules only
    }
    if (!isPresence) this.#seq.set(key, { seq: m.seq, at: now });
    return result;
  }

  /** Drops the seq entries older than SEQ_MEMORY_MS; at most once a minute, so the cost stays small. */
  #sweepSeq(now: number): void {
    if (now - this.#seqSweptAt < SEQ_SWEEP_MS) return;
    this.#seqSweptAt = now;
    for (const [k, v] of this.#seq) if (now - v.at > SEQ_MEMORY_MS) this.#seq.delete(k);
  }

  async #offer(contactId: string, m: SignalMessage, now: number, view: SessionView | undefined): Promise<Decision> {
    if (view) return DROP; // the session ID belongs to a live session
    if (this.#q.hidePresence(contactId)) return DROP;
    const own = this.#q.ownPendingOffer(contactId);
    const glare = own !== undefined;
    if (glare) {
      if (this.#q.ownFpSmaller(contactId)) return DROP; // this side stays initiator
    } else {
      const e = this.#expect.get(contactId);
      const challenged = e !== undefined && same(e.sessionId, m.sessionId) && now - e.acceptedAt <= CHALLENGE_WINDOW_MS;
      const reconnect = this.#reconnect.has(contactId) && !this.#q.liveWithContact(contactId);
      if (!challenged && !reconnect) return DROP;
      if (this.#q.liveWithContact(contactId)) return DROP;
    }
    if (this.#q.sessionCount() + this.#pendingAccepts - (glare ? 1 : 0) >= MAX_SESSIONS) return DROP; // before acceptOffer: a dropped offer stores nothing
    const prev = this.#lastOffer.get(contactId);
    if (prev !== undefined && now - prev < OFFER_SPACING_MS) return DROP;
    // An offer that waits for the store already holds a slot, so a second check of another contact cannot pass the same free one.
    if (this.#pendingContacts.has(contactId)) return DROP; // a second offer of the same contact while the first waits
    this.#pendingAccepts++;
    this.#pendingContacts.add(contactId);
    let decision: OfferDecision;
    try {
      decision = await this.#store.acceptOffer(m.sessionId, contactId, utcDay(now), now);
    } finally {
      this.#pendingAccepts--;
      this.#pendingContacts.delete(contactId);
    }
    if (decision !== 'accepted') return DROP;
    // The store took time: a session of this side may have started meanwhile. Check again, as the checks above did.
    let yieldGlare = glare;
    if (!glare) {
      if (this.#q.ownPendingOffer(contactId) !== undefined) {
        if (this.#q.ownFpSmaller(contactId)) return DROP; // this side stays initiator
        yieldGlare = true;
      } else if (this.#q.liveWithContact(contactId)) return DROP;
    }
    this.#lastOffer.set(contactId, now);
    this.#expect.delete(contactId);
    return { kind: 'offer', yieldGlare };
  }
}
