/**
 * Byte layouts and strict parsers of the app signals (types 0x10 to 0x16) and the game messages (types 0x01 to 0x07).
 *
 * Origin: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Messages" and "The CHALLENGE" (every layout in its final form),
 * which replace the layouts of docs/plans/2026-12-10-online-game.spec.md, "App signals" and "Layouts"; ADR 0006, "Conventions" (unsigned, big-endian).
 * Rationale: fixed lengths and enumerated bytes leave a parser no case to guess. A parser returns a plain value for malformed
 * input (`drop`, `null`) and never throws, so a peer's bytes cannot crash the runner. Nothing that a peer sends is turned into text.
 * Limits: the parsers check form, not meaning: whether a move is legal, a ply fits or an n fits a game is for the machines.
 * An END is parsed with the largest bound (375); the runner checks the bound of the game's variant and its player count.
 */
import { base64urlDecode, base64urlEncode } from '../../app/game-url';
import { makeMove, moveFrom, moveTo } from '../../engines/engine';
import { packMoves, packedLength, unpackMoves } from '../../game/move-codec';
import type { BoardRows, ForeignCamps, JumpRule } from '../../game/variant';
import { levelsLength, packLevels, unpackLevels } from './levels.ts';
import { NO_SEAT } from './types.ts';
import type { AppSignal, Bytes, CancelReason, DeclineReason, EndKind, GameMessage, LevelCode, OnlineVariant, ParsedSignal, RejectCode, Seat, StoredLevel, ThirdSeat } from './types.ts';

export const PROTOCOL_VERSION = 0x01;
/** The largest valid app signal, an END of 375 moves with `by` and levels, has 1,030 characters; the CHALLENGE 954. */
export const MAX_SIGNAL_PAYLOAD_CHARS = 2_048;
export const MAX_MESSAGE_BYTES = 1_024;
/** The largest `moveLimit` of any online variant: three players on 5 rows. */
export const MAX_ONLINE_MOVES = 375;
const MAX_CELL = 120;

export const SIGNAL_TYPE = { challenge: 0x10, accept: 0x11, decline: 0x12, cancel: 0x13, start: 0x14, retry: 0x15, end: 0x16 } as const;
export const MESSAGE_TYPE = { hello: 0x01, sync: 0x02, move: 0x03, ack: 0x04, resign: 0x05, leave: 0x06, reject: 0x07, help: 0x08, linked: 0x09 } as const;

const JUMPS: readonly JumpRule[] = ['adjacent', 'long'];
const CAMPS: readonly ForeignCamps[] = ['closed', 'pass-through', 'open'];
const DECLINES: readonly DeclineReason[] = ['declined', 'busy', 'unsupported'];
const CANCELS: readonly CancelReason[] = ['withdrawn', 'no-answer', 'start-failed'];
const ENDS: readonly EndKind[] = ['resigned', 'left', 'desync', 'finished', 'undone'];
const REJECTS: readonly RejectCode[] = ['wrong-ply', 'not-your-turn', 'illegal-move', 'conflict', 'mismatch', 'protocol'];
const FINISHED = ENDS.indexOf('finished');

const u16 = (n: number): number[] => [(n >> 8) & 255, n & 255];

/** `moveLimit` of a variant with this player count and board: 200 or 250 for two players, 300 or 375 for three (web/src/game/variant.ts). */
export const moveLimitOf = (players: 2 | 3, rows: BoardRows): number => (players === 3 ? (rows === 5 ? 375 : 300) : rows === 5 ? 250 : 200);

// ---- shared fields ----

const variantBytes = (v: OnlineVariant): number[] => [JUMPS.indexOf(v.jump), v.rows, CAMPS.indexOf(v.camps)];

