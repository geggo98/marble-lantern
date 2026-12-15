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
import { base64urlDecode } from '../../game/base64url';
import { packedLength, unpackMoves } from '../../game/move-codec';
import { decodeLevels } from '../game/levels.ts';
import type { OnlineVariant } from '../game/types.ts';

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

// ------------------------------------------------------------------------------------------------ online games (P5 spec, "Storage")

export type StoredEndReason = 'board' | 'resigned' | 'opponent-resigned' | 'left' | 'opponent-left' | 'desync' | 'local-error';

/**
 * One online game, with every move of it (P5 spec, "Storage"). It holds no session ID, channel ID, key, pair secret, token, SDP text,
 * candidate or address: only the opponent's contact ID while the contact exists, and the name that the player typed as `label`.
 */
export interface OnlineGameRecord {
  id: string; // base64url(gameId), 22 characters
  contactId: string | null; // 43 characters while the contact exists; null after "Keep the games" or a reset of the identity
  label: string; // the contact's name at the last write, not empty
  role: 'host' | 'guest';
  /** The player count: 2, or 3 with an AI seat (a game of three people ships with step 3). */
  players: 2 | 3;
  hostSeat: 0 | 1 | 2;
  /** The AI seat of a game of three players and its strength (0 to 4); `null` in a game of two. Step 3 replaces it by the seats of the record (spec, "Storage for three players"). */
  ai: { seat: 0 | 1 | 2; strength: number } | null;
  variant: OnlineVariant;
  kind: 'new' | 'continued';
  startPly: number; // 0 for a new game; 1 to moveLimit - 1 for a continued one
  moves: string; // encodeMoves(history), the start position included; '' for no move
  /** `encodeLevels` of the level of each move: 0 none, 1 targets, 2 ai, 3 "not recorded" for the moves of a start position; one per move. */
  help: string;
  /** The highest help level since the last local move, 0 to 2 (P6 spec "The level of a move"): the window of the next local move. */
  pendingHelp: 0 | 1 | 2;
  status: 'running' | 'over';
  end: { reason: StoredEndReason; at: number } | null;
  createdAt: number;
  updatedAt: number;
}

const GAME_KEYS: readonly string[] = ['id', 'contactId', 'label', 'role', 'players', 'hostSeat', 'ai', 'variant', 'kind', 'startPly', 'moves', 'help', 'pendingHelp', 'status', 'end', 'createdAt', 'updatedAt'];
const END_REASONS: readonly string[] = ['board', 'resigned', 'opponent-resigned', 'left', 'opponent-left', 'desync', 'local-error'];
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** `moveLimit` of a game of this variant with its player count: 200 or 250 for two players, 300 or 375 for three (web/src/game/variant.ts). */
export const gameMoveLimit = (v: OnlineVariant, players: 2 | 3 = 2): number => (players === 3 ? (v.rows === 5 ? 375 : 300) : v.rows === 5 ? 250 : 200);

/**
 * The moves of a stored text: canonical base64url, a whole number of 14-bit moves, at most `limit`, every cell 0 to 120, zero padding. Throws RangeError.
 * The same text rules as `decodeMoves` of the game URL, without that module's imports.
 */
export function decodeStoredMoves(text: string, limit: number): number[] {
  const bytes = base64urlDecode(text);
  if (bytes === null) throw new RangeError('the moves are not canonical base64url');
  const count = Math.floor((bytes.length * 8) / 14);
  if (packedLength(count) !== bytes.length) throw new RangeError('the moves are not a whole number of moves');
  if (count > limit) throw new RangeError(`${count} moves, the limit is ${limit}`);
  return unpackMoves(bytes, count);
}

