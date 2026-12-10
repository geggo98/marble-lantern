/**
 * Package API of the online crypto module (spec "Public API", "Package API").
 *
 * Origin: spec 2026-12-06-online-crypto, table "Package API". The module is pure TypeScript: no I/O, no DOM, no clock,
 * randomness only in the production wrappers of the files behind this barrel.
 * Rationale: P2, P4 and P5 import from here only. No `Derand` function, no `sealDerand`, no raw primitive and no
 * test factory leave the module (criterion 40 scans for them); the handshake classes are exported with a narrowed type.
 * Limits: TypeScript does not enforce the split between this file and the module API; the static check does.
 */
import { InitiatorHandshake as InitiatorImpl, ResponderHandshake as ResponderImpl, type SessionParams } from './handshake.ts';
import type { RecordChannel as RecordChannelImpl, CloseReason, OpenResult } from './record.ts';
import type { Bytes } from './bytes.ts';

export { OnlineCryptoError } from './errors.ts';
export { generateIdentity, serialiseIdentity, loadIdentity, encodeBundle, parseBundle, fingerprint, pinBundle, type Identity, type Bundle } from './identity.ts';
export { encodeInvite, inviteLink, parseInvite, mailboxId, capVerifier, type ParsedInvite } from './invite.ts';
export {
  createInvite, answerOffer, confirmAnswer, finishPairing, confirmSas, sealSasOk, openSasOk, activateContact,
  restoreInviterState, restorePendingPairing, restoreComparison,
  type NewContact, type InviterState, type PendingPairing, type SasComparison, type SasResult,
} from './pairing.ts';
export { newSessionId, newProbe, newGameId, newChannelId } from './session-values.ts';
export { utcDay, pairContext, presenceToken, connectionId, subscriptionSet } from './presence.ts';
export { sealSignal, openSignal, dtlsFingerprintSet, type PairKeys, type SignalMessage } from './signalling.ts';
export type { SessionParams } from './handshake.ts';
export type { CloseReason, OpenResult };

/** The record channel is created by the handshakes only. */
export type RecordChannel = Pick<RecordChannelImpl, 'role' | 'seal' | 'sealClose' | 'open' | 'dataRecordsLeft' | 'destroy'>;

export interface InitiatorHandshake {
  onHelloR(msg: Bytes, now: number): Promise<{ finishI: Bytes; sendNotBefore: number; channel: RecordChannel }>;
  expired(now: number): boolean;
  destroy(): void;
}
export const InitiatorHandshake: { start(p: SessionParams): Promise<{ hs: InitiatorHandshake; helloI: Bytes }> } = {
  start: (p) => InitiatorImpl.start(p),
};

export interface ResponderHandshake {
  onHelloI(msg: Bytes, now: number): Promise<{ helloR: Bytes; sendNotBefore: number }>;
  onFinishI(msg: Bytes, now: number): Promise<RecordChannel>;
  expired(now: number): boolean;
  destroy(): void;
}
export const ResponderHandshake: { create(p: SessionParams): ResponderHandshake } = {
  create: (p) => ResponderImpl.create(p),
};

export { REPLY_DELAY_MS, HANDSHAKE_TIMEOUT_MS } from './handshake.ts';
export { MAX_SKEW_MS } from './signalling.ts';
export { SESSION_LIFETIME_MS, MAX_RECORD as MAX_MESSAGE_BYTES } from './record.ts';
