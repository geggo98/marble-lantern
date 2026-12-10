/**
 * Byte layouts and strict parsers of the app signals and the game messages (spec docs/plans/2026-12-10-online-game.spec.md,
 * "App signals", "Layouts"; criteria 6 and 7).
 * Expected bytes come from the examples of the spec (derived by hand or computed with Python's urlsafe_b64encode), never from the encoder.
 */
import { describe, expect, it } from 'vitest';
import { makeMove } from '../../engines/engine';
import { packMoves } from '../../game/move-codec';
import { encodeMessage, encodeSignal, parseMessage, parseSignal } from './codec';
import type { AppSignal, GameMessage, OnlineVariant } from './types';

const gid = Uint8Array.from({ length: 16 }, (_, i) => i); // 00 01 ... 0F
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h: string): Uint8Array => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
const GID_HEX = '000102030405060708090a0b0c0d0e0f';
const closed4: OnlineVariant = { jump: 'adjacent', rows: 4, camps: 'closed' };

describe('app signals: the vectors of the spec', () => {
  it('CHALLENGE of a new game: adjacent, 4 rows, closed, host seat 1 is AQABAgMEBQYHCAkKCwwNDg8ABAABAAAA (24 bytes, type 0x10)', () => {
    const sig: AppSignal = { type: 'challenge', gameId: gid, variant: closed4, hostSeat: 1, start: [] };
    expect(encodeSignal(sig)).toEqual({ type: 0x10, payload: 'AQABAgMEBQYHCAkKCwwNDg8ABAABAAAA' });
    expect(parseSignal(0x10, 'AQABAgMEBQYHCAkKCwwNDg8ABAABAAAA')).toEqual({ kind: 'ok', signal: sig });
  });

  it('CHALLENGE that continues from [1 to 2, 120 to 0] is AQABAgMEBQYHCAkKCwwNDg8ABAABAQACAgvAAA (28 bytes)', () => {
    const start = [makeMove(1, 2), makeMove(120, 0)];
    const sig: AppSignal = { type: 'challenge', gameId: gid, variant: closed4, hostSeat: 1, start };
    expect(encodeSignal(sig)).toEqual({ type: 0x10, payload: 'AQABAgMEBQYHCAkKCwwNDg8ABAABAQACAgvAAA' });
    expect(parseSignal(0x10, 'AQABAgMEBQYHCAkKCwwNDg8ABAABAQACAgvAAA')).toEqual({ kind: 'ok', signal: sig });
  });

  it('ACCEPT of the same game is AQABAgMEBQYHCAkKCwwNDg8 (type 0x11)', () => {
    expect(encodeSignal({ type: 'accept', gameId: gid })).toEqual({ type: 0x11, payload: 'AQABAgMEBQYHCAkKCwwNDg8' });
    expect(parseSignal(0x11, 'AQABAgMEBQYHCAkKCwwNDg8')).toEqual({ kind: 'ok', signal: { type: 'accept', gameId: gid } });
  });

  it('END resigned with the moves 1->2 and 120->0 is AQABAgMEBQYHCAkKCwwNDg8AAAICC8AA (type 0x16)', () => {
    const moves = [makeMove(1, 2), makeMove(120, 0)];
    expect(encodeSignal({ type: 'end', gameId: gid, kind: 'resigned', moves })).toEqual({ type: 0x16, payload: 'AQABAgMEBQYHCAkKCwwNDg8AAAICC8AA' });
    expect(parseSignal(0x16, 'AQABAgMEBQYHCAkKCwwNDg8AAAICC8AA')).toEqual({ kind: 'ok', signal: { type: 'end', gameId: gid, kind: 'resigned', moves } });
  });

  it('START carries the session ID after the game ID (type 0x14)', () => {
    const sid = Uint8Array.from({ length: 16 }, (_, i) => 100 + i);
    // computed with Python: base64url(01 || 00..0F || 64..73) without padding
    const expected = 'AQABAgMEBQYHCAkKCwwNDg9kZWZnaGlqa2xtbm9wcXJz';
    expect(encodeSignal({ type: 'start', gameId: gid, sessionId: sid })).toEqual({ type: 0x14, payload: expected });
    expect(parseSignal(0x14, expected)).toEqual({ kind: 'ok', signal: { type: 'start', gameId: gid, sessionId: sid } });
  });

  it.each([
    [0x12, { type: 'decline', reason: 'declined' }, 0],
    [0x12, { type: 'decline', reason: 'busy' }, 1],
    [0x12, { type: 'decline', reason: 'unsupported' }, 2],
    [0x13, { type: 'cancel', reason: 'withdrawn' }, 0],
    [0x13, { type: 'cancel', reason: 'no-answer' }, 1],
    [0x13, { type: 'cancel', reason: 'start-failed' }, 2],
  ] as const)('type 0x%s with the reason byte %s has 18 bytes', (type, partial, byte) => {
    const bytes = unhex(`01${GID_HEX}0${byte}`);
    const payload = Buffer.from(bytes).toString('base64url');
    expect(encodeSignal({ ...partial, gameId: gid } as never)).toEqual({ type, payload });
    expect(parseSignal(type, payload)).toEqual({ kind: 'ok', signal: { ...partial, gameId: gid } });
  });

  it('RETRY has 17 bytes (type 0x15)', () => {
    expect(encodeSignal({ type: 'retry', gameId: gid })).toEqual({ type: 0x15, payload: 'AQABAgMEBQYHCAkKCwwNDg8' });
  });

  it('encodes every variant byte: long = 1, rows 5 = 5, pass-through = 1, open = 2, host seat 0', () => {
    const v: OnlineVariant = { jump: 'long', rows: 5, camps: 'open' };
    const bytes = Buffer.from(encodeSignal({ type: 'challenge', gameId: gid, variant: v, hostSeat: 0, start: [] }).payload, 'base64url');
    expect(hex(bytes.subarray(17))).toBe('010502000000' + '00');
    const pt = Buffer.from(encodeSignal({ type: 'challenge', gameId: gid, variant: { ...v, camps: 'pass-through' }, hostSeat: 1, start: [] }).payload, 'base64url');
    expect(hex(pt.subarray(17))).toBe('010501010000' + '00');
  });
});

