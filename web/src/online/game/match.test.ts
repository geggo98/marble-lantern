/**
 * The pure decisions of one game in a game of two players: the merge of histories with levels, the phase table of a session, the answers to
 * MOVE, ACK and a second SYNC, the ply of RESIGN and LEAVE, and the confirmed ply of a co-player.
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Merge with levels", "Moves and ACKs with two peers" (the MOVE table, first
 * matching row), "Retries without double processing" (the copy table), "Confirmed ply and common position", "Ending a three-player game"
 * (the ply range: L - 1 to L with two players); and the decision tables of the Dafny model docs/verification/online-mesh/Node.dfy with the rule
 * set `FixedRules(TwoPlayers)` (rows `OnMove`, `OnAck`, `OnSync`, `OnResign`), read as the oracle for these rows. No expected value comes from
 * the code under test.
 * Contribution: every function of `match.ts`; criteria 9 (merge), 40, 41 and 46 at the level of the decision.
 */
import { describe, expect, it } from 'vitest';
import {
  acceptedPly, ackVerdict, allowedInPhase, commonPly, commonPrefix, confirmedPly, entryVerdict, meshConfirmedPly, moveVerdict, relateHistories, syncCopyVerdict,
} from './match';
import type { History } from './match';
import { NO_SEAT } from './types';
import type { GameMessage, StoredLevel } from './types';

const h = (moves: number[], levels?: StoredLevel[]): History => ({ moves, levels: levels ?? moves.map(() => 0 as StoredLevel) });

describe('relateHistories (the table of "Merge of histories", the history element is a move and its level)', () => {
  const L = h([1, 2, 3], [0, 1, 2]);
  it('n of the peer above moveLimit: too-long, even when it would extend', () => {
    const peer = h(Array.from({ length: 201 }, (_, i) => i + 1));
    expect(relateHistories(h([]), peer, 200)).toEqual({ kind: 'too-long' });
    expect(relateHistories(h([]), h(peer.moves.slice(0, 200)), 200)).toMatchObject({ kind: 'peer-ahead' }); // ON point
    expect(relateHistories(h([]), peer, 250)).toMatchObject({ kind: 'peer-ahead' });
  });
  it('equal histories, also empty ones', () => {
    expect(relateHistories(L, h([1, 2, 3], [0, 1, 2]), 200)).toEqual({ kind: 'equal', common: 3 });
    expect(relateHistories(h([]), h([]), 200)).toEqual({ kind: 'equal', common: 0 });
  });
  it('the local history is a proper prefix: the extension with its levels, in order', () => {
    expect(relateHistories(L, h([1, 2, 3, 4], [0, 1, 2, 2]), 200)).toEqual({ kind: 'peer-ahead', extension: { moves: [4], levels: [2] }, common: 3 });
    expect(relateHistories(L, h([1, 2, 3, 4, 5], [0, 1, 2, 0, 1]), 200)).toEqual({ kind: 'peer-ahead', extension: { moves: [4, 5], levels: [0, 1] }, common: 3 });
    expect(relateHistories(h([]), h([9], [1]), 200)).toEqual({ kind: 'peer-ahead', extension: { moves: [9], levels: [1] }, common: 0 });
  });
  it('the peer history is a proper prefix: the local one is ahead', () => {
    expect(relateHistories(L, h([1, 2], [0, 1]), 200)).toEqual({ kind: 'local-ahead', common: 2 });
    expect(relateHistories(L, h([]), 200)).toEqual({ kind: 'local-ahead', common: 0 });
  });
  it('neither is a prefix: conflict, with the length of the common prefix', () => {
    expect(relateHistories(L, h([1, 2, 4], [0, 1, 2]), 200)).toEqual({ kind: 'conflict', common: 2 });
    expect(relateHistories(L, h([1, 9, 3, 4], [0, 1, 2, 2]), 200)).toEqual({ kind: 'conflict', common: 1 });
    expect(relateHistories(L, h([9, 2], [0, 1]), 200)).toEqual({ kind: 'conflict', common: 0 });
    expect(relateHistories(L, h([2, 3, 1], [0, 1, 2]), 200)).toEqual({ kind: 'conflict', common: 0 });
  });
  it('equal moves with one different level is a conflict at that ply (criterion 9: seen red against a merge that compares moves only)', () => {
    expect(relateHistories(L, h([1, 2, 3], [0, 2, 2]), 200)).toEqual({ kind: 'conflict', common: 1 });
    expect(relateHistories(L, h([1, 2, 3, 4], [1, 1, 2, 0]), 200)).toEqual({ kind: 'conflict', common: 0 });
    expect(relateHistories(L, h([1, 2], [0, 2]), 200)).toEqual({ kind: 'conflict', common: 1 });
  });
  it('"not recorded" (3) of a start position equals only 3', () => {
    expect(relateHistories(h([1, 2], [3, 3]), h([1, 2], [3, 3]), 200)).toEqual({ kind: 'equal', common: 2 });
    expect(relateHistories(h([1, 2], [3, 3]), h([1, 2], [3, 0]), 200)).toEqual({ kind: 'conflict', common: 1 });
  });
});

