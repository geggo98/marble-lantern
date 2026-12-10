/**
 * Byte layouts and strict parsers of the app signals (types 0x10 to 0x16) and the game messages (types 0x01 to 0x07).
 *
 * Origin: docs/plans/2026-12-10-online-game.spec.md, "App signals" and "Layouts"; ADR 0006, "Conventions" (unsigned, big-endian).
 * Rationale: fixed lengths and enumerated bytes leave a parser no case to guess. A parser returns a plain value for malformed
 * input (`drop`, `null`) and never throws, so a peer's bytes cannot crash the runner. Nothing that a peer sends is turned into text.
 * Limits: the parsers check form, not meaning: whether a move is legal, a ply fits or an n fits a game is for the machines.
 * An END is parsed with the largest bound (250); the runner checks the bound of the game's variant.
 */
import { base64urlDecode, base64urlEncode } from '../../app/game-url';
import { makeMove, moveFrom, moveTo } from '../../engines/engine';
import { packMoves, packedLength, unpackMoves } from '../../game/move-codec';
import type { Side } from '../../game/board-state';
import type { BoardRows, ForeignCamps, JumpRule } from '../../game/variant';
import type { AppSignal, Bytes, CancelReason, DeclineReason, EndKind, GameMessage, OnlineVariant, ParsedSignal, RejectCode } from './types.ts';

export const PROTOCOL_VERSION = 0x01;
export const MAX_SIGNAL_PAYLOAD_CHARS = 1_024;
export const MAX_MESSAGE_BYTES = 1_024;
/** The largest `moveLimit` of any online variant: two players on 5 rows. */
export const MAX_ONLINE_MOVES = 250;
const MAX_CELL = 120;

export const SIGNAL_TYPE = { challenge: 0x10, accept: 0x11, decline: 0x12, cancel: 0x13, start: 0x14, retry: 0x15, end: 0x16 } as const;
export const MESSAGE_TYPE = { hello: 0x01, sync: 0x02, move: 0x03, ack: 0x04, resign: 0x05, leave: 0x06, reject: 0x07 } as const;

const JUMPS: readonly JumpRule[] = ['adjacent', 'long'];
const CAMPS: readonly ForeignCamps[] = ['closed', 'pass-through', 'open'];
const DECLINES: readonly DeclineReason[] = ['declined', 'busy', 'unsupported'];
const CANCELS: readonly CancelReason[] = ['withdrawn', 'no-answer', 'start-failed'];
const ENDS: readonly EndKind[] = ['resigned', 'left', 'desync', 'finished'];
const REJECTS: readonly RejectCode[] = ['wrong-ply', 'not-your-turn', 'illegal-move', 'conflict', 'mismatch', 'protocol'];

const u16 = (n: number): number[] => [(n >> 8) & 255, n & 255];

// ---- shared fields ----

const variantBytes = (v: OnlineVariant): number[] => [JUMPS.indexOf(v.jump), v.rows, CAMPS.indexOf(v.camps)];

/** The variant and the host seat from `jump, rows, camps, seat` in `b` at `at`, or null. */
function variantAt(b: Bytes, at: number): { variant: OnlineVariant; seat: Side } | null {
  const jump = JUMPS[b[at]!];
  const rows = b[at + 1];
  const camps = CAMPS[b[at + 2]!];
  const seat = b[at + 3];
  if (jump === undefined || camps === undefined || (rows !== 4 && rows !== 5) || (seat !== 0 && seat !== 1)) return null;
  return { variant: { jump, rows: rows as BoardRows, camps }, seat };
}

// ---- app signals ----

export function encodeSignal(signal: AppSignal): { type: number; payload: string } {
  const head = [PROTOCOL_VERSION, ...signal.gameId];
  let bytes: number[];
  switch (signal.type) {
    case 'challenge':
      bytes = [...head, ...variantBytes(signal.variant), signal.hostSeat, signal.start.length === 0 ? 0 : 1, ...u16(signal.start.length), ...packMoves(signal.start)];
      break;
    case 'accept':
    case 'retry':
      bytes = head;
      break;
    case 'decline':
      bytes = [...head, DECLINES.indexOf(signal.reason)];
      break;
    case 'cancel':
      bytes = [...head, CANCELS.indexOf(signal.reason)];
      break;
    case 'start':
      bytes = [...head, ...signal.sessionId];
      break;
    case 'end':
      bytes = [...head, ENDS.indexOf(signal.kind), ...u16(signal.moves.length), ...packMoves(signal.moves)];
      break;
  }
  return { type: SIGNAL_TYPE[signal.type], payload: base64urlEncode(Uint8Array.from(bytes)) };
}

const DROP: ParsedSignal = { kind: 'drop' };

