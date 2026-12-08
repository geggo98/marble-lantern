/**
 * The forward-only rule for pairing records (P2 spec, "Forward-only rule"; ADR 0006, "Stored state across tabs").
 *
 * Origin: the list in the spec, section "Forward-only rule".
 * Rationale: two tabs may act on one pairing; a tab that works on a stale copy must not undo what the other tab stored (a lower number of
 * wrong entries, a cleared flag, a changed blob) or bring a finished pairing back.
 * Limits: pure function over two valid records; the store calls it inside the write transaction. "A put without a stored record is allowed
 * only for the kinds invite and answered" is decided by the caller, because it needs the stored record's absence.
 */
import type { PairingRecord } from './records.ts';

const same = (a: Uint8Array | null, b: Uint8Array | null): boolean => {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** True when `next` may replace `stored`. Both are valid records with the same `id`. */
export function forwardOk(stored: PairingRecord, next: PairingRecord): boolean {
  if (stored.id !== next.id) return false;
  if (next.kind !== 'comparing') return false; // the kind moves only invite -> comparing and answered -> comparing
  const c = next.comparison;
  if (stored.kind === 'invite') {
    const s = stored.invite;
    return c.role === 'inviter' && same(c.mailboxId, s.mailboxId) && same(c.cap, s.capA) && !c.sasMatched && c.wrongEntries === 0 && !next.replaceAgreed && !c.peerOkVerified && c.ownOkBlob === null;
  }
  if (stored.kind === 'answered') {
    const s = stored.pending;
    return c.role === 'invitee' && same(c.mailboxId, s.mailboxId) && same(c.cap, s.capB) && same(c.fpPeer, s.fpA) && !c.sasMatched && c.wrongEntries === 0 && !next.replaceAgreed && !c.peerOkVerified && c.ownOkBlob === null;
  }
  const s = stored.comparison;
  if (c.role !== s.role || !same(c.mailboxId, s.mailboxId) || !same(c.fpPeer, s.fpPeer) || !same(c.cap, s.cap)) return false;
  if (c.wrongEntries < s.wrongEntries) return false;
  if (s.sasMatched && !c.sasMatched) return false;
  if (s.peerOkVerified && !c.peerOkVerified) return false;
  if (stored.replaceAgreed && !next.replaceAgreed) return false;
  if (!same(c.confirmBlob, s.confirmBlob)) return false; // a stored blob never changes (set at the creation of the comparison)
  if (s.ownOkBlob !== null && !same(c.ownOkBlob, s.ownOkBlob)) return false;
  return true;
}
