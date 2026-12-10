/**
 * The pure decisions of a game: the merge of histories, the phase table of a session, the answer to a MOVE, and the ply of RESIGN and LEAVE
 * (spec "Game messages on the session", "Moves: validation and answers", "Merge of histories"; criteria 14 to 16).
 * Every row of every table is one case; expected values come from the tables of the spec.
 */
import { describe, expect, it } from 'vitest';
import { acceptedPly, allowedInPhase, moveVerdict, relateHistories } from './match';
import type { GameMessage } from './types';

describe('relateHistories (the table of "Merge of histories")', () => {
  const L = [1, 2, 3];
  it('n of the peer above moveLimit: too-long, even when it would extend', () => {
    const peer = Array.from({ length: 201 }, (_, i) => i + 1);
    expect(relateHistories([], peer, 200)).toEqual({ kind: 'too-long' });
    expect(relateHistories([], peer.slice(0, 200), 200)).toMatchObject({ kind: 'peer-ahead' }); // ON point
    expect(relateHistories([], peer.slice(0, 201), 250)).toMatchObject({ kind: 'peer-ahead' });
  });
  it('equal histories, also empty ones', () => {
    expect(relateHistories(L, [1, 2, 3], 200)).toEqual({ kind: 'equal' });
    expect(relateHistories([], [], 200)).toEqual({ kind: 'equal' });
  });
  it('the local history is a proper prefix: the extension, in order', () => {
    expect(relateHistories(L, [1, 2, 3, 4], 200)).toEqual({ kind: 'peer-ahead', extension: [4] });
    expect(relateHistories(L, [1, 2, 3, 4, 5], 200)).toEqual({ kind: 'peer-ahead', extension: [4, 5] });
    expect(relateHistories([], [9], 200)).toEqual({ kind: 'peer-ahead', extension: [9] });
  });
  it('the peer history is a proper prefix: the local one is ahead', () => {
    expect(relateHistories(L, [1, 2], 200)).toEqual({ kind: 'local-ahead' });
    expect(relateHistories(L, [], 200)).toEqual({ kind: 'local-ahead' });
  });
  it('neither is a prefix: conflict; a changed earlier move, same length, and a longer peer that changes one', () => {
    expect(relateHistories(L, [1, 2, 4], 200)).toEqual({ kind: 'conflict' });
    expect(relateHistories(L, [1, 9, 3, 4], 200)).toEqual({ kind: 'conflict' });
    expect(relateHistories(L, [9, 2], 200)).toEqual({ kind: 'conflict' });
    expect(relateHistories(L, [2, 3, 1], 200)).toEqual({ kind: 'conflict' });
  });
});

describe('allowedInPhase (the phase table of "Session protocol")', () => {
  const msg = (type: GameMessage['type']): GameMessage['type'] => type;
  const all = ['hello', 'sync', 'move', 'ack', 'resign', 'leave', 'reject'] as const;
  const allowed = (phase: Parameters<typeof allowedInPhase>[0], waiting = false): string[] => all.filter((t) => allowedInPhase(phase, msg(t), waiting));
  it('before the peer\'s HELLO only HELLO', () => expect(allowed('before-hello')).toEqual(['hello']));
  it('after HELLO, before SYNC: SYNC, REJECT, LEAVE', () => expect(allowed('after-hello')).toEqual(['sync', 'leave', 'reject']));
  it('after SYNC, before ACK: ACK, REJECT, LEAVE, RESIGN', () => expect(allowed('after-sync')).toEqual(['ack', 'resign', 'leave', 'reject']));
  it('playing: MOVE, RESIGN, LEAVE, REJECT, and ACK only while a local move waits', () => {
    expect(allowed('playing', false)).toEqual(['move', 'resign', 'leave', 'reject']);
    expect(allowed('playing', true)).toEqual(['move', 'ack', 'resign', 'leave', 'reject']);
  });
});

describe('moveVerdict (the table of "Moves: validation and answers", first matching row)', () => {
  const base = { ply: 4, length: 4, localMoveWaiting: false, remoteOnTurn: true };
  it('all conditions fine: apply', () => expect(moveVerdict(base)).toEqual({ kind: 'apply' }));
  it('a local move waits for its ACK: protocol, even when everything else is wrong too', () => {
    expect(moveVerdict({ ...base, localMoveWaiting: true })).toEqual({ kind: 'reject', code: 'protocol', detail: 'protocol' });
    expect(moveVerdict({ ply: 0, length: 4, localMoveWaiting: true, remoteOnTurn: false })).toEqual({ kind: 'reject', code: 'protocol', detail: 'protocol' });
  });
  it('ply one lower, one higher and a duplicate (the ply of the move before): wrong ply', () => {
    expect(moveVerdict({ ...base, ply: 3 })).toEqual({ kind: 'reject', code: 'wrong-ply', detail: 'wrong-ply' });
    expect(moveVerdict({ ...base, ply: 5 })).toEqual({ kind: 'reject', code: 'wrong-ply', detail: 'wrong-ply' });
  });
  it('wrong ply is checked before the turn', () => {
    expect(moveVerdict({ ...base, ply: 5, remoteOnTurn: false })).toEqual({ kind: 'reject', code: 'wrong-ply', detail: 'wrong-ply' });
  });
  it('the seat on turn is not the remote seat: not your turn', () => {
    expect(moveVerdict({ ...base, remoteOnTurn: false })).toEqual({ kind: 'reject', code: 'not-your-turn', detail: 'not-your-turn' });
  });
});

describe('acceptedPly (RESIGN and LEAVE)', () => {
  it('L and L - 1 only', () => {
    expect(acceptedPly(5, 5)).toBe(true);
    expect(acceptedPly(4, 5)).toBe(true);
    expect(acceptedPly(3, 5)).toBe(false);
    expect(acceptedPly(6, 5)).toBe(false);
  });
  it('L - 1 at an empty history does not exist', () => {
    expect(acceptedPly(0, 0)).toBe(true);
    expect(acceptedPly(65535, 0)).toBe(false);
  });
});
