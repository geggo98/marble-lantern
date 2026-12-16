/**
 * Types and constants that P2 (contacts) and P4 (transport) share. Nothing here runs: no I/O, no import except types.
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "Interface contract between P2 and P4", "Types".
 * Rationale: one type file gives both phases the same names before either is built.
 * Limits: TypeScript checks the shapes, not the rules K1 to K8; the criteria of both specs check them.
 */
import type { Identity } from './crypto/index.ts';
export type Bytes = Uint8Array;
export type Slot = 'offer' | 'answer' | 'confirm' | 'sasOkB' | 'sasOkA'; // equals SLOTS of signal/src/protocol.ts

export interface ConsentRecord {
  consentVersion: number; // whole number >= 1
  textRevision: number; // whole number >= 0
  language: 'en' | 'de';
  acceptedAt: number; // Unix ms (UTC)
  withdrawnAt: number | null; // Unix ms when the user turned the online mode off
}
export interface OnlineSettings {
  onlineMode: boolean; // ADR 0007, control "Online mode"
  hideIp: boolean; // "Hide my IP address from other players (all games)"
  lobbyOnly: boolean; // "Show me online only in the lobby"
  relayNoticeShown: boolean; // ADR 0007, row S9
}
export interface ContactRecord {
  id: string; // base64url(fp), 43 characters
  fp: Bytes; // 32
  bundle: Bytes; // 2,651
  pairSecret: Bytes; // 32
  name: string; // typed by the user, not empty
  createdAt: number; // Unix ms of the activation
  hidePresence: boolean; // "Hide my presence from this contact"
  ipChoice: 'direct' | 'hidden' | null; // ADR 0007, row S7; null: no choice stored
}
export type StoreChange = 'consent' | 'settings' | 'identity' | 'contacts' | 'pairings' | 'deleted';
export type OfferDecision = 'accepted' | 'replay' | 'limit';

/** P2 provides it (P2 spec, "Store API"); P4 uses it. */
export interface StorePort {
  consent(): Promise<{ record: ConsentRecord | null; settings: OnlineSettings | null }>;
  identity(): Promise<Identity>; // loadIdentity of the stored bytes
  contacts(): Promise<ContactRecord[]>;
  settings(): Promise<OnlineSettings>;
  /** One transaction: drops seen entries older than 15 min, then accepts the offer only if
   *  the session ID is not seen and fewer than 50 offers of this contact count for `day`. */
  acceptOffer(sessionId: Bytes, contactId: string, day: number, now: number): Promise<OfferDecision>;
  setRelayNoticeShown(): Promise<void>;
  /** Fires for changes in this tab and, through P2's store channel, in other tabs. */
  onChange(listener: (what: StoreChange) => void): () => void;
}

export type WriteAuth = { verifier: Bytes } | { cap: Bytes };
export type WriteOutcome =
  | { kind: 'accepted' } // ok, or the slot holds these bytes
  | { kind: 'final'; reason: 'taken' | 'gone' | 'bad-capability' }
  | { kind: 'retry'; notBefore: number; full?: true }; // every other refusal or no reply; `full`: the refusal was mailbox_full, the server's storage for invites is full (UI spec, gap G8)
export type ReadOutcome = { kind: 'slots'; slots: Record<Slot, Bytes | null> } | { kind: 'gone' } | { kind: 'retry'; notBefore: number };
export type DeleteOutcome = { kind: 'deleted' } | { kind: 'gone' } | { kind: 'refused' } | { kind: 'unknown' };

/** P4 provides it; P2's pairing runner uses it (P2 spec, "Pairing runner"). */
export interface MailboxPort {
  write(mailboxId: Bytes, slot: Slot, blob: Bytes, auth: WriteAuth): Promise<WriteOutcome>;
  read(mailboxId: Bytes): Promise<ReadOutcome>;
  /** Sends at most one mailbox.delete and never retries it (ADR 0006, "Abort", item 1). */
  deleteOnce(mailboxId: Bytes, capA: Bytes): Promise<DeleteOutcome>;
  /** Holds a connection while a pairing screen is visible; returns the release function. */
  needPairing(): () => void;
  /** Fires when a signalling connection has been claimed and can carry mailbox requests. */
  onAvailable(listener: () => void): () => void;
}

export interface Clock {
  now(): number; // Unix ms
  setTimer(ms: number, run: () => void): () => void; // returns the cancel function
}

export const CONNECTION_LOCK = 'marble-lantern-online'; // ADR 0006, "Presence confirmation"
export const PAIRING_LOCK_PREFIX = 'marble-lantern-pairing-'; // + base64url(mailboxId); ADR 0006, "Stored state across tabs"
export const TRANSPORT_CHANNEL = 'marble-lantern-online'; // BroadcastChannel of P4
export const STORE_CHANNEL = 'marble-lantern-online-store'; // BroadcastChannel of P2
export const MAX_ACTIVE_PAIRINGS_AND_CONTACTS = 96; // ADR 0006, "Contact limit"