/** The signal of a received blob, `unsupported-challenge` for a CHALLENGE of another version, or `drop` for anything else. */
export function parseSignal(type: number, payload: string): ParsedSignal {
  if (type < SIGNAL_TYPE.challenge || type > SIGNAL_TYPE.end) return DROP;
  if (payload.length > MAX_SIGNAL_PAYLOAD_CHARS) return DROP;
  const b = base64urlDecode(payload);
  if (b === null || b.length < 17) return DROP;
  const gameId = b.slice(1, 17);
  if (b[0] !== PROTOCOL_VERSION) return type === SIGNAL_TYPE.challenge ? { kind: 'unsupported-challenge', gameId } : DROP;
  const ok = (signal: AppSignal): ParsedSignal => ({ kind: 'ok', signal });
  switch (type) {
    case SIGNAL_TYPE.challenge: {
      if (b.length < 24) return DROP;
      const v = variantAt(b, 17);
      const kind = b[21];
      const n = (b[22]! << 8) | b[23]!;
      if (!v || (kind !== 0 && kind !== 1)) return DROP;
      // new: n is 0; continued: 1 to moveLimit - 1 of the variant (200 or 250 moves in all)
      const limit = v.variant.rows === 5 ? 250 : 200;
      if (kind === 0 ? n !== 0 : n < 1 || n > limit - 1) return DROP;
      if (b.length !== 24 + packedLength(n)) return DROP;
      try {
        return ok({ type: 'challenge', gameId, variant: v.variant, hostSeat: v.seat, start: unpackMoves(b.subarray(24), n) });
      } catch {
        return DROP; // a cell above 120, or a padding bit that is set
      }
    }
    case SIGNAL_TYPE.accept:
      return b.length === 17 ? ok({ type: 'accept', gameId }) : DROP;
    case SIGNAL_TYPE.retry:
      return b.length === 17 ? ok({ type: 'retry', gameId }) : DROP;
    case SIGNAL_TYPE.decline: {
      const reason = b.length === 18 ? DECLINES[b[17]!] : undefined;
      return reason ? ok({ type: 'decline', gameId, reason }) : DROP;
    }
    case SIGNAL_TYPE.cancel: {
      const reason = b.length === 18 ? CANCELS[b[17]!] : undefined;
      return reason ? ok({ type: 'cancel', gameId, reason }) : DROP;
    }
    case SIGNAL_TYPE.start:
      return b.length === 33 ? ok({ type: 'start', gameId, sessionId: b.slice(17, 33) }) : DROP;
    default: {
      // END
      if (b.length < 20) return DROP;
      const kind = ENDS[b[17]!];
      const n = (b[18]! << 8) | b[19]!;
      if (kind === undefined || n > MAX_ONLINE_MOVES || b.length !== 20 + packedLength(n)) return DROP;
      try {
        return ok({ type: 'end', gameId, kind, moves: unpackMoves(b.subarray(20), n) });
      } catch {
        return DROP;
      }
    }
  }
}

// ---- game messages ----

export function encodeMessage(m: GameMessage): Bytes {
  let body: number[];
  switch (m.type) {
    case 'hello':
      body = [...m.gameId, m.role === 'host' ? 0 : 1, m.hostSeat, ...variantBytes(m.variant)]; // role, host seat, jump, rows, camps
      break;
    case 'sync':
      body = [...u16(m.moves.length), ...packMoves(m.moves)];
      break;
    case 'move':
      body = [...u16(m.ply), ...u16(m.move)];
      break;
    case 'ack':
      body = u16(m.n);
      break;
    case 'resign':
    case 'leave':
      body = u16(m.ply);
      break;
    case 'reject':
      body = [...u16(m.ply), REJECTS.indexOf(m.code) + 1];
      break;
  }
  return Uint8Array.from([PROTOCOL_VERSION, MESSAGE_TYPE[m.type], ...body]);
}

/**
 * The message in `b`, or null when it is malformed (the receiver then answers REJECT `protocol`). `limit` is `moveLimit` of the
 * game's variant: an n above it is malformed.
 */
export function parseMessage(b: Bytes, limit: number): GameMessage | null {
  if (b.length < 2 || b.length > MAX_MESSAGE_BYTES || b[0] !== PROTOCOL_VERSION) return null;
  const at16 = (i: number): number => (b[i]! << 8) | b[i + 1]!;
  switch (b[1]) {
    case MESSAGE_TYPE.hello: {
      if (b.length !== 23) return null;
      const role = b[18];
      if (role !== 0 && role !== 1) return null;
      const hostSeat = b[19];
      const jump = JUMPS[b[20]!];
      const rows = b[21];
      const camps = CAMPS[b[22]!];
      if ((hostSeat !== 0 && hostSeat !== 1) || jump === undefined || (rows !== 4 && rows !== 5) || camps === undefined) return null;
      return { type: 'hello', gameId: b.slice(2, 18), role: role === 0 ? 'host' : 'guest', hostSeat, variant: { jump, rows: rows as BoardRows, camps } };
    }
    case MESSAGE_TYPE.sync: {
      if (b.length < 4) return null;
      const n = at16(2);
      if (n > limit || b.length !== 4 + packedLength(n)) return null;
      try {
        return { type: 'sync', moves: unpackMoves(b.subarray(4), n) };
      } catch {
        return null;
      }
    }
    case MESSAGE_TYPE.move: {
      if (b.length !== 6) return null;
      const move = at16(4);
      if (moveFrom(move) > MAX_CELL || moveTo(move) > MAX_CELL) return null;
      return { type: 'move', ply: at16(2), move: makeMove(moveFrom(move), moveTo(move)) };
    }
    case MESSAGE_TYPE.ack:
      return b.length === 4 && at16(2) <= limit ? { type: 'ack', n: at16(2) } : null;
    case MESSAGE_TYPE.resign:
      return b.length === 4 ? { type: 'resign', ply: at16(2) } : null;
    case MESSAGE_TYPE.leave:
      return b.length === 4 ? { type: 'leave', ply: at16(2) } : null;
    case MESSAGE_TYPE.reject: {
      const code = b.length === 5 ? REJECTS[b[4]! - 1] : undefined;
      return code ? { type: 'reject', ply: at16(2), code } : null;
    }
    default:
      return null;
  }
}
