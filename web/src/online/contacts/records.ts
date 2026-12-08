/**
 * Record types of the contacts database and their validation on load (P2 spec, "Records", "Validation on load").
 *
 * Origin: the P2 spec, sections "Database and object stores", "Records" and "Validation on load"; ADR 0006, "Identity bundle and
 * fingerprint" (a contact is valid only if its bundle matches its fingerprint) and "Contact limit".
 * Rationale: a damaged or foreign record turns into a clean skip or abort instead of a comparison that never ends.
 * Limits: validation catches damage, not a forgery by a script of the origin, which ADR 0006 trusts.
 */
import {
  pinBundle, restoreComparison, restoreInviterState, restorePendingPairing,
  type InviterState, type PendingPairing, type SasComparison,
} from '../crypto/index.ts';
import type { ContactRecord } from '../contract.ts';

export type PairingRecord =
  | { id: string; kind: 'invite'; invite: InviterState } // A, from step 1 until step 3
  | { id: string; kind: 'answered'; pending: PendingPairing } // B, from step 2 until step 4
  | { id: string; kind: 'comparing'; comparison: SasComparison; replaceAgreed: boolean }; // A from step 3, B from step 4

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

const isBytes = (v: unknown, n: number): v is Uint8Array => v instanceof Uint8Array && v.length === n;

/** Returns the record as a clean `ContactRecord`, or null when it is not valid. Never throws. */
export function validContact(value: unknown): ContactRecord | null {
  try {
    if (typeof value !== 'object' || value === null) return null;
    const v = value as Record<string, unknown>;
    if (!isBytes(v.fp, 32) || !isBytes(v.pairSecret, 32) || !(v.bundle instanceof Uint8Array)) return null;
    if (v.id !== b64url(v.fp)) return null;
    pinBundle(v.bundle, v.fp); // throws when the bundle does not match the fingerprint
    if (typeof v.name !== 'string' || v.name.length === 0) return null;
    if (typeof v.createdAt !== 'number' || !Number.isSafeInteger(v.createdAt) || v.createdAt < 0) return null;
    if (typeof v.hidePresence !== 'boolean') return null;
    if (v.ipChoice !== 'direct' && v.ipChoice !== 'hidden' && v.ipChoice !== null) return null;
    return { id: v.id, fp: v.fp.slice(), bundle: v.bundle.slice(), pairSecret: v.pairSecret.slice(), name: v.name, createdAt: v.createdAt, hidePresence: v.hidePresence, ipChoice: v.ipChoice };
  } catch {
    return null;
  }
}

/** The pairing record when its state passes the restore function of its kind and its `id` equals base64url of the state's mailbox ID; else null. */
export function validPairing(value: unknown): PairingRecord | null {
  try {
    if (typeof value !== 'object' || value === null) return null;
    const v = value as Record<string, unknown>;
    if (typeof v.id !== 'string') return null;
    if (v.kind === 'invite') {
      const invite = restoreInviterState(v.invite);
      return v.id === b64url(invite.mailboxId) ? { id: v.id, kind: 'invite', invite } : null;
    }
    if (v.kind === 'answered') {
      const pending = restorePendingPairing(v.pending);
      return v.id === b64url(pending.mailboxId) ? { id: v.id, kind: 'answered', pending } : null;
    }
    if (v.kind === 'comparing') {
      const comparison = restoreComparison(v.comparison);
      if (typeof v.replaceAgreed !== 'boolean') return null;
      return v.id === b64url(comparison.mailboxId) ? { id: v.id, kind: 'comparing', comparison, replaceAgreed: v.replaceAgreed } : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** The capability of A's side of a record, if the raw value still holds a readable 32-byte `capA`; else null (P2 spec, "Validation on load"). */
export function readableCapA(value: unknown): Uint8Array | null {
  try {
    const v = value as { kind?: unknown; invite?: { capA?: unknown }; comparison?: { role?: unknown; cap?: unknown } };
    if (v.kind === 'invite' && isBytes(v.invite?.capA, 32)) return v.invite.capA.slice();
    if (v.kind === 'comparing' && v.comparison?.role === 'inviter' && isBytes(v.comparison.cap, 32)) return v.comparison.cap.slice();
    return null;
  } catch {
    return null;
  }
}