describe('commonPrefix', () => {
  it('counts the plies at which move and level are equal, from the start', () => {
    expect(commonPrefix(h([1, 2, 3], [0, 1, 2]), h([1, 2, 3, 4], [0, 1, 2, 0]))).toBe(3);
    expect(commonPrefix(h([1, 2, 3], [0, 1, 2]), h([1, 2, 9], [0, 1, 2]))).toBe(2);
    expect(commonPrefix(h([1, 2, 3], [0, 1, 2]), h([1, 2, 3], [0, 1, 1]))).toBe(2);
    expect(commonPrefix(h([1]), h([]))).toBe(0);
  });
});

describe('allowedInPhase (the phase table of "Session protocol", with HELP and the copies of "Retries")', () => {
  const all = ['hello', 'sync', 'move', 'ack', 'resign', 'leave', 'reject', 'help', 'linked'] as const;
  const allowed = (phase: Parameters<typeof allowedInPhase>[0]): GameMessage['type'][] => all.filter((t) => allowedInPhase(phase, t));
  it("before the peer's HELLO only HELLO (HELP before it is a protocol violation, criterion 7)", () => expect(allowed('before-hello')).toEqual(['hello']));
  it('after HELLO, before SYNC: SYNC, REJECT, LEAVE, HELP, and a copy of HELLO', () => expect(allowed('after-hello')).toEqual(['hello', 'sync', 'leave', 'reject', 'help']));
  it('after SYNC, before ACK: ACK, REJECT, LEAVE, RESIGN, HELP, and the copies of HELLO and SYNC', () =>
    expect(allowed('after-sync')).toEqual(['hello', 'sync', 'ack', 'resign', 'leave', 'reject', 'help']));
  it('playing: MOVE, ACK, RESIGN, LEAVE, REJECT, HELP, and the copies of HELLO and SYNC', () =>
    expect(allowed('playing')).toEqual(['hello', 'sync', 'move', 'ack', 'resign', 'leave', 'reject', 'help']));
  it('LINKED is allowed in no phase of a game of two players', () => {
    for (const p of ['before-hello', 'after-hello', 'after-sync', 'playing'] as const) expect(allowedInPhase(p, 'linked')).toBe(false);
  });
  it('LINKED is allowed in a game of three people in the phases that allow HELP (spec, "Invitation with two guests", rule 9), not before the HELLO', () => {
    expect((['before-hello', 'after-hello', 'after-sync', 'playing'] as const).map((p) => allowedInPhase(p, 'linked', true))).toEqual([false, true, true, true]);
    // the flag changes nothing for any other message
    for (const t of all.filter((x) => x !== 'linked')) for (const p of ['before-hello', 'after-hello', 'after-sync', 'playing'] as const) expect(allowedInPhase(p, t, true)).toBe(allowedInPhase(p, t));
  });
});