/** The variant from `jump, rows, camps` in `b` at `at`, or null. */
function variantAt(b: Bytes, at: number): OnlineVariant | null {
  const jump = JUMPS[b[at]!];
  const rows = b[at + 1];
  const camps = CAMPS[b[at + 2]!];
  if (jump === undefined || camps === undefined || (rows !== 4 && rows !== 5)) return null;
  return { jump, rows: rows as BoardRows, camps };
}

// ---- app signals ----

const CHALLENGE_HEAD = 60;

export function encodeSignal(signal: AppSignal): { type: number; payload: string } {
  const head = [PROTOCOL_VERSION, ...signal.gameId];
  let bytes: number[];
  switch (signal.type) {
    case 'challenge': {
      const t = signal.third;
      const thirdByte = t.kind === 'none' ? 0 : t.kind === 'person' ? 1 : 2;
      const coGuest = t.kind === 'person' ? [...t.fingerprint] : new Array<number>(32).fill(0);
      bytes = [
        ...head, ...variantBytes(signal.variant), signal.players, signal.hostSeat, signal.yourSeat, thirdByte, ...coGuest, t.kind === 'ai' ? t.strength : 0,
        signal.start.length === 0 ? 0 : 1, ...u16(signal.start.length), ...packMoves(signal.start),
      ];
      break;
    }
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
      bytes = [...head, ENDS.indexOf(signal.kind), signal.by, ...u16(signal.moves.length), ...packMoves(signal.moves), ...packLevels(signal.levels)];
      break;
  }
  return { type: SIGNAL_TYPE[signal.type], payload: base64urlEncode(Uint8Array.from(bytes)) };
}

const DROP: ParsedSignal = { kind: 'drop' };

/** The CHALLENGE in `b`, or null when it is malformed (the cases of the spec, "The CHALLENGE"); the checks that need the receiver's identity are not here. */
function parseChallenge(b: Bytes, gameId: Bytes): AppSignal | null {
  if (b.length < CHALLENGE_HEAD) return null;
  const variant = variantAt(b, 17);
  const players = b[20];
  const hostSeat = b[21]!;
  const yourSeat = b[22]!;
  const third = b[23]!;
  const strength = b[56]!;
  const kind = b[57];
  const n = (b[58]! << 8) | b[59]!;
  if (!variant || (players !== 2 && players !== 3) || (kind !== 0 && kind !== 1)) return null;
  if (hostSeat >= players || yourSeat >= players || hostSeat === yourSeat) return null;
  if (players === 2 ? third !== 0 : third !== 1 && third !== 2) return null;
  const coGuest = b.slice(24, 56);
  if (third !== 1 && coGuest.some((x) => x !== 0)) return null;
  if (third === 2 ? strength > 4 : strength !== 0) return null;
  // new: n is 0; continued: 1 to moveLimit - 1 of the variant with its player count
  if (kind === 0 ? n !== 0 : n < 1 || n > moveLimitOf(players, variant.rows) - 1) return null;
  if (b.length !== CHALLENGE_HEAD + packedLength(n)) return null;
  let start: number[];
  try {
    start = unpackMoves(b.subarray(CHALLENGE_HEAD), n);
  } catch {
    return null; // a cell above 120, or a padding bit that is set
  }
  const thirdSeat: ThirdSeat = third === 0 ? { kind: 'none' } : third === 1 ? { kind: 'person', fingerprint: coGuest } : { kind: 'ai', strength };
  return { type: 'challenge', gameId, variant, players, hostSeat: hostSeat as Seat, yourSeat: yourSeat as Seat, third: thirdSeat, start };
}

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
      const c = parseChallenge(b, gameId);
      return c ? ok(c) : DROP;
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
      // END: version, game ID, kind, by, n, the moves, the levels
      if (b.length < 21) return DROP;
      const kindIndex = b[17]!;
      const kind = ENDS[kindIndex];
      const by = b[18]!;
      const n = (b[19]! << 8) | b[20]!;
      if (kind === undefined || n > MAX_ONLINE_MOVES) return DROP;
      // `by` is a seat, or 0xFF for `finished` only; 0xFF with another kind is dropped
      if (by === NO_SEAT ? kindIndex !== FINISHED : by > 2) return DROP;
      const movesEnd = 21 + packedLength(n);
      if (b.length !== movesEnd + levelsLength(n)) return DROP;
      const levels = unpackLevels(b.subarray(movesEnd), n);
      if (levels === null) return DROP;
      try {
        return ok({ type: 'end', gameId, kind, by, moves: unpackMoves(b.subarray(21, movesEnd), n), levels });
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
      // game ID, players, sender's seat, host seat, AI seat, jump, rows, camps, help
      body = [...m.gameId, m.players, m.seat, m.hostSeat, m.aiSeat, ...variantBytes(m.variant), m.help];
      break;
    case 'sync':
      body = [...u16(m.moves.length), ...packMoves(m.moves), ...packLevels(m.levels)];
      break;
    case 'move':
      body = [...u16(m.ply), ...u16(m.move), m.help];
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
    case 'help':
      body = [m.help];
      break;
    case 'linked':
      body = [];
      break;
  }
  return Uint8Array.from([PROTOCOL_VERSION, MESSAGE_TYPE[m.type], ...body]);
}