describe('app signals: what a receiver drops (criterion 7)', () => {
  const challengeBytes = (patch: Record<number, number> = {}, extra = 0, cut = 0): string => {
    const base = unhex(`01${GID_HEX}00040001000000`); // adjacent, 4 rows, closed, seat 1, new, n = 0
    for (const [i, v] of Object.entries(patch)) base[Number(i)] = v;
    const bytes = new Uint8Array(base.length + extra - cut);
    bytes.set(base.subarray(0, bytes.length));
    return Buffer.from(bytes).toString('base64url');
  };
  const drop = { kind: 'drop' } as const;

  it('a length one byte shorter and one byte longer than the table', () => {
    expect(parseSignal(0x10, challengeBytes({}, 0, 1))).toEqual(drop);
    expect(parseSignal(0x10, challengeBytes({}, 1))).toEqual(drop);
    expect(parseSignal(0x10, challengeBytes())).toMatchObject({ kind: 'ok' });
  });

  it('every enumerated byte one above its range', () => {
    expect(parseSignal(0x10, challengeBytes({ 17: 2 }))).toEqual(drop); // jump
    expect(parseSignal(0x10, challengeBytes({ 18: 6 }))).toEqual(drop); // rows
    expect(parseSignal(0x10, challengeBytes({ 18: 3 }))).toEqual(drop); // rows below
    expect(parseSignal(0x10, challengeBytes({ 19: 3 }))).toEqual(drop); // camps
    expect(parseSignal(0x10, challengeBytes({ 20: 2 }))).toEqual(drop); // host seat
    expect(parseSignal(0x10, challengeBytes({ 21: 2 }))).toEqual(drop); // kind
    expect(parseSignal(0x12, Buffer.from(unhex(`01${GID_HEX}03`)).toString('base64url'))).toEqual(drop); // decline reason
    expect(parseSignal(0x13, Buffer.from(unhex(`01${GID_HEX}03`)).toString('base64url'))).toEqual(drop); // cancel reason
    expect(parseSignal(0x16, Buffer.from(unhex(`01${GID_HEX}040000`)).toString('base64url'))).toEqual(drop); // end kind
    expect(parseSignal(0x16, Buffer.from(unhex(`01${GID_HEX}030000`)).toString('base64url'))).toMatchObject({ kind: 'ok' }); // ON point: finished
  });

  const withMoves = (kind: number, n: number, moves: number[], patch: Record<number, number> = {}): string => {
    const packed = Buffer.from(packMoves(moves));
    const head = unhex(`01${GID_HEX}0004000100${n.toString(16).padStart(4, '0')}`);
    head[21] = kind;
    for (const [i, v] of Object.entries(patch)) head[Number(i)] = v;
    return Buffer.concat([head, packed]).toString('base64url');
  };
  const walk = (n: number): number[] => Array.from({ length: n }, (_, i) => makeMove(i % 100, (i % 100) + 1));

  it('kind new with n = 1 is dropped, kind continued with n = 0 is dropped (R5)', () => {
    expect(parseSignal(0x10, withMoves(0, 1, [makeMove(1, 2)]))).toEqual(drop);
    expect(parseSignal(0x10, withMoves(1, 0, []))).toEqual(drop);
    expect(parseSignal(0x10, withMoves(1, 1, [makeMove(1, 2)]))).toMatchObject({ kind: 'ok', signal: { start: [makeMove(1, 2)] } });
  });

  it('kind continued: n = moveLimit - 1 passes and n = moveLimit is dropped, on 4 rows (200) and on 5 rows (250)', () => {
    expect(parseSignal(0x10, withMoves(1, 199, walk(199)))).toMatchObject({ kind: 'ok' });
    expect(parseSignal(0x10, withMoves(1, 200, walk(200)))).toEqual(drop);
    expect(parseSignal(0x10, withMoves(1, 249, walk(249), { 18: 5 }))).toMatchObject({ kind: 'ok' });
    expect(parseSignal(0x10, withMoves(1, 250, walk(250), { 18: 5 }))).toEqual(drop);
    expect(parseSignal(0x10, withMoves(1, 200, walk(200), { 18: 5 }))).toMatchObject({ kind: 'ok' }); // 200 is below the limit of 5 rows
  });

  it('a continued CHALLENGE: a length one byte short or long, a cell above 120, a padding bit set are dropped', () => {
    const ok = withMoves(1, 2, [makeMove(1, 2), makeMove(120, 0)]);
    expect(parseSignal(0x10, ok)).toMatchObject({ kind: 'ok' });
    const bytes = Buffer.from(ok, 'base64url');
    expect(parseSignal(0x10, bytes.subarray(0, bytes.length - 1).toString('base64url'))).toEqual(drop);
    expect(parseSignal(0x10, Buffer.concat([bytes, Buffer.from([0])]).toString('base64url'))).toEqual(drop);
    const cell121 = Buffer.from(bytes);
    cell121.set(packMoves([makeMove(121, 2)]), 24); // 121 > 120: the first move names cell 121
    expect(parseSignal(0x10, cell121.toString('base64url'))).toEqual(drop);
    const pad = Buffer.from(bytes);
    pad[pad.length - 1]! |= 1; // the last bit of the padding
    expect(parseSignal(0x10, pad.toString('base64url'))).toEqual(drop);
  });

  it('a kind byte of 2 is dropped, also with valid moves after it (kind new = 0, continued = 1)', () => {
    expect(parseSignal(0x10, withMoves(2, 1, [makeMove(1, 2)]))).toEqual(drop);
    expect(parseSignal(0x10, withMoves(2, 0, []))).toEqual(drop);
  });

  it('the 21 bytes of the former layout are malformed', () => {
    expect(parseSignal(0x10, Buffer.from(unhex(`01${GID_HEX}00040001`)).toString('base64url'))).toEqual(drop);
  });

  it('a payload of 1,025 characters is dropped; one of 1,024 characters is not refused for its size alone', () => {
    expect(parseSignal(0x16, 'A'.repeat(1025))).toEqual(drop);
    expect(parseSignal(0x10, Buffer.from(new Uint8Array(24 + 14 * 250)).toString('base64url'))).toEqual(drop); // too long for the table, not a size error
  });

  it('version 0x02 is dropped, except that a CHALLENGE of at least 17 bytes gets an unsupported answer', () => {
    expect(parseSignal(0x11, Buffer.from(unhex(`02${GID_HEX}`)).toString('base64url'))).toEqual(drop);
    expect(parseSignal(0x10, challengeBytes({ 0: 2 }))).toEqual({ kind: 'unsupported-challenge', gameId: gid });
    // 16 bytes are too short for a game ID in bytes 1 to 16
    const short = Buffer.from(unhex(`02${GID_HEX}`).subarray(0, 16)).toString('base64url');
    expect(parseSignal(0x10, short)).toEqual(drop);
    const exact17 = Buffer.from(unhex(`02${GID_HEX}`)).toString('base64url');
    expect(parseSignal(0x10, exact17)).toEqual({ kind: 'unsupported-challenge', gameId: gid });
  });

  it('the types 0x17 to 0x1F, and a type below 0x10, are dropped', () => {
    for (let t = 0x17; t <= 0x1f; t++) expect(parseSignal(t, 'AQABAgMEBQYHCAkKCwwNDg8')).toEqual(drop);
    expect(parseSignal(0x0f, 'AQABAgMEBQYHCAkKCwwNDg8')).toEqual(drop);
  });

  it('non-canonical base64url: padding, a foreign character, spare bits, a length of 1 mod 4', () => {
    expect(parseSignal(0x11, 'AQABAgMEBQYHCAkKCwwNDg8=')).toEqual(drop);
    expect(parseSignal(0x11, 'AQABAgMEBQYHCAkKCwwNDg+')).toEqual(drop);
    expect(parseSignal(0x11, 'AQABAgMEBQYHCAkKCwwNDg9')).toEqual(drop); // spare bits of the last character are not zero
    expect(parseSignal(0x11, 'AQABAgMEBQYHCAkKCwwNDg8A')).toEqual(drop);
  });

  it('a payload of 1,025 characters is dropped, also when its bytes would parse; 1,024 are only measured by the length rule', () => {
    expect(parseSignal(0x11, 'A'.repeat(1025))).toEqual(drop);
    expect(parseSignal(0x11, 'A'.repeat(1024))).toEqual(drop); // decodes to a length that the table does not give
  });

  it('END with n one above the largest bound (250) is dropped; n = 250 parses with 438 packed bytes', () => {
    const body = (n: number, bytes: number): string => Buffer.from(Uint8Array.from([1, ...gid, 3, n >> 8, n & 255, ...new Array(bytes).fill(0)])).toString('base64url');
    expect(parseSignal(0x16, body(250, 438))).toMatchObject({ kind: 'ok' });
    expect(parseSignal(0x16, body(251, 440))).toEqual(drop);
    expect(parseSignal(0x16, body(250, 437))).toEqual(drop);
    expect(parseSignal(0x16, body(250, 439))).toEqual(drop);
    expect(body(250, 438).length).toBe(611); // "the largest valid one has 611"
  });

  it('END with a cell of 121 in a move is dropped', () => {
    const v = (121 << 7) | 0;
    const packed = [(v << 2) >> 8, (v << 2) & 255];
    const p = Buffer.from(Uint8Array.from([1, ...gid, 3, 0, 1, ...packed])).toString('base64url');
    expect(parseSignal(0x16, p)).toEqual(drop);
  });
});