describe('moveVerdict (the MOVE table, first matching row; one link, so no held-move row)', () => {
  // two players: seat 0 moves at even plies and belongs to the peer (side 0); this side is side 1 with seat 1
  const base = { ply: 4, move: 77, level: 1 as StoredLevel, local: h([10, 11, 12, 13], [0, 0, 1, 1]), owner: [0, 1] as const, peer: 0 as const, aiSeat: NO_SEAT, ackQueueLength: 0 };
  // the history has 4 moves, so L = 4 and the peer moves at ply 4
  it('all conditions fine: apply', () => expect(moveVerdict(base)).toEqual({ kind: 'apply' }));

  it('row 1: ply < L, the peer owns that ply, move and level equal: a copy, ACK ply + 1 (criterion 40)', () => {
    expect(moveVerdict({ ...base, ply: 2, move: 12, level: 1 })).toEqual({ kind: 'copy', ack: 3 });
    expect(moveVerdict({ ...base, ply: 0, move: 10, level: 0 })).toEqual({ kind: 'copy', ack: 1 });
  });
  it('row 2: ply < L, the peer owns that ply, another move or another level: REJECT conflict (criterion 40)', () => {
    expect(moveVerdict({ ...base, ply: 2, move: 99, level: 1 })).toEqual({ kind: 'reject', code: 'conflict', detail: 'conflict' });
    expect(moveVerdict({ ...base, ply: 2, move: 12, level: 2 })).toEqual({ kind: 'reject', code: 'conflict', detail: 'conflict' });
    expect(moveVerdict({ ...base, ply: 2, move: 12, level: 0 })).toEqual({ kind: 'reject', code: 'conflict', detail: 'conflict' });
  });
  it('rows 1 and 2 come before row 3: a copy is answered although the ACK queue is not empty', () => {
    expect(moveVerdict({ ...base, ply: 2, move: 12, level: 1, ackQueueLength: 1 })).toEqual({ kind: 'copy', ack: 3 });
  });
  it("a ply below L whose seat is this side's own is no copy: it falls through to wrong ply", () => {
    expect(moveVerdict({ ...base, ply: 3, move: 13, level: 1 })).toEqual({ kind: 'reject', code: 'wrong-ply', detail: 'wrong-ply' });
  });
  it('row 3 (only with one link): the ACK queue is not empty: protocol, even when everything else is wrong too', () => {
    expect(moveVerdict({ ...base, ackQueueLength: 1 })).toEqual({ kind: 'reject', code: 'protocol', detail: 'protocol' });
    expect(moveVerdict({ ...base, ply: 9, owner: [1, 0], ackQueueLength: 1 })).toEqual({ kind: 'reject', code: 'protocol', detail: 'protocol' });
  });
  it('ply above L, also one above: wrong ply (no held move in a game of two)', () => {
    expect(moveVerdict({ ...base, ply: 5 })).toEqual({ kind: 'reject', code: 'wrong-ply', detail: 'wrong-ply' });
    expect(moveVerdict({ ...base, ply: 6 })).toEqual({ kind: 'reject', code: 'wrong-ply', detail: 'wrong-ply' });
  });
  it('wrong ply is checked before the turn', () => {
    expect(moveVerdict({ ...base, ply: 5, owner: [1, 0] })).toEqual({ kind: 'reject', code: 'wrong-ply', detail: 'wrong-ply' });
  });
  it('the seat on turn is not bound to this link: not your turn', () => {
    expect(moveVerdict({ ...base, owner: [1, 0] })).toEqual({ kind: 'reject', code: 'not-your-turn', detail: 'not-your-turn' });
  });
});

