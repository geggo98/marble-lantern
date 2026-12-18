/**
 * Byte layouts and strict parsers of the app signals and the game messages in their final form.
 * Source of every expected byte: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Game messages" and "The CHALLENGE" (the
 * examples there were computed with Python outside the code under test), "Part D" (bounds), criteria 5, 6, 10 and 16 (the codec part), and
 * for the vectors that the spec does not list: a Python packer written from "Terms" and the P5 spec, "Packed moves" (marked "Python").
 * Contribution: `encodeSignal`, `parseSignal`, `encodeMessage`, `parseMessage`.
 */
import { describe, expect, it } from 'vitest';
import { makeMove } from '../../engines/engine';
import { packMoves } from '../../game/move-codec';
import { encodeMessage, encodeSignal, MAX_SIGNAL_PAYLOAD_CHARS, parseMessage, parseSignal } from './codec';
import type { AppSignal, GameMessage, OnlineVariant } from './types';

const gid = Uint8Array.from({ length: 16 }, (_, i) => i); // 00 01 ... 0F
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h: string): Uint8Array => Uint8Array.from(h.replaceAll(' ', '').match(/../g)!.map((x) => parseInt(x, 16)));
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64url');
const GID_HEX = '000102030405060708090a0b0c0d0e0f';
const closed4: OnlineVariant = { jump: 'adjacent', rows: 4, camps: 'closed' };
const drop = { kind: 'drop' } as const;
const none = null;

describe('app signals: the CHALLENGE examples of the spec (criterion 16, codec part)', () => {
  // spec, "The CHALLENGE", Examples: game ID 00 01 ... 0F, adjacent jumps, 4 rows, closed corners, a new game
  const TWO = 'AQABAgMEBQYHCAkKCwwNDg8ABAACAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const PERSON = 'AQABAgMEBQYHCAkKCwwNDg8ABAADAAEBqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqoAAAAA';
  const AI = 'AQABAgMEBQYHCAkKCwwNDg8ABAADAAECAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAAA';

  it('two players, host seat 1, the receiver on seat 0', () => {
    const sig: AppSignal = { type: 'challenge', gameId: gid, variant: closed4, players: 2, hostSeat: 1, yourSeat: 0, third: { kind: 'none' }, start: [] };
    expect(encodeSignal(sig)).toEqual({ type: 0x10, payload: TWO });
    expect(parseSignal(0x10, TWO)).toEqual({ kind: 'ok', signal: sig });
  });

  it('three players, host seat 0, the receiver on seat 1, a person on seat 2 whose fingerprint is 32 bytes AA', () => {
    const sig: AppSignal = {
      type: 'challenge', gameId: gid, variant: closed4, players: 3, hostSeat: 0, yourSeat: 1, third: { kind: 'person', fingerprint: new Uint8Array(32).fill(0xaa) }, start: [],
    };
    expect(encodeSignal(sig)).toEqual({ type: 0x10, payload: PERSON });
    expect(parseSignal(0x10, PERSON)).toEqual({ kind: 'ok', signal: sig });
  });

  it('three players, host seat 0, the receiver on seat 1, the AI on seat 2 at strength 3', () => {
    const sig: AppSignal = { type: 'challenge', gameId: gid, variant: closed4, players: 3, hostSeat: 0, yourSeat: 1, third: { kind: 'ai', strength: 3 }, start: [] };
    expect(encodeSignal(sig)).toEqual({ type: 0x10, payload: AI });
    expect(parseSignal(0x10, AI)).toEqual({ kind: 'ok', signal: sig });
  });

  it('a continued two-player CHALLENGE with [1->2, 120->0] (Python): 60 + 4 bytes', () => {
    // Python: bytes 01 | 00..0F | 00 04 00 | 02 00 01 00 | 32 x 00 | 00 | 01 | 00 02 | 02 0B C0 00
    const expected = 'AQABAgMEBQYHCAkKCwwNDg8ABAACAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQACAgvAAA';
    const start = [makeMove(1, 2), makeMove(120, 0)];
    const sig: AppSignal = { type: 'challenge', gameId: gid, variant: closed4, players: 2, hostSeat: 0, yourSeat: 1, third: { kind: 'none' }, start };
    expect(encodeSignal(sig)).toEqual({ type: 0x10, payload: expected });
    expect(parseSignal(0x10, expected)).toEqual({ kind: 'ok', signal: sig });
  });

  it('long jumps, 5 rows, open corners and the AI at strength 4 (Python): the variant bytes are 01 05 02', () => {
    const expected = 'AQABAgMEBQYHCAkKCwwNDg8BBQIDAAECAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAA';
    const sig: AppSignal = {
      type: 'challenge', gameId: gid, variant: { jump: 'long', rows: 5, camps: 'open' }, players: 3, hostSeat: 0, yourSeat: 1, third: { kind: 'ai', strength: 4 }, start: [],
    };
    expect(encodeSignal(sig)).toEqual({ type: 0x10, payload: expected });
    expect(parseSignal(0x10, expected)).toEqual({ kind: 'ok', signal: sig });
    // the middle camp rule is a byte of its own: pass-through is 01
    const pt = Buffer.from(encodeSignal({ ...sig, variant: { jump: 'long', rows: 5, camps: 'pass-through' } }).payload, 'base64url');
    expect(hex(pt.subarray(17, 20))).toBe('010501');
  });
});

