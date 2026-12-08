/**
 * In-memory `StorePort` for the tests of P4. Written from the contract (`contract.ts`, rule K5) and ADR 0006, "Seen-set":
 * one transaction drops seen entries older than 15 min, then accepts an offer only if its session ID is not seen and fewer
 * than 50 offers of this contact count for the UTC day. A dropped offer changes nothing (K5).
 */
import type { Bytes, ConsentRecord, ContactRecord, OfferDecision, OnlineSettings, StoreChange, StorePort } from '../../contract.ts';
import { CONSENT_VERSION } from '../../consent.ts';
import type { Identity } from '../../crypto/index.ts';
import { toHex } from './helpers.ts';

export const DEFAULT_SETTINGS: OnlineSettings = { onlineMode: true, hideIp: false, lobbyOnly: false, relayNoticeShown: false };
export const GOOD_CONSENT: ConsentRecord = { consentVersion: CONSENT_VERSION, textRevision: 0, language: 'en', acceptedAt: 1, withdrawnAt: null };

export class FakeStore implements StorePort {
  consentRecord: ConsentRecord | null = GOOD_CONSENT;
  settingsValue: OnlineSettings | null = { ...DEFAULT_SETTINGS };
  contactList: ContactRecord[] = [];
  readonly seen = new Map<string, number>(); // session ID (hex) -> time
  readonly offers = new Map<string, number>(); // `${contactId}:${day}` -> count
  readonly #listeners = new Set<(w: StoreChange) => void>();
  calls = 0;
  constructor(readonly id: Identity) {}
  async consent() {
    return { record: this.consentRecord, settings: this.settingsValue };
  }
  async identity() {
    return this.id;
  }
  async contacts() {
    return this.contactList;
  }
  async settings() {
    return this.settingsValue ?? { ...DEFAULT_SETTINGS };
  }
  async acceptOffer(sessionId: Bytes, contactId: string, day: number, now: number): Promise<OfferDecision> {
    this.calls++;
    for (const [k, t] of this.seen) if (now - t > 15 * 60_000) this.seen.delete(k);
    const key = toHex(sessionId);
    if (this.seen.has(key)) return 'replay';
    const dk = `${contactId}:${day}`;
    const n = this.offers.get(dk) ?? 0;
    if (n >= 50) return 'limit';
    this.seen.set(key, now);
    this.offers.set(dk, n + 1);
    return 'accepted';
  }
  async setRelayNoticeShown() {
    if (this.settingsValue) this.settingsValue.relayNoticeShown = true;
  }
  onChange(l: (w: StoreChange) => void): () => void {
    this.#listeners.add(l);
    return () => void this.#listeners.delete(l);
  }
  emit(w: StoreChange): void {
    for (const l of [...this.#listeners]) l(w);
  }
  /** The state that a dropped blob must leave unchanged. */
  snapshot(): string {
    return JSON.stringify([[...this.seen], [...this.offers]]);
  }
}