// Games with an AI seat (spec "Seat binding and validation", "Moves and ACKs with two peers", "Part C"; Node.dfy `OnMove` with `FixedRules(AiSeat)`).
// Sides: the host is side 0, the guest side 1. Host seat 0, guest seat 1, the AI seat 2 (owned by the host): owner [0, 1, 0].
describe('moveVerdict in a game with an AI seat (criterion 19, 18)', () => {
  const owner = [0, 1, 0] as const;
  const hist = (n: number) => h(Array.from({ length: n }, (_, i) => 10 + i), Array.from({ length: n }, (): StoredLevel => 0));
  // the host receives from the guest (peer side 1): L = 4, so seat 1 is on turn
  const onHost = { ply: 4, move: 77, level: 1 as StoredLevel, local: hist(4), owner, peer: 1 as const, aiSeat: 2, ackQueueLength: 0 };
  // the guest receives from the host (peer side 0): L = 5 is the AI seat's ply (5 % 3 = 2); L = 6 the host's
  const onGuest = { ply: 5, move: 77, level: 2 as StoredLevel, local: hist(5), owner, peer: 0 as const, aiSeat: 2, ackQueueLength: 0 };

  it('the host applies the guest MOVE at the guest seat', () => expect(moveVerdict(onHost)).toEqual({ kind: 'apply' }));
  it("a MOVE of the guest at the AI seat's ply is not the guest's turn (REJECT not your turn)", () => {
    expect(moveVerdict({ ...onHost, ply: 5, local: hist(5), level: 2 })).toEqual({ kind: 'reject', code: 'not-your-turn', detail: 'not-your-turn' });
  });
  it("a MOVE of the guest at the host's own seat's ply is not the guest's turn", () => {
    expect(moveVerdict({ ...onHost, ply: 3, local: hist(3) })).toEqual({ kind: 'reject', code: 'not-your-turn', detail: 'not-your-turn' });
  });
  it('the guest applies the AI move of the host with the level ai', () => expect(moveVerdict(onGuest)).toEqual({ kind: 'apply' }));
  it('an AI-seat move with the level none or targets: REJECT protocol (the level of the AI seat is ai)', () => {
    expect(moveVerdict({ ...onGuest, level: 0 })).toEqual({ kind: 'reject', code: 'protocol', detail: 'protocol' });
    expect(moveVerdict({ ...onGuest, level: 1 })).toEqual({ kind: 'reject', code: 'protocol', detail: 'protocol' });
  });
  it("the host seat's move may carry every level, the AI seat's only ai", () => {
    for (const level of [0, 1, 2] as const) expect(moveVerdict({ ...onGuest, ply: 6, local: hist(6), level })).toEqual({ kind: 'apply' });
  });
  it("a MOVE of the host at the guest's own seat is not the host's turn, whatever its level (also an ai move at a ply whose seat is not the AI's)", () => {
    for (const level of [0, 1, 2] as const) {
      expect(moveVerdict({ ...onGuest, ply: 4, local: hist(4), level })).toEqual({ kind: 'reject', code: 'not-your-turn', detail: 'not-your-turn' });
    }
  });
  it('the order of the rows: wrong ply before not your turn before the level of the AI seat', () => {
    expect(moveVerdict({ ...onGuest, ply: 6, level: 0, local: hist(5) })).toEqual({ kind: 'reject', code: 'wrong-ply', detail: 'wrong-ply' }); // ply 6 at L = 5, any level
    expect(moveVerdict({ ...onGuest, ply: 5, level: 0, owner: [0, 0, 1] })).toEqual({ kind: 'reject', code: 'not-your-turn', detail: 'not-your-turn' }); // a seat that the peer does not own
  });
  it('copies: the host moves at plies 0, 2, 3, 5 (seats 0 and 2); a stored ply of the host is a copy when move and level are equal, a conflict otherwise', () => {
    const stored = h([10, 11, 12, 13, 14, 15], [0, 0, 2, 1, 0, 2]); // ply 2 and 5 are the AI's: level 2
    const guest = { ply: 2, move: 12, level: 2 as StoredLevel, local: stored, owner, peer: 0 as const, aiSeat: 2, ackQueueLength: 0 };
    expect(moveVerdict(guest)).toEqual({ kind: 'copy', ack: 3 });
    expect(moveVerdict({ ...guest, ply: 5, move: 15 })).toEqual({ kind: 'copy', ack: 6 });
    expect(moveVerdict({ ...guest, ply: 3, move: 13, level: 1 })).toEqual({ kind: 'copy', ack: 4 });
    expect(moveVerdict({ ...guest, level: 1 })).toEqual({ kind: 'reject', code: 'conflict', detail: 'conflict' }); // the stored level at ply 2 is ai
    expect(moveVerdict({ ...guest, move: 99 })).toEqual({ kind: 'reject', code: 'conflict', detail: 'conflict' });
    // ply 1 is the guest's own seat: no copy, falls through to wrong ply
    expect(moveVerdict({ ...guest, ply: 1, move: 11, level: 0 })).toEqual({ kind: 'reject', code: 'wrong-ply', detail: 'wrong-ply' });
  });
});

