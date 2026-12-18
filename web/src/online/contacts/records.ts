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

// ------------------------------------------------------------------------------------------------ online games (P5 spec, "Storage"; step 3: "Storage for three players")

export type StoredEndReason = 'board' | 'resigned' | 'opponent-resigned' | 'left' | 'opponent-left' | 'desync' | 'local-error' | 'undone' | 'opponent-undid';

/** One seat of a stored game: this side, a contact (the ID is `null` after "Keep the games" or a reset of the identity; the label stays), or the AI seat of the host. */
export type StoredSeat = { kind: 'local' } | { kind: 'contact'; contactId: string | null; label: string } | { kind: 'ai'; strength: number };

/**
 * One online game, with every move of it (P5 spec, "Storage", and "Storage for three players"). It holds no session ID, channel ID, key, pair secret, token, SDP text,
 * candidate or address: only the contact IDs while the contacts exist, and the names that the player typed as labels.
 */
export interface OnlineGameRecord {
  id: string; // base64url(gameId), 22 characters
  role: 'host' | 'guest';
  /** The player count: 2, or 3 (with an AI seat, or with two contacts). */
  players: 2 | 3;
  hostSeat: 0 | 1 | 2;
  /** One entry per seat: this side, a contact, or the AI seat (a game of three with one contact). */
  seats: StoredSeat[];
  /** The contact IDs of `seats` that are not `null`, in seat order: the key of the index `byContacts`. */
  contactIds: string[];
  variant: OnlineVariant;
  kind: 'new' | 'continued';
  startPly: number; // 0 for a new game; 1 to moveLimit - 1 for a continued one
  moves: string; // encodeMoves(history), the start position included; '' for no move
  /** `encodeLevels` of the level of each move: 0 none, 1 targets, 2 ai, 3 "not recorded" for the moves of a start position; one per move. */
  help: string;
  /** The highest help level since the last local move, 0 to 2 (P6 spec "The level of a move"): the window of the next local move. */
  pendingHelp: 0 | 1 | 2;
  status: 'running' | 'over';
  /**
   * How the game ended. `by`: the seat that resigned, left or took back a move, kept for `opponent-resigned`, `opponent-left` and `opponent-undid` of a game of three people, because a side that
   * answers a START or RETRY with END gives that seat (spec, "Ending a three-player game", item "END as a reply in a game of three people"). A record of an earlier build has none.
   * `undoPly`: for `undone` and `opponent-undid` only, the length of the history after the take-back (help spec, Part G, "Reasons, view and storage"); `moves` keeps the whole history.
   */
  end: { reason: StoredEndReason; at: number; by?: 0 | 1 | 2; undoPly?: number } | null;
  createdAt: number;
  updatedAt: number;
}

const GAME_KEYS: readonly string[] = ['id', 'role', 'players', 'hostSeat', 'seats', 'contactIds', 'variant', 'kind', 'startPly', 'moves', 'help', 'pendingHelp', 'status', 'end', 'createdAt', 'updatedAt'];
const END_REASONS: readonly string[] = ['board', 'resigned', 'opponent-resigned', 'left', 'opponent-left', 'desync', 'local-error', 'undone', 'opponent-undid'];
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isContactId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);

/** `moveLimit` of a game of this variant with its player count: 200 or 250 for two players, 300 or 375 for three (web/src/game/variant.ts). */
export const gameMoveLimit = (v: OnlineVariant, players: 2 | 3 = 2): number => (players === 3 ? (v.rows === 5 ? 375 : 300) : v.rows === 5 ? 250 : 200);

/** The contact IDs of the seats that name one, in seat order. */
export const contactIdsOf = (seats: readonly StoredSeat[]): string[] => seats.flatMap((x) => (x.kind === 'contact' && x.contactId !== null ? [x.contactId] : []));

/** The seat of this side. */
export const localSeatOfRecord = (rec: Pick<OnlineGameRecord, 'seats'>): 0 | 1 | 2 => rec.seats.findIndex((x) => x.kind === 'local') as 0 | 1 | 2;

/** The AI seat of the record and its strength, or `null`. */
export function aiOfRecord(rec: Pick<OnlineGameRecord, 'seats'>): { seat: 0 | 1 | 2; strength: number } | null {
  const seat = rec.seats.findIndex((x) => x.kind === 'ai');
  const x = rec.seats[seat];
  return x?.kind === 'ai' ? { seat: seat as 0 | 1 | 2, strength: x.strength } : null;
}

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