describe('app signals: the other vectors', () => {
  it('ACCEPT is the game ID after the version (type 0x11), RETRY the same (type 0x15)', () => {
    expect(encodeSignal({ type: 'accept', gameId: gid })).toEqual({ type: 0x11, payload: 'AQABAgMEBQYHCAkKCwwNDg8' });
    expect(parseSignal(0x11, 'AQABAgMEBQYHCAkKCwwNDg8')).toEqual({ kind: 'ok', signal: { type: 'accept', gameId: gid } });
    expect(encodeSignal({ type: 'retry', gameId: gid })).toEqual({ type: 0x15, payload: 'AQABAgMEBQYHCAkKCwwNDg8' });
  });

  it('START carries the session ID after the game ID (type 0x14)', () => {
    const sid = Uint8Array.from({ length: 16 }, (_, i) => 100 + i);
    const expected = 'AQABAgMEBQYHCAkKCwwNDg9kZWZnaGlqa2xtbm9wcXJz'; // Python: base64url(01 || 00..0F || 64..73)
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
    const payload = b64(unhex(`01${GID_HEX}0${byte}`));
    expect(encodeSignal({ ...partial, gameId: gid } as never)).toEqual({ type, payload });
    expect(parseSignal(type, payload)).toEqual({ kind: 'ok', signal: { ...partial, gameId: gid } });
  });

  it('END resigned by seat 1 with [1->2, 120->0] and the levels none, ai (Python): 21 + 4 + 1 bytes', () => {
    const expected = 'AQABAgMEBQYHCAkKCwwNDg8AAQACAgvAACA';
    const moves = [makeMove(1, 2), makeMove(120, 0)];
    const sig: AppSignal = { type: 'end', gameId: gid, kind: 'resigned', by: 1, moves, levels: [0, 2] };
    expect(encodeSignal(sig)).toEqual({ type: 0x16, payload: expected });
    expect(parseSignal(0x16, expected)).toEqual({ kind: 'ok', signal: sig });
  });

  it('END finished carries by = 0xFF, and the levels not recorded (3) and targets (1) (Python)', () => {
    const expected = 'AQABAgMEBQYHCAkKCwwNDg8D_wACAgvAANA';
    const moves = [makeMove(1, 2), makeMove(120, 0)];
    const sig: AppSignal = { type: 'end', gameId: gid, kind: 'finished', by: 0xff, moves, levels: [3, 1] };
    expect(encodeSignal(sig)).toEqual({ type: 0x16, payload: expected });
    expect(parseSignal(0x16, expected)).toEqual({ kind: 'ok', signal: sig });
  });

  // Help spec, "END kind `undone`", Example (computed by hand on 2026-12-18 outside the code under test): game ID 00..0F, seat 1 took back, the history after the
  // take-back is [1->2] without help: 01 00 01 .. 0F 04 01 00 01 02 08 00, 24 bytes. Criterion 51.
  it('END undone of the spec example is its 24 bytes and parses back; 0x05 is malformed and so is each length one byte off (criterion 51)', () => {
    const bytes = unhex('01 000102030405060708090a0b0c0d0e0f 04 01 0001 0208 00');
    const sig: AppSignal = { type: 'end', gameId: gid, kind: 'undone', by: 1, moves: [makeMove(1, 2)], levels: [0] };
    expect(bytes).toHaveLength(24);
    expect(encodeSignal(sig)).toEqual({ type: 0x16, payload: b64(bytes) });
    expect(parseSignal(0x16, b64(bytes))).toEqual({ kind: 'ok', signal: sig });
    expect(parseSignal(0x16, b64(Uint8Array.from([...bytes.subarray(0, 17), 5, ...bytes.subarray(18)])))).toEqual(drop);
    expect(parseSignal(0x16, b64(bytes.subarray(0, 23)))).toEqual(drop);
    expect(parseSignal(0x16, b64(Uint8Array.from([...bytes, 0])))).toEqual(drop);
  });

  it('END desync of no move is 21 bytes (Python)', () => {
    const expected = 'AQABAgMEBQYHCAkKCwwNDg8CAAAA';
    expect(encodeSignal({ type: 'end', gameId: gid, kind: 'desync', by: 0, moves: [], levels: [] })).toEqual({ type: 0x16, payload: expected });
    expect(parseSignal(0x16, expected)).toMatchObject({ kind: 'ok', signal: { kind: 'desync', by: 0 } });
  });
});