describe('entryVerdict (what an added move of a SYNC or an END must satisfy before `play`; Node.dfy `ExtVerdict`, criterion 35)', () => {
  const owner = [0, 1, 0] as const; // host seat 0, guest seat 1, AI seat 2
  it('the host: an added move of its own seat or of the AI seat is a conflict, a move of the guest seat passes', () => {
    expect(entryVerdict({ ply: 0, level: 0, owner, me: 0, aiSeat: 2 })).toBe('conflict');
    expect(entryVerdict({ ply: 2, level: 2, owner, me: 0, aiSeat: 2 })).toBe('conflict');
    expect(entryVerdict({ ply: 5, level: 2, owner, me: 0, aiSeat: 2 })).toBe('conflict');
    expect(entryVerdict({ ply: 1, level: 0, owner, me: 0, aiSeat: 2 })).toBe('ok');
    expect(entryVerdict({ ply: 4, level: 2, owner, me: 0, aiSeat: 2 })).toBe('ok');
  });
  it('the guest: an added move of its own seat is a conflict; the host seat passes with every level; the AI seat only with the level ai (protocol otherwise)', () => {
    expect(entryVerdict({ ply: 1, level: 0, owner, me: 1, aiSeat: 2 })).toBe('conflict');
    for (const level of [0, 1, 2] as const) expect(entryVerdict({ ply: 3, level, owner, me: 1, aiSeat: 2 })).toBe('ok');
    expect(entryVerdict({ ply: 2, level: 2, owner, me: 1, aiSeat: 2 })).toBe('ok');
    expect(entryVerdict({ ply: 2, level: 1, owner, me: 1, aiSeat: 2 })).toBe('protocol');
    expect(entryVerdict({ ply: 5, level: 0, owner, me: 1, aiSeat: 2 })).toBe('protocol');
  });
  it('a conflict (an owned seat) comes before the level rule', () => {
    expect(entryVerdict({ ply: 2, level: 0, owner, me: 0, aiSeat: 2 })).toBe('conflict');
  });
  it('a game without an AI seat has no level rule (two players, host seat 0)', () => {
    expect(entryVerdict({ ply: 1, level: 0, owner: [0, 1], me: 0, aiSeat: NO_SEAT })).toBe('ok');
    expect(entryVerdict({ ply: 0, level: 0, owner: [0, 1], me: 0, aiSeat: NO_SEAT })).toBe('conflict');
  });
});

describe('ackVerdict (OnAck; criterion 41)', () => {
  it('after the SYNC: the n of the merged length settles; any other n is a violation, one above and one below', () => {
    const c = { phase: 'after-sync' as const, mergedLen: 5, hiAck: 0, queue: [] as number[] };
    expect(ackVerdict({ ...c, n: 5 })).toEqual({ kind: 'settled' });
    expect(ackVerdict({ ...c, n: 6 })).toEqual({ kind: 'violation' });
    expect(ackVerdict({ ...c, n: 4 })).toEqual({ kind: 'violation' });
  });
  it('playing: an ACK with n = ply + 1 of the oldest entry removes it', () => {
    const c = { phase: 'playing' as const, mergedLen: 5, hiAck: 5, queue: [5, 7] };
    expect(ackVerdict({ ...c, n: 6 })).toEqual({ kind: 'confirmed' });
    expect(ackVerdict({ ...c, n: 8 })).toEqual({ kind: 'violation' }); // the n of the second entry, not of the oldest one, and above hiAck
  });
  it('playing: an ACK with an n already accepted (n <= hiAck) is a copy and changes nothing', () => {
    expect(ackVerdict({ phase: 'playing', mergedLen: 5, hiAck: 6, queue: [], n: 6 })).toEqual({ kind: 'copy' });
    expect(ackVerdict({ phase: 'playing', mergedLen: 5, hiAck: 6, queue: [], n: 5 })).toEqual({ kind: 'copy' });
    expect(ackVerdict({ phase: 'playing', mergedLen: 5, hiAck: 6, queue: [], n: 0 })).toEqual({ kind: 'copy' });
  });
  it('playing: an n above hiAck with an empty queue is a violation: the ON and OFF point of the copy rule', () => {
    expect(ackVerdict({ phase: 'playing', mergedLen: 5, hiAck: 6, queue: [], n: 7 })).toEqual({ kind: 'violation' });
    expect(ackVerdict({ phase: 'playing', mergedLen: 5, hiAck: 6, queue: [], n: 6 })).toEqual({ kind: 'copy' });
  });
  it('playing: another n while the queue is not empty and n is above hiAck is a violation', () => {
    expect(ackVerdict({ phase: 'playing', mergedLen: 5, hiAck: 5, queue: [5], n: 7 })).toEqual({ kind: 'violation' });
  });
  it('playing: a copy of an earlier ACK while a move waits changes nothing', () => {
    expect(ackVerdict({ phase: 'playing', mergedLen: 5, hiAck: 5, queue: [5], n: 5 })).toEqual({ kind: 'copy' });
  });
});