/** The record as a clean copy with exactly the fields of `OnlineGameRecord`, or null when a field fails its type or range. Never throws. */
export function validGame(value: unknown): OnlineGameRecord | null {
  try {
    if (typeof value !== 'object' || value === null) return null;
    const v = value as Record<string, unknown>;
    if (Object.keys(v).length !== GAME_KEYS.length || !GAME_KEYS.every((k) => k in v)) return null;
    if (typeof v.id !== 'string' || v.id.length !== 22 || base64urlDecode(v.id)?.length !== 16) return null;
    if (v.contactId !== null && (typeof v.contactId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(v.contactId))) return null;
    if (typeof v.label !== 'string' || v.label.length === 0) return null;
    if (v.role !== 'host' && v.role !== 'guest') return null;
    if (v.players !== 2 && v.players !== 3) return null;
    const players = v.players;
    if (v.hostSeat !== 0 && v.hostSeat !== 1 && v.hostSeat !== 2) return null;
    if (v.hostSeat >= players) return null;
    // two players: no AI seat; three players: the AI seat, not the host's, with a strength of 0 to 4 (a game of three people is step 3)
    let ai: OnlineGameRecord['ai'] = null;
    if (players === 3) {
      const a = v.ai as Record<string, unknown> | null;
      if (typeof a !== 'object' || a === null || Object.keys(a).length !== 2) return null;
      if (a.seat !== 0 && a.seat !== 1 && a.seat !== 2) return null;
      if (a.seat === v.hostSeat || typeof a.strength !== 'number' || !Number.isInteger(a.strength) || a.strength < 0 || a.strength > 4) return null;
      ai = { seat: a.seat, strength: a.strength };
    } else if (v.ai !== null) {
      return null;
    }
    const vr = v.variant as Record<string, unknown> | null;
    if (typeof vr !== 'object' || vr === null || Object.keys(vr).length !== 3) return null;
    if ((vr.jump !== 'adjacent' && vr.jump !== 'long') || (vr.rows !== 4 && vr.rows !== 5)) return null;
    if (vr.camps !== 'closed' && vr.camps !== 'pass-through' && vr.camps !== 'open') return null;
    const variant: OnlineVariant = { jump: vr.jump, rows: vr.rows, camps: vr.camps };
    const limit = gameMoveLimit(variant, players);
    if (v.kind !== 'new' && v.kind !== 'continued') return null;
    if (typeof v.startPly !== 'number' || !Number.isInteger(v.startPly)) return null;
    if (v.kind === 'new' ? v.startPly !== 0 : v.startPly < 1 || v.startPly > limit - 1) return null;
    if (typeof v.moves !== 'string') return null;
    const count = decodeStoredMoves(v.moves, limit).length; // throws RangeError for a bad text
    if (count < v.startPly) return null;
    // one level per move: "not recorded" (3) for the moves of the start position and for those only, 0 to 2 for the others
    if (typeof v.help !== 'string') return null;
    const levels = decodeLevels(v.help, count);
    const startPly = v.startPly;
    if (levels === null || levels.some((l, i) => (i < startPly) !== (l === 3))) return null;
    if (v.pendingHelp !== 0 && v.pendingHelp !== 1 && v.pendingHelp !== 2) return null;
    if (v.status !== 'running' && v.status !== 'over') return null;
    let end: OnlineGameRecord['end'] = null;
    if (v.status === 'over') {
      const e = v.end as Record<string, unknown> | null;
      if (typeof e !== 'object' || e === null || Object.keys(e).length !== 2 || !END_REASONS.includes(e.reason as string) || !isTime(e.at)) return null;
      end = { reason: e.reason as StoredEndReason, at: e.at };
    } else if (v.end !== null) {
      return null;
    }
    if (!isTime(v.createdAt) || !isTime(v.updatedAt)) return null;
    return {
      id: v.id, contactId: v.contactId, label: v.label, role: v.role, players, hostSeat: v.hostSeat, ai, variant, kind: v.kind, startPly: v.startPly,
      moves: v.moves, help: v.help, pendingHelp: v.pendingHelp, status: v.status, end, createdAt: v.createdAt, updatedAt: v.updatedAt,
    };
  } catch {
    return null;
  }
}