describe('app signals: what a receiver drops (criteria 6, 10 and 16)', () => {
  // The new CHALLENGE: 0 version, 1-16 game ID, 17 jump, 18 rows, 19 camps, 20 players, 21 host seat, 22 your seat, 23 third seat,
  // 24-55 co-guest, 56 AI strength, 57 kind, 58-59 n, 60.. packed moves.
  const base = (): Uint8Array => unhex(`01${GID_HEX}000400 02 01 00 00 ${'00'.repeat(32)} 00 00 0000`);
  const challenge = (patch: Record<number, number> = {}, extra = 0, cut = 0): string => {
    const bytes = base();
    for (const [i, v] of Object.entries(patch)) bytes[Number(i)] = v;
    const out = new Uint8Array(bytes.length + extra - cut);
    out.set(bytes.subarray(0, out.length));
    return b64(out);
  };
  const three = { 20: 3, 21: 0, 22: 1, 23: 2 }; // three players, host 0, receiver 1, the AI on seat 2

  it('the base layout has 60 bytes and parses; one byte shorter and one byte longer are dropped', () => {
    expect(base()).toHaveLength(60);
    expect(parseSignal(0x10, challenge())).toMatchObject({ kind: 'ok' });
    expect(parseSignal(0x10, challenge({}, 0, 1))).toEqual(drop);
    expect(parseSignal(0x10, challenge({}, 1))).toEqual(drop);
  });

  it('the 24 bytes of the layout before this spec are malformed', () => {
    expect(parseSignal(0x10, b64(unhex(`01${GID_HEX}00040001000000`)))).toEqual(drop);
  });

  it('every enumerated byte one above its range', () => {
    expect(parseSignal(0x10, challenge({ 17: 2 }))).toEqual(drop); // jump
    expect(parseSignal(0x10, challenge({ 18: 6 }))).toEqual(drop); // rows above
    expect(parseSignal(0x10, challenge({ 18: 3 }))).toEqual(drop); // rows below
    expect(parseSignal(0x10, challenge({ 19: 3 }))).toEqual(drop); // camps
    expect(parseSignal(0x10, challenge({ 57: 2 }))).toEqual(drop); // kind
    expect(parseSignal(0x10, challenge({ 20: 4 }))).toEqual(drop); // players 4
    expect(parseSignal(0x10, challenge({ 20: 1 }))).toEqual(drop); // players 1
    expect(parseSignal(0x10, challenge({ 20: 0 }))).toEqual(drop); // players 0
    expect(parseSignal(0x10, challenge({ ...three, 23: 3 }))).toEqual(drop); // third seat 3
  });

  it('the seats: below the player count, the host seat differs from the receiver seat', () => {
    expect(parseSignal(0x10, challenge({ 21: 2 }))).toEqual(drop); // host seat 2 in a game of two
    expect(parseSignal(0x10, challenge({ 22: 2 }))).toEqual(drop); // receiver seat 2 in a game of two
    expect(parseSignal(0x10, challenge({ 21: 0, 22: 0 }))).toEqual(drop); // host seat equals the receiver's seat
    expect(parseSignal(0x10, challenge({ 21: 1, 22: 1 }))).toEqual(drop);
    expect(parseSignal(0x10, challenge({ ...three, 21: 3 }))).toEqual(drop); // host seat 3 in a game of three
    expect(parseSignal(0x10, challenge({ ...three, 22: 3 }))).toEqual(drop);
    expect(parseSignal(0x10, challenge({ ...three, 21: 2, 22: 2 }))).toEqual(drop);
    expect(parseSignal(0x10, challenge({ ...three, 21: 2, 22: 0 }))).toMatchObject({ kind: 'ok', signal: { hostSeat: 2, yourSeat: 0 } }); // ON point
  });

  it('third seat: none in a game of two, never none in a game of three', () => {
    expect(parseSignal(0x10, challenge({ 23: 1 }))).toEqual(drop); // a person in a game of two
    expect(parseSignal(0x10, challenge({ 23: 2 }))).toEqual(drop); // the AI in a game of two
    expect(parseSignal(0x10, challenge({ ...three, 23: 0 }))).toEqual(drop); // third seat 0x00 with three players
    expect(parseSignal(0x10, challenge({ ...three, 23: 1 }))).toMatchObject({ kind: 'ok' });
    expect(parseSignal(0x10, challenge({ ...three }))).toMatchObject({ kind: 'ok' });
  });

  it('co-guest bytes: all zero unless the third seat is a person', () => {
    expect(parseSignal(0x10, challenge({ 24: 1 }))).toEqual(drop); // a game of two
    expect(parseSignal(0x10, challenge({ 55: 1 }))).toEqual(drop); // last byte
    expect(parseSignal(0x10, challenge({ ...three, 24: 0xaa }))).toEqual(drop); // third seat 0x02 with co-guest bytes
    expect(parseSignal(0x10, challenge({ ...three, 55: 1 }))).toEqual(drop);
    expect(parseSignal(0x10, challenge({ ...three, 23: 1, 24: 0xaa }))).toMatchObject({ kind: 'ok' });
  });

  it('AI strength: 0 to 4 for the AI seat, 0 otherwise', () => {
    expect(parseSignal(0x10, challenge({ ...three, 56: 4 }))).toMatchObject({ kind: 'ok', signal: { third: { kind: 'ai', strength: 4 } } }); // ON point
    expect(parseSignal(0x10, challenge({ ...three, 56: 5 }))).toEqual(drop); // AI strength 5
    expect(parseSignal(0x10, challenge({ 56: 1 }))).toEqual(drop); // a game of two
    expect(parseSignal(0x10, challenge({ ...three, 23: 1, 56: 1 }))).toEqual(drop); // a person with a strength
  });

  const withMoves = (kind: number, n: number, moves: number[], patch: Record<number, number> = {}): string => {
    const bytes = base();
    bytes[57] = kind;
    bytes[58] = n >> 8;
    bytes[59] = n & 255;
    for (const [i, v] of Object.entries(patch)) bytes[Number(i)] = v;
    return b64(Uint8Array.from([...bytes, ...packMoves(moves)]));
  };
  const walk = (n: number): number[] => Array.from({ length: n }, (_, i) => makeMove(i % 100, (i % 100) + 1));

  it('kind new with n = 1 is dropped, kind continued with n = 0 is dropped (R5)', () => {
    expect(parseSignal(0x10, withMoves(0, 1, [makeMove(1, 2)]))).toEqual(drop);
    expect(parseSignal(0x10, withMoves(1, 0, []))).toEqual(drop);
    expect(parseSignal(0x10, withMoves(1, 1, [makeMove(1, 2)]))).toMatchObject({ kind: 'ok', signal: { start: [makeMove(1, 2)] } });
  });

  it('continued, two players: n = moveLimit - 1 passes and n = moveLimit is dropped (200 on 4 rows, 250 on 5 rows)', () => {
    expect(parseSignal(0x10, withMoves(1, 199, walk(199)))).toMatchObject({ kind: 'ok' });
    expect(parseSignal(0x10, withMoves(1, 200, walk(200)))).toEqual(drop);
    expect(parseSignal(0x10, withMoves(1, 249, walk(249), { 18: 5 }))).toMatchObject({ kind: 'ok' });
    expect(parseSignal(0x10, withMoves(1, 250, walk(250), { 18: 5 }))).toEqual(drop);
    expect(parseSignal(0x10, withMoves(1, 200, walk(200), { 18: 5 }))).toMatchObject({ kind: 'ok' }); // 200 is below the limit of 5 rows
  });

  it('continued, three players: n = 299 passes and n = 300 is dropped on 4 rows; 374 passes and 375 is dropped on 5 rows (criterion 16)', () => {
    expect(parseSignal(0x10, withMoves(1, 299, walk(299), three))).toMatchObject({ kind: 'ok' });
    expect(parseSignal(0x10, withMoves(1, 300, walk(300), three))).toEqual(drop);
    expect(parseSignal(0x10, withMoves(1, 374, walk(374), { ...three, 18: 5 }))).toMatchObject({ kind: 'ok' });
    expect(parseSignal(0x10, withMoves(1, 375, walk(375), { ...three, 18: 5 }))).toEqual(drop);
  });

  it('the largest CHALLENGE, three players on 5 rows with 374 moves, has 715 bytes and 954 characters', () => {
    const p = withMoves(1, 374, walk(374), { ...three, 18: 5 });
    expect(Buffer.from(p, 'base64url')).toHaveLength(715);
    expect(p).toHaveLength(954);
  });

  it('a continued CHALLENGE: a length one byte short or long, a cell above 120, a padding bit set are dropped', () => {
    const ok = withMoves(1, 2, [makeMove(1, 2), makeMove(120, 0)]);
    expect(parseSignal(0x10, ok)).toMatchObject({ kind: 'ok' });
    const bytes = Buffer.from(ok, 'base64url');
    expect(parseSignal(0x10, b64(bytes.subarray(0, bytes.length - 1)))).toEqual(drop);
    expect(parseSignal(0x10, b64(Buffer.concat([bytes, Buffer.from([0])])))).toEqual(drop);
    const cell121 = Buffer.from(bytes);
    cell121.set(packMoves([makeMove(121, 2)]), 60);
    expect(parseSignal(0x10, b64(cell121))).toEqual(drop);
    const pad = Buffer.from(bytes);
    pad[pad.length - 1]! |= 1;
    expect(parseSignal(0x10, b64(pad))).toEqual(drop);
  });

  it('decline and cancel reasons one above their range, retry and accept one byte too long', () => {
    expect(parseSignal(0x12, b64(unhex(`01${GID_HEX}03`)))).toEqual(drop);
    expect(parseSignal(0x13, b64(unhex(`01${GID_HEX}03`)))).toEqual(drop);
    expect(parseSignal(0x11, b64(unhex(`01${GID_HEX}00`)))).toEqual(drop);
    expect(parseSignal(0x15, b64(unhex(`01${GID_HEX}00`)))).toEqual(drop);
  });

  it('version 0x02 is dropped, except that a CHALLENGE of at least 17 bytes gets an unsupported answer', () => {
    expect(parseSignal(0x11, b64(unhex(`02${GID_HEX}`)))).toEqual(drop);
    expect(parseSignal(0x10, challenge({ 0: 2 }))).toEqual({ kind: 'unsupported-challenge', gameId: gid });
    expect(parseSignal(0x10, b64(unhex(`02${GID_HEX}`).subarray(0, 16)))).toEqual(drop);
    expect(parseSignal(0x10, b64(unhex(`02${GID_HEX}`)))).toEqual({ kind: 'unsupported-challenge', gameId: gid });
  });

  it('the types 0x17 to 0x1F, and a type below 0x10, are dropped', () => {
    for (let t = 0x17; t <= 0x1f; t++) expect(parseSignal(t, 'AQABAgMEBQYHCAkKCwwNDg8')).toEqual(drop);
    expect(parseSignal(0x0f, 'AQABAgMEBQYHCAkKCwwNDg8')).toEqual(drop);
  });

  it('non-canonical base64url: padding, a foreign character, spare bits, a length of 1 mod 4', () => {
    expect(parseSignal(0x11, 'AQABAgMEBQYHCAkKCwwNDg8=')).toEqual(drop);
    expect(parseSignal(0x11, 'AQABAgMEBQYHCAkKCwwNDg+')).toEqual(drop);
    expect(parseSignal(0x11, 'AQABAgMEBQYHCAkKCwwNDg9')).toEqual(drop);
    expect(parseSignal(0x11, 'AQABAgMEBQYHCAkKCwwNDg8A')).toEqual(drop);
  });

  // ---- END ----
  const end = (kind: number, by: number, n: number, moveBytes: number, levelBytes: number): string =>
    b64(Uint8Array.from([1, ...gid, kind, by, n >> 8, n & 255, ...new Array(moveBytes + levelBytes).fill(0)]));

  // Requirement changed on 2026-12-18 (help spec, "END kind `undone`": "A kind above `0x04` is malformed"): the kinds end at 0x04 `undone`, so 0x05 is the first malformed one.
  it('END: the end kind one above its range (5) is dropped, and undone (4) is the ON point', () => {
    expect(parseSignal(0x16, end(5, 1, 0, 0, 0))).toEqual(drop);
    expect(parseSignal(0x16, end(4, 1, 0, 0, 0))).toMatchObject({ kind: 'ok', signal: { kind: 'undone', by: 1 } });
    expect(parseSignal(0x16, end(3, 0xff, 0, 0, 0))).toMatchObject({ kind: 'ok' });
  });

  it('END by: a seat 0 to 2, or 0xFF with finished; 0xFF with another kind is dropped; 3 is dropped', () => {
    for (const by of [0, 1, 2]) expect(parseSignal(0x16, end(0, by, 0, 0, 0))).toMatchObject({ kind: 'ok', signal: { by } });
    expect(parseSignal(0x16, end(0, 3, 0, 0, 0))).toEqual(drop); // by 0x03
    expect(parseSignal(0x16, end(0, 0xfe, 0, 0, 0))).toEqual(drop);
    expect(parseSignal(0x16, end(0, 0xff, 0, 0, 0))).toEqual(drop); // 0xFF with resigned
    expect(parseSignal(0x16, end(1, 0xff, 0, 0, 0))).toEqual(drop); // with left
    expect(parseSignal(0x16, end(2, 0xff, 0, 0, 0))).toEqual(drop); // with desync
    expect(parseSignal(0x16, end(3, 0xff, 0, 0, 0))).toMatchObject({ kind: 'ok', signal: { by: 0xff } });
    expect(parseSignal(0x16, end(4, 0xff, 0, 0, 0))).toEqual(drop); // 0xFF with undone (help spec, Part G, receiver rule 1)
  });

  it('END of 375 moves with by and levels has 772 bytes and 1,030 characters and is accepted (criterion 10)', () => {
    const p = end(3, 0xff, 375, 657, 94);
    expect(Buffer.from(p, 'base64url')).toHaveLength(772);
    expect(p).toHaveLength(1030);
    expect(parseSignal(0x16, p)).toMatchObject({ kind: 'ok' });
  });

  it('END n = 376 is dropped, and the lengths one byte off the table are dropped', () => {
    expect(parseSignal(0x16, end(3, 0xff, 376, 658, 94))).toEqual(drop);
    expect(parseSignal(0x16, end(3, 0xff, 375, 656, 94))).toEqual(drop);
    expect(parseSignal(0x16, end(3, 0xff, 375, 657, 93))).toEqual(drop);
    expect(parseSignal(0x16, end(3, 0xff, 375, 658, 94))).toEqual(drop);
    expect(parseSignal(0x16, end(3, 0xff, 375, 657, 95))).toEqual(drop);
  });

  it('END with a cell of 121 in a move, or a set padding bit after the levels, is dropped', () => {
    const v = 121 << 7;
    const packed = [(v << 2) >> 8, (v << 2) & 255];
    expect(parseSignal(0x16, b64(Uint8Array.from([1, ...gid, 3, 0xff, 0, 1, ...packed, 0])))).toEqual(drop);
    const okMoves = [...packMoves([makeMove(1, 2)])];
    expect(parseSignal(0x16, b64(Uint8Array.from([1, ...gid, 3, 0xff, 0, 1, ...okMoves, 0b01000000])))).toMatchObject({ kind: 'ok' }); // level 1 of the first move
    expect(parseSignal(0x16, b64(Uint8Array.from([1, ...gid, 3, 0xff, 0, 1, ...okMoves, 0b00000001])))).toEqual(drop); // a padding bit
  });

  it('the payload bound is 2,048 characters (criterion 10): an END of 1,030 characters passes, 2,049 characters are dropped', () => {
    expect(MAX_SIGNAL_PAYLOAD_CHARS).toBe(2_048);
    expect(parseSignal(0x16, 'A'.repeat(2049))).toEqual(drop);
    expect(parseSignal(0x11, 'A'.repeat(2048))).toEqual(drop); // decodes to a length that no table gives
  });
});