describe('syncCopyVerdict (OnSync after the first SYNC; criterion 41)', () => {
  const first = h([1, 2, 3], [0, 1, 2]);
  const local = h([1, 2, 3, 4], [0, 1, 2, 0]);
  it('the first SYNC again: ACK with the n of the first ACK, nothing else', () => {
    expect(syncCopyVerdict({ first, local, incoming: h([1, 2, 3], [0, 1, 2]), mergedLen: 3 })).toEqual({ kind: 'ack', n: 3 });
  });
  it('a prefix of the local history that is not the first SYNC: no change, no answer', () => {
    expect(syncCopyVerdict({ first, local, incoming: h([1, 2], [0, 1]), mergedLen: 3 })).toEqual({ kind: 'keep' });
    expect(syncCopyVerdict({ first, local, incoming: h([], []), mergedLen: 3 })).toEqual({ kind: 'keep' });
  });
  it('a later SYNC that adds a move is a protocol violation', () => {
    expect(syncCopyVerdict({ first, local, incoming: h([1, 2, 3, 4, 5], [0, 1, 2, 0, 0]), mergedLen: 3 })).toEqual({ kind: 'violation', code: 'protocol' });
  });
  it('a SYNC with a differing stored ply is a conflict, also when only the level differs', () => {
    expect(syncCopyVerdict({ first, local, incoming: h([1, 2, 9], [0, 1, 2]), mergedLen: 3 })).toEqual({ kind: 'violation', code: 'conflict' });
    expect(syncCopyVerdict({ first, local, incoming: h([1, 2, 3], [0, 1, 1]), mergedLen: 3 })).toEqual({ kind: 'violation', code: 'conflict' });
  });
});