describe('game messages: the vectors of the spec', () => {
  const sync: GameMessage = { type: 'sync', moves: [makeMove(1, 2), makeMove(120, 0)] };
  it('MOVE at ply 5 of 1 -> 2 is 01 03 00 05 02 01', () => {
    const m: GameMessage = { type: 'move', ply: 5, move: makeMove(1, 2) };
    expect(hex(encodeMessage(m))).toBe('010300050201');
    expect(parseMessage(unhex('010300050201'), 200)).toEqual(m);
  });
  it('SYNC of [1->2, 120->0] is 01 02 00 02 02 0B C0 00', () => {
    expect(hex(encodeMessage(sync))).toBe('01020002020bc000');
    expect(parseMessage(unhex('01020002020bc000'), 200)).toEqual(sync);
  });
  it('ACK of a history of 2 moves is 01 04 00 02', () => {
    expect(hex(encodeMessage({ type: 'ack', n: 2 }))).toBe('01040002');
    expect(parseMessage(unhex('01040002'), 200)).toEqual({ type: 'ack', n: 2 });
  });
  it('RESIGN and LEAVE at ply 7: 01 05 00 07 and 01 06 00 07', () => {
    expect(hex(encodeMessage({ type: 'resign', ply: 7 }))).toBe('01050007');
    expect(hex(encodeMessage({ type: 'leave', ply: 7 }))).toBe('01060007');
    expect(parseMessage(unhex('01050007'), 200)).toEqual({ type: 'resign', ply: 7 });
    expect(parseMessage(unhex('01060007'), 200)).toEqual({ type: 'leave', ply: 7 });
  });
  it.each([
    ['wrong-ply', 1], ['not-your-turn', 2], ['illegal-move', 3], ['conflict', 4], ['mismatch', 5], ['protocol', 6],
  ] as const)('REJECT %s is the code byte %i: 01 07 00 03 0%i', (code, byte) => {
    const m: GameMessage = { type: 'reject', ply: 3, code };
    expect(hex(encodeMessage(m))).toBe(`010700030${byte}`);
    expect(parseMessage(unhex(`010700030${byte}`), 200)).toEqual(m);
  });
  it('HELLO is 23 bytes: version, type, game ID, role, host seat, jump, rows, camps', () => {
    const m: GameMessage = { type: 'hello', gameId: gid, role: 'guest', hostSeat: 1, variant: { jump: 'long', rows: 5, camps: 'pass-through' } };
    expect(hex(encodeMessage(m))).toBe(`0101${GID_HEX}0101010501`);
    expect(encodeMessage(m)).toHaveLength(23);
    expect(parseMessage(unhex(`0101${GID_HEX}0101010501`), 200)).toEqual(m);
  });
  it('SYNC of no move is 01 02 00 00 (4 bytes)', () => {
    expect(hex(encodeMessage({ type: 'sync', moves: [] }))).toBe('01020000');
  });
});