describe('game messages: the vectors of the spec (criterion 5)', () => {
  it('MOVE at ply 5 of 1 -> 2 made with AI help is 01 03 00 05 02 01 02', () => {
    const m: GameMessage = { type: 'move', ply: 5, move: makeMove(1, 2), help: 2 };
    expect(hex(encodeMessage(m))).toBe('01030005020102');
    expect(parseMessage(unhex('01030005020102'), 200)).toEqual(m);
  });

  it('HELP with the level ai is 01 08 02', () => {
    expect(hex(encodeMessage({ type: 'help', help: 2 }))).toBe('010802');
    expect(parseMessage(unhex('010802'), 200)).toEqual({ type: 'help', help: 2 });
  });

  it('SYNC of [1 to 2 with no help, 120 to 0 with AI help] is 01 02 00 02 02 0B C0 00 20', () => {
    const m: GameMessage = { type: 'sync', moves: [makeMove(1, 2), makeMove(120, 0)], levels: [0, 2] };
    expect(hex(encodeMessage(m))).toBe('01020002020bc00020');
    expect(parseMessage(unhex('01020002020bc00020'), 200)).toEqual(m);
  });

  it('HELLO from the guest on seat 1, three players, host on seat 0, AI seat 2, adjacent jumps, 4 rows, closed corners, level targets', () => {
    const wire = `0101${GID_HEX}03010002000400` + '01';
    expect(wire).toBe('0101000102030405060708090a0b0c0d0e0f0301000200040001'); // the spec's example: ... 0F 03 01 00 02 00 04 00 01
    const m: GameMessage = { type: 'hello', gameId: gid, players: 3, seat: 1, hostSeat: 0, aiSeat: 2, variant: closed4, help: 1 };
    expect(hex(encodeMessage(m))).toBe(wire);
    expect(encodeMessage(m)).toHaveLength(26);
    expect(parseMessage(unhex(wire), 375)).toEqual(m);
  });

  it('HELLO of two players: the AI seat is 0xFF (Python)', () => {
    const wire = `0101${GID_HEX}020100ff00040000`;
    const m: GameMessage = { type: 'hello', gameId: gid, players: 2, seat: 1, hostSeat: 0, aiSeat: 0xff, variant: closed4, help: 0 };
    expect(hex(encodeMessage(m))).toBe(wire);
    expect(parseMessage(unhex(wire), 200)).toEqual(m);
  });

  it('SYNC of five moves with the levels none, targets, ai, ai, targets (Python): the levels pack as 1A 40', () => {
    const wire = '010200050208082020808202081a40';
    const m: GameMessage = { type: 'sync', moves: new Array(5).fill(makeMove(1, 2)), levels: [0, 1, 2, 2, 1] };
    expect(hex(encodeMessage(m))).toBe(wire);
    expect(parseMessage(unhex(wire), 200)).toEqual(m);
  });

  it('LINKED is 01 09', () => {
    expect(hex(encodeMessage({ type: 'linked' }))).toBe('0109');
    expect(parseMessage(unhex('0109'), 200)).toEqual({ type: 'linked' });
  });

  it('ACK of a history of 2 moves is 01 04 00 02; RESIGN and LEAVE at ply 7 are 01 05 00 07 and 01 06 00 07', () => {
    expect(hex(encodeMessage({ type: 'ack', n: 2 }))).toBe('01040002');
    expect(parseMessage(unhex('01040002'), 200)).toEqual({ type: 'ack', n: 2 });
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

  it('SYNC of no move is 01 02 00 00 (4 bytes)', () => {
    expect(hex(encodeMessage({ type: 'sync', moves: [], levels: [] }))).toBe('01020000');
  });
});

describe('game messages: malformed input is refused (criterion 6)', () => {
  it('an empty body, a body of 1,025 bytes, an unknown type (0x00, 0x0A), version 0x02', () => {
    expect(parseMessage(new Uint8Array(0), 200)).toBe(none);
    expect(parseMessage(new Uint8Array(1025), 250)).toBe(none);
    expect(parseMessage(unhex('010a0000'), 200)).toBe(none);
    expect(parseMessage(unhex('01000000'), 200)).toBe(none);
    expect(parseMessage(unhex('02040002'), 200)).toBe(none);
  });

  it('every layout one byte shorter and one byte longer', () => {
    const good = [
      `0101${GID_HEX}020100ff00040000`, '01020000', '01030005020102', '01040002', '01050007', '01060007', '0107000301', '010802', '0109',
    ];
    for (const h of good) {
      expect(parseMessage(unhex(h), 200)).not.toBe(none);
      expect(parseMessage(unhex(h.slice(0, -2)), 200)).toBe(none);
      expect(parseMessage(unhex(h + '00'), 200)).toBe(none);
    }
  });

  it('a help byte of 0x03 is refused in MOVE, HELP and HELLO; 0x02 is the ON point', () => {
    expect(parseMessage(unhex('01030005020103'), 200)).toBe(none);
    expect(parseMessage(unhex('01030005020102'), 200)).not.toBe(none);
    expect(parseMessage(unhex('010803'), 200)).toBe(none);
    expect(parseMessage(unhex('010802'), 200)).not.toBe(none);
    expect(parseMessage(unhex(`0101${GID_HEX}020100ff00040003`), 200)).toBe(none);
    expect(parseMessage(unhex(`0101${GID_HEX}020100ff00040002`), 200)).not.toBe(none);
  });

  it('SYNC: a level 0x03 at the start ply is refused while one at start ply - 1 passes (criterion 6)', () => {
    const syncOf = (levelsByte: number): Uint8Array => unhex(`01020002020bc000${levelsByte.toString(16).padStart(2, '0')}`);
    expect(parseMessage(syncOf(0b11110000), 200, 1)).toBe(none); // levels 3, 3; start ply 1: the second sits at the start ply
    expect(parseMessage(syncOf(0b11000000), 200, 1)).toMatchObject({ type: 'sync', levels: [3, 0] }); // a 3 below the start ply passes
    expect(parseMessage(syncOf(0b11110000), 200, 2)).toMatchObject({ type: 'sync', levels: [3, 3] }); // both below start ply 2
    expect(parseMessage(syncOf(0b11000000), 200, 0)).toBe(none); // start ply 0: a 3 at ply 0
    expect(parseMessage(syncOf(0b00110000), 200, 0)).toBe(none);
    expect(parseMessage(syncOf(0b00100000), 200, 0)).toMatchObject({ type: 'sync', levels: [0, 2] });
  });

  it('SYNC: a padding bit after the levels that is set is refused, as is a padding bit after the moves', () => {
    expect(parseMessage(unhex('01020002020bc00021'), 200)).toBe(none); // 0x21: a padding bit of the levels
    expect(parseMessage(unhex('01020002020bc00020'), 200)).not.toBe(none);
    expect(parseMessage(unhex('01020002020bc00120'), 200)).toBe(none); // a padding bit after the moves
  });

  const helloOf = (patch: Record<number, string>): Uint8Array => {
    const b = [...unhex(`0101${GID_HEX}0301000200040000`)];
    for (const [i, v] of Object.entries(patch)) b[Number(i)] = parseInt(v, 16);
    return Uint8Array.from(b);
  };
  // 18 players, 19 sender's seat, 20 host seat, 21 AI seat, 22 jump, 23 rows, 24 camps, 25 help

  it('HELLO: the player count is 2 or 3', () => {
    expect(parseMessage(helloOf({ 18: '04' }), 200)).toBe(none);
    expect(parseMessage(helloOf({ 18: '01' }), 200)).toBe(none);
    expect(parseMessage(helloOf({ 18: '00' }), 200)).toBe(none);
    expect(parseMessage(helloOf({}), 375)).not.toBe(none);
  });

  it('HELLO: the sender seat and the host seat are below the player count', () => {
    expect(parseMessage(helloOf({ 19: '03' }), 375)).toBe(none);
    expect(parseMessage(helloOf({ 20: '03' }), 375)).toBe(none);
    expect(parseMessage(helloOf({ 18: '02', 21: 'ff', 19: '02' }), 200)).toBe(none); // seat 2 in a game of two
    expect(parseMessage(helloOf({ 18: '02', 21: 'ff', 20: '02' }), 200)).toBe(none);
    expect(parseMessage(helloOf({ 18: '02', 21: 'ff', 19: '01' }), 200)).not.toBe(none);
  });

  it('HELLO: the AI seat is 0xFF or below the player count, and 0xFF in a game of two (criterion 6)', () => {
    expect(parseMessage(helloOf({ 18: '02', 21: 'ff' }), 200)).not.toBe(none); // two players, AI seat 0xFF passes
    expect(parseMessage(helloOf({ 18: '02', 21: '02' }), 200)).toBe(none); // two players, AI seat 0x02 refused
    expect(parseMessage(helloOf({ 18: '02', 21: '00' }), 200)).toBe(none);
    expect(parseMessage(helloOf({ 21: '03' }), 375)).toBe(none); // three players, AI seat 0x03
    expect(parseMessage(helloOf({ 21: 'fe' }), 375)).toBe(none);
    expect(parseMessage(helloOf({ 21: 'ff' }), 375)).not.toBe(none);
    expect(parseMessage(helloOf({ 21: '02' }), 375)).not.toBe(none);
  });

  it('HELLO: no AI seat in a game of two, also when the sender seat is the host seat (the host\'s own HELLO)', () => {
    // seat 0 is the host seat; the AI seat 1 differs from both, so only the player count refuses it
    expect(parseMessage(helloOf({ 18: '02', 19: '00', 20: '00', 21: '01' }), 200)).toBe(none);
    expect(parseMessage(helloOf({ 18: '02', 19: '00', 20: '00', 21: 'ff' }), 200)).not.toBe(none);
  });

  it('HELLO: a non-0xFF AI seat equals neither the sender seat nor the host seat', () => {
    expect(parseMessage(helloOf({ 19: '02', 20: '00', 21: '02' }), 375)).toBe(none); // AI seat equals the sender's seat
    expect(parseMessage(helloOf({ 19: '01', 20: '02', 21: '02' }), 375)).toBe(none); // AI seat equals the host seat
    expect(parseMessage(helloOf({ 19: '01', 20: '00', 21: '02' }), 375)).not.toBe(none);
  });

  it('HELLO: the enumerated variant bytes one above their range', () => {
    expect(parseMessage(helloOf({ 22: '02' }), 375)).toBe(none);
    expect(parseMessage(helloOf({ 23: '06' }), 375)).toBe(none);
    expect(parseMessage(helloOf({ 23: '03' }), 375)).toBe(none);
    expect(parseMessage(helloOf({ 24: '03' }), 375)).toBe(none);
    expect(parseMessage(helloOf({ 22: '01', 23: '05', 24: '02' }), 375)).not.toBe(none);
  });

  it('REJECT: the code one above its range (7) and zero are refused', () => {
    expect(parseMessage(unhex('0107000307'), 200)).toBe(none);
    expect(parseMessage(unhex('0107000300'), 200)).toBe(none);
  });

  it('a cell of 121 in MOVE (from and to) is refused, a cell of 120 is accepted, and a bit above the cells is refused', () => {
    expect(parseMessage(unhex('01030000790000'), 200)).toBe(none);
    expect(parseMessage(unhex('01030000007900'), 200)).toBe(none);
    expect(parseMessage(unhex('01030000787800'), 200)).toEqual({ type: 'move', ply: 0, move: makeMove(120, 120), help: 0 });
    expect(parseMessage(unhex('01030000800100'), 200)).toBe(none);
  });

  it('n above moveLimit: SYNC and ACK, at 200 (ON point) and 201 (OFF point)', () => {
    const syncN = (n: number): Uint8Array => Uint8Array.from([1, 2, n >> 8, n & 255, ...new Array(Math.ceil((14 * n) / 8) + Math.ceil(n / 4)).fill(0)]);
    expect(parseMessage(syncN(200), 200)).toMatchObject({ type: 'sync' });
    expect(parseMessage(syncN(201), 200)).toBe(none);
    expect(parseMessage(syncN(375), 375)).toMatchObject({ type: 'sync' });
    expect(parseMessage(syncN(376), 375)).toBe(none);
    expect(parseMessage(unhex('010400c8'), 200)).toEqual({ type: 'ack', n: 200 });
    expect(parseMessage(unhex('010400c9'), 200)).toBe(none);
  });

  it('the largest valid message, a SYNC of 375 moves with levels, has 755 bytes (spec, Part D)', () => {
    const moves = Array.from({ length: 375 }, (_, i) => makeMove(i % 121, (i + 1) % 121));
    const wire = encodeMessage({ type: 'sync', moves, levels: new Array(375).fill(2) });
    expect(wire).toHaveLength(755);
    expect(parseMessage(wire, 375)).toMatchObject({ type: 'sync' });
  });
});