describe('acceptedPly (RESIGN and LEAVE: L - 1 to L with two players, L - 2 to L with an AI seat; finding F6, criterion 22)', () => {
  it('with an AI seat: L, L - 1 and L - 2 pass; L - 3 and L + 1 do not (the host move and the AI move can both be in flight)', () => {
    expect(acceptedPly(5, 5, 2)).toBe(true);
    expect(acceptedPly(4, 5, 2)).toBe(true);
    expect(acceptedPly(3, 5, 2)).toBe(true); // ON point
    expect(acceptedPly(2, 5, 2)).toBe(false); // OFF point
    expect(acceptedPly(6, 5, 2)).toBe(false);
    expect(acceptedPly(0, 1, 2)).toBe(true);
    expect(acceptedPly(0, 2, 2)).toBe(true);
    expect(acceptedPly(0, 3, 2)).toBe(false);
  });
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

describe('confirmedPly and commonPly (criterion 46, game of two)', () => {
  // two players; this side is seat 1 and holds 12 moves; the peer is seat 0 and moved at plies 0, 2, ..., 10: its last own move is the 11th
  const base = { start: 0, length: 12, owner: [0, 1] as const, peer: 0 as const, maxAck: 0, compared: 0 };
  it('the peer last own move is the 11th, and its accepted ACK says 12: c = 12', () => {
    expect(confirmedPly({ ...base, maxAck: 12 })).toBe(12);
  });
  it('without that ACK, c = 11 (source 1: every ply up to and including the last own move)', () => {
    expect(confirmedPly(base)).toBe(11);
  });
  it('a compared history whose common prefix is 6 leaves c at 11: the largest of the sources', () => {
    expect(confirmedPly({ ...base, compared: 6 })).toBe(11);
  });
  it("a compared history of 14 moves that extends this side's 12 gives c = 12 (a common prefix of 12)", () => {
    expect(confirmedPly({ ...base, compared: 12 })).toBe(12);
  });
  it('at least the start ply, at most the own history length', () => {
    expect(confirmedPly({ ...base, start: 3 })).toBe(11);
    expect(confirmedPly({ start: 5, length: 5, owner: [0, 1], peer: 1, maxAck: 0, compared: 0 })).toBe(5); // the peer's last own move gives 4: the start ply is larger
    expect(confirmedPly({ ...base, maxAck: 99 })).toBe(12);
    expect(confirmedPly({ ...base, compared: 99 })).toBe(12);
  });
  it('a peer that owns no move in the history: source 1 gives nothing (c = the start ply)', () => {
    expect(confirmedPly({ start: 0, length: 1, owner: [0, 1], peer: 1, maxAck: 0, compared: 0 })).toBe(0);
    expect(confirmedPly({ start: 0, length: 2, owner: [0, 1], peer: 1, maxAck: 0, compared: 0 })).toBe(2);
  });
  it('with an AI seat, the moves of the AI seat are the host\'s: source 1 counts them (spec "Confirmed ply", item 1: "the host owns the AI seat")', () => {
    // host seat 0, guest seat 1, AI seat 2; this side is the guest and holds the plies 0 (host), 1 (guest), 2 (AI)
    const g = { start: 0, owner: [0, 1, 0] as const, peer: 0 as const, maxAck: 0, compared: 0 };
    expect(confirmedPly({ ...g, length: 3 })).toBe(3); // the AI move at ply 2 is the host's: every ply up to and including it
    expect(confirmedPly({ ...g, length: 2 })).toBe(1); // the last host move is ply 0
    // this side is the host: the guest owns seat 1 only
    const h0 = { start: 0, owner: [0, 1, 0] as const, peer: 1 as const, maxAck: 0, compared: 0 };
    expect(confirmedPly({ ...h0, length: 3 })).toBe(2);
    expect(confirmedPly({ ...h0, length: 1 })).toBe(0);
  });
  it('the common ply is the smallest value over the co-players', () => {
    expect(commonPly([12])).toBe(12);
    expect(commonPly([12, 9, 11])).toBe(9);
  });
});

describe('meshConfirmedPly (a game of three people after a desync: source 3 only; `ContentConfirmed` of Mesh.dfy, finding F1)', () => {
  // Oracle: Mesh.dfy, `ContentConfirmed(c, n, z) = Min(|n.hist|, Max(c.cfg.startPly, Get(n.seen, z)))`, and the spec, "Confirmed ply and common position": the compared
  // prefix, at least the start ply, at most this side's length. Contribution: both bounds, which no vector of the oracle file takes.
  it('is the compared prefix', () => {
    expect(meshConfirmedPly({ start: 0, length: 10, compared: 6 })).toBe(6);
  });
  it('is at least the start ply: a start position is held by every side', () => {
    expect(meshConfirmedPly({ start: 4, length: 10, compared: 2 })).toBe(4);
    expect(meshConfirmedPly({ start: 4, length: 10, compared: 4 })).toBe(4);
    expect(meshConfirmedPly({ start: 4, length: 10, compared: 5 })).toBe(5);
  });
  it('is at most this side\'s length: a compared history longer than the own one confirms no more than the own', () => {
    expect(meshConfirmedPly({ start: 0, length: 5, compared: 9 })).toBe(5);
    expect(meshConfirmedPly({ start: 0, length: 5, compared: 5 })).toBe(5);
    expect(meshConfirmedPly({ start: 0, length: 5, compared: 4 })).toBe(4);
  });
  it('is 0 for a new game with nothing compared, whatever the co-player sent', () => {
    expect(meshConfirmedPly({ start: 0, length: 4, compared: 0 })).toBe(0);
  });
});