describe('game messages: malformed input is refused (criterion 7)', () => {
  const none = null;
  it('an empty body, a body of 1,025 bytes, an unknown type, version 0x02', () => {
    expect(parseMessage(new Uint8Array(0), 200)).toBe(none);
    expect(parseMessage(new Uint8Array(1025), 250)).toBe(none);
    expect(parseMessage(unhex('01080000'), 200)).toBe(none);
    expect(parseMessage(unhex('01000000'), 200)).toBe(none);
    expect(parseMessage(unhex('02040002'), 200)).toBe(none);
  });
  it('every layout one byte shorter and one byte longer', () => {
    const good = ['0101' + GID_HEX + '0101010501', '01020000', '010300050201', '01040002', '01050007', '01060007', '010700030' + '1'];
    for (const h of good) {
      expect(parseMessage(unhex(h), 200)).not.toBe(none);
      expect(parseMessage(unhex(h.slice(0, -2)), 200)).toBe(none);
      expect(parseMessage(unhex(h + '00'), 200)).toBe(none);
    }
  });
  it('every enumerated byte one above its range', () => {
    expect(parseMessage(unhex(`0101${GID_HEX}0201000400`), 200)).toBe(none); // role 2
    expect(parseMessage(unhex(`0101${GID_HEX}0002000400`), 200)).toBe(none); // host seat 2
    expect(parseMessage(unhex(`0101${GID_HEX}0000020400`), 200)).toBe(none); // jump 2
    expect(parseMessage(unhex(`0101${GID_HEX}0000000600`), 200)).toBe(none); // rows 6
    expect(parseMessage(unhex(`0101${GID_HEX}0000000403`), 200)).toBe(none); // camps 3
    expect(parseMessage(unhex(`0101${GID_HEX}0100000400`), 200)).not.toBe(none); // ON point: all valid
    expect(parseMessage(unhex('0107000307'), 200)).toBe(none); // reject code 7
    expect(parseMessage(unhex('0107000300'), 200)).toBe(none); // reject code 0
  });
  it('a cell of 121 in MOVE (from and to), and a cell of 120 is accepted', () => {
    expect(parseMessage(unhex('010300007900'), 200)).toBe(none); // from 121
    expect(parseMessage(unhex('010300000079'), 200)).toBe(none); // to 121
    expect(parseMessage(unhex('010300007878'), 200)).toEqual({ type: 'move', ply: 0, move: makeMove(120, 120) });
  });
  it('a MOVE with a bit set above the cells (from >= 128) is refused', () => {
    expect(parseMessage(unhex('010300008001'), 200)).toBe(none);
  });
  it('n above moveLimit: SYNC and ACK, at 200 (ON point) and 201 (OFF point)', () => {
    const syncN = (n: number): Uint8Array => Uint8Array.from([1, 2, n >> 8, n & 255, ...new Array(Math.ceil((14 * n) / 8)).fill(0)]);
    expect(parseMessage(syncN(200), 200)).toMatchObject({ type: 'sync' });
    expect(parseMessage(syncN(201), 200)).toBe(none);
    expect(parseMessage(syncN(250), 250)).toMatchObject({ type: 'sync' });
    expect(parseMessage(syncN(251), 250)).toBe(none);
    expect(parseMessage(unhex('010400c8'), 200)).toEqual({ type: 'ack', n: 200 });
    expect(parseMessage(unhex('010400c9'), 200)).toBe(none);
  });
  it('a SYNC whose padding bits are not zero is refused', () => {
    expect(parseMessage(unhex('01020001000001'), 200)).toBe(none);
  });
  it('the largest valid message, a SYNC of 250 moves, has 442 bytes', () => {
    const moves = Array.from({ length: 250 }, (_, i) => makeMove(i % 121, (i + 1) % 121));
    expect(encodeMessage({ type: 'sync', moves })).toHaveLength(442);
  });
});