/** The seats of a record: one per player, exactly one of them this side, the AI never on the host's seat; a contact seat carries a contact ID or `null`, and a label. Null for any other shape. */
function validSeats(value: unknown, players: 2 | 3, role: 'host' | 'guest', hostSeat: number): StoredSeat[] | null {
  if (!Array.isArray(value) || value.length !== players) return null;
  const seats: StoredSeat[] = [];
  for (const raw of value as unknown[]) {
    if (typeof raw !== 'object' || raw === null) return null;
    const x = raw as Record<string, unknown>;
    const keys = Object.keys(x).length;
    if (x.kind === 'local') {
      if (keys !== 1) return null;
      seats.push({ kind: 'local' });
    } else if (x.kind === 'contact') {
      if (keys !== 3 || (x.contactId !== null && !isContactId(x.contactId)) || typeof x.label !== 'string' || x.label.length === 0) return null;
      seats.push({ kind: 'contact', contactId: x.contactId, label: x.label });
    } else if (x.kind === 'ai') {
      if (keys !== 2 || typeof x.strength !== 'number' || !Number.isInteger(x.strength) || x.strength < 0 || x.strength > 4) return null;
      seats.push({ kind: 'ai', strength: x.strength });
    } else {
      return null;
    }
  }
  const count = (k: StoredSeat['kind']): number => seats.filter((x) => x.kind === k).length;
  if (count('local') !== 1 || count('contact') + count('ai') !== players - 1 || count('contact') < 1) return null;
  // the host sits on `hostSeat`: this side for the host, a contact for the guest; the AI seat belongs to the host, so it is never the host's own
  const atHost = seats[hostSeat]!;
  if (role === 'host' ? atHost.kind !== 'local' : atHost.kind !== 'contact') return null;
  return seats;
}

/** The record as a clean copy with exactly the fields of `OnlineGameRecord`, or null when a field fails its type or range. Never throws. */
export function validGame(value: unknown): OnlineGameRecord | null {
  try {
    if (typeof value !== 'object' || value === null) return null;
    const v = value as Record<string, unknown>;
    if (Object.keys(v).length !== GAME_KEYS.length || !GAME_KEYS.every((k) => k in v)) return null;
    if (typeof v.id !== 'string' || v.id.length !== 22 || base64urlDecode(v.id)?.length !== 16) return null;
    if (v.role !== 'host' && v.role !== 'guest') return null;
    if (v.players !== 2 && v.players !== 3) return null;
    const players = v.players;
    if (v.hostSeat !== 0 && v.hostSeat !== 1 && v.hostSeat !== 2) return null;
    if (v.hostSeat >= players) return null;
    const seats = validSeats(v.seats, players, v.role, v.hostSeat);
    if (seats === null) return null;
    // the index field is the list of the contact IDs of the seats, in seat order
    const ids = contactIdsOf(seats);
    if (!Array.isArray(v.contactIds) || v.contactIds.length !== ids.length || !ids.every((x, i) => (v.contactIds as unknown[])[i] === x)) return null;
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
      if (typeof e !== 'object' || e === null || !END_REASONS.includes(e.reason as string) || !isTime(e.at)) return null;
      if (Object.keys(e).length !== 2 + (e.by === undefined ? 0 : 1) + (e.undoPly === undefined ? 0 : 1)) return null; // reason and at, and by and undoPly when they are there
      let by: 0 | 1 | 2 | undefined;
      if (e.by !== undefined) {
        // the seat that ended the game: only `opponent-resigned`, `opponent-left` and `opponent-undid` of a game of three people keep one, and it is a seat of that game (`typeof` narrows the type for the comparisons below)
        if ((e.reason !== 'opponent-resigned' && e.reason !== 'opponent-left' && e.reason !== 'opponent-undid') || players !== 3 || typeof e.by !== 'number' || !Number.isInteger(e.by) || e.by < 0 || e.by >= players) return null;
        by = e.by as 0 | 1 | 2;
      }
      // the take-back (help spec, Part G): `undoPly` belongs to `undone` and `opponent-undid` only, between the start position and the whole history; this side's own take-back leaves a shorter history
      const undoReason = e.reason === 'undone' || e.reason === 'opponent-undid';
      if (undoReason !== (e.undoPly !== undefined)) return null;
      let undoPly: number | undefined;
      if (e.undoPly !== undefined) {
        if (typeof e.undoPly !== 'number' || !Number.isInteger(e.undoPly) || e.undoPly < v.startPly || e.undoPly > count || (e.reason === 'undone' && e.undoPly === count)) return null;
        undoPly = e.undoPly;
      }
      end = { reason: e.reason as StoredEndReason, at: e.at, ...(by === undefined ? {} : { by }), ...(undoPly === undefined ? {} : { undoPly }) };
    } else if (v.end !== null) {
      return null;
    }
    if (!isTime(v.createdAt) || !isTime(v.updatedAt)) return null;
    return {
      id: v.id, role: v.role, players, hostSeat: v.hostSeat, seats, contactIds: ids, variant, kind: v.kind, startPly: v.startPly,
      moves: v.moves, help: v.help, pendingHelp: v.pendingHelp, status: v.status, end, createdAt: v.createdAt, updatedAt: v.updatedAt,
    };
  } catch {
    return null;
  }
}