/**
 * The message in `b`, or null when it is malformed (the receiver then answers REJECT `protocol`). `limit` is `moveLimit` of the game's
 * variant: an n above it is malformed. `startPly` is the length of the game's start position: a SYNC level of 3 "not recorded" is
 * malformed at a ply from there on.
 */
export function parseMessage(b: Bytes, limit: number, startPly = 0): GameMessage | null {
  if (b.length < 2 || b.length > MAX_MESSAGE_BYTES || b[0] !== PROTOCOL_VERSION) return null;
  const at16 = (i: number): number => (b[i]! << 8) | b[i + 1]!;
  switch (b[1]) {
    case MESSAGE_TYPE.hello: {
      if (b.length !== 26) return null;
      const players = b[18];
      const seat = b[19]!;
      const hostSeat = b[20]!;
      const aiSeat = b[21]!;
      const variant = variantAt(b, 22);
      const help = b[25]!;
      if ((players !== 2 && players !== 3) || seat >= players || hostSeat >= players || !variant || help > 2) return null;
      if (aiSeat !== NO_SEAT && (players === 2 || aiSeat >= players || aiSeat === seat || aiSeat === hostSeat)) return null;
      return { type: 'hello', gameId: b.slice(2, 18), players, seat: seat as Seat, hostSeat: hostSeat as Seat, aiSeat, variant, help: help as LevelCode };
    }
    case MESSAGE_TYPE.sync: {
      if (b.length < 4) return null;
      const n = at16(2);
      if (n > limit || b.length !== 4 + packedLength(n) + levelsLength(n)) return null;
      const levels = unpackLevels(b.subarray(4 + packedLength(n)), n);
      if (levels === null) return null;
      for (let i = startPly; i < n; i++) if (levels[i] === 3) return null; // "not recorded" belongs to the start position only
      try {
        return { type: 'sync', moves: unpackMoves(b.subarray(4, 4 + packedLength(n)), n), levels };
      } catch {
        return null;
      }
    }
    case MESSAGE_TYPE.move: {
      if (b.length !== 7) return null;
      const move = at16(4);
      const help = b[6]!;
      if (moveFrom(move) > MAX_CELL || moveTo(move) > MAX_CELL || help > 2) return null;
      return { type: 'move', ply: at16(2), move: makeMove(moveFrom(move), moveTo(move)), help: help as LevelCode };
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
    case MESSAGE_TYPE.help:
      return b.length === 3 && b[2]! <= 2 ? { type: 'help', help: b[2] as LevelCode } : null;
    case MESSAGE_TYPE.linked:
      return b.length === 2 ? { type: 'linked' } : null;
    default:
      return null;
  }
}
